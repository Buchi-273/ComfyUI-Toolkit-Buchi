# -*- coding: utf-8 -*-
"""
compat_check.py
===============
探测**单个文件**(LoRA / 大模型)属于哪个架构家族(family)。

用途:模型备注功能在选中大模型时显示"这个模型是什么架构"(见 server_routes.py 的
model_query_notes / web/js/h3_smart_model.js),只做信息展示。

历史沿革
--------
本文件原本还负责「LoRA 与当前大模型是否架构不匹配」的判定(键名命中率 + 家族比对)。
按用户要求(2026-10-03)已**整体移除**该判定:节点界面的红色"模型架构不匹配"提示、
/h3_lora_compat/check 接口、出图时控制台的架构日志全部删除,不再做任何兼容性判断。
现在这里只保留"探测单个文件架构"的能力,供模型信息展示使用。

不加载权重
----------
探测只读 safetensors 的文件头(8 字节长度 + JSON),按 路径+大小+修改时间 缓存,
所以几乎不耗时,也不会占显存。

作者:用户要求"除了我以外任何人不能修改"的水印文案不在这里,
那属于前端展示层(见 web/js/h3_smart_lora.js 的 WATERMARK / WATERMARK_SHA256)。
"""

import json
import os
import struct

# ------------------------------------------------------------------
# 架构登记表:(内部名, 中文显示名, 元数据关键词, 键名特征)
# 顺序有意义:更具体的写前面,先匹配到先用。
# 键名特征取自本机真实模型/LoRA 文件的张量名,只挑"不会互相误伤"的词。
# ------------------------------------------------------------------
FAMILY_RULES = [
    # LTX 视频:attn1 是它独有的注意力命名,必须排在 Qwen 之前
    # (LTX 与 Qwen 都用 transformer_blocks.,只能靠 attn1 区分)
    ("ltx", "LTX 视频模型", ("ltx-", "ltx_", "ltxv", "ltx2", "ltx-video"),
     ("attn1.", "audio_embeddings_connector", "transformer_1d_blocks", "audio_scale_shift_table")),

    # MiniMax H3:attn.out_proj / attn.qkv_proj 是 H3 独有命名
    ("minimaxh3", "MiniMax H3", ("minimaxh3", "minimax-h3", "minimax_h3", "fizgig.minimax", "minimax h3", "hailuo"),
     ("attn.out_proj", "attn.qkv_proj", "adaln_t_table", "audio_patch_proj", "video_patch_proj",
      "token_refiner", "condition_proj", "lora_unet_single_blocks_")),

    # FLUX.2 Klein 9B(保留原有窄口径,避免把普通 FLUX.2 也吞进来)
    ("flux2_klein", "FLUX.2 Klein 9B", ("flux2_klein", "flux-2-klein", "klein_9b"),
     ("diffusion_model.double_stream_modulation", "diffusion_model.double_blocks.")),

    # FLUX.2:double_stream_modulation 是 FLUX.2 独有
    ("flux2", "FLUX.2", ("flux2", "flux.2", "flux_2"),
     ("double_stream_modulation", "single_blocks.", "double_blocks.")),

    # Qwen-Image:transformer_blocks + img_mlp(LTX 已在上方被拦走)
    ("qwen_image", "Qwen-Image", ("qwen_image", "qwen-image", "qwenimage"),
     ("transformer_blocks.", "transformer.modulation.", "time_text_embed.", "img_mlp.")),

    # Z-Image(layers/cap_embedder 是它独有)
    ("zimage", "Z-Image", ("zimage", "z-image", "z_image"),
     ("diffusion_model.layers.0.adaln_modulation", "diffusion_model.layers.",
      "cap_embedder.", "noise_refiner.", "context_refiner.", "layers.")),

    ("flux1", "FLUX.1", ("flux.1", "flux1", "flux_dev", "flux-schnell"),
     ("lora_transformer_", "transformer.diffusion_model.")),

    ("sdxl", "SDXL", ("sdxl", "xl_base", "xl_v1", "sdxl_base"),
     ("lora_unet_down_blocks_", "lora_unet_mid_blocks_")),

    ("sd15", "SD1.5", ("sd1.5", "sd15", "sd_v1", "v1-5"),
     ("lora_te_text_encoder_encoder_q_proj", "lora_conv2d")),
]

