# -*- coding: utf-8 -*-
"""工作流全感知引擎（Workflow-Aware Context Inspector）。

从 ComfyUI 隐藏输入 `PROMPT`（API 执行图）或前端 `app.graph.serialize()`（UI 图）中，
0ms 零显存开销地自动提取当前画布上下文：
1. 底模家族（复用 registries/model_families.json，兼容原生与 Buchi 智能路由/加载节点）
2. 管线类型（t2i / i2i / edit / t2v / i2v / flf2v / unknown）
3. 已启用的 LoRA 清单 + 自动读取本地 `.civitai.info` / `lora_notes.json` 触发词
4. 稳定语义指纹（供 IS_CHANGED 使用，仅在底模/管线/LoRA 变化时触发重跑）
"""
import hashlib
import json
import os
import re

from . import app_context

try:
    import folder_paths  # ComfyUI 运行环境内可用
except Exception:
    folder_paths = None

_REGISTRY_CACHE = {"mtime": 0.0, "data": {}}
_DIALECT_CACHE = {"mtime": 0.0, "data": {}}
_LORA_NOTES_CACHE = {"mtime": 0.0, "path": "", "data": {}}
_CIVITAI_TRIGGER_CACHE = {}  # abs_path -> (mtime, [triggers], note)

_MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".gguf", ".bin", ".sft")
_LORA_EXTS = (".safetensors", ".pt", ".ckpt", ".bin")

# 管线中文标签
PIPELINE_LABELS = {
    "t2i": "文生图 (T2I)",
    "i2i": "图生图/重绘 (I2I)",
    "edit": "指令改图 (Edit)",
    "t2v": "文生视频 (T2V)",
    "i2v": "图生视频 (I2V)",
    "flf2v": "首尾帧视频 (FLF2V)",
    "unknown": "通用文本/独立运行",
}

# 节点类型关键词信号
_FLF2V_HINTS = ("firstlastframe", "flf2v", "startend", "first_last", "h3_fl2va", "fl2va")
_I2V_NODE_HINTS = (
    "imagetovideo", "imgtovideo", "img2vid", "i2v", "wanimagetovideo",
    "ltxvimgtovideo", "ltxvaddguide", "hunyuanimagetovideo", "cogvideoximagetovideo",
)
_VIDEO_NODE_HINTS = (
    "latentvideo", "videosampler", "videocombine", "savevideo", "createvideo",
    "wanvideo", "ltxv", "hunyuanvideo", "minimaxh3", "h3concatav", "mochi", "cogvideo",
)
_EDIT_NODE_HINTS = (
    "qwenimageedit", "textencodeqwenimageedit", "fluxkontext", "referencelatent",
    "kontext", "imageedit", "inpaintmodelconditioning", "vaeencodeforinpaint",
    "krea2edit", "krea2anypaint", "anypaint", "edittextencode",
)
_UPSCALER_MODEL_HINTS = (
    "seedvr2", "relayvsr", "esrgan", "ultrasharp", "imagesr", "kandinsky-imagesr",
    "realesrgan", "swinir", "bsrgan", "4x-", "2x-", "upscal",
)
_I2I_NODE_HINTS = (
    "vaeencode", "setlatentnoisemask", "controlnetapply", "ipadapter",
)
_EMPTY_IMAGE_LATENT_HINTS = (
    "emptylatentimage", "emptysd3latentimage", "emptyflux2latentimage",
    "emptychromaradiancelatentimage",
)
_MODEL_LOADER_HINTS = (
    "checkpointloader", "unetloader", "diffusionmodelloader", "modelloader",
    "wanvideomodelloader", "ltxvloader", "h3smartmodelloader", "h3smartrouter",
)
_LORA_LOADER_HINTS = (
    "loraloader", "power lora loader", "lorastack", "h3smartloraloader",
)
_CLIP_LOADER_HINTS = (
    "cliploader", "dualcliploader", "triplecliploader", "quadruplecliploader",
    "dualloader", "textencoderloader",
)


def _load_json_safe(path):
    try:
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        pass
    return {}


