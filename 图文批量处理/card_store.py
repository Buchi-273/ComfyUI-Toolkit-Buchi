# -*- coding: utf-8 -*-
"""
card_store.py
=============
卡片（提示词 / 图片）数据模型 + 拆分规则 + 去重。

数据格式（节点1 与节点3 共用同一套结构，方便以后扩展）
------------------------------------------------------
一张卡片 = 一个 dict：

    {
      "id":     "a1b2c3d4",     # 唯一编号（前端生成，后端只读）
      "index":  1,               # 显示序号，从 1 开始（前端按下标渲染）
      "name":   "海边少女.png",   # 名称：图片反推来的 = 图片文件名；txt 拆来的 = ""
      "text":   "提示词正文",     # 文本卡片用；图片卡片为空串
      "source": "image" | "text" | "file",   # 来源
      "path":   "<图片目录>/海边少女.png",       # 图片卡片的磁盘路径（文本卡片为空串）
      "selected": False,         # 是否被选中（前端维护，后端只读）
      "pair":   "",              # 配对键（前端维护，后端只读）—— 见下
      "pno":    "a1b2c3d4",      # 来源提示词（图片卡片才有）—— 见下
      "src_id": "",              # 来源原图卡片 id（见「来源原图」一节）
      "src_name": "",            # 来源原图的名字（显示用）
      "src_node": ""             # 来源节点的 id（上游那个「图片批量加载」）
    }

`src_id` / `src_name` / `src_node`（来源原图，2026-10-10 新增）
------------------------------------------------------------
只有「图片批量加载」**收图**时写。收下来的这张新图，是**拿上游哪张原图跑出来的**。
全屏看图时"跟原图左右对比"就按这个记录去找，而不是"第 N 张新图配第 N 张原图"
—— 卡片框是跨多次运行一直往后追加的，两边序号一旦对不齐，按序号配就会配错。

记录在**收图那一刻**算好（顺本次提交的 prompt 找到上游图片节点 + 它这次的输出顺序）。
拿不到（老卡片 / 老工作流 / 上游不是图片节点）时一律空串，前端自动退回按序号配。

`pair`（配对键，2026-10-09 新增）
--------------------------------
「图片批量加载」和「文本批量处理」勾选联动时，前端给**成对**的两张卡片
写上**同一个编号**（"1"、"2"、"3"…）。批量配对输出时，两个节点各自把自己
的卡片按这个编号排序，于是"第 i 个"在两边就指向真正配成一对的那两张 ——
按名字配、随机配这些"顺序和列表顺序不一致"的配对方式才能对得上。

配对键是**空的**时候，排序是空操作 —— 也就是说不通过联动、直接在画布上勾选
再点「运行」的老用法，行为完全不变。

整份卡片列表以 JSON 字符串存在节点上的隐藏控件里，跟着工作流一起保存。
"""

import json
import re
import uuid

# ---------------------------------------------------------------------------
# 拆分方式（节点1 上的「拆分方式」下拉，8 项）
# ---------------------------------------------------------------------------
SPLIT_MODES = [
    ("smart", "智能"),
    ("blank", "按空行"),
    ("line", "每行一条"),
    ("number", "按编号"),
    ("period", "按句号"),
    ("comma_cn", "按顿号"),
    ("semicolon", "按分号"),
    ("custom", "自定义分隔符"),
]

SPLIT_MODE_LABELS = dict(SPLIT_MODES)

# 半角逗号 "," 永远不参与自动判断。
# 原因：英文提示词天生就是 "a girl, red hair, soft light" 这样写的，
# 一上来按逗号切会把一条好提示词打成好几段废卡。
# 真想按逗号切，用「自定义分隔符」自己填一个英文逗号即可。
_SMART_CANDIDATES = ["；", ";", "|", "、", "。", "---"]

# 「按编号」模式识别的编号样式：
#   1.   1、   (1)  （1）   一、   一.    #1
_NUMBER_RE = re.compile(
    r"(?:^|\n)[ \t]*(?:"
    r"[\(（][ \t]*\d{1,3}[ \t]*[\)）]"
    r"|\d{1,3}[ \t]*[、.．]"
    r"|[一二三四五六七八九十]{1,3}[ \t]*[、.．]"
    r"|#[ \t]*\d{1,3}"
    r")[ \t]*"
)

_BLANK_RE = re.compile(r"\n[ \t]*\n+")


