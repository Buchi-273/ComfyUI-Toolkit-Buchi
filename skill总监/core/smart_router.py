# -*- coding: utf-8 -*-
"""两段式混合智能路由 + 正交双层提示词拼装引擎（Skill总监 V5）。

职责：
1. route_skill():
   - P1 用户手选 Skill
   - P2 用户指定任务模式
   - P3.1 显式文本指令（翻译/分段/风格提取/漫剧/拆分）—— 优先级高于画布，避免挡住用户明确需求
   - P3.2 画布管线感知（I2V/FLF2V/T2V/Edit/I2I/T2I + 底模家族）
   - P3.3 文本关键词规则（无画布或独立运行时）
   - P3.4 极简 LLM 语义分流兜底（仅当规则与画布均无高置信结论时启用，可支持 2 步链式组合）
2. compose_system_prompt():
   - 正交拼装：Task Skill 正文 + 模型方言适配卡 + 画布激活 LoRA 触发词 + 双路(正/负)协议
3. parse_dual_output():
   - 容错解析 [POSITIVE] / [NEGATIVE] 双路结果；解析失败则正文全归正向，负向回退到模型标准负向词。
"""
import json
import re

from . import local_gguf as _local_gguf

# 任务模式 → Skill id
TASK_MODE_SKILL = {
    "文生图优化": "prompt-optimize",
    "图片反推": "image-caption",
    "改图编辑": "image-edit-prompt",
    "文生视频": "h3-video-prompt",
    "图生视频运镜": "i2v-motion-prompt",
    "视频提示词": "h3-video-prompt",   # 保留旧版枚举值兼容老工作流
    "漫剧分镜": "manju-storyboard",
}

# 与出图/视频底模方言无关的纯文本工具类 Skill（不叠加模型方言/LoRA/负向协议）
_NON_GEN_SKILLS = {
    "prompt-translate",
    "text-segment",
    "manju-storyboard",
    "video-shot-split",
    "skill-optimize",
    "style-extract",
}

# 用户显式跨管线指令：即使画布是 Krea2 T2I，用户明说“翻译/分镜/提取风格”也要优先尊重
_EXPLICIT_INTENT_RULES = [
    (("翻译", "translate", "译成", "中译英", "英译中"), "prompt-translate"),
    (("提取风格", "共同风格", "同种风格", "风格提取", "统一风格", "extract style", "same style"), "style-extract"),
    (("首帧", "图片提示词", "image prompt"), "video-shot-split"),
    (("拆分", "分镜", "每5秒", "每 5 秒", "每段", "storyboard"), "video-shot-split"),
    (("分段", "切分", "空行"), "text-segment"),
    (("漫剧", "剧情", "故事脚本", "角色设定"), "manju-storyboard"),
]

# 编辑/改图意图词（用于连图场景下区分「改图」与「反推」）
_EDIT_INTENT_KWS = (
    "改成", "换成", "改为", "替换为", "替换成", "去掉", "移除", "删除", "擦除",
    "换衣服", "换背景", "换发型", "加一个", "加上", "局部修改", "改图", "修图",
    "p掉", "edit", "replace", "remove", "change the", "inpaint", "kontext",
)

# 图生视频动态意图词（用于连图场景下区分「I2V 动态」与「静态反推」）
_I2V_INTENT_KWS = (
    "图生视频", "i2v", "动起来", "让画面动", "运镜", "首尾帧", "flf2v",
    "镜头推进", "镜头拉远", "推镜头", "拉镜头", "摇镜头", "环绕镜头",
    "animate this", "camera pan", "dolly in", "motion prompt",
)

# 独立运行（无画布模型）时的关键词路由表
_TEXT_FALLBACK_RULES = [
    (("i2v", "图生视频", "首尾帧", "flf2v", "动起来", "运镜"), "i2v-motion-prompt"),
    (("h3", "h3视频", "minimax", "海螺视频", "文生视频", "t2v", "wan2.2", "wan2.1", "ltx-2", "ltx2", "视频提示词", "视频prompt", "video prompt"), "h3-video-prompt"),
    (("千问改图", "千问编辑", "qwen-image-edit", "qwen edit", "kontext", "编辑", "改图", "局部修改", "换背景", "换衣服", "去掉", "移除", "edit", "inpaint"), "image-edit-prompt"),
    (("千问image", "千问 image", "qwen image", "qwen-image", "image2.1", "image 2.1", "图像2.1"), "qwen-image21-prompt"),
    (("krea2", "krea 2", "krea_2", "krea-2", "克莱因2", "克莱因 2"), "krea2-image-prompt"),
    (("krea", "klein", "克莱因"), "krea-klein-prompt"),
    (("反推", "看图", "caption", "描述这张", "write a prompt for this image"), "image-caption"),
    (("风格", "style"), "style-extract"),
    (("文生图", "生图", "画一张", "画一张图", "画个", "flux", "sdxl", "stable diffusion"), "prompt-optimize"),
    (("优化", "润色", "扩写", "重写", "prompt"), "prompt-optimize"),
]

