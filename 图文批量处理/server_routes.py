# -*- coding: utf-8 -*-
"""
server_routes.py
================
前端与后端之间的 HTTP 接口。全部挂在 ComfyUI 自带的 HTTP 服务上，
**不开新端口、不引第三方依赖**。

接口一览
--------
POST /txt_buchi/watermark      下发水印文案（唯一权威副本在后端）
POST /txt_buchi/pick           弹系统选择窗口（文件夹 / 文件 / 另存为）
GET  /txt_buchi/thumb          缩略图（?p=<路径的base64url>&s=200）
POST /txt_buchi/upload         拖拽进来的文件落盘，返回真实路径
GET  /txt_buchi/default_lib_dirs  图库默认目录（后端自动探测，不含任何个人路径）
POST /txt_buchi/scan           扫描文件夹，列出里面的图片 / 文本文件（含宽高）
POST /txt_buchi/read_text      读文本文件（txt/md/docx），汇总返回
POST /txt_buchi/export         导出提示词到本地（逐条 / 合并）
POST /txt_buchi/save_images    把一批图片另存到指定文件夹（右键菜单用，绝不覆盖）
GET  /txt_buchi/cards          取"运行前端"收集到的图片卡片（节点3 用）
POST /txt_buchi/cards/clear    清掉某个节点的收集缓存

设计约束
--------
- 所有耗时操作（缩略图、读文件、扫描）都丢到线程池里跑，
  不阻塞 ComfyUI 的 asyncio 事件循环。
- 失败一律返回 ok=False + 中文提示，绝不让前端卡住。
"""

import asyncio
import base64
import json
import os
import shutil
import threading
import time
import urllib.request

from server import PromptServer

from . import folder_pick
from . import image_tools as it
from . import watermark as wm_mod

# 导入即自检：水印被动过就在服务端日志里报警
wm_mod.loud_selfcheck()

_REGISTERED = False

# ---------------------------------------------------------------------------
# 收集缓存：node_unique_id -> {"cards": [...], "text": "...", "lines": [...], "stats": {...}}
#
# 节点执行时往这里写，"前端按钮"（反推 / 拆分TXT / 运行前端）执行完再拉走。
# 为什么要绕这一圈：ComfyUI 节点的输出口只往下游送，前端读不到运行时的值，
# 所以由后端把结果"捎带"写进这个缓存，前端再取。
# ---------------------------------------------------------------------------
COLLECT_STORE = {}
_COLLECT_LOCK = threading.Lock()
_COLLECT_KEEP = 500          # 卡片最多留这么多张，防止无限增长


def _bucket(node_id):
    return COLLECT_STORE.setdefault(str(node_id), {
        "cards": [], "text": "", "lines": [], "names": [], "stats": {},
    })


def collect_append(node_id, cards):
    """
    把一批图片卡片追加到某个节点的收集缓存（按内容指纹去重）。

    去重口径：只跟**缓存里已有**的卡片比指纹，**同一批内部不互相比对**。
    原因：上游 batch_size=N 时可能产出多张完全一样的图
    （EmptyImage 纯色批、同 seed 重复生成等），用户要几张就该给几张，
    不能悄悄吃掉。重复点「运行前端」时，与已有卡片相同的才会被跳过。
    """
    if not node_id or not cards:
        return
    with _COLLECT_LOCK:
        bucket = _bucket(node_id)
        # 只收集"已有卡片"的指纹；批内新卡的指纹**不回填**，避免批内互相误杀
        existing = {str(c.get("fp") or "") for c in bucket["cards"] if c.get("fp")}
        accepted = []
        for c in cards:
            fp = str(c.get("fp") or "")
            if fp and fp in existing:
                continue
            bucket["cards"].append(c)
            accepted.append(c)
        if len(bucket["cards"]) > _COLLECT_KEEP:
            del bucket["cards"][: len(bucket["cards"]) - _COLLECT_KEEP]

    # 实时收图推送（2026-11-24）：图一进缓存就主动通知前端来拉，
    # 不再等整条 prompt 跑完的 execution_success —— 否则多张串跑时，
    # 第一张图虽然早就存进来了，卡片框却要等最后一张跑完才一起显示。
    # send_sync 是线程安全的（call_soon_threadsafe），节点 worker 线程里可放心调。
    # 失败不影响收图本身，前端还有 execution_success 兜底。
    if accepted:
        try:
            PromptServer.instance.send_sync("tb_collect", {
                "node": str(node_id), "count": len(accepted),
            })
        except Exception:
            pass


