# -*- coding: utf-8 -*-
"""
detail_routes.py —— 模型 / LoRA「详情卡」聚合接口（严格只读）
==============================================================

给管理面板的详情弹窗供数，只读、不联网、不写任何文件。

数据来源（按可信度排序，逐层兜底）：
  1. 同目录 sidecar 元数据：`<stem>.metadata.json` / `.civitai.info` / `.json`
     —— 含 C 站作者原文（modelDescription / civitai.description）、中文 notes、
        trainedWords、tags、usage_tips（强度区间）、civitai 链接
  2. `.safetensors` 文件头 `__metadata__`（只读头部，不读权重）
     —— modelspec.trigger_phrase / ss_base_model_version / ss_tag_frequency 等
  3. 备注库（lora_notes.json / model_notes.json，与主插件同一份）
     —— 手写 trigger/notes/usage/weight_hint + 自动 auto_notes/auto_trigger

对外路由：
  GET /buchi_mgr/loras/detail?rel=<相对路径>
  GET /buchi_mgr/models/detail?rel=<相对路径>
"""
import html as _html
import json
import os
import re
import struct
import time
from urllib.parse import quote

try:
    import folder_paths
except Exception:  # 离线单测没有 ComfyUI 运行时
    folder_paths = None

try:
    from server import PromptServer
    from aiohttp import web
except Exception:
    PromptServer = None
    web = None

try:  # 作为包的一部分加载（ComfyUI 正常路径）
    from . import storage
    from . import covers
except ImportError:  # 离线单测直接跑本文件
    import storage
    import covers

_SIDECAR_EXTS = (".metadata.json", ".civitai.info", ".json")
_EXTS = (".safetensors", ".ckpt", ".pt", ".bin", ".sft", ".gguf")
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"[ \t\r\f\v]+")
_NL_RE = re.compile(r"\n{3,}")


# ---------------- 小工具 ----------------
def _norm(k):
    """去目录、去扩展名、小写 —— 与前端 vpNormName 对齐。"""
    s = str(k or "").replace("\\", "/").split("/")[-1].strip().lower()
    for e in _EXTS:
        if s.endswith(e):
            s = s[: -len(e)]
            break
    return s.strip()


def _size_text(n):
    try:
        n = float(n or 0)
    except Exception:
        return "?"
    if n >= 1024 ** 4:
        return "%.1fT" % (n / 1024 ** 4)
    if n >= 1024 ** 3:
        return "%.2fG" % (n / 1024 ** 3)
    if n >= 1024 ** 2:
        return "%dM" % round(n / 1024 ** 2)
    return "%dK" % max(1, round(n / 1024))


def _strip_html(s, keep_lines=True):
    """HTML 转纯文本：保留段落换行，去标签、反转义实体。"""
    if not s:
        return ""
    t = str(s)
    t = re.sub(r"(?i)<br\s*/?>", "\n", t)
    t = re.sub(r"(?i)</(p|div|li|h[1-6]|blockquote)>", "\n\n", t)
    t = re.sub(r"(?i)<li[^>]*>", "· ", t)
    t = _TAG_RE.sub("", t)
    t = _html.unescape(t)
    t = t.replace("\r\n", "\n").replace("\r", "\n")
    if keep_lines:
        lines = [_WS_RE.sub(" ", ln).strip() for ln in t.split("\n")]
        t = "\n".join(lines)
        t = _NL_RE.sub("\n\n", t)
    return t.strip()


def _first_sentence(s, limit=110):
    """截成一句话，超长加省略号（完整内容仍留在 description 里）。"""
    s = str(s or "").strip()
    if not s:
        return ""
    m = re.split(r"(?<=[。！？!?;；])\s*|\n+", s)
    first = next((x.strip() for x in m if x and x.strip()), s)
    first = first.rstrip("。.")
    return first if len(first) <= limit else first[:limit].rstrip() + "…"


def _split_words(v):
    """触发词统一拆成 list：支持 list / 逗号 / 中文逗号 / 分号 / 竖线。"""
    if not v:
        return []
    if isinstance(v, (list, tuple)):
        items = [str(x) for x in v]
    else:
        items = re.split(r"[,，;；|\n]+", str(v))
    out, seen = [], set()
    for x in items:
        x = x.strip()
        if x and x.lower() not in seen:
            seen.add(x.lower())
            out.append(x)
    return out


