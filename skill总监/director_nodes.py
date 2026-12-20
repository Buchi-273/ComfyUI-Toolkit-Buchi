# -*- coding: utf-8 -*-
"""「不吃谢谢🙂-Skill总监」ComfyUI 全能工作流感知节点（V5）。

核心能力：
1. 画布全感知（Workflow-Aware）：通过 ComfyUI 隐藏输入 PROMPT，0ms 自动识别画布上的
   底模家族（Krea2/Flux2/Kontext/Qwen-Image/Edit/Wan2.2/LTX-2/H3/MOSS/SDXL 等）、
   管线形态（T2I/I2I/Edit/T2V/I2V/FLF2V）与已启用 LoRA 的触发词（兼容原生与 Buchi 智能节点）。
2. 两段式混合智能路由：0ms 画布+规则精准路由 + 模糊意图时轻量 LLM 语义分流（支持 2 步链式组合）。
3. 正交双层 Skill 拼装：Task Skill 正文 × 模型方言适配卡 × 画布 LoRA 触发词。
4. 正/负向双路输出：前两槽位（处理后文本、执行状态）100% 兼容老工作流，第 3 槽自动输出适配底模的负向提示词。
"""
import hashlib
import os
import time

from .core import (
    app_context,
    llm_adapter as _llm_adapter,
    local_gguf as _local_gguf,
    progress as _progress,
    smart_router as _smart_router,
    workflow_inspector as _wf_inspector,
)

_TASK_MODES = [
    "自动",
    "文生图优化",
    "图片反推",
    "改图编辑",
    "图生视频运镜",
    "视频提示词",
    "漫剧分镜",
]
_SERVICE_MODES = ["本地 GGUF（直连）", "全局默认", "Ollama", "OpenAI 兼容 API"]