def load_families_registry():
    user_path = os.path.join(app_context.REGISTRIES_DIR, "model_families.json")
    builtin_path = os.path.join(app_context.PLUGIN_ROOT, "registries", "model_families.json")
    mt = 0.0
    for p in (user_path, builtin_path):
        try:
            mt += os.path.getmtime(p)
        except OSError:
            pass
    if mt != _REGISTRY_CACHE["mtime"] or not _REGISTRY_CACHE["data"]:
        builtin = _load_json_safe(builtin_path)
        user = _load_json_safe(user_path) if os.path.abspath(user_path) != os.path.abspath(builtin_path) else {}
        if not user:
            merged = builtin
        else:
            # 用户注册表优先，但自动补齐新版内置新增的家族（如 flux_kontext / qwen_image_edit）
            merged = dict(builtin)
            merged.update(user)
            u_fams = list(user.get("families") or [])
            u_ids = {f.get("id") for f in u_fams if isinstance(f, dict)}
            # 清理历史老注册表中 sdxl_turbo 的裸 "turbo" 误伤（会抢走 krea2_turbo / wan_turbo）
            for uf in u_fams:
                if isinstance(uf, dict) and uf.get("id") == "sdxl_turbo":
                    uf["filename_hints"] = [h for h in (uf.get("filename_hints") or []) if str(h).lower() != "turbo"]
            for bf in builtin.get("families") or []:
                if isinstance(bf, dict) and bf.get("id") not in u_ids:
                    u_fams.insert(0, bf)
            merged["families"] = u_fams
            kn = dict(builtin.get("known_nodes") or {})
            kn.update(user.get("known_nodes") or {})
            merged["known_nodes"] = kn
        _REGISTRY_CACHE["data"] = merged
        _REGISTRY_CACHE["mtime"] = mt
    return _REGISTRY_CACHE["data"] or {}


def load_dialects_registry():
    user_path = os.path.join(app_context.REGISTRIES_DIR, "model_dialects.json")
    builtin_path = os.path.join(app_context.PLUGIN_ROOT, "registries", "model_dialects.json")
    mt = 0.0
    for p in (user_path, builtin_path):
        try:
            mt += os.path.getmtime(p)
        except OSError:
            pass
    if mt != _DIALECT_CACHE["mtime"] or not _DIALECT_CACHE["data"]:
        builtin = (_load_json_safe(builtin_path).get("dialects") or {})
        user = (_load_json_safe(user_path).get("dialects") or {}) if os.path.abspath(user_path) != os.path.abspath(builtin_path) else {}
        merged = dict(builtin)
        merged.update(user)
        _DIALECT_CACHE["data"] = merged
        _DIALECT_CACHE["mtime"] = mt
    return _DIALECT_CACHE["data"] or {}


def get_dialect(family_id):
    if not family_id:
        return None
    return load_dialects_registry().get(family_id)


def _is_model_file(val):
    return isinstance(val, str) and val.strip().lower().endswith(_MODEL_EXTS)


def _is_lora_file(val):
    return isinstance(val, str) and val.strip().lower().endswith(_LORA_EXTS)


def _norm_key(name):
    base = os.path.basename(str(name or "").replace("\\", "/").strip())
    stem, _ = os.path.splitext(base)
    return stem.lower()


def _find_comfy_root():
    # custom_nodes/ComfyUI-Toolkit-Buchi/skill总监/core/workflow_inspector.py -> 上溯5层到 ComfyUI
    here = os.path.abspath(__file__)
    cand = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(here)))))
    if os.path.isdir(os.path.join(cand, "models")):
        return cand
    if folder_paths is not None:
        try:
            return getattr(folder_paths, "base_path", cand)
        except Exception:
            pass
    return cand


def _load_lora_notes_db():
    root = _find_comfy_root()
    candidates = [
        os.path.join(root, "lora_notes.json"),
        os.path.join(root, "user", "buchi", "lora_notes.json"),
    ]
    for p in candidates:
        if os.path.isfile(p):
            try:
                mt = os.path.getmtime(p)
                if p != _LORA_NOTES_CACHE["path"] or mt != _LORA_NOTES_CACHE["mtime"]:
                    with open(p, "r", encoding="utf-8") as f:
                        raw = json.load(f)
                    entries = raw.get("loras") if isinstance(raw, dict) and isinstance(raw.get("loras"), dict) else raw
                    idx = {}
                    if isinstance(entries, dict):
                        for k, v in entries.items():
                            if isinstance(v, dict):
                                idx[_norm_key(k)] = v
                    _LORA_NOTES_CACHE.update({"mtime": mt, "path": p, "data": idx})
                return _LORA_NOTES_CACHE["data"]
            except (OSError, ValueError):
                pass
    return {}


def _resolve_lora_abs_path(lora_name):
    if not lora_name or str(lora_name).strip().lower() in ("none", ""):
        return None
    if folder_paths is not None:
        try:
            p = folder_paths.get_full_path("loras", lora_name)
            if p and os.path.isfile(p):
                return p
        except Exception:
            pass
    root = _find_comfy_root()
    direct = os.path.join(root, "models", "loras", lora_name)
    if os.path.isfile(direct):
        return direct
    # 按 basename 在 models/loras 里轻搜索（只找第一条）
    target_base = os.path.basename(str(lora_name).replace("\\", "/")).lower()
    loras_dir = os.path.join(root, "models", "loras")
    if os.path.isdir(loras_dir):
        for dirpath, _, filenames in os.walk(loras_dir):
            for fn in filenames:
                if fn.lower() == target_base:
                    return os.path.join(dirpath, fn)
    return None


