# -*- coding: utf-8 -*-
"""
Buchi管理 - 图片管理后端路由
只读扫描 ComfyUI output 目录并解析 PNG Info（工作流、底模、LoRA、步数、CFG、Seed、提示词），
并将用户的精选/待选/废片标记与备注持久化到本地 JSON。
"""
import asyncio
import json
import math as _math
import os
import re
import time
from datetime import datetime
from urllib.parse import quote

try:
    from PIL import Image
except Exception:
    Image = None

try:
    import folder_paths
    from server import PromptServer
    from aiohttp import web
except Exception:
    folder_paths = None
    PromptServer = None
    web = None

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_META_FILE = os.path.join(_BASE_DIR, "buchi_mgr_images_meta.json")
_IMG_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
_VIDEO_EXTS = {".mp4", ".webm", ".mov", ".mkv"}
_EXTS = _IMG_EXTS | _VIDEO_EXTS


def _load_meta():
    if not os.path.isfile(_META_FILE):
        return {}
    try:
        with open(_META_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_meta(meta):
    try:
        with open(_META_FILE, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        return True
    except Exception:
        return False


def _clean_model_name(val):
    if not isinstance(val, str):
        return ""
    s = val.strip().replace("\\", "/")
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    for ext in (".safetensors", ".ckpt", ".pt", ".gguf", ".bin"):
        if s.lower().endswith(ext):
            s = s[: -len(ext)]
            break
    return s


_MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".gguf", ".bin")
# 自定义节点常用中文 widget 名
_MODEL_KEYS_ZH = ("模型", "底模", "主模型", "大模型", "模型名称", "checkpoint", "checkpoint名称")

# ---------- 执行记录索引（真实耗时） ----------
_HIST_CACHE = {"ts": 0.0, "map": {}}


def _history_index():
    """从 ComfyUI 执行队列里取最近记录，建立 (subfolder, filename) -> {elapsed, prompt_id} 映射。

    时间是 execution_start -> execution_success 的时间戳差（毫秒 -> 秒），
    这是 ComfyUI 自己记录的真实执行时长，比任何自建 meta 都准。
    """
    now = time.time()
    if now - _HIST_CACHE["ts"] < 2.0 and _HIST_CACHE["map"]:
        return _HIST_CACHE["map"]

    mapping = {}
    try:
        q = getattr(PromptServer.instance, "prompt_queue", None)
        history = getattr(q, "history", None) if q is not None else None
        if isinstance(history, dict):
            for pid, rec in history.items():
                if not isinstance(rec, dict):
                    continue
                status = rec.get("status") or {}
                messages = status.get("messages") or []
                t_start = t_end = None
                for m in messages:
                    try:
                        name, payload = m[0], m[1]
                    except Exception:
                        continue
                    if not isinstance(payload, dict):
                        continue
                    ts = payload.get("timestamp")
                    if not isinstance(ts, (int, float)):
                        continue
                    if name == "execution_start" and t_start is None:
                        t_start = ts
                    elif name in ("execution_success", "execution_error", "execution_interrupted"):
                        t_end = ts
                elapsed = None
                if t_start and t_end and t_end >= t_start:
                    elapsed = round((t_end - t_start) / 1000.0, 1)

                outputs = rec.get("outputs") or {}
                if not isinstance(outputs, dict):
                    continue
                wf_obj = _history_workflow_obj(rec) if outputs else None
                pr_obj = _history_prompt_obj(rec) if outputs else None
                for _nid, out in outputs.items():
                    if not isinstance(out, dict):
                        continue
                    for kind in ("images", "gifs", "videos", "audio"):
                        items = out.get(kind)
                        if not isinstance(items, list):
                            continue
                        for it in items:
                            if not isinstance(it, dict):
                                continue
                            fn = it.get("filename")
                            if not fn:
                                continue
                            sub = (it.get("subfolder") or "").replace("\\", "/").strip("/")
                            mapping[(sub, fn)] = {
                                "elapsed": elapsed,
                                "prompt_id": pid,
                                "workflow_obj": wf_obj,
                                "prompt_obj": pr_obj,
                            }
    except Exception:
        mapping = {}

    _HIST_CACHE["ts"] = now
    _HIST_CACHE["map"] = mapping
    return mapping


def _history_prompt_obj(rec):
    """history 里本次执行的节点参数字典（prompt[2]），用于无元数据视频兜底。"""
    try:
        prompt = rec.get("prompt")
        if isinstance(prompt, (list, tuple)) and len(prompt) >= 3 and isinstance(prompt[2], dict):
            return prompt[2]
    except Exception:
        pass
    return None


def _history_workflow_obj(rec):
    """history 里前端提交的 UI 格式工作流（extra_pnginfo.workflow），供工作流名/指纹用。"""
    try:
        prompt = rec.get("prompt")
        if not isinstance(prompt, (list, tuple)) or len(prompt) < 4:
            return None
        extra = prompt[3]
        if not isinstance(extra, dict):
            return None
        epi = extra.get("extra_pnginfo")
        if isinstance(epi, dict) and isinstance(epi.get("workflow"), dict):
            return epi["workflow"]
    except Exception:
        pass
    return None


# ---------- 已保存工作流的指纹索引（用于反查工作流名） ----------
_WF_INDEX = {"ts": 0.0, "items": []}
_WF_MATCH_CACHE = {}


def _type_counter(types):
    c = {}
    for t in types:
        if not t:
            continue
        c[t] = c.get(t, 0) + 1
    return c


def _collect_workflow_files():
    """扫描 ComfyUI 用户工作流目录（含所有 user）。"""
    files = []
    try:
        base = folder_paths.get_user_directory()
    except Exception:
        base = None
    if not base or not os.path.isdir(base):
        return files
    for root, _dirs, names in os.walk(base):
        if os.path.basename(root).lower() != "workflows" and "workflows" not in root.replace("\\", "/").split("/"):
            pass
        for n in names:
            if n.lower().endswith(".json"):
                files.append(os.path.join(root, n))
    return files


def _workflow_index():
    """[(显示名, Counter(class_type) 或 Counter(node.type), 节点总数)]，缓存 120s。"""
    now = time.time()
    if now - _WF_INDEX["ts"] < 120.0 and _WF_INDEX["items"]:
        return _WF_INDEX["items"]

    items = []
    for path in _collect_workflow_files():
        try:
            with open(path, "r", encoding="utf-8") as f:
                wf = json.load(f)
        except Exception:
            continue
        if not isinstance(wf, dict):
            continue
        nodes = wf.get("nodes")
        if not isinstance(nodes, list) or len(nodes) < 3:
            continue
        types = []
        for n in nodes:
            if not isinstance(n, dict):
                continue
            if n.get("mode") in (2, 4):   # 静音/旁路的不计入形态
                continue
            t = n.get("type")
            if isinstance(t, str) and t:
                # 只保留核心端类型，忽略纯注释/纯前端节点
                types.append(t)
        if len(types) < 3:
            continue
        name = os.path.splitext(os.path.basename(path))[0]
        items.append((name, _type_counter(types), len(types)))

    items.sort(key=lambda x: -x[2])

    # 文档频率：某个 class_type 出现在多少个工作流里，用于 IDF 加权
    df = {}
    for _n, cnt, _t in items:
        for k in cnt:
            df[k] = df.get(k, 0) + 1

    _WF_INDEX["ts"] = now
    _WF_INDEX["items"] = items
    _WF_INDEX["df"] = df
    if len(_WF_MATCH_CACHE) > 4000:
        _WF_MATCH_CACHE.clear()
    return items


# 通用端节点：几乎所有工作流都有，不参与「特征」判定
_GENERIC_TYPES = {
    "LoadImage", "LoadImageMask", "LoadImageOutput", "SaveImage", "PreviewImage",
    "Note", "MarkdownNote", "Reroute", "PrimitiveNode", "ShowText", "ImageScale",
    "ImageScaleBy", "EmptyLatentImage", "VAELoader", "CLIPLoader", "UNETLoader",
}


def _match_workflow(types):
    """把图的节点类型与已保存工作流匹配，返回 (name, score) 或 ("", 0)。

    之所以不用朴素 Jaccard：图的节点数是工作流的零头（批量节点会吃掉输入输出），
    对称相似度会被工作流里大量注释/旁路节点稀释。改用两个指标加权：

      cov（覆盖度）= 图里的节点有多少被该工作流包含   ← 主要依据
      sym（对称度）= IDF 加权 Jaccard                 ← 用来区分相似工作流

    score = 0.6*cov + 0.4*sym，并要求 cov >= 0.85 且至少有一个「特征节点」，
    以排除只有 LoadImage/SaveImage 的极简图乱匹配。
    """
    if not types:
        return "", 0.0
    key = tuple(sorted(types))
    cached = _WF_MATCH_CACHE.get(key)
    if cached is not None:
        return cached

    items = _workflow_index()
    mine = _type_counter(types)
    feat = {k: v for k, v in mine.items() if k not in _GENERIC_TYPES}
    if not items or not feat:
        _WF_MATCH_CACHE[key] = ("", 0.0)
        return "", 0.0

    df = _WF_INDEX.get("df") or {}
    n_docs = max(1, len(items))

    def w(k):
        return 1.0 + _math.log((n_docs + 1.0) / (df.get(k, 0) + 1.0))

    mine_w = {k: v * w(k) for k, v in mine.items()}
    # 覆盖度只看「特征节点」：LoadImage/SaveImage 这类每个流程都有的不该参与分母，
    # 否则一张 3 节点超分图的 cov 会被通用节点稀释到 0.6 以下，永远匹配不上。
    feat_w_total = sum(mine_w[k] for k in feat) or 1.0

    best = ("", 0.0, 10 ** 9)
    for name, cnt, total in items:
        # 节点数差距过大直接跳过（对比图 9 类 vs 工作流 40 节点仍可接受）
        if total and len(mine) * 12 < total:
            continue
        inter = union = 0.0
        feat_inter = 0.0
        for k, vw in mine_w.items():
            c = cnt.get(k, 0)
            iw = w(k)
            ov = min(vw, c * iw)
            inter += ov
            union += max(vw, c * iw)
            if k in feat:
                feat_inter += ov
        for k, c in cnt.items():
            if k not in mine:
                union += c * w(k)
        if union <= 0:
            continue
        cov = feat_inter / feat_w_total
        sym = inter / union
        score = 0.6 * cov + 0.4 * sym
        if cov >= 0.95 and score >= 0.78 and (score, -total) > (best[1], -best[2]):
            best = (name, score, total)

    out = (best[0], best[1]) if best[0] else ("", 0.0)
    _WF_MATCH_CACHE[key] = out
    return out


def _prefix_to_name(prefix):
    """SaveImage 的 filename_prefix 通常就是用户起的工作流/方案名。过滤掉无意义默认值。"""
    if not isinstance(prefix, str):
        return ""
    p = prefix.strip().replace("\\", "/").split("/")[-1].strip()
    if not p:
        return ""
    low = p.lower()
    for junk in ("comfyui", "bench", "img", "image", "untitled", "output", "temp", "test", "tmp"):
        if low == junk or low.startswith(junk + "_") or low.startswith(junk + "-"):
            return ""
    # 去掉尾部纯数字/时间戳
    p = re.sub(r"[_\-]?\d{5,}$", "", p)
    p = re.sub(r"(?i)[_\-]?(v|ver)\d+$", "", p)
    p = p.strip("_- ")
    return p if len(p) >= 2 else ""


def _types_from_workflow(wf_obj):
    """从 UI 格式工作流里取节点类型列表（跳过注释/旁路节点），用作指纹。"""
    types = []
    if not isinstance(wf_obj, dict):
        return types
    nodes = wf_obj.get("nodes")
    if not isinstance(nodes, list):
        return types
    for n in nodes:
        if not isinstance(n, dict) or n.get("mode") in (2, 4):
            continue
        t = n.get("type")
        if isinstance(t, str) and t and t not in ("Note", "MarkdownNote", "Reroute", "PrimitiveNode"):
            types.append(t)
    return types


def _looks_like_model(v):
    if not isinstance(v, str):
        return False
    s = v.strip().lower()
    return bool(s) and s.endswith(_MODEL_EXTS) and len(s) < 260


def _parse_prompt_dict(p_obj):
    """从 ComfyUI prompt 节点字典中提取模型、LoRA、采样参数、提示词和分辨率（兼容视频/Tela节点）。"""
    res = ""
    model = ""
    loras = []
    lora_items = []
    steps = ""
    cfg = ""
    sampler = ""
    seed = ""
    pos_prompt = ""
    neg_prompt = ""
    wf_types = set()
    w_val = h_val = None
    if not isinstance(p_obj, dict):
        return (res, "", model, loras, lora_items, steps, cfg, sampler, seed, pos_prompt, neg_prompt, wf_types, "")

    _MODEL_FIELD_KEYS = (
        "ckpt_name", "unet_name", "model_name", "model_path", "model_dir",
        "dit_model", "checkpoint", "diffusion_model", "tela_model", "model",
    )
    for _nid, nd in p_obj.items():
        if not isinstance(nd, dict):
            continue
        ct = str(nd.get("class_type") or "")
        if ct:
            wf_types.add(ct)
        inp = nd.get("inputs") or {}
        if not isinstance(inp, dict):
            continue

        # 模型与 LoRA
        for k, v in inp.items():
            kl = k.lower()
            if not model and isinstance(v, str) and "lora" not in kl:
                sv = v.strip()
                if sv and sv.lower() not in ("none", "null", "false", "true"):
                    if _looks_like_model(sv):
                        model = _clean_model_name(sv)
                    elif kl in _MODEL_FIELD_KEYS and len(sv) < 200 and "/" not in sv[:1] and not sv.startswith("http"):
                        model = _clean_model_name(sv)
            if "lora" in kl and isinstance(v, str) and v.strip() and v.strip().lower() not in ("none", "null"):
                ln = _clean_model_name(v)
                if ln and ln not in loras:
                    loras.append(ln)
                    st = inp.get("strength_model", inp.get("lora_strength", inp.get("strength", 1.0)))
                    lora_items.append({"name": ln, "strength": f"{st:g}" if isinstance(st, (int, float)) else str(st or "")})

        # 采样参数
        if not steps:
            for sk in ("steps", "num_inference_steps", "sample_steps"):
                if isinstance(inp.get(sk), (int, float)) and not isinstance(inp.get(sk), bool):
                    steps = str(int(inp[sk]))
                    break
        if not cfg:
            for ck in ("cfg", "guidance_scale", "cfg_scale"):
                if isinstance(inp.get(ck), (int, float)) and not isinstance(inp.get(ck), bool):
                    cfg = f"{inp[ck]:g}"
                    break
        if not sampler:
            sn = inp.get("sampler_name") or inp.get("sampler")
            if isinstance(sn, str) and sn.strip():
                sch = inp.get("scheduler", "")
                sampler = f"{sn.strip()} / {sch}" if isinstance(sch, str) and sch.strip() else sn.strip()
        if not seed:
            for sdk in ("seed", "noise_seed"):
                if isinstance(inp.get(sdk), (int, float)) and not isinstance(inp.get(sdk), bool):
                    seed = str(int(inp[sdk]))
                    break

        # 分辨率兜底（取节点里的 width / height）
        if w_val is None and isinstance(inp.get("width"), (int, float)) and isinstance(inp.get("height"), (int, float)):
            w_i, h_i = int(inp["width"]), int(inp["height"])
            if 64 <= w_i <= 8192 and 64 <= h_i <= 8192:
                w_val, h_val = w_i, h_i

        # 提示词（兼容 Tela / 视频 / 通用节点）
        if not pos_prompt:
            for pk in ("positive_prompt", "positive", "prompt", "text", "caption"):
                pv = inp.get(pk)
                if isinstance(pv, str) and len(pv.strip()) > 3:
                    pos_prompt = pv.strip()
                    break
        if not neg_prompt:
            for nk in ("negative_prompt", "negative"):
                nv = inp.get(nk)
                if isinstance(nv, str) and len(nv.strip()) > 2:
                    neg_prompt = nv.strip()
                    break

    if w_val and h_val:
        res = f"{w_val}x{h_val}"
    return (res, "", model, loras, lora_items, steps, cfg, sampler, seed, pos_prompt, neg_prompt, wf_types, "")


def _extract_video_info(filepath):
    """提取视频生成信息：优先读取同名 .json sidecar / 伴生 PNG，其次轻扫 MP4 元数据。"""
    empty = ("", "", "", [], [], "", "", "", "", "", "", set(), "")
    try:
        stem, _ = os.path.splitext(filepath)
        for jp in (stem + ".json", stem + ".meta.json"):
            if os.path.isfile(jp):
                with open(jp, "r", encoding="utf-8") as jf:
                    data = json.load(jf)
                if isinstance(data, dict):
                    w = data.get("width")
                    h = data.get("height")
                    res = data.get("resolution") or (f"{w}×{h}" if w and h else "")
                    wf_name = str(data.get("workflow") or data.get("executor") or "")
                    model = str(data.get("model") or "")
                    raw_loras = data.get("loras") or []
                    loras = []
                    lora_items = []
                    for item in raw_loras:
                        if isinstance(item, dict):
                            nm = str(item.get("name") or "").strip()
                            wt = item.get("strength", 1.0)
                            if nm:
                                loras.append(nm)
                                lora_items.append({"name": nm, "weight": wt})
                        elif isinstance(item, str) and item.strip():
                            loras.append(item.strip())
                            lora_items.append({"name": item.strip(), "weight": 1.0})
                    steps = str(data.get("steps") or "")
                    cfg = str(data.get("cfg") or "")
                    sampler = str(data.get("sampler") or data.get("sampler_name") or "")
                    seed = str(data.get("seed") or "")
                    pos = str(data.get("prompt") or "")
                    neg = str(data.get("negative_prompt") or "")
                    style = str(data.get("style_prompt") or "")
                    ref_img = str(data.get("ref_image") or "").strip()
                    if not ref_img and isinstance(data.get("ref_media"), dict):
                        rm = data["ref_media"]
                        ref_img = str(rm.get("first_frame") or rm.get("image") or "").strip()
                    if ref_img:
                        ref_tag = f"参考图: {os.path.basename(ref_img)}"
                        style = f"{ref_tag} | {style}" if style else ref_tag
                    return (res, wf_name, model, loras, lora_items, steps, cfg, sampler, seed, pos, neg, set(), style)
        cands = [stem + ".png"]
        if stem.endswith("-audio"):
            cands.append(stem[:-6] + ".png")
        for cp in cands:
            if os.path.isfile(cp):
                return _extract_png_info(cp)
    except Exception:
        pass
    # 无伴生 PNG 时，轻量化扫描视频头部/尾部（最多各 512KB）中的嵌入 JSON
    try:
        sz = os.path.getsize(filepath)
        chunk = 524288
        with open(filepath, "rb") as f:
            head = f.read(min(sz, chunk))
            tail = b""
            if sz > chunk:
                f.seek(max(chunk, sz - chunk))
                tail = f.read(chunk)
        blob = head + b"\n" + tail
        idx = blob.find(b'"prompt"')
        if idx < 0:
            idx = blob.find(b'"class_type"')
        if idx >= 0:
            start = blob.rfind(b"{", max(0, idx - 8192), idx + 1)
            if start >= 0:
                dec = json.JSONDecoder()
                txt = blob[start:start + chunk].decode("utf-8", errors="ignore")
                obj, _ = dec.raw_decode(txt)
                if isinstance(obj, dict):
                    raw_p = obj.get("prompt")
                    if isinstance(raw_p, str):
                        try:
                            p_obj = json.loads(raw_p)
                        except Exception:
                            p_obj = {}
                    elif isinstance(raw_p, dict):
                        p_obj = raw_p
                    else:
                        p_obj = obj
                    if isinstance(p_obj, dict) and p_obj:
                        return _parse_prompt_dict(p_obj)
    except Exception:
        pass
    return empty


def _extract_png_info(filepath):
    res = ""
    wf_name = ""
    model = ""
    loras = []
    lora_items = []
    steps = ""
    cfg = ""
    sampler = ""
    seed = ""
    pos_prompt = ""
    neg_prompt = ""
    wf_types = []
    prefix = ""

    if Image is None:
        return (res, wf_name, model, loras, lora_items, steps, cfg, sampler, seed,
                pos_prompt, neg_prompt, wf_types, prefix)

    try:
        with Image.open(filepath) as im:
            res = f"{im.width}×{im.height}"
            info = im.info or {}
            wf_raw = info.get("workflow")
            if isinstance(wf_raw, str) and wf_raw.strip().startswith("{"):
                try:
                    wf_obj = json.loads(wf_raw)
                    if isinstance(wf_obj, dict):
                        extra = wf_obj.get("extra") if isinstance(wf_obj.get("extra"), dict) else {}
                        wf_name = str(
                            wf_obj.get("workflow_name")
                            or wf_obj.get("name")
                            or extra.get("workflow_name")
                            or extra.get("title")
                            or ""
                        ).strip()
                        # 顺手取一遍节点类型做指纹（ComfyUI 原生 workflow 里没有工作流名字段，
                        # 只能靠结构反查已保存的工作流文件）
                        wf_types = _types_from_workflow(wf_obj)
                except Exception:
                    pass
            prompt_raw = info.get("prompt")
            if isinstance(prompt_raw, str) and prompt_raw.strip().startswith("{"):
                try:
                    prompt_obj = json.loads(prompt_raw)
                    if isinstance(prompt_obj, dict):
                        text_candidates = []
                        prompt_types = []
                        for node in prompt_obj.values():
                            if not isinstance(node, dict):
                                continue
                            ctype = str(node.get("class_type", ""))
                            if ctype:
                                prompt_types.append(ctype)
                            inputs = node.get("inputs") or {}
                            if not isinstance(inputs, dict):
                                continue

                            # 底模提取
                            if not model:
                                # 1) 标准英文字段
                                for k in ("ckpt_name", "unet_name", "checkpoint", "base_model", "model_name"):
                                    if _looks_like_model(inputs.get(k)):
                                        model = _clean_model_name(inputs[k])
                                        break
                                # 2) 中文 widget 名（Minimax / Kandinsky 等自研节点用「模型」当键名）
                                if not model:
                                    for k in _MODEL_KEYS_ZH:
                                        if _looks_like_model(inputs.get(k)):
                                            model = _clean_model_name(inputs[k])
                                            break
                                # 3) 兜底：值为模型文件且 key 语义像主模型（排除 lora/vae/clip）
                                if not model and "lora" not in ctype.lower():
                                    for k, v in inputs.items():
                                        if not _looks_like_model(v):
                                            continue
                                        kl = str(k).lower()
                                        if any(x in kl for x in ("lora", "vae", "clip", "text_encoder")):
                                            continue
                                        if any(x in kl for x in ("model", "unet", "ckpt", "checkpoint")) or "模型" in str(k) or "底模" in str(k):
                                            model = _clean_model_name(v)
                                            break

                            # SaveImage 前缀（用户起的名通常就是工作流/方案名）
                            if not prefix and "SaveImage" in ctype:
                                prefix = _prefix_to_name(inputs.get("filename_prefix"))

                            # LoRA 提取（含强度）
                            if "lora" in ctype.lower() or "智能lora" in ctype.lower():
                                # H3 智能 LoRA 每个槽位都带独立开关 enable_lora_i，
                                # 关着的槽位不加载、也不注入触发词 —— 不能算进这张图的 LoRA 清单。
                                # （历史 bug：9 个槽位只开 1 个，LoRA 行却把 9 个全列出来，
                                #   用户会以为 9 个 LoRA 一起生效，进而怀疑出图被污染。）
                                has_slot_switch = any(str(k).startswith("enable_lora_") for k in inputs)
                                for k, v in inputs.items():
                                    if isinstance(v, str) and v.strip() and v.strip().lower() not in ("none", "(未选)", "未选") and (
                                        "lora" in k.lower() or v.lower().endswith(".safetensors")
                                    ):
                                        m_idx = re.search(r"(\d+)$", k)
                                        idx = m_idx.group(1) if m_idx else ""
                                        if has_slot_switch and idx and inputs.get(f"enable_lora_{idx}") is False:
                                            continue
                                        ln = _clean_model_name(v)
                                        if ln and ln.lower() != "none" and ln not in loras:
                                            loras.append(ln)
                                            st = None
                                            if idx:
                                                st = inputs.get(f"strength_model_{idx}")
                                            if st is None:
                                                st = inputs.get("strength_model")
                                            if st is None and idx:
                                                st = inputs.get(f"strength_{idx}") or inputs.get(f"weight_{idx}")
                                            lora_items.append({"name": ln,
                                                               "strength": f"{st:g}" if isinstance(st, (int, float)) else ""})
                                    elif isinstance(v, dict) and v.get("on") and isinstance(v.get("lora"), str):
                                        ln = _clean_model_name(v["lora"])
                                        if ln and ln.lower() != "none" and ln not in loras:
                                            loras.append(ln)
                                            st = v.get("strength")
                                            lora_items.append({"name": ln, "strength": str(st) if st is not None else ""})

                            # 采样参数
                            if not steps and "steps" in inputs and isinstance(inputs["steps"], (int, float)):
                                steps = str(int(inputs["steps"]))
                            if not cfg and "cfg" in inputs and isinstance(inputs["cfg"], (int, float)):
                                cfg = str(inputs["cfg"])
                            if not seed:
                                for sk in ("seed", "noise_seed"):
                                    if sk in inputs and isinstance(inputs[sk], (int, float)):
                                        seed = str(int(inputs[sk]))
                                        break
                            if not sampler and isinstance(inputs.get("sampler_name"), str):
                                sch = inputs.get("scheduler", "")
                                sampler = f"{inputs['sampler_name']} / {sch}" if sch else inputs["sampler_name"]

                            # 提示词提取
                            if "CLIPTextEncode" in ctype or "Prompt" in ctype or "文本" in ctype:
                                txt = inputs.get("text") or inputs.get("prompt") or inputs.get("positive")
                                if isinstance(txt, str) and txt.strip():
                                    text_candidates.append(txt.strip())
                            elif "TXTBuchiTextBatch" in ctype:
                                raw_cards = inputs.get("cards_json")
                                if isinstance(raw_cards, str) and raw_cards.strip():
                                    try:
                                        cards = json.loads(raw_cards)
                                        if isinstance(cards, list) and cards:
                                            picked = ""
                                            ci = inputs.get("card_index")
                                            if isinstance(ci, (int, float)):
                                                ci_i = int(ci)
                                                if 0 <= ci_i < len(cards) and isinstance(cards[ci_i], dict):
                                                    picked = str(cards[ci_i].get("text") or "").strip()
                                                elif 1 <= ci_i <= len(cards) and isinstance(cards[ci_i - 1], dict):
                                                    picked = str(cards[ci_i - 1].get("text") or "").strip()
                                            if not picked:
                                                for cd in cards:
                                                    if isinstance(cd, dict) and cd.get("selected") and str(cd.get("text") or "").strip():
                                                        picked = str(cd.get("text")).strip()
                                                        break
                                            if not picked:
                                                for cd in cards:
                                                    if isinstance(cd, dict) and str(cd.get("text") or "").strip():
                                                        picked = str(cd.get("text")).strip()
                                                        break
                                            if picked:
                                                text_candidates.append(picked)
                                    except Exception:
                                        pass

                        if text_candidates:
                            pos_prompt = text_candidates[0]
                            if len(text_candidates) > 1:
                                neg_prompt = text_candidates[1]
                        if not wf_types and prompt_types:
                            wf_types = prompt_types
                except Exception:
                    pass
    except Exception:
        pass

    return (res, wf_name, model, loras, lora_items, steps, cfg, sampler, seed,
            pos_prompt, neg_prompt, wf_types, prefix)


def _scan_dir_images(base_dir, source_type="output", limit=0, meta_map=None, hist_map=None, skip_rels=None):
    if not base_dir or not os.path.isdir(base_dir):
        return [], False

    files = []
    for root, _, names in os.walk(base_dir):
        for name in names:
            ext = os.path.splitext(name)[1].lower()
            if ext not in _EXTS:
                continue
            full = os.path.join(root, name)
            try:
                mtime = os.path.getmtime(full)
                files.append((mtime, full, name))
            except Exception:
                continue

    files.sort(key=lambda x: x[0], reverse=True)
    if limit and limit > 0:
        files = files[:limit]

    if meta_map is None:
        meta_map = _load_meta()
    if hist_map is None:
        hist_map = _history_index()
    skip_rels = skip_rels or set()
    meta_dirty = False
    is_temp = (source_type == "temp")
    is_input = (source_type == "input")
    today_str = datetime.now().strftime("%Y-%m-%d")
    yesterday_str = datetime.fromtimestamp(time.time() - 86400).strftime("%Y-%m-%d")

    result = []
    for mtime, full, name in files:
        if is_input and not name.startswith("上游图_"):
            continue
        rel = os.path.relpath(full, base_dir).replace("\\", "/")
        if is_temp and rel in skip_rels:
            continue
        subfolder = os.path.dirname(rel)
        if subfolder == ".":
            subfolder = ""

        dt = datetime.fromtimestamp(mtime)
        day_str = dt.strftime("%Y-%m-%d")
        if day_str == today_str:
            group = "今天"
        elif day_str == yesterday_str:
            group = "昨天"
        else:
            group = "更早"

        ext = os.path.splitext(name)[1].lower()
        is_video = ext in _VIDEO_EXTS
        if is_video:
            res, wf_name, model, loras, lora_items, steps, cfg, sampler, seed, pos_prompt, neg_prompt, wf_types, prefix = _extract_video_info(full)
        else:
            res, wf_name, model, loras, lora_items, steps, cfg, sampler, seed, pos_prompt, neg_prompt, wf_types, prefix = _extract_png_info(full)

        # 真实耗时 & 补充指纹：优先执行记录（execution_start -> execution_success）
        hist = hist_map.get((subfolder, name)) or {}
        if not hist:
            for (_hs, _hn), _hv in hist_map.items():
                if _hn == name:
                    hist = _hv
                    break
        if not wf_types:
            hwf = hist.get("workflow_obj")
            if isinstance(hwf, dict):
                wf_types = _types_from_workflow(hwf)
        # 视频或无元数据图片：用 ComfyUI 执行记录 history.prompt 兜底补全信息
        if is_video and (not model and not pos_prompt and not steps and not seed):
            hpr = hist.get("prompt_obj")
            if isinstance(hpr, dict):
                h_res, _, h_model, h_loras, h_litems, h_steps, h_cfg, h_sampler, h_seed, h_pos, h_neg, h_types, _ = _parse_prompt_dict(hpr)
                res = res or h_res
                model = model or h_model
                if not loras and h_loras:
                    loras, lora_items = h_loras, h_litems
                steps = steps or h_steps
                cfg = cfg or h_cfg
                sampler = sampler or h_sampler
                seed = seed or h_seed
                pos_prompt = pos_prompt or h_pos
                neg_prompt = neg_prompt or h_neg
                if not wf_types and h_types:
                    wf_types = h_types

        # 工作流名取值顺序：PNG 自带名 → 文件名前缀（用户自己起的，最可靠）
        # → 节点指纹反查已保存工作流 → 目录名 → 文件名
        wf_source = ""
        if wf_name:
            wf_source = "tag"
        if not wf_name and prefix:
            wf_name = prefix
            wf_source = "prefix"
        if not wf_name and wf_types:
            m_name, m_score = _match_workflow(wf_types)
            if m_name:
                wf_name = m_name
                wf_source = "match"
        if not wf_name and subfolder:
            wf_name = subfolder.split("/")[0]
            wf_source = "folder"
        if not wf_name:
            stem = os.path.splitext(name)[0]
            stem = re.sub(r"[_\-]?\d{4,}$", "", stem)
            stem = re.sub(r"(?i)[_\-]?copy$", "", stem).strip("_- ")
            if len(stem) >= 2 and stem.lower() not in ("comfyui", "untitled"):
                wf_name = stem
                wf_source = "file"

        item_id = f"__temp__/{rel}" if is_temp else (f"__input__/{rel}" if is_input else rel)
        saved = meta_map.get(item_id, {}) if isinstance(meta_map.get(item_id), dict) else {}

        elapsed = hist.get("elapsed")
        if elapsed is None:
            elapsed = saved.get("elapsed", "")
        elif (not is_temp) and (not saved.get("elapsed")):
            # ComfyUI 的 history 只在内存里，重启就没。抓到真实耗时立刻固化到 meta，
            # 以后即使 history 清空也还留着（只补空值，不覆盖用户手填的）
            cur = meta_map.setdefault(item_id, {})
            cur["elapsed"] = elapsed
            meta_dirty = True

        url = f"/view?filename={quote(name)}&subfolder={quote(subfolder)}&type={source_type}"
        try:
            sz = os.path.getsize(full)
            mb = sz / (1024 * 1024)
            file_size = f"{mb:.1f}M" if mb >= 0.1 else f"{max(0.01, mb):.2f}M"
        except Exception:
            file_size = ""

        result.append({
            "id": item_id,
            "name": name,
            "subfolder": subfolder,
            "fullPath": full,
            "url": url,
            "media_type": "video" if is_video else "image",
            "unsaved": is_temp,
            "sourceType": source_type,
            "fileSize": file_size,
            "elapsed": "" if elapsed in (None, "") else elapsed,
            "time": dt.strftime("%Y-%m-%d %H:%M:%S"),
            "group": group,
            "wf": wf_name,
            "wfSource": wf_source,
            "res": res or "-",
            "model": model or "未解析",
            "loras": loras,
            "loraItems": lora_items,
            "steps": steps or "-",
            "cfg": cfg or "-",
            "sampler": sampler or "-",
            "seed": seed or "-",
            "prompt": pos_prompt,
            "negPrompt": neg_prompt,
            "tag": saved.get("tag", "待选"),
            "note": saved.get("note", ""),
            "grad": "linear-gradient(135deg,#252b3b,#161a24)",
        })
    return result, meta_dirty


def _scan_output_images(limit=0, include_temp=True):
    if folder_paths is None:
        return []
    meta_map = _load_meta()
    hist_map = _history_index()
    saved_temps = meta_map.get("__saved_temps__")
    skip_rels = set(saved_temps.keys()) if isinstance(saved_temps, dict) else set()

    temp_limit = 120 if (not limit or limit <= 0) else min(120, limit)
    input_limit = 150 if (not limit or limit <= 0) else min(150, limit)

    temp_list = []
    if include_temp:
        try:
            temp_dir = folder_paths.get_temp_directory()
            temp_list, _ = _scan_dir_images(
                temp_dir, source_type="temp", limit=temp_limit,
                meta_map=meta_map, hist_map=hist_map, skip_rels=skip_rels,
            )
        except Exception:
            temp_list = []

    out_dir = folder_paths.get_output_directory()
    out_list, meta_dirty = _scan_dir_images(
        out_dir, source_type="output", limit=limit,
        meta_map=meta_map, hist_map=hist_map,
    )
    input_list = []
    try:
        input_dir = folder_paths.get_input_directory()
        input_list, in_dirty = _scan_dir_images(
            input_dir, source_type="input", limit=input_limit,
            meta_map=meta_map, hist_map=hist_map,
        )
        if in_dirty:
            meta_dirty = True
    except Exception:
        input_list = []
    if meta_dirty:
        _save_meta(meta_map)
    # 历史遗留在 input/ 的上游图如果与 output/ 已有同 (res, seed) 或同名文件，自动去重只保留 output 那份
    out_names = {str(x.get("name") or "") for x in out_list}
    out_sigs = {
        (str(x.get("res") or ""), str(x.get("seed") or ""))
        for x in out_list
        if x.get("seed")
    }
    dedup_input = [
        x for x in input_list
        if str(x.get("name") or "") not in out_names
        and not (x.get("seed") and (str(x.get("res") or ""), str(x.get("seed") or "")) in out_sigs)
    ]
    merged = temp_list + dedup_input + out_list
    merged.sort(key=lambda x: str(x.get("time") or ""), reverse=True)
    return merged[:limit] if (limit and limit > 0) else merged


def register_image_routes():
    if PromptServer is None or web is None:
        return
    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/images/thumb")
    async def buchi_mgr_images_thumb(request):
        """按需返回 360px WebP 磁盘缓存缩略图，显著降低浏览器内存占用。"""
        filename = (request.query.get("filename") or "").strip()
        subfolder = (request.query.get("subfolder") or "").strip().replace("\\", "/")
        ftype = (request.query.get("type") or "output").strip().lower()
        try:
            w = int(request.query.get("w") or "360")
        except Exception:
            w = 360
        if not filename or "/" in filename or "\\" in filename or ".." in subfolder:
            return web.Response(status=400, text="bad params")
        if folder_paths is None:
            return web.Response(status=404, text="no folder_paths")
        if ftype == "temp":
            base_dir = folder_paths.get_temp_directory()
        elif ftype == "input":
            base_dir = folder_paths.get_input_directory()
        else:
            base_dir = folder_paths.get_output_directory()
        base_abs = os.path.abspath(base_dir)
        parts = [p for p in subfolder.split("/") if p] + [filename]
        full = os.path.abspath(os.path.join(base_abs, *parts))
        if not (full == base_abs or full.startswith(base_abs + os.sep)) or not os.path.isfile(full):
            return web.Response(status=404, text="not found")
        try:
            from . import thumb_cache
        except Exception:
            import thumb_cache  # type: ignore
        t_path, mime = await asyncio.to_thread(thumb_cache.get_or_build_webp, full, max_width=w)
        if t_path and os.path.isfile(t_path):
            return web.FileResponse(t_path, headers={"Content-Type": mime or "image/webp", "Cache-Control": "public, max-age=86400"})
        return web.FileResponse(full, headers={"Cache-Control": "public, max-age=3600"})

    @routes.get("/buchi_mgr/images/list")
    async def buchi_mgr_images_list(request):
        try:
            limit = int(request.query.get("limit", "0"))
        except Exception:
            limit = 0
        if limit < 0:
            limit = 0
        elif limit > 50000:
            limit = 50000
        images = _scan_output_images(limit=limit)
        return web.json_response({"ok": True, "images": images, "total": len(images)})

    @routes.post("/buchi_mgr/images/meta")
    async def buchi_mgr_images_meta(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)

        img_id = str(body.get("id", "")).strip()
        if not img_id:
            return web.json_response({"ok": False, "error": "missing id"}, status=400)

        meta = _load_meta()
        cur = meta.get(img_id, {})
        if "tag" in body:
            cur["tag"] = str(body["tag"])
        if "note" in body:
            cur["note"] = str(body["note"])
        if "elapsed" in body:
            cur["elapsed"] = body["elapsed"]
        meta[img_id] = cur
        ok = _save_meta(meta)
        return web.json_response({"ok": ok, "meta": cur})

    @routes.post("/buchi_mgr/images/save_to_output")
    async def buchi_mgr_save_to_output(request):
        if folder_paths is None:
            return web.json_response({"ok": False, "error": "folder_paths unavailable"}, status=500)
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)

        direct_path = str(body.get("path", "")).strip()
        filename = os.path.basename(str(body.get("filename", "")).strip())
        subfolder = str(body.get("subfolder", "")).strip().strip("/\\")
        src_type = str(body.get("type", "temp")).strip().lower()

        src_path = ""
        if direct_path and os.path.isfile(direct_path):
            src_path = os.path.normpath(direct_path)
            if not filename:
                filename = os.path.basename(src_path)
        else:
            if not filename:
                return web.json_response({"ok": False, "error": "missing filename"}, status=400)
            if src_type == "input":
                base_dir = folder_paths.get_input_directory()
            elif src_type == "output":
                base_dir = folder_paths.get_output_directory()
            else:
                base_dir = folder_paths.get_temp_directory()
            candidate = os.path.normpath(os.path.join(base_dir, subfolder, filename)) if subfolder else os.path.normpath(os.path.join(base_dir, filename))
            if candidate.startswith(os.path.normpath(base_dir)) and os.path.isfile(candidate):
                src_path = candidate

        if not src_path or not os.path.isfile(src_path):
            return web.json_response({"ok": False, "error": "source file not found"}, status=404)

        out_dir = folder_paths.get_output_directory()
        os.makedirs(out_dir, exist_ok=True)
        stem, ext = os.path.splitext(filename)
        dst_path = os.path.join(out_dir, filename)
        n = 1
        while os.path.exists(dst_path):
            dst_path = os.path.join(out_dir, f"{stem}-{n}{ext}")
            n += 1

        try:
            if Image is not None and ext.lower() == ".png":
                from PIL.PngImagePlugin import PngInfo
                with Image.open(src_path) as im:
                    pnginfo = PngInfo()
                    info = im.info or {}
                    for k, v in info.items():
                        if isinstance(v, str):
                            pnginfo.add_text(str(k), v)
                    if "workflow" not in info and body.get("workflow") is not None:
                        pnginfo.add_text("workflow", json.dumps(body["workflow"], ensure_ascii=False))
                    im.save(dst_path, pnginfo=pnginfo)
            else:
                import shutil
                shutil.copy2(src_path, dst_path)
            if src_type == "temp":
                try:
                    temp_dir = folder_paths.get_temp_directory()
                    if temp_dir and os.path.normpath(src_path).startswith(os.path.normpath(temp_dir)):
                        rel_temp = os.path.relpath(src_path, temp_dir).replace("\\", "/")
                        meta_map = _load_meta()
                        st = meta_map.setdefault("__saved_temps__", {})
                        if isinstance(st, dict):
                            st[rel_temp] = os.path.basename(dst_path)
                            _save_meta(meta_map)
                except Exception:
                    pass
            return web.json_response({"ok": True, "filename": os.path.basename(dst_path)})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/images/export_zip")
    async def export_images_zip(request):
        import io
        import zipfile
        try:
            body = await request.json()
            items = body.get("items") or []
            if not isinstance(items, list) or not items:
                return web.json_response({"ok": False, "error": "empty items"}, status=400)
            out_dir = os.path.normpath(folder_paths.get_output_directory())
            temp_dir = os.path.normpath(folder_paths.get_temp_directory())
            buf = io.BytesIO()
            used_names = set()
            added = 0
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    unsaved = bool(it.get("unsaved"))
                    rel = str(it.get("rel_path") or it.get("name") or "").replace("\\", "/").lstrip("/")
                    if unsaved:
                        sub = str(it.get("tempSubfolder") or "").replace("\\", "/").strip("/")
                        fname = os.path.basename(str(it.get("name") or rel))
                        base_dir = temp_dir
                        cand = os.path.normpath(os.path.join(base_dir, sub, fname) if sub else os.path.join(base_dir, fname))
                    else:
                        base_dir = out_dir
                        cand = os.path.normpath(os.path.join(base_dir, rel))
                    if not cand.startswith(base_dir) or not os.path.isfile(cand):
                        continue
                    arc = os.path.basename(cand)
                    if arc in used_names:
                        stem, ext = os.path.splitext(arc)
                        idx = 2
                        while f"{stem}_{idx}{ext}" in used_names:
                            idx += 1
                        arc = f"{stem}_{idx}{ext}"
                    used_names.add(arc)
                    zf.write(cand, arcname=arc)
                    added += 1
            if added == 0:
                return web.json_response({"ok": False, "error": "no valid files found"}, status=404)
            return web.Response(
                body=buf.getvalue(),
                content_type="application/zip",
                headers={"Content-Disposition": 'attachment; filename="buchi_images.zip"'},
            )
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @PromptServer.instance.routes.post("/buchi_mgr/images/copy_clipboard")
    async def buchi_mgr_copy_clipboard(request):
        try:
            body = await request.json()
            items = body.get("items") or []
            if not isinstance(items, list) or not items:
                return web.json_response({"ok": False, "error": "items required"}, status=400)
            out_dir = os.path.normpath(folder_paths.get_output_directory())
            temp_dir = os.path.normpath(folder_paths.get_temp_directory())
            paths = []
            for it in items:
                if not isinstance(it, dict):
                    continue
                unsaved = bool(it.get("unsaved"))
                rel = str(it.get("rel_path") or it.get("name") or "").replace("\\", "/").lstrip("/")
                if unsaved:
                    sub = str(it.get("tempSubfolder") or "").replace("\\", "/").strip("/")
                    fname = os.path.basename(str(it.get("name") or rel))
                    base_dir = temp_dir
                    cand = os.path.normpath(os.path.join(base_dir, sub, fname) if sub else os.path.join(base_dir, fname))
                else:
                    base_dir = out_dir
                    cand = os.path.normpath(os.path.join(base_dir, rel))
                if cand.startswith(base_dir) and os.path.isfile(cand):
                    paths.append(cand)
            if not paths:
                return web.json_response({"ok": False, "error": "no valid files found"}, status=404)
            import subprocess, sys
            if sys.platform == "win32":
                ps_list = ",".join("'" + p.replace("'", "''") + "'" for p in paths)
                ps_cmd = f"Set-Clipboard -Path @({ps_list})"
                subprocess.run(
                    ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd],
                    check=True,
                    capture_output=True,
                    timeout=10,
                )
                return web.json_response({"ok": True, "count": len(paths)})
            return web.json_response({"ok": False, "error": "unsupported platform"}, status=400)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @PromptServer.instance.routes.post("/buchi_mgr/resource/set_cover")
    async def buchi_mgr_set_resource_cover(request):
        try:
            import shutil, folder_paths
            body = await request.json()
            kind = str(body.get("kind") or "").strip().lower()
            rel = str(body.get("rel") or "").replace("\\", "/").lstrip("/")
            name = str(body.get("name") or "").strip()
            image_rel = str(body.get("image_rel") or "").replace("\\", "/").lstrip("/")
            if kind not in ("lora", "model") or not image_rel:
                return web.json_response({"ok": False, "error": "参数不完整"}, status=400)
            out_dir = os.path.normpath(folder_paths.get_output_directory())
            src_img = os.path.normpath(os.path.join(out_dir, image_rel))
            if not src_img.startswith(out_dir) or not os.path.isfile(src_img):
                return web.json_response({"ok": False, "error": "源图片不存在"}, status=404)

            search_roots = []
            if kind == "lora":
                search_roots = list(folder_paths.get_folder_paths("loras") or [])
            else:
                for k in ("diffusion_models", "unet", "checkpoints"):
                    try:
                        search_roots.extend(folder_paths.get_folder_paths(k) or [])
                    except Exception:
                        pass
                models_root = getattr(folder_paths, "models_dir", "")
                if models_root and os.path.isdir(models_root):
                    search_roots.append(models_root)

            target_file = ""
            # 1) 优先按 rel 精确查找
            if rel:
                for root in search_roots:
                    r_norm = os.path.normpath(root)
                    cand = os.path.normpath(os.path.join(r_norm, rel))
                    if cand.startswith(r_norm) and os.path.isfile(cand):
                        target_file = cand
                        break
            # 2) 按文件名模糊匹配
            if not target_file:
                target_stem = os.path.splitext(os.path.basename(rel or name))[0].lower()
                for root in search_roots:
                    if not os.path.isdir(root):
                        continue
                    for dirpath, _, filenames in os.walk(root):
                        for fn in filenames:
                            if os.path.splitext(fn)[0].lower() == target_stem and fn.lower().endswith((".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf")):
                                target_file = os.path.join(dirpath, fn)
                                break
                        if target_file:
                            break
                    if target_file:
                        break
            if not target_file:
                return web.json_response({"ok": False, "error": f"未在本地找到该{'LoRA' if kind == 'lora' else '模型'}文件"}, status=404)

            stem_path = os.path.splitext(target_file)[0]
            ext = os.path.splitext(src_img)[1].lower() or ".png"
            if ext not in (".png", ".jpg", ".jpeg", ".webp"):
                ext = ".png"
            dst_cover = f"{stem_path}.user{ext}"
            # 清理同名的旧用户实测封面，保留 C站/官方 .preview.* 不覆盖
            for old_suf in (".user.png", ".user.jpg", ".user.jpeg", ".user.webp"):
                old_p = stem_path + old_suf
                if os.path.normcase(old_p) != os.path.normcase(dst_cover) and os.path.isfile(old_p):
                    try:
                        os.remove(old_p)
                    except Exception:
                        pass
            shutil.copy2(src_img, dst_cover)
            return web.json_response({"ok": True, "cover": dst_cover, "slot": "user"})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
