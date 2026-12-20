# -*- coding: utf-8 -*-
"""
image_tools.py
==============
图片与文本文件的小工具：落盘、缩略图、遮罩提取、读文本文件。

只用 ComfyUI 已装好的依赖（PIL / numpy / torch）+ Python 标准库，
**不安装任何新包**。
"""

import hashlib
import html
import os
import re
import zipfile

try:  # 包内导入（工具箱加载时的正常路径）
    from . import buchi_data
except ImportError:  # pragma: no cover  单测里按顶层模块导入
    import buchi_data

# 支持的文本文件后缀（.doc 老格式读不了，需要额外依赖，会给出明确提示）
TEXT_EXTS = (".txt", ".md", ".markdown", ".text", ".csv", ".log", ".json")
WORD_EXTS = (".docx",)

IMAGE_EXTS = (
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif",
    ".tif", ".tiff", ".avif", ".jfif",
)

# 缩略图内存缓存：path+mtime+尺寸 -> JPEG bytes
_THUMB_CACHE = {}
_THUMB_CACHE_MAX = 400


# ---------------------------------------------------------------------------
# 图片 tensor <-> PIL
# ---------------------------------------------------------------------------
def tensor_to_pils(image):
    """
    ComfyUI 的 IMAGE（[B,H,W,C] float 0~1）-> list[PIL.Image]。
    任何异常都返回空列表，不抛。
    """
    try:
        import numpy as np
        from PIL import Image
    except Exception:
        return []

    try:
        arr = image
        if hasattr(arr, "detach"):
            arr = arr.detach()
        if hasattr(arr, "cpu"):
            arr = arr.cpu()
        if hasattr(arr, "numpy"):
            arr = arr.numpy()
        arr = np.asarray(arr)
    except Exception:
        return []

    if arr.ndim == 3:
        arr = arr[None, ...]
    if arr.ndim != 4:
        return []

    out = []
    try:
        for i in range(arr.shape[0]):
            frame = np.clip(arr[i].astype("float32") * 255.0, 0, 255).astype("uint8")
            c = frame.shape[-1]
            if c == 1:
                out.append(Image.fromarray(frame[:, :, 0], "L").convert("RGB"))
            elif c == 2:
                out.append(Image.fromarray(frame[:, :, 0], "L").convert("RGB"))
            elif c == 4:
                out.append(Image.fromarray(frame, "RGBA"))
            else:
                out.append(Image.fromarray(frame[:, :, :3], "RGB"))
    except Exception:
        return []
    return out


def tensor_to_masks(image):
    """
    从图片取遮罩（MASK，[B,H,W] float）。
    有 alpha 通道 -> 用 1-alpha；没有 -> **全 0（全黑）**。

    ⚠️ 2026-10-12 修正：没有 alpha 时原来返回全 1（全白），与 ComfyUI 官方
    LoadImage 的约定相反（官方是全 0）。这条错会让下游
    JoinImageWithAlpha（内部 alpha = 1 - mask）把不带 alpha 的图整张变成透明，
    再接一步合成就把 RGB 也抹成 0 —— 用户看到的现象就是"卡片里是空的/黑的"。
    详见 node_image_batch._load_image_tensor 的注释。
    """
    try:
        import numpy as np
        import torch
    except Exception:
        return None

    try:
        arr = image
        if hasattr(arr, "detach"):
            arr = arr.detach()
        if hasattr(arr, "cpu"):
            arr = arr.cpu()
        if hasattr(arr, "numpy"):
            arr = arr.numpy()
        arr = np.asarray(arr)
    except Exception:
        return None

    if arr.ndim == 3:
        arr = arr[None, ...]
    if arr.ndim != 4:
        return None

    try:
        b, h, w, c = arr.shape
        if c >= 4:
            a = arr[:, :, :, 3].astype("float32")
            m = 1.0 - a
        else:
            # 与官方 LoadImage 一致：没有 alpha 就是全 0
            m = np.zeros((b, h, w), dtype="float32")
        return torch.from_numpy(m.astype("float32"))
    except Exception:
        return None


# ---------------------------------------------------------------------------
# 落盘
# ---------------------------------------------------------------------------
def input_dir():
    """ComfyUI 的 input 目录。取不到就用用户数据目录下的 _files 兜底。"""
    try:
        import folder_paths
        d = folder_paths.get_input_directory()
        if d and os.path.isdir(d):
            return d
    except Exception:
        pass
    d = buchi_data.resolve("_files", legacy="_files")
    os.makedirs(d, exist_ok=True)
    return d


