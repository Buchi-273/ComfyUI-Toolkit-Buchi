# -*- coding: utf-8 -*-
"""
node_registry.py
================
节点 ↔ 模型字段 ↔ 模型类别的解析器。

为什么这样做（设计说明，写在代码里免得以后自己忘）：
  ComfyUI 的加载器节点，其模型字段都是 INPUT_TYPES 里的一个 combo，
  而 combo 的候选清单就是 folder_paths.get_filename_list(类别)。
  所以只要拿到节点的 INPUT_TYPES，就能：
    ① 算出控件顺序（用于把工作流 widgets_values 的下标对上控件名）；
    ② 拿到该控件“合法取值”的全集（判断工作流里的值到底能不能用）；
    ③ 把候选清单与各个类别的清单做集合比对，反推出它读的是哪个类别 ——
       第三方节点、GGUF 节点、Easy-Use 之类自定义目录全部自动适配，
       不需要维护一张永远追不上的大表。

内置的 WIDGET_CATEGORY_HINT / 节点表只是“先验提示”，用来在清单为空
（比如某个类别一个模型都没装）时给出更稳的判断。
"""

import threading
import time
from typing import Any

from . import logger as logmod
from . import model_detector as md
from .constants import MODEL_WIDGET_NAME_PATTERN, WIDGET_CATEGORY_HINT

# 内置节点的模型字段（先验，加快判定 + 空清单时的兜底）
BUILTIN_NODE_WIDGETS: dict[str, list[str]] = {
    "CheckpointLoaderSimple": ["ckpt_name"],
    "CheckpointLoader": ["ckpt_name"],
    "unCLIPCheckpointLoader": ["ckpt_name"],
    "ImageOnlyCheckpointLoader": ["ckpt_name"],
    "LoraLoader": ["lora_name"],
    "LoraLoaderModelOnly": ["lora_name"],
    "VAELoader": ["vae_name"],
    "CLIPLoader": ["clip_name"],
    "DualCLIPLoader": ["clip_name1", "clip_name2"],
    "TripleCLIPLoader": ["clip_name1", "clip_name2", "clip_name3"],
    "QuadrupleCLIPLoader": ["clip_name1", "clip_name2", "clip_name3", "clip_name4"],
    "CLIPVisionLoader": ["clip_name"],
    "ControlNetLoader": ["control_net_name"],
    "DiffControlNetLoader": ["control_net_name"],
    "UpscaleModelLoader": ["model_name"],
    "StyleModelLoader": ["style_model_name"],
    "GLIGENLoader": ["gligen_name"],
    "HypernetworkLoader": ["hypernetwork_name"],
    "PhotoMakerLoader": ["photomaker_model_name"],
    "UNETLoader": ["unet_name"],
    "UnetLoaderGGUF": ["unet_name"],
    "UnetLoaderGGUFAdvanced": ["unet_name"],
}

WIDGET_TYPES = {"INT", "FLOAT", "STRING", "BOOLEAN"}

_cache_lock = threading.RLock()
_spec_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_category_sets_cache: dict[str, Any] = {"stamp": None, "sets": {}, "all": {}}

# 节点 INPUT_TYPES 里的模型下拉框，本质是“调用那一刻的清单快照”。
# 用户换了模型位置 / 增删模型文件后，这张快照必须失效，否则检测永远用旧清单：
# 明明已经把文件搬走，重新检测还是“工作流取值就在当前下拉框清单里”。
# 这里用短 TTL 兜住，外加 clear_cache() 供扫描结束 / 手动刷新时立即清空。
_SPEC_TTL = 2.0


# ---------------------------------------------------------------- INPUT_TYPES
def _get_input_types(node_type: str) -> dict | None:
    try:
        import nodes as comfy_nodes  # noqa: PLC0415

        cls = comfy_nodes.NODE_CLASS_MAPPINGS.get(node_type)
        if cls is None:
            return None
        it = cls.INPUT_TYPES()
        return it if isinstance(it, dict) else None
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"读取 {node_type} 的 INPUT_TYPES 失败: {e}")
        return None


def _spec_is_widget(spec: Any) -> bool:
    if not isinstance(spec, (list, tuple)) or not spec:
        return False
    opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
    if opts.get("forceInput"):
        return False
    t = spec[0]
    if isinstance(t, list):
        return True
    if isinstance(t, str):
        return t == "COMBO" or t in WIDGET_TYPES
    if hasattr(t, "options"):
        return True
    return False