_MOSS_KWS = (
    "moss-image", "moss image", "mossimage", "moss_image", "openmoss",
    "moss生图", "moss 生图", "moss提示词", "moss 提示词",
    "moss模型", "moss 模型", "moss工作流", "moss 工作流", "moss文生图", "moss 文生图",
)
_MOSS_CTX = ("提示词", "prompt", "生图", "文生图", "出图", "工作流", "模型", "model", "comfy", "caption", "layout", "海报", "排版")
_MOSS_NOT = ("moss-covered", "moss covered", "mossy", "covered in moss", "growing moss", "苔藓")

# 复合意图快检（例如：先扩写再翻译 / 看图反推再改成红裙子）
_CHAIN_TRANSLATE_KWS = ("并翻译", "再翻译", "顺便翻译", "然后翻译", "译成英文", "翻成英文", "输出英文版")


def _match_kw(low, kws):
    return any(kw in low for kw in kws)


def _rule_pick_from_text(text, has_image):
    low = (text or "").lower()
    if any(kw in low for kw in _MOSS_KWS):
        return "moss-image-prompt"
    if ("moss" in low and not any(n in low for n in _MOSS_NOT)
            and any(ctx in low for ctx in _MOSS_CTX)):
        return "moss-image-prompt"
    for kws, sid in _TEXT_FALLBACK_RULES:
        if _match_kw(low, kws):
            return sid
    if has_image:
        return "image-caption"
    return None


def _llm_semantic_route(user_text, has_image, wf_ctx, skill_entries, llm_call_fn):
    """第 2 层语义兜底：用极简 JSON 让本地/云端 LLM 从可用 Skill 列表里选最佳 Skill（或 2 步链）。
    返回 (skill_ids_list, reason) 或 (None, "")。"""
    if not llm_call_fn or not skill_entries:
        return None, ""
    valid_ids = [e["id"] for e in skill_entries if e.get("ok") and e.get("enabled") and not e.get("issues")]
    if not valid_ids:
        return None, ""
    catalog_lines = []
    for e in skill_entries:
        if e["id"] not in valid_ids:
            continue
        desc = str(e.get("description") or e.get("name") or "").strip()[:60]
        catalog_lines.append(f"- {e['id']}: {desc}")
    catalog = "\n".join(catalog_lines)
    ctx_line = (
        f"画布底模={wf_ctx.get('family_name') or '未知'}, "
        f"画布管线={wf_ctx.get('pipeline') or 'unknown'}, "
        f"是否连图={'是' if has_image else '否'}"
    )
    sys_p = (
        "你是 ComfyUI Skill 路由分类器。根据用户输入和画布状态，从下方 Skill 清单中选择最合适的 1 个 Skill"
        "（仅当用户明确要求先执行A再执行B时才选2个）。\n"
        "严格只输出一行 JSON，不要任何解释或代码块，格式：{\"skills\":[\"skill-id\"],\"reason\":\"简短理由\"}\n\n"
        f"可用 Skill 清单：\n{catalog}"
    )
    usr_p = f"状态：{ctx_line}\n用户输入：{(user_text or '')[:400]}"
    try:
        raw = llm_call_fn(sys_p, usr_p, max_tokens=96, temperature=0.05)
        raw = _local_gguf.strip_think_tags(raw)
        m = re.search(r"\{[\s\S]*\}", raw)
        if not m:
            return None, ""
        obj = json.loads(m.group(0))
        picked = obj.get("skills")
        if isinstance(picked, str):
            picked = [picked]
        if not isinstance(picked, list):
            return None, ""
        cleaned = [s for s in picked if isinstance(s, str) and s in valid_ids][:2]
        if cleaned:
            return cleaned, str(obj.get("reason") or "语义识别").strip()[:30]
    except Exception:
        pass
    return None, ""


