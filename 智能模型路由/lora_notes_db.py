# -*- coding: utf-8 -*-
"""
lora_notes_db.py
================
H3 Smart LoRA Loader 的手工维护数据源。

设计目标
--------
safetensors 的 metadata 里通常没有触发词(实测本机 117 个 LoRA 命中 0 个),
所以触发词来源改为「用户自己维护的一份 JSON 文档」。
用户想加哪个 LoRA 的触发词,直接改这个文件即可,不用碰任何权重文件。

文档位置(按优先级查找,第一个存在的生效)
----------------------------------------
1. ComfyUI 根目录        lora_notes.json
2. 本插件目录            lora_notes.json
3. 环境变量H3_LORA_NOTES 指向的任意路径

文档格式
--------
最简形式 —— 只写触发词:

    {
      "wushu_action.safetensors": "wushu_action"
    }

完整形式 —— 触发词 + 使用注意事项:

    {
      "joker141.safetensors": {
        "trigger": "joker141",
        "notes": "建议权重 0.6~0.8,过高会破坏画面构图。\n配合 H3 使用时 clip 建议 0.5。",
        "aliases": ["joker141_style", "JOKER141 Bunny"],
        "weight_hint": "0.6-0.8"
      }
    }

key 的匹配规则
-------------
key 可以写成文件名(推荐)、去掉后缀的文件名、或文件名的任意一部分,
都会做大小写不敏感的包含匹配。所以 "joker141" 也能匹配
"JOKER141 Bunny_weapon_combatV1（武器战斗）.safetensors"。

注意事项会自动显示在节点下方的文本框里。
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
    env = os.environ.get("H3_LORA_NOTES")
    if env:
        paths.append(env)

    # 2. ComfyUI 根目录 —— 也就是 folder_paths.py 所在的那一层。
    #    插件可能直接放在 custom_nodes/ 下，也可能收在工具箱里再深一层，
    #    所以按事实算，不靠数目录层数。
    here = os.path.dirname(os.path.abspath(__file__))          # .../custom_nodes/<任意层级>/ComfyUI-Smart-Buchi
    paths.append(os.path.join(data_dir(), "lora_notes.json"))
    paths.append(os.path.join(comfy_root(), "lora_notes.json"))  # 老位置（兼容未迁移环境）

    # 3. 本插件目录
    paths.append(os.path.join(here, "lora_notes.json"))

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

    返回: {归一化key: {trigger, notes, aliases, weight_hint}}
    读不到或格式错误时返回空 dict,**绝不抛异常** —— 一个坏文件不该让整个工作流停下。
    """
    path = _find_db_path()
    if not path:
        return {}

    now = time.time()
    # 同一秒内重复读直接用缓存,避免同一次工作流里反复 stat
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

    # 解析
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        print(f"[H3 Smart LoRA] lora_notes.json 解析失败,已忽略: {e}")
        return {}

    if not isinstance(raw, dict):
        print("[H3 Smart LoRA] lora_notes.json 顶层必须是 JSON 对象,已忽略")
        return {}

    # 兼容两种顶层结构:直接映射,或 {"loras": {...}}
    if "loras" in raw and isinstance(raw["loras"], dict):
        raw = raw["loras"]

    db = {}
    for key, val in raw.items():
        # 跳过注释性字段
        if str(key).startswith("_"):
            continue
        nk = _normalize_key(key)
        if not nk:
            continue

        if isinstance(val, str):
            # 简写:只给触发词
            db[nk] = {
                "trigger": val, "notes": "", "aliases": [], "weight_hint": "",
                "has_manual": bool(val.strip()),
            }
        elif isinstance(val, dict):
            trigger = val.get("trigger", val.get("triggers", ""))
            if isinstance(trigger, list):
                trigger = ", ".join(str(t) for t in trigger)
            manual_trigger = str(trigger or "").strip()
            manual_notes = str(val.get("notes", val.get("note", "")) or "").strip()
            manual_weight = str(val.get("weight_hint", "") or "").strip()
            auto_trigger = str(val.get("auto_trigger", "") or "").strip()
            auto_notes = str(val.get("auto_notes", "") or "").strip()
            auto_weight = str(val.get("auto_weight_hint", "") or "").strip()
            aliases = val.get("aliases", [])
            if isinstance(aliases, str):
                aliases = [aliases]
            db[nk] = {
                "trigger": manual_trigger or auto_trigger,
                "notes": manual_notes or auto_notes,
                "aliases": [str(a) for a in aliases if a],
                "weight_hint": manual_weight or auto_weight,
                "has_manual": bool(manual_trigger or manual_notes),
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
    # 长的 key 更具体
    return 40 + min(len(match_key), 30)


def lookup_lora(lora_name):
    """
    在文档中查找某个 LoRA。

    返回: {found: bool, trigger: str, notes: str, aliases: list, matched_key: str, weight_hint: str}
    没找到时 found=False,其余为空 —— 调用方据此显示 None,不报错。
    """
    result = {
        "found": False,
        "trigger": "",
        "notes": "",
        "aliases": [],
        "matched_key": "",
        "weight_hint": "",
    }
    if not lora_name:
        return result

    db = load_notes_db()
    if not db:
        return result

    # 完整文件名(含子目录)先试,再试纯文件名
    base_name = os.path.basename(str(lora_name).strip())
    nq = _normalize_key(base_name)
    nq_full = _normalize_key(lora_name)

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
        trigger=entry.get("trigger", ""),
        notes=entry.get("notes", ""),
        aliases=entry.get("aliases", []),
        weight_hint=entry.get("weight_hint", ""),
        has_manual=bool(entry.get("has_manual", False)),
        matched_key=key,
    )
    return result


