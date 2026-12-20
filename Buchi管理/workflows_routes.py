# -*- coding: utf-8 -*-
"""
Buchi管理 - 工作流库后端路由
==============================
主库直接对接 ComfyUI 原生目录：<ComfyUI 根>/user/default/workflows 。
只读扫描 json，旁挂索引（收藏 / 标签 / 备注 / 最近打开）单独存
<数据根>/workflows_index.json，遵循「只补不覆盖」：
索引只写自己的字段，绝不改动任何工作流原文件。

差异化能力：解析每个工作流里真正引用的「底模 / LoRA」，并与
lora_notes.json / model_notes.json 关联，直接回答
「这个工作流需要哪些模型、我本地有没有、它们的备注是什么」。

路由：
    GET  /buchi_mgr/workflows/list    ?refresh=1
    GET  /buchi_mgr/workflows/detail  ?id=<相对路径>
    GET  /buchi_mgr/workflows/graph   ?id=<相对路径>   返回原始 json（供前端 loadGraphData）
    GET  /buchi_mgr/workflows/cover   ?id=<相对路径>   同名缩略图（可选）
    POST /buchi_mgr/workflows/meta    {id, fields:{fav,tags,note}}
    POST /buchi_mgr/workflows/mark-open {id}

绝不写入、改名、删除 workflows 目录中的任何文件。
"""
import json
import os
import threading
import time
import urllib.parse

try:
    import folder_paths
    from server import PromptServer
    from aiohttp import web
except Exception:
    folder_paths = None
    PromptServer = None
    web = None

try:  # 作为包的一部分加载（ComfyUI 正常路径）
    from . import storage
except ImportError:  # 离线单测直接跑本文件
    import storage

_WRITE_LOCK = threading.Lock()

_MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf")
_IMG_EXTS = (".png", ".jpg", ".jpeg", ".webp")

# models 根下这些目录不放模型权重，跳过扫描
_SKIP_DIRS = {"loras", "configs", "skills", "image", "Apt_File", "__pycache__"}

# 文本类节点：里面的字符串是提示词，不可能是模型引用
_TEXT_NODE_HINTS = ("text", "note", "string", "comment", "label")

# 节点类型 -> 类别。顺序重要：先判定 lora，再判定 model
def _model_dirs(root):
    """models 根下所有可能存放权重的子目录（动态枚举，避免漏目录导致误报缺失）。"""
    out = []
    try:
        for name in sorted(os.listdir(root)):
            if name in _SKIP_DIRS:
                continue
            p = os.path.join(root, name)
            if os.path.isdir(p):
                out.append(name)
    except OSError:
        pass
    return out


def _node_category(ntype):
    """粗分类：只用来决定依赖归到 LoRA 还是模型。"""
    t = str(ntype or "").lower()
    return "lora" if "lora" in t else "model"


# ---------------------------------------------------------------- 路径
def workflows_root():
    """原生工作流目录：<ComfyUI 根>/user/default/workflows 。"""
    return os.path.join(storage.comfy_root(), "user", "default", "workflows")


def _models_root():
    return os.path.join(storage.comfy_root(), "models")


def index_path():
    """旁挂索引：<数据根>/workflows_index.json 。"""
    return os.path.join(storage.data_root(), "workflows_index.json")


def _rel_id(rel):
    """统一 id 形态：正斜杠、无前导斜杠。"""
    s = str(rel or "").replace("\\", "/").strip()
    while s.startswith("/"):
        s = s[1:]
    return s


def _safe_join(root, rel):
    """把相对 id 安全拼到 root 下，阻断 .. 越界。"""
    if not root or not rel:
        return ""
    full = os.path.abspath(os.path.join(root, *_rel_id(rel).split("/")))
    base = os.path.abspath(root)
    if full != base and not full.startswith(base + os.sep):
        return ""
    return full


# ---------------------------------------------------------------- 库索引（底模 / LoRA）
_LIB_LOCK = threading.Lock()
_LIB = {"stamp": None, "builtAt": 0.0, "loras": {}, "models": {}}
_LIB_TTL = 120.0