def lookup_lora_triggers(lora_name, manual_trigger=""):
    """按优先级读取 LoRA 触发词：节点手填 > lora_notes.json > 同目录 .civitai.info。
    返回 (triggers_list, short_note)。"""
    triggers = []
    note = ""

    def _add_raw(raw):
        if isinstance(raw, list):
            for item in raw:
                _add_raw(item)
        elif isinstance(raw, str):
            for part in re.split(r"[,，;\n]+", raw):
                t = part.strip()
                if t and t.lower() not in ("none", "n/a", "无") and t not in triggers:
                    triggers.append(t)

    if manual_trigger:
        _add_raw(manual_trigger)

    # 1. Buchi lora_notes.json
    notes_db = _load_lora_notes_db()
    rec = notes_db.get(_norm_key(lora_name))
    if isinstance(rec, dict):
        if not triggers:
            _add_raw(rec.get("trigger") or rec.get("triggers") or rec.get("trigger_words") or "")
        note = str(rec.get("notes") or rec.get("note") or rec.get("summary") or "").strip()

    # 2. 同目录 .civitai.info
    abs_path = _resolve_lora_abs_path(lora_name)
    if abs_path:
        stem, _ = os.path.splitext(abs_path)
        info_path = stem + ".civitai.info"
        if os.path.isfile(info_path):
            try:
                mt = os.path.getmtime(info_path)
                cached = _CIVITAI_TRIGGER_CACHE.get(info_path)
                if cached and cached[0] == mt:
                    c_trigs, c_note = cached[1], cached[2]
                else:
                    with open(info_path, "r", encoding="utf-8", errors="replace") as f:
                        info = json.load(f)
                    c_trigs = info.get("trainedWords") or []
                    if isinstance(c_trigs, str):
                        c_trigs = [c_trigs]
                    c_note = str(info.get("buchi_note") or info.get("description_zh") or "").strip()
                    if len(c_note) > 80:
                        c_note = c_note[:80] + "…"
                    _CIVITAI_TRIGGER_CACHE[info_path] = (mt, c_trigs, c_note)
                if not triggers:
                    _add_raw(c_trigs)
                if not note and c_note:
                    note = c_note
            except (OSError, ValueError):
                pass

    if len(note) > 80:
        note = note[:80] + "…"
    return triggers[:8], note


def _extract_from_api_prompt(prompt_dict, self_unique_id=None):
    """从 ComfyUI 执行时的 API PROMPT 字典抽取规范化节点与连线信息。"""
    nodes = []
    # 记录每个节点被哪些下游节点消费，用于排除"只连给 Skill总监 自己的 LoadImage"
    consumers = {}  # src_id -> list of (dst_id, dst_class_type, input_name)

    for nid, nd in (prompt_dict or {}).items():
        if not isinstance(nd, dict):
            continue
        ctype = str(nd.get("class_type") or "")
        inputs = nd.get("inputs") if isinstance(nd.get("inputs"), dict) else {}
        for in_name, val in inputs.items():
            if isinstance(val, list) and len(val) == 2:
                src_id = str(val[0])
                consumers.setdefault(src_id, []).append((str(nid), ctype, str(in_name)))
        nodes.append({
            "id": str(nid),
            "type": ctype,
            "inputs": inputs,
            "widgets": [],
        })
    return nodes, consumers