def route_skill(text, requirement, has_image, task_mode, manual_skill_id, wf_ctx,
                registry, enable_llm_router=True, llm_call_fn=None):
    """综合决策返回 dict:
    {
      "steps": [skill_id, ...],   # 1个或2个（链式组合）
      "how": "决策方式说明",
      "reason": "详细依据",
      "apply_dialect": bool,      # 是否叠加画布模型方言卡
    }
    """
    def usable(sid):
        if not sid:
            return False
        info, _ = registry.get(sid)
        return info is not None

    combined = ((text or "") + " " + (requirement or "")).strip()
    low = combined.lower()
    pipe = (wf_ctx or {}).get("pipeline") or "unknown"
    fam_id = (wf_ctx or {}).get("family_id") or ""
    pref = (wf_ctx or {}).get("preferred_skill") or ""

    # ---- P1: 用户手动指定 Skill ----
    if manual_skill_id and usable(manual_skill_id):
        return {
            "steps": [manual_skill_id],
            "how": "手动指定",
            "reason": f"手动选定 {manual_skill_id}",
            "apply_dialect": manual_skill_id not in _NON_GEN_SKILLS,
        }

    # ---- P2: 用户手动指定任务模式 ----
    if task_mode and task_mode != "自动":
        sid = TASK_MODE_SKILL.get(task_mode)
        if sid and usable(sid):
            return {
                "steps": [sid],
                "how": f"任务模式·{task_mode}",
                "reason": f"按任务模式映射 {sid}",
                "apply_dialect": sid not in _NON_GEN_SKILLS,
            }

    # ---- P3.1: 显式跨管线文本指令（翻译 / 分镜 / 风格提取 / 分段 / 漫剧） ----
    # 注意：如果用户说“扩写并翻译成英文”，走链式组合而不是单纯翻译
    want_chain_translate = _match_kw(low, _CHAIN_TRANSLATE_KWS) and not low.startswith(("翻译", "translate"))
    if not want_chain_translate:
        for kws, sid in _EXPLICIT_INTENT_RULES:
            if _match_kw(low, kws) and usable(sid):
                return {
                    "steps": [sid],
                    "how": "自动·显式指令",
                    "reason": f"命中显式意图 → {sid}",
                    "apply_dialect": False,
                }

    # ---- P3.2: 连图场景下的细粒度意图（改图 vs I2V vs 风格提取 vs 静态反推） ----
    if has_image:
        if _match_kw(low, _I2V_INTENT_KWS) or pipe in ("i2v", "flf2v"):
            sid = "i2v-motion-prompt" if usable("i2v-motion-prompt") else "h3-video-prompt"
            if usable(sid):
                return {
                    "steps": [sid],
                    "how": "自动·画布I2V感知" if pipe in ("i2v", "flf2v") else "自动·动态意图",
                    "reason": f"图生视频场景，严禁静态复述 → {sid}",
                    "apply_dialect": True,
                }
        if _match_kw(low, _EDIT_INTENT_KWS) or pipe == "edit":
            if usable("image-edit-prompt"):
                return {
                    "steps": ["image-edit-prompt"],
                    "how": "自动·画布改图感知" if pipe == "edit" else "自动·改图意图",
                    "reason": "检测到图像编辑指令/改图管线 → image-edit-prompt",
                    "apply_dialect": True,
                }
        if usable("image-caption"):
            steps = ["image-caption"]
            if want_chain_translate and usable("prompt-translate"):
                steps.append("prompt-translate")
            return {
                "steps": steps,
                "how": "自动·视觉反推" + (f"+{fam_id}方言" if fam_id else ""),
                "reason": "已连参考图 → 反推画面提示词",
                "apply_dialect": True,
            }

    # ---- P3.3: 画布管线感知自动路由（核心：无须用户手写模型名！） ----
    if pipe in ("i2v", "flf2v"):
        sid = "i2v-motion-prompt" if usable("i2v-motion-prompt") else "h3-video-prompt"
        if usable(sid):
            return {
                "steps": [sid],
                "how": f"自动·画布感知({pipe.upper()})",
                "reason": f"感知到 {wf_ctx.get('family_name') or '视频'} {pipe.upper()} 工作流 → {sid}",
                "apply_dialect": True,
            }
    if pipe == "t2v":
        sid = pref if (pref and usable(pref)) else "h3-video-prompt"
        if usable(sid):
            return {
                "steps": [sid],
                "how": "自动·画布感知(T2V)",
                "reason": f"感知到 {wf_ctx.get('family_name') or '视频'} T2V 工作流 → {sid}",
                "apply_dialect": True,
            }
    if pipe == "edit":
        if usable("image-edit-prompt"):
            return {
                "steps": ["image-edit-prompt"],
                "how": "自动·画布感知(Edit)",
                "reason": f"感知到 {wf_ctx.get('family_name') or '改图'} 编辑工作流 → image-edit-prompt",
                "apply_dialect": True,
            }
    if pipe in ("t2i", "i2i"):
        # 若用户在输入里明确点名了改图意图（例如 i2i 局部重绘）
        if pipe == "i2i" and _match_kw(low, _EDIT_INTENT_KWS) and usable("image-edit-prompt"):
            return {
                "steps": ["image-edit-prompt"],
                "how": "自动·画布感知(I2I改图)",
                "reason": "I2I 重绘 + 改图指令 → image-edit-prompt",
                "apply_dialect": True,
            }
        sid = pref if (pref and usable(pref)) else "prompt-optimize"
        if usable(sid):
            steps = [sid]
            if want_chain_translate and usable("prompt-translate"):
                steps.append("prompt-translate")
            return {
                "steps": steps,
                "how": f"自动·画布感知({wf_ctx.get('family_name') or pipe.upper()})",
                "reason": f"感知到 {wf_ctx.get('family_name') or pipe.upper()} → {sid}",
                "apply_dialect": True,
            }

    # ---- P3.4: 独立运行（画布未接出图/视频模型）→ 文本关键词规则 ----
    kw_sid = _rule_pick_from_text(combined, has_image)
    if kw_sid and usable(kw_sid):
        steps = [kw_sid]
        if want_chain_translate and kw_sid != "prompt-translate" and usable("prompt-translate"):
            steps.append("prompt-translate")
        return {
            "steps": steps,
            "how": "自动·关键词匹配",
            "reason": f"独立运行关键词命中 → {' → '.join(steps)}",
            "apply_dialect": kw_sid not in _NON_GEN_SKILLS,
        }

    # ---- P3.5: 第 2 层 LLM 语义分流兜底（仅当规则和画布都没命中时烧 ~60 tokens） ----
    if enable_llm_router and llm_call_fn and len(combined) >= 4:
        llm_steps, llm_reason = _llm_semantic_route(
            combined, has_image, wf_ctx or {}, registry.all_entries(), llm_call_fn
        )
        if llm_steps:
            return {
                "steps": llm_steps,
                "how": "自动·LLM语义路由",
                "reason": f"{llm_reason} → {' → '.join(llm_steps)}",
                "apply_dialect": llm_steps[-1] not in _NON_GEN_SKILLS,
            }

    # ---- P3.6: 终极安全兜底 ----
    fallback = "prompt-optimize" if usable("prompt-optimize") else None
    return {
        "steps": [fallback] if fallback else [],
        "how": "自动兜底",
        "reason": "通用提示词优化兜底",
        "apply_dialect": True,
    }


