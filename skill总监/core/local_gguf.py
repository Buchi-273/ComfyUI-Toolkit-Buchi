# -*- coding: utf-8 -*-
"""本地 GGUF 模型扫描、视觉投影自动配对、llama-cpp-python 推理与显存管理。"""

import gc
import os
import re
import threading

_LOCK = threading.Lock()
_CACHE = {
    "key": None,   # (model_path, mmproj_path, n_ctx, handler_think_flag)
    "llm": None,
}

AUTO_MODEL_OPTION = "（自动：按任务智能选模）"

# 常见易触发标准模型误拒答的题材词（人像/穿搭/暗黑/身材等），命中时优先走本地无审查 4B
_UNCENSORED_HINTS = (
    "性感", "泳装", "比基尼", "内衣", "蕾丝", "丝袜", "黑丝", "白丝", "露背", "露肩",
    "身材", "曲线", "丰满", "诱惑", "妩媚", "纯欲", "御姐", "辣妹", "写真", "私房",
    "暗黑", "血腥", "伤口", "战损", "哥特", "僵尸", "恐怖", "暴力", "打斗", "鲜血",
    "bikini", "lingerie", "swimsuit", "boudoir", "sensual", "sexy", "cleavage",
    "stockings", "corset", "nsfw", "nude", "gore", "blood",
)



def _find_models_llm_dir():
    """定位 ComfyUI/models/LLM 目录。"""
    try:
        import folder_paths  # type: ignore
        base = getattr(folder_paths, "models_dir", None)
        if base:
            p = os.path.join(base, "LLM")
            if os.path.isdir(p):
                return p
    except Exception:
        pass
    # 回退：从当前文件向上推算 ComfyUI/models/LLM
    cur = os.path.abspath(os.path.dirname(__file__))
    for _ in range(6):
        cur = os.path.dirname(cur)
        cand = os.path.join(cur, "models", "LLM")
        if os.path.isdir(cand):
            return cand
    return None


def _is_mmproj(filename):
    low = filename.lower()
    return "mmproj" in low or low.startswith("proj-")


def list_gguf_models():
    """扫描 models/LLM 下的所有主 GGUF 模型（自动过滤 mmproj 文件）。"""
    root = _find_models_llm_dir()
    if not root:
        return []
    out = []
    for dirpath, _dirnames, filenames in os.walk(root):
        for fn in sorted(filenames):
            if not fn.lower().endswith(".gguf"):
                continue
            if _is_mmproj(fn):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root).replace("\\", "/")
            out.append(rel)
    return sorted(out)


def resolve_gguf_paths(model_rel):
    """根据相对路径解析 (model_path, mmproj_path | None)。"""
    root = _find_models_llm_dir()
    if not root or not model_rel:
        return None, None
    rel_norm = model_rel.replace("/", os.sep).replace("\\", os.sep)
    model_path = os.path.join(root, rel_norm)
    if not os.path.isfile(model_path):
        return None, None
    parent = os.path.dirname(model_path)
    mmproj_path = None
    try:
        cands = [f for f in sorted(os.listdir(parent))
                 if f.lower().endswith(".gguf") and _is_mmproj(f)]
        if cands:
            mmproj_path = os.path.join(parent, cands[0])
    except Exception:
        mmproj_path = None
    return model_path, mmproj_path