def text_store_set(node_id, text):
    """记录一次反推收到的文本（覆盖式，前端每轮取一次，避免顺序错位）。"""
    if not node_id:
        return
    with _COLLECT_LOCK:
        _bucket(node_id)["text"] = str(text or "")


def split_store_set(node_id, lines, stats=None, names=None):
    """
    记录一次 TXT 拆分的结果。

    names 与 lines **一一对应**：每条提示词"来自哪个文件"的文件名。
    有了它，拆出来的卡片就能按名字和「图片批量加载」配对（图1.png ↔ 图1.txt）。
    拿不到文件名时传 None / 空列表，前端会按空名字处理。
    """
    if not node_id:
        return
    lines = [str(x) for x in (lines or [])]
    if names is None:
        nm = []
    else:
        nm = [str(x or "") for x in names]
    if len(nm) != len(lines):
        nm = (nm + [""] * len(lines))[: len(lines)]          # 长度兜底，绝不越界
    with _COLLECT_LOCK:
        b = _bucket(node_id)
        b["lines"] = lines
        b["names"] = nm
        b["stats"] = dict(stats or {})


def collect_take(node_id, clear=True):
    """取出某个节点的收集缓存。"""
    with _COLLECT_LOCK:
        b = _bucket(node_id)
        out = {
            "cards": list(b.get("cards") or []),
            "text": str(b.get("text") or ""),
            "lines": list(b.get("lines") or []),
            "names": list(b.get("names") or []),
            "stats": dict(b.get("stats") or {}),
        }
        if clear:
            COLLECT_STORE[str(node_id)] = {
                "cards": [], "text": "", "lines": [], "names": [], "stats": {},
            }
        return out


def collect_fps(node_id):
    """
    只取收集缓存里已有卡片的指纹集合（不清空、不动数据）。

    用途（2026-10-12）：批量循环里，前端来不及把新收的卡片同步回节点的
    cards_json，下一轮提交时 known_fps 还是旧的 —— 同一张图会被当"新图"
    重复收、重复落盘。收图前先问这里要一份指纹，跨轮次也能去重。
    """
    with _COLLECT_LOCK:
        b = _bucket(node_id)
        return {str(c.get("fp") or "") for c in (b.get("cards") or []) if c.get("fp")}


def collect_clear(node_id):
    with _COLLECT_LOCK:
        COLLECT_STORE[str(node_id)] = {
            "cards": [], "text": "", "lines": [], "names": [], "stats": {},
        }


# ---------------------------------------------------------------------------
# 通用返回
# ---------------------------------------------------------------------------
def _json(data, status=200):
    """用纯标准库拼 JSON 响应，避免引入 aiohttp.web 的版本差异。"""
    body = json.dumps(data, ensure_ascii=False).encode("utf-8")
    from aiohttp import web
    return web.Response(body=body, content_type="application/json", status=status)


def _jpg(data, status=200):
    """
    缩略图一律**禁缓存**（2026-10-12）。

    起因：缩略图的 URL 只由「路径 + 边长」决定，图的内容一变（比如那张一片透明的
    空图被改成棋盘格底）、URL 却没变，浏览器就一直在用缓存里的旧图 —— 用户重启
    ComfyUI 后看到的还是原来那张白卡，反馈"还是不行"。
    这条路由本来开销就很小（内存缓存命中时几乎零成本），禁掉浏览器缓存最稳。
    """
    from aiohttp import web
    return web.Response(
        body=data, content_type="image/jpeg", status=status,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
        },
    )


_MIME_BY_EXT = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".jfif": "image/jpeg", ".webp": "image/webp", ".bmp": "image/bmp",
    ".gif": "image/gif", ".tif": "image/tiff", ".tiff": "image/tiff",
    ".avif": "image/avif",
}


def _mime_of(path):
    ext = os.path.splitext(str(path or ""))[1].lower()
    return _MIME_BY_EXT.get(ext, "application/octet-stream")


async def _body(request):
    """读请求体 JSON，容错。"""
    try:
        raw = await request.text()
        if not raw:
            return {}
        return json.loads(raw)
    except Exception:
        return {}