def _norm_name(name):
    """文件名归一化：去目录、去后缀、小写 —— 与备注库、前端保持一致。"""
    s = str(name or "").replace("\\", "/").split("/")[-1].strip().lower()
    for ext in _MODEL_EXTS:
        if s.endswith(ext):
            s = s[: -len(ext)]
            break
    return s.strip()


def _walk_models(root, sub):
    """列某子目录下的模型文件，返回 [(rel_to_sub, abspath)]。"""
    base = os.path.join(root, sub)
    if not os.path.isdir(base):
        return []
    out = []
    for dirpath, _dirnames, filenames in os.walk(base):
        for fn in filenames:
            if fn.lower().endswith(_MODEL_EXTS):
                full = os.path.join(dirpath, fn)
                out.append((os.path.relpath(full, base).replace("\\", "/"), full))
    return out


def _build_lib():
    """构建 basename -> 相对路径 的索引（进程内缓存，60s 或目录变更后重建）。"""
    root = _models_root()
    loras_root = os.path.join(root, "loras")
    stamp = 0.0
    for p in (root, loras_root):
        try:
            stamp = max(stamp, os.stat(p).st_mtime)
        except OSError:
            pass
    with _LIB_LOCK:
        fresh = (_LIB["stamp"] == stamp and _LIB["loras"]
                 and (time.time() - _LIB["builtAt"]) < _LIB_TTL)
        if fresh:
            return _LIB

    loras, models = {}, {}
    for rel, full in _walk_models(root, "loras"):
        k = _norm_name(rel)
        if k and k not in loras:
            loras[k] = {"rel": rel, "full": full, "kind": "lora"}
    for sub in _model_dirs(root):
        for rel, full in _walk_models(root, sub):
            k = _norm_name(rel)
            if k and k not in models:
                models[k] = {"rel": sub + "/" + rel, "full": full, "kind": "model", "sub": sub}

    with _LIB_LOCK:
        _LIB["stamp"] = stamp
        _LIB["builtAt"] = time.time()
        _LIB["loras"] = loras
        _LIB["models"] = models
    return _LIB


def lib_invalidate():
    with _LIB_LOCK:
        _LIB["stamp"] = None
        _LIB["builtAt"] = 0.0


# ---------------------------------------------------------------- 备注库
def _load_notes(path):
    """读备注库，返回 {归一化键: {notes, trigger, weight, usage, hasManual}}。"""
    try:
        raw = storage.read_json_strict(path, default={}) or {}
    except Exception:
        raw = {}
    out = {}
    for k, v in raw.items():
        if str(k).startswith("_"):
            continue  # 注释键跳过
        if isinstance(v, dict):
            entry = {
                "notes": str(v.get("notes") or v.get("auto_notes") or "").strip(),
                "trigger": str(v.get("trigger") or v.get("auto_trigger") or "").strip(),
                "weight": str(v.get("weight") or v.get("weight_hint") or "").strip(),
                "usage": str(v.get("usage") or "").strip(),
                "hasManual": bool(str(v.get("notes") or "").strip() or str(v.get("trigger") or "").strip()),
            }
        else:
            entry = {"notes": str(v or "").strip(), "trigger": "", "weight": "", "usage": "", "hasManual": bool(str(v or "").strip())}
        if any(entry[k2] for k2 in ("notes", "trigger", "weight", "usage")):
            out[_norm_name(k)] = entry
    return out


# ---------------------------------------------------------------- 工作流解析
def _looks_like_model_path(s):
    """判断字符串是不是模型文件路径（过滤「自动选择」「bicubic」这类下拉占位值）。"""
    t = str(s or "").strip().replace("\\", "/")
    if not t or t.lower() in ("none", "null", "auto", "自动选择", "bicubic", "nearest-exact", "lanczos"):
        return False
    base = t.split("/")[-1]
    if base.lower().endswith(_MODEL_EXTS):
        return True
    return ("/" in t) and ("." in base) and len(base) > 3


