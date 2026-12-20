# -*- coding: utf-8 -*-
"""SKILL.md 文件加载与 frontmatter 解析。

只依赖标准库。frontmatter 解析覆盖 Buchi Skill 用到的 YAML 子集：
  key: value / key:\n  - item / 引号字符串 / 布尔 / 数字
不引入 PyYAML，避免依赖问题。
"""
import os
import re

FRONTMATTER_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*\n?(.*)\Z", re.S)

# 必填字段（缺任一即视为异常 Skill）
REQUIRED_FIELDS = ("name", "description")
# 已知字段白名单之外的字段不报错，但会原样保留在 meta["_extra"]
KNOWN_FIELDS = {
    "name", "description", "task_types", "input_types", "output_types",
    "supported_model_families", "enabled", "version", "author",
    "category",  # 一级分类（反推/文生图/图生图/视频提示词/文本工具），2026-11-24 加
}

_TRUE = {"true", "yes", "on", "启用"}
_FALSE = {"false", "no", "off", "停用"}


def _parse_scalar(raw):
    s = raw.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        return s[1:-1]
    low = s.lower()
    if low in _TRUE:
        return True
    if low in _FALSE:
        return False
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    if re.fullmatch(r"-?\d+\.\d+", s):
        return float(s)
    return s


def parse_frontmatter(text):
    """返回 (meta_dict, body_str, error_or_None)。meta 恒为 dict，body 恒为 str。"""
    m = FRONTMATTER_RE.match(text)
    if not m:
        return {}, text, "缺少 frontmatter（文件需以 --- 开头的元数据块）"
    raw_meta, body = m.group(1), m.group(2)
    meta = {}
    current_key = None
    for lineno, line in enumerate(raw_meta.splitlines(), 1):
        if not line.strip() or line.strip().startswith("#"):
            continue
        if line.startswith((" ", "\t")) or line.lstrip().startswith("- "):
            # 列表项
            item = line.strip()
            if item.startswith("- ") and current_key is not None:
                meta[current_key].append(_parse_scalar(item[2:]))
                continue
            return {}, body, "frontmatter 第 %d 行格式无法解析：%s" % (lineno, line.strip())
        kv = line.split(":", 1)
        if len(kv) != 2:
            return {}, body, "frontmatter 第 %d 行缺少冒号：%s" % (lineno, line.strip())
        key = kv[0].strip()
        val = kv[1].strip()
        current_key = key
        if val == "":
            meta[key] = []
        else:
            meta[key] = _parse_scalar(val)
    return meta, body, None


def load_skill_file(skill_dir, md_name="SKILL.md"):
    """读取一个 Skill 目录。返回 dict：
    {id, dir, file, name, description, ...meta, body, ok, errors[], exists}
    永不抛异常——坏文件也返回结构，errors 里写明原因。
    """
    out = {
        "id": os.path.basename(skill_dir.rstrip("/\\")),
        "dir": skill_dir,
        "file": os.path.join(skill_dir, md_name),
        "exists": False,
        "ok": False,
        "errors": [],
        "body": "",
        "enabled": True,
        "version": "0.0",
    }
    path = out["file"]
    if not os.path.isfile(path):
        out["errors"].append("缺少 SKILL.md：%s" % path)
        return out
    out["exists"] = True
    try:
        with open(path, "r", encoding="utf-8") as f:
            text = f.read()
    except OSError as e:
        out["errors"].append("读取失败：%s" % e)
        return out
    meta, body, err = parse_frontmatter(text)
    if err:
        out["errors"].append(err)
        return out
    out["body"] = body.strip()
    extra = {}
    for k, v in meta.items():
        if k in KNOWN_FIELDS:
            out[k] = v
        else:
            extra[k] = v
    out["_extra"] = extra
    if not isinstance(out.get("name"), str) or not out.get("name"):
        out["errors"].append("缺少必填字段 name")
    if not isinstance(out.get("description"), str) or not out.get("description"):
        out["errors"].append("缺少必填字段 description")
    for list_field in ("task_types", "input_types", "output_types", "supported_model_families"):
        if list_field in meta and not isinstance(meta[list_field], list):
            out["errors"].append("字段 %s 应为列表（每行一个 - 项）" % list_field)
    if not out["errors"]:
        out["ok"] = True
    return out