def _b64_decode(s):
    """urlsafe base64 -> 文本（用于在 URL 里安全地传中文路径）。"""
    try:
        s = str(s or "")
        pad = "=" * (-len(s) % 4)
        return base64.urlsafe_b64decode((s + pad).encode("ascii")).decode("utf-8")
    except Exception:
        return ""


# ---------------------------------------------------------------------------
# 各接口实现
# ---------------------------------------------------------------------------
async def watermark_route(request):
    return _json(wm_mod.payload())


async def pick_route(request):
    data = await _body(request)
    loop = __import__("asyncio").get_running_loop()
    res = await loop.run_in_executor(
        None,
        lambda: folder_pick.pick(
            mode=str(data.get("mode") or "dir"),
            title=str(data.get("title") or "请选择"),
            initial=str(data.get("initial") or ""),
            filetypes=data.get("filetypes") or [],
            timeout=int(data.get("timeout") or folder_pick.DEFAULT_TIMEOUT),
        ),
    )
    return _json(res)


async def thumb_route(request):
    raw = request.query.get("p") or ""
    path = _b64_decode(raw) if raw else ""
    try:
        size = int(request.query.get("s") or 200)
    except Exception:
        size = 200
    size = max(48, min(size, 1024))
    try:
        quality = int(request.query.get("q") or 88)
    except Exception:
        quality = 88
    quality = max(50, min(quality, 95))

    if not path or not os.path.isfile(path):
        return _jpg(b"", status=404)
    if not path.lower().endswith(it.IMAGE_EXTS):
        return _jpg(b"", status=415)

    loop = __import__("asyncio").get_running_loop()
    data = await loop.run_in_executor(None, lambda: it.thumbnail_bytes(path, size, quality))
    if not data:
        return _jpg(b"", status=500)
    return _jpg(data)


async def full_route(request):
    """
    原图（全屏看图用）。?p=<路径的base64url>

    thumb 接口的边长上限是 1024，放大到全屏看细节还是糊，所以单开一条给原图。
    用 FileResponse 流式返回（大图不整块进内存），拿不到就退回读文件。
    失败一律 404/415 —— 前端 onerror 里会自动退回 thumbURL(…, 1024)，
    所以老版本后端没有这条路由时，看图功能只是"清晰度差一点"，不会坏。
    """
    raw = request.query.get("p") or ""
    path = _b64_decode(raw) if raw else ""
    from aiohttp import web
    if not path or not os.path.isfile(path):
        return web.Response(status=404)
    if not path.lower().endswith(it.IMAGE_EXTS):
        return web.Response(status=415)

    try:
        return web.FileResponse(path)                  # 流式，支持 range
    except Exception:                                  # noqa: BLE001
        pass
    try:
        with open(path, "rb") as f:
            data = f.read()
    except Exception as e:                             # noqa: BLE001
        print("[batch-Buchi] 读原图失败 %s: %s" % (path, e))
        return web.Response(status=500)
    if not data:
        return web.Response(status=500)
    return web.Response(body=data, content_type=_mime_of(path))


async def upload_route(request):
    """
    接收前端拖拽进来的文件（multipart/form-data），落盘到 ComfyUI 的 input 目录。
    返回落盘后的真实路径列表 —— 前端拿到后在卡片里读缩略图。
    """
    saved = []
    errors = []
    try:
        reader = await request.multipart()
    except Exception as e:                       # noqa: BLE001
        return _json({"ok": False, "paths": [], "errors": ["上传失败：%s" % e]})

    while True:
        try:
            part = await reader.next()
        except Exception:
            break
        if part is None:
            break
        if part.name != "file":
            try:
                await part.release()
            except Exception:
                pass
            continue

        filename = it.safe_name(getattr(part, "filename", "") or "file", "file")
        try:
            data = await part.read()
        except Exception as e:                   # noqa: BLE001
            errors.append("%s：读取失败 %s" % (filename, e))
            continue

        if not data:
            continue
        if len(data) > 200 * 1024 * 1024:
            errors.append("%s：文件超过 200MB，已跳过" % filename)
            continue

        target = os.path.join(it.input_dir(), filename)
        stem, ext = os.path.splitext(filename)
        n = 1
        while os.path.exists(target):
            target = os.path.join(it.input_dir(), "%s-%d%s" % (stem, n, ext))
            n += 1
        try:
            with open(target, "wb") as f:
                f.write(data)
            saved.append(target)
        except Exception as e:                   # noqa: BLE001
            errors.append("%s：写入失败 %s" % (filename, e))

    return _json({"ok": len(saved) > 0, "paths": saved, "errors": errors})