def new_id():
    """生成一个短的卡片编号。"""
    return uuid.uuid4().hex[:10]


def make_card(text="", name="", source="text", path="", cid=None, selected=False,
              pair="", fp="", src_id="", src_name="", src_node="", pno="", src_mats=""):
    """造一张卡片。"""
    return {
        "id": cid or new_id(),
        "index": 0,                      # 由前端按下标重排，这里占位
        "name": str(name or ""),
        "text": str(text or ""),
        "source": str(source or "text"),
        "path": str(path or ""),
        "selected": bool(selected),
        "pair": str(pair or ""),         # 配对键：成对的两张卡片写同一个编号
        # 内容指纹（图片卡片才有）：自动收图时用它判断"这张图是不是已经收过了"。
        # 老卡片没有这个字段 —— 一律当空，只是不参与去重，不影响别的。
        "fp": str(fp or ""),
        # 来源提示词（图片卡片才有，2026-10-14 新增）：
        # 「收下来的这张图是拿**哪张文本卡片**跑出来的」= 文本卡片的 id。
        # 「运行前端」的增量补缺全靠它：卡片框里缺哪个 pno，就只补那几条提示词。
        # 删掉某张图再点「运行前端」，因为它对应的 pno 不在框里了，就会单独补回来。
        # 手动「添加图片」/ 老工作流的卡片一律空 —— 空的不算"已经有了"。
        "pno": str(pno or ""),
        # 来源原图（图片卡片才有，2026-10-10 新增）：
        # 收图时"这张新图是拿哪张原图跑出来的"。全屏对比就按**这个记录**找原图，
        # 不再靠"第几张配第几张"猜 —— 跨多次运行累积的卡片也不会配错。
        # 老卡片没有这几个字段 -> 一律当空，前端自动退回按序号配。
        "src_id": str(src_id or ""),     # 来源卡片在**上游图片节点**里的 id
        "src_name": str(src_name or ""),  # 来源卡片的名字（显示用）
        "src_node": str(src_node or ""),  # 来源节点的 id（上游那个「图片批量加载」）
        "src_mats": str(src_mats or ""),  # 2026-12-09：本次运行所有素材节点用的卡片 {节点id: 卡片id}（JSON）
    }


# ---------------------------------------------------------------------------
# 拆分
# ---------------------------------------------------------------------------
def _norm_piece(s):
    """一条提示词的统一清洗：去掉首尾空白、去掉首尾多余的分隔符号。"""
    s = str(s or "").strip()
    s = s.strip("\r\n\t ")
    # 去掉因为按标点拆分而残留在两端的空标点/分隔符
    s = s.strip(" 　,，、;；|")
    return s.strip()


def _split_blank(text):
    return _BLANK_RE.split(text)


def _split_line(text):
    return [ln for ln in re.split(r"\r?\n", text)]


def _split_number(text):
    """按编号切：在每处编号前面切开，再把编号本身剥掉。"""
    # 先把所有编号位置找出来，按位置切片
    marks = [m.start() for m in _NUMBER_RE.finditer(text)]
    if not marks:
        return []
    marks.append(len(text))
    parts = []
    for i in range(len(marks) - 1):
        seg = text[marks[i]:marks[i + 1]]
        seg = _NUMBER_RE.sub("\n", seg) if seg.startswith("\n") else seg
        # 剥掉段首的编号
        seg = re.sub(
            r"^[ \t]*(?:[\(（][ \t]*\d{1,3}[ \t]*[\)）]|\d{1,3}[ \t]*[、.．]"
            r"|[一二三四五六七八九十]{1,3}[ \t]*[、.．]|#[ \t]*\d{1,3})[ \t]*",
            "", seg,
        )
        parts.append(seg)
    return parts


def _split_plain(text, sep):
    if not sep:
        return []
    return text.split(sep)


_MD_HEAD_RE = re.compile(r"(?m)^#{1,6}\s+.+$")
_MD_HR_RE = re.compile(r"(?m)^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")


def _split_markdown_blocks(text):
    """按 Markdown 标题（# / ## / ### ...）分块，自动剔除 --- 分隔线。"""
    matches = list(_MD_HEAD_RE.finditer(text or ""))
    if len(matches) < 2:
        return None
    blocks = []
    for i, m in enumerate(matches):
        start = m.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        chunk = text[start:end]
        chunk = _MD_HR_RE.sub("", chunk).strip()
        if chunk:
            blocks.append(chunk)
    return blocks if len(blocks) >= 2 else None


