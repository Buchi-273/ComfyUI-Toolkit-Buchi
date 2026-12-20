# -*- coding: utf-8 -*-
"""
assets_routes.py —— Buchi管理 V2.0 个人图片资产库后端（Phase 4）
=================================================================

核心规则（严格遵循 V2.0 项目书 3.5 C-G）：
  1. 资产库位于 ComfyUI/output/Buchi个人资产库/，初始分类：人物 / 场景 / 道具。
  2. 图片实体只保留一份：加入资产库 = 安全移动原文件（绝不复制）；移出资产库 = 移回 output/ 根目录（绝不删除）。
  3. 同名冲突绝不静默覆盖；移动异常保留源文件。
  4. 删除文件夹前检查非空，默认拒绝级联删除。
  5. 资产资料与图片实体分离，存于 <data_root>/smart_buchi/image_assets.json。
"""

import os
import shutil
import time
import uuid

try:
    from server import PromptServer
    from aiohttp import web
except Exception:
    PromptServer = None
    web = None

try:
    import folder_paths
except Exception:
    folder_paths = None

try:
    from . import storage
except ImportError:
    import storage

ASSET_ROOT_NAME = "Buchi个人资产库"
DEFAULT_CATEGORIES = ("人物", "场景", "道具")


def _output_root():
    if folder_paths is not None and hasattr(folder_paths, "get_output_directory"):
        try:
            d = folder_paths.get_output_directory()
            if d and os.path.isdir(d):
                return os.path.abspath(d)
        except Exception:
            pass
    return os.path.join(storage.comfy_root(), "output")


def _asset_root():
    d = os.path.join(_output_root(), ASSET_ROOT_NAME)
    os.makedirs(d, exist_ok=True)
    for cat in DEFAULT_CATEGORIES:
        os.makedirs(os.path.join(d, cat), exist_ok=True)
    return d


def _assets_meta_path():
    return os.path.join(storage.data_dir(), "image_assets.json")


def _load_assets_meta():
    p = _assets_meta_path()
    data = storage.read_json_strict(p, default={"assets": {}, "folders": {}})
    if not isinstance(data, dict):
        data = {"assets": {}, "folders": {}}
    data.setdefault("assets", {})
    data.setdefault("folders", {})
    return data


def _save_assets_meta(data):
    storage.atomic_write_json(_assets_meta_path(), data, indent=2, backup=True)


def _safe_join(base, rel):
    base_abs = os.path.abspath(base)
    rel_clean = str(rel or "").replace("\\", "/").lstrip("/")
    target = os.path.abspath(os.path.join(base_abs, rel_clean))
    if target != base_abs and not target.startswith(base_abs + os.sep):
        raise ValueError("非法路径越界")
    return target


def _safe_move_file(src, dst):
    """安全移动单个文件：同名不覆盖；同盘 os.replace，跨盘 copy2 + 大小校验 + 删除源。"""
    if not os.path.isfile(src):
        raise FileNotFoundError(f"源文件不存在: {src}")
    if os.path.exists(dst):
        raise FileExistsError(f"目标位置已存在同名文件，已取消覆盖: {os.path.basename(dst)}")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    src_size = os.path.getsize(src)
    try:
        os.replace(src, dst)
        return
    except OSError:
        # 跨磁盘安全移动：先写入临时目标并校验大小，再替换并删除源
        tmp_dst = dst + ".buchi_tmp"
        try:
            shutil.copy2(src, tmp_dst)
            if os.path.getsize(tmp_dst) != src_size:
                raise IOError("跨盘拷贝校验大小不一致，已保留源文件")
            os.replace(tmp_dst, dst)
            os.remove(src)
        except Exception:
            if os.path.exists(tmp_dst):
                try:
                    os.remove(tmp_dst)
                except OSError:
                    pass
            raise