async def default_lib_dirs_route(request):  # noqa: ARG001
    """「图片例库」默认目录：自动探测 + 用户配置，**不含任何个人绝对路径**。

    GET /txt_buchi/default_lib_dirs → {ok, dirs, legacy, source, hint}

    2026-11-30 发布前修复：原来前端写死了开发者电脑上的绝对路径，
    换台电脑必然失效。现在由后端按「环境变量 BUCHI_GALLERY_DIR →
    ComfyUI 自己的 models/image」给出候选；旧位置只由
    BUCHI_GALLERY_LEGACY_DIRS 显式声明，默认空。用户仍可随时手动选目录。
    """
    dirs, legacy = [], []

    def collect(raw, out):
        for part in (raw or "").split(os.pathsep):
            p = part.strip()
            if not p:
                continue
            p = os.path.abspath(p)
            if os.path.isdir(p) and p not in out:
                out.append(p)

    collect(os.environ.get("BUCHI_GALLERY_DIR", ""), dirs)
    collect(os.environ.get("BUCHI_GALLERY_LEGACY_DIRS", ""), legacy)
    try:
        import folder_paths  # noqa: PLC0415
        base = getattr(folder_paths, "models_dir", None)
        if base:
            p = os.path.abspath(os.path.join(base, "image"))
            if os.path.isdir(p) and p not in dirs:
                dirs.append(p)
    except Exception:  # noqa: BLE001
        pass
    return _json({"ok": True, "dirs": dirs, "legacy": legacy,
                  "source": "BUCHI_GALLERY_DIR → ComfyUI/models/image",
                  "hint": "没探测到图库目录时，请在「图片例库」点「选择库目录」手动指定"})


async def scan_route(request):
    """
    扫描文件夹（或列出一批路径），返回文件清单。
    body: {"folder": "...", "paths": [...], "kind": "image"|"text", "recursive": true,
           "withSize": false, "limit": 30000}

    withSize=false：只列文件名，不逐张开图读宽高 —— 图库浏览（8738 张）用它，
    从十几秒降到 1 秒内；卡片尺寸另走 withSize=true 的按路径查询。
    """
    data = await _body(request)
    folder = str(data.get("folder") or "")
    paths = list(data.get("paths") or [])
    kind = str(data.get("kind") or "image")
    recursive = bool(data.get("recursive", True))
    with_size = bool(data.get("withSize", True))
    try:
        limit = int(data.get("limit") or 5000)
    except Exception:
        limit = 5000
    limit = max(1, min(limit, 100000))

    exts = it.IMAGE_EXTS if kind == "image" else (it.TEXT_EXTS + it.WORD_EXTS)

    loop = __import__("asyncio").get_running_loop()

    def _work():
        out = []
        if folder:
            out.extend(it.list_files(folder, exts, recursive=recursive, limit=limit))
        for p in paths:
            if not os.path.isfile(p):
                continue
            if kind == "image" and not str(p).lower().endswith(it.IMAGE_EXTS):
                continue
            out.append(p)
        # 去重并保持顺序
        seen = set()
        uniq = []
        for p in out:
            key = os.path.normcase(os.path.abspath(p))
            if key in seen:
                continue
            seen.add(key)
            uniq.append(p)
        return uniq

    files = await loop.run_in_executor(None, _work)

    items = []
    for p in files:
        item = {"path": p, "name": os.path.basename(p)}
        if kind == "image":
            if with_size:
                w, h = it.image_size(p)
            else:
                w, h = 0, 0
            item["w"] = w
            item["h"] = h
            # 文件字节数：不读图也能"按体积排序"，几乎零成本
            try:
                item["size"] = os.path.getsize(p)
            except Exception:
                item["size"] = 0
        else:
            try:
                item["size"] = os.path.getsize(p)
            except Exception:
                item["size"] = 0
        items.append(item)

    return _json({"ok": True, "count": len(items), "files": items})


