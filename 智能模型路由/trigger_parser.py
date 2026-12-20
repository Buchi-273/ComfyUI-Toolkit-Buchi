# -*- coding: utf-8 -*-
"""
trigger_parser.py
=================
决定每个 LoRA 最终用哪个触发词。

优先级(用户指令第九节)
----------------------
    Manual Trigger(手动填写)
        ↓
    Auto Trigger(自动检测 = 手工文档 → metadata)
        ↓
    None

多个来源的触发词会合并(不是取第一个),这样一个 LoRA 在文档里写了
多个触发词、或文档和 metadata 各写了一部分时都能用上。
"""

import os

from . import lora_notes_db
from . import lora_metadata


def _split_manual(text):
    """把用户手填的触发词拆成列表。支持逗号分隔。"""
    if not text:
        return []
    out = []
    for part in str(text).replace("\n", ",").split(","):
        p = part.strip()
        if p:
            out.append(p)
    return out


def parse_one(lora_name, lora_path, manual_trigger="", auto_trigger=True):
    """
    解析单个 LoRA 的触发词和注意事项。

    返回 dict:
        triggers     最终生效的触发词列表(已去重,保序)
        notes        使用注意事项文本(来自手工文档)
        source       数据来源标记: manual / notes / metadata / none
        matched_key  文档中匹配到的 key(便于 UI 提示)
        tags         metadata 里的高频标签,仅供参考
        weight_hint  文档里写的推荐权重
    """
    result = {
        "triggers": [],
        "notes": "",
        "source": "none",
        "matched_key": "",
        "tags": [],
        "weight_hint": "",
    }

    # 1) 查手工维护文档 —— 主数据源
    entry = None
    if lora_name:
        entry = lora_notes_db.lookup_lora(lora_name)

    doc_triggers = []
    if entry and entry["found"]:
        doc_triggers = _split_manual(entry.get("trigger", ""))
        result["notes"] = entry.get("notes", "")
        result["matched_key"] = entry.get("matched_key", "")
        result["weight_hint"] = entry.get("weight_hint", "")

    # 2) 读 metadata —— 兜底
    meta_triggers = []
    tags = []
    if auto_trigger and lora_path:
        md = lora_metadata.extract_from_metadata(lora_path)
        meta_triggers = md.get("triggers", [])
        tags = md.get("tags", [])

    result["tags"] = tags

    # 3) 合并自动来源
    auto = []
    for t in doc_triggers + meta_triggers:
        p = t.strip()
        if p and p not in auto:
            auto.append(p)

    # 4) 手动优先
    manual = _split_manual(manual_trigger)
    if manual:
        result["triggers"] = manual
        result["source"] = "manual"
        # 手动填了也照样带出注意事项,用户可能只填词想看说明
        return result

    if not auto_trigger:
        # 自动检测被关掉:只保留手动(上面已处理),不注入任何东西
        result["source"] = "disabled"
        return result

    if auto:
        result["triggers"] = auto
        result["source"] = "notes" if doc_triggers else "metadata"
        return result

    result["source"] = "none"
    return result


def format_triggers_for_display(triggers):
    """把触发词列表拼成给用户看的字符串。"""
    return ", ".join(triggers) if triggers else "None"


def build_notes_block(entries):
    """
    汇总多个 LoRA 的注意事项,拼成一段可直接显示的文本。

    entries: [(lora_name, notes, triggers, source), ...]
    """
    lines = []
    for name, notes, triggers, source in entries:
        if not notes and not triggers:
            continue
        lines.append(f"【{os.path.basename(name)}】")
        if triggers:
            lines.append(f"  触发词: {', '.join(triggers)}")
        else:
            lines.append("  触发词: None")
        if notes:
            for ln in str(notes).split("\n"):
                ln = ln.strip()
                if ln:
                    lines.append(f"  {ln}")
        lines.append("")

    if not lines:
        return "未在 lora_notes.json 中登记任何信息。\n\n使用方法:在 ComfyUI 根目录的 lora_notes.json 里按 LoRA 文件名添加条目。"

    return "\n".join(lines).rstrip()