def _migrate_image_meta(old_rel, new_rel, extra_elapsed=None):
    """移入/移出资产库导致 rel_path 变化时，同步迁移 buchi_mgr_images_meta.json 中的 elapsed/note 等元数据。"""
    meta_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), "buchi_mgr_images_meta.json")
    try:
        data = {}
        if os.path.isfile(meta_file):
            with open(meta_file, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    data = loaded
        old_k = str(old_rel or "").replace("\\", "/").strip("/")
        new_k = str(new_rel or "").replace("\\", "/").strip("/")
        if not new_k:
            return
        entry = {}
        cand_old = [old_k]
        if old_k.startswith("__input__/"):
            cand_old.append(old_k[len("__input__/"):])
        for ck in cand_old:
            if ck and ck in data and isinstance(data[ck], dict):
                entry.update(data[ck])
                if ck != new_k:
                    data.pop(ck, None)
        if new_k in data and isinstance(data[new_k], dict):
            for k, v in data[new_k].items():
                if v not in (None, ""):
                    entry[k] = v
        if extra_elapsed not in (None, ""):
            entry["elapsed"] = extra_elapsed
        if entry:
            data[new_k] = entry
            with open(meta_file, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def _scan_folder_tree(root_dir):
    """递归扫描资产库文件夹树。"""
    folders = []
    for dirpath, dirnames, filenames in os.walk(root_dir):
        dirnames.sort()
        rel = os.path.relpath(dirpath, root_dir).replace("\\", "/")
        if rel == ".":
            rel = ""
        img_count = sum(
            1 for f in filenames
            if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"))
        )
        if rel:
            folders.append({
                "rel": rel,
                "name": os.path.basename(dirpath),
                "depth": rel.count("/"),
                "count": img_count,
            })
    return folders


def register_asset_routes():
    if PromptServer is None or web is None or PromptServer.instance is None:
        return False

    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/assets/tree")
    async def _assets_tree(request):
        try:
            aroot = _asset_root()
            folders = _scan_folder_tree(aroot)
            meta = _load_assets_meta()
            return web.json_response({
                "ok": True,
                "root_name": ASSET_ROOT_NAME,
                "root_path": aroot,
                "folders": folders,
                "assets": meta.get("assets", {}),
            })
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/assets/mkdir")
    async def _assets_mkdir(request):
        try:
            body = await request.json()
            rel = str(body.get("rel") or "").strip().strip("/\\")
            if not rel:
                return web.json_response({"ok": False, "error": "文件夹名称不能为空"}, status=400)
            target = _safe_join(_asset_root(), rel)
            if os.path.exists(target):
                return web.json_response({"ok": False, "error": "文件夹已存在"}, status=409)
            os.makedirs(target, exist_ok=False)
            return web.json_response({"ok": True, "rel": rel.replace("\\", "/")})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/assets/rmdir")
    async def _assets_rmdir(request):
        try:
            body = await request.json()
            rel = str(body.get("rel") or "").strip().strip("/\\")
            if not rel:
                return web.json_response({"ok": False, "error": "不能删除资产库根目录"}, status=400)
            target = _safe_join(_asset_root(), rel)
            if not os.path.isdir(target):
                return web.json_response({"ok": False, "error": "文件夹不存在"}, status=404)
            entries = os.listdir(target)
            if entries:
                return web.json_response({
                    "ok": False,
                    "error": f"文件夹「{rel}」内仍有 {len(entries)} 项内容，默认不允许级联删除，请先移出内部图片或子文件夹。",
                }, status=409)
            os.rmdir(target)
            return web.json_response({"ok": True, "rel": rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/buchi_mgr/assets/add")
    async def _assets_add(request):
        try:
            body = await request.json()
            filename = str(body.get("filename") or "").strip()
            subfolder = str(body.get("subfolder") or "").strip()
            raw_folder = body.get("folder")
            target_folder = ("" if raw_folder is None else str(raw_folder)).strip().strip("/\\")
            if not filename:
                return web.json_response({"ok": False, "error": "缺少图片文件名"}, status=400)

            out_root = _output_root()
            rel_hint = str(body.get("rel_path") or "").strip().replace("\\", "/")
            src_rel = f"{subfolder}/{filename}" if subfolder else filename
            if rel_hint.startswith("__input__/"):
                in_root = folder_paths.get_input_directory() if folder_paths else out_root
                src = _safe_join(in_root, rel_hint[len("__input__/"):])
                src_rel = rel_hint
            else:
                src = _safe_join(out_root, src_rel)
                if not os.path.isfile(src) and folder_paths and filename.startswith("上游图_"):
                    cand_in = _safe_join(folder_paths.get_input_directory(), src_rel)
                    if os.path.isfile(cand_in):
                        src = cand_in
                        src_rel = f"__input__/{src_rel}"
            dst_dir = _safe_join(_asset_root(), target_folder)
            dst = os.path.join(dst_dir, os.path.basename(filename))

            if os.path.abspath(src) != os.path.abspath(dst):
                _safe_move_file(src, dst)

            new_rel = os.path.relpath(dst, out_root).replace("\\", "/")
            _migrate_image_meta(src_rel, new_rel, body.get("elapsed"))
            meta = _load_assets_meta()
            asset_id = str(body.get("asset_id") or uuid.uuid4().hex[:12])
            meta["assets"][new_rel] = {
                "asset_id": asset_id,
                "rel": new_rel,
                "folder": target_folder.replace("\\", "/"),
                "title": str(body.get("title") or os.path.splitext(os.path.basename(filename))[0]).strip(),
                "summary": str(body.get("summary") or "").strip(),
                "tags": body.get("tags") if isinstance(body.get("tags"), list) else [],
                "note": str(body.get("note") or "").strip(),
                "guide": str(body.get("guide") or "").strip(),
                "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
            _save_assets_meta(meta)
            return web.json_response({"ok": True, "rel": new_rel, "asset": meta["assets"][new_rel]})
        except FileExistsError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/assets/remove")
    async def _assets_remove(request):
        """从资产库移出 -> 安全移回 output/ 根目录，不删除图片文件。"""
        try:
            body = await request.json()
            rel = str(body.get("rel") or "").strip().replace("\\", "/")
            if not rel:
                return web.json_response({"ok": False, "error": "缺少图片路径"}, status=400)
            out_root = _output_root()
            src = _safe_join(out_root, rel)
            dst = _safe_join(out_root, os.path.basename(rel))
            if os.path.abspath(src) != os.path.abspath(dst):
                _safe_move_file(src, dst)
            meta = _load_assets_meta()
            meta["assets"].pop(rel, None)
            _save_assets_meta(meta)
            new_rel = os.path.relpath(dst, out_root).replace("\\", "/")
            _migrate_image_meta(rel, new_rel)
            return web.json_response({"ok": True, "rel": new_rel, "message": "已移回 output 普通图片区，原文件已保留"})
        except FileExistsError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=409)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/assets/meta")
    async def _assets_meta(request):
        try:
            body = await request.json()
            rel = str(body.get("rel") or "").strip().replace("\\", "/")
            if not rel:
                return web.json_response({"ok": False, "error": "缺少图片路径"}, status=400)
            meta = _load_assets_meta()
            entry = meta["assets"].get(rel) or {"asset_id": uuid.uuid4().hex[:12], "rel": rel}
            for k in ("title", "summary", "note", "guide", "folder"):
                if k in body:
                    entry[k] = str(body.get(k) or "").strip()
            if "tags" in body and isinstance(body["tags"], list):
                entry["tags"] = body["tags"]
            entry["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            meta["assets"][rel] = entry
            _save_assets_meta(meta)
            return web.json_response({"ok": True, "asset": entry})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/assets/delete_image")
    async def _assets_delete_image(request):
        """真正删除图片（仅限 output 内，前端必须二次确认）。"""
        try:
            body = await request.json()
            if not body.get("confirmed"):
                return web.json_response({"ok": False, "error": "缺少二次确认标志"}, status=400)
            rel = str(body.get("rel") or "").strip().replace("\\", "/")
            is_unsaved = bool(body.get("unsaved"))
            temp_sub = str(body.get("tempSubfolder") or "").strip().replace("\\", "/").strip("/")
            fname = str(body.get("name") or "").strip()
            if not rel and not (is_unsaved and fname):
                return web.json_response({"ok": False, "error": "缺少图片路径"}, status=400)
            out_root = _output_root()
            if is_unsaved and folder_paths:
                temp_rel = f"{temp_sub}/{fname}" if (temp_sub and fname) else (fname or rel)
                target = _safe_join(folder_paths.get_temp_directory(), temp_rel)
            elif rel.startswith("__input__/") and folder_paths:
                target = _safe_join(folder_paths.get_input_directory(), rel[len("__input__/"):])
            else:
                target = _safe_join(out_root, rel)
                if not os.path.isfile(target) and folder_paths and os.path.basename(rel).startswith("上游图_"):
                    cand_in = _safe_join(folder_paths.get_input_directory(), rel)
                    if os.path.isfile(cand_in):
                        target = cand_in
            if not os.path.isfile(target):
                return web.json_response({"ok": False, "error": "文件不存在"}, status=404)
            # 优先移入系统回收站（垃圾箱）
            trashed = False
            if os.name == "nt":
                try:
                    import ctypes
                    from ctypes import wintypes
                    class SHFILEOPSTRUCTW(ctypes.Structure):
                        _fields_ = [
                            ("hwnd", wintypes.HWND),
                            ("wFunc", wintypes.UINT),
                            ("pFrom", wintypes.LPCWSTR),
                            ("pTo", wintypes.LPCWSTR),
                            ("fFlags", ctypes.c_uint16),
                            ("fAnyOperationsAborted", wintypes.BOOL),
                            ("hNameMappings", ctypes.c_void_p),
                            ("lpszProgressTitle", wintypes.LPCWSTR),
                        ]
                    op = SHFILEOPSTRUCTW()
                    op.wFunc = 3  # FO_DELETE
                    op.pFrom = os.path.abspath(target) + "\0\0"
                    op.fFlags = 0x0040 | 0x0010 | 0x0004  # FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT
                    res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
                    if res == 0 and not os.path.exists(target):
                        trashed = True
                except Exception:
                    trashed = False
            if not trashed:
                try:
                    from send2trash import send2trash
                    send2trash(os.path.abspath(target))
                    trashed = True
                except Exception:
                    os.remove(target)
            meta = _load_assets_meta()
            if rel in meta["assets"]:
                meta["assets"].pop(rel, None)
                _save_assets_meta(meta)
            return web.json_response({"ok": True, "deleted": rel})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    return True