FAMILY_DISPLAY = {f: d for f, d, _, _ in FAMILY_RULES}

# 模型类名 → 架构
MODEL_RULES = [
    ("minimaxh3", ("minimax",)),
    ("flux2_klein", ("klein",)),
    ("flux2", ("flux2", "flux.2", "flux_2")),
    ("flux1", ("flux",)),
    ("qwen_image", ("qwen",)),
    ("zimage", ("zimage", "z-image", "z_image", "lumina")),
    ("ltx", ("ltxv", "ltxav", "ltx")),
    ("sdxl", ("sdxl",)),
    ("sd15", ("sd15", "sd1.5", "sd2", "cascade")),
]

# ------------------------------------------------------------------
# LoRA 键名 → 基础名:剥掉适配器后缀
# 与 comfy.lora.LoRAAdapter.load / LoHa / LoKr / GLoRA 等适配器尝试的后缀一致。
# .alpha / .dora_scale 属于辅助字段,不算"层",不参与命中率(避免重复计数)。
# ------------------------------------------------------------------
_ADAPTER_SUFFIXES = tuple(sorted((
    ".lora_up.weight", ".lora_down.weight", ".lora_mid.weight",
    "_lora.up.weight", "_lora.down.weight",
    ".lora.up.weight", ".lora.down.weight",
    ".lora_linear_layer.up.weight", ".lora_linear_layer.down.weight",
    ".lora_B.default.weight", ".lora_A.default.weight",
    ".lora_B.weight", ".lora_A.weight",
    ".lora_B", ".lora_A",
    ".diff", ".diff_b", ".w_norm", ".b_norm", ".set_weight", ".reshape_weight",
    ".hada_w1_a", ".hada_w1_b", ".hada_w2_a", ".hada_w2_b", ".hada_t1", ".hada_t2",
    ".lokr_w1", ".lokr_w2", ".oft_blocks", ".rescale",
), key=len, reverse=True))


def split_lora_key(key):
    """把 LoRA 文件里的键名拆成 (基础名, 后缀)。不是"层权重"键则返回 (None, None)。"""
    if not key:
        return None, None
    for suf in _ADAPTER_SUFFIXES:
        if key.endswith(suf):
            return key[:-len(suf)], suf
    return None, None


# 归一化:容忍命名前缀与点/下划线写法差异
# 例:diffusion_model.transformer_blocks.0.attn.to_q
#     transformer.transformer_blocks.0.attn.to_q
#     lora_unet_transformer_blocks_0_attn_to_q
#     lycoris_transformer_blocks_0_attn_to_q
# 归一化后应全部相等。
_STRIP_TAGS = ("lora_unet_", "lycoris_", "base_model_model_", "diffusion_model_", "unet_", "transformer_")


def _norm_key(s):
    s = str(s).lower().replace("-", "_").replace(".", "_")
    changed = True
    while changed:
        changed = False
        for t in _STRIP_TAGS:
            if s.startswith(t):
                s = s[len(t):]
                changed = True
                break
    return s


def _sig_in(key, sig):
    """键名是否带某个特征。容忍点号/下划线写法差异。"""
    if sig in key:
        return True
    if sig.replace(".", "_") in key:
        return True
    if sig.replace("_", ".") in key:
        return True
    return False


# ------------------------------------------------------------------
# 路径解析:下拉值可能是 "子目录/文件.safetensors",也可能是纯文件名
# ------------------------------------------------------------------
def resolve_lora_path(name):
    """尽最大努力把下拉框里的名字解析成真实路径;找不到返回 None。"""
    if not name:
        return None
    name = str(name)
    try:
        if os.path.isabs(name) and os.path.isfile(name):
            return name
    except Exception:
        pass

    dirs = []
    try:
        import folder_paths
        try:
            p = folder_paths.get_full_path("loras", name)
            if p and os.path.isfile(p):
                return p
        except Exception:
            pass
        try:
            dirs = list(folder_paths.get_folder_paths("loras"))
        except Exception:
            dirs = []
    except Exception:
        pass

    for d in dirs:
        p = os.path.join(d, name)
        if os.path.isfile(p):
            return p

    # 兜底:在 loras 的一层子目录里按文件名找(用户常直接把文件丢进子目录)
    base = os.path.basename(name)
    for d in dirs:
        try:
            for sub in os.listdir(d):
                p = os.path.join(d, sub, base)
                if os.path.isfile(p):
                    return p
        except Exception:
            continue
    return None