# ----------------------------------------------------------------------
# 结构化图库（孤海 GHIL）的**子分类索引**
#   孤海原节点的子分类不在目录里，而在各分类的 data/*.json 索引中：
#     costume/data/costume-zh.json    -> "分类"     春装 / 夏装 / 秋装 / 冬装 / 内衣 / 性感 / 泳装 / 派对
#     pose/data/pose-zh.json          -> "体系" + "分类"   全身单人・标准系 / 站姿 …
#     hair/data/hairstyle-zh.json     -> "hair_zh"  短发 / 中发 / 中长发 / 长发
#     portrait/data/portrait-zh.json  -> "section_zh"  正脸参考 / 造型参考
#   每条记录用「原图文件名（去扩展名）」和磁盘上的图片对上。
# ----------------------------------------------------------------------
_LIB_INDEX_FILES = {
    "costume":  ("costume-zh.json",    ["分类"]),
    "pose":     ("pose-zh.json",       ["体系", "分类"]),
    "hair":     ("hairstyle-zh.json",  ["hair_zh"]),
    "portrait": ("portrait-zh.json",   ["section_zh", "hair_zh"]),
}


def _index_key(row):
    """从一条索引记录里取出「能跟磁盘文件名对上」的主名。"""
    for k in ("id", "full", "原图", "preview", "预览图", "thumb", "缩略图"):
        v = row.get(k)
        if not v:
            continue
        name = os.path.basename(str(v).replace("\\", "/")).strip()
        if name:
            return os.path.splitext(name)[0]
    return ""


async def libindex_route(request):
    """
    读图库的子分类索引（只读文本 json，毫秒级）。
    body: {"folder": "<库根目录>"}
    返回: {"ok": true, "maps": {"costume": {"SPR-0001": ["春装"]}, ...}}
    """
    data = await _body(request)
    folder = str(data.get("folder") or "")
    if not folder or not os.path.isdir(folder):
        return _json({"ok": True, "maps": {}})

    def _work():
        maps = {}
        for kind, (fname, fields) in _LIB_INDEX_FILES.items():
            path = os.path.join(folder, kind, "data", fname)
            if not os.path.isfile(path):
                continue
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    rows = json.load(fh)
            except Exception:
                continue
            if not isinstance(rows, list):
                continue
            m = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                key = _index_key(row)
                if not key:
                    continue
                segs = []
                for fl in fields:
                    val = str(row.get(fl) or "").strip()
                    if val and val not in segs:
                        segs.append(val)
                if segs:
                    m[key] = segs
            if m:
                maps[kind] = m
        return maps

    loop = __import__("asyncio").get_running_loop()
    maps = await loop.run_in_executor(None, _work)
    total = sum(len(v) for v in maps.values())
    return _json({"ok": True, "count": total, "maps": maps})


async def read_text_route(request):
    """读一批文本文件，汇总成一条返回。"""
    data = await _body(request)
    paths = [str(p) for p in (data.get("paths") or []) if p]
    folder = str(data.get("folder") or "")
    recursive = bool(data.get("recursive", True))

    loop = __import__("asyncio").get_running_loop()

    def _work():
        all_paths = list(paths)
        if folder:
            all_paths.extend(it.list_files(folder, it.TEXT_EXTS + it.WORD_EXTS, recursive=recursive))
        # 去重保持顺序
        seen = set()
        uniq = []
        for p in all_paths:
            k = os.path.normcase(os.path.abspath(p))
            if k in seen:
                continue
            seen.add(k)
            uniq.append(p)
        return it.read_text_files(uniq)

    merged, details, errors = await loop.run_in_executor(None, _work)
    return _json({
        "ok": True,
        "text": merged,
        "count": len([d for d in details if d.get("ok")]),
        "details": details,
        "errors": errors,
    })


