# -*- coding: utf-8 -*-
"""
prompt_manager.py
=================
负责把触发词合并到原始 prompt 前面。

规则(用户指令第十五、十六节)
----------------------------
原 prompt 为空      → final = triggers
triggers 为空       → final = original
两者都有            → final = triggers + ", " + original

防重复注入
----------
如果原 prompt 里已经含有某个触发词(忽略大小写和前后空格),
就不再重复添加 —— 避免出现 "wushu, kungfu, wushu, kungfu, xxx"。
比较时按 split(',') 逐段 strip + lower 比较,能正确处理
"wushu, a woman fighting" 这种已经带触发词的情况。
"""


def _norm(seg):
    """归一化一个 prompt 片段用于比较。"""
    return " ".join(seg.lower().split())


def dedupe_triggers(triggers, remove_duplicate=True):
    """
    触发词去重。默认 strip + lower 比较,但**输出保留原始大小写和文本**。
    """
    if not remove_duplicate:
        return list(triggers)

    seen = set()
    out = []
    for t in triggers:
        t = str(t).strip()
        if not t:
            continue
        k = _norm(t)
        if k and k not in seen:
            seen.add(k)
            out.append(t)
    return out


def split_prompt_segments(prompt):
    """把 prompt 按逗号拆成段,用于检查已存在的触发词。"""
    if not prompt:
        return []
    return [seg for seg in (s.strip() for s in prompt.split(",")) if seg]


def filter_existing_triggers(triggers, original_prompt):
    """
    剔除原 prompt 里已经存在的触发词。

    比较方式:把 trigger 和每个 segment 都归一化后判断是否相同,
    或 segment 包含 trigger / trigger 包含 segment。
    宽松一点是为了覆盖 "wushu_action" vs "wushu action" 这类写法差异。
    """
    if not triggers or not original_prompt:
        return list(triggers)

    existing = [_norm(seg) for seg in split_prompt_segments(original_prompt)]
    if not existing:
        return list(triggers)

    out = []
    for t in triggers:
        tn = _norm(t)
        if not tn:
            continue
        hit = False
        for seg in existing:
            if seg == tn or seg in tn or tn in seg:
                hit = True
                break
        if not hit:
            out.append(t)
    return out


def merge_prompt(original_prompt, triggers, remove_duplicate=True, trigger_first=True):
    """
    合并触发词和原始 prompt。

    返回 (final_prompt, applied_triggers)
        final_prompt     最终 prompt 字符串
        applied_triggers 实际注入进去的触发词(可能因为去重/已存在而变少)
    """
    original = (original_prompt or "").strip()

    # 触发词去重
    trg = dedupe_triggers(triggers or [], remove_duplicate=remove_duplicate)

    # 剔除原 prompt 里已有的
    trg = filter_existing_triggers(trg, original)

    if not trg:
        # 没有可注入的触发词:原样返回
        return (original if original else ""), []

    if not original:
        # 原 prompt 为空
        return ", ".join(trg), trg

    if trigger_first:
        return ", ".join(trg) + ", " + original, trg

    return original + ", " + ", ".join(trg), trg