def _pick_chat_handler(model_path, mmproj_path, filter_think=True):
    """为视觉模型挑选最匹配的 ChatHandler（同步关闭不必要的思考模式提速）。"""
    if not mmproj_path or not os.path.isfile(mmproj_path):
        return None
    from llama_cpp import llama_chat_format as cf
    name = (os.path.basename(model_path) + " " + os.path.dirname(model_path)).lower()
    if any(k in name for k in ("qwen3.5", "qwen35", "q35")) and hasattr(cf, "Qwen35ChatHandler"):
        return cf.Qwen35ChatHandler(
            clip_model_path=mmproj_path,
            enable_thinking=(not bool(filter_think)),
            verbose=False,
        )
    if any(k in name for k in ("gemma-4", "gemma4")) and hasattr(cf, "Gemma4ChatHandler"):
        # Gemma4 E2B/E4B 不支持思考模式，26B/31B 才按 filter_think 开关
        allow_think = (not bool(filter_think)) and any(k in name for k in ("26b", "31b"))
        return cf.Gemma4ChatHandler(
            clip_model_path=mmproj_path,
            enable_thinking=allow_think,
            verbose=False,
        )
    if any(k in name for k in ("gemma-3", "gemma3")) and hasattr(cf, "Gemma3ChatHandler"):
        return cf.Gemma3ChatHandler(mmproj_path=mmproj_path, verbose=False)
    if "minicpm" in name:
        for hname in ("MiniCPMV46ChatHandler", "MiniCPMv45ChatHandler", "MiniCPMv26ChatHandler"):
            if hasattr(cf, hname):
                return getattr(cf, hname)(clip_model_path=mmproj_path, verbose=False)
    if "qwen3" in name and hasattr(cf, "Qwen3VLChatHandler"):
        return cf.Qwen3VLChatHandler(clip_model_path=mmproj_path, verbose=False)
    if ("qwen2.5" in name or "qwen25" in name) and hasattr(cf, "Qwen25VLChatHandler"):
        return cf.Qwen25VLChatHandler(clip_model_path=mmproj_path, verbose=False)
    if hasattr(cf, "Llava15ChatHandler"):
        return cf.Llava15ChatHandler(clip_model_path=mmproj_path, verbose=False)
    return None


def _classify_model(rel):
    """从相对路径自动解析模型能力画像，支持任意用户目录结构。"""
    low = (rel or "").lower()
    _, mmproj = resolve_gguf_paths(rel)
    is_pe = ("-pe-" in low) or ("_pe_" in low) or ("prompt-enhancer" in low)
    is_uncensored = any(k in low for k in ("uncensored", "heretic", "abliterated", "hauhaucs"))
    is_gemma4 = ("gemma-4" in low) or ("gemma4" in low)
    is_qwen35 = any(k in low for k in ("qwen3.5", "qwen35", "q35"))

    tier = "mid"
    if any(k in low for k in ("0.8b", "1.5b", "2b", "e2b", "3b")):
        tier = "fast"
    elif any(k in low for k in ("4b", "e4b")):
        tier = "balanced"
    elif any(k in low for k in ("7b", "8b", "9b", "12b", "14b")):
        tier = "heavy"
    return {
        "rel": rel,
        "has_mmproj": bool(mmproj),
        "is_pe": is_pe,
        "is_uncensored": is_uncensored,
        "is_gemma4": is_gemma4,
        "is_qwen35": is_qwen35,
        "tier": tier,
    }


def _pick_first(items, pred):
    for it in items:
        if pred(it):
            return it["rel"]
    return None


