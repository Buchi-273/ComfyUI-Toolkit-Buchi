# -*- coding: utf-8 -*-
"""
Buchi管理 - 轻量插件管理后端路由（V2.0 冻结版）
================================================
严格遵循 V2.0 设计冻结书边界：
  保留四项核心能力：
    1. 本地插件扫描（custom_nodes 目录清单与启用/禁用状态）
    2. 插件节点列表（基于已加载 NODE_CLASS_MAPPINGS 精确映射）
    3. 个人备注、使用说明与注意事项（独立 JSON 持久化，保护手写内容）
    4. 工作流引用反查（只读扫描 workflows 目录，精确统计引用）
  绝不做：在线安装、一键更新、Python 依赖安装/修复、自动改配置、卸载。

路由：
    GET  /buchi_mgr/plugins/list   ?refresh=1
    POST /buchi_mgr/plugins/meta   { id, note, guide, caution }
"""
import configparser
import inspect
import json
import os
import re
import threading
import time

try:
    from server import PromptServer
    from aiohttp import web
except Exception:
    PromptServer = None
    web = None

try:
    import nodes as comfy_nodes
except Exception:
    comfy_nodes = None

try:
    from . import storage
except ImportError:
    import storage

_LOCK = threading.Lock()
_CACHE = {"ts": 0.0, "data": None}
_CACHE_TTL = 20.0

_SKIP_NAMES = {"__pycache__", ".git", ".vscode", ".idea", "example_node.py.example"}


def _load_builtin_zh():
    """加载随插件打包的内置一句话中文简介词典（键统一转小写）。"""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "builtin_plugin_zh.json")
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}
        return {
            str(k).strip().lower(): str(v).strip()
            for k, v in raw.items()
            if k and not str(k).startswith("_") and isinstance(v, str) and v.strip()
        }
    except Exception:
        return {}


def _lookup_builtin_zh(builtin_map, clean_name, repo_url=""):
    """按目录名或 GitHub 仓库名忽略大小写查找内置中文简介。"""
    if not builtin_map:
        return ""
    hit = builtin_map.get(str(clean_name or "").strip().lower())
    if hit:
        return hit
    if repo_url:
        rk = str(repo_url).strip().rstrip("/")
        if rk.lower().endswith(".git"):
            rk = rk[:-4]
        repo_name = rk.rsplit("/", 1)[-1].lower()
        if repo_name:
            return builtin_map.get(repo_name, "")
    return ""


def _notes_path():
    base = os.path.join(storage.data_root(), storage.PLUGIN_DIR_NAME)
    os.makedirs(base, exist_ok=True)
    return os.path.join(base, "plugin_notes.json")


def _load_notes():
    path = _notes_path()
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_notes(data):
    path = _notes_path()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _read_git_info(plugin_dir):
    """只读解析 .git/config，获取仓库来源与作者，不调用外部 git 进程。"""
    cfg_path = os.path.join(plugin_dir, ".git", "config")
    if not os.path.isfile(cfg_path):
        return "", ""
    try:
        cp = configparser.ConfigParser()
        cp.read(cfg_path, encoding="utf-8")
        url = ""
        for sec in cp.sections():
            if sec.startswith('remote "'):
                url = cp.get(sec, "url", fallback="").strip()
                if url:
                    break
        author = ""
        if url:
            m = re.search(r"(?:github\.com|gitee\.com|gitlab\.com)[:/]([^/]+)/", url, re.I)
            if m:
                author = m.group(1)
        return url, author
    except Exception:
        return "", ""


def _read_readme_preview(plugin_dir, max_chars=4000):
    """优先读取中文 README，其次 README.md，截取前 max_chars 字供抽屉预览。"""
    candidates = [
        "README_zh.md", "README_CN.md", "README.zh.md", "README.zh-CN.md",
        "readme_zh.md", "README.md", "readme.md", "README.txt",
    ]
    for name in candidates:
        p = os.path.join(plugin_dir, name)
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8", errors="ignore") as f:
                    txt = f.read(max_chars + 1).strip()
                if len(txt) > max_chars:
                    txt = txt[:max_chars].rstrip() + "\n\n……（内容较长，已截取前 4000 字）"
                return txt
            except Exception:
                continue
    return ""