def _iter_model_strings(wv):
    """从 widgets_values 里收集形似模型文件名的字符串。"""
    found = []

    def walk(o):
        if isinstance(o, str):
            s = o.strip()
            if s and s.lower().endswith(_MODEL_EXTS):
                found.append(s)
        elif isinstance(o, (list, tuple)):
            for x in o:
                walk(x)
        elif isinstance(o, dict):
            for x in o.values():
                walk(x)

    walk(wv)
    return found


def _parse_h3_lora(wv):
    """H3SmartLoRALoader：从 wv[1] 起每 6 个一组 (order, name, strength, enable, trigger, notes)。"""
    out = []
    if not isinstance(wv, list) or len(wv) < 7:
        return out
    i = 1
    while i + 5 < len(wv):
        name, strength, enable = wv[i + 1], wv[i + 2], wv[i + 3]
        if isinstance(name, str) and name.strip() and name.strip().lower() != "none":
            out.append({"raw": name.strip(), "strength": strength if isinstance(strength, (int, float)) else None,
                        "enabled": bool(enable)})
        i += 6
    return out


def _parse_h3_model(wv):
    """H3SmartModelLoader：wv[0]=数量，随后每 3 个一组 (name, enable, notes)。"""
    out = []
    if not isinstance(wv, list) or len(wv) < 4:
        return out
    i = 1
    while i + 2 < len(wv):
        name, enable = wv[i], wv[i + 1]
        if isinstance(name, str) and name.strip() and name.strip().lower() != "none":
            out.append({"raw": name.strip(), "enabled": bool(enable)})
        i += 3
    return out


def _parse_nodes(data):
    """解析工作流 json，返回节点清单 + 依赖清单（未做本地存在性判定）。"""
    nodes = data.get("nodes") or []
    if not isinstance(nodes, list):
        nodes = []

    node_list = []
    deps = []          # [{"raw", "kind", "from", "strength", "enabled"}]
    for n in nodes:
        if not isinstance(n, dict):
            continue
        ntype = str(n.get("type") or "")
        title = str(n.get("title") or "")
        mode = n.get("mode")
        node_list.append({"id": str(n.get("id")), "type": ntype, "title": title, "mode": mode})

        wv = n.get("widgets_values")
        cat = _node_category(ntype)
        tl = ntype.lower()
        is_loader = "loader" in tl
        is_text_node = any(h in tl for h in _TEXT_NODE_HINTS)
        picked = []
        if ntype == "H3SmartLoRALoader":
            for it in _parse_h3_lora(wv):
                picked.append(dict(it, kind="lora"))
        elif ntype == "H3SmartModelLoader":
            for it in _parse_h3_model(wv):
                picked.append(dict(it, kind="model"))
        elif cat == "lora" and isinstance(wv, list) and wv:
            # LoraLoader / LoraLoaderModelOnly：wv[0]=名称, wv[1]=强度
            if isinstance(wv[0], str):
                picked.append({"raw": wv[0].strip(), "kind": "lora",
                               "strength": wv[1] if len(wv) > 1 and isinstance(wv[1], (int, float)) else None,
                               "enabled": True})
        elif is_loader and isinstance(wv, list) and wv and isinstance(wv[0], str):
            # 各类原生加载器：第一个参数就是文件/模型名
            picked.append({"raw": wv[0].strip(), "kind": cat, "enabled": True})
        elif not is_text_node:
            # 兜底：只认带模型扩展名的字符串，提示词类节点不参与
            for s in _iter_model_strings(wv):
                picked.append({"raw": s, "kind": cat, "enabled": True})

        for p in picked:
            raw = str(p.get("raw") or "").strip()
            if not _looks_like_model_path(raw):
                continue
            p["raw"] = raw
            p["from"] = title or ntype
            deps.append(p)
    return node_list, deps