def temp_dir():
    """
    ComfyUI 的临时目录。取不到就用用户数据目录下的 _tmp 兜底。

    用途：界面上切到「预览」（勾选框不打勾）时，收到的图只落进这里 —— 节点里还能预览，
    但不产生正式文件；ComfyUI 每次启动会清空这个目录，正好对应"只预览、不留档"。
    """
    try:
        import folder_paths
        d = folder_paths.get_temp_directory()
        if d:
            os.makedirs(d, exist_ok=True)
            return d
    except Exception:
        pass
    d = buchi_data.resolve("_tmp", legacy="_tmp")
    os.makedirs(d, exist_ok=True)
    return d


def safe_name(name, default="image"):
    """把文件名洗成安全的（去掉路径分隔符与非法字符），保留中文。"""
    s = str(name or "").strip().replace("\\", "/").split("/")[-1]
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", s)
    s = s.strip(" .")
    return s or default


def upstream_output_dir():
    """上游工作流生成图收进「图片批量加载」时的落盘目录：ComfyUI output/上游图。"""
    try:
        import folder_paths
        out = folder_paths.get_output_directory()
        if out:
            d = os.path.join(out, "上游图")
            os.makedirs(d, exist_ok=True)
            return d
    except Exception:
        pass
    return input_dir()


def save_pil_to_input(pil, filename, save_local=True, prompt=None, extra_pnginfo=None, target_dir=None):
    """
    把一张 PIL 图存盘，返回 (绝对路径, 文件名)。
    同名文件已存在则自动加 -1 -2 后缀，绝不覆盖用户已有的图。

    save_local=True  -> 存进 target_dir（若指定）或 ComfyUI 的 **input 目录**（正式文件，电脑上能找到）
    save_local=False -> 存进 ComfyUI 的 **临时目录**（只供节点预览，重启后清除）
    """
    d = (target_dir or input_dir()) if save_local else temp_dir()
    base = safe_name(filename, "image.png")
    stem, ext = os.path.splitext(base)
    if not ext:
        ext = ".png"
    target = os.path.join(d, base)
    n = 1
    while os.path.exists(target):
        target = os.path.join(d, "%s-%d%s" % (stem, n, ext))
        n += 1
    try:
        if pil.mode not in ("RGB", "RGBA", "L"):
            pil = pil.convert("RGB")
        pnginfo = None
        if target.lower().endswith(".png") and (prompt is not None or extra_pnginfo is not None):
            try:
                import json as _json
                from PIL.PngImagePlugin import PngInfo as _PngInfo
                pnginfo = _PngInfo()
                if prompt is not None:
                    pnginfo.add_text("prompt", _json.dumps(prompt, ensure_ascii=False))
                if isinstance(extra_pnginfo, dict):
                    for _k, _v in extra_pnginfo.items():
                        pnginfo.add_text(str(_k), _json.dumps(_v, ensure_ascii=False))
            except Exception:
                pnginfo = None
        if pnginfo is not None:
            pil.save(target, pnginfo=pnginfo)
        else:
            pil.save(target)
        return target, os.path.basename(target)
    except Exception:
        return "", ""


def save_image_tensor(image, filename, save_local=True, prompt=None, extra_pnginfo=None, target_dir=None):
    """
    把 IMAGE tensor 存盘，返回 [(路径, 文件名), ...]，每次执行一批。

    save_local=False 时落到临时目录（界面上的勾选框不打勾、显示【预览】）。
    """
    pils = tensor_to_pils(image)
    out = []
    for i, p in enumerate(pils):
        if len(pils) > 1:
            stem, ext = os.path.splitext(safe_name(filename, "image.png"))
            nm = "%s-%02d%s" % (stem, i + 1, ext or ".png")
        else:
            nm = filename
        out.append(save_pil_to_input(p, nm, save_local=save_local, prompt=prompt, extra_pnginfo=extra_pnginfo, target_dir=target_dir))
    return out


def file_fingerprint(path):
    """
    按**文件内容**算指纹（md5），用于收集去重。

    为什么不用"大小 + 修改时间"：同一次收集里两张不同但字节数相同的图
    （比如同尺寸的纯色图），大小一样、保存时间又在同一秒，会被误判成重复而丢掉。
    用内容哈希就没这个问题：内容相同才判重。
    读不到时退回"大小 + 时间"，宁可少去重也不能报错。
    """
    try:
        h = hashlib.md5()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        try:
            st = os.stat(path)
            return "s%s|t%s" % (int(st.st_size), int(st.st_mtime))
        except Exception:
            return ""