def _safe_join(root, rel):
    """相对路径安全拼接：越界或不是文件返回空串。"""
    if not root:
        return ""
    rel = str(rel or "").strip().replace("\\", "/").lstrip("/")
    if not rel:
        return ""
    parts = [p for p in rel.split("/") if p and p != ".."]
    full = os.path.abspath(os.path.join(root, *parts))
    root_abs = os.path.abspath(root)
    if not (full == root_abs or full.startswith(root_abs + os.sep)):
        return ""
    return full if os.path.isfile(full) else ""


def _read_st_head(path):
    """只读 .safetensors 文件头 → (__metadata__ 字典, 张量名前缀列表)。不读权重。"""
    if not path or not path.lower().endswith(".safetensors"):
        return {}, []
    try:
        with open(path, "rb") as f:
            b = f.read(8)
            if len(b) < 8:
                return {}, []
            n = struct.unpack("<Q", b)[0]
            if not (2 < n < 32 * 1024 * 1024):
                return {}, []
            head = json.loads(f.read(n).decode("utf-8", errors="ignore"))
        meta = head.get("__metadata__") or {}
        keys = [k for k in head.keys() if k != "__metadata__"]
        return (meta if isinstance(meta, dict) else {}), keys
    except Exception:
        return {}, []


def _read_st_header(path):
    """兼容旧调用：只取 __metadata__。"""
    return _read_st_head(path)[0]


def _arch_hint(tkeys, name):
    """从张量名推断架构（真实结构信息，不是猜测文案）。"""
    probe = " ".join(str(k) for k in (tkeys or [])[:300]).lower()
    n = str(name or "").lower()
    if "double_blocks" in probe and "single_blocks" in probe:
        return "Flux 系（double_blocks + single_blocks）"
    if "joint_blocks" in probe or "mmdit" in probe:
        return "SD3 / MMDiT 系"
    if "input_blocks" in probe and "middle_block" in probe:
        return "SD1.5 / SDXL UNet 系"
    if "transformer_blocks" in probe and "patch_embed" in probe:
        return "DiT / Transformer 系"
    if "visual_transformer_blocks" in probe:
        return "视觉 Transformer（超分 / 图像转换类）"
    if not probe:
        for key, hint in (("flux", "Flux 系"), ("qwen", "Qwen-Image 系"),
                          ("minimax", "MiniMax H3 系"), ("moss", "MOSS 系"),
                          ("krea", "Krea 系"), ("z-image", "Z-Image 系"),
                          ("sd3", "SD3 系"), ("sdxl", "SDXL 系")):
            if key in n:
                return hint + "（按文件名）"
    return ""


def _quant_hint(meta, name):
    """量化精度：优先文件头 _quantization_metadata，其次文件名。"""
    raw = meta.get("_quantization_metadata")
    if isinstance(raw, str) and raw.strip().startswith("{"):
        try:
            d = json.loads(raw)
            layers = d.get("layers") or {}
            for v in layers.values():
                f = str((v or {}).get("format") or "")
                if f:
                    up = f.upper()
                    if "FLOAT8" in up or "FP8" in up:
                        return "FP8（" + f + "）"
                    if "FLOAT4" in up or "INT4" in up or "NF4" in up:
                        return "INT4 / NF4（" + f + "）"
                    return f
        except Exception:
            pass
    n = str(name or "").lower()
    for key, label in (("int8", "INT8"), ("fp8", "FP8"), ("int4", "INT4"),
                       ("nf4", "NF4"), ("fp16", "FP16"), ("bf16", "BF16"),
                       ("fp32", "FP32")):
        if key in n:
            return label + "（按文件名）"
    return ""


def _read_sidecar(path):
    """读同 stem 的 sidecar 元数据，返回 (dict, path)。"""
    stem = os.path.splitext(path)[0]
    for ext in _SIDECAR_EXTS:
        p = stem + ext
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding="utf-8", errors="ignore") as f:
                d = json.load(f)
        except Exception:
            continue
        if not isinstance(d, dict):
            continue
        # 只认同 stem 且看起来是模型元数据的文件，避免误读同名无关 json
        if ext != ".json" or any(k in d for k in ("file_name", "model_name", "civitai", "from_civitai")):
            return d, p
    return {}, ""