def _resolve_dep(dep, lib, notes_lora, notes_model):
    """把一条依赖解析成：类别 / 本地是否存在 / 备注 / 封面 URL。"""
    raw = dep.get("raw") or ""
    norm = _norm_name(raw)
    kind = dep.get("kind") or ""

    # 分类：显式类别优先，其次按文件名在两侧索引里命中情况判定
    hit = None
    if kind == "lora":
        hit = lib["loras"].get(norm)
    elif kind == "model":
        hit = lib["models"].get(norm)
    if hit is None:
        hit = lib["loras"].get(norm)
        if hit is not None:
            kind = "lora"
        else:
            hit = lib["models"].get(norm)
            if hit is not None:
                kind = "model"

    exists = bool(hit)
    if exists and hit.get("kind"):
        kind = hit["kind"]
    kind = kind or "model"

    notes = (notes_lora if kind == "lora" else notes_model).get(norm, {}) or {}
    rel = hit["rel"] if exists else raw.replace("\\", "/")
    cover_url = ""
    if exists:
        try:
            from . import covers as _covers
        except ImportError:
            try:
                import covers as _covers
            except Exception:
                _covers = None
        if _covers is not None and _covers.has_local_cover(hit["full"]):
            base = "/buchi_mgr/loras/cover?rel=" if kind == "lora" else "/buchi_mgr/models/cover?rel="
            cover_url = base + urllib.parse.quote(rel, safe="")

    size = 0
    if exists:
        try:
            size = os.path.getsize(hit["full"])
        except OSError:
            size = 0

    return {
        "raw": raw,
        "name": raw.replace("\\", "/").split("/")[-1],
        "stem": os.path.splitext(raw.replace("\\", "/").split("/")[-1])[0],
        "kind": kind or "model",
        "exists": exists,
        "id": rel,
        "sub": hit.get("sub", "") if exists else "",
        "size": size,
        "sizeText": _size_text(size) if size else "",
        "strength": dep.get("strength"),
        "enabled": bool(dep.get("enabled", True)),
        "from": dep.get("from", ""),
        "notes": notes.get("notes", ""),
        "trigger": notes.get("trigger", ""),
        "hasNote": bool(notes.get("notes") or notes.get("trigger")),
        "coverUrl": cover_url,
        "missing": not exists,
        "explicit": bool(dep.get("kind")),   # 类别是否由节点类型明确给出
    }


def _size_text(n):
    try:
        n = float(n or 0)
    except (TypeError, ValueError):
        return ""
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return ("%d %s" % (n, unit)) if unit == "B" else ("%.1f %s" % (n, unit))
        n /= 1024.0
    return ""


# ---------------------------------------------------------------- 扫描与缓存
_SCAN_LOCK = threading.Lock()
_SCAN_CACHE = {"sig": "", "items": []}


def _scan_sig():
    root = workflows_root()
    if not os.path.isdir(root):
        return ""
    parts = []
    for dirpath, _dn, filenames in os.walk(root):
        for fn in filenames:
            if fn.lower().endswith(".json"):
                p = os.path.join(dirpath, fn)
                try:
                    st = os.stat(p)
                    parts.append("%s|%d|%d" % (p, st.st_size, int(st.st_mtime)))
                except OSError:
                    pass
    parts.sort()
    return str(hash("\n".join(parts)))