def content_hash(data):
    try:
        if isinstance(data, str):
            data = data.encode("utf-8")
        return hashlib.md5(data).hexdigest()[:16]
    except Exception:
        return ""


# ---------------------------------------------------------------------------
# 缩略图
# ---------------------------------------------------------------------------
def _checker_bg(size, cell=8, c1=(64, 64, 70), c2=(44, 44, 49)):
    """
    造一张暗色棋盘格当"透明底"。

    2026-10-12 新增：原先缩略图遇到带 alpha 的图是铺**纯白**底，结果一张
    "全透明"的图（例如放大链路吐了个空帧，alpha 全 0）会被白底伪装成
    一张纯白图片，用户看到就是一个白卡片、以为插件坏了。
    换成暗色棋盘格后，透明区域一眼就能认出来是"透明的"，不会再冒充白图。
    颜色取暗灰系，跟节点暗色主题一致。
    """
    try:
        import numpy as np
        from PIL import Image
        w, h = int(size[0]), int(size[1])
        if w <= 0 or h <= 0:
            return Image.new("RGB", (1, 1), c2)
        xs = ((np.arange(w) // cell) % 2).astype(np.uint8)
        ys = ((np.arange(h) // cell) % 2).astype(np.uint8)
        m = (ys[:, None] ^ xs[None, :]).astype(bool)          # True -> c1
        arr = np.empty((h, w, 3), dtype=np.uint8)
        for i in range(3):
            arr[:, :, i] = np.where(m, c1[i], c2[i]).astype(np.uint8)
        return Image.fromarray(arr, "RGB")
    except Exception:
        try:
            from PIL import Image
            return Image.new("RGB", size, c2)
        except Exception:
            return None


def thumbnail_bytes(path, max_side=200, quality=82):
    """
    生成缩略图 JPEG 字节。带内存缓存（按 路径+修改时间+尺寸 命中）。
    失败返回 b""。
    """
    if not path or not os.path.isfile(path):
        return b""

    key = None
    try:
        st = os.stat(path)
        key = "%s|%d|%d|%d|%d" % (path, int(st.st_mtime), int(st.st_size),
                                  int(max_side), int(quality))
        hit = _THUMB_CACHE.get(key)
        if hit is not None:
            return hit
    except Exception:
        key = None

    try:
        from PIL import Image, ImageOps
        ms = int(max_side)
        with Image.open(path) as src:
            im = ImageOps.exif_transpose(src)
            if im.mode in ("RGBA", "LA", "P"):
                # 先把图缩到缩略图尺寸，再铺**棋盘格**透明底（见 _checker_bg 的说明）。
                # 顺序很重要：先缩再铺，格子才不会被缩得糊成一片摩尔纹。
                im = im.convert("RGBA")
                im.thumbnail((ms, ms), Image.LANCZOS)
                bg = _checker_bg(im.size)
                if bg is not None:
                    bg.paste(im, mask=im.split()[-1])
                    im = bg
                else:
                    im = im.convert("RGB")
            else:
                if im.mode != "RGB":
                    im = im.convert("RGB")
                im.thumbnail((ms, ms), Image.LANCZOS)
            import io
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=int(quality))
            data = buf.getvalue()
    except Exception:
        return b""

    if key:
        if len(_THUMB_CACHE) >= _THUMB_CACHE_MAX:
            try:
                for k in list(_THUMB_CACHE.keys())[: _THUMB_CACHE_MAX // 4]:
                    _THUMB_CACHE.pop(k, None)
            except Exception:
                _THUMB_CACHE.clear()
        _THUMB_CACHE[key] = data
    return data


# 图片尺寸缓存：path+mtime+size -> (w,h)。
# 图库浏览会反复扫同一批图，逐张 PIL.open 读头 8738 张要十几秒（2026-11-19 实测
# 1.6ms/张）；缓存后第二次起基本不耗时。
_SIZE_CACHE = {}


def image_size(path):
    """读取图片宽高，失败返回 (0, 0)。带 mtime 缓存。"""
    key = None
    try:
        st = os.stat(path)
        key = (path, int(st.st_mtime), int(st.st_size))
        hit = _SIZE_CACHE.get(key)
        if hit is not None:
            return hit
    except Exception:
        key = None
    try:
        from PIL import Image
        with Image.open(path) as im:
            size = im.size
    except Exception:
        size = (0, 0)
    if key is not None:
        if len(_SIZE_CACHE) > 60000:
            _SIZE_CACHE.clear()
        _SIZE_CACHE[key] = size
    return size


# ---------------------------------------------------------------------------
# 目录扫描
# ---------------------------------------------------------------------------
def list_files(folder, exts=None, recursive=True, limit=5000):
    """
    列出目录下的文件（默认递归）。返回绝对路径列表。
    exts 为 None 时返回全部文件；否则只留指定后缀。
    """
    out = []
    if not folder or not os.path.isdir(folder):
        return out
    exts = tuple(e.lower() for e in exts) if exts else None
    try:
        if recursive:
            for root, dirs, files in os.walk(folder):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for f in files:
                    if exts and not f.lower().endswith(exts):
                        continue
                    out.append(os.path.join(root, f))
                    if len(out) >= limit:
                        return sorted(out)
        else:
            for f in os.listdir(folder):
                p = os.path.join(folder, f)
                if not os.path.isfile(p):
                    continue
                if exts and not f.lower().endswith(exts):
                    continue
                out.append(p)
                if len(out) >= limit:
                    break
    except Exception:
        pass
    return sorted(out)


# ---------------------------------------------------------------------------
# 读文本文件
# ---------------------------------------------------------------------------
def _decode_bytes(data):
    """按常见编码依次尝试，保证中文不乱码。"""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "big5", "utf-16", "latin-1"):
        try:
            return data.decode(enc)
        except Exception:
            continue
    return data.decode("utf-8", errors="replace")


def read_text_file(path):
    """
    读一个文本类文件，返回 (文本, 错误信息)。

    支持：txt / md / csv / log / json 等纯文本  +  docx（用标准库解，不装第三方库）
    不支持：老式 .doc（会给出明确提示，让你另存为 docx 或 txt）
    """
    if not path or not os.path.isfile(path):
        return "", "文件不存在：%s" % path

    ext = os.path.splitext(path)[1].lower()

    if ext in (".doc",):
        return "", "不支持老式 .doc 格式（需要额外依赖）。请在 Word/WPS 里另存为 .docx 或 .txt 再试。"

    if ext in WORD_EXTS:
        return _read_docx(path)

    try:
        with open(path, "rb") as f:
            data = f.read()
        return _decode_bytes(data), ""
    except Exception as e:                       # noqa: BLE001
        return "", "读取失败：%s: %s" % (type(e).__name__, e)


def _read_docx(path):
    """用 zipfile + 正则解 docx（Word 的 .docx 本质是个 zip 包）。"""
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            target = "word/document.xml"
            if target not in names:
                return "", "这个 .docx 里找不到正文（可能是加密文档）。"
            xml = z.read(target).decode("utf-8", errors="replace")
    except zipfile.BadZipFile:
        return "", "这个文件不是有效的 .docx（可能是老式 .doc 改了后缀）。"
    except Exception as e:                       # noqa: BLE001
        return "", "读取 docx 失败：%s: %s" % (type(e).__name__, e)

    # 一段一个 <w:p>，段内文字散落在多个 <w:t> 里
    lines = []
    try:
        for para in re.findall(r"<w:p[ >].*?</w:p>|<w:p/>", xml, re.S):
            texts = re.findall(r"<w:t[^>]*>(.*?)</w:t>", para, re.S)
            if not texts:
                lines.append("")
                continue
            joined = "".join(texts)
            joined = re.sub(r"<[^>]+>", "", joined)
            lines.append(html.unescape(joined))
    except Exception:
        return "", "解析 docx 正文失败。"

    # 压缩连续空行，但保留段落之间的空行（节点1 的"按空行"要靠它分段）
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip(), ""


def read_text_files(paths):
    """
    批量读文本文件，返回 (合并文本, 明细列表, 错误列表)。

    合并时**每个文件之间自动留一个空行** ——
    否则上一个文件的结尾会和下一个文件的开头粘成一条，
    节点1 用"按空行"或"智能"就能正确分段。
    """
    chunks = []
    details = []
    errors = []
    for p in paths or []:
        text, err = read_text_file(p)
        name = os.path.basename(p)
        if err:
            errors.append("%s：%s" % (name, err))
            details.append({"path": p, "name": name, "chars": 0, "ok": False, "error": err})
            continue
        chunks.append(text)
        details.append({"path": p, "name": name, "chars": len(text), "ok": True, "error": ""})
    merged = "\n\n".join(c for c in chunks if c.strip())
    return merged, details, errors