def _extract_from_ui_workflow(workflow_dict, self_unique_id=None):
    """从前端 app.graph.serialize() 抽取规范化节点（过滤 muted=2 / bypassed=4，并递归展开活跃 Subgraph）。"""
    nodes = []
    consumers = {}

    # 收集 ComfyUI Subgraph 定义（UUID -> subgraph dict）
    subgraph_map = {}
    defs = (workflow_dict or {}).get("definitions")
    if isinstance(defs, dict):
        for sg in defs.get("subgraphs") or []:
            if isinstance(sg, dict) and sg.get("id"):
                subgraph_map[str(sg["id"])] = sg

    def _walk_graph(graph_obj, id_prefix="", depth=0):
        if depth > 4 or not isinstance(graph_obj, dict):
            return
        link_map = {}
        for lk in graph_obj.get("links") or []:
            if isinstance(lk, list) and len(lk) >= 4:
                link_map[lk[0]] = f"{id_prefix}{lk[1]}"
            elif isinstance(lk, dict) and "id" in lk and "origin_id" in lk:
                link_map[lk["id"]] = f"{id_prefix}{lk['origin_id']}"

        for n in graph_obj.get("nodes") or []:
            if not isinstance(n, dict):
                continue
            mode = n.get("mode", 0)
            if mode in (2, 4):  # 2=Never(muted), 4=Bypass
                continue
            nid = f"{id_prefix}{n.get('id', '')}"
            ctype = str(n.get("type") or "")

            # 如果此活跃节点是一个 Subgraph 引用，递归展开该子图
            if ctype in subgraph_map:
                _walk_graph(subgraph_map[ctype], id_prefix=f"{nid}::", depth=depth + 1)
                # 同时保留外层连线以便检测输入图是否流向该子图
                for inp in (n.get("inputs") or []):
                    if isinstance(inp, dict) and inp.get("link") in link_map:
                        consumers.setdefault(link_map[inp["link"]], []).append(
                            (nid, f"subgraph:{subgraph_map[ctype].get('name', ctype)}", str(inp.get("name") or ""))
                        )
                continue

            wvals = n.get("widgets_values")
            widgets = wvals if isinstance(wvals, list) else (list(wvals.values()) if isinstance(wvals, dict) else [])
            inputs_dict = {}
            if isinstance(wvals, dict):
                inputs_dict.update(wvals)
            for inp in (n.get("inputs") or []):
                if not isinstance(inp, dict):
                    continue
                lid = inp.get("link")
                if lid is not None and lid in link_map:
                    src_id = link_map[lid]
                    in_name = str(inp.get("name") or "")
                    consumers.setdefault(src_id, []).append((nid, ctype, in_name))
                    inputs_dict[in_name] = [src_id, 0]
            named = n.get("named_widgets")
            if isinstance(named, dict):
                inputs_dict.update(named)
            nodes.append({
                "id": nid,
                "type": ctype,
                "inputs": inputs_dict,
                "widgets": widgets,
            })

    _walk_graph(workflow_dict, id_prefix="", depth=0)
    return nodes, consumers


