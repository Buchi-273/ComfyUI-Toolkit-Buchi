# -*- coding: utf-8 -*-
"""
model_notes_db.py
=================
H3 Smart Model Loader 的手工维护数据源(大模型版)。

与 lora_notes_db 几乎同构,但**没有触发词**——大模型加载器只关心每个模型的
「使用备注」(notes)和用于模糊匹配的别名(aliases)。备注会随节点文本框自动读写。

文档位置(按优先级查找,第一个存在的生效)
----------------------------------------
1. 环境变量 H3_MODEL_NOTES 指向的任意路径
2. ComfyUI 根目录        model_notes.json
3. 本插件目录            model_notes.json

文档格式
--------
最简形式 —— 只写备注(字符串):

    {
      "minimax_h3_fl2va_pruned_int8_convrot.safetensors": "H3 t2v/i2v/fl2v 主模型,配 video_vae + audio_vae 使用。"
    }

完整形式 —— 备注 + 别名:

    {
      "minimax_h3_fl2va_pruned_int8_convrot.safetensors": {
        "notes": "H3 t2v/i2v/fl2v 主模型。\nint8 量化版,显存占用更低。",
        "aliases": ["fl2va", "h3_fl2va"]
      }
    }

key 的匹配规则
-------------
key 可以写成文件名(推荐)、去掉后缀的文件名、或文件名的任意一部分,
都会做大小写不敏感的包含匹配。所以 "fl2va" 也能匹配
"minimax_h3_fl2va_pruned_int8_convrot.safetensors"。

备注会自动显示在节点对应槽位的「备注」文本框里,可在节点里直接改,改完自动写回本文件。
"""

import json
import os
import time

try:  # 单测里可能按顶层模块导入
    from .paths_compat import comfy_root, data_dir
except ImportError:  # pragma: no cover
    from paths_compat import comfy_root, data_dir

# 缓存: {绝对路径: (mtime, 数据)}
_DB_CACHE = {}
_CACHE_TTL = 0.0  # 每次按 mtime 轻量校验，确保 Buchi管理 保存后自研节点 0 延迟实时可见
_last_check = {}


def _candidate_paths():
    """按优先级返回候选文档路径。"""
    paths = []

    # 1. 环境变量最高优先
    env = os.environ.get("H3_MODEL_NOTES")
    if env:
        paths.append(env)

    # 2. ComfyUI 根目录 —— 插件可能直接放在 custom_nodes/ 下，也可能收在
    #    工具箱里再深一层，所以按 folder_paths 的真实位置算，不靠数层数。
    here = os.path.dirname(os.path.abspath(__file__))          # .../custom_nodes/<任意层级>/ComfyUI-Smart-Buchi
    paths.append(os.path.join(data_dir(), "model_notes.json"))
    paths.append(os.path.join(comfy_root(), "model_notes.json"))  # 老位置（兼容未迁移环境）

    # 3. 本插件目录
    paths.append(os.path.join(here, "model_notes.json"))

    # 去重并保持优先级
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


def _normalize_key(k):
    """把 key 归一化:小写、去后缀、去空白。"""
    k = str(k).strip().lower()
    for ext in (".safetensors", ".ckpt", ".pt", ".bin"):
        if k.endswith(ext):
            k = k[: -len(ext)]
    return k.strip()


def load_notes_db():
    """
    读取手工维护文档。

    返回: {归一化key: {notes, aliases}}
    读不到或格式错误时返回空 dict,**绝不抛异常** —— 一个坏文件不该让整个工作流停下。
    """
    path = _find_db_path()
    if not path:
        return {}

    now = time.time()
    if path in _DB_CACHE and now - _last_check.get(path, 0) < _CACHE_TTL:
        return _DB_CACHE[path][1]

    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return {}

    cached = _DB_CACHE.get(path)
    if cached and cached[0] == mtime:
        _last_check[path] = now
        return cached[1]

    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        print(f"[H3 大模型加载器] model_notes.json 解析失败,已忽略: {e}")
        return {}

    if not isinstance(raw, dict):
        print("[H3 大模型加载器] model_notes.json 顶层必须是 JSON 对象,已忽略")
        return {}

    if "models" in raw and isinstance(raw["models"], dict):
        raw = raw["models"]

    db = {}
    for key, val in raw.items():
        if str(key).startswith("_"):
            continue
        nk = _normalize_key(key)
        if not nk:
            continue

        if isinstance(val, str):
            db[nk] = {"notes": val, "aliases": [], "has_manual": bool(val.strip())}
        elif isinstance(val, dict):
            manual_notes = str(val.get("notes", val.get("note", "")) or "").strip()
            auto_notes = str(val.get("auto_notes", "") or "").strip()
            aliases = val.get("aliases", [])
            if isinstance(aliases, str):
                aliases = [aliases]
            db[nk] = {
                "notes": manual_notes or auto_notes,
                "aliases": [str(a) for a in aliases if a],
                "has_manual": bool(manual_notes),
            }

    _DB_CACHE[path] = (mtime, db)
    _last_check[path] = now
    return db