async def export_route(request):
    """
    导出提示词。

    body:
      {
        "dir":  "<导出目录>",
        "mode": "each" | "merge",
        "cards": [{"name": "海边少女.png", "text": "...", "source": "image"}, ...]
      }

    - mode="each"  ：每张卡片一个 txt。图片来源用图片名，文本来源按 01/02 序号。
    - mode="merge" ：全部合并成一个 txt，自动命名「提示词合集_时间戳.txt」。
    """
    data = await _body(request)
    out_dir = str(data.get("dir") or "").strip()
    mode = str(data.get("mode") or "each")
    cards = data.get("cards") or []

    if not out_dir:
        return _json({"ok": False, "count": 0, "dir": "", "error": "没有指定导出目录。"})
    if not os.path.isdir(out_dir):
        try:
            os.makedirs(out_dir, exist_ok=True)
        except Exception as e:                   # noqa: BLE001
            return _json({"ok": False, "count": 0, "dir": out_dir,
                          "error": "导出目录不存在，也无法创建：%s" % e})

    texts = []
    for c in cards:
        if not isinstance(c, dict):
            continue
        t = str(c.get("text") or "").strip()
        if not t:
            continue
        texts.append({"name": str(c.get("name") or ""), "text": t,
                      "source": str(c.get("source") or "text")})

    if not texts:
        return _json({"ok": False, "count": 0, "dir": out_dir, "error": "没有可导出的提示词（卡片是空的）。"})

    written = []
    errors = []

    if mode == "merge":
        stamp = time.strftime("%Y%m%d_%H%M%S")
        fname = "提示词合集_%s.txt" % stamp
        target = os.path.join(out_dir, fname)
        try:
            with open(target, "w", encoding="utf-8") as f:
                f.write("\n\n".join(t["text"] for t in texts))
            written.append(target)
        except Exception as e:                   # noqa: BLE001
            errors.append("写入 %s 失败：%s" % (fname, e))
    else:
        used = set()
        for i, item in enumerate(texts, start=1):
            raw_name = item["name"]
            if item["source"] == "image" and raw_name:
                stem = os.path.splitext(it.safe_name(raw_name, "image"))[0]
            elif raw_name:
                stem = os.path.splitext(it.safe_name(raw_name, "text"))[0]
            else:
                stem = "%02d" % i
            stem = stem or ("%02d" % i)

            fname = "%s.txt" % stem
            k = fname.lower()
            n = 1
            while k in used:
                fname = "%s-%d.txt" % (stem, n)
                k = fname.lower()
                n += 1
            used.add(k)

            target = os.path.join(out_dir, fname)
            try:
                with open(target, "w", encoding="utf-8") as f:
                    f.write(item["text"])
                written.append(target)
            except Exception as e:               # noqa: BLE001
                errors.append("写入 %s 失败：%s" % (fname, e))

    return _json({
        "ok": len(written) > 0,
        "count": len(written),
        "dir": out_dir,
        "files": [os.path.basename(p) for p in written],
        "errors": errors,
    })


def _do_save_images(out_dir, items):
    """
    真干活的同步部分（丢线程池）。返回 {"ok","count","dir","files","errors"}。

    命名规则：优先用卡片名，没有就用源文件名；扩展名缺失时从源文件补。
    重名规则：目标文件夹里已有同名文件 -> **自动加 -1 -2 …**，绝不覆盖（用户 2026-10-11 定）。
    """
    copied = []
    errors = []
    used = set()                      # 本次已经用掉的名字（防止同一批里互相撞名）

    for i, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            continue
        src = str(item.get("path") or "")
        if not src or not os.path.isfile(src):
            errors.append("找不到文件：%s" % (src or "（空路径）"))
            continue

        src_base = os.path.basename(src)
        raw = str(item.get("name") or "").strip() or src_base
        base = it.safe_name(raw, "image")            # 去路径分隔符 / 非法字符，保留中文
        stem, ext = os.path.splitext(base)
        if not ext:
            ext = os.path.splitext(src_base)[1] or ".png"
        stem = stem or ("image_%02d" % i)

        # 原地"另存"：源文件本来就在这个文件夹里、名字也没改 —— 没什么可做的。
        # 这一条要**先**判，否则会被下面的"重名加序号"拦走，白白多出一份 -1。
        if (os.path.normcase(os.path.abspath(os.path.dirname(src)))
                == os.path.normcase(os.path.abspath(out_dir))
                and os.path.normcase(stem + ext) == os.path.normcase(src_base)):
            errors.append("%s 本来就在这个文件夹里" % src_base)
            continue

        cand = stem + ext
        n = 1
        while (os.path.normcase(cand) in used
               or os.path.exists(os.path.join(out_dir, cand))):
            cand = "%s-%d%s" % (stem, n, ext)
            n += 1
        used.add(os.path.normcase(cand))

        dst = os.path.join(out_dir, cand)
        try:
            shutil.copy2(src, dst)                   # 连修改时间一起拷，方便按时间排序
            copied.append(cand)
        except Exception as e:                       # noqa: BLE001
            errors.append("保存 %s 失败：%s" % (cand, e))

    return {"ok": len(copied) > 0, "count": len(copied), "dir": out_dir,
            "files": copied, "errors": errors}