# ------------------------------------------------------------------
# 文件头探测(带缓存)
# ------------------------------------------------------------------
_PROBE_CACHE = {}   # path -> (size, mtime, result)


def read_safetensors_header(path):
    """只读 safetensors 文件头,返回 (metadata_dict, [张量名...])。失败返回 (None, [])。"""
    try:
        size = os.path.getsize(path)
    except OSError:
        return None, []
    try:
        with open(path, "rb") as f:
            raw_len = f.read(8)
            if len(raw_len) < 8:
                return None, []
            n = struct.unpack("<Q", raw_len)[0]
            if n <= 0 or n > 50 * 1024 * 1024:      # 头不可能有 50MB,防损坏文件
                return None, []
            head = json.loads(f.read(n).decode("utf-8", "replace"))
    except Exception:
        return None, []
    if not isinstance(head, dict):
        return None, []
    md = head.get("__metadata__", {}) or {}
    keys = [k for k in head.keys() if k != "__metadata__"]
    return (md if isinstance(md, dict) else {}), keys


def _family_from_meta(md):
    """按元数据里的架构标记判定。返回 (family, 命中的关键词) 或 (None, None)。"""
    blob = " ".join(
        str(v).lower() for k, v in (md or {}).items()
        if any(t in k.lower() for t in ("arch", "base_model", "version", "module", "sai_model_spec",
                                        "model_type", "description", "modelspec"))
    )
    if not blob:
        return None, None
    for fam, _disp, kws, _sig in FAMILY_RULES:
        for kw in kws:
            if kw in blob:
                return fam, kw
    return None, None


def _family_from_keys(keys):
    """按张量键名特征推断。返回 (family, 命中的特征) 或 (None, None)。

    要扫**全部**键:关键特征(如 time_text_embed、cap_embedder)常常不在开头几十个键里。
    """
    if not keys:
        return None, None
    low = [str(k).lower() for k in keys]
    for fam, _disp, _kws, sigs in FAMILY_RULES:
        for sig in sigs:
            for k in low:
                if _sig_in(k, sig):
                    return fam, sig
    return None, None


def probe_path(path):
    """
    探测一个 safetensors 文件(LoRA 或大模型)的架构。带缓存,命中缓存时几乎零开销。

    返回 {ok, family, family_display, source, evidence, tensor_count}
    source: meta=元数据判定 / keys=键名推断 / none=看不出来
    """
    try:
        st = os.stat(path)
        sig = (st.st_size, int(st.st_mtime))
    except OSError:
        return {"ok": False, "family": None, "family_display": "", "source": "none",
                "evidence": "文件不存在", "tensor_count": 0}

    cached = _PROBE_CACHE.get(path)
    if cached and cached[0] == sig:
        return cached[1]

    md, keys = read_safetensors_header(path)
    if md is None and not keys:
        res = {"ok": False, "family": None, "family_display": "", "source": "none",
               "evidence": "不是可读的 safetensors 文件", "tensor_count": 0}
        _PROBE_CACHE[path] = (sig, res)
        return res

    fam, ev = _family_from_meta(md)
    source = "meta"
    if not fam:
        fam, ev = _family_from_keys(keys)
        source = "keys"
    if not fam:
        source = "none"
        ev = "无架构元数据,键名也未登记"

    res = {
        "ok": True,
        "family": fam,
        "family_display": FAMILY_DISPLAY.get(fam, "") if fam else "",
        "source": source,
        "evidence": ev or "",
        "tensor_count": len(keys),
    }
    _PROBE_CACHE[path] = (sig, res)
    return res