def select_best_gguf(
    wf_ctx=None,
    text="",
    requirement="",
    has_image=False,
    task_mode="",
    skill_ids=None,
    fast_only=False,
):
    """按画布底模、任务复杂度、是否带图及题材自动挑选最合适的本地 GGUF 模型。

    返回 (model_rel, reason_text)。
    """
    models = list_gguf_models()
    if not models:
        return None, "未发现本地 GGUF 模型"

    profiles = [_classify_model(m) for m in models]
    # 带图任务强制过滤有 mmproj 的视觉模型
    pool = [p for p in profiles if (not has_image) or p["has_mmproj"]]
    if not pool:
        pool = profiles
    # 通用任务避开单用途 PE 微调模型（手动指定时才用）
    general = [p for p in pool if not p["is_pe"]] or pool

    # 极速分流调用：直接选最轻最快的模型
    if fast_only:
        picked = (
            _pick_first(general, lambda p: p["tier"] == "fast" and p["is_qwen35"])
            or _pick_first(general, lambda p: p["tier"] == "fast")
            or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"])
            or _pick_first(general, lambda p: p["tier"] == "balanced")
            or general[0]["rel"]
        )
        return picked, "极速语义分流"

    wf = wf_ctx or {}
    family = (wf.get("family_id") or "").lower()
    pipe = (wf.get("pipeline") or "unknown").lower()
    sids = set(skill_ids or [])
    combined = f"{text or ''} {requirement or ''} {' '.join(wf.get('lora_triggers') or [])}".lower()

    # 1. 人像/穿搭/暗黑/放开题材 → 优先 4B 无审查版（高速且不拒答）
    if any(k in combined for k in _UNCENSORED_HINTS):
        picked = (
            _pick_first(general, lambda p: p["is_uncensored"] and p["tier"] == "balanced")
            or _pick_first(general, lambda p: p["is_uncensored"] and p["tier"] == "fast")
            or _pick_first(general, lambda p: p["is_uncensored"])
        )
        if picked:
            return picked, "人像/放开题材→无审查版(快且不拒答)"

    # 2. 复杂长分镜 / 漫剧剧本 / 超长输入 → 强指令 9B / 4B
    is_complex_script = (
        bool(sids & {"manju-storyboard", "video-shot-split"})
        or task_mode in ("漫剧分镜",)
        or len((text or "").strip()) >= 180
    )
    if is_complex_script:
        picked = (
            _pick_first(general, lambda p: p["tier"] == "heavy" and p["is_qwen35"] and not p["is_uncensored"])
            or _pick_first(general, lambda p: p["tier"] == "heavy")
            or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"])
        )
        if picked:
            return picked, "长分镜/复杂剧本→高精度大模型"

    # 3. 带图视觉任务（反推 / I2V 首帧 / 视觉改图）→ 优先 4B 视觉（细节远胜 2B，速度仍快）
    if has_image:
        picked = (
            _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"] and not p["is_uncensored"])
            or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"])
            or _pick_first(general, lambda p: p["is_gemma4"])
            or _pick_first(general, lambda p: p["tier"] == "fast")
        )
        if picked:
            return picked, "带图视觉理解→4B视觉主力(准且快)"

    # 4. MiniMax H3 音视频三段式 / 视频运镜 → 4B 均衡主力（中英混排+三段协议最稳）
    if family == "minimax_h3" or pipe in ("t2v", "i2v", "flf2v") or bool(sids & {"h3-video-prompt", "i2v-motion-prompt"}):
        picked = (
            _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"] and not p["is_uncensored"])
            or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"])
            or _pick_first(general, lambda p: p["tier"] == "balanced")
        )
        if picked:
            return picked, "视频/音画分镜→Qwen3.5-4B(结构最稳)"

    # 5. Krea2 / FLUX.2 英文底模生图 → 优先 Gemma 4（实测热态 ~2.1s 最快，英文画感极佳；避开 2B 中译英偷懒回中文）
    if family in ("krea2", "flux") or bool(sids & {"krea2-image-prompt", "krea-klein-prompt"}):
        picked = (
            _pick_first(general, lambda p: p["is_gemma4"])
            or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"] and not p["is_uncensored"])
            or _pick_first(general, lambda p: p["tier"] == "balanced")
        )
        if picked:
            is_g4 = any(p["rel"] == picked and p["is_gemma4"] for p in general)
            return picked, ("英文生图→Gemma4(2秒极速+英文画感佳)" if is_g4 else "英文生图→4B主力(中英精准)")

    # 6. MOSS / Qwen 2.1 等中文文生图与轻量化改图 → 优先 2B 极速模型（Load 1.7s + Gen 1.7s）
    picked = (
        _pick_first(general, lambda p: p["tier"] == "fast" and p["is_qwen35"])
        or _pick_first(general, lambda p: p["tier"] == "fast")
        or _pick_first(general, lambda p: p["tier"] == "balanced" and p["is_qwen35"] and not p["is_uncensored"])
        or _pick_first(general, lambda p: p["tier"] == "balanced")
        or general[0]["rel"]
    )
    reason = "中文生图/轻改图→2B极速(秒出)" if any(p["rel"] == picked and p["tier"] == "fast" for p in general) else "通用默认→4B均衡主力"
    return picked, reason


