# -*- coding: utf-8 -*-
"""
thumb_cache.py —— 服务端 WebP 缩略图磁盘缓存（低内存 / 零冗余）
=================================================================

将 2~4MB 的 PNG/JPG 原图按需生成 360px 宽 WebP 缩略图（~15-30KB），
缓存在 `<数据根>/cache/thumb_webp/` 下，大幅降低浏览器解码内存并加速滚动。
"""

import hashlib
import os
import threading
import time

try:
    from PIL import Image, ImageOps
    _HAS_PIL = True
except Exception:
    _HAS_PIL = False

try:
    from . import storage
except Exception:
    import storage  # type: ignore

_LOCK = threading.Lock()
_MAX_CACHE_FILES = 4000
_PRUNE_CHECK_EVERY = 200
_write_counter = 0


def _cache_dir():
    d = os.path.join(storage.data_root(), storage.CACHE_DIR_NAME, "thumb_webp")
    os.makedirs(d, exist_ok=True)
    return d


def _prune_if_needed(cdir):
    global _write_counter
    _write_counter += 1
    if _write_counter % _PRUNE_CHECK_EVERY != 0:
        return
    try:
        entries = []
        with os.scandir(cdir) as it:
            for e in it:
                if e.is_file() and e.name.endswith(".webp"):
                    try:
                        st = e.stat()
                        entries.append((st.st_mtime, e.path))
                    except OSError:
                        pass
        if len(entries) > _MAX_CACHE_FILES:
            entries.sort(key=lambda x: x[0])
            for _, p in entries[: len(entries) - int(_MAX_CACHE_FILES * 0.8)]:
                try:
                    os.remove(p)
                except OSError:
                    pass
    except Exception:
        pass


def get_or_build_webp(src_path: str, max_width: int = 360, quality: int = 78):
    """
    返回 (thumb_path, mime_type)。
    若原图是动图/不支持格式或 Pillow 不可用，则返回 (None, None) 由调用方回退原图。
    """
    if not _HAS_PIL or not src_path or not os.path.isfile(src_path):
        return None, None
    ext = os.path.splitext(src_path)[1].lower()
    if ext in (".gif", ".mp4", ".webm", ".mov", ".mkv", ".svg"):
        return None, None
    try:
        st = os.stat(src_path)
    except OSError:
        return None, None
    # 原图已经非常小（< 35KB）且本来就是 webp，直接返回原图
    if ext == ".webp" and st.st_size < 35 * 1024:
        return src_path, "image/webp"

    w = max(120, min(960, int(max_width or 360)))
    key_raw = f"{os.path.abspath(src_path)}|{int(st.st_mtime_ns)}|{st.st_size}|{w}|{quality}"
    digest = hashlib.md5(key_raw.encode("utf-8", errors="ignore")).hexdigest()
    cdir = _cache_dir()
    out_path = os.path.join(cdir, f"{digest}.webp")

    if os.path.isfile(out_path):
        try:
            os.utime(out_path, None)
        except OSError:
            pass
        return out_path, "image/webp"

    with _LOCK:
        if os.path.isfile(out_path):
            return out_path, "image/webp"
        tmp_path = f"{out_path}.{os.getpid()}.{int(time.time() * 1000)}.tmp"
        try:
            with Image.open(src_path) as im:
                if getattr(im, "is_animated", False):
                    return None, None
                im = ImageOps.exif_transpose(im)
                if im.mode not in ("RGB", "RGBA"):
                    im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
                ow, oh = im.size
                if ow > w:
                    nh = max(1, int(round(oh * (w / float(ow)))))
                    im = im.resize((w, nh), Image.LANCZOS)
                im.save(tmp_path, format="WEBP", quality=quality, method=4)
            os.replace(tmp_path, out_path)
            _prune_if_needed(cdir)
            return out_path, "image/webp"
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass
            return None, None


def get_or_build_webp_bytes(raw_bytes: bytes, cache_key: str, max_width: int = 360, quality: int = 78):
    """对内存字节流（如内嵌封面）做同样磁盘缓存的 WebP 缩略图。"""
    if not _HAS_PIL or not raw_bytes:
        return None, None
    w = max(120, min(960, int(max_width or 360)))
    key_raw = f"bytes|{cache_key}|{len(raw_bytes)}|{w}|{quality}"
    digest = hashlib.md5(key_raw.encode("utf-8", errors="ignore")).hexdigest()
    cdir = _cache_dir()
    out_path = os.path.join(cdir, f"{digest}.webp")
    if os.path.isfile(out_path):
        try:
            with open(out_path, "rb") as f:
                return f.read(), "image/webp"
        except OSError:
            pass
    import io
    with _LOCK:
        if os.path.isfile(out_path):
            try:
                with open(out_path, "rb") as f:
                    return f.read(), "image/webp"
            except OSError:
                pass
        tmp_path = f"{out_path}.{os.getpid()}.{int(time.time() * 1000)}.tmp"
        try:
            with Image.open(io.BytesIO(raw_bytes)) as im:
                if getattr(im, "is_animated", False):
                    return None, None
                im = ImageOps.exif_transpose(im)
                if im.mode not in ("RGB", "RGBA"):
                    im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
                ow, oh = im.size
                if ow > w:
                    nh = max(1, int(round(oh * (w / float(ow)))))
                    im = im.resize((w, nh), Image.LANCZOS)
                buf = io.BytesIO()
                im.save(buf, format="WEBP", quality=quality, method=4)
                out_bytes = buf.getvalue()
            with open(tmp_path, "wb") as f:
                f.write(out_bytes)
            os.replace(tmp_path, out_path)
            _prune_if_needed(cdir)
            return out_bytes, "image/webp"
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass
            return None, None

