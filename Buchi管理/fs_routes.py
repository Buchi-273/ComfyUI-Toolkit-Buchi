# -*- coding: utf-8 -*-
"""
Buchi管理 - 本地文件与文件夹增删改移路由（LoRA 库 / 模型库共用）
================================================================
严格限制在 ComfyUI models/loras 与 models/ 根目录内操作，防止路径越界。
删除默认移入 Windows 回收站（可找回，防误删）。
重命名 / 移动文件时自动同步同名封面图与 sidecar 元数据。
"""
import ctypes
from ctypes import wintypes
import os
import shutil

try:
    import folder_paths
    from server import PromptServer
    from aiohttp import web
except Exception:
    folder_paths = None
    PromptServer = None
    web = None

_SIDECAR_SUFFIXES = (
    ".png", ".jpg", ".jpeg", ".webp",
    ".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp",
    ".json", ".civitai.info", ".txt", ".cm-info.json",
)

_EXCLUDE_MODEL_TOP = {"loras", "image", "configs"}


def _get_root(kind: str) -> str:
    kind = (kind or "").strip().lower()
    if kind == "lora":
        if folder_paths is not None:
            try:
                paths = folder_paths.get_folder_paths("loras")
                if paths:
                    return os.path.abspath(paths[0])
            except Exception:
                pass
            if getattr(folder_paths, "models_dir", None):
                return os.path.abspath(os.path.join(folder_paths.models_dir, "loras"))
        return ""
    if kind == "model":
        if folder_paths is not None and getattr(folder_paths, "models_dir", None):
            return os.path.abspath(folder_paths.models_dir)
        return ""
    return ""


