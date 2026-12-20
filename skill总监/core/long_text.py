# -*- coding: utf-8 -*-
"""长文本自动分块。

设计（2026-10-18 与用户定稿）：
- 超过阈值的长文，先按「模型友好的语义边界」切成块（标题行/空行/句子尾），
  再逐块调用模型，结果用空行拼接 —— 全程无需人工干预；
- 程序切，不用 LLM 切：LLM 回吐全文要烧大量输出 token 且可能改字，程序切零成本零失真；
- 边界优先级：标题行（<Picture N>: / 第X章 / ## …）> 空行 > 句子尾。
"""
import re

# 标题行：结构化标记（<Picture 1>: / [Shot 3]: / ## 标题 / 第X章 / 一、二、）
_HEADING_RE = re.compile(
    r"^\s*(<[^<>]{1,40}>[:：]?|\[[^\[\]]{1,40}\][:：]?|#{1,4}\s+\S+|第[0-9一二三四五六七八九十百]+[章章节回集部]|[一二三四五六七八九十]+[、.])"
)
_SENT_RE = re.compile(r"(?<=[。！？!?\.])\s*")


def _split_sentences(para):
    """把无空行的超长段落按句子切开。"""
    parts = [p for p in _SENT_RE.split(para) if p.strip()]
    return parts or [para]


def split_blocks(text, target=6000, max_block=9000):
    """把长文切成若干块：每块尽量接近 target 字符，硬上限 max_block。
    返回块列表（顺序不变、内容零改动、拼回去等于原文的段落序列）。"""
    text = text or ""
    if len(text) <= target:
        return [text]
    paras = [p for p in re.split(r"\n\s*\n", text) if p.strip()]
    # 单段超上限的先按句拆成"伪段落"
    units = []
    for p in paras:
        if len(p) > max_block:
            units.extend(_split_sentences(p))
        else:
            units.append(p)

    blocks = []
    cur, cur_len = [], 0
    for u in units:
        is_heading = bool(_HEADING_RE.match(u)) and cur
        if cur and (cur_len + len(u) > target or is_heading):
            blocks.append("\n\n".join(cur))
            cur, cur_len = [], 0
        # 单元本身超硬上限（罕见：整段无句读）→ 硬切
        if len(u) > max_block:
            step = max_block
            for i in range(0, len(u), step):
                piece = u[i:i + step]
                if cur and cur_len + len(piece) > max_block:
                    blocks.append("\n\n".join(cur))
                    cur, cur_len = [], 0
                cur.append(piece)
                cur_len += len(piece)
        else:
            cur.append(u)
            cur_len += len(u)
    if cur:
        blocks.append("\n\n".join(cur))
    return blocks or [text]


def distribute_counts(total, weights):
    """把 total 按权重（块字符数）分配成各块期望段数（最大余数法），每块至少 1。
    若 total < 块数，先把块合并成 total 组（按权重均衡、保持顺序），再每组 1 段。
    返回 (blocks, counts)。"""
    n = len(weights)
    if n == 0:
        return [], []
    if total and total < n:
        # 合并：贪心按顺序装 total 个组，组间权重均衡（简单法：均匀切块序列）
        per_group = [n // total + (1 if i < n % total else 0) for i in range(total)]
        groups, idx = [], 0
        for c in per_group:
            groups.append(list(range(idx, idx + c)))
            idx += c
        return groups, [1] * total
    if not total:
        return None, None
    total = int(total)
    base = [max(1, int(total * w / sum(weights))) for w in weights]
    rest = total - sum(base)
    order = sorted(range(n), key=lambda i: (total * weights[i] / sum(weights)) - base[i], reverse=True)
    for i in range(max(0, rest)):
        base[order[i % n]] += 1
    # 修正：rest 可能为负（base 全部至少 1 导致超出）→ 从最大的往回扣，但不低于 1
    over = sum(base) - total
    for i in sorted(range(n), key=lambda k: -base[k]):
        if over <= 0:
            break
        if base[i] > 1:
            base[i] -= 1
            over -= 1
    return None, base