def _has_control_widget(spec: Any) -> bool:
    """该输入是否会在前端多出一个“生成后控制”控件。"""
    if not isinstance(spec, (list, tuple)) or len(spec) < 2:
        return False
    opts = spec[1]
    if not isinstance(opts, dict):
        return False
    return bool(opts.get("control_after_generate"))


def _spec_options(spec: Any) -> list[str]:
    if not isinstance(spec, (list, tuple)) or not spec:
        return []
    t = spec[0]
    if isinstance(t, list):
        return [str(x) for x in t]
    if isinstance(t, str) and t == "COMBO":
        opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
        return [str(x) for x in (opts.get("options") or [])]
    if hasattr(t, "options"):
        try:
            return [str(x) for x in (t.options or [])]
        except Exception:  # noqa: BLE001
            return []
    return []


def widget_layout(node_type: str, fresh: bool = False) -> dict[str, Any]:
    """返回该节点的控件布局。

    {
      "known": 节点是否在当前 ComfyUI 注册表里,
      "order": [控件名...] (与 widgets_values 一一对应的顺序),
      "specs": {控件名: {"options": [...], "is_combo": bool}},
    }

    fresh=True 时强制重读 INPUT_TYPES（下拉框清单跟着磁盘变），
    普通调用走 TTL 缓存，避免每个节点都重算一遍。
    """
    now = time.time()
    with _cache_lock:
        hit = _spec_cache.get(node_type)
        if hit and not fresh and (now - hit[0]) < _SPEC_TTL:
            return hit[1]

    it = _get_input_types(node_type)
    if not it:
        res = {"known": False, "order": [], "specs": {}}
        with _cache_lock:
            _spec_cache[node_type] = (time.time(), res)
        return res

    order: list[str] = []
    specs: dict[str, dict[str, Any]] = {}
    for section in ("required", "optional"):
        group = it.get(section)
        if not isinstance(group, dict):
            continue
        for name, spec in group.items():
            if not _spec_is_widget(spec):
                continue
            order.append(name)
            opts_list = _spec_options(spec)
            is_combo = bool(isinstance(spec, (list, tuple)) and (
                isinstance(spec[0], list) or spec[0] == "COMBO" or hasattr(spec[0], "options")
            ))
            specs[name] = {
                "options": opts_list,
                "is_combo": is_combo,
                "section": section,
            }
            # 前端会给带 control_after_generate 的整数控件（种子之类）额外插一个
            # “生成后控制”下拉框，工作流序列化时它占一个位置。不把它算进来，
            # 它后面所有控件的下标都会整体错一位（会读到提示词、开关的值）。
            if _has_control_widget(spec):
                ctrl = f"__control__{name}"
                order.append(ctrl)
                specs[ctrl] = {"options": [], "is_combo": False,
                               "section": section, "control_of": name}
    res = {"known": True, "order": order, "specs": specs}
    with _cache_lock:
        _spec_cache[node_type] = (time.time(), res)
    return res


def clear_cache() -> None:
    with _cache_lock:
        _spec_cache.clear()
        _category_sets_cache["stamp"] = None
        _category_sets_cache["sets"] = {}
        _category_sets_cache["all"] = {}


# ---------------------------------------------------------------- 类别反查
def _category_option_sets() -> tuple[dict[str, frozenset], dict[str, frozenset]]:
    """{类别: 清单集合}, {类别: 文件名小写集合}"""
    sets: dict[str, frozenset] = {}
    allnames: dict[str, frozenset] = {}
    for cat in md.category_roots().keys():
        lst = md.filename_list(cat)
        if not lst:
            continue
        sets[cat] = frozenset(lst)
        allnames[cat] = frozenset(x.replace("\\", "/").lower() for x in lst)
    return sets, allnames


def _category_sets() -> tuple[dict[str, frozenset], dict[str, frozenset]]:
    # 用清单长度之和做指纹，模型增删后自动重建
    stamp = None
    try:
        stamp = tuple(
            (cat, len(md.filename_list(cat))) for cat in md.category_roots().keys()
        )
    except Exception:  # noqa: BLE001
        stamp = None
    with _cache_lock:
        if _category_sets_cache["stamp"] == stamp and _category_sets_cache["sets"]:
            return _category_sets_cache["sets"], _category_sets_cache["all"]
    sets, allnames = _category_option_sets()
    with _cache_lock:
        _category_sets_cache["stamp"] = stamp
        _category_sets_cache["sets"] = sets
        _category_sets_cache["all"] = allnames
    return sets, allnames