def _extract_buchi_smart_router(inputs, widgets=None):
    """从 H3SmartRouter 的 inputs 或纯 widgets_values 精准提取当前启用槽位的模型和 LoRA。"""
    models = []
    loras = []
    # 1. 优先按命名字段（API PROMPT / 前端 named_widgets）
    active_slots = []
    for k, v in (inputs or {}).items():
        m = re.match(r"^func_on_(\d+)$", k)
        if m and v is True:
            active_slots.append(int(m.group(1)))
    if active_slots:
        for s in active_slots:
            mname = inputs.get(f"model_name_{s}")
            if _is_model_file(mname) and str(mname).strip().lower() != "none":
                models.append(str(mname).strip())
            for j in range(1, 20):
                on_v = inputs.get(f"func_{s}_lora_on_{j}", inputs.get(f"lora_on_{s}_{j}", True))
                lname = inputs.get(f"func_{s}_lora_name_{j}", inputs.get(f"lora_name_{s}_{j}"))
                lwt = inputs.get(f"func_{s}_lora_weight_{j}", inputs.get(f"lora_weight_{s}_{j}", 1.0))
                ltrig = inputs.get(f"func_{s}_lora_trigger_{j}", inputs.get(f"lora_trigger_{s}_{j}", ""))
                if on_v and _is_lora_file(lname) and str(lname).strip().lower() != "none":
                    loras.append({
                        "name": str(lname).strip(),
                        "weight": lwt if isinstance(lwt, (int, float)) else 1.0,
                        "manual_trigger": str(ltrig or "").strip(),
                    })
        return models, loras

    # 2. 兜底解析 UI JSON 纯数组 widgets_values（兼容 316/626 每槽31格 与 216/246/426 每槽21格）
    if isinstance(widgets, list) and len(widgets) >= 21:
        total = len(widgets)
        if total in (316, 626) or (total - 6) % 31 == 0:
            stride, max_l = 31, 5
        elif total in (216, 246, 426) or (total - 6) % 21 == 0:
            stride, max_l = 21, 3
        else:
            stride, max_l = 31, 5
        max_slots = min(20, max(1, (total - 6) // stride))
        for s in range(max_slots):
            base = s * stride
            if base + 5 > total:
                break
            if widgets[base] is not True:
                continue
            mname = widgets[base + 2]
            if _is_model_file(mname) and str(mname).strip().lower() != "none":
                models.append(str(mname).strip())
            lcount = widgets[base + 4]
            limit = int(lcount) if isinstance(lcount, (int, float)) and lcount >= 0 else max_l
            for j in range(min(limit, max_l)):
                lb = base + 5 + j * 5
                if lb + 4 >= total:
                    break
                lname, lwt, lon, ltrig = widgets[lb], widgets[lb + 1], widgets[lb + 2], widgets[lb + 3]
                if lon and _is_lora_file(lname) and str(lname).strip().lower() != "none":
                    loras.append({
                        "name": str(lname).strip(),
                        "weight": lwt if isinstance(lwt, (int, float)) else 1.0,
                        "manual_trigger": str(ltrig or "").strip(),
                    })
    return models, loras


def _extract_buchi_smart_lora(inputs, widgets=None):
    """从 H3SmartLoRALoader 提取开启的 LoRA 与手填触发词（兼容 named inputs 与纯 widgets_values）。"""
    loras = []
    has_named = any(k.startswith("lora_name_") for k in (inputs or {}))
    if has_named:
        count = inputs.get("lora_count")
        limit = int(count) if isinstance(count, (int, float)) and count > 0 else 20
        for i in range(1, min(limit, 30) + 1):
            enabled = inputs.get(f"enable_lora_{i}", True)
            lname = inputs.get(f"lora_name_{i}")
            if not enabled or not _is_lora_file(lname) or str(lname).strip().lower() == "none":
                continue
            wt = inputs.get(f"strength_model_{i}", 1.0)
            if isinstance(wt, (int, float)) and float(wt) == 0.0:
                continue
            trig = inputs.get(f"manual_trigger_{i}", "")
            loras.append({
                "name": str(lname).strip(),
                "weight": wt if isinstance(wt, (int, float)) else 1.0,
                "manual_trigger": str(trig or "").strip(),
            })
        return loras

    # 纯 widgets_values：[lora_count, order_1, lora_name_1, strength_1, enable_1, trigger_1, note_1, ...]
    if isinstance(widgets, list) and len(widgets) >= 7:
        count = widgets[0] if isinstance(widgets[0], (int, float)) and widgets[0] > 0 else 20
        limit = min(int(count), (len(widgets) - 1) // 6)
        for i in range(limit):
            b = 1 + i * 6
            lname = widgets[b + 1]
            wt = widgets[b + 2]
            enabled = widgets[b + 3]
            trig = widgets[b + 4]
            if not enabled or not _is_lora_file(lname) or str(lname).strip().lower() == "none":
                continue
            if isinstance(wt, (int, float)) and float(wt) == 0.0:
                continue
            loras.append({
                "name": str(lname).strip(),
                "weight": wt if isinstance(wt, (int, float)) else 1.0,
                "manual_trigger": str(trig or "").strip(),
            })
    return loras


def _extract_buchi_smart_model(inputs, widgets=None):
    """从 H3SmartModelLoader 提取当前启用的主模型（兼容 named inputs 与纯 widgets_values）。"""
    models = []
    has_named = any(re.match(r"^model_name_\d+$", k) for k in (inputs or {}))
    if has_named:
        for k, v in inputs.items():
            m = re.match(r"^model_name_(\d+)$", k)
            if m and _is_model_file(v) and str(v).strip().lower() != "none":
                idx = m.group(1)
                en_key = f"enable_model_{idx}"
                if en_key in inputs and not inputs[en_key]:
                    continue
                models.append(str(v).strip())
        return models

    # 纯 widgets_values：[count, model_1, enable_1, note_1, model_2, enable_2, note_2, ...]
    if isinstance(widgets, list) and len(widgets) >= 4:
        count = widgets[0] if isinstance(widgets[0], (int, float)) and widgets[0] > 0 else 20
        limit = min(int(count), (len(widgets) - 1) // 3)
        for i in range(limit):
            b = 1 + i * 3
            mname = widgets[b]
            enabled = widgets[b + 1]
            if enabled and _is_model_file(mname) and str(mname).strip().lower() != "none":
                models.append(str(mname).strip())
    return models


def _match_family(model_files, clip_files, node_types, reg):
    """按优先级识别底模家族：本地规则 > 模型文件名 > 伴生节点 > CLIP+Latent 组合。"""
    families = reg.get("families") or []
    local_rules = ((reg.get("local_rules") or {}).get("families") or {})
    fam_map = {f.get("id"): f for f in families if isinstance(f, dict) and f.get("id")}

    # 1. 本地规则 + 模型文件名（最长 hint 优先，保证 qwen_image_edit / flux_kontext / krea2 胜过泛名）
    best = None  # (score, hint_len, fam, evidence)
    for mf in model_files:
        low = mf.lower()
        for kw, fid in local_rules.items():
            if kw.lower() in low and fid in fam_map:
                cand = (100, len(kw), fam_map[fid], f"本地规则命中「{kw}」")
                if best is None or (cand[0], cand[1]) > (best[0], best[1]):
                    best = cand
        for fam in families:
            for hint in fam.get("filename_hints") or []:
                hl = hint.lower()
                if hl and hl in low:
                    cand = (80, len(hl), fam, f"主模型含「{hint}」")
                    if best is None or (cand[0], cand[1]) > (best[0], best[1]):
                        best = cand

    # 2. 专属伴生节点加权/纠偏（例如主模型是 qwen_image.safetensors 但画布接了 TextEncodeQwenImageEdit → 升级为 qwen_image_edit）
    node_types_low = {t.lower() for t in node_types}
    comp_best = None
    for fam in families:
        for cn in fam.get("companion_nodes") or []:
            cnl = cn.lower()
            if any(cnl in nt for nt in node_types_low):
                # 专用 edit/kontext/video 节点优先级极高
                prio = 95 if fam.get("id") in ("qwen_image_edit", "flux_kontext", "wan", "ltx", "minimax_h3") else 60
                cand = (prio, len(cnl), fam, f"画布含专属节点 {cn}")
                if comp_best is None or (cand[0], cand[1]) > (comp_best[0], comp_best[1]):
                    comp_best = cand

    if comp_best and (best is None or comp_best[0] > best[0]):
        best = comp_best

    # 3. CLIP 编码器签名兜底
    if best is None and clip_files:
        clip_blob = " ".join(c.lower() for c in clip_files)
        for fam in families:
            for sig in fam.get("clip_signatures") or []:
                if sig and all(s.lower() in clip_blob for s in sig):
                    best = (40, len(sig), fam, f"文本编码器匹配 {'+'.join(sig)}")
                    break
            if best:
                break

    if best:
        fam = best[2]
        return {
            "family_id": fam.get("id", ""),
            "family_name": fam.get("display_name", fam.get("id", "")),
            "category": fam.get("category", "image"),
            "confidence": "high" if best[0] >= 80 else "medium",
            "evidence": best[3],
        }
    return {
        "family_id": "",
        "family_name": "未识别",
        "category": "unknown",
        "confidence": "none",
        "evidence": "",
    }


def _detect_pipeline(nodes, consumers, fam_info, model_files, self_unique_id=None):
    """综合底模类别、节点拓扑与文件名判断管线类型：t2i / i2i / edit / t2v / i2v / flf2v / unknown。"""
    types_low = [n["type"].lower() for n in nodes]
    models_low = " ".join(m.lower() for m in model_files)

    has_video_family = fam_info.get("category") == "video"
    has_video_node = any(any(h in t for h in _VIDEO_NODE_HINTS) for t in types_low)
    is_video = has_video_family or has_video_node

    # 检查是否存在向“非 Skill总监 自身”下游输送图片的 LoadImage / 批量图节点
    has_workflow_image_input = False
    for n in nodes:
        tl = n["type"].lower()
        if any(k in tl for k in ("loadimage", "loadvideo", "txtbuchiimagebatch")):
            outs = consumers.get(n["id"]) or []
            if not outs:
                continue
            for dst_id, dst_type, _ in outs:
                if self_unique_id and str(dst_id) == str(self_unique_id):
                    continue
                dtl = dst_type.lower()
                if any(s in dtl for s in ("skill总监", "skilldirector", "previewimage", "saveimage", "comparer")):
                    continue
                has_workflow_image_input = True
                break

    # 1. 视频管线细分：先看 MiniMaxH3Director 明文模式 > ReferenceToVideo > FLF2V > I2V > T2V
    if is_video:
        for n in nodes:
            if n["type"].lower() == "minimaxh3director":
                mode_val = (n.get("inputs") or {}).get("mode")
                if not mode_val and n.get("widgets"):
                    mode_val = n["widgets"][0]
                ms = str(mode_val or "").lower().strip()
                if ms.startswith("fl2v") or ms.startswith("flf2v") or "首尾帧" in ms:
                    return "flf2v"
                if ms.startswith("i2v") or ms.startswith("r2v") or ms.startswith("ref2v") or "图生视频" in ms or "参考" in ms:
                    return "i2v"
                if ms.startswith("t2v") or "文生视频" in ms:
                    return "t2v"

        if any("referencetovideo" in t or "ref2v" in t for t in types_low):
            return "i2v"
        if any(any(h in t for h in _FLF2V_HINTS) for t in types_low) or any(h in models_low for h in ("flf2v", "fl2va")):
            if has_workflow_image_input or any("firstlast" in t or "flf2v" in t for t in types_low):
                return "flf2v"
        if any(any(h in t for h in _I2V_NODE_HINTS) for t in types_low) or "i2v" in models_low:
            return "i2v"
        if has_workflow_image_input:
            return "i2v"
        return "t2v"

    # 2. 图像管线细分：Edit > I2I > T2I
    if fam_info.get("family_id") in ("qwen_image_edit", "flux_kontext"):
        return "edit"
    if any(any(h in t for h in _EDIT_NODE_HINTS) for t in types_low):
        return "edit"
    # Qwen 2.1 编码器在挂有工作流图像输入时为改图/编辑管线
    if has_workflow_image_input and any("textencodeqwenimage21" in t for t in types_low):
        return "edit"

    has_empty_latent = any(any(h in t for h in _EMPTY_IMAGE_LATENT_HINTS) for t in types_low)
    has_i2i_node = any(any(h in t for h in _I2I_NODE_HINTS) for t in types_low)
    has_strong_i2i = any(any(h in t for h in ("setlatentnoisemask", "controlnetapply", "ipadapter")) for t in types_low)
    has_low_denoise = False
    for n in nodes:
        if "sampler" in n["type"].lower():
            dn = (n.get("inputs") or {}).get("denoise")
            if isinstance(dn, (int, float)) and 0.0 < float(dn) < 0.99:
                has_low_denoise = True
                break
    # 注意：双采文生图（EmptyLatentImage → 一采 → VAEDecode → ImageScale → VAEEncode → 二采低重绘）
    # 同时拥有 EmptyLatentImage 与 VAEEncode，其本质是 T2I 文生图而非外部垫图 I2I
    if has_strong_i2i and has_workflow_image_input:
        return "i2i"
    if has_i2i_node and not has_empty_latent and (has_workflow_image_input or has_low_denoise):
        return "i2i"

    if fam_info.get("family_id") or has_empty_latent or model_files:
        return "t2i"

    return "unknown"


def inspect_graph(prompt_dict=None, workflow_dict=None, self_unique_id=None, load_triggers=True):
    """统一入口：解析 API PROMPT 或 UI workflow，返回完整画布感知上下文 dict。"""
    if prompt_dict and isinstance(prompt_dict, dict):
        nodes, consumers = _extract_from_api_prompt(prompt_dict, self_unique_id)
    elif workflow_dict and isinstance(workflow_dict, dict):
        nodes, consumers = _extract_from_ui_workflow(workflow_dict, self_unique_id)
    else:
        return _empty_context()

    reg = load_families_registry()
    known_nodes = {k.lower(): v for k, v in (reg.get("known_nodes") or {}).items() if not k.startswith("_")}

    model_files = []
    clip_files = []
    raw_loras = []
    node_types = []

    for n in nodes:
        ctype = n["type"]
        tl = ctype.lower()
        node_types.append(ctype)
        inputs = n.get("inputs") or {}
        widgets = n.get("widgets") or []
        cat = known_nodes.get(tl)

        # ---- Buchi 自家节点精准解析 ----
        if tl == "h3smartrouter":
            ms, ls = _extract_buchi_smart_router(inputs, widgets)
            model_files.extend(ms)
            raw_loras.extend(ls)
            continue
        if tl == "h3smartloraloader":
            raw_loras.extend(_extract_buchi_smart_lora(inputs, widgets))
            continue
        if tl == "h3smartmodelloader":
            model_files.extend(_extract_buchi_smart_model(inputs, widgets))
            continue

        # ---- 通用主模型加载器 ----
        if cat == "model_loader" or any(h in tl for h in _MODEL_LOADER_HINTS):
            for k in ("unet_name", "ckpt_name", "model_name", "diffusion_model_name", "model"):
                v = inputs.get(k)
                if _is_model_file(v):
                    model_files.append(v.strip())
            if not inputs:
                for w in widgets:
                    if _is_model_file(w):
                        model_files.append(w.strip())

        # ---- 通用 LoRA 加载器（含 rgthree Power Lora Loader） ----
        elif cat == "lora_loader" or any(h in tl for h in _LORA_LOADER_HINTS):
            # rgthree Power Lora Loader: inputs 里含 lora_1: {"on": true, "lora": "...", "strength": 1.0}
            found_rg = False
            for k, v in inputs.items():
                if isinstance(v, dict) and "lora" in v:
                    found_rg = True
                    if v.get("on", True) and _is_lora_file(v.get("lora")):
                        raw_loras.append({
                            "name": str(v["lora"]).strip(),
                            "weight": v.get("strength", 1.0),
                            "manual_trigger": "",
                        })
            if not found_rg:
                lname = inputs.get("lora_name")
                if _is_lora_file(lname):
                    wt = inputs.get("strength_model", inputs.get("strength", 1.0))
                    if not isinstance(wt, (int, float)) or float(wt) != 0.0:
                        raw_loras.append({
                            "name": lname.strip(),
                            "weight": wt if isinstance(wt, (int, float)) else 1.0,
                            "manual_trigger": "",
                        })
                elif not inputs:
                    for w in widgets:
                        if isinstance(w, dict) and w.get("on", True) and _is_lora_file(w.get("lora")):
                            raw_loras.append({"name": str(w["lora"]).strip(), "weight": w.get("strength", 1.0), "manual_trigger": ""})
                        elif _is_lora_file(w):
                            raw_loras.append({"name": w.strip(), "weight": 1.0, "manual_trigger": ""})

        # ---- CLIP / TextEncoder 加载器 ----
        elif cat == "clip_loader" or any(h in tl for h in _CLIP_LOADER_HINTS):
            for v in list(inputs.values()) + list(widgets):
                if _is_model_file(v):
                    clip_files.append(v.strip())

    # 去重模型，并过滤纯超分/放大辅助模型（若存在生图/视频主底模则不让 SeedVR2 / RelayVSR 污染）
    model_files = list(dict.fromkeys(model_files))
    primary_models = [
        m for m in model_files
        if not any(h in m.lower() for h in _UPSCALER_MODEL_HINTS)
    ]
    if primary_models:
        model_files = primary_models
    clip_files = list(dict.fromkeys(clip_files))

    # 识别底模家族 + 管线类型
    fam_info = _match_family(model_files, clip_files, node_types, reg)
    pipeline = _detect_pipeline(nodes, consumers, fam_info, model_files, self_unique_id)

    # 去重 LoRA 并补全触发词
    seen_lora = set()
    loras = []
    all_triggers = []
    for item in raw_loras:
        key = _norm_key(item["name"])
        if not key or key in seen_lora:
            continue
        seen_lora.add(key)
        trigs, note = ([], "")
        if load_triggers:
            trigs, note = lookup_lora_triggers(item["name"], item.get("manual_trigger", ""))
        elif item.get("manual_trigger"):
            trigs = [t.strip() for t in re.split(r"[,，;\n]+", item["manual_trigger"]) if t.strip()]
        for t in trigs:
            if t not in all_triggers:
                all_triggers.append(t)
        loras.append({
            "name": os.path.basename(item["name"].replace("\\", "/")),
            "full_name": item["name"],
            "weight": item.get("weight", 1.0),
            "triggers": trigs,
            "note": note,
        })

    dialect = get_dialect(fam_info["family_id"])
    return {
        "family_id": fam_info["family_id"],
        "family_name": fam_info["family_name"],
        "category": fam_info["category"],
        "confidence": fam_info["confidence"],
        "evidence": fam_info["evidence"],
        "pipeline": pipeline,
        "pipeline_label": PIPELINE_LABELS.get(pipeline, pipeline),
        "models": [os.path.basename(m.replace("\\", "/")) for m in model_files[:4]],
        "loras": loras,
        "lora_triggers": all_triggers[:12],
        "needs_negative": bool(dialect.get("needs_negative")) if dialect else False,
        "default_negative": (dialect.get("default_negative") or "") if dialect else "",
        "dialect_prompt": (dialect.get("adapter_prompt") or "") if dialect else "",
        "preferred_skill": (dialect.get("preferred_skill") or "") if dialect else "",
    }


def _empty_context():
    return {
        "family_id": "",
        "family_name": "未识别",
        "category": "unknown",
        "confidence": "none",
        "evidence": "",
        "pipeline": "unknown",
        "pipeline_label": PIPELINE_LABELS["unknown"],
        "models": [],
        "loras": [],
        "lora_triggers": [],
        "needs_negative": False,
        "default_negative": "",
        "dialect_prompt": "",
        "preferred_skill": "",
    }


def format_summary(ctx):
    """生成一行简洁的感知摘要，展示在节点胶囊栏与执行状态中。"""
    if not ctx:
        return "独立运行（未检测到出图/视频工作流）"
    parts = []
    if ctx.get("family_id"):
        parts.append(ctx.get("family_name") or ctx["family_id"])
    if ctx.get("pipeline") and ctx["pipeline"] != "unknown":
        parts.append(ctx.get("pipeline_label") or ctx["pipeline"])
    loras = ctx.get("loras") or []
    trigs = ctx.get("lora_triggers") or []
    if loras:
        if trigs:
            parts.append(f"LoRA×{len(loras)}（触发词 {len(trigs)}）")
        else:
            parts.append(f"LoRA×{len(loras)}")
    return " · ".join(parts) if parts else "独立运行（未检测到出图/视频工作流）"


def context_fingerprint(ctx):
    """生成稳定语义指纹，供 IS_CHANGED 使用：只有底模/管线/LoRA 触发词变了才重跑 LLM。"""
    if not ctx:
        return "none"
    h = hashlib.sha256()
    h.update(f"fam={ctx.get('family_id', '')}|pipe={ctx.get('pipeline', '')}".encode("utf-8"))
    for lr in sorted(ctx.get("loras") or [], key=lambda x: x.get("name", "")):
        h.update(f"|{lr.get('name', '')}:{lr.get('weight', 1)}:{','.join(lr.get('triggers') or [])}".encode("utf-8"))
    return h.hexdigest()[:16]
