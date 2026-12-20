# -*- coding: utf-8 -*-
"""Skill 合法性检查。检查与执行分离：这里只判"文件是否合规"，不预测执行效果。"""
import os

from . import skill_loader


def validate_skill(info):
    """在 loader 结果之上做合规检查。返回 errors 列表（空 = 合规）。"""
    errors = list(info.get("errors", []))
    # id / name 冲突在 registry 层查重，这里查字段级问题
    tts = info.get("task_types")
    if isinstance(tts, list):
        for t in tts:
            if not isinstance(t, str) or not t.strip():
                errors.append("task_types 含空/非法项")
                break
    enabled = info.get("enabled")
    if not isinstance(enabled, bool):
        # 缺省视为启用，但格式错要提示
        if "enabled" in info and info.get("_extra", {}).get("enabled") is not None:
            errors.append("enabled 字段应为 true/false")
    return errors


def scan_skills_dir(skills_root):
    """扫描 skills/ 目录。返回 (infos[], scan_error_or_None)。
    新增文件夹自动发现；没有 SKILL.md 的目录也会列出并带错误。"""
    infos = []
    if not os.path.isdir(skills_root):
        return infos, "Skill 目录不存在：%s" % skills_root
    try:
        entries = sorted(os.listdir(skills_root))
    except OSError as e:
        return infos, "Skill 目录读取失败：%s" % e
    for name in entries:
        path = os.path.join(skills_root, name)
        if not os.path.isdir(path):
            continue
        if name.startswith((".", "_")):
            continue
        infos.append(skill_loader.load_skill_file(path))
    return infos, None