def _top_tags(meta, limit=10):
    """从 ss_tag_frequency 提炼高频训练标签。"""
    raw = meta.get("ss_tag_frequency") or meta.get("ss_dataset_dirs")
    if not raw:
        return []
    try:
        d = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return []
    pairs = []
    if isinstance(d, dict):
        for sub in d.values():
            if isinstance(sub, dict):
                for tag, c in sub.items():
                    try:
                        pairs.append((str(tag).strip(), float(c)))
                    except Exception:
                        pairs.append((str(tag).strip(), 0.0))
    pairs = [p for p in pairs if p[0] and p[0] not in ("{", "}")]
    pairs.sort(key=lambda x: -x[1])
    out, seen = [], set()
    for tag, _c in pairs:
        if tag.lower() in seen:
            continue
        seen.add(tag.lower())
        out.append(tag)
        if len(out) >= limit:
            break
    return out


def _note_entry(kind, filename):
    """从备注库取该文件的原始条目（保留手写/自动区分）。"""
    try:
        p = storage.lora_notes_path() if kind == "lora" else storage.model_notes_path()
        raw = storage.read_json_strict(p)
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    core = raw.get("loras") if isinstance(raw.get("loras"), dict) else (
        raw.get("models") if isinstance(raw.get("models"), dict) else raw)
    if not isinstance(core, dict):
        return {}
    target = _norm(filename)
    for k, v in core.items():
        if str(k).startswith("_"):
            continue
        if _norm(k) == target:
            return v if isinstance(v, dict) else {"notes": str(v or "")}
    return {}


def _civitai_link(civ, kind):
    if not isinstance(civ, dict):
        return ""
    # 优先使用 modelId + versionId 拼接真实模型页，避免 url/download_url 误指向下载接口或图片直链
    mid = civ.get("modelId") or civ.get("civitai_model_id")
    if mid:
        base = "https://civitai.com/models/%s" % mid
        vid = civ.get("id") or civ.get("civitai_model_version_id")
        return "%s?modelVersionId=%s" % (base, vid) if vid else base
    for k in ("url", "platform_url"):
        v = str(civ.get(k) or "").strip()
        if not v.startswith("http"):
            continue
        low = v.lower()
        if "/api/download/" in low or low.endswith((".safetensors", ".ckpt", ".pt", ".png", ".jpg", ".jpeg", ".webp")):
            continue
        return v
    return ""


def get_civitai_url(full_path, kind="lora"):
    """轻量读取同目录 sidecar 中的 Civitai 直达链接（纯本地，无网络请求）。"""
    try:
        stem_path, _ = os.path.splitext(full_path)
        for ext in _SIDECAR_EXTS:
            p = stem_path + ext
            if not os.path.isfile(p):
                continue
            with open(p, "r", encoding="utf-8", errors="ignore") as f:
                d = json.load(f)
            if not isinstance(d, dict):
                continue
            civ = d.get("civitai") if isinstance(d.get("civitai"), dict) else d
            u = _civitai_link(civ, kind)
            if u:
                return u
            u = _civitai_link(d, kind)
            if u:
                return u
    except Exception:
        pass
    return ""


def _search_links(stem, kind):
    q = re.sub(r"[_\-.]+", " ", str(stem or "")).strip()
    q = re.sub(r"\s{2,}", " ", q)
    e = quote(q)
    if kind == "lora":
        return {
            "civitai": "https://civitai.com/search/models?query=%s&modelType=LORA" % e,
            "modelscope": "https://www.modelscope.cn/search?search=%s" % e,
            "bilibili": "https://search.bilibili.com/all?keyword=%s" % e,
        }
    return {
        "civitai": "https://civitai.com/search/models?query=%s" % e,
        "modelscope": "https://www.modelscope.cn/search?search=%s" % e,
        "bilibili": "https://search.bilibili.com/all?keyword=%s" % e,
    }