def save_notes_entry(lora_name, trigger, notes):
    """
    把触发词/使用说明写回 lora_notes.json(用户在节点文本框里手工修改时自动同步)。

    规则:
    - 文档里已有匹配条目 → 原地更新该条目(保留 aliases / weight_hint 等其他字段)
    - 没有匹配条目       → 按完整文件名新增
    - 文档不存在         → 在 ComfyUI 根目录新建一份
    - 原子写入(先写 .tmp 再 replace),不会写坏文档

    返回: (ok: bool, path: str, message: str)
    """
    if not lora_name or not str(lora_name).strip():
        return False, get_db_path(), "未选择 LoRA 文件,没有写入"

    path = _find_db_path()
    if not path:
        # 文档还不存在:默认建在 ComfyUI 根目录(与读取优先级第 1 位一致)
        path = os.path.join(data_dir(), "lora_notes.json")

    raw = {}
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except Exception as e:
            print(f"[H3 Smart LoRA] 文档解析失败,为保护原文件不覆盖: {e}")
            return False, path, f"文档解析失败({e}),请手工检查该文件"
        if not isinstance(raw, dict):
            return False, path, "文档顶层不是 JSON 对象,请手工检查该文件"

    # 兼容 {"loras": {...}} 包装结构:直接改内层,外层结构原样保留
    target = raw
    if "loras" in raw and isinstance(raw.get("loras"), dict):
        target = raw["loras"]

    base = os.path.basename(str(lora_name).strip())
    nk = _normalize_key(base)

    # 找最匹配的现有 key(与 lookup_lora 相同的包含匹配规则)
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
        old["trigger"] = str(trigger or "").strip()
        old["notes"] = str(notes or "").strip()
    else:
        target[key_used] = {
            "trigger": str(trigger or "").strip(),
            "notes": str(notes or "").strip(),
        }

    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return False, path, f"写入失败({e})"

    reload_db()
    return True, path, ("已更新条目「%s」" % key_used) if best_key else ("已新增条目「%s」" % key_used)


def save_auto_entry(lora_name, auto_trigger="", auto_notes="", auto_weight_hint="", auto_source=""):
    """
    写入自动抓取/AI 摘要结果到 auto_* 字段，绝不覆盖用户手工填写的 trigger / notes。
    """
    if not lora_name or not str(lora_name).strip():
        return False, get_db_path(), "未选择 LoRA 文件"

    path = _find_db_path()
    if not path:
        path = os.path.join(data_dir(), "lora_notes.json")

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
    if "loras" in raw and isinstance(raw.get("loras"), dict):
        target = raw["loras"]

    base = os.path.basename(str(lora_name).strip())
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
        old = {"trigger": old, "notes": ""}
    elif not isinstance(old, dict):
        old = {"trigger": "", "notes": ""}

    if auto_trigger:
        old["auto_trigger"] = str(auto_trigger).strip()
    if auto_notes:
        old["auto_notes"] = str(auto_notes).strip()
    if auto_weight_hint:
        old["auto_weight_hint"] = str(auto_weight_hint).strip()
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
    return _find_db_path() or "(未找到 lora_notes.json)"


def reload_db():
    """强制清缓存,下次调用重新读盘。UI 的刷新按钮用。"""
    _DB_CACHE.clear()
    _last_check.clear()
