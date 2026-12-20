# -*- coding: utf-8 -*-
"""
node_text_batch.py
==================
节点1「不吃谢谢😊-文本批量处理」

三个输入口（键名用中文，节点上就显示成中文）
--------------------------------------------
CLIP（可选）          ：接上之后，节点会把每条提示词**一起编码成「条件」**输出，
                        可以直接顶替工作流里的「CLIP文本编码」；不接就还是只出文本。
接口1「文本处理」      ：通用文本入口。2026-11-11 由「图片反推提示词」改名
                        （用户要求）：它既接图片反推节点的文字输出，也接
                        Skill总监 这类文本加工节点的输出，旧名字会误导。
                        老工作流由前端 INPUT_RENAME 自动迁移，本文件也认旧名。
                        2026-11-11 起为**惰性输入**：卡片框里已有卡片时，
                        正常出图不会执行它上游的加工链（Skill总监 等），
                        只有点「处理后文本」收集时才求值。
接口2「文本批量加载」  ：对接 ComfyUI 里的 txt 文本（一般来自本插件的
                        「文本批量加载」节点）。
                        （2026-10-10 由「TXT文本」改名而来；老工作流里的旧名
                        「TXT文本」和更早的英文名 text_from_txt 后端仍然认，
                        见 run() 里的兜底。）
                        （2026-10-12 起为**惰性输入**：只有点「拆分TXT」时才会
                        真正执行上游的「文本批量加载」节点；工作流正常出图时
                        该节点整个被跳过、不再白跑，见 check_lazy_status。）

两个输出口
----------
提示词 —— 卡片框里「当前那一条」的正文。逐条送往下游的生图链路。
条件   —— 接上 CLIP 才有内容：每条提示词用 CLIP 编码后的「条件」，与「提示词」一一对应。

三个动作（内部字段 action，由界面按钮自动设置）
----------------------------------------------
- out           ：正常输出第 card_index 条（生图时用）
- collect_image ：把接口1 收到的文本写进收集缓存（点「处理后文本」时用，
                  反推流 / Skill总监 逐条优化都走它）
- split_txt     ：把接口2 收到的文本按「拆分方式」拆成多条，写进收集缓存（点「拆分TXT」时用）

输出规则（已确认）
------------------
卡片框里有卡片 -> 输出卡片里当前那一条；
卡片框空着     -> 直通接口1 的原样文本（方便只做"透传"的场景）。
"""

import json
import os

from . import card_store
from . import image_tools as it
from . import pair_sync

CATEGORY = "batch-Buchi"

# 「配对」口的专用类型。用它（而不是 STRING）是为了让 ComfyUI 的连线校验
# 只允许「文本批量处理.配对 -> 图片批量加载.配对」这一种接法，
# 不会被误接到普通的文本口上。
PAIR_TYPE = "TB_PAIR"

ACTIONS = ("out", "collect_image", "split_txt")


def _pick_card_text(c):
    """同一条提示词支持中/英两栏：按卡片 out_lang 决定输出哪一栏（英文空时回退中文）。"""
    if not isinstance(c, dict):
        return ""
    if c.get("out_lang") == "en":
        en = str(c.get("text_en") or "").strip()
        if en:
            return en
    return str(c.get("text") or "")


def _encode_all(clip, texts):
    """
    用 CLIP 把每条提示词编码成「条件」（CONDITIONING），顺序与 texts 一一对应。

    - **没接 CLIP**：返回一组空条件占位。这样即使那根线没接、节点也照常工作，
      行为和以前完全一样（「条件」出口本来就是空的，没接就没影响）。
    - **接了 CLIP**：逐条编码（用的就是官方「CLIP文本编码」那一套 API）。

    编码失败（CLIP 不匹配 / 文本异常）会抛出带中文说明的错误，
    不会静默产出坏条件——宁可让你看见问题，也不要后面采样器报一堆看不懂的错。
    """
    texts = list(texts or [])
    if clip is None:
        return [[] for _ in texts]
    out = []
    for i, t in enumerate(texts):
        try:
            tokens = clip.tokenize(str(t))
            out.append(clip.encode_from_tokens_scheduled(tokens))
        except Exception as e:
            raise ValueError(
                "【文本批量处理】第 %d 条提示词用 CLIP 编码失败（CLIP 与模型不匹配，"
                "或文本有问题）：\n%s" % (i + 1, e)
            )
    return out