class SkillDirectorNode(object):
    CATEGORY = "BUCHI"
    FUNCTION = "run"
    RETURN_TYPES = ("STRING", "STRING", "STRING")
    RETURN_NAMES = ("处理后文本", "执行状态", "负向提示词")
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        try:
            reg = app_context.registry()
            skills = [
                f"{e['id']} · {e['name']}"
                for e in reg.all_entries()
                if e.get("ok") and e.get("enabled") and not e.get("issues")
            ]
        except Exception:
            skills = []
        placeholder = "（点「刷新 Skill 列表」加载）"
        auto_opt = "（自动：按画布与内容智能匹配）"
        legacy_auto_opt = "（自动：按任务内容匹配）"
        # 同时兼容新旧自动占位符，防止老工作流报 Value not in list
        values = [auto_opt, legacy_auto_opt] + skills + [placeholder]
        found_ggufs = _local_gguf.list_gguf_models()
        gguf_list = [_local_gguf.AUTO_MODEL_OPTION] + (found_ggufs or ["（未在 models/LLM 找到 .gguf）"])
        return {
            "required": {
                "输入文本": ("STRING", {"multiline": True, "default": "", "forceInput": False}),
                "任务模式": (_TASK_MODES, {"default": "自动"}),
                "Skill选择": (values, {"default": auto_opt}),
                "模型服务": (_SERVICE_MODES, {"default": "本地 GGUF（直连）"}),
                "本地模型": (gguf_list, {"default": _local_gguf.AUTO_MODEL_OPTION}),
                "用完释放显存": ("BOOLEAN", {"default": True, "label_on": "立即释放", "label_off": "保持缓存"}),
                "过滤思考过程": ("BOOLEAN", {"default": True, "label_on": "开启", "label_off": "保留"}),
                "超时秒": ("INT", {"default": 120, "min": 10, "max": 600, "step": 10}),
                "输出长度": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 64}),
            },
            "optional": {
                "随机种子": ("INT", {
                    "default": 0, "min": 0, "max": 0xffffffffffffffff,
                    "tooltip": "0 表示固定缓存不重复烧 LLM；改数字或设 randomize 可重新生成不同版本。",
                }),
                "感知画布上下文": ("BOOLEAN", {
                    "default": True, "label_on": "自动感知", "label_off": "关闭",
                    "tooltip": "自动识别当前画布底模家族与 T2I/I2I/Edit/T2V/I2V 管线，并动态注入模型方言卡。",
                }),
                "自动融入LoRA触发词": ("BOOLEAN", {
                    "default": True, "label_on": "开启", "label_off": "关闭",
                    "tooltip": "自动读取当前画布已启用 LoRA 的触发词（含 Buchi 智能节点与 .civitai.info）并自然融入提示词。",
                }),
                "图片": ("IMAGE", {"tooltip": "可选：接 LoadImage 等图片源。连图后即使不打字也可直接执行反推或 I2V 运镜生成。"}),
                "文本": ("STRING", {
                    "forceInput": True,
                    "tooltip": "接上游文本（优先使用）；不接则用下面的「输入文本」框手打。",
                }),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    @staticmethod
    def _image_to_b64(tensor):
        """ComfyUI IMAGE 张量 [B,H,W,C] float0-1 → base64 PNG 列表（≤4张，长边压到1024提速）。"""
        import base64
        import io
        import numpy as np
        from PIL import Image
        arr = tensor.cpu().numpy()
        if arr.ndim == 3:
            arr = arr[None]
        out = []
        for a in arr[:4]:
            img = Image.fromarray((np.clip(a, 0.0, 1.0) * 255.0).astype("uint8"))
            if max(img.size) > 1024:
                img.thumbnail((1024, 1024))
            buf = io.BytesIO()
            img.save(buf, "PNG")
            out.append(base64.b64encode(buf.getvalue()).decode("utf-8"))
        return out

    @staticmethod
    def _extract_skill_body_and_temp(skill_info):
        """兼容提取 Skill 正文（body）与推荐温度（temperature）。"""
        info = skill_info or {}
        body = (info.get("body") or info.get("prompt") or info.get("description") or "").strip()
        extra = info.get("_extra") if isinstance(info.get("_extra"), dict) else {}
        raw_temp = extra.get("temperature") if extra.get("temperature") is not None else info.get("temperature")
        try:
            temp = float(raw_temp) if raw_temp is not None else 0.45
        except (TypeError, ValueError):
            temp = 0.45
        return body, temp

    @staticmethod
    def _is_auto_gguf(model_val):
        m = (model_val or "").strip()
        return (not m) or (m == _local_gguf.AUTO_MODEL_OPTION) or m.startswith("（")

    @staticmethod
    def _effective_max_tokens(raw_max, skill_id, wf_ctx):
        """对常规单图/改图任务收紧默认 max_tokens 防止啰嗦拖慢，长分镜与视频三段式保持完整上限。"""
        limit = int(raw_max or 1024)
        if limit <= 640:
            return limit
        long_skills = {"h3-video-prompt", "manju-storyboard", "video-shot-split", "i2v-motion-prompt"}
        pipe = ((wf_ctx or {}).get("pipeline") or "").lower()
        if skill_id in long_skills or pipe in ("t2v", "i2v", "flf2v"):
            return limit
        return min(limit, 640)

    def _build_light_llm_caller(self, 模型服务, 本地模型, 过滤思考过程, 随机种子, executor):
        """构造极简 LLM 回调，仅供第 2 层模糊语义路由兜底（max_tokens≈96）。"""
        if 模型服务 == "本地 GGUF（直连）":
            def _call_local(sys_p, usr_p, max_tokens=96, temperature=0.05):
                target_model = 本地模型
                if self._is_auto_gguf(target_model):
                    target_model, _ = _local_gguf.select_best_gguf(fast_only=True)
                if not target_model:
                    raise RuntimeError("未找到可用的本地 GGUF 模型")
                msgs = [
                    {"role": "system", "content": sys_p},
                    {"role": "user", "content": usr_p},
                ]
                return _local_gguf.chat_local_gguf(
                    target_model,
                    msgs,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    filter_think=True,
                    seed=int(随机种子 or 0),
                )
            return _call_local

        def _call_remote(sys_p, usr_p, max_tokens=96, temperature=0.05):
            cfg = dict(executor._cfg() or {})
            cfg["temperature"] = temperature
            out, _ = _llm_adapter.chat(cfg, sys_p, usr_p, max_tokens=max_tokens)
            return out
        return _call_remote

    @staticmethod
    def _inspect_runtime_context(prompt, extra_pnginfo, unique_id, load_triggers):
        """优先用执行时 API PROMPT 感知，若被剪枝或独立试跑未检出底模则自动回退 extra_pnginfo['workflow']。"""
        wf_ui = extra_pnginfo.get("workflow") if isinstance(extra_pnginfo, dict) else None
        ctx = None
        if isinstance(prompt, dict) and prompt:
            ctx = _wf_inspector.inspect_graph(
                prompt_dict=prompt,
                self_unique_id=unique_id,
                load_triggers=bool(load_triggers),
            )
        if (not ctx or (not ctx.get("family_id") and ctx.get("pipeline") == "unknown")) and isinstance(wf_ui, dict):
            ctx = _wf_inspector.inspect_graph(
                workflow_dict=wf_ui,
                self_unique_id=unique_id,
                load_triggers=bool(load_triggers),
            )
        return ctx or _wf_inspector.inspect_graph(prompt_dict=None)

    def run(
        self,
        输入文本,
        任务模式,
        Skill选择,
        模型服务,
        超时秒,
        输出长度,
        本地模型="",
        用完释放显存=True,
        过滤思考过程=True,
        随机种子=0,
        感知画布上下文=True,
        自动融入LoRA触发词=True,
        图片=None,
        文本=None,
        任务要求=None,
        unique_id=None,
        prompt=None,
        extra_pnginfo=None,
    ):
        prog = _progress.start(unique_id) if unique_id else None
        if prog:
            prog.update(note="感知画布与输入上下文…")

        # 1. 画布全感知（0ms，不占显存；支持 API PROMPT + extra_pnginfo['workflow'] 兜底）
        if 感知画布上下文:
            wf_ctx = self._inspect_runtime_context(prompt, extra_pnginfo, unique_id, 自动融入LoRA触发词)
        else:
            wf_ctx = _wf_inspector.inspect_graph(prompt_dict=None)
        wf_summary = _wf_inspector.format_summary(wf_ctx)

        # 2. 解析文本与图片输入
        linked = str(文本 or "").strip() if 文本 is not None else ""
        box = (输入文本 or "").strip()
        if linked:
            text = linked
            requirement = box or None
        else:
            text = box
            requirement = None

        images = self._image_to_b64(图片) if 图片 is not None else None
        if not text:
            if images:
                pipe = wf_ctx.get("pipeline") or "unknown"
                if pipe in ("i2v", "flf2v"):
                    text = "请观察这张首帧参考图，设计自然流畅的运镜与主体物理动态提示词，不要复述静态画面。"
                elif pipe == "edit":
                    text = "请观察参考图并生成保持主体一致性的高质量精细修图优化指令。"
                else:
                    text = "请仔细观察这张图片，输出高质量、可直接用于生图的详细提示词。"
            else:
                if prog:
                    prog.fail("输入为空：请连线「图片」或「文本」口，或在输入框填内容")
                raise RuntimeError("[Skill总监] 输入为空：请连线「图片」或「文本」口，或在输入框填内容")

        executor = app_context.executor()
        reg = app_context.registry()

        # 3. 解析手动选择
        placeholder = "（点「刷新 Skill 列表」加载）"
        manual_id = ""
        if Skill选择 and Skill选择 != placeholder and not Skill选择.startswith("（"):
            manual_id = Skill选择.split(" · ")[0].strip()

        # 4. 两段式混合智能路由
        light_caller = self._build_light_llm_caller(模型服务, 本地模型, 过滤思考过程, 随机种子, executor)
        plan = _smart_router.route_skill(
            text=text,
            requirement=requirement,
            has_image=bool(images),
            task_mode=任务模式,
            manual_skill_id=manual_id,
            wf_ctx=wf_ctx,
            registry=reg,
            enable_llm_router=True,
            llm_call_fn=light_caller,
        )
        steps = plan.get("steps") or []
        how = plan.get("how") or "自动"
        apply_dialect = bool(plan.get("apply_dialect", True)) and bool(感知画布上下文)

        if not steps:
            if prog:
                prog.fail("没匹配到可用 Skill，请手动选择")
            if not manual_id:
                raise RuntimeError("[Skill总监] 未选择 Skill：自动模式没匹配到，请点「刷新 Skill 列表」后手动选一个")
            raise RuntimeError("[Skill总监] Skill 不可用（可能已停用或删除）：%s" % manual_id)

        chain_label = " → ".join(steps)
        if prog:
            prog.update(skill=chain_label, pick=how, note=f"已路由：{chain_label}（{how}）| {wf_summary}")

        # 5. 执行 1~2 步 Skill 流水线
        t0 = time.time()
        cur_text = text
        cur_req = requirement
        last_service = ""
        last_model = ""
        last_ev = {}
        last_mis = None
        expect_dual = apply_dialect and bool(wf_ctx.get("needs_negative"))

        if 模型服务 == "本地 GGUF（直连）":
            resolved_model = 本地模型
            model_pick_note = ""
            if self._is_auto_gguf(resolved_model):
                resolved_model, model_pick_note = _local_gguf.select_best_gguf(
                    wf_ctx=wf_ctx,
                    text=text,
                    requirement=requirement or "",
                    has_image=bool(images),
                    task_mode=任务模式,
                    skill_ids=steps,
                )
                if not resolved_model:
                    raise RuntimeError("[Skill总监] models/LLM 下未找到任何 .gguf 模型文件")
            try:
                for idx, sid in enumerate(steps):
                    is_last = (idx == len(steps) - 1)
                    skill_info, _ = reg.get(sid)
                    base_body, temp = self._extract_skill_body_and_temp(skill_info)
                    sys_prompt = _smart_router.compose_system_prompt(
                        base_body,
                        wf_ctx,
                        apply_dialect=(apply_dialect and is_last),
                        inject_lora_triggers=bool(自动融入LoRA触发词),
                        enable_dual_output=(expect_dual and is_last),
                    )
                    user_text = cur_text if not cur_req else f"{cur_text}\n\n补充要求：{cur_req}"
                    step_images = images if idx == 0 else None
                    if step_images:
                        user_content = [{"type": "text", "text": user_text}]
                        for b64 in step_images:
                            user_content.append({
                                "type": "image_url",
                                "image_url": {"url": f"data:image/png;base64,{b64}"},
                            })
                    else:
                        user_content = user_text
                    messages = [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_content},
                    ]
                    step_max_tokens = self._effective_max_tokens(输出长度, sid, wf_ctx)
                    if prog:
                        m_short = os.path.basename(resolved_model)
                        prog.update(note=f"本地 GGUF 推理中（{idx + 1}/{len(steps)}：{sid} | {m_short}）…")
                    cur_text = _local_gguf.chat_local_gguf(
                        resolved_model,
                        messages,
                        max_tokens=step_max_tokens,
                        temperature=temp,
                        filter_think=bool(过滤思考过程),
                        seed=int(随机种子 or 0),
                    )
                    cur_req = None  # 补充要求只作用在第一步
                last_service = "本地GGUF"
                last_model = os.path.basename(resolved_model) + (f"（自动：{model_pick_note}）" if model_pick_note else "")
            except Exception as exc:
                ms = int((time.time() - t0) * 1000)
                try:
                    app_context.log().append(
                        chain_label, False, ms, error=str(exc),
                        service="local_gguf", model=os.path.basename(resolved_model or 本地模型),
                        text_len=len(text), source="node-gguf",
                    )
                except Exception:
                    pass
                if prog:
                    prog.fail(str(exc))
                raise
            finally:
                if 用完释放显存:
                    _local_gguf.unload_local_gguf()

            ms = int((time.time() - t0) * 1000)
            try:
                app_context.log().append(
                    chain_label, True, ms,
                    service="local_gguf", model=last_model,
                    text_len=len(text), source="node-gguf",
                )
            except Exception:
                pass
        else:
            # 远端 / Ollama / OpenAI 兼容 API（走统一 executor，注入方言卡与 LoRA 触发词）
            for idx, sid in enumerate(steps):
                is_last = (idx == len(steps) - 1)
                extra_sys = ""
                if apply_dialect and is_last:
                    # 只提取附加段（方言卡 + LoRA 触发词 + 双路协议），不重复基础正文
                    extra_sys = _smart_router.compose_system_prompt(
                        "",
                        wf_ctx,
                        apply_dialect=True,
                        inject_lora_triggers=bool(自动融入LoRA触发词),
                        enable_dual_output=expect_dual,
                    )
                result = executor.execute(
                    sid,
                    cur_text,
                    max_tokens=输出长度,
                    requirement=cur_req,
                    source="node",
                    images=(images if idx == 0 else None),
                    progress=prog,
                    extra_system=extra_sys or None,
                )
                if not result.get("ok"):
                    raise RuntimeError("[Skill总监] 执行失败 —— %s" % result.get("error", "未知错误"))
                cur_text = result["output"]
                if 过滤思考过程:
                    cur_text = _local_gguf.strip_think_tags(cur_text)
                cur_req = None
                last_service = result.get("service", "")
                last_model = result.get("model", "")
                last_ev = result.get("evidence") or {}
                last_mis = result.get("seg_mismatch")
            ms = int((time.time() - t0) * 1000)

        # 6. 正/负向双路解析 + 短触发词保底
        pos_out, neg_out = _smart_router.parse_dual_output(cur_text, wf_ctx, expect_dual=expect_dual)
        if apply_dialect and bool(自动融入LoRA触发词):
            pos_out = _smart_router.ensure_short_triggers(pos_out, wf_ctx)

        status = f"成功 · {ms}ms · {chain_label}（{how}） · 感知：{wf_summary} · {last_service} · {last_model}"
        if last_ev.get("sha256"):
            status += f" · 实调 {last_ev.get('model', '')}/{last_ev.get('chars', 0)}字#{last_ev['sha256']}"
        if last_mis:
            status += f" · ⚠ 段数不符：实际 {last_mis['got']} 段≠要求 {last_mis['expected']} 段"

        if prog:
            prog.update(phase="done", elapsed_ms=ms, skill=chain_label, pick=how, note=f"完成 · {ms}ms · {chain_label}")
        return {
            "ui": {"buchi_preview": [pos_out, status, neg_out, wf_summary]},
            "result": (pos_out, status, neg_out),
        }

    @classmethod
    def _tensor_fp(cls, t):
        try:
            import torch
            with torch.no_grad():
                f = t.detach().float()
                return "%s|%s|%s" % (tuple(f.shape), float(f.sum()), float(f.abs().sum()))
        except Exception:
            return repr(t)[:80]

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        h = hashlib.sha256()
        for k in sorted(kwargs):
            # 原始 prompt / extra_pnginfo / unique_id 不直接入指纹（避免拖动节点引发重跑）
            if k in ("unique_id", "prompt", "extra_pnginfo"):
                continue
            v = kwargs[k]
            h.update(("%s=" % k).encode("utf-8"))
            if k == "图片" and v is not None:
                for t in (v if isinstance(v, (list, tuple)) else [v]):
                    h.update(cls._tensor_fp(t).encode("utf-8"))
            elif isinstance(v, str):
                h.update(v.encode("utf-8", "replace"))
            else:
                h.update(repr(v).encode("utf-8", "replace"))
            h.update(b"\x00")

        # 仅把画布语义指纹（底模家族 + 管线 + 启用LoRA与触发词）纳入缓存判断
        if kwargs.get("感知画布上下文", True):
            try:
                ctx = cls._inspect_runtime_context(
                    kwargs.get("prompt"),
                    kwargs.get("extra_pnginfo"),
                    kwargs.get("unique_id"),
                    kwargs.get("自动融入LoRA触发词", True),
                )
                h.update(b"|wf:" + _wf_inspector.context_fingerprint(ctx).encode("utf-8"))
            except Exception:
                pass

        # Skill 文件 / 注册表 / 设置改动 → 指纹变，允许重跑
        try:
            cfg_dir = app_context.CONFIG_DIR
            reg_dir = app_context.REGISTRIES_DIR
            builtin_reg_dir = os.path.join(app_context.PLUGIN_ROOT, "registries")
            files = [os.path.join(cfg_dir, "settings.json")]
            for d in (reg_dir, builtin_reg_dir):
                if os.path.isdir(d):
                    for fn in os.listdir(d):
                        if fn.endswith(".json"):
                            files.append(os.path.join(d, fn))
            reg = app_context.registry()
            for e in reg.all_entries():
                f = (e or {}).get("file")
                if f:
                    files.append(f)
            for p in files:
                try:
                    h.update(b"|%s:%d" % (os.path.basename(p).encode("utf-8"), int(os.path.getmtime(p))))
                except OSError:
                    pass
        except Exception:
            pass
        return h.hexdigest()


NODE_CLASS_MAPPINGS = {"不吃谢谢🙂-Skill总监": SkillDirectorNode}
NODE_DISPLAY_NAME_MAPPINGS = {"不吃谢谢🙂-Skill总监": "不吃谢谢🙂-Skill总监（Buchi）"}