def _read_pyproject_desc(plugin_dir):
    """轻量读取 pyproject.toml 中的 description/version（只读）。"""
    pp = os.path.join(plugin_dir, "pyproject.toml")
    if not os.path.isfile(pp):
        return "", ""
    try:
        with open(pp, "r", encoding="utf-8", errors="ignore") as f:
            txt = f.read(8192)
        ver_m = re.search(r'(?m)^\s*version\s*=\s*["\']([^"\']+)["\']', txt)
        desc_m = re.search(r'(?m)^\s*description\s*=\s*["\']([^"\']+)["\']', txt)
        return (ver_m.group(1).strip() if ver_m else ""), (desc_m.group(1).strip() if desc_m else "")
    except Exception:
        return "", ""


def _map_loaded_nodes(custom_nodes_dir):
    """
    通过 inspect.getfile 将已加载的 NODE_CLASS_MAPPINGS 精确映射到 custom_nodes/<dir_name>。
    返回：{ dir_name_lower: [ {type, displayName, category} ] }
    """
    mapping = {}
    if comfy_nodes is None:
        return mapping
    cls_map = getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", None) or {}
    disp_map = getattr(comfy_nodes, "NODE_DISPLAY_NAME_MAPPINGS", None) or {}
    cn_norm = os.path.normcase(os.path.abspath(custom_nodes_dir))
    cn_prefix = cn_norm + os.sep

    for node_type, cls in cls_map.items():
        try:
            src = inspect.getfile(cls)
        except Exception:
            continue
        src_norm = os.path.normcase(os.path.abspath(src))
        if not src_norm.startswith(cn_prefix):
            continue
        rel = src_norm[len(cn_prefix):]
        top_dir = rel.split(os.sep, 1)[0]
        if not top_dir:
            continue
        cat = str(getattr(cls, "CATEGORY", "") or "").strip()
        disp = str(disp_map.get(node_type) or node_type)
        mapping.setdefault(top_dir, []).append({
            "type": str(node_type),
            "displayName": disp,
            "category": cat,
        })
    for k in mapping:
        mapping[k].sort(key=lambda x: (x["category"], x["displayName"]))
    return mapping


def _collect_wf_node_types(data):
    """从工作流 JSON 中提取所有节点 type（兼容顶层 nodes 与 definitions.subgraphs）。"""
    found = set()
    if not isinstance(data, dict):
        return found

    def _walk_nodes(arr):
        if not isinstance(arr, list):
            return
        for n in arr:
            if isinstance(n, dict):
                t = n.get("type")
                if isinstance(t, str) and t.strip():
                    found.add(t.strip())

    _walk_nodes(data.get("nodes"))
    defs = data.get("definitions")
    if isinstance(defs, dict):
        sgs = defs.get("subgraphs")
        if isinstance(sgs, list):
            for sg in sgs:
                if isinstance(sg, dict):
                    _walk_nodes(sg.get("nodes"))
    return found


def _scan_workflow_refs(node_to_plugin):
    """
    只读扫描 <comfy_root>/user/default/workflows 下的 .json，
    统计每个插件被哪些工作流引用、引用了哪些节点。
    返回：{ plugin_dir_lower: [ {wfId, wfName, nodes, count} ] }
    """
    refs = {}
    wf_root = os.path.join(storage.comfy_root(), "user", "default", "workflows")
    if not os.path.isdir(wf_root) or not node_to_plugin:
        return refs

    for dirpath, _, filenames in os.walk(wf_root):
        for fn in filenames:
            if not fn.lower().endswith(".json"):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, wf_root).replace("\\", "/")
            try:
                with open(full, "r", encoding="utf-8", errors="ignore") as f:
                    data = json.load(f)
            except Exception:
                continue
            used_types = _collect_wf_node_types(data)
            if not used_types:
                continue
            per_plugin = {}
            for nt in used_types:
                pk = node_to_plugin.get(nt)
                if pk:
                    per_plugin.setdefault(pk, []).append(nt)
            wf_name = os.path.splitext(fn)[0]
            for pk, nlist in per_plugin.items():
                nlist.sort()
                refs.setdefault(pk, []).append({
                    "wfId": rel,
                    "wfName": wf_name,
                    "nodes": nlist,
                    "count": len(nlist),
                })

    for pk in refs:
        refs[pk].sort(key=lambda x: (-x["count"], x["wfName"].lower()))
    return refs


