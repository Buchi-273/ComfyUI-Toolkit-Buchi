# -*- coding: utf-8 -*-
"""
route_db.py
===========
任务预设(smart_routes.json)的读写层。

与 lora_notes_db / model_notes_db 同构:
- 原子写(先写 .tmp 再 os.replace),不会写坏文档
- 带缓存(5s TTL),同一秒内重复读直接命中
- 解析失败返回空结构,绝不让工作流停下

任务按「唯一 name」索引(方案第 18/19 节:节点存当前 task 名而非序号,
列表顺序变化也不会串任务)。每个任务存:
  { name, model:{name, manual_notes},
    loras:[{name, enabled, weight, order, manual_trigger, manual_notes}],
    prompt }

文档位置(按优先级,第一个存在的生效)
------------------------------------
1. 环境变量 H3_ROUTES 指向的路径
2. ComfyUI 根目录     smart_routes.json
3. 本插件目录         smart_routes.json
"""

import json
import os
import time

try:  # 单测里可能按顶层模块导入
    from .paths_compat import comfy_root, data_dir
except ImportError:  # pragma: no cover
    from paths_compat import comfy_root, data_dir

_DB_CACHE = {}
_CACHE_TTL = 5.0
_LAST_CHECK = {}


def _candidate_paths():
    paths = []
    env = os.environ.get("H3_ROUTES")
    if env:
        paths.append(env)
    # ComfyUI 根目录：按事实算，插件放在哪一层都不影响
    here = os.path.dirname(os.path.abspath(__file__))          # .../custom_nodes/<任意层级>/ComfyUI-Smart-Buchi
    paths.append(os.path.join(data_dir(), "smart_routes.json"))
    paths.append(os.path.join(comfy_root(), "smart_routes.json"))  # 老位置（兼容未迁移环境）
    paths.append(os.path.join(here, "smart_routes.json"))
    seen = set()
    uniq = []
    for p in paths:
        if p and p not in seen:
            seen.add(p)
            uniq.append(p)
    return uniq


def _find_db_path():
    for p in _candidate_paths():
        try:
            if p and os.path.isfile(p):
                return p
        except Exception:
            continue
    return None


def _default_doc():
    return {"tasks": {}, "_meta": {"version": 2}}


def _norm_func(f, idx):
    """把一个功能槽规范化(存盘用)。允许缺字段,老数据也能过。"""
    f = f or {}
    name = str(f.get("func_name") or "").strip()
    if not name:
        name = f"功能{idx}"
    m = f.get("model") or {}
    loras = []
    for j, lr in enumerate(f.get("loras") or [], 1):
        lr = lr or {}
        nm = str(lr.get("name") or "").strip()
        if not nm or nm.lower() in ("none", "(空)"):
            continue
        try:
            w = float(lr.get("weight", 1.0) or 1.0)
        except Exception:
            w = 1.0
        try:
            od = int(lr.get("order", j) or j)
        except Exception:
            od = j
        loras.append({
            "name": nm,
            "enabled": bool(lr.get("enabled", True)),
            "weight": w,
            "order": od,
            "manual_trigger": str(lr.get("manual_trigger") or "").strip(),
            "manual_notes": str(lr.get("manual_notes") or "").strip(),
        })
    loras.sort(key=lambda x: x["order"])
    return {
        "func_name": name,
        "on": bool(f.get("on", False)),
        "model": {
            "name": str(m.get("name") or "").strip(),
            "manual_notes": str(m.get("manual_notes") or "").strip(),
        },
        "loras": loras,
        "prompt": str(f.get("prompt") or "").strip(),
    }


def normalize_task(task):
    """
    把读到的任务统一成 V2 结构(带 funcs 数组),同时保留 V1 字段
    (model/loras/prompt = 第 1 个启用的槽)以兼容旧读取方。

    兼容两种输入:
    - V2:{"funcs":[{func_name,on,model,loras,prompt}, ...]}
    - V1:{"model":{...},"loras":[...],"prompt":"..."}  → 包成第 1 个槽并启用
    """
    task = task or {}
    funcs = task.get("funcs")
    if not isinstance(funcs, list) or not funcs:
        # V1 老数据 → 升级成单槽
        legacy = {
            "func_name": str(task.get("func_name") or "").strip() or "默认功能",
            "on": True,
            "model": task.get("model") or {},
            "loras": task.get("loras") or [],
            "prompt": str(task.get("prompt") or ""),
        }
        funcs = [legacy]
    clean = [_norm_func(f, i) for i, f in enumerate(funcs, 1)]
    # 至少启用一个:全关就把第 1 个打开
    if not any(f["on"] for f in clean):
        clean[0]["on"] = True
    # 只允许启用一个:以最后一个 on 为准
    seen = False
    for f in reversed(clean):
        if f["on"]:
            if seen:
                f["on"] = False
            seen = True
    active = next((f for f in clean if f["on"]), clean[0])
    return {
        "name": str(task.get("name") or "").strip(),
        "funcs": clean,
        # V1 兼容镜像
        "model": dict(active["model"]),
        "loras": [dict(x) for x in active["loras"]],
        "prompt": active["prompt"],
    }


