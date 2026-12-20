# -*- coding: utf-8 -*-
"""Skill 执行器：加载 Skill → 自动匹配模型 → 组提示词 → 真实调用 LLM → 记日志。

控制台「快速测试」、Skill「手动测试」、ComfyUI 节点「执行」
全部走同一个 execute()，保证行为一致。

模型解析（core.model_matcher，优先级高→低）：
  用户手动覆盖 skill_models > Skill 自带 recommended_model >
  注册表按 task_types 自动匹配 > 全局模型。
"""
from . import config_manager, llm_adapter, long_text, model_matcher

import math
import re
import time

_CN_NUM = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
           "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _split_plan(requirement, text=None):
    """解析用户的拆分意图 → (mode, expected)。
    mode: "shots"（按原文镜头）/ "time"（按时长或指定段数）/ None（没说清 → 交给 Skill 默认）。
    用户点名什么方式就走什么方式——不在 Skill 里写死优先级。"""
    req = requirement or ""
    # 用户点名按镜头/分镜 → shots 模式，段数 = 原文去重镜头数
    if re.search(r"(按|依照|根据).{0,6}(镜头|分镜)|(镜头|分镜)来", req):
        if text:
            ids = set()
            for m in re.finditer(r"\[?Shot\s*(\d+)\b|镜头\s*([0-9一二两三四五六七八九十]+)",
                                 text, re.I):
                raw = m.group(1) or m.group(2)
                ids.add(int(raw) if (raw or "").isdigit() else _CN_NUM.get(raw, 0))
            ids.discard(0)
            return ("shots", len(ids) if len(ids) >= 2 else None)
        return ("shots", None)
    # 点名按时长/段数 → time 模式
    nums = re.findall(r"(\d+)\s*(?:s|S|秒)", req)
    if len(nums) >= 2:
        total, per = int(nums[-2]), int(nums[-1])
        if total > 0 and per > 0:
            return ("time", max(1, math.ceil(total / per)))
    # 「拆分成一段一段的」这类口语不是要 1 段：后面紧跟"一段"的一律不算数
    m = re.search(r"[分拆划]成\s*([0-9一二两三四五六七八九十]+)\s*段(?!\s*一\s*段)", req)
    if m:
        raw = m.group(1)
        got = int(raw) if raw.isdigit() else _CN_NUM.get(raw)
        if got and got > 1:
            return ("time", got)
    # 只说了「5s一段」/「每5秒」：总时长从输入文本里找（取最大秒数，避免误匹配单段时长）
    m = (re.search(r"[分拆划]成?\s*(\d+)\s*(?:s|S|秒)一段", req)
         or re.search(r"每\s*(\d+)\s*(?:s|S|秒)", req))
    if m and text:
        per = int(m.group(1))
        totals = [int(x) for x in re.findall(r"(\d{1,3})\s*(?:s|S|秒)", text or "")]
        totals = [t for t in totals if t > per]  # 总时长必须大于单段时长
        if per > 0 and totals:
            return ("time", max(1, math.ceil(max(totals) / per)))
    return (None, None)


def _expected_segments(requirement, text=None):
    """兼容包装：只要期望段数（不区分模式）。"""
    return _split_plan(requirement, text)[1]


def _split_instruction(mode, expected):
    """把拆分意图变成注入 system_prompt 的最高优先级指令（用户点名 > Skill 默认规则）。
    多段时每段开头标时长（如「[2s] 」）——用户要拿每段去生视频，得知道这段几秒。"""
    dur = ("每段开头用方括号标注该段时长（秒），如「[2s] 」；"
           "时长从原文时间码推算（结束-开始），推算不出就不标；")
    if mode == "shots":
        line = ("【拆分方式（用户点名，最高优先级）】按原文已有的镜头标记切分：一镜一段")
        if expected:
            line += "，正好 %d 段，不合并、不拆分、不增不减" % expected
        line += "；" + dur + "用户提到的秒数只作节奏参考，不是切段依据；输出里不要写镜头标记本身。"
        return line
    if mode == "time" and expected:
        return ("【拆分方式（用户点名，最高优先级）】按用户指定的时长/段数切分："
                "正好 %d 段，不多不少；忽略原文的镜头标记，按时间进度覆盖全片；"
                "每段开头用方括号标注该段时长（秒），如「[5s] 」。" % expected)
    # 用户没点名切分方式（框里空着/只说要拆）：方式交给 Skill 自己判断，
    # 但「每段多少秒」是硬需求 —— 用户要拿单段直接去生视频，卡名上得看得见时长。
    # 所以格式这条无条件注入。
    return ("【输出格式（必须遵守）】" + dur +
            "原文只给总时长、没给时间码时，按 总时长÷段数 均分后标注；"
            "两者都没有就不标。每段之间空一行。")