def _load_github_stats():
    """从本地 ComfyUI-Manager 缓存读取 GitHub stars（不联网）。"""
    root = storage.comfy_root()
    candidates = []
    cache_dir = os.path.join(root, "user", "__manager", "cache")
    if os.path.isdir(cache_dir):
        try:
            for fn in os.listdir(cache_dir):
                if "github-stats" in fn.lower() and fn.lower().endswith(".json"):
                    full = os.path.join(cache_dir, fn)
                    candidates.append((os.path.getmtime(full), full))
        except Exception:
            pass
    for rel in [
        os.path.join("custom_nodes", "ComfyUI-Manager", "github-stats-cache.json"),
        os.path.join("custom_nodes", "ComfyUI-Manager", "github-stats.json"),
    ]:
        full = os.path.join(root, rel)
        if os.path.isfile(full):
            try:
                candidates.append((os.path.getmtime(full), full))
            except Exception:
                pass
    if not candidates:
        return {}
    candidates.sort(key=lambda x: x[0], reverse=True)
    raw = {}
    try:
        with open(candidates[0][1], "r", encoding="utf-8", errors="ignore") as f:
            raw = json.load(f)
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    norm = {}
    for k, v in raw.items():
        if not isinstance(v, dict):
            continue
        nk = str(k).strip().rstrip("/").lower()
        if nk.endswith(".git"):
            nk = nk[:-4]
        norm[nk] = v
    return norm


def _dir_size_bytes(path):
    total = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                        elif entry.is_dir(follow_symlinks=False):
                            stack.append(entry.path)
                    except Exception:
                        continue
        except Exception:
            continue
    return total