def compose_system_prompt(base_prompt, wf_ctx, apply_dialect=True,
                          inject_lora_triggers=True, enable_dual_output=False):
    """正交双层拼装：基础 Skill + 模型方言适配卡 + 画布 LoRA 触发词 + 双路正/负协议。
    当 base_prompt 为空字符串时，仅返回附加指令段（供远端 executor 追加使用）。"""
    parts = []
    if base_prompt is None:
        parts.append("你是一个专业的 AI 提示词专家。")
    elif str(base_prompt).strip():
        parts.append(str(base_prompt).strip())
    wf_ctx = wf_ctx or {}

    # 1. 模型方言适配卡
    if apply_dialect and wf_ctx.get("dialect_prompt"):
        parts.append(wf_ctx["dialect_prompt"].strip())

    # 2. 画布激活 LoRA 触发词注入
    if apply_dialect and inject_lora_triggers:
        trigs = wf_ctx.get("lora_triggers") or []
        loras = wf_ctx.get("loras") or []
        if trigs:
            lora_notes = []
            for lr in loras[:4]:
                if lr.get("triggers"):
                    seg = f"{', '.join(lr['triggers'][:4])}"
                    if lr.get("note"):
                        seg += f"（用途：{lr['note'][:40]}）"
                    lora_notes.append(seg)
            parts.append(
                "【画布已启用 LoRA 触发词（必须自然融入正向提示词中，切勿遗漏、切勿生硬列清单）】\n"
                + "；".join(lora_notes)
            )

    # 3. 正/负向双路协议（仅当目标模型需要负向词，例如 SDXL/SD1.5/Wan/H3/LTX）
    if apply_dialect and enable_dual_output and wf_ctx.get("needs_negative"):
        parts.append(
            "【双路输出格式（必须严格遵守）】\n"
            "请按以下两段标签输出，不要添加任何多余解释或 Markdown 代码块：\n"
            "[POSITIVE]\n<正向提示词正文>\n"
            "[NEGATIVE]\n<针对当前主体与画风的精简负向提示词>"
        )

    return "\n\n".join(p for p in parts if p)