def _split_smart(text):
    """
    智能模式：五级判断。

    0 Markdown 标题块 -> 按 #/##/### 标题分块并剔除 ---
    ① 有空行        -> 按空行分
    ② 有多个非空行   -> 每行一条
    ③ 只有一行       -> 在候选分隔符里挑"切得最碎且每段都够长"的那个
    ④ 都不满足       -> 整段一条
    """
    # 0 Markdown 标题块
    md_blocks = _split_markdown_blocks(text)
    if md_blocks:
        return md_blocks

    # ① 空行分段
    if _BLANK_RE.search(text):
        parts = _split_blank(text)
        real = [p for p in parts if _norm_piece(p)]
        if len(real) >= 2:
            return parts

    # ② 每行一条
    lines = _split_line(text)
    non_empty = [ln for ln in lines if _norm_piece(ln)]
    if len(non_empty) >= 2:
        return lines

    # ③ 单行 -> 试候选分隔符
    best = None
    best_score = 0
    for sep in _SMART_CANDIDATES:
        if sep not in text:
            continue
        pieces = [p for p in text.split(sep) if _norm_piece(p)]
        if len(pieces) < 2:
            continue
        shortest = min(len(_norm_piece(p)) for p in pieces)
        if shortest < 3:          # 切出过短的碎片，说明这个分隔符不靠谱
            continue
        score = len(pieces)
        if score > best_score:
            best_score = score
            best = sep
    if best is not None:
        return text.split(best)

    # ④ 整段一条
    return [text]


def split_text(raw, mode="smart", custom_sep="|", dedup=True):
    """
    把一段原始文本拆成多条提示词。

    返回 (lines, stats)：
        lines  —— 清洗后的字符串列表
        stats  —— {"raw": 原始条数, "kept": 去重后条数, "dropped": 去掉的条数}
    """
    text = str(raw or "").replace("\r\n", "\n").replace("\r", "\n")

    mode = str(mode or "smart")
    if mode == "blank":
        parts = _split_blank(text)
    elif mode == "line":
        parts = _split_line(text)
    elif mode == "number":
        parts = _split_number(text)
    elif mode == "period":
        parts = _split_plain(text, "。")
    elif mode == "comma_cn":
        parts = _split_plain(text, "、")
    elif mode == "semicolon":
        parts = _split_plain(text, "；")
    elif mode == "custom":
        parts = _split_plain(text, str(custom_sep or "|"))
    else:
        parts = _split_smart(text)

    lines = [_norm_piece(p) for p in parts]
    lines = [ln for ln in lines if ln]

    raw_count = len(lines)
    if dedup:
        seen = set()
        kept = []
        for ln in lines:
            key = ln.strip().lower()
            if key in seen:
                continue
            seen.add(key)
            kept.append(ln)
        lines = kept

    return lines, {"raw": raw_count, "kept": len(lines), "dropped": raw_count - len(lines)}


# ---------------------------------------------------------------------------
# JSON 读写（容错，绝不因为数据脏就抛异常）
# ---------------------------------------------------------------------------
def parse_cards(raw):
    """把节点上存的 JSON 字符串解析成卡片列表。任何异常都退化成空列表。"""
    if isinstance(raw, list):
        data = raw
    else:
        try:
            data = json.loads(raw or "[]")
        except Exception:
            return []
    if not isinstance(data, list):
        return []
    out = []
    for i, item in enumerate(data):
        if not isinstance(item, dict):
            continue
        card = make_card(
            text=item.get("text", ""),
            name=item.get("name", ""),
            source=item.get("source", "text"),
            path=item.get("path", ""),
            cid=item.get("id") or new_id(),
            selected=bool(item.get("selected", False)),
            pair=item.get("pair", ""),
            fp=item.get("fp", ""),
            pno=item.get("pno", ""),
            src_id=item.get("src_id", ""),
            src_name=item.get("src_name", ""),
            src_node=item.get("src_node", ""),
            src_mats=item.get("src_mats", ""),
        )
        card["index"] = i + 1
        out.append(card)
    return out


def dump_cards(cards):
    """把卡片列表序列化成 JSON 字符串。"""
    return json.dumps(list(cards or []), ensure_ascii=False)
