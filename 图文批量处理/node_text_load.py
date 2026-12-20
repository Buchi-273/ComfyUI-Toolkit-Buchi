# -*- coding: utf-8 -*-
"""
node_text_load.py
=================
节点2「不吃谢谢😊-文本批量加载」

把一堆文字文件（txt / md / docx，一般是图片或视频的提示词）读进来，
**汇总成一条文本**往下游传。典型接法：

    节点2 的「提示词」输出  →  节点1 的「接口2」  →  点「拆分TXT」变成卡片

合并规则
--------
每个文件之间自动留一个空行。否则上一个文件的结尾会和下一个文件的开头
粘成一条，节点1 用「按空行」或「智能」就分不出段了。

文件来源（前端提供）
--------------------
① 选择文件  ② 选择文件夹  ③ 拖拽文件/文件夹进来
存在 files_json 与 folder 两个内部字段里；节点执行时**重新读一遍磁盘**，
所以你改了源文件再运行，拿到的一定是最新内容。

文本框（本轮新增）
------------------
节点上的文本框可以直接编辑，也能「复制 / 粘贴」。只要**手工改过**
（打字或点「粘贴」），前端就会把 manual_edit 置 True —— 此时节点
**直接输出文本框里的内容，不再重新读盘**（否则一执行就把你改的字覆盖掉了）。
重新点「选择文件 / 选择文件夹」或拖文件进来，会把它清回 False，回到"以文件为准"。
"""

import json
import os

from . import image_tools as it

CATEGORY = "batch-Buchi"


class TXTBuchiTextLoad:
    """读取一批文字文件，汇总成一条提示词。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "files_json": ("STRING", {
                    "default": "[]", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）已选好的文件清单，由插件界面自动维护。",
                }),
                "folder": ("STRING", {
                    "default": "",
                    "tooltip": "（内部字段）要读取的文件夹路径，由插件界面自动维护。",
                }),
                "recursive": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "读取文件夹时是否连子文件夹一起读。",
                }),
                "cached_text": ("STRING", {
                    "default": "", "multiline": True, "dynamicPrompts": False,
                    "tooltip": "（内部字段）节点上文本框里的文本。文件读不到时用它兜底；"
                               "文本框被手工改过时，它就是节点输出的内容。",
                }),
                "manual_edit": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "（内部字段）文本框是否被手工改过（打字或粘贴）。"
                               "为 True 时直接输出文本框内容，不再重新读盘。",
                }),
            },
            "hidden": {"unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("文本批量加载",)
    OUTPUT_TOOLTIPS = ("所有文件合并成的一条文本，接给「文本批量处理」的接口2",)
    FUNCTION = "run"
    CATEGORY = CATEGORY
    OUTPUT_NODE = False
    DESCRIPTION = ("读取文件夹或一批 txt/md/docx 文字文件，汇总成一条提示词往下游传。"
                   "支持选择文件、选择文件夹、拖拽文件与文件夹；节点上的文本框可直接编辑，"
                   "也能把剪贴板内容粘进来。")
    SEARCH_ALIASES = ["text load", "load text", "文本批量加载", "加载提示词", "txt load", "txt buchi load"]

    def run(self, files_json="[]", folder="", recursive=True, cached_text="",
            manual_edit=False, unique_id=None):

        # 文本框被手工改过（打字 / 粘贴）-> 输出以文本框为准，不再重新读盘。
        # 不然用户改了字，一执行就被文件内容覆盖回去，"能编辑"就成了摆设。
        if manual_edit:
            text = str(cached_text or "")
            print("[batch-Buchi 文本加载] 文本框被手工编辑过，直接输出文本框内容（%d 字）。" % len(text))
            return (text,)

        paths = []
        try:
            data = json.loads(files_json or "[]")
            if isinstance(data, list):
                for item in data:
                    if isinstance(item, dict):
                        p = item.get("path")
                    else:
                        p = item
                    if p:
                        paths.append(str(p))
        except Exception:
            paths = []

        folder = str(folder or "").strip().strip('"')
        if folder:
            paths.extend(it.list_files(folder, it.TEXT_EXTS + it.WORD_EXTS, recursive=bool(recursive)))

        # 去重（保持顺序）
        seen = set()
        uniq = []
        for p in paths:
            try:
                k = os.path.normcase(os.path.abspath(p))
            except Exception:
                k = p
            if k in seen:
                continue
            seen.add(k)
            uniq.append(p)

        if not uniq:
            if str(cached_text or "").strip():
                print("[batch-Buchi 文本加载] 没有文件可读，改用上次缓存的文本。")
                return (cached_text,)
            print("[batch-Buchi 文本加载] 没有选任何文件，输出空文本。"
                  "（请点「选择文件 / 选择文件夹」，或把文件拖进节点。）")
            return ("",)

        merged, details, errors = it.read_text_files(uniq)

        ok_count = len([d for d in details if d.get("ok")])
        if errors:
            for e in errors[:6]:
                print("[batch-Buchi 文本加载] 跳过：%s" % e)
        if not merged.strip() and str(cached_text or "").strip():
            print("[batch-Buchi 文本加载] 选中的文件都没读到内容，改用上次缓存的文本。")
            return (cached_text,)

        print("[batch-Buchi 文本加载] 读了 %d 个文件，合并后 %d 字。" % (ok_count, len(merged)))
        return (merged,)