def _upstream_named_files(prompt, unique_id):
    """
    看「接口2（文本批量加载）」接的是不是本插件的「文本批量加载」节点；
    是的话，把它那批**文件的文件名**也一并读回来。

    为什么这么做：拆分出来的卡片只有带上文件名，才能和「图片批量加载」
    按名字配对（图1.png ↔ 图1.txt）。这条路是"顺着本次提交的工作流自己找"，
    所以**不用多接一根线**，老工作流完全不受影响。

    返回 ``[{"name": 文件名, "text": 正文}]``；拿不到就返回 ``[]``，
    调用方会自动退回原来的"整段文本拆分"（卡片名字为空）。
    """
    try:
        if not isinstance(prompt, dict) or not unique_id:
            return []
        me = prompt.get(str(unique_id)) or {}
        ins = me.get("inputs") or {}
        # 新名字；老工作流万一还带着旧中文键名也认（2026-10-10 改名兜底）
        src = ins.get("文本批量加载")
        if not (isinstance(src, (list, tuple)) and len(src) == 2):
            src = ins.get("TXT文本")
        if not (isinstance(src, (list, tuple)) and len(src) == 2):
            return []
        up = prompt.get(str(src[0])) or {}
        if str(up.get("class_type") or "") != "TXTBuchiTextLoad":
            return []
        uins = up.get("inputs") or {}
        # 文本框被手工改过 -> 内容不是从文件来的，没有文件名可用
        if bool(uins.get("manual_edit")):
            return []

        paths = []
        try:
            data = json.loads(uins.get("files_json") or "[]")
        except Exception:
            data = []
        if isinstance(data, list):
            for item in data:
                p = item.get("path") if isinstance(item, dict) else item
                if p:
                    paths.append(str(p))
        folder = str(uins.get("folder") or "").strip().strip('"')
        if folder:
            paths.extend(it.list_files(folder, it.TEXT_EXTS + it.WORD_EXTS,
                                       recursive=bool(uins.get("recursive", True))))

        # 去重（保持顺序）—— 和「文本批量加载」用同一套口径
        seen, uniq = set(), []
        for p in paths:
            try:
                k = os.path.normcase(os.path.abspath(p))
            except Exception:
                k = p
            if k in seen:
                continue
            seen.add(k)
            uniq.append(p)

        out = []
        for p in uniq:
            try:
                text, err = it.read_text_file(p)
            except Exception:
                continue
            if err or not str(text or "").strip():
                continue
            out.append({"name": os.path.basename(p), "text": str(text)})
        return out
    except Exception:
        return []


def _extract_md_title_and_body(text):
    """若首行为 Markdown 标题（如 '### 提示词 1｜镜面花房中的侧身女性'）且后面有正文，
    提取干净标题作为名字，并剥离标题行只留正文。"""
    s = str(text or "").strip()
    if "\n" not in s:
        return None, s
    first, rest = s.split("\n", 1)
    first_s = first.strip()
    rest_s = rest.strip()
    if not first_s.startswith("#") or not rest_s:
        return None, s
    title = re.sub(r"^#{1,6}\s*", "", first_s).strip()
    # 若含 '｜' 或 '|'（如 '提示词 1｜镜面花房中的侧身女性'），取分隔符后的名称
    for sep in ("｜", "|"):
        if sep in title:
            tail = title.split(sep)[-1].strip()
            if tail:
                title = tail
                break
    return title or None, rest_s