def _load_index():
    try:
        d = storage.read_json_strict(index_path(), default={}) or {}
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _scan(refresh=False):
    """扫描工作流目录，返回 [{id, name, dir, mtime, size, nodeCount, loraCount, modelCount, missing}]。"""
    sig = _scan_sig()
    with _SCAN_LOCK:
        if not refresh and _SCAN_CACHE["sig"] == sig and _SCAN_CACHE["items"]:
            return _SCAN_CACHE["items"]

    root = workflows_root()
    lib = _build_lib()
    notes_lora = _load_notes(storage.lora_notes_path())
    notes_model = _load_notes(storage.model_notes_path())
    index = _load_index()

    items = []
    if os.path.isdir(root):
        for dirpath, _dirnames, filenames in os.walk(root):
            for fn in filenames:
                if not fn.lower().endswith(".json"):
                    continue
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, root).replace("\\", "/")
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                try:
                    with open(full, "r", encoding="utf-8") as f:
                        data = json.load(f)
                except Exception:
                    continue
                if not isinstance(data, dict) or "nodes" not in data:
                    continue  # 不是工作流（可能是别的 json）

                node_list, deps = _parse_nodes(data)
                loras, models = {}, {}
                for d in deps:
                    r = _resolve_dep(d, lib, notes_lora, notes_model)
                    bucket = loras if r["kind"] == "lora" else models
                    key = r["stem"].lower()
                    if key in bucket:
                        bucket[key]["refs"] += 1
                    else:
                        bucket[key] = dict(r, refs=1)
                lora_list = list(loras.values())
                model_list = list(models.values())
                # 同一文件被 LoRA 节点与普通加载器同时引用时，统一留在 LoRA 一侧
                lora_keys = {x["stem"].lower() for x in lora_list}
                model_list = [x for x in model_list
                              if not (x["stem"].lower() in lora_keys and not x["explicit"])]
                missing_models = sum(1 for x in lora_list + model_list if x["missing"])
                # 检测缺失节点（排除前端虚拟节点）
                _BUILTIN_VIRTUAL = {
                    "Reroute", "Note", "MarkdownNote", "PrimitiveNode",
                    "SetNode", "GetNode", "RgthreeAnySwitch", "Fast Groups Bypasser (rgthree)",
                    "Fast Groups Muter (rgthree)", "Label (rgthree)", "Bookmark (rgthree)",
                }
                missing_nodes = 0
                try:
                    import nodes as _comfy_nodes
                    _loaded_nodes = set(getattr(_comfy_nodes, "NODE_CLASS_MAPPINGS", {}).keys())
                    if _loaded_nodes:
                        for _n in node_list:
                            _nt = str(_n.get("type") or "")
                            if not _nt or _nt in _BUILTIN_VIRTUAL or _nt.startswith("workflow/"):
                                continue
                            if _nt not in _loaded_nodes:
                                missing_nodes += 1
                except Exception:
                    pass
                missing = missing_models + missing_nodes
                meta = index.get(rel) or {}

                # 缩略图：同目录同名图片
                thumb = ""
                stem = os.path.splitext(full)[0]
                for ext in _IMG_EXTS:
                    if os.path.isfile(stem + ext):
                        thumb = "/buchi_mgr/workflows/cover?id=" + urllib.parse.quote(rel, safe="")
                        break

                items.append({
                    "id": rel,
                    "name": fn,
                    "stem": os.path.splitext(fn)[0],
                    "dir": os.path.dirname(rel) or "",
                    "base": (rel.split("/")[0] if "/" in rel else ""),
                    "size": st.st_size,
                    "sizeText": _size_text(st.st_size),
                    "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
                    "mtimeTs": int(st.st_mtime),
                    "nodeCount": len(node_list),
                    "loraCount": len(lora_list),
                    "modelCount": len(model_list),
                    "missing": missing,
                    "missingModels": missing_models,
                    "missingNodes": missing_nodes,
                    "thumb": thumb,
                    "fav": bool(meta.get("fav")),
                    "tags": meta.get("tags") or [],
                    "note": str(meta.get("note") or ""),
                    "lastOpen": meta.get("lastOpen") or "",
                    "_deps": {"loras": lora_list, "models": model_list},
                    "_nodes": node_list,
                })

    items.sort(key=lambda x: (-x["mtimeTs"], x["name"].lower()))
    with _SCAN_LOCK:
        _SCAN_CACHE["sig"] = sig
        _SCAN_CACHE["items"] = items
    return items


def _public(it):
    d = {k: v for k, v in it.items() if not k.startswith("_")}
    return d