def _count_segments(text):
    return len([p for p in re.split(r"\n\s*\n", text or "") if p.strip()])


# 模型常把时长写成「【2s】」「（2s）」「(2s)」：统一成 [2s]，
# 前端只认这一种写法（拆分建卡时把它挪进卡名）。
_DUR_TAG = re.compile(r"^[ \t]*[【\[（(][ \t]*(\d+(?:\.\d+)?)[ \t]*[sS秒][ \t]*[】\]）)][ \t]*",
                      re.M)


def _normalize_dur_tags(text):
    return _DUR_TAG.sub(lambda m: "[%ss] " % m.group(1), text or "")


class Executor(object):
    def __init__(self, registry, config_dir, log, registries_dir=None):
        self.registry = registry
        self.config_dir = config_dir
        self.log = log
        self.registries_dir = registries_dir  # None 时由 app_context 注入；测试可不传

    def _cfg(self):
        return config_manager.load(self.config_dir)

    def resolve_model(self, skill_id, cfg=None):
        """解析某 Skill 当前应使用的模型。返回 matcher 的 dict 或 None（Skill 不存在）。"""
        info, _ = self.registry.get(skill_id)
        if info is None:
            return None
        return model_matcher.resolve(self.registries_dir or "", info,
                                     cfg if cfg is not None else self._cfg())

    @staticmethod
    def _chat(eff, system_prompt, user_text, tokens, imgs):
        """单次 LLM 调用。返回 (out, ms)。"""
        if imgs:
            return llm_adapter.chat(eff, system_prompt, user_text,
                                    max_tokens=tokens, images=imgs)
        return llm_adapter.chat(eff, system_prompt, user_text, max_tokens=tokens)

    def _run_part(self, eff, system_prompt, user_text, tokens, imgs, expected):
        """跑一块（或整段）：带段数硬校验重试。返回 (out, ms, seg_mismatch)；
        seg_mismatch = 重试用尽仍不达标时的实际段数（达标或无校验为 None）。失败抛 LLMError。"""
        attempt_no = 0
        ms_total = 0
        while True:
            attempt_no += 1
            out, ms = self._chat(eff, system_prompt, user_text, tokens, imgs)
            ms_total += ms
            got = _count_segments(out)
            if expected and attempt_no <= 3 and got != expected:
                system_prompt += ("\n\n【重要纠正（上次输出不合格）】你上次的输出被分成 %d 段，"
                                  "但要求是**正好 %d 段**。请重新输出完整结果：必须正好 %d 段，"
                                  "段与段之间用一个空行，其余规则不变。"
                                  % (got, expected, expected))
                continue
            return out, ms_total, ({"got": got, "expected": expected}
                                   if (expected and got != expected) else None)

    def execute(self, skill_id, text, max_tokens=None, source="console",
                requirement=None, images=None, progress=None, extra_system=None):
        """执行一个 Skill。返回 dict：
        {ok, output, ms, skill, service, model, error}
        失败时 ok=False 且 error 为「分类：原因（恢复建议：…）」；绝不伪造成功。
        requirement：用户本次的额外要求（追加到 Skill 规则之后，作为系统指令的一部分）。
        images：base64 列表（视觉类 Skill 用，可空）。
        progress：可选进度上报器（core.progress.Progress），执行期间 update(**kw)；
        长文自动分块：纯文本超过 chunk_threshold_chars（默认 8000 字）时，
        先程序切块（标题行/空行/句子边界），逐块调用（每块告知"第 i/N 块" +
        按字符权重分配的期望段数 + 块级段数校验），结果空行拼接 —— 无需人工干预。
        """
        text = (text or "").strip()
        if not text:
            self.log.append(skill_id, False, 0, error="输入文本为空", source=source)
            return {"ok": False, "output": "", "ms": 0, "skill": skill_id,
                    "error": "输入文本为空"}
        info, why = self.registry.get(skill_id)
        if info is None:
            self.log.append(skill_id, False, 0, error=why, source=source)
            return {"ok": False, "output": "", "ms": 0, "skill": skill_id, "error": why}
        cfg = self._cfg()
        tokens = int(max_tokens) if max_tokens else cfg.get("max_output_tokens", 1024)
        # ---- 模型自动匹配（手动覆盖 > Skill 推荐 > 注册表 > 全局）----
        eff = dict(cfg)
        match = model_matcher.resolve(self.registries_dir or "", info, cfg)
        used_model = cfg.get("model", "")
        if match and match.get("model"):
            eff["model"] = match["model"]
            used_model = match["model"]
        # 视觉类 Skill 的拦截：需要看图但解析出的模型不具备视觉能力 → 明确报错
        if match and match.get("vision_needed") and not match.get("vision_ok"):
            msg = ("该 Skill 需要图片输入与视觉模型，当前模型（%s）不具备视觉能力；"
                   "请在快速测试里更换模型（会自动记住），或在模型服务页开启视觉能力"
                   % (used_model or "未配置"))
            self.log.append(skill_id, False, 0, error=msg, source=source)
            return {"ok": False, "output": "", "ms": 0, "skill": skill_id, "error": msg}
        system_prompt = info.get("body") or ""
        if not system_prompt:
            # 有 frontmatter 没正文 → 也能跑，但以 description 兜底，并明确不保证效果
            system_prompt = info.get("description", "")
        if extra_system and str(extra_system).strip():
            system_prompt += "\n\n" + str(extra_system).strip()
        req = (requirement or "").strip()
        if req:
            system_prompt += "\n\n【本次额外要求（用户提出，优先级最高）】\n" + req
        extra = info.get("_extra") or {}
        # 低温度（结构类任务减少随机）：SKILL.md frontmatter temperature
        if extra.get("temperature") is not None:
            try:
                eff["temperature"] = float(extra["temperature"])
            except (TypeError, ValueError):
                pass
        # 段数硬校验 + 拆分方式：frontmatter segment_split: true 时启用。
        # 先解析用户要求里的拆分意图（按镜头/按时长/按段数），把意图作为
        # 最高优先级指令注入 system_prompt —— 用户点名什么方式就走什么方式，
        # 不在 Skill 里写死优先级；没说清才交给 Skill 默认规则。
        seg_skill = bool(extra.get("segment_split"))
        split_mode, expected = _split_plan(req, text) if seg_skill else (None, None)
        if seg_skill:
            # 即使用户没点名方式（split_mode=None）也要注入「每段标时长」的格式要求
            system_prompt += "\n\n" + (_split_instruction(split_mode, expected) or "")
        if seg_skill and expected and not images:
            # 输出预算自适应：期望 N 段 → 每段约 500 token（首帧提示词很长），
            # 节点上的「输出长度」小于需求时自动抬高（上限 8192）——
            # 否则模型写到一半被硬截断，段数永远凑不齐，纠错重试也救不回
            tokens = max(tokens, min(8192, expected * 500 + 256))
        imgs = [str(x) for x in (images or []) if x]
        seg_mismatch = None  # 重试用尽仍段数不达标时的实际段数（明报，不静默）
        # ---- 长文自动分块（仅纯文本；带图/视觉任务不分块）----
        try:
            threshold = int(cfg.get("chunk_threshold_chars", 8000))
        except (TypeError, ValueError):
            threshold = 8000
        if imgs or threshold <= 0 or len(text) <= threshold or (
                # 段数校验类任务：段数是全文语义，切块必然破坏它（实测 4B 模型逐块守不住，
                # 纠错重试也救不回）。只要文本单次上下文装得下（≤3×阈值）就绝不切块 ——
                # 不管期望段数有没有解析出来（用户说法千变万化，解析失败是常态不是例外）
                seg_skill and len(text) <= 3 * threshold):
            # 单次调用
            if progress:
                progress.update(phase="run", skill=skill_id, model=used_model,
                                blocks_total=1, blocks_done=0,
                                note="模型调用中…")
            try:
                out, ms, seg_mismatch = self._run_part(eff,
                                                       system_prompt, text, tokens, imgs, expected)
            except llm_adapter.LLMError as e:
                if progress:
                    progress.fail(str(e))
                self.log.append(skill_id, False, 0, error=str(e),
                                service=cfg.get("service_type", ""), model=used_model,
                                text_len=len(text), source=source)
                return {"ok": False, "output": "", "ms": 0, "skill": skill_id, "error": str(e)}
        else:
            blocks = long_text.split_blocks(text)
            counts = None
            if expected:
                if len(blocks) > 1 and expected >= len(blocks):
                    _, counts = long_text.distribute_counts(
                        expected, [len(b) for b in blocks])
                else:
                    counts = [1] * len(blocks)
            n = len(blocks)
            parts = []
            ms = 0
            if progress:
                progress.update(phase="run", skill=skill_id, model=used_model,
                                blocks_total=n, blocks_done=0,
                                note="长文已切 %d 块，逐块处理中…" % n)
            for i, part in enumerate(blocks):
                sys_p = system_prompt
                note = ("\n\n【分块处理】长文已切成 %d 块，这是第 %d/%d 块。"
                        "只处理本块内容，输出只针对本块；不要总结全文、不要输出其他块。"
                        % (n, i + 1, n))
                if counts:
                    note += "本块应输出正好 %d 段。" % counts[i]
                sys_p += note
                blk_expected = counts[i] if counts else None
                # 输出长度自适应：块越长给的输出预算越大（上限 8192）
                blk_tokens = max(tokens, min(8192, int(len(part) * 1.2) + 256))
                if progress:
                    progress.update(phase="run", skill=skill_id, model=used_model,
                                    blocks_total=n, blocks_done=i,
                                    note="第 %d/%d 块模型调用中…" % (i + 1, n))
                try:
                    out_i, ms_i, blk_mis = self._run_part(eff,
                                                          sys_p, part, blk_tokens, imgs,
                                                          blk_expected)
                except llm_adapter.LLMError as e:
                    if progress:
                        progress.fail("第 %d/%d 块失败：%s" % (i + 1, n, e))
                    self.log.append(skill_id, False, ms, error=str(e),
                                    service=cfg.get("service_type", ""), model=used_model,
                                    text_len=len(text), source=source)
                    return {"ok": False, "output": "", "ms": ms, "skill": skill_id,
                            "error": "第 %d/%d 块失败：%s" % (i + 1, n, e)}
                if blk_mis and seg_mismatch is None:
                    seg_mismatch = {"got": blk_mis,
                                    "expected": blk_expected}  # 首个不达标块
                parts.append(out_i)
                ms += ms_i
                if progress:
                    done = i + 1
                    eta = int((ms / done) * (n - done) / 1000) if done < n else 0
                    progress.update(phase="run", skill=skill_id, model=used_model,
                                    blocks_total=n, blocks_done=done,
                                    elapsed_ms=ms, eta_sec=eta,
                                    note="已完成 %d/%d 块" % (done, n))
            out = "\n\n".join(parts)
        out = _normalize_dur_tags(out)  # 时长标签写法统一成 [2s]
        if progress:
            progress.update(phase="done", skill=skill_id, model=used_model,
                            elapsed_ms=ms,
                            seg_count=len([p for p in re.split(r"\n\s*\n", out) if p.strip()]),
                            note=("完成，⚠ 段数不符：实际 %d 段≠要求 %d 段"
                                  % (seg_mismatch["got"], seg_mismatch["expected"]))
                            if seg_mismatch else "完成")
        svc_name = "Ollama" if cfg.get("service_type") == "ollama" else "OpenAI 兼容 API"
        self.log.append(skill_id, True, ms, service=svc_name, model=used_model,
                        text_len=len(text), source=source)
        return {"ok": True, "output": out, "ms": ms, "skill": skill_id,
                "service": svc_name, "model": used_model, "error": None,
                "seg_mismatch": seg_mismatch,
                # 真实调用证据：证明 output 来自模型请求，不是兜底/示例文本
                "evidence": llm_adapter.last_call()}

    def service_test(self, verify_generation=True):
        cfg = self._cfg()
        return llm_adapter.test_service(cfg, verify_generation=verify_generation)