def resolve_category_by_options(options: list[str]) -> tuple[str | None, str]:
    """把一个 combo 的候选清单与各模型类别的清单比对，反推类别。

    返回 (类别, 依据)。依据取值：exact / subset / none。
    """
    if not options:
        return None, "empty"
    sets, _names = _category_sets()
    if not sets:
        return None, "no_category"
    opt_set = frozenset(options)
    # 1) 完全相等
    exact = [cat for cat, s in sets.items() if s == opt_set]
    if len(exact) == 1:
        return exact[0], "exact"
    if len(exact) > 1:
        # 多个类别清单完全一样（例如全部为空或指向同一批文件），优先有目录的
        exact.sort(key=lambda c: -len(md.get_roots(c)))
        return exact[0], "exact-multi"
    # 2) 子集：节点只列了部分后缀/子集
    cand: list[tuple[float, str]] = []
    for cat, s in sets.items():
        if opt_set.issubset(s):
            ratio = len(opt_set) / max(1, len(s))
            if ratio >= 0.6:
                cand.append((ratio, cat))
    if cand:
        cand.sort(reverse=True)
        if len(cand) == 1 or cand[0][0] > cand[1][0]:
            return cand[0][1], "subset"
        return cand[0][1], "subset-ambiguous"
    # 3) 近似子集：清单里混了“无 / None / 空”这类占位项（LoRA 下拉框常见），
    #    严格子集判定会整体失败，这里按交集比例判，要求绝大部分选项都能对上。
    near: list[tuple[float, str]] = []
    for cat, s in sets.items():
        inter = opt_set & s
        if not inter:
            continue
        cover_opt = len(inter) / len(opt_set)
        cover_cat = len(inter) / max(1, len(s))
        if cover_opt >= 0.9 and cover_cat >= 0.5:
            near.append((cover_cat, cat))
    if near:
        near.sort(reverse=True)
        if len(near) == 1 or near[0][0] > near[1][0]:
            return near[0][1], "near"
        return near[0][1], "near-ambiguous"
    return None, "none"


def _name_matches_model_widget(name: str) -> bool:
    low = (name or "").lower()
    if low in MODEL_WIDGET_NAME_PATTERN:
        return True
    return low.endswith("_name") and any(
        k in low for k in ("ckpt", "lora", "vae", "clip", "unet", "control", "model", "gguf")
    )


def detect_model_widgets(node_type: str) -> list[dict[str, Any]]:
    """列出该节点上"读本地模型文件"的控件。

    每条：{name, index, options, category, confidence, reason}
    confidence: "high"（清单与类别完全对上）/ "medium"（子集对上）/ "low"（只靠字段名推断）
    """
    layout = widget_layout(node_type)
    if not layout["known"]:
        return []
    out: list[dict[str, Any]] = []
    hint_list = BUILTIN_NODE_WIDGETS.get(node_type) or []
    for idx, name in enumerate(layout["order"]):
        spec = layout["specs"].get(name) or {}
        options = spec.get("options") or []
        if not spec.get("is_combo"):
            continue
        is_model_name = _name_matches_model_widget(name) or name in hint_list
        cat, how = resolve_category_by_options(options)
        hint_cat = WIDGET_CATEGORY_HINT.get(name.lower())

        if cat and (is_model_name or options):
            conf = "high" if how in ("exact", "exact-multi") else "medium"
            out.append({
                "name": name, "index": idx, "options": options,
                "category": cat, "confidence": conf, "reason": f"combo清单匹配:{how}",
            })
            continue
        if is_model_name and hint_cat:
            if options and not md.value_in_category(hint_cat, options[0]):
                # 清单里放的不是该类别的东西，说明不是模型字段（比如枚举选项）
                continue
            out.append({
                "name": name, "index": idx, "options": options,
                "category": hint_cat, "confidence": "low", "reason": "字段名推断",
            })
    return out


def widget_options(node_type: str, widget_name: str, fresh: bool = False) -> list[str]:
    layout = widget_layout(node_type, fresh=fresh)
    return (layout["specs"].get(widget_name) or {}).get("options") or []


def widget_index(node_type: str, widget_name: str) -> int | None:
    layout = widget_layout(node_type)
    try:
        return layout["order"].index(widget_name)
    except ValueError:
        return None


def node_known(node_type: str) -> bool:
    return widget_layout(node_type)["known"]
