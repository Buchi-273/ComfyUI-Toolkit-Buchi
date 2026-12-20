# -*- coding: utf-8 -*-
"""
lora_metadata.py
================
从 safetensors 文件里读取 metadata,作为手工文档之外的**兜底**数据源。

实测结论(本机 117 个 LoRA)
------------------------
含 trigger_words / activation_text / keywords 等标准字段的文件:0 个
仅含 ss_tag_frequency 的:14 个,且内容是 {"1_realistic": {"realistic": 1}},
属于训练标签统计而非触发词
metadata 完全为空:20 个

所以这一层对本机现有文件基本无效,但保留:
1. 以后下载的 kohya 格式 LoRA 可能确实写了触发词
2. 文档没登记时至少能显示 ss_tag_frequency 里的高频标签供参考

只读 header,不加载权重张量,速度快、内存占用低。
"""

import json
import os
import struct
import threading

# {lora绝对路径: (mtime, size, metadata_dict)}
_META_CACHE = {}
_LOCK = threading.Lock()

# 尝试解析为触发词的字段,按可信度排序
TRIGGER_FIELDS = [
    "trigger_words",
    "activation_text",
    "activation",
    "keywords",
    "trigger",
]

# 只做参考展示、不当作触发词的字段
TAG_FIELDS = ["tags", "tag", "caption", "prompt"]


def _read_safetensors_header(path):
    """
    只读 safetensors 文件头。

    格式:前 8 字节小端 uint64 = header 长度,接着 header_size 字节的 JSON。
    绝不做 mmap / load,避免大文件占内存。
    """
    with open(path, "rb") as f:
        raw_len = f.read(8)
        if len(raw_len) < 8:
            return {}
        header_size = struct.unpack("<Q", raw_len)[0]
        # 防御:header 不可能超过 100MB
        if header_size <= 0 or header_size > 100 * 1024 * 1024:
            return {}
        header = f.read(header_size)
        if len(header) < header_size:
            return {}
        data = json.loads(header.decode("utf-8", errors="replace"))

    meta = data.get("__metadata__", {})
    return meta if isinstance(meta, dict) else {}


def read_metadata(lora_path):
    """
    读取 LoRA 的 metadata,带 mtime 缓存。

    读取失败返回空 dict,不抛异常 —— 任何异常都不该中断工作流。
    """
    if not lora_path or not os.path.isfile(lora_path):
        return {}

    try:
        st = os.stat(lora_path)
        sig = (st.st_mtime, st.st_size)
    except OSError:
        return {}

    with _LOCK:
        cached = _META_CACHE.get(lora_path)
        if cached and cached[0] == sig:
            return cached[1]

    try:
        meta = _read_safetensors_header(lora_path)
    except Exception as e:
        print(f"[H3 Smart LoRA] metadata 读取失败 {os.path.basename(lora_path)}: {e}")
        meta = {}

    with _LOCK:
        _META_CACHE[lora_path] = (sig, meta)
    return meta


def _as_list(value):
    """把字段值统一成字符串列表。支持 str / list / dict / 逗号分隔串。"""
    out = []
    if value is None:
        return out

    if isinstance(value, str):
        v = value.strip()
        if not v:
            return out
        # 一整行 json 数组的情况
        if v.startswith("[") and v.endswith("]"):
            try:
                parsed = json.loads(v)
                if isinstance(parsed, list):
                    return [str(x).strip() for x in parsed if str(x).strip()]
            except Exception:
                pass
        # 逗号分隔
        for part in v.split(","):
            p = part.strip()
            if p:
                out.append(p)
        return out

    if isinstance(value, list):
        for x in value:
            out.extend(_as_list(x))
        return out

    if isinstance(value, dict):
        for k in value.keys():
            ks = str(k).strip()
            if ks:
                out.append(ks)
        return out

    return out


def _top_tags(tag_freq_json, limit=5):
    """
    从 ss_tag_frequency 里取高频标签。

    结构形如 {"1_realistic": {"realistic": 1}} —— 外层是训练集编号,
    内层是 {标签: 出现次数}。跨所有训练集聚合后取前 N。
    这些是**训练标签**,不等于触发词,只作为参考展示。
    """
    try:
        data = json.loads(tag_freq_json)
    except Exception:
        return []

    if not isinstance(data, dict):
        return []

    counter = {}
    for _dataset, tags in data.items():
        if not isinstance(tags, dict):
            continue
        for tag, count in tags.items():
            tag = str(tag).strip()
            if not tag:
                continue
            try:
                counter[tag] = counter.get(tag, 0) + float(count)
            except (TypeError, ValueError):
                counter[tag] = counter.get(tag, 0) + 1.0

    ranked = sorted(counter.items(), key=lambda kv: kv[1], reverse=True)
    return [t for t, _ in ranked[:limit]]


def extract_from_metadata(lora_path):
    """
    从 metadata 提取触发词候选。

    返回: {"triggers": [str], "tags": [str], "has_metadata": bool}
    triggers 可能是空列表 —— 表示这个文件没写触发词,属于正常情况。
    """
    meta = read_metadata(lora_path)
    if not meta:
        return {"triggers": [], "tags": [], "has_metadata": False}

    triggers = []
    for field in TRIGGER_FIELDS:
        if field in meta:
            triggers.extend(_as_list(meta[field]))

    # 去重保序
    seen = set()
    uniq = []
    for t in triggers:
        k = t.strip().lower()
        if k and k not in seen:
            seen.add(k)
            uniq.append(t.strip())

    # 参考标签
    tags = []
    if "ss_tag_frequency" in meta:
        tags = _top_tags(meta["ss_tag_frequency"])
    if not tags:
        for field in TAG_FIELDS:
            if field in meta:
                tags.extend(_as_list(meta[field])[:5])

    return {"triggers": uniq, "tags": tags[:5], "has_metadata": True}


def clear_cache():
    """清空 metadata 缓存。"""
    with _LOCK:
        _META_CACHE.clear()