_POS_NEG_RE = re.compile(
    r"\[POSITIVE\]\s*([\s\S]*?)\s*\[NEGATIVE\]\s*([\s\S]*)$",
    re.IGNORECASE,
)


def parse_dual_output(raw_text, wf_ctx, expect_dual=False):
    """解析双路输出 → (positive_prompt, negative_prompt)。
    - 若目标底模不需要负向词（如 Flux/Krea2/MOSS），直接返回 (clean_text, "")。
    - 若需要负向词且模型按 [POSITIVE]/[NEGATIVE] 输出，精准拆分；
    - 若 4B 小模型漏写了标签，正文全部保底作为正向，负向自动回退到该底模标准默认负向词。
    """
    text = (raw_text or "").strip()
    wf_ctx = wf_ctx or {}
    if not expect_dual or not wf_ctx.get("needs_negative"):
        # 万一模型误吐了 [POSITIVE] 标签也顺手剥干净
        m = _POS_NEG_RE.search(text)
        if m:
            return m.group(1).strip(), ""
        text = re.sub(r"^\[POSITIVE\]\s*", "", text, flags=re.IGNORECASE).strip()
        return text, ""

    m = _POS_NEG_RE.search(text)
    if m:
        pos = m.group(1).strip()
        neg = m.group(2).strip()
        if not neg:
            neg = wf_ctx.get("default_negative") or ""
        return pos, neg

    # 兼容中文写法 "正向提示词：... 负向提示词：..."
    m_zh = re.search(
        r"(?:正向提示词|Positive\s*Prompt)\s*[:：]\s*([\s\S]*?)\s*(?:负向提示词|负面提示词|Negative\s*Prompt)\s*[:：]\s*([\s\S]*)$",
        text,
        re.IGNORECASE,
    )
    if m_zh:
        return m_zh.group(1).strip(), (m_zh.group(2).strip() or wf_ctx.get("default_negative") or "")

    # 容错回退：不丢弃正向正文，负向用底模标准负向兜底
    clean_pos = re.sub(r"^\[POSITIVE\]\s*", "", text, flags=re.IGNORECASE).strip()
    return clean_pos, (wf_ctx.get("default_negative") or "")


def ensure_short_triggers(pos_text, wf_ctx):
    """短触发词保底检查：4B 小模型偶发遗漏短触发词 token（如 r34l1sm / midjourney）时自动前置补齐。
    长句描述型触发词（长度>24或词数>3）由 LLM 自然融合，不做硬拼接。"""
    text = (pos_text or "").strip()
    if not text or not isinstance(wf_ctx, dict):
        return text
    trigs = wf_ctx.get("lora_triggers") or []
    if not trigs:
        return text
    low = text.lower()
    missing = []
    for t in trigs:
        ts = str(t or "").strip()
        if not ts or len(ts) > 24 or len(ts.split()) > 3:
            continue
        if ts.lower() not in low:
            missing.append(ts)
    if not missing:
        return text
    prefix = ", ".join(missing)
    # 保护 MiniMax-H3 官方三段字段头：若以 integrated_multimodal_description: 开头，插入其字段正文内
    m_h3 = re.match(r"^(integrated_multimodal_description\s*:\s*(?:\[Shot\s*\d+\]\s*)?)", text, re.IGNORECASE)
    if m_h3:
        head = m_h3.group(1)
        return f"{head}{prefix}, {text[len(head):]}"
    return f"{prefix}, {text}"
