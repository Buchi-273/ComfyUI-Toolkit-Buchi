# -*- coding: utf-8 -*-
"""
picker_covers.py
================
为智能模型路由的可视化选择器提供封面图能力:
1. 读取封面: 优先同目录同名图片 (.preview.png/.jpg/.webp, .png/.jpg/.webp),
   其次读取 .safetensors 文件头内置 modelspec.thumbnail。
2. 上传/粘贴封面: 保存为同目录 <stem>.preview.png (与 ComfyUI 官方模型库通用)。
3. 一键从 Civitai 拉取健康封面图:
   - 本地已有同名图直接跳过,绝不覆盖;
   - 按文件 SHA256 匹配 Civitai 模型版本;
   - 严格过滤健康图 (nsfwLevel <= 1 且非视频), 保存为 <stem>.preview.png。
"""

import base64
import hashlib
import json
import os
import re
import struct
import time
import urllib.request
import urllib.parse
import urllib.error

import folder_paths as _folder_paths

_IMG_EXTS = (
    ".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp",
    ".png", ".jpg", ".jpeg", ".webp",
)

_MIME_MAP = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


def resolve_model_file(kind: str, name: str) -> str:
    """把下拉框里的相对名称解析成磁盘真实路径。"""
    if not name or name in ("None", "无", "(未选)"):
        return ""
    cats = ["loras"] if kind == "lora" else ["diffusion_models", "unet", "checkpoints"]
    for cat in cats:
        try:
            p = _folder_paths.get_full_path(cat, name)
            if p and os.path.isfile(p):
                return p
        except Exception:
            pass
    return ""


def find_local_cover(model_path: str) -> str:
    """查找同目录同名封面图,兼容 <stem>.preview.png / <stem>.png / <filename>.png。"""
    if not model_path or not os.path.isfile(model_path):
        return ""
    stem, _ = os.path.splitext(model_path)
    for ext in _IMG_EXTS:
        cand = stem + ext
        if os.path.isfile(cand):
            return cand
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        cand = model_path + ext
        if os.path.isfile(cand):
            return cand
    return ""


def read_safetensors_thumbnail(model_path: str):
    """尝试从 .safetensors 文件头读取 modelspec.thumbnail (返回 (bytes, mime) 或 (None, None))。"""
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


def get_cover_bytes(kind: str, name: str):
    """返回 (bytes, mime) 或 (None, None)。"""
    model_path = resolve_model_file(kind, name)
    if not model_path:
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


def save_cover_from_data_url(kind: str, name: str, data_url: str) -> dict:
    """将前端传来的 data:image/... 保存为同目录 <stem>.preview.png。"""
    model_path = resolve_model_file(kind, name)
    if not model_path:
        return {"ok": False, "error": "找不到本地模型文件"}
    if not data_url or "," not in data_url:
        return {"ok": False, "error": "无效的图片数据"}
    try:
        _, b64 = data_url.split(",", 1)
        raw = base64.b64decode(b64)
        stem, _ = os.path.splitext(model_path)
        out_path = stem + ".preview.png"
        with open(out_path, "wb") as f:
            f.write(raw)
        return {"ok": True, "path": out_path}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _calc_sha256(file_path: str) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().upper()


def _is_safe_image(img_obj: dict) -> bool:
    """严格判定健康图片: 非视频, 且 nsfwLevel <= 1 (PG) 且 nsfw 非 True。"""
    if not isinstance(img_obj, dict):
        return False
    url = str(img_obj.get("url") or "")
    if not url:
        return False
    if img_obj.get("type") == "video" or url.lower().endswith((".mp4", ".webm", ".mov")):
        return False
    nsfw_level = img_obj.get("nsfwLevel")
    if isinstance(nsfw_level, (int, float)):
        return nsfw_level <= 1
    nsfw = img_obj.get("nsfw")
    if isinstance(nsfw, bool):
        return not nsfw
    if isinstance(nsfw, str):
        return nsfw.lower() in ("none", "false", "pg", "")
    return False


def _civitai_cache_path() -> str:
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "picker_civitai_cache.json")