# ---------------- 聚合 ----------------
def collect(kind, rel):
    """聚合单个条目的全部可读信息。kind = 'lora' | 'model'。"""
    if kind == "lora":
        try:
            roots = folder_paths.get_folder_paths("loras") or []
        except Exception:
            roots = []
        root = roots[0] if roots else ""
    else:
        try:
            from . import models_routes
        except ImportError:
            import models_routes
        root = models_routes.models_root()

    full = _safe_join(root, rel)
    if not full:
        return {"ok": False, "error": "文件不存在或路径越界", "id": rel}

    st = os.stat(full)
    name = os.path.basename(full)
    stem = os.path.splitext(name)[0]
    ext = os.path.splitext(name)[1].lower()
    meta, tkeys = _read_st_head(full)
    side, side_path = _read_sidecar(full)
    civ = side.get("civitai") if isinstance(side.get("civitai"), dict) else side
    note = _note_entry(kind, name)

    # --- 触发词：四源分开给，前端标注来源 ---
    manual_trig = _split_words(note.get("trigger") or note.get("triggers"))
    auto_trig = _split_words(note.get("auto_trigger"))
    trained = _split_words(civ.get("trainedWords") or side.get("trainedWords")
                           or meta.get("modelspec.trigger_phrase") or meta.get("ss_trigger_words"))
    all_trig, seen = [], set()
    for src in (manual_trig, trained, auto_trig):
        for w in src:
            if w.lower() not in seen:
                seen.add(w.lower())
                all_trig.append(w)

    # --- 简介 / 详细介绍 ---
    # 一句话简介：作者中文说明的首句 > 自动简介 > 长文首行
    note_long = str(side.get("notes") or "").strip()
    auto_note = str(note.get("auto_notes") or "").strip()
    raw_side_desc = (
        side.get("modelDescription_zh")
        or side.get("modelDescription")
        or civ.get("description")
        or (civ.get("model").get("description") if isinstance(civ.get("model"), dict) else "")
        or ""
    )
    long_desc = _strip_html(raw_side_desc)
    if not long_desc:
        long_desc = _strip_html(meta.get("modelspec.description") or meta.get("ss_description") or "")
    desc_src = ("sidecar" if raw_side_desc
                else ("modelspec" if long_desc else ""))

    # 一句话简介优先级：手写备注 > 作者中文说明 > 自动简介 > 长文首句
    manual_note = str(note.get("notes") or "").strip()
    summary = (_first_sentence(manual_note)
               or _first_sentence(note_long)
               or (auto_note if len(auto_note) <= 140 else _first_sentence(auto_note))
               or _first_sentence(long_desc))
    # 过滤 C 站常见的「赞助/下载链接」客套话，这类不是简介
    if re.search(r"(?i)(supporters|patreon|download link|early access|thank you for)", summary or ""):
        summary = ""
    if not desc_src and auto_note:
        desc_src = "auto"
    # 作者中文说明若不等于简介，作为「使用要点」补进详细介绍，避免信息丢失
    if note_long and note_long != summary and note_long not in long_desc:
        long_desc = (long_desc + "\n\n【使用要点】\n" + note_long).strip() if long_desc else note_long
        desc_src = desc_src or "sidecar"

    # --- 强度区间 / 推荐参数 ---
    strength = None
    tips = side.get("usage_tips")
    if isinstance(tips, str) and tips.strip().startswith("{"):
        try:
            tips = json.loads(tips)
        except Exception:
            tips = None
    if isinstance(tips, dict):
        lo, hi = tips.get("strength_min"), tips.get("strength_max")
        if lo is not None or hi is not None:
            strength = {"min": lo, "max": hi}

    tags = side.get("tags") if isinstance(side.get("tags"), list) else []
    tags = [str(t).strip() for t in tags if str(t).strip()][:12]
    tag_top = _top_tags(meta, 10)

    base_model = (str(side.get("base_model") or "").strip()
                  or str(civ.get("baseModel") or "").strip()
                  or str(meta.get("ss_base_model_version") or "").strip()
                  or str(meta.get("modelspec.architecture") or "").strip())
    if base_model.lower() in ("unknown", "none", "n/a", "?", "null"):
        base_model = ""
    parent0 = str(rel).replace("\\", "/").split("/")[0] if "/" in str(rel).replace("\\", "/") else ""
    if not base_model and kind == "lora" and parent0:
        try:
            try:
                from . import loras_routes
            except ImportError:
                import loras_routes
            base_model = loras_routes._base_of(parent0)
        except Exception:
            base_model = ""

    nsfw = bool(civ.get("is_nsfw"))
    lvl = str(side.get("preview_nsfw_level") or "").strip()
    if lvl.isdigit() and int(lvl) >= 2:   # 1 一般只是 soft，不弹 NSFW 标签
        nsfw = True

    api = "/buchi_mgr/loras/cover" if kind == "lora" else "/buchi_mgr/models/cover"
    q_rel = quote(str(rel).replace("\\", "/"), safe="")
    cover_url = (api + "?rel=" + q_rel) if covers.has_primary_cover(full) else ""
    user_cover_url = (api + "?rel=" + q_rel + "&slot=user") if covers.has_user_cover(full) else ""
    if not cover_url and user_cover_url:
        cover_url = user_cover_url
        user_cover_url = ""

    rel_norm = str(rel).replace("\\", "/")
    parent = rel_norm.rsplit("/", 1)[0] if "/" in rel_norm else ""

    return {
        "ok": True,
        "kind": kind,
        "id": rel_norm,
        "name": name,
        "stem": stem,
        "ext": ext,
        "dir": parent,
        "size": st.st_size,
        "sizeText": _size_text(st.st_size),
        "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime)),
        "fullPath": full,
        "sha256": str(note.get("sha256") or side.get("sha256") or "").lower(),
        "hasCover": bool(cover_url),
        "coverUrl": cover_url,
        "hasUserCover": bool(user_cover_url),
        "userCoverUrl": user_cover_url,
        "baseModel": base_model,
        "tags": tags,
        "tagTop": tag_top,
        "nsfw": nsfw,
        "summary": summary,
        "description": long_desc,
        "descriptionSource": desc_src,
        "trigger": {
            "manual": manual_trig,
            "trained": trained,
            "auto": auto_trig,
            "all": all_trig,
        },
        "notes": str(note.get("notes") or "").strip(),
        "usage": str(note.get("usage") or "").strip(),
        "weightHint": str(note.get("weight_hint") or "").strip(),
        "recommendedParams": str(note.get("recommended_params") or "").strip(),
        "autoNotes": str(note.get("auto_notes") or "").strip(),
        "autoSource": str(note.get("auto_source") or "").strip(),
        "strength": strength,
        "civitai": {
            "modelId": civ.get("modelId") or civ.get("civitai_model_id") or "",
            "versionId": civ.get("id") or civ.get("civitai_model_version_id") or "",
            "url": _civitai_link(civ, kind),
            "creator": (civ.get("creator") or {}).get("username") if isinstance(civ.get("creator"), dict) else "",
            "createdAt": str(civ.get("createdAt") or "")[:10],
            "updatedAt": str(civ.get("updatedAt") or "")[:10],
            "trainedWords": trained,
        },
        "meta": {
            "sidecarPath": side_path,
            "hasSidecar": bool(side_path),
            "hasSTHeader": bool(meta),
            "tensorCount": len(tkeys),
            "archHint": _arch_hint(tkeys, name),
            "quant": _quant_hint(meta, name),
            "ssBaseModel": str(meta.get("ss_base_model_version") or ""),
            "architecture": str(meta.get("modelspec.architecture") or ""),
            "title": str(meta.get("modelspec.title") or ""),
            "author": str(meta.get("modelspec.author") or ""),
        },
        "search": _search_links(stem, kind),
    }