def _safe_join(root: str, rel: str) -> str:
    if not root or not os.path.isdir(root):
        raise ValueError("根目录不可用")
    rel = (rel or "").replace("\\", "/").strip().strip("/")
    if not rel:
        return os.path.abspath(root)
    parts = [p for p in rel.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise ValueError("非法路径")
    full = os.path.abspath(os.path.join(root, *parts))
    root_norm = os.path.normcase(os.path.abspath(root))
    full_norm = os.path.normcase(full)
    if full_norm != root_norm and not full_norm.startswith(root_norm + os.sep):
        raise ValueError("路径越界")
    return full


def _validate_name(name: str) -> str:
    name = (name or "").strip()
    if not name or name in (".", ".."):
        raise ValueError("名称不能为空")
    for ch in ('/', '\\', ':', '*', '?', '"', '<', '>', '|'):
        if ch in name:
            raise ValueError(f"名称不能包含非法字符: {ch}")
    return name


def _send_to_recycle_bin(path: str) -> None:
    """Windows 下移入回收站；非 Windows 回退为删除。"""
    if os.name == "nt":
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
        op.pFrom = os.path.abspath(path) + "\0\0"
        op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
        res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
        if res != 0:
            raise OSError(f"移入回收站失败 (code={res})")
    else:
        if os.path.isdir(path):
            shutil.rmtree(path)
        elif os.path.exists(path):
            os.remove(path)


def _find_sidecars(file_path: str):
    parent = os.path.dirname(file_path)
    stem = os.path.splitext(os.path.basename(file_path))[0]
    found = []
    for suf in _SIDECAR_SUFFIXES:
        cand = os.path.join(parent, stem + suf)
        if os.path.isfile(cand) and os.path.normcase(cand) != os.path.normcase(file_path):
            found.append((cand, suf))
    return found


def _list_dirs(kind: str):
    root = _get_root(kind)
    if not root or not os.path.isdir(root):
        return []
    result = []
    for cur, dirs, _files in os.walk(root):
        rel_cur = os.path.relpath(cur, root).replace("\\", "/")
        if rel_cur == ".":
            rel_cur = ""
        # 过滤隐藏目录与模型排除目录
        keep = []
        for d in sorted(dirs):
            if d.startswith("."):
                continue
            if kind == "model" and not rel_cur and d.lower() != "diffusion_models":
                continue
            keep.append(d)
            full_rel = f"{rel_cur}/{d}" if rel_cur else d
            result.append(full_rel)
        dirs[:] = keep
    return result


def register_fs_routes():
    if PromptServer is None or web is None:
        return
    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/fs/dirs")
    async def fs_dirs(request):
        try:
            kind = request.query.get("kind", "")
            return web.json_response({"ok": True, "dirs": _list_dirs(kind)})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/fs/mkdir")
    async def fs_mkdir(request):
        try:
            body = await request.json()
            kind = body.get("kind", "")
            cur_dir = body.get("dir", "")
            name = _validate_name(body.get("name", ""))
            root = _get_root(kind)
            parent = _safe_join(root, cur_dir)
            target = _safe_join(root, f"{cur_dir}/{name}" if cur_dir else name)
            if os.path.exists(target):
                return web.json_response({"ok": False, "error": "同名文件夹或文件已存在"}, status=409)
            os.makedirs(target, exist_ok=False)
            rel = os.path.relpath(target, root).replace("\\", "/")
            return web.json_response({"ok": True, "rel": rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/fs/rename")
    async def fs_rename(request):
        try:
            body = await request.json()
            kind = body.get("kind", "")
            rel = body.get("rel", "")
            new_name = _validate_name(body.get("newName", ""))
            is_dir = bool(body.get("isDir", False))
            root = _get_root(kind)
            src = _safe_join(root, rel)
            if os.path.normcase(src) == os.path.normcase(root):
                return web.json_response({"ok": False, "error": "不能重命名根目录"}, status=400)
            if not os.path.exists(src):
                return web.json_response({"ok": False, "error": "目标不存在"}, status=404)
            parent = os.path.dirname(src)
            if not is_dir:
                old_ext = os.path.splitext(src)[1]
                if old_ext and not new_name.lower().endswith(old_ext.lower()):
                    new_name = new_name + old_ext
            dst = os.path.join(parent, new_name)
            if os.path.exists(dst) and os.path.normcase(dst) != os.path.normcase(src):
                return web.json_response({"ok": False, "error": "同名目标已存在"}, status=409)

            sidecars = [] if is_dir else _find_sidecars(src)
            os.rename(src, dst)
            if sidecars:
                new_stem = os.path.splitext(os.path.basename(dst))[0]
                for sc_path, suf in sidecars:
                    sc_dst = os.path.join(parent, new_stem + suf)
                    if not os.path.exists(sc_dst):
                        try:
                            os.rename(sc_path, sc_dst)
                        except Exception:
                            pass
            new_rel = os.path.relpath(dst, root).replace("\\", "/")
            return web.json_response({"ok": True, "rel": new_rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/fs/move")
    async def fs_move(request):
        try:
            body = await request.json()
            kind = body.get("kind", "")
            rel = body.get("rel", "")
            target_dir = body.get("targetDir", "")
            root = _get_root(kind)
            src = _safe_join(root, rel)
            dst_dir = _safe_join(root, target_dir)
            if not os.path.isfile(src):
                return web.json_response({"ok": False, "error": "源文件不存在"}, status=404)
            if not os.path.isdir(dst_dir):
                return web.json_response({"ok": False, "error": "目标文件夹不存在"}, status=404)
            dst = os.path.join(dst_dir, os.path.basename(src))
            if os.path.normcase(src) == os.path.normcase(dst):
                return web.json_response({"ok": True, "rel": rel})
            if os.path.exists(dst):
                return web.json_response({"ok": False, "error": "目标目录已存在同名文件"}, status=409)

            sidecars = _find_sidecars(src)
            shutil.move(src, dst)
            for sc_path, _suf in sidecars:
                sc_dst = os.path.join(dst_dir, os.path.basename(sc_path))
                if not os.path.exists(sc_dst):
                    try:
                        shutil.move(sc_path, sc_dst)
                    except Exception:
                        pass
            new_rel = os.path.relpath(dst, root).replace("\\", "/")
            return web.json_response({"ok": True, "rel": new_rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/fs/delete")
    async def fs_delete(request):
        try:
            body = await request.json()
            kind = body.get("kind", "")
            rel = body.get("rel", "")
            is_dir = bool(body.get("isDir", False))
            root = _get_root(kind)
            src = _safe_join(root, rel)
            if os.path.normcase(src) == os.path.normcase(root):
                return web.json_response({"ok": False, "error": "不能删除根目录"}, status=400)
            if not os.path.exists(src):
                return web.json_response({"ok": False, "error": "目标不存在"}, status=404)
            sidecars = [] if is_dir else _find_sidecars(src)
            _send_to_recycle_bin(src)
            for sc_path, _suf in sidecars:
                try:
                    _send_to_recycle_bin(sc_path)
                except Exception:
                    pass
            return web.json_response({"ok": True})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/fs/open_dir")
    async def fs_open_dir(request):
        try:
            body = await request.json()
            kind = body.get("kind", "")
            cur_dir = body.get("dir", "")
            root = _get_root(kind)
            target = _safe_join(root, cur_dir)
            if not os.path.isdir(target):
                return web.json_response({"ok": False, "error": "目录不存在"}, status=404)
            if os.name == "nt":
                os.startfile(target)
            return web.json_response({"ok": True, "path": target})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    def _sort_order_file():
        try:
            from . import storage as _st
            base = _st.plugin_data_dir()
        except Exception:
            base = os.path.dirname(os.path.abspath(__file__))
        os.makedirs(base, exist_ok=True)
        return os.path.join(base, "sort_order.json")

    @routes.get("/buchi_mgr/sort_order")
    async def get_sort_order(request):
        import json
        p = _sort_order_file()
        data = {}
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    obj = json.load(f)
                    if isinstance(obj, dict):
                        data = obj
            except Exception:
                data = {}
        return web.json_response({"ok": True, "orders": data})

    @routes.post("/buchi_mgr/sort_order")
    async def save_sort_order(request):
        import json
        try:
            body = await request.json()
            module_key = str(body.get("moduleKey") or "").strip()
            order_map = body.get("map")
            if not module_key or not isinstance(order_map, dict):
                return web.json_response({"ok": False, "error": "参数错误"}, status=400)
            p = _sort_order_file()
            data = {}
            if os.path.isfile(p):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        obj = json.load(f)
                        if isinstance(obj, dict):
                            data = obj
                except Exception:
                    data = {}
            data[module_key] = order_map
            tmp = p + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            os.replace(tmp, p)
            return web.json_response({"ok": True})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
