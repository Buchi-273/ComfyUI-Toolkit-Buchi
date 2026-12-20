# -*- coding: utf-8 -*-
"""
covers.py —— 模型 / LoRA 本地封面解析（不联网）
==================================================

与主插件 `智能模型路由/picker_covers.py` 的封面规则完全对齐，仅提供**本地**
封面能力，不做任何 Civitai 网络请求：

    1. 优先同目录同名封面图：
         <stem>.preview.png / .preview.jpg / .preview.jpeg / .preview.webp
         <stem>.png / .jpg / .jpeg / .webp
         <filename>.png / .jpg / .jpeg / .webp     (兼容 model.safetensors.png)
    2. 其次读 .safetensors 文件头内嵌的 modelspec.thumbnail。

只读，绝不写 / 改名 / 删除任何封面文件。
"""

import base64
import json
import os
import struct

_IMG_EXTS = (
    ".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp",
    ".png", ".jpg", ".jpeg", ".webp",
)

_USER_EXTS = (
    ".user.png", ".user.jpg", ".user.jpeg", ".user.webp",
)

_PLAIN_EXTS = (".png", ".jpg", ".jpeg", ".webp")

_MIME_MAP = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


def find_user_cover(model_path):
    """查找用户自设实测封面图（<stem>.user.png/.jpg/.webp），没有则返回空字符串。"""
    if not model_path or not os.path.isfile(model_path):
        return ""
    stem, _ = os.path.splitext(model_path)
    for ext in _USER_EXTS:
        cand = stem + ext
        if os.path.isfile(cand):
            return cand
    return ""


def find_primary_cover(model_path):
    """查找同目录主封面（C站/官方 .preview.* 或同名图），不含 .user.*。"""
    if not model_path or not os.path.isfile(model_path):
        return ""
    stem, _ = os.path.splitext(model_path)
    for ext in _IMG_EXTS:
        cand = stem + ext
        if os.path.isfile(cand):
            return cand
    for ext in _PLAIN_EXTS:
        cand = model_path + ext
        if os.path.isfile(cand):
            return cand
    return ""


def find_local_cover(model_path):
    """查找同目录同名封面图（优先 C站/主封面，其次用户实测图），返回绝对路径；没有则返回空字符串。"""
    return find_primary_cover(model_path) or find_user_cover(model_path)


def read_safetensors_thumbnail(model_path):
    """读取 .safetensors 文件头内嵌的 modelspec.thumbnail，返回 (bytes, mime) 或 (None, None)。"""
    if not model_path or not model_path.lower().endswith(".safetensors"):
        return None, None
    try:
        with open(model_path, "rb") as f:
            hdr_len_bytes = f.read(8)
            if len(hdr_len_bytes) < 8:
                return None, None
            hdr_len = struct.unpack("<Q", hdr_len_bytes)[0]
            if hdr_len <= 0 or hdr_len > 32 * 1024 * 1024:
                return None, None
            hdr = json.loads(f.read(hdr_len).decode("utf-8", errors="ignore"))
        meta = hdr.get("__metadata__") or {}
        thumb = meta.get("modelspec.thumbnail") or ""
        if not isinstance(thumb, str) or not thumb.startswith("data:image/"):
            return None, None
        head, b64 = thumb.split(",", 1)
        mime = head.split(";")[0].replace("data:", "") or "image/png"
        return base64.b64decode(b64), mime
    except Exception:
        return None, None


def get_cover_bytes(model_path):
    """返回 (bytes, mime) 或 (None, None)。"""
    if not model_path or not os.path.isfile(model_path):
        return None, None
    cover = find_local_cover(model_path)
    if cover:
        try:
            ext = os.path.splitext(cover)[1].lower()
            with open(cover, "rb") as f:
                return f.read(), _MIME_MAP.get(ext, "image/png")
        except Exception:
            pass
    return read_safetensors_thumbnail(model_path)


def get_user_cover_bytes(model_path):
    """返回用户实测封面 (bytes, mime) 或 (None, None)。"""
    cover = find_user_cover(model_path)
    if cover:
        try:
            ext = os.path.splitext(cover)[1].lower()
            with open(cover, "rb") as f:
                return f.read(), _MIME_MAP.get(ext, "image/png")
        except Exception:
            pass
    return None, None


def has_user_cover(model_path):
    return bool(find_user_cover(model_path))


def has_primary_cover(model_path):
    if not model_path or not os.path.isfile(model_path):
        return False
    if find_primary_cover(model_path):
        return True
    if not model_path.lower().endswith(".safetensors"):
        return False
    data, _ = read_safetensors_thumbnail(model_path)
    return data is not None


def has_local_cover(model_path):
    """判断某模型是否有本地封面。

    与 get_cover_bytes 的判定完全一致：先查本地封面图；没有再读
    .safetensors 文件头，确认是否真的内嵌了 modelspec.thumbnail。
    """
    if not model_path or not os.path.isfile(model_path):
        return False
    if find_local_cover(model_path):
        return True
    # 只有 .safetensors 才可能内嵌缩略图，且需要真的读到才返回 True
    if not model_path.lower().endswith(".safetensors"):
        return False
    data, _ = read_safetensors_thumbnail(model_path)
    return data is not None