def _translate_to_zh(raw_html):
    """把英文 C 站说明清洗 HTML 后自动翻译为中文（失败静默返回空串，绝不阻塞主流程）。"""
    import urllib.parse
    import urllib.request
    text = _strip_html(raw_html)
    if not text:
        return ""
    zh_cnt = len(re.findall(r"[\u4e00-\u9fff]", text))
    en_cnt = len(re.findall(r"[A-Za-z]", text))
    if en_cnt <= 20 or zh_cnt >= en_cnt * 0.15:
        return ""
    chunks, cur = [], ""
    for para in text.split("\n"):
        if len(cur) + len(para) + 1 > 1400 and cur:
            chunks.append(cur)
            cur = para
        else:
            cur = (cur + "\n" + para) if cur else para
    if cur:
        chunks.append(cur)
    out = []
    try:
        for ck in chunks[:4]:
            q = urllib.parse.quote(ck)
            u = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q={q}"
            req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                res = json.loads(resp.read().decode("utf-8", errors="replace"))
                out.append("".join(x[0] for x in (res[0] or []) if x and x[0]))
    except Exception:
        return ""
    return "\n".join(out).strip()


def _enrich_item(kind, rel):
    """按需从 Civitai（SHA256）或本地 safetensors 文件头补全封面图、底模、触发词。绝不覆盖已有手写备注。"""
    import hashlib
    import urllib.request
    import urllib.error

    if kind == "lora":
        try:
            roots = folder_paths.get_folder_paths("loras") or []
        except Exception:
            roots = []
        root = roots[0] if roots else ""
    else:
        try:
            from . import models_routes
        except ImportError:
            import models_routes
        root = models_routes.models_root()

    full = _safe_join(root, rel)
    if not full or not os.path.isfile(full):
        return {"ok": False, "error": "文件不存在或路径越界"}

    stem_path = os.path.splitext(full)[0]
    info_path = stem_path + ".civitai.info"
    updated = []
    source = "local"

    # 1. 计算 SHA256（大文件分块读取，仅在用户主动点击补全时执行）
    h = hashlib.sha256()
    with open(full, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024 * 4)
            if not chunk:
                break
            h.update(chunk)
    sha256 = h.hexdigest().upper()

    civ_data = None
    civ_err = ""
    try:
        url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha256}"
        req = urllib.request.Request(url, headers={"User-Agent": "ComfyUI-Buchi-Manager/2.1"})
        with urllib.request.urlopen(req, timeout=12) as resp:
            civ_data = json.loads(resp.read().decode("utf-8", errors="replace"))
            source = "civitai"
    except urllib.error.HTTPError as he:
        civ_err = f"Civitai 未收录此 Hash (HTTP {he.code})"
    except Exception as e:
        civ_err = f"Civitai 访问失败 ({e})"

    if isinstance(civ_data, dict) and civ_data.get("id"):
        # 若版本说明为空但存在 modelId，自动补拉模型主页完整介绍写入 modelDescription
        if not (civ_data.get("description") or "").strip() and civ_data.get("modelId"):
            try:
                m_url = f"https://civitai.com/api/v1/models/{civ_data['modelId']}"
                m_req = urllib.request.Request(m_url, headers={"User-Agent": "ComfyUI-Buchi-Manager/2.1"})
                with urllib.request.urlopen(m_req, timeout=12) as m_resp:
                    m_data = json.loads(m_resp.read().decode("utf-8", errors="replace"))
                    m_desc = (m_data.get("description") or "").strip()
                    if m_desc:
                        civ_data["modelDescription"] = m_desc
            except Exception:
                pass
        # 自动将英文说明翻译为中文写入 modelDescription_zh（保留原文）
        raw_desc = (civ_data.get("modelDescription") or civ_data.get("description") or "").strip()
        if raw_desc and not civ_data.get("modelDescription_zh"):
            zh_desc = _translate_to_zh(raw_desc)
            if zh_desc:
                civ_data["modelDescription_zh"] = zh_desc
        # 写入 .civitai.info（不存在则新建；已存在但缺中文翻译则补充 modelDescription_zh）
        if not os.path.isfile(info_path):
            try:
                with open(info_path, "w", encoding="utf-8") as wf:
                    json.dump(civ_data, wf, ensure_ascii=False, indent=2)
                updated.append("元数据(.civitai.info)")
            except Exception:
                pass
        elif civ_data.get("modelDescription_zh"):
            try:
                with open(info_path, "r", encoding="utf-8", errors="replace") as rf:
                    old_d = json.load(rf)
                if isinstance(old_d, dict) and not old_d.get("modelDescription_zh"):
                    old_d["modelDescription_zh"] = civ_data["modelDescription_zh"]
                    with open(info_path, "w", encoding="utf-8") as wf:
                        json.dump(old_d, wf, ensure_ascii=False, indent=2)
                    updated.append("中文说明")
            except Exception:
                pass
        # 下载封面图（仅当同目录尚无封面图时）
        has_cover = any(
            os.path.isfile(stem_path + sfx)
            for sfx in (".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp", ".png", ".jpg", ".jpeg", ".webp")
        )
        if not has_cover:
            imgs = civ_data.get("images") or []
            img_url = ""
            for im in imgs:
                if isinstance(im, dict) and im.get("url") and im.get("type", "image") == "image":
                    img_url = im["url"]
                    break
            if img_url:
                try:
                    ireq = urllib.request.Request(img_url, headers={"User-Agent": "ComfyUI-Buchi-Manager/2.1"})
                    with urllib.request.urlopen(ireq, timeout=15) as iresp:
                        raw = iresp.read()
                        ctype = (iresp.headers.get("Content-Type") or "").lower()
                        ext = ".png" if "png" in ctype else (".webp" if "webp" in ctype else ".jpg")
                        with open(stem_path + ".preview" + ext, "wb") as imgf:
                            imgf.write(raw)
                        updated.append("封面图")
                except Exception:
                    pass

        # 补充触发词与底模到备注库（仅填补空字段，绝不覆盖用户手写内容）
        trained = civ_data.get("trainedWords") or []
        trig_str = ", ".join(str(x).strip() for x in trained if str(x).strip()) if isinstance(trained, list) else ""
        base_model = str(civ_data.get("baseModel") or "").strip()
        if trig_str or base_model:
            try:
                try:
                    from . import storage as _st
                except ImportError:
                    import storage as _st
                fname = os.path.basename(full)
                if kind == "lora":
                    cur = _st.get_lora_note(fname) or {}
                    patch = {}
                    if trig_str and not str(cur.get("trigger") or "").strip():
                        patch["trigger"] = trig_str
                        updated.append("触发词")
                    if base_model and not str(cur.get("base") or "").strip():
                        patch["base"] = base_model
                        updated.append("底模架构")
                    if patch:
                        _st.save_lora_note(fname, patch)
                else:
                    cur = _st.get_model_note(fname) or {}
                    patch = {}
                    if base_model and not str(cur.get("base") or "").strip():
                        patch["base"] = base_model
                        updated.append("底模架构")
                    if patch:
                        _st.save_model_note(fname, patch)
            except Exception:
                pass
    else:
        # 本地 safetensors 文件头兜底提取
        meta, _ = _read_st_head(full)
        if isinstance(meta, dict) and meta:
            base_m = str(meta.get("ss_base_model_version") or meta.get("modelspec.architecture") or "").strip()
            if base_m:
                updated.append(f"本地架构({base_m})")

    return {
        "ok": True,
        "source": source,
        "sha256": sha256[:12],
        "updated": updated,
        "hint": civ_err if source != "civitai" else "",
    }