def _scan_plugins(force=False):
    now = time.time()
    if not force and _CACHE["data"] is not None and (now - _CACHE["ts"]) < _CACHE_TTL:
        return _CACHE["data"]

    cn_dir = os.path.join(storage.comfy_root(), "custom_nodes")
    notes_map = _load_notes()
    builtin_zh = _load_builtin_zh()
    loaded_map = _map_loaded_nodes(cn_dir) if os.path.isdir(cn_dir) else {}

    # 建立 node_type -> plugin_dir_lower 反向索引
    node_to_plugin = {}
    for pk, nlist in loaded_map.items():
        for n in nlist:
            node_to_plugin[n["type"]] = pk

    wf_refs_map = _scan_workflow_refs(node_to_plugin)
    gh_stats = _load_github_stats()

    items = []
    total_nodes = 0
    missing_notes = 0

    if os.path.isdir(cn_dir):
        for entry in sorted(os.listdir(cn_dir), key=lambda s: s.lower()):
            if entry in _SKIP_NAMES or entry.startswith("."):
                continue
            full = os.path.join(cn_dir, entry)
            if not os.path.isdir(full):
                continue
            disabled = entry.endswith(".disabled") or os.path.exists(os.path.join(full, ".disabled"))
            clean_name = entry[:-9] if entry.endswith(".disabled") else entry
            key_lower = os.path.normcase(entry)

            nodes_list = loaded_map.get(key_lower, [])
            wf_refs = wf_refs_map.get(key_lower, [])
            repo_url, author = _read_git_info(full)
            version, desc = _read_pyproject_desc(full)
            builtin_desc = _lookup_builtin_zh(builtin_zh, clean_name, repo_url)
            readme_preview = _read_readme_preview(full)

            try:
                ctime = os.path.getctime(full)
                installed_str = time.strftime("%Y-%m-%d", time.localtime(ctime))
            except Exception:
                ctime = 0
                installed_str = ""

            size_bytes = _dir_size_bytes(full)

            stars = None
            if repo_url:
                rk = repo_url.strip().rstrip("/").lower()
                if rk.endswith(".git"):
                    rk = rk[:-4]
                st = gh_stats.get(rk)
                if isinstance(st, dict) and isinstance(st.get("stars"), (int, float)):
                    stars = int(st["stars"])

            # 备注按 clean_name 存储，避免启用/禁用改名后丢失备注
            meta = notes_map.get(clean_name) or notes_map.get(entry) or {}
            note = str(meta.get("note") or "").strip()
            guide = str(meta.get("guide") or "").strip()
            caution = str(meta.get("caution") or "").strip()

            total_nodes += len(nodes_list)
            if not note and not guide:
                missing_notes += 1

            items.append({
                "id": clean_name,
                "dirName": entry,
                "path": full,
                "enabled": not disabled,
                "author": author,
                "repoUrl": repo_url,
                "version": version,
                "description": desc,
                "builtinDesc": builtin_desc,
                "readme": readme_preview,
                "installedAt": ctime,
                "installedAtStr": installed_str,
                "sizeBytes": size_bytes,
                "stars": stars,
                "nodeCount": len(nodes_list),
                "nodes": nodes_list,
                "workflowCount": len(wf_refs),
                "workflows": wf_refs,
                "note": note,
                "guide": guide,
                "caution": caution,
                "updatedAt": meta.get("updatedAt") or "",
            })

    result = {
        "ok": True,
        "customNodesDir": cn_dir,
        "stats": {
            "total": len(items),
            "enabled": sum(1 for x in items if x["enabled"]),
            "disabled": sum(1 for x in items if not x["enabled"]),
            "totalNodes": total_nodes,
            "missingNotes": missing_notes,
            "referenced": sum(1 for x in items if x["workflowCount"] > 0),
        },
        "items": items,
    }
    _CACHE["ts"] = now
    _CACHE["data"] = result
    return result