def unload_local_gguf():
    """卸载当前缓存的本地 GGUF 模型并释放显存（同步通知 ComfyUI 释放缓存）。"""
    with _LOCK:
        llm = _CACHE.get("llm")
        _CACHE["llm"] = None
        _CACHE["key"] = None
    if llm is not None:
        try:
            del llm
        except Exception:
            pass
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass
    try:
        import comfy.model_management as mm  # type: ignore
        mm.soft_empty_cache()
    except Exception:
        pass


def strip_think_tags(text):
    """移除模型输出中的思考块（Qwen <think> / Gemma4 <|channel>thought）及常见客套前缀/代码块包裹。"""
    if not text:
        return ""
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.I)
    cleaned = re.sub(r"<think>[\s\S]*$", "", cleaned, flags=re.I)
    # 兼容 Gemma 4 / Harmony 风格思考块
    cleaned = re.sub(r"<\|channel>thought[\s\S]*?<channel\|>", "", cleaned, flags=re.I)
    cleaned = re.sub(r"<\|channel>thought[\s\S]*$", "", cleaned, flags=re.I)
    cleaned = re.sub(r"<\|thought\|>[\s\S]*?</\|thought\|>", "", cleaned, flags=re.I)
    cleaned = cleaned.strip()
    # 剥离整段被 ```...``` 包裹的 Markdown 代码块
    m_code = re.match(r"^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$", cleaned)
    if m_code:
        cleaned = m_code.group(1).strip()
    # 剥离模型常见的单行客套前缀（如 "好的，以下是优化后的提示词：" / "Prompt:"）
    cleaned = re.sub(
        r"^(?:好的[，,。!！]*\s*)?(?:以下是为您(?:优化|扩写|生成|反推|翻译)的(?:英文|中文)?提示词|优化后的提示词|最终提示词|Prompt|Output)\s*[:：]\s*\n?",
        "",
        cleaned,
        flags=re.I,
    ).strip()
    # 剥离整段首尾成对引号
    if len(cleaned) >= 2 and ((cleaned[0] == '"' and cleaned[-1] == '"') or (cleaned[0] == '“' and cleaned[-1] == '”')):
        cleaned = cleaned[1:-1].strip()
    return cleaned


def _messages_need_vision(messages):
    for m in messages or []:
        c = m.get("content")
        if isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and part.get("type") == "image_url":
                    return True
    return False


def _estimate_n_ctx(messages, max_tokens, need_vision):
    """按输入与输出规模动态选择最小安全上下文窗口，显著加快冷加载并节省显存。"""
    total_chars = 0
    image_count = 0
    for m in messages or []:
        c = m.get("content")
        if isinstance(c, str):
            total_chars += len(c)
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, dict):
                    if part.get("type") == "text":
                        total_chars += len(str(part.get("text") or ""))
                    elif part.get("type") == "image_url":
                        image_count += 1
    est_tokens = int(total_chars * 0.9) + int(max_tokens or 1024) + image_count * 1200 + 384
    if need_vision:
        est_tokens = max(est_tokens, 4096)
    for tier in (3072, 4096, 6144, 8192):
        if est_tokens <= tier:
            return tier
    return 8192