def _split_named(chunks, mode, custom_sep, dedup):
    """
    按"文件"逐个拆分：每个文件内部用同一套拆分规则，
    拆出来的**每一条都记下它属于哪个文件**。

    返回 ``(lines, names, stats)``，lines 与 names 一一对应。
    整体去重（忽略首尾空白与大小写）跨文件生效，保持先后。
    """
    lines, names = [], []
    raw_n = 0
    for ch in chunks or []:
        part, st = card_store.split_text(
            (ch or {}).get("text") or "", mode=mode,
            custom_sep=custom_sep, dedup=False,
        )
        raw_n += int((st or {}).get("raw") or 0)
        for t in part:
            md_title, body = _extract_md_title_and_body(t)
            lines.append(body)
            names.append(md_title if md_title else str((ch or {}).get("name") or ""))

    if dedup:
        seen, ol, on = set(), [], []
        for t, nm in zip(lines, names):
            k = str(t).strip().lower()
            if k in seen:
                continue
            seen.add(k)
            ol.append(t)
            on.append(nm)
        lines, names = ol, on

    return lines, names, {"raw": raw_n, "kept": len(lines), "dropped": raw_n - len(lines)}


class TXTBuchiTextBatch:
    """卡片式提示词管理 + 反推收集 + TXT 拆分 + 批量生图驱动。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                # 键名故意用中文：ComfyUI 直接把键名当输入口的显示名，
                # 官方没有"只改显示名不改键名"的选项（InputTypeOptions 里只有 tooltip）。
                # 所以要让节点上显示中文，就得把键名写成中文 —— 这也是国内插件的常规做法。
                # 2026-11-11 由「图片反推提示词」改名为「文本处理」（用户要求）：
                #   这个口现在既接图片反推节点、也接 Skill总监 等文本加工节点，
                #   旧名字会把人误导成"只能接反推"。老工作流由前端 INPUT_RENAME
                #   迁移，后端 kwargs.get 也认旧名，双保险。
                # 同时加 "lazy": True（2026-11-11）：卡片框里有卡片时，正常出图
                #   不再执行整条上游加工链（Skill总监 / 文本批量处理）；只有点
                #   「处理后文本」收集、或卡片框空着要透传时才求值。见 check_lazy_status。
                # **位置不动**：输入口顺序敏感，往前挪老工作流连线会错位。
                "反推": ("STRING", {
                    "forceInput": True,
                    "lazy": True,
                    "tooltip": "接口1（通用文本入口）：接图片反推节点的文字输出，"
                               "或接 Skill总监 等文本加工节点的输出。"
                               "接上「处理后文本」才能点；卡片框里已有卡片时，"
                               "正常出图不会执行这条上游链。",
                }),
                # 2026-10-10 由「TXT文本」改名为「文本批量加载」（用户要求；
                # 键名就是节点上的显示名，所以只能改键名）。老工作流不受影响：
                # 前端加载时会把旧名就地改成新名（见 txt_buchi_text.js 的
                # INPUT_RENAME），后端也多认一层旧名，双保险。
                # 2026-10-12 加 "lazy": True：惰性输入。正常出图（out）和收反推
                # （collect_image）用不到接口2，ComfyUI 就不会执行上游的
                # 「文本批量加载」节点；只有点「拆分TXT」（split_txt）时才要求它
                # 真正运行。配套逻辑见下方 check_lazy_status。
                "文本批量加载": ("STRING", {
                    "forceInput": True,
                    "lazy": True,
                    "tooltip": "接口2：接 ComfyUI 里的 txt 文本（一般来自「文本批量加载」节点）。"
                               "接上「拆分TXT」才能点；只有点「拆分TXT」时上游节点才会运行。",
                }),
                # 可选 CLIP：接上就顺带把提示词编码成「条件」输出（顶替「CLIP文本编码」）；
                # 不接就还是只出文本。它是"模型类"输入口，本身就可以不接。
                # **故意放在两个中文接口之后** —— 老工作流里那两个口的顺序/位置就不会变，
                # 连线不会错位（顺序敏感，别往前挪）。
                "clip": ("CLIP", {
                    "tooltip": "（可选）接上 CLIP 模型后，本节点会把每条提示词一起编码成"
                               "「条件」输出，可以直接替代工作流里的「CLIP文本编码」；"
                               "不接就还是只输出文本，行为与以前完全一样。",
                }),
                "cards_json": ("STRING", {
                    "default": "[]", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）卡片数据，由插件界面自动维护，不用手改。",
                }),
                "card_index": ("INT", {
                    "default": 0, "min": 0, "max": 999999, "step": 1,
                    "tooltip": "（内部字段）输出卡片里的第几条（从 0 开始），由界面的按钮自动设置。",
                }),
                "action": ("STRING", {
                    "default": "out",
                    "tooltip": "（内部字段）本次执行要做什么：out=输出 / collect_image=收反推 / split_txt=拆分txt。",
                }),
                "split_mode": (["smart", "blank", "line", "number", "period", "comma_cn", "semicolon", "custom"], {
                    "default": "smart",
                    "tooltip": "拆分方式。smart=智能判断；其余为固定规则。界面上显示的是中文名。",
                }),
                "custom_sep": ("STRING", {
                    "default": "|",
                    "tooltip": "「自定义分隔符」模式用的分隔符，比如 --- 或 ||| 。",
                }),
                "dedup": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "自动去重：完全相同的提示词只留一条（忽略首尾空格和大小写）。",
                }),
                "card_size": ("STRING", {
                    "default": "170x132", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）每张卡片的显示尺寸「宽x高」，"
                               "由界面拖动卡片右下角自动保存，不用手改。",
                }),
                "batch_pair": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "批量配对输出：打开后本节点不再只输出一条，而是把卡片里的提示词"
                               "逐条串起来往下送，下游会按序号自动跑多次。"
                               "和「图片批量加载」的同类开关一起用，就是"
                               "「图1配文1、图2配文2」的批量出图（点一次运行全跑完）。",
                }),
                "pair_node_id": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）配对的那个「图片批量加载」节点的 id，"
                               "由节点界面上的下拉框自动维护，不用手改。"
                               "用来把两边数量对齐（按少的来）。",
                }),
                "pair_plan": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）配对计划：本次要按什么顺序输出卡片，"
                               "由插件界面按「匹配方式」自动算好，不用手改。"
                               "计划里同一条文本允许出现多次（顺序完全由界面说了算）。",
                }),
                # 2026-11-11「按运行起点放行」：默认 False；只有点临近节点的
                # 「运行前端 / 运行后端」时，前端才临时置 True，跑完还原。
                # 置 True 会让本节点在卡片框已有成品时**仍然**要求接口1 求值，
                # 也就是让 A → Skill总监 再跑一次。顶部「运行」不带这个标记，
                # 所以永远不会重复调 LLM。见 check_lazy_status。
                # **必须放在 optional 最后**：输入口 / widget 顺序敏感，往前挪
                # 老工作流保存的连线与字段会错位。
                "allow_front": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "（内部字段）临近节点运行前段时，是否允许接口1 的"
                               "上游加工链（Skill总监）再跑一次。由按钮自动维护。",
                }),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "prompt": "PROMPT",
            },
        }

    RETURN_TYPES = ("STRING", "CONDITIONING", PAIR_TYPE)
    # 第三个口的显示名 2026-10-13 由「配对」改为「配对批量图片」（用户要求）：
    # 它配出去的是**图片**；对面「图片批量加载」上接它的那个口叫「配对批量文本」。
    RETURN_NAMES = ("提示词", "条件", "配对批量图片")
    OUTPUT_TOOLTIPS = (
        "卡片框里当前这一条的提示词正文；打开「批量配对输出」后是逐条串起来的一串",
        "接了 CLIP 才有内容：每条提示词用 CLIP 编码后的「条件」，"
        "与「提示词」逐条一一对应（可以直接接给采样器的正面条件）。",
        "配对批量图片：把这个口接到「图片批量加载」的「配对批量文本」口，"
        "两个节点就配成一组（不接 = 不配对）。一个口可以接多个图片节点 ——"
        "本节点就是这组里的「文本总控」，第 i 条提示词配每个图片节点的第 i 张。",
    )
    FUNCTION = "run"
    CATEGORY = CATEGORY
    # 必须为 True：界面的按钮用 partial_execution_targets 指向本节点，
    # 而 ComfyUI 只把 "OUTPUT_NODE 且在 targets 里" 的节点当终点；
    # 一个都没有就会直接报 "Prompt has no outputs"，按钮全部失灵。
    OUTPUT_NODE = True
    # ↓↓↓ 批量配对输出用的两个声明（引擎机制见 pair_sync.py 顶部说明）↓↓↓
    # INPUT_IS_LIST：永远只被调用一次，入参全是列表。
    #   好处是结果可预测 —— 不会因为上游恰好也输出一串，就被引擎执行 N 次。
    # OUTPUT_IS_LIST：出口当"一串数据"往下送。声明之后 run()
    #   **必须返回真正的 Python 列表**：字符串会被 list.extend 拆成一个个字符
    #   （"abc" -> ['a','b','c']），这是最容易踩的坑。
    #   batch_pair 关闭时返回长度为 1 的列表，行为和以前完全一致。
    INPUT_IS_LIST = True
    OUTPUT_IS_LIST = (True, True, True)
    DESCRIPTION = ("把反推的提示词 / txt 文本 / Skill总监 优化后的文本拆成一条条卡片，"
                   "逐条送往下游生图。"
                   "支持处理后文本（反推或逐条优化收集）、拆分TXT、清空全部、＋加空白卡片、－删最后一张、"
                   "选中生图、批量生图、逐条导出、合并导出、停止。"
                   "打开「批量配对输出」后可与「图片批量加载」按序号一一配对，一次运行批量出图。"
                   "接上可选的 CLIP 进口后，还能顺带把提示词编码成「条件」，"
                   "直接替代工作流里的「CLIP文本编码」。")
    SEARCH_ALIASES = ["text batch", "prompt batch", "提示词批量", "批量提示词", "txt split",
                      "txt buchi text", "clip text encode", "文本编码", "提示词编码", "clip编码"]

    @classmethod
    def IS_CHANGED(cls, action="out", **kwargs):
        # INPUT_IS_LIST=True 时 IS_CHANGED 收到的也是列表，必须先解包，
        # 否则 ["out"] 这种非空列表会让判断恒真、缓存全失效。
        if str(pair_sync.one(action, "out")) in ("collect_image", "split_txt"):
            return float("nan")
        return ""

    @classmethod
    def check_lazy_status(cls, action="out", cards_json="[]",
                          allow_front=False, **kwargs):
        """
        惰性求值（2026-10-12 新增；2026-11-11 扩展到接口1）
        ------------------------------------------------
        ComfyUI 对带 lazy 输入的节点，执行前会先调本方法，问"还缺哪些输入"；
        没被要的 lazy 输入，连同它的**整个上游**都不会被执行。

        接口2「文本批量加载」：只有点「拆分TXT」（split_txt）时才求值。

        接口1「文本处理」：只在下面三种情况求值 ——
          · collect_image：点「处理后文本」收集上游加工结果（反推 / Skill总监）；
          · split_txt    ：接口2 空着时它还要当拆分的兜底来源；
          · 卡片框**空着**的正常出图：保留"直通接口1"的透传老行为。

        注意：只有确实连了线（键名在 kwargs 中）且尚未求值（值为 None）的 lazy
        输入才能加入 want；如果未连线或上游被静音/禁用，键名不在 kwargs 中，
        绝对不能加入 want，否则 ComfyUI 会直接抛 BadInputError。
        """
        action = str(pair_sync.one(action, "out") or "out")
        want = []

        # 严格门控：只有点「文本」(split_txt) 才跑接口2；只有点「处理后文本」(collect_image) 才跑接口1；
        # 其他任何情况（顶部运行、运行后端、卡片为空等）一律不请求这两个上游输入。
        if action == "split_txt":
            if "文本批量加载" in kwargs:
                if pair_sync.one(kwargs.get("文本批量加载"), None) is None:
                    want.append("文本批量加载")
                    return want
                # 接口2 已求值且有内容，不需要再跑接口1
                if pair_sync.join_text(kwargs.get("文本批量加载")).strip():
                    return want
            # 接口2 未连线/被静音，或求值结果为空时，尝试兜底请求接口1
            for k in ("反推", "文本处理", "图片反推提示词"):
                if k in kwargs:
                    if pair_sync.one(kwargs.get(k), None) is None:
                        want.append(k)
                    break
            return want

        if action == "collect_image":
            for k in ("反推", "文本处理", "图片反推提示词"):
                if k in kwargs:
                    if pair_sync.one(kwargs.get(k), None) is None:
                        want.append(k)
                    break
        return want

    def run(self, *args, **kwargs):
        """
        「配对」输出口的外层包装（2026-10-13 新增）。

        真正的活还在 _run_impl 里，一个字没动。这里只做一件事：
        给第三个输出口补上标记值 —— 它的作用是让「图片批量加载」那边
        有个东西可接（连线即配对），值本身不影响任何逻辑
        （对端是谁由前端从连线直接读出来，不靠这个字符串）。

        用一个包装函数而不是改 9 个 return：改动面最小，回归风险最低。
        """
        texts, conds = self._run_impl(*args, **kwargs)
        marker = ""
        try:
            uid = pair_sync.one(kwargs.get("unique_id", None), None)
            marker = str(uid) if uid is not None else ""
        except Exception:
            marker = ""
        return (texts, conds, [marker or PAIR_TYPE])

    def _run_impl(self, cards_json="[]", card_index=0, action="out", split_mode="smart",
            custom_sep="|", dedup=True, card_size="170x132",
            batch_pair=False, pair_node_id="", pair_plan="",
            clip=None, unique_id=None, prompt=None, **kwargs):

        from . import server_routes as routes

        # ------------------------------------------------------------------
        # 零、入参解包（INPUT_IS_LIST=True：所有入参都是列表）
        # ------------------------------------------------------------------
        cards_json = pair_sync.one(cards_json, "[]")
        card_index = pair_sync.one(card_index, 0)
        split_mode = pair_sync.one(split_mode, "smart")
        custom_sep = pair_sync.one(custom_sep, "|")
        dedup = pair_sync.one(dedup, True)
        batch_pair = bool(pair_sync.one(batch_pair, False))
        pair_node_id = str(pair_sync.one(pair_node_id, "") or "")
        pair_plan = str(pair_sync.one(pair_plan, "") or "")
        clip = pair_sync.one(clip, None)
        unique_id = pair_sync.one(unique_id, None)
        prompt = pair_sync.one(prompt, None)

        # 两个接口的键名是中文（见 INPUT_TYPES 里的说明），ComfyUI 按名字当关键字参数传进来，
        # 所以这里从 kwargs 里取。
        # 接口1 现名「文本处理」（2026-11-11 改名）；旧中文名「图片反推提示词」
        # 和更早的英文名 text_from_image 都兜底认一下（老工作流直接重放也不会丢文本）。
        raw_image = kwargs.get("反推",
                               kwargs.get("文本处理",
                               kwargs.get("图片反推提示词",
                                          kwargs.get("text_from_image", ""))))
        # 接口2 现名「文本批量加载」；旧中文名「TXT文本」和更早的英文名
        # text_from_txt 都兜底认一下（老工作流直接重放也不会丢文本）。
        raw_txt = kwargs.get("文本批量加载",
                             kwargs.get("TXT文本", kwargs.get("text_from_txt", "")))

        action = str(pair_sync.one(action, "out") or "out")

        # ------------------------------------------------------------------
        # 一、收集接口1 的成品文本（点「处理后文本」时，逐条循环调用）
        #     反推流：上游是一张图一条描述；文本流：上游是 Skill总监 的一条优化结果。
        # ------------------------------------------------------------------
        if action == "collect_image":
            # 一次一条；上游给了多段就按空行拼起来（不静默丢内容）
            text = pair_sync.join_text(raw_image).strip()
            routes.text_store_set(unique_id, text)
            # 这两个动作只是"收集"，没到输出环节，条件口给空占位即可
            return ([text], [])

        # ------------------------------------------------------------------
        # 二、拆分 TXT（点「拆分TXT」时调用一次）
        # ------------------------------------------------------------------
        if action == "split_txt":
            # 接口2（ComfyUI 的 txt 文本）优先；它空着就退回接口1。
            # 不少人会把「文本批量加载」的输出顺手接到接口1 上，
            # 那样拆分也不能没反应 —— 会用接口1 的文本，并在状态栏说明来源。
            t2 = pair_sync.join_text(raw_txt)
            t1 = pair_sync.join_text(raw_image)
            if t2.strip():
                raw, src, fallback = t2, "接口2", False
            else:
                raw, src, fallback = t1, "接口1", bool(t1.strip())

            # 尽量给每条卡片带上"来自哪个文件"的文件名：
            # 接口2 接的是「文本批量加载」时，顺着本次工作流把文件名读回来
            # （图1.png ↔ 图1.txt 靠它按名字配对）。拿不到就走原来的整段拆分。
            named = _upstream_named_files(prompt, unique_id) if src == "接口2" else []
            names = []
            if named:
                lines, names, stats = _split_named(named, split_mode, custom_sep, bool(dedup))
            else:
                lines, stats = card_store.split_text(
                    raw, mode=split_mode, custom_sep=custom_sep, dedup=bool(dedup),
                )

            stats = dict(stats or {})
            stats["source"] = src
            stats["fallback"] = fallback          # True = 接口2 空着，改用接口1
            stats["empty_both"] = not (t2.strip() or t1.strip())
            stats["named"] = len([n for n in names if n])   # 带上了文件名的条数
            routes.split_store_set(unique_id, lines, stats, names)
            return ([lines[0] if lines else ""], [])

        # ------------------------------------------------------------------
        # 三、正常输出
        # ------------------------------------------------------------------
        cards = card_store.parse_cards(cards_json)

        # ------------------------------------------------------------------
        # 3.0 逐张执行（一次只输出一条）—— 前端点「多选 / 全选」出图走这条路径。
        #
        #     用户 2026-10-12 明确要求：必须**一张跑完全流程再跑下一张**，
        #     绝不能把 N 条一次性交给引擎 —— 一次交 N 条时引擎会把 N 份中间结果
        #     全留在缓存里，显存 / 内存跟着张数线性涨（100 张能吃掉几十 GB 内存）。
        #
        #     做法：把 batch_pair 压成 False，直接落到下面的"老口径"——
        #     只输出 cards[card_index] 这一条。前端逐张循环每轮改一次 card_index。
        #     放在 batch_pair 判断之前，所以配对开着也照样只出一条。
        # ------------------------------------------------------------------
        if action == "out_one":
            batch_pair = False

        # 3.1 批量配对输出：把卡片**逐条**串起来（引擎会按序号逐次执行下游）
        if batch_pair:
            # 优先按前端算好的**配对计划**取卡片 —— 计划里同一条文本要出现好几次时，
            # 也只有计划表表达得了。
            ids = pair_sync.parse_plan(pair_plan)
            if ids:
                use = pair_sync.order_by_plan(cards, ids)
                if not use:
                    print("[batch-Buchi 文本] 配对计划里的卡片一条都对不上了（可能刚被删掉），"
                          "已回退按当前卡片顺序输出。")
                    use = pair_sync.order_by_pair(pair_sync.picked(cards))
            else:
                # 老口径：先"勾选优先"，再按配对键排序 ——
                # 让两边的第 i 个真正指成对的那两张（没联动过时排序是空操作）
                use = pair_sync.order_by_pair(pair_sync.picked(cards))
            if not use:
                # 卡片空着时保留"直通接口1"的老行为，只是包成列表
                texts = [pair_sync.join_text(raw_image)]
                return (texts, _encode_all(clip, texts))

            texts = [_pick_card_text(c) for c in use]
            keep = pair_sync.clamp(len(texts), prompt, pair_node_id,
                                   pair_sync.NODE_IMAGE, tag="文本比图多，多余的不跑")
            if keep <= 0:
                # 绝不能返回空列表：引擎取元素用 v[-1]，空列表会直接抛 IndexError
                print("[batch-Buchi 文本] 批量配对输出：按少的来算下来是 0 条，本次输出一条空文本。")
                return ([""], _encode_all(clip, [""]))
            texts = texts[:keep]
            print("[batch-Buchi 文本] 批量配对输出：%d 条（%s）"
                  % (len(texts), "、".join([t[:12] for t in texts[:2]]) + ("…" if len(texts) > 2 else "")))
            return (texts, _encode_all(clip, texts))

        # ------------------------------------------------------------------
        # 3.15 一次性批量输出（action == "out_all"）：
        #      出**全部勾选**的卡片 —— 「运行前端」这类"一次提交、批量出图"用它。
        #
        #      为什么非加不可：「匹配方式（batch_pair）」当初是为"图 + 文改图"
        #      设计的；纯文生图（没有图片配对对象）时它会被前端强制关成 False，
        #      于是只能走下面 3.2 的老口径 —— 只输出第 card_index 条。
        #      结果就是**卡片框里勾了 10 条、却只出 1 张图**。
        #      「匹配方式」只该管"和图片节点怎么对齐"，不该管"一次出几条"。
        #
        #      放在 batch_pair 分支**之后**：真配对了就按配对计划走（带"按少的来"
        #      的截断），没配对才用这里的"全部勾选"。
        # ------------------------------------------------------------------
        if action == "out_all":
            use = pair_sync.order_by_pair(pair_sync.picked(cards))
            if not use:
                # 卡片空着 -> 保留"直通接口1"的老行为
                texts = [pair_sync.join_text(raw_image)]
                return (texts, _encode_all(clip, texts))
            texts = [_pick_card_text(c) for c in use]
            print("[batch-Buchi 文本] 批量输出：%d 条（严格按勾选，单张没勾默认选中）" % len(texts))
            return (texts, _encode_all(clip, texts))

        # 3.2 老行为：卡片框当前那一条
        if cards:
            try:
                idx = int(card_index)
            except Exception:
                idx = 0
            if idx < 0:
                idx = 0
            if idx >= len(cards):
                # 不报错打断整条队列，夹到最后一并给一句提醒（常见于卡片刚被删掉）
                print("[batch-Buchi 文本] 要输出第 %d 条，但卡片只有 %d 条，已自动改用最后一条。"
                      % (idx + 1, len(cards)))
                idx = len(cards) - 1
            # 2026-12-06 修复：若当前 card_index 对应的卡片未被勾选，而列表里有已勾选的卡片，
            # 自动改用第一条已勾选的卡片，避免被上游/被动拉起时永远输出没勾选的第 1 条旧内容。
            if not cards[idx].get("selected"):
                for _i, _c in enumerate(cards):
                    if _c.get("selected"):
                        idx = _i
                        break
            texts = [_pick_card_text(cards[idx])]
            # 2026-10-12 加日志：以前 out 路径什么都不打印，排查看不出到底
            # 输出了哪条卡（比如 card_index 越界被夹到最后一条的情况）。
            print("[batch-Buchi 文本] 输出第 %d/%d 条（%d 字）：%s"
                  % (idx + 1, len(cards), len(texts[0]),
                     texts[0][:24].replace("\n", " ")))
            return (texts, _encode_all(clip, texts))

        # 卡片空着 -> 直通接口1（透传用法）
        texts = [pair_sync.join_text(raw_image)]
        return (texts, _encode_all(clip, texts))