def _score(match_key, query):
    """给匹配打分,越具体分越高。完全相等最高。"""
    if match_key == query:
        return 100
    if query.startswith(match_key) or match_key.startswith(query):
        return 70
    return 40 + min(len(match_key), 30)


def lookup_model(model_name):
    """
    在文档中查找某个大模型。

    返回: {found, notes, aliases, matched_key}
    没找到时 found=False,其余为空。
    """
    result = {"found": False, "notes": "", "aliases": [], "matched_key": ""}
    if not model_name:
        return result

    db = load_notes_db()
    if not db:
        return result

    base_name = os.path.basename(str(model_name).strip())
    nq = _normalize_key(base_name)
    nq_full = _normalize_key(model_name)

    best = None
    best_score = -1
    for key, entry in db.items():
        for q in (nq, nq_full):
            if key == q or key in q or q in key:
                sc = _score(key, q)
                if sc > best_score:
                    best_score = sc
                    best = (key, entry)
                break

    if best is None:
        return result

    key, entry = best
    result.update(
        found=True,
        notes=entry.get("notes", ""),
        aliases=entry.get("aliases", []),
        has_manual=bool(entry.get("has_manual", False)),
        matched_key=key,
    )
    return result


def save_notes_entry(model_name, notes):
    """
    把备注写回 model_notes.json(用户在节点文本框里手工修改时自动同步)。

    规则:
    - 文档里已有匹配条目 → 原地更新该条目的 notes(保留 aliases 等其他字段)
    - 没有匹配条目       → 按完整文件名新增
    - 文档不存在         → 在 ComfyUI 根目录新建一份
    - 原子写入(先写 .tmp 再 replace),不会写坏文档

    返回: (ok, path, message)
    """
    if not model_name or not str(model_name).strip():
        return False, get_db_path(), "未选择大模型文件,没有写入"

    path = _find_db_path()
    if not path:
        path = os.path.join(data_dir(), "model_notes.json")

    raw = {}
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except Exception as e:
            print(f"[H3 大模型加载器] 文档解析失败,为保护原文件不覆盖: {e}")
            return False, path, f"文档解析失败({e}),请手工检查该文件"
        if not isinstance(raw, dict):
            return False, path, "文档顶层不是 JSON 对象,请手工检查该文件"

    target = raw
    if "models" in raw and isinstance(raw.get("models"), dict):
        target = raw["models"]

    base = os.path.basename(str(model_name).strip())
    nk = _normalize_key(base)

    best_key = None
    best_score = -1
    for key in target:
        if str(key).startswith("_"):
            continue
        k = _normalize_key(key)
        if k and (k == nk or k in nk or nk in k):
            sc = _score(k, nk)
            if sc > best_score:
                best_score = sc
                best_key = key

    key_used = best_key or base
    old = target.get(key_used)
    if isinstance(old, dict):
        old["notes"] = str(notes or "").strip()
    else:
        target[key_used] = {"notes": str(notes or "").strip()}

    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return False, path, f"写入失败({e})"

    reload_db()
    return True, path, ("已更新条目「%s」" % key_used) if best_key else ("已新增条目「%s」" % key_used)


def save_auto_entry(model_name, auto_notes="", auto_source=""):
    """
    写入自动抓取/AI 摘要结果到 auto_notes 字段，绝不覆盖用户手工填写的 notes。
    """
    if not model_name or not str(model_name).strip():
        return False, get_db_path(), "未选择大模型文件"

    path = _find_db_path()
    if not path:
        path = os.path.join(data_dir(), "model_notes.json")

    raw = {}
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except Exception as e:
            return False, path, f"文档解析失败({e})"
        if not isinstance(raw, dict):
            return False, path, "文档顶层不是 JSON 对象"

    target = raw
    if "models" in raw and isinstance(raw.get("models"), dict):
        target = raw["models"]

    base = os.path.basename(str(model_name).strip())
    nk = _normalize_key(base)
    best_key = None
    best_score = -1
    for key in target:
        if str(key).startswith("_"):
            continue
        k = _normalize_key(key)
        if k and (k == nk or k in nk or nk in k):
            sc = _score(k, nk)
            if sc > best_score:
                best_score = sc
                best_key = key

    key_used = best_key or base
    old = target.get(key_used)
    if isinstance(old, str):
        old = {"notes": old}
    elif not isinstance(old, dict):
        old = {"notes": ""}

    if auto_notes:
        old["auto_notes"] = str(auto_notes).strip()
    if auto_source:
        old["auto_source"] = str(auto_source).strip()
    old["auto_updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    target[key_used] = old

    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return False, path, f"写入失败({e})"

    reload_db()
    return True, path, f"已自动补全「{key_used}」"


def get_db_path():
    """给 UI 显示用:当前实际生效的文档路径。"""
    return _find_db_path() or "(未找到 model_notes.json)"


def reload_db():
    """强制清缓存,下次调用重新读盘。UI 的刷新按钮用。"""
    _DB_CACHE.clear()
    _last_check.clear()