async def save_images_route(request):
    """
    把一批图片**另存到指定文件夹**（图片卡片右键菜单「另存为…」用）。

    body:
      {
        "dir":   "<目标目录>",
        "items": [{"path": "<ComfyUI>/input/a.png", "name": "a.png"}, ...]
      }

    为什么要走后端：卡片的"选中"是前端状态，浏览器原生右键只能存鼠标指的那一张，
    而且存下来的是**缩略图**（质量差）。走后端 = 一次把你勾选的**原图**全部拷过去。
    """
    data = await _body(request)
    out_dir = str(data.get("dir") or "").strip()
    items = data.get("items") or []

    if not out_dir:
        return _json({"ok": False, "count": 0, "dir": "",
                      "error": "没有指定保存到哪个文件夹。"})
    if not items:
        return _json({"ok": False, "count": 0, "dir": out_dir,
                      "error": "没有要保存的图片。"})
    if not os.path.isdir(out_dir):
        try:
            os.makedirs(out_dir, exist_ok=True)
        except Exception as e:                       # noqa: BLE001
            return _json({"ok": False, "count": 0, "dir": out_dir,
                          "error": "目标文件夹不存在，也无法创建：%s" % e})

    loop = __import__("asyncio").get_running_loop()
    return _json(await loop.run_in_executor(None, lambda: _do_save_images(out_dir, items)))


async def collect_route(request):
    """取某个节点的收集结果（图片卡片 / 反推文本 / 拆分结果）。"""
    node_id = request.query.get("node") or ""
    clear = (request.query.get("clear") or "1") not in ("0", "false", "no")
    data = collect_take(node_id, clear=clear)
    data["ok"] = True
    return _json(data)


async def cards_clear_route(request):
    data = await _body(request)
    collect_clear(str(data.get("node") or ""))
    return _json({"ok": True})


async def seen_reset_route(request):
    """
    把某个节点"本进程收过的图片指纹"对齐到前端卡片框现有的那一批。

    卡片被删掉后，它的指纹留在后端的 ``_SEEN_FPS`` 里，那张图就再也收不回来了
    （会被当"重复"跳过）—— "删掉一张还能单独收回来"就是这么坏的。
    前端每次点「运行前端」之前调一次，把删掉的那些"忘掉"。
    """
    data = await _body(request)
    node_id = str(data.get("node") or "")
    if not node_id:
        return _json({"ok": False, "error": "没有指定节点。"})
    try:
        # 延迟导入：node_image_batch 反过来会 import 本模块，顶层导入会成环
        from . import node_image_batch as _ib
        _ib.seen_fps_reset(node_id, data.get("fps") or [])
    except Exception as e:                       # noqa: BLE001
        return _json({"ok": False, "error": str(e)})
    return _json({"ok": True})


# ---------------------------------------------------------------------------
# 注册
# ---------------------------------------------------------------------------
def _add_route(method, path, handler):
    """
    把 handler 挂到 PromptServer 的路由上。
    新老版本 aiohttp / ComfyUI 都兼容：先试装饰器式，再退回 add_route / router.add_route。
    """
    routes = getattr(PromptServer.instance, "routes", None)
    if routes is None:
        raise RuntimeError("PromptServer.routes 不可用")

    # 方式一：装饰器式（aiohttp 3.8+ 的 RouteTableDef 支持）
    try:
        getattr(routes, method)(path)(handler)
        return True
    except Exception:
        pass

    # 方式二：add_route（部分版本）
    try:
        import aiohttp.web as _web
        m = {"get": "GET", "post": "POST"}[method]
        routes.add_route(m, path, handler)
        return True
    except Exception:
        pass

    # 方式三：底层 router
    try:
        m = {"get": "GET", "post": "POST"}[method]
        routes.router.add_route(m, path, handler)
        return True
    except Exception:
        pass

    return False