def _load_civitai_cache() -> dict:
    p = _civitai_cache_path()
    if not os.path.isfile(p):
        return {}
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_civitai_cache(cache: dict) -> None:
    try:
        with open(_civitai_cache_path(), "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def _build_civitai_url(data: dict) -> str:
    if not isinstance(data, dict):
        return ""
    mid = data.get("modelId")
    vid = data.get("id")
    if mid:
        return f"https://civitai.com/models/{mid}?modelVersionId={vid}" if vid else f"https://civitai.com/models/{mid}"
    return ""


_SITE_HINTS = (
    ("civitai.", "civitai"),
    ("huggingface.", "huggingface"),
    ("hf.co/", "huggingface"),
    ("modelscope.", "modelscope"),
    ("github.", "github"),
)

_URL_RE = re.compile(r"https?://[^\s\"'<>）)，,]+")

# 只认真实的「模型页」链接。训练工具/文档/社区链接(ai-toolkit、diffusers、discord…)点开没意义,
# 而且本地 sidecar 的 notes/modelDescription 里这类链接特别多, 必须挡掉。
_MODEL_PAGE_RE = re.compile(
    r"(?i)^https?://(?:www\.)?(?:"
    r"civitai\.(?:com|red)/models/\d+"
    r"|huggingface\.co/(?!docs|blog|spaces|datasets|papers|pricing|join|tasks|learn)([\w.-]+)/[\w.-]+"
    r"|modelscope\.(?:cn|ai)/(?:aigc/)?(?:models|gallery)/[\w./-]+"
    r")"
)
_HF_BLOCK_ORG = {"huggingface", "krea-ai", "diffusers", "krea", "ostris", "comfyanonymous", "lllyasviel"}


def _is_model_page(url: str) -> bool:
    u = str(url or "")
    if not _MODEL_PAGE_RE.match(u):
        return False
    m = re.match(r"(?i)https?://huggingface\.co/([\w.-]+)/", u)
    if m and m.group(1).lower() in _HF_BLOCK_ORG:
        return False
    return True


def _site_of(url: str) -> str:
    low = str(url).lower()
    for k, v in _SITE_HINTS:
        if k in low:
            return v
    return "web"


def _iter_sidecars(model_path: str):
    stem, _ = os.path.splitext(model_path)
    for p in (stem + ".metadata.json", stem + ".civitai.info", stem + ".json",
              model_path + ".civitai.info"):
        if os.path.isfile(p):
            yield p


def _load_sidecar(p: str) -> dict:
    try:
        with open(p, "r", encoding="utf-8", errors="ignore") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def read_local_source_url(model_path: str) -> dict:
    """从本地 sidecar 找该模型的作者/来源页: 优先 civitai modelId, 其次 usage_tips/notes 外链。

    很多本地 LoRA 是从 HuggingFace 来的 (from_civitai=False), C 站根本没有条目,
    只能回到 HF 页, 所以这里必须两种都认。
    """
    if not model_path or not os.path.isfile(model_path):
        return {}
    for p in _iter_sidecars(model_path):
        d = _load_sidecar(p)
        if not d:
            continue
        u = _build_civitai_url(d)
        if u:
            return {"url": u, "site": "civitai", "src": "modelId", "sidecar": os.path.basename(p)}
        cands = []
        ut = d.get("usage_tips")
        if isinstance(ut, str):
            try:
                ut = json.loads(ut)
            except Exception:
                ut = {}
        if isinstance(ut, dict):
            for k in ("来源", "source", "url", "主页", "作者", "homepage"):
                v = ut.get(k)
                if isinstance(v, str):
                    cands += _URL_RE.findall(v)
        for k in ("preview_url", "modelDescription", "notes", "description", "homepage", "source_url"):
            v = d.get(k)
            if isinstance(v, str):
                cands += _URL_RE.findall(v)
        picked = [c for c in cands if _is_model_page(c)]
        if picked:
            return {"url": picked[0], "site": _site_of(picked[0]), "src": "sidecar",
                    "sidecar": os.path.basename(p)}
    # 兜底: safetensors 头里的 __metadata__ 文本
    if model_path.lower().endswith(".safetensors"):
        try:
            with open(model_path, "rb") as f:
                n = struct.unpack("<Q", f.read(8))[0]
                hdr = json.loads(f.read(n).decode("utf-8", errors="ignore")) if 0 < n <= 32 * 1024 * 1024 else {}
            blob = " ".join(str(v) for v in (hdr.get("__metadata__") or {}).values())
            cands = [c for c in _URL_RE.findall(blob) if _is_model_page(c)]
            if cands:
                return {"url": cands[0], "site": _site_of(cands[0]), "src": "safetensors"}
        except Exception:
            pass
    return {}


def _read_local_civitai_url(model_path: str) -> str:
    """只取 civitai 页面链接（供批量拉图 / 查更新使用）。"""
    info = read_local_source_url(model_path)
    return info.get("url", "") if info.get("site") == "civitai" else ""


_CIV_NOISE_RE = re.compile(r"(?i)\b(int8|convrot|fp8mixed|fp8|bf16|fp16|fp32|mixed|c1|w4a8|st\d{3,})\b")


def _civ_tokens(s) -> set:
    # krea2 -> krea + 2, 让 "krea2" 能匹配 C 站的 "Krea 2"
    parts = re.split(r"[^a-z0-9]+|(?<=[a-z])(?=[0-9])|(?<=[0-9])(?=[a-z])", str(s).lower())
    return {t for t in parts if len(t) > 1}


def _civ_query_of(stem: str) -> str:
    """把本地文件名洗成适合 C 站搜索的英文关键词(去中文/量化后缀/分隔符)。"""
    s = re.sub(r"[（(【\[][^）)】\]]*[）)】\]]", " ", str(stem))
    s = re.sub(r"[-_+.]", " ", s)          # 先拆分隔符, 否则 _int8_ 里的 \b 不成立
    s = _CIV_NOISE_RE.sub(" ", s)
    s = re.sub(r"[\u4e00-\u9fff]+", " ", s)
    s = re.sub(r"[^A-Za-z0-9 ]+", " ", s)
    s = re.sub(r"\b\d{2,}\b", " ", s)      # 去掉 _00001_ 这类序号
    return re.sub(r"\s+", " ", s).strip()


def search_civitai_model(stem: str, limit: int = 8) -> dict:
    """按文件名搜索 Civitai, 返回 {url,name,score,id}; 匹配不够确定时返回 {}。"""
    q = _civ_query_of(stem)
    if len(q) < 3:
        return {}
    api = "https://civitai.com/api/v1/models?" + urllib.parse.urlencode({"query": q, "limit": limit})
    try:
        req = urllib.request.Request(api, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
        with urllib.request.urlopen(req, timeout=12) as resp:
            items = (json.loads(resp.read().decode("utf-8", errors="ignore")) or {}).get("items") or []
    except Exception:
        return {}
    qt = _civ_tokens(q)
    if not qt:
        return {}
    best, best_score = None, 0.0
    for it in items:
        if not isinstance(it, dict):
            continue
        nt = _civ_tokens(it.get("name") or "")
        if not nt:
            continue
        score = len(qt & nt) / float(len(qt))
        if len(qt) == 1:
            score = 1.0 if qt <= nt else 0.0
        elif len(nt) > len(qt) + 4:
            score -= 0.15
        if score > best_score:
            best, best_score = it, score
    need = 0.99 if len(qt) == 1 else 0.7
    if not best or best_score < need or not best.get("id"):
        return {}
    return {"url": f"https://civitai.com/models/{best['id']}", "id": best["id"],
            "name": best.get("name"), "score": round(best_score, 2)}


def _ck(p: str) -> str:
    """缓存 key 归一化: 统一 abspath + 反斜杠 + 小写, 免得 F:/ 与 F:\\ 各自成一条。"""
    try:
        return os.path.normcase(os.path.abspath(p)).replace("/", "\\")
    except Exception:
        return str(p)


def _cache_get(cache: dict, model_path: str):
    key = _ck(model_path)
    v = cache.get(key)
    if isinstance(v, dict):
        return v
    v = cache.get(model_path)
    if isinstance(v, dict):
        return v
    for k, val in cache.items():
        if isinstance(val, dict) and _ck(k) == key:
            return val
    return None


def lookup_civitai_url(kind: str, name: str, deep: bool = False) -> dict:
    """查询单个模型/LoRA 的来源页链接（C站 / HuggingFace 等）。

    顺序: 本地缓存 -> sidecar(.metadata.json/.civitai.info/.json + safetensors 头)
          -> 按文件名搜 C 站 -> (deep=True 才) SHA256 by-hash。
    注意: 大模型算 SHA256 要读完整文件(10G+ 需数分钟), 点击链接场景绝不能用, 故默认跳过。
    """
    model_path = resolve_model_file(kind, name)
    if not model_path or not os.path.isfile(model_path):
        return {"ok": False, "found": False, "url": "", "error": "找不到本地模型文件"}

    st = os.stat(model_path)
    sig = f"{st.st_size}:{int(st.st_mtime)}"
    key = _ck(model_path)
    cache = _load_civitai_cache()
    cached = _cache_get(cache, model_path)
    if isinstance(cached, dict) and cached.get("sig") == sig and cached.get("url"):
        return {"ok": True, "found": True, "url": str(cached.get("url")), "cached": True,
                "site": cached.get("site") or _site_of(cached.get("url")),
                "by": cached.get("src") or "cache"}

    # 先查本地 sidecar(.metadata.json/.civitai.info/.json) 与 safetensors 头
    src = read_local_source_url(model_path)
    if src.get("url"):
        cache[key] = {"sig": sig, "url": src["url"], "src": src.get("src"), "site": src.get("site")}
        _save_civitai_cache(cache)
        return {"ok": True, "found": True, "url": src["url"], "site": src.get("site"),
                "by": src.get("src"), "civName": ""}

    # 按文件名搜 C 站(1-3 秒), 命中即缓存
    hit = search_civitai_model(os.path.splitext(os.path.basename(model_path))[0])
    if hit and hit.get("url"):
        cache[key] = {"sig": sig, "url": hit["url"], "src": "search",
                      "civName": hit.get("name"), "score": hit.get("score"), "site": "civitai"}
        _save_civitai_cache(cache)
        return {"ok": True, "found": True, "url": hit["url"], "civName": hit.get("name"),
                "by": "search", "site": "civitai"}

    if not deep:
        q = _civ_query_of(os.path.splitext(os.path.basename(model_path))[0])
        return {"ok": True, "found": False, "url": "", "query": q,
                "searchUrl": ("https://civitai.com/search/models?" + urllib.parse.urlencode({"query": q})) if len(q) >= 3 else "",
                "error": "C站按名称未收录"}

    # 算 SHA256 查 Civitai API(慢, 仅 deep 模式)
    try:
        sha = _calc_sha256(model_path)
        api_url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
        req = urllib.request.Request(api_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
        url = _build_civitai_url(data)
        if url:
            cache[key] = {"sig": sig, "url": url, "src": "hash", "site": "civitai"}
            _save_civitai_cache(cache)
        return {"ok": True, "found": bool(url), "url": url}
    except urllib.error.HTTPError as he:
        if he.code == 404:
            return {"ok": True, "found": False, "url": "", "error": "C站未收录该文件"}
        return {"ok": False, "found": False, "url": "", "error": f"Civitai HTTP {he.code}"}
    except Exception as e:
        return {"ok": False, "found": False, "url": "", "error": str(e)}


def sync_civitai_covers(kind: str, names: list) -> dict:
    """批量从 Civitai 拉取健康封面图(本地已有同名图则直接跳过)。"""
    downloaded = 0
    skipped_local = 0
    skipped_nsfw = 0
    not_found = 0
    errors = []
    cache = _load_civitai_cache()
    cache_dirty = False

    for name in (names or []):
        model_path = resolve_model_file(kind, name)
        if not model_path:
            continue
        # 本地已有同名图,直接跳过,绝不覆盖
        if find_local_cover(model_path):
            skipped_local += 1
            continue
        try:
            sha = _calc_sha256(model_path)
            api_url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
            req = urllib.request.Request(api_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            url = _build_civitai_url(data)
            if url:
                st = os.stat(model_path)
                cache[model_path] = {"sig": f"{st.st_size}:{int(st.st_mtime)}", "url": url}
                cache_dirty = True
            _save_trigger_from_data(model_path, data)
            imgs = data.get("images") or []
            safe_img = next((im for im in imgs if _is_safe_image(im)), None)
            if not safe_img:
                skipped_nsfw += 1
                continue
            img_url = safe_img["url"]
            img_req = urllib.request.Request(img_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
            with urllib.request.urlopen(img_req, timeout=20) as iresp:
                img_bytes = iresp.read()
            if img_bytes:
                stem, _ = os.path.splitext(model_path)
                with open(stem + ".preview.png", "wb") as out_f:
                    out_f.write(img_bytes)
                downloaded += 1
        except urllib.error.HTTPError as he:
            if he.code == 404:
                not_found += 1
            else:
                errors.append(f"{name}: HTTP {he.code}")
        except Exception as e:
            errors.append(f"{name}: {e}")

    if cache_dirty:
        _save_civitai_cache(cache)

    return {
        "ok": True,
        "downloaded": downloaded,
        "skipped_local": skipped_local,
        "skipped_nsfw": skipped_nsfw,
        "not_found": not_found,
        "errors": errors[:5],
    }


# ---------------------------------------------------------------------------
# 目录增删改 + 模型/LoRA 移动（连带同名封面与说明一起搬家）
# ---------------------------------------------------------------------------

_SIDE_EXTS = _IMG_EXTS + (".txt", ".json", ".civitai.info")


def _get_base_dir(kind: str) -> str:
    cats = ["loras"] if kind == "lora" else ["diffusion_models", "unet", "checkpoints"]
    for cat in cats:
        try:
            dirs = _folder_paths.get_folder_paths(cat)
            if dirs and os.path.isdir(dirs[0]):
                return os.path.abspath(dirs[0])
        except Exception:
            pass
    return ""


def _safe_join(base: str, rel: str) -> str:
    rel = (rel or "").replace("\\", "/").strip("/")
    if not rel:
        return os.path.abspath(base)
    full = os.path.abspath(os.path.join(base, *rel.split("/")))
    if not (full == base or full.startswith(base + os.sep)):
        raise ValueError("非法路径越界")
    return full


def create_dir(kind: str, rel_path: str) -> dict:
    base = _get_base_dir(kind)
    if not base:
        return {"ok": False, "error": "找不到模型根目录"}
    try:
        target = _safe_join(base, rel_path)
        if os.path.exists(target):
            return {"ok": False, "error": "目录已存在"}
        os.makedirs(target, exist_ok=True)
        return {"ok": True, "path": target}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def remove_empty_dir(kind: str, rel_path: str) -> dict:
    base = _get_base_dir(kind)
    if not base or not rel_path:
        return {"ok": False, "error": "不能删除根目录"}
    try:
        target = _safe_join(base, rel_path)
        if not os.path.isdir(target):
            return {"ok": False, "error": "目录不存在"}
        if os.listdir(target):
            return {"ok": False, "error": "目录非空，为防误删请先移走里面的模型"}
        os.rmdir(target)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def rename_dir(kind: str, old_rel: str, new_name: str) -> dict:
    base = _get_base_dir(kind)
    if not base or not old_rel or not new_name:
        return {"ok": False, "error": "参数不完整"}
    new_name = new_name.strip().replace("\\", "").replace("/", "")
    if not new_name or new_name in (".", ".."):
        return {"ok": False, "error": "目录名不合法"}
    try:
        src = _safe_join(base, old_rel)
        if not os.path.isdir(src):
            return {"ok": False, "error": "原目录不存在"}
        dst = os.path.join(os.path.dirname(src), new_name)
        if os.path.exists(dst):
            return {"ok": False, "error": "目标目录名已存在"}
        os.rename(src, dst)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def move_item(kind: str, name: str, target_dir: str) -> dict:
    """将模型/LoRA 移动到目标子目录(target_dir='' 表示根目录),连带同名封面/txt/json一起移动。"""
    import shutil
    src = resolve_model_file(kind, name)
    if not src or not os.path.isfile(src):
        return {"ok": False, "error": "找不到源模型文件"}
    base = _get_base_dir(kind)
    if not base:
        return {"ok": False, "error": "找不到模型根目录"}
    try:
        dst_dir = _safe_join(base, target_dir)
        os.makedirs(dst_dir, exist_ok=True)
        fname = os.path.basename(src)
        dst = os.path.join(dst_dir, fname)
        if os.path.abspath(src) == os.path.abspath(dst):
            return {"ok": True, "new_name": name, "moved_sidecars": 0}
        if os.path.exists(dst):
            return {"ok": False, "error": "目标目录已存在同名文件"}

        shutil.move(src, dst)
        # 连带搬家同名配套文件(封面图 / txt / json)
        src_stem, _ = os.path.splitext(src)
        dst_stem, _ = os.path.splitext(dst)
        moved_sidecars = 0
        for ext in _SIDE_EXTS:
            sc = src_stem + ext
            if os.path.isfile(sc):
                try:
                    shutil.move(sc, dst_stem + ext)
                    moved_sidecars += 1
                except Exception:
                    pass

        rel = os.path.relpath(dst, base)
        return {"ok": True, "new_name": rel, "moved_sidecars": moved_sidecars}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _parse_civitai_ids(url: str):
    """从 Civitai URL 解析 (model_id, version_id)。"""
    if not url:
        return "", ""
    m_mid = re.search(r"civitai\.(?:com|red)/models/(\d+)", str(url), re.I)
    m_vid = re.search(r"modelVersionId=(\d+)", str(url), re.I)
    return (m_mid.group(1) if m_mid else ""), (m_vid.group(1) if m_vid else "")


def get_civitai_updates_cache(kind: str, names: list) -> dict:
    """只读本地缓存，瞬间返回已知的 C 站更新状态与未收录列表（零网络耗时）。"""
    cache = _load_civitai_cache()
    updates = {}
    missing = []
    sizes = {}
    for name in (names or []):
        mp = resolve_model_file(kind, name)
        if not mp:
            continue
        try:
            sizes[name] = os.path.getsize(mp)
        except OSError:
            pass
        item = cache.get(mp)
        if isinstance(item, dict):
            if not item.get("url"):
                missing.append(name)
            elif item.get("has_update"):
                updates[name] = {
                    "has_update": True,
                    "latest_name": item.get("latest_name", ""),
                    "latest_date": item.get("latest_date", ""),
                    "latest_url": item.get("latest_url", ""),
                }
    return {"ok": True, "updates": updates, "missing": missing, "sizes": sizes}


def check_civitai_updates(kind: str, names: list, force: bool = False) -> dict:
    """批量检查 C 站是否有新版本（优先复用 12 小时内缓存）。"""
    cache = _load_civitai_cache()
    cache_dirty = False
    now = time.time()
    ttl = 12 * 3600
    checked = 0
    updated_count = 0
    not_found = 0
    errors = []
    updates = {}

    for name in (names or []):
        mp = resolve_model_file(kind, name)
        if not mp or not os.path.isfile(mp):
            continue
        st = os.stat(mp)
        sig = f"{st.st_size}:{int(st.st_mtime)}"
        entry = cache.get(mp) if isinstance(cache.get(mp), dict) else {}

        # 12 小时内已查过且非强制，直接复用缓存
        if (
            not force
            and entry.get("sig") == sig
            and entry.get("upd_checked_at")
            and (now - float(entry.get("upd_checked_at") or 0)) < ttl
        ):
            checked += 1
            if entry.get("has_update"):
                updated_count += 1
                updates[name] = {
                    "has_update": True,
                    "latest_name": entry.get("latest_name", ""),
                    "latest_date": entry.get("latest_date", ""),
                    "latest_url": entry.get("latest_url", ""),
                }
            continue

        # 1) 获取本地 modelId & versionId
        url = str(entry.get("url") or "") if entry.get("sig") == sig else ""
        if not url:
            url = _read_local_civitai_url(mp)
        mid, local_vid = _parse_civitai_ids(url)

        if not mid:
            try:
                sha = _calc_sha256(mp)
                api_url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
                req = urllib.request.Request(api_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
                with urllib.request.urlopen(req, timeout=15) as resp:
                    vdata = json.loads(resp.read().decode("utf-8", errors="ignore"))
                url = _build_civitai_url(vdata)
                mid, local_vid = _parse_civitai_ids(url)
                entry = {"sig": sig, "url": url}
                cache[mp] = entry
                cache_dirty = True
            except urllib.error.HTTPError as he:
                if he.code == 404:
                    cache[mp] = {"sig": sig, "url": "", "has_update": False, "upd_checked_at": now}
                    cache_dirty = True
                    not_found += 1
                    continue
                errors.append(f"{os.path.basename(mp)}: HTTP {he.code}")
                continue
            except Exception as e:
                errors.append(f"{os.path.basename(mp)}: {e}")
                continue

        if not mid:
            not_found += 1
            continue

        # 2) 查询该模型最新版本
        try:
            m_url = f"https://civitai.com/api/v1/models/{mid}"
            req = urllib.request.Request(m_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                mdata = json.loads(resp.read().decode("utf-8", errors="ignore"))
            versions = mdata.get("modelVersions") or []
            latest = versions[0] if versions else None
            has_upd = False
            latest_name = ""
            latest_date = ""
            latest_url = url
            if isinstance(latest, dict):
                latest_vid = str(latest.get("id") or "")
                latest_name = str(latest.get("name") or "").strip()
                pub = str(latest.get("publishedAt") or latest.get("createdAt") or "")
                latest_date = pub[:10] if len(pub) >= 10 else pub
                if latest_vid:
                    latest_url = f"https://civitai.com/models/{mid}?modelVersionId={latest_vid}"
                if latest_vid and local_vid and latest_vid != local_vid:
                    has_upd = True
            entry.update({
                "sig": sig,
                "url": url,
                "has_update": has_upd,
                "latest_name": latest_name,
                "latest_date": latest_date,
                "latest_url": latest_url,
                "upd_checked_at": now,
            })
            cache[mp] = entry
            cache_dirty = True
            checked += 1
            if has_upd:
                updated_count += 1
                updates[name] = {
                    "has_update": True,
                    "latest_name": latest_name,
                    "latest_date": latest_date,
                    "latest_url": latest_url,
                }
        except Exception as e:
            errors.append(f"{os.path.basename(mp)}: {e}")

    if cache_dirty:
        _save_civitai_cache(cache)

    return {
        "ok": True,
        "checked": checked,
        "updated_count": updated_count,
        "not_found": not_found,
        "errors": errors[:5],
        "updates": updates,
    }




# ---------------------------------------------------------------------------
# LoRA 触发词（trainedWords）缓存、本地读取与 Civitai 自动拉取
# ---------------------------------------------------------------------------

def _triggers_cache_path() -> str:
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "picker_triggers.json")


def _load_triggers_cache() -> dict:
    p = _triggers_cache_path()
    if os.path.isfile(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            pass
    return {}


def _save_triggers_cache(cache: dict) -> None:
    try:
        with open(_triggers_cache_path(), "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def _extract_trained_words(data: dict) -> list:
    if not isinstance(data, dict):
        return []
    words = data.get("trainedWords") or data.get("trigger_words") or data.get("triggers") or []
    if isinstance(words, str):
        words = [w.strip() for w in words.split(",") if w.strip()]
    elif isinstance(words, list):
        words = [str(w).strip() for w in words if str(w).strip()]
    else:
        words = []
    return words


def _read_local_triggers(model_path: str) -> list:
    stem, _ = os.path.splitext(model_path)
    for ext in (".civitai.info", ".json", ".metadata.json"):
        p = stem + ext
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    words = _extract_trained_words(json.load(f))
                if words:
                    return words
            except Exception:
                pass
    return []


def _save_trigger_from_data(model_path: str, data: dict) -> list:
    words = _extract_trained_words(data)
    if not words or not model_path:
        return words
    cache = _load_triggers_cache()
    cache[model_path] = words
    _save_triggers_cache(cache)
    return words


def get_triggers_map(kind: str, names: list) -> dict:
    """批量获取触发词：lora_notes.json 手写/自动优先，其次本地 .civitai.info 与缓存。"""
    cache = _load_triggers_cache()
    out = {}
    dirty = False
    for name in (names or []):
        mp = resolve_model_file(kind, name)
        if not mp:
            continue
        if mp in cache and isinstance(cache[mp], list):
            out[name] = cache[mp]
            continue
        words = _read_local_triggers(mp)
        if words:
            cache[mp] = words
            out[name] = words
            dirty = True
    if dirty:
        _save_triggers_cache(cache)
    # 备注库统一来源（2026-12-12）：手写 trigger 覆盖缓存结果，保证卡片与面板/节点文本框一致
    if kind == "lora":
        try:
            from . import lora_notes_db
            for name in (names or []):
                hit = lora_notes_db.lookup_lora(name)
                if not hit.get("found"):
                    continue
                txt = str(hit.get("trigger") or "").strip()
                if not txt:
                    continue
                words = [w.strip() for w in txt.replace("，", ",").split(",") if w.strip()]
                if words:
                    out[name] = words
        except Exception:
            pass
    return out


def fetch_trigger_words(kind: str, name: str) -> dict:
    """拉取单个模型/LoRA 的触发词（本地缓存/.civitai.info -> Civitai API by-hash）。"""
    mp = resolve_model_file(kind, name)
    if not mp or not os.path.isfile(mp):
        return {"ok": False, "error": "文件不存在", "triggers": []}
    cache = _load_triggers_cache()
    if mp in cache and cache[mp]:
        return {"ok": True, "triggers": cache[mp], "source": "cache"}
    local = _read_local_triggers(mp)
    if local:
        cache[mp] = local
        _save_triggers_cache(cache)
        return {"ok": True, "triggers": local, "source": "local"}
    try:
        sha = _calc_sha256(mp)
        api_url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
        req = urllib.request.Request(api_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        words = _extract_trained_words(data)
        cache[mp] = words
        _save_triggers_cache(cache)
        if words:
            _sync_triggers_to_lora_notes(kind, name, words)
        return {"ok": True, "triggers": words, "source": "civitai"}
    except urllib.error.HTTPError as he:
        if he.code == 404:
            return {"ok": True, "triggers": [], "source": "not_found"}
        return {"ok": False, "error": f"HTTP {he.code}", "triggers": []}
    except Exception as e:
        return {"ok": False, "error": str(e), "triggers": []}


def batch_fetch_triggers(kind: str, names: list) -> dict:
    """批量拉取多个 LoRA 的触发词（跳过已有非空缓存）。"""
    cache = _load_triggers_cache()
    fetched = 0
    empty = 0
    errors = []
    out_map = {}
    dirty = False

    for name in (names or []):
        mp = resolve_model_file(kind, name)
        if not mp or not os.path.isfile(mp):
            continue
        if mp in cache and isinstance(cache[mp], list) and cache[mp]:
            out_map[name] = cache[mp]
            continue
        local = _read_local_triggers(mp)
        if local:
            cache[mp] = local
            out_map[name] = local
            fetched += 1
            dirty = True
            continue
        try:
            sha = _calc_sha256(mp)
            api_url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
            req = urllib.request.Request(api_url, headers={"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            words = _extract_trained_words(data)
            cache[mp] = words
            dirty = True
            if words:
                out_map[name] = words
                _sync_triggers_to_lora_notes(kind, name, words)
                fetched += 1
            else:
                empty += 1
        except urllib.error.HTTPError as he:
            if he.code == 404:
                cache[mp] = []
                dirty = True
                empty += 1
            else:
                errors.append(f"{name}: HTTP {he.code}")
        except Exception as e:
            errors.append(f"{name}: {e}")

    if dirty:
        _save_triggers_cache(cache)

    return {
        "ok": True,
        "fetched": fetched,
        "empty": empty,
        "errors": errors[:5],
        "triggers": out_map,
    }


def _sync_triggers_to_lora_notes(kind: str, name: str, words: list) -> None:
    """把拉取到的触发词写进 lora_notes.json 的 auto_trigger（绝不覆盖手写的 trigger）。

    2026-12-12 修：旧实现依赖不存在的 bundle_db.load_doc，实际从未写入过。
    现在统一走 lora_notes_db.save_auto_entry —— 与面板共用同一份文档、同一个归一化键。
    """
    if kind != "lora" or not name or not words:
        return
    clean = [str(w).strip() for w in words if str(w).strip()]
    if not clean:
        return
    try:
        from . import lora_notes_db
        lora_notes_db.save_auto_entry(
            name,
            auto_trigger=", ".join(clean),
            auto_source="civitai",
        )
    except Exception as e:
        print(f"[H3 Picker] 触发词回写 lora_notes.json 失败: {e}")