def register_plugin_routes():
    if PromptServer is None or web is None or PromptServer.instance is None:
        return
    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/plugins/list")
    async def api_plugins_list(request):
        force = request.query.get("refresh") in ("1", "true", "yes")
        try:
            data = _scan_plugins(force=force)
            return web.json_response(data)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/plugins/meta")
    async def api_plugins_meta(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)

        pid = str(body.get("id") or "").strip()
        if not pid:
            return web.json_response({"ok": False, "error": "missing id"}, status=400)

        with _LOCK:
            notes = _load_notes()
            cur = notes.get(pid) if isinstance(notes.get(pid), dict) else {}
            if "note" in body:
                cur["note"] = str(body.get("note") or "").strip()
            if "guide" in body:
                cur["guide"] = str(body.get("guide") or "").strip()
            if "caution" in body:
                cur["caution"] = str(body.get("caution") or "").strip()
            cur["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
            notes[pid] = cur
            _save_notes(notes)
            _CACHE["data"] = None

        return web.json_response({"ok": True, "id": pid, "meta": cur})

    def _safe_plugin_dir(dir_name):
        name = str(dir_name or "").strip()
        if not name or "/" in name or "\\" in name or name in (".", ".."):
            return None, "非法插件目录名"
        cn_dir = os.path.abspath(os.path.join(storage.comfy_root(), "custom_nodes"))
        target = os.path.abspath(os.path.join(cn_dir, name))
        if os.path.dirname(target) != cn_dir or not os.path.isdir(target):
            return None, "插件目录不存在"
        return target, None

    @routes.post("/buchi_mgr/plugins/open_dir")
    async def api_plugins_open_dir(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)
        target, err = _safe_plugin_dir(body.get("dirName"))
        if err:
            return web.json_response({"ok": False, "error": err}, status=400)
        try:
            os.startfile(target)
            return web.json_response({"ok": True, "path": target})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/plugins/trash")
    async def api_plugins_trash(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)
        dir_name = str(body.get("dirName") or "").strip()
        if dir_name.lower() in ("comfyui-toolkit-buchi", "comfyui-toolkit-buchi.disabled"):
            return web.json_response({"ok": False, "error": "禁止删除 Buchi 工具箱自身"}, status=400)
        target, err = _safe_plugin_dir(dir_name)
        if err:
            return web.json_response({"ok": False, "error": err}, status=400)
        try:
            import ctypes
            from ctypes import wintypes

            class SHFILEOPSTRUCTW(ctypes.Structure):
                _fields_ = [
                    ("hwnd", wintypes.HWND),
                    ("wFunc", wintypes.UINT),
                    ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR),
                    ("fFlags", wintypes.WORD),
                    ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p),
                    ("lpszProgressTitle", wintypes.LPCWSTR),
                ]

            FO_DELETE = 3
            FOF_SILENT = 0x0004
            FOF_NOCONFIRMATION = 0x0010
            FOF_ALLOWUNDO = 0x0040
            FOF_NOERRORUI = 0x0400

            op = SHFILEOPSTRUCTW()
            op.wFunc = FO_DELETE
            op.pFrom = target + "\0\0"
            op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
            res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
            if res != 0 or op.fAnyOperationsAborted or os.path.exists(target):
                return web.json_response({
                    "ok": False,
                    "error": f"移入回收站失败（错误码 {res}），可能正被 ComfyUI 占用，请关闭 ComfyUI 后再删",
                }, status=500)
            _CACHE["data"] = None
            return web.json_response({"ok": True, "trashed": dir_name})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    _NODE_MAP_CACHE = {"map": None}

    def _load_extension_node_map():
        if _NODE_MAP_CACHE["map"] is not None:
            return _NODE_MAP_CACHE["map"]
        result = {}
        try:
            comfy_root = _get_comfy_root()
            candidates = []
            cache_dir = os.path.join(comfy_root, "user", "__manager", "cache")
            if os.path.isdir(cache_dir):
                for fn in os.listdir(cache_dir):
                    if fn.endswith("extension-node-map.json"):
                        candidates.append(os.path.join(cache_dir, fn))
            fallback = os.path.join(comfy_root, "custom_nodes", "ComfyUI-Manager", "extension-node-map.json")
            if os.path.isfile(fallback):
                candidates.append(fallback)
            for p in candidates:
                with open(p, "r", encoding="utf-8", errors="ignore") as f:
                    raw = json.load(f)
                if not isinstance(raw, dict):
                    continue
                for repo_url, val in raw.items():
                    if not isinstance(val, list) or not val:
                        continue
                    nodes_list = val[0] if isinstance(val[0], list) else []
                    meta = val[1] if len(val) > 1 and isinstance(val[1], dict) else {}
                    title = str(meta.get("title_aux") or "").strip()
                    if not title and isinstance(repo_url, str):
                        title = repo_url.rstrip("/").split("/")[-1].replace(".git", "")
                    for ntype in nodes_list:
                        if isinstance(ntype, str) and ntype not in result:
                            result[ntype] = {"plugin": title, "repo": repo_url}
                if result:
                    break
        except Exception:
            pass
        _NODE_MAP_CACHE["map"] = result
        return result

    @routes.post("/buchi_mgr/plugins/lookup_nodes")
    async def api_plugins_lookup_nodes(request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        names = body.get("nodes") or []
        if not isinstance(names, list):
            names = []
        nmap = _load_extension_node_map()
        found = {}
        for n in names:
            if isinstance(n, str) and n in nmap:
                found[n] = nmap[n]
        return web.json_response({"ok": True, "found": found})