# ---------------------------------------------------------------- 写索引（只写自己的字段）
def _write_index(rel, patch):
    rel = _rel_id(rel)
    if not rel:
        return False, "missing id"
    with _WRITE_LOCK:
        try:
            doc = _load_index()
            cur = doc.get(rel)
            if not isinstance(cur, dict):
                cur = {}
            allowed = ("fav", "tags", "note", "lastOpen")
            for k, v in (patch or {}).items():
                if k in allowed:
                    cur[k] = v
            cur["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            doc[rel] = cur
            storage.atomic_write_json(index_path(), doc, backup=True)
            return True, ""
        except Exception as e:
            return False, str(e)


# ---------------------------------------------------------------- 路由
def register_workflow_routes():
    if PromptServer is None or web is None:
        try:
            print("[Buchi管理] PromptServer / aiohttp 不可用，工作流路由未注册")
        except Exception:
            pass
        return

    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/workflows/list")
    async def buchi_mgr_workflows_list(request):
        refresh = (request.query.get("refresh") or "") in ("1", "true", "yes")
        if refresh:
            lib_invalidate()
        try:
            items = await __import__("asyncio").to_thread(_scan, refresh)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

        dirs = {}
        for it in items:
            d = it["dir"]
            dirs[d] = dirs.get(d, 0) + 1
        dir_list = sorted(({"name": k or "(根目录)", "dir": k, "count": v} for k, v in dirs.items()),
                          key=lambda x: (-x["count"], x["name"]))
        return web.json_response({
            "ok": True,
            "root": workflows_root(),
            "total": len(items),
            "dirs": dir_list,
            "items": [_public(it) for it in items],
            "indexPath": index_path(),
        })

    @routes.get("/buchi_mgr/workflows/detail")
    async def buchi_mgr_workflows_detail(request):
        rel = _rel_id(request.query.get("id"))
        full = _safe_join(workflows_root(), rel)
        if not full or not os.path.isfile(full):
            return web.json_response({"ok": False, "error": "找不到该工作流"}, status=404)
        try:
            items = _scan()
            cur = next((x for x in items if x["id"] == rel), None)
            if cur is None:
                with open(full, "r", encoding="utf-8") as f:
                    data = json.load(f)
                node_list, deps = _parse_nodes(data)
                lib = _build_lib()
                nl, nm = _load_notes(storage.lora_notes_path()), _load_notes(storage.model_notes_path())
                cur = {
                    "id": rel, "name": os.path.basename(rel), "dir": os.path.dirname(rel) or "",
                    "nodeCount": len(node_list),
                    "_nodes": node_list,
                    "_deps": {
                        "loras": [_resolve_dep(d, lib, nl, nm) for d in deps if d.get("kind") == "lora"],
                        "models": [_resolve_dep(d, lib, nl, nm) for d in deps if d.get("kind") != "lora"],
                    },
                    "mtime": "", "sizeText": "", "loraCount": 0, "modelCount": 0, "missing": 0,
                }
            out = _public(cur)
            out["nodes"] = cur.get("_nodes") or []
            out["deps"] = cur.get("_deps") or {"loras": [], "models": []}
            # 依赖的类型分布 / 缺失统计
            all_deps = out["deps"]["loras"] + out["deps"]["models"]
            out["deps"]["missing"] = [x for x in all_deps if x["missing"]]
            out["deps"]["existsCount"] = sum(1 for x in all_deps if not x["missing"])
            return web.json_response({"ok": True, **out})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.get("/buchi_mgr/workflows/graph")
    async def buchi_mgr_workflows_graph(request):
        """返回工作流原始 json，前端直接 app.loadGraphData()。"""
        rel = _rel_id(request.query.get("id"))
        full = _safe_join(workflows_root(), rel)
        if not full or not os.path.isfile(full):
            return web.json_response({"ok": False, "error": "找不到该工作流"}, status=404)
        try:
            with open(full, "r", encoding="utf-8") as f:
                data = json.load(f)
            return web.json_response({"ok": True, "id": rel, "graph": data})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.get("/buchi_mgr/workflows/cover")
    async def buchi_mgr_workflows_cover(request):
        rel = _rel_id(request.query.get("id"))
        full = _safe_join(workflows_root(), rel)
        if not full or not os.path.isfile(full):
            return web.Response(status=404, text="not found")
        stem = os.path.splitext(full)[0]
        for ext in _IMG_EXTS:
            cand = stem + ext
            if os.path.isfile(cand):
                mime = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}.get(ext[1:], "image/png")
                try:
                    with open(cand, "rb") as f:
                        return web.Response(body=f.read(), content_type=mime)
                except Exception:
                    break
        return web.Response(status=404, text="no cover")

    @routes.post("/buchi_mgr/workflows/set_cover")
    async def buchi_mgr_workflows_set_cover(request):
        try:
            body = await request.json()
            wf_id = _rel_id(body.get("workflow_id") or "")
            wf_name = str(body.get("workflow_name") or "").strip().replace("\\", "/")
            image_rel = _rel_id(body.get("image_rel") or "")
            if not image_rel:
                return web.json_response({"ok": False, "error": "缺少图片路径"}, status=400)
            import folder_paths as _fp
            import shutil
            out_dir = _fp.get_output_directory()
            src_img = _safe_join(out_dir, image_rel)
            if not src_img or not os.path.isfile(src_img):
                return web.json_response({"ok": False, "error": "源图片不存在"}, status=404)

            root = workflows_root()
            target_full = ""
            target_rel = ""
            if wf_id:
                cand = _safe_join(root, wf_id)
                if cand and os.path.isfile(cand):
                    target_full, target_rel = cand, wf_id
            if not target_full and wf_name:
                # 优先精确路径匹配，其次按文件名/stem 匹配
                cand = _safe_join(root, wf_name if wf_name.lower().endswith(".json") else wf_name + ".json")
                if cand and os.path.isfile(cand):
                    target_full, target_rel = cand, os.path.relpath(cand, root).replace("\\", "/")
                else:
                    base_target = os.path.splitext(os.path.basename(wf_name))[0].lower()
                    for dp, _, fns in os.walk(root):
                        for fn in fns:
                            if not fn.lower().endswith(".json"):
                                continue
                            if os.path.splitext(fn)[0].lower() == base_target:
                                target_full = os.path.join(dp, fn)
                                target_rel = os.path.relpath(target_full, root).replace("\\", "/")
                                break
                        if target_full:
                            break
            if not target_full:
                return web.json_response({"ok": False, "error": "未找到对应的本地工作流文件（请先保存当前工作流到工作流库）"}, status=404)

            ext = os.path.splitext(src_img)[1].lower()
            if ext not in _IMG_EXTS:
                ext = ".png"
            stem = os.path.splitext(target_full)[0]
            # 清理旧的不同后缀封面，避免缓存读到旧图
            for old_ext in _IMG_EXTS:
                old_p = stem + old_ext
                if old_p != stem + ext and os.path.isfile(old_p):
                    try:
                        os.remove(old_p)
                    except Exception:
                        pass
            shutil.copy2(src_img, stem + ext)
            with _SCAN_LOCK:
                _SCAN_CACHE["sig"] = None
            return web.json_response({"ok": True, "workflow": os.path.basename(target_full), "id": target_rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/workflows/meta")
    async def buchi_mgr_workflows_meta(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)
        rel = _rel_id(body.get("id"))
        fields = body.get("fields") or {}
        ok, err = _write_index(rel, fields)
        if not ok:
            return web.json_response({"ok": False, "error": err}, status=400)
        # 只刷新内存里的收藏/标签，不必重扫全库
        with _SCAN_LOCK:
            for it in _SCAN_CACHE["items"]:
                if it["id"] == rel:
                    if "fav" in fields:
                        it["fav"] = bool(fields["fav"])
                    if "tags" in fields:
                        it["tags"] = fields["tags"] or []
                    if "note" in fields:
                        it["note"] = str(fields["note"] or "")
        return web.json_response({"ok": True, "indexPath": index_path()})

    @routes.post("/buchi_mgr/workflows/mark-open")
    async def buchi_mgr_workflows_mark_open(request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        rel = _rel_id(body.get("id"))
        ok, err = _write_index(rel, {"lastOpen": time.strftime("%Y-%m-%d %H:%M")})
        return web.json_response({"ok": ok, "error": err})

    @routes.post("/buchi_mgr/workflows/dups")
    async def buchi_mgr_workflows_dups(request):
        import hashlib
        root = workflows_root()
        if not os.path.isdir(root):
            return web.json_response({"ok": True, "totalFiles": 0, "dupGroups": [], "sameNameGroups": []})
        by_hash = {}
        by_name = {}
        total_files = 0
        for dirpath, _, filenames in os.walk(root):
            for fn in filenames:
                if not fn.lower().endswith(".json"):
                    continue
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, root).replace("\\", "/")
                try:
                    st = os.stat(full)
                    with open(full, "rb") as f:
                        h = hashlib.sha256(f.read()).hexdigest()
                except Exception:
                    continue
                total_files += 1
                item = {
                    "id": rel,
                    "name": fn,
                    "fullPath": full,
                    "size": st.st_size,
                    "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
                }
                by_hash.setdefault(h, []).append(item)
                by_name.setdefault(fn.lower(), []).append(item)

        def _fmt_sz(n):
            if n >= 1024 * 1024:
                return f"{round(n / (1024 * 1024))}M"
            return f"{max(1, round(n / 1024))}K"

        dup_groups = []
        for h, items in by_hash.items():
            if len(items) < 2:
                continue
            items.sort(key=lambda x: x["id"].lower())
            sz = items[0]["size"]
            dup_groups.append({
                "hash": h[:12],
                "size": sz,
                "sizeText": _fmt_sz(sz),
                "wasted": _fmt_sz(sz * (len(items) - 1)),
                "items": items,
            })
        dup_groups.sort(key=lambda g: g["size"] * (len(g["items"]) - 1), reverse=True)

        same_name_groups = []
        for _, items in by_name.items():
            if len(items) < 2:
                continue
            items.sort(key=lambda x: x["id"].lower())
            same_name_groups.append({
                "name": items[0]["name"],
                "count": len(items),
                "items": items,
            })
        same_name_groups.sort(key=lambda g: g["count"], reverse=True)

        return web.json_response({
            "ok": True,
            "totalFiles": total_files,
            "dupGroups": dup_groups,
            "sameNameGroups": same_name_groups,
        })

    @routes.post("/buchi_mgr/workflows/open_dir")
    async def buchi_mgr_workflows_open_dir(request):
        import subprocess
        try:
            body = await request.json()
        except Exception:
            body = {}
        rel = _rel_id(body.get("id"))
        full = _safe_join(workflows_root(), rel)
        if not full or not os.path.exists(full):
            return web.json_response({"ok": False, "error": "路径不存在"}, status=404)
        try:
            if os.name == "nt":
                if os.path.isfile(full):
                    subprocess.Popen(["explorer", "/select,", os.path.abspath(full)])
                else:
                    os.startfile(os.path.abspath(full))
            return web.json_response({"ok": True})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/workflows/trash")
    async def buchi_mgr_workflows_trash(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)
        rel = _rel_id(body.get("id"))
        full = _safe_join(workflows_root(), rel)
        if not full or not os.path.isfile(full):
            return web.json_response({"ok": False, "error": "工作流文件不存在"}, status=404)
        try:
            try:
                from .fs_routes import _send_to_recycle_bin
            except ImportError:
                from fs_routes import _send_to_recycle_bin
            _send_to_recycle_bin(full)
            with _SCAN_LOCK:
                _SCAN_CACHE["ts"] = 0.0
            return web.json_response({"ok": True})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