# ---------------- 路由 ----------------
def register_detail_routes():
    if PromptServer is None or web is None:
        print("[Buchi管理] PromptServer / aiohttp 不可用，详情路由未注册")
        return

    import asyncio
    routes = PromptServer.instance.routes

    async def _handle(request, kind):
        rel = (request.query.get("rel") or "").strip()
        if not rel:
            return web.json_response({"ok": False, "error": "missing rel"}, status=400)
        try:
            data = await asyncio.to_thread(collect, kind, rel)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
        if not data.get("ok"):
            return web.json_response(data, status=404)
        return web.json_response(data)

    @routes.get("/buchi_mgr/loras/detail")
    async def buchi_mgr_loras_detail(request):
        return await _handle(request, "lora")

    @routes.get("/buchi_mgr/models/detail")
    async def buchi_mgr_models_detail(request):
        return await _handle(request, "model")

    @routes.post("/buchi_mgr/detail/enrich")
    async def buchi_mgr_detail_enrich(request):
        try:
            body = await request.json()
            kind = str(body.get("kind") or "model").strip()
            rel = str(body.get("rel") or "").strip()
            if not rel or kind not in ("lora", "model"):
                return web.json_response({"ok": False, "error": "参数无效"}, status=400)
            res = await asyncio.to_thread(_enrich_item, kind, rel)
            return web.json_response(res)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