def load_routes():
    """读取全部任务。读不到/格式错返回空结构,绝不抛异常。"""
    path = _find_db_path()
    if not path:
        return _default_doc()
    now = time.time()
    if path in _DB_CACHE and now - _LAST_CHECK.get(path, 0) < _CACHE_TTL:
        return _DB_CACHE[path][1]
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return _default_doc()
    cached = _DB_CACHE.get(path)
    if cached and cached[0] == mtime:
        _LAST_CHECK[path] = now
        return cached[1]
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        print(f"[H3 路由] smart_routes.json 解析失败,已忽略: {e}")
        return _default_doc()
    if not isinstance(raw, dict):
        return _default_doc()
    if "tasks" not in raw or not isinstance(raw["tasks"], dict):
        raw["tasks"] = {}
    _DB_CACHE[path] = (mtime, raw)
    _LAST_CHECK[path] = now
    return raw


def get_db_path():
    return _find_db_path() or "(未找到 smart_routes.json)"


def list_task_names():
    return list(load_routes().get("tasks", {}).keys())


def get_task(name):
    name = (name or "").strip()
    if not name:
        return None
    raw = load_routes().get("tasks", {}).get(name)
    if raw is None:
        return None
    return normalize_task(raw)


def delete_task(name):
    """删除一个任务。返回 (ok, message)。"""
    name = (name or "").strip()
    if not name:
        return (False, "任务名为空")
    path = _find_db_path()
    if not path:
        path = os.path.join(data_dir(), "smart_routes.json")
    raw = _default_doc()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if not isinstance(raw, dict):
                raw = _default_doc()
        except Exception as e:
            return (False, f"文档解析失败({e})")
    if "tasks" not in raw or not isinstance(raw["tasks"], dict):
        raw["tasks"] = {}
    if name not in raw["tasks"]:
        return (False, f"任务「{name}」不存在")
    del raw["tasks"][name]
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return (False, f"写入失败({e})")
    _DB_CACHE.clear()
    _LAST_CHECK.clear()
    return (True, f"已删除任务「{name}」")


def save_task(task):
    """
    按 name 唯一 upsert 一个任务。

    task: {name, model:{name, manual_notes}, loras:[...], prompt}
    返回 (ok, name, message)。
    """
    name = (task.get("name") or "").strip()
    if not name:
        return (False, "", "任务名为空,无法保存")
    path = _find_db_path()
    if not path:
        path = os.path.join(data_dir(), "smart_routes.json")
    raw = _default_doc()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if not isinstance(raw, dict):
                raw = _default_doc()
        except Exception as e:
            return (False, name, f"文档解析失败({e})")
    if "tasks" not in raw or not isinstance(raw["tasks"], dict):
        raw["tasks"] = {}

    clean = {
        "name": name,
        "model": {
            "name": str((task.get("model") or {}).get("name") or "").strip(),
            "manual_notes": str((task.get("model") or {}).get("manual_notes") or "").strip(),
        },
        "loras": [],
        "prompt": str(task.get("prompt") or "").strip(),
    }
    for lr in (task.get("loras") or []):
        nm = str((lr or {}).get("name") or "").strip()
        if not nm or nm.lower() in ("none", "(空)"):
            continue
        try:
            w = float(lr.get("weight", 1.0) or 1.0)
        except Exception:
            w = 1.0
        try:
            od = int(lr.get("order", 1) or 1)
        except Exception:
            od = 1
        clean["loras"].append({
            "name": nm,
            "enabled": bool(lr.get("enabled", True)),
            "weight": w,
            "order": od,
            "manual_trigger": str(lr.get("manual_trigger") or "").strip(),
            "manual_notes": str(lr.get("manual_notes") or "").strip(),
        })
    clean["loras"].sort(key=lambda x: x["order"])

    raw["tasks"][name] = clean
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return (False, name, f"写入失败({e})")
    _DB_CACHE.clear()
    _LAST_CHECK.clear()
    return (True, name, f"已保存任务「{name}」")