def chat_local_gguf(model_rel, messages, max_tokens=2048, temperature=0.5,
                    n_ctx=None, n_gpu_layers=-1, filter_think=True, seed=0):
    """使用 llama-cpp-python 执行本地 GGUF 对话（支持纯文本与多模态图片，内置提速优化）。"""
    model_path, mmproj_path = resolve_gguf_paths(model_rel)
    if not model_path:
        raise RuntimeError(f"未找到本地 GGUF 模型：{model_rel}")

    need_vision = _messages_need_vision(messages)
    if need_vision and not mmproj_path:
        raise RuntimeError(f"当前任务包含图片输入，但模型目录未找到配套的 mmproj-*.gguf：{os.path.dirname(model_path)}")

    use_mmproj = mmproj_path if need_vision else None
    use_ctx = int(n_ctx) if n_ctx else _estimate_n_ctx(messages, max_tokens, need_vision)
    think_flag = bool(filter_think)
    cache_key = (model_path, use_mmproj, use_ctx, think_flag)

    run_messages = messages
    try:
        import inspect
        from llama_cpp import Llama, llama_chat_format as cf
    except ImportError as exc:
        raise RuntimeError("未安装 llama-cpp-python，无法运行本地 GGUF 模型") from exc

    with _LOCK:
        if _CACHE["key"] != cache_key or _CACHE["llm"] is None:
            # 切换模型前先释放旧模型
            old = _CACHE.get("llm")
            _CACHE["llm"] = None
            _CACHE["key"] = None
            if old is not None:
                del old
                gc.collect()
            handler = _pick_chat_handler(model_path, use_mmproj, filter_think=filter_think) if use_mmproj else None
            kwargs = {
                "model_path": model_path,
                "n_ctx": use_ctx,
                "n_batch": 512,
                "n_gpu_layers": int(n_gpu_layers),
                "verbose": False,
            }
            # 优先开启 Flash Attention 加速（兼容新版 flash_attn_type 与旧版 flash_attn）
            init_params = inspect.signature(Llama.__init__).parameters
            if "flash_attn_type" in init_params:
                kwargs["flash_attn_type"] = 1
            elif "flash_attn" in init_params:
                kwargs["flash_attn"] = True
            if handler is not None:
                kwargs["chat_handler"] = handler
            try:
                llm_inst = Llama(**kwargs)
            except Exception:
                # 少数模型若不兼容显式 flash_attn，自动回退默认配置重试
                kwargs.pop("flash_attn_type", None)
                kwargs.pop("flash_attn", None)
                llm_inst = Llama(**kwargs)

            # 纯文本思考模型（如 Qwen3.5-2B/4B/4B-Uncensored/9B）：通过官方 Jinja2 变量关闭思考链
            if handler is None and filter_think:
                try:
                    tmpl = (llm_inst.metadata or {}).get("tokenizer.chat_template", "")
                    if "enable_thinking" in tmpl and hasattr(cf, "Jinja2ChatFormatter"):
                        patched_tmpl = "{%- set enable_thinking = false -%}\n" + tmpl
                        eos_tok = llm_inst.detokenize([llm_inst.token_eos()]).decode("utf-8", errors="ignore")
                        bos_id = llm_inst.token_bos()
                        bos_tok = llm_inst.detokenize([bos_id]).decode("utf-8", errors="ignore") if bos_id >= 0 else ""
                        llm_inst.chat_handler = cf.Jinja2ChatFormatter(
                            template=patched_tmpl,
                            eos_token=eos_tok,
                            bos_token=bos_tok,
                        ).to_chat_handler()
                except Exception:
                    pass

            _CACHE["llm"] = llm_inst
            _CACHE["key"] = cache_key

        llm = _CACHE["llm"]
        # 兜底：若旧版 Qwen3 模板不含 enable_thinking 变量，仍注入 /no_think
        if filter_think and not use_mmproj:
            tmpl_now = (getattr(llm, "metadata", None) or {}).get("tokenizer.chat_template", "")
            m_low = (os.path.basename(model_path) + " " + os.path.dirname(model_path)).lower()
            if ("enable_thinking" not in tmpl_now) and any(k in m_low for k in ("qwen3", "q35", "qwen3.5", "qwen35")):
                run_messages = [dict(m) for m in messages]
                if run_messages and run_messages[-1].get("role") == "user":
                    c = run_messages[-1].get("content")
                    if isinstance(c, str) and "/no_think" not in c:
                        run_messages[-1]["content"] = c + "\n/no_think"
        call_kwargs = {
            "messages": run_messages,
            "max_tokens": int(max_tokens),
            "temperature": float(temperature),
        }
        if seed and int(seed) > 0:
            call_kwargs["seed"] = int(seed)
        resp = llm.create_chat_completion(**call_kwargs)

    choices = (resp or {}).get("choices") or []
    if not choices:
        raise RuntimeError("本地 GGUF 模型未返回有效内容")
    content = (choices[0].get("message") or {}).get("content") or ""
    if filter_think:
        content = strip_think_tags(content)
    return content.strip()