def _ollama_translate_sync(text, direction="zh2en"):
    src = str(text or "").strip()
    if not src:
        return True, "", ""
    url = "http://127.0.0.1:11434"
    model = ""
    try:
        cfg_path = os.path.join(
            os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))),
            "user", "ComfyUI-Toolkit-Buchi-Data", "ai_notes_config.json",
        )
        if os.path.isfile(cfg_path):
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            if isinstance(cfg, dict):
                url = str(cfg.get("ollama_url") or url).rstrip("/")
                model = str(cfg.get("ollama_model") or "").strip()
    except Exception:
        pass
    try:
        req = urllib.request.Request(url + "/api/tags")
        with urllib.request.urlopen(req, timeout=4) as resp:
            tags = json.loads(resp.read().decode("utf-8", errors="replace"))
        models = [m.get("name", "") for m in (tags.get("models") or []) if m.get("name")]
        if not models:
            return False, "", "本地 Ollama 未安装任何模型"
        if not model or model not in models:
            model = models[0]
    except Exception as e:
        return False, "", f"本地 Ollama 未启动或不可达: {e}"

    if direction == "en2zh":
        sys_p = "你是 AI 绘画提示词翻译助手。请把用户提供的英文绘画提示词准确、自然地翻译为中文，只输出译文正文，不要加任何解释、引号或前缀。"
    else:
        sys_p = "你是 AI 绘画提示词翻译助手。请把用户提供的中文绘画提示词准确、地道地翻译为适合 Stable Diffusion / Flux / Midjourney 的英文提示词，只输出英文译文正文，不要加任何解释、引号或前缀。"

    payload = json.dumps({
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": sys_p},
            {"role": "user", "content": src},
        ],
        "options": {"temperature": 0.2},
    }, ensure_ascii=False).encode("utf-8")
    try:
        req = urllib.request.Request(
            url + "/api/chat",
            data=payload,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=45) as resp:
            res = json.loads(resp.read().decode("utf-8", errors="replace"))
        out = str((res.get("message") or {}).get("content") or "").strip()
        return True, out, ""
    except Exception as e:
        return False, "", f"Ollama 翻译失败: {e}"


async def translate_route(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    text = str((body or {}).get("text") or "")
    direction = str((body or {}).get("direction") or "zh2en")
    ok, result, err = await asyncio.to_thread(_ollama_translate_sync, text, direction)
    return _json({"ok": ok, "text": result, "error": err})


def register_routes():
    """注册全部接口。失败不影响节点本身使用。"""
    global _REGISTERED
    if _REGISTERED:
        return True

    table = [
        # watermark 同时挂 GET 与 POST：
        #   前端用 GET 读（txt_buchi_common.js 的 getJSON）；
        #   外部脚本/调试通常用 POST。
        #   曾经只挂 POST，结果前端拿到 405、只能走兜底文案，复算校验形同虚设。
        ("get", "/txt_buchi/watermark", watermark_route),
        ("post", "/txt_buchi/watermark", watermark_route),
        ("post", "/txt_buchi/pick", pick_route),
        ("get", "/txt_buchi/thumb", thumb_route),
        ("get", "/txt_buchi/full", full_route),
        ("post", "/txt_buchi/upload", upload_route),
        ("get", "/txt_buchi/default_lib_dirs", default_lib_dirs_route),
        ("post", "/txt_buchi/scan", scan_route),
        ("post", "/txt_buchi/libindex", libindex_route),
        ("post", "/txt_buchi/read_text", read_text_route),
        ("post", "/txt_buchi/export", export_route),
        ("post", "/txt_buchi/save_images", save_images_route),
        ("get", "/txt_buchi/collect", collect_route),
        ("post", "/txt_buchi/cards/clear", cards_clear_route),
        ("post", "/txt_buchi/seen/reset", seen_reset_route),
        ("post", "/txt_buchi/translate", translate_route),
    ]

    ok_count = 0
    for method, path, handler in table:
        try:
            if _add_route(method, path, handler):
                ok_count += 1
        except Exception as e:                   # noqa: BLE001
            print("[batch-Buchi] 接口注册失败 %s %s: %s" % (method.upper(), path, e))

    _REGISTERED = ok_count > 0
    print("[batch-Buchi] HTTP 接口注册完成：%d/%d" % (ok_count, len(table)))
    return _REGISTERED
