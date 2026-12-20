# -*- coding: utf-8 -*-
"""Skill 注册表：扫描 skills/ 目录 + 维护启用状态。

启用状态单独存 config/skill_states.json（与 Skill 原文件分离，
插件更新覆盖 skills/ 时不会动用户的启停记录）。
"""
import json
import os
import threading

from . import skill_loader, skill_validator

_lock = threading.Lock()


class SkillRegistry(object):
    def __init__(self, skills_root, states_file):
        self.skills_root = skills_root
        self.states_file = states_file
        self._skills = {}       # id -> info dict
        self._issues = {}       # id -> [错误…]
        self._dup_names = []    # 重复 name 的 id 列表
        self.last_scan_error = None
        self.rescan()

    # ---------- 状态文件 ----------
    def _load_states(self):
        try:
            with open(self.states_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
        except (OSError, ValueError):
            pass
        return {}

    def _save_states(self, states):
        os.makedirs(os.path.dirname(self.states_file), exist_ok=True)
        with open(self.states_file, "w", encoding="utf-8") as f:
            json.dump(states, f, ensure_ascii=False, indent=2)

    # ---------- 扫描 ----------
    def rescan(self):
        with _lock:
            self.last_scan_error = None
            infos, err = skill_validator.scan_skills_dir(self.skills_root)
            if err:
                self.last_scan_error = err
                self._skills, self._issues, self._dup_names = {}, {}, []
                return
            skills, issues = {}, {}
            for info in infos:
                sid = info["id"]
                errors = skill_validator.validate_skill(info)
                issues[sid] = errors
                if info["ok"] and not errors:
                    skills[sid] = info
            # name 查重（只在合法 Skill 之间）
            dup = []
            by_name = {}
            for sid, info in skills.items():
                by_name.setdefault(info.get("name", ""), []).append(sid)
            for name, sids in by_name.items():
                if name and len(sids) > 1:
                    dup.extend(sids)
            self._skills, self._issues, self._dup_names = skills, issues, dup
            # 新发现的 Skill 默认启用（策略：可用即启用，用户可手动停）
            states = self._load_states()
            changed = False
            for sid in self._skills:
                if sid not in states:
                    states[sid] = True
                    changed = True
            if changed:
                try:
                    self._save_states(states)
                except OSError:
                    pass

    # ---------- 查询 ----------
    def all_entries(self):
        """返回列表视图（含异常项），供界面展示。每项带 enabled/issues。"""
        states = self._load_states()
        out = []
        seen = set()
        for sid, info in self._skills.items():
            seen.add(sid)
            out.append(self._entry(info, states))
        for sid, errs in self._issues.items():
            if sid not in seen:
                out.append({
                    "id": sid, "name": sid, "description": "",
                    "enabled": False, "ok": False,
                    "issues": list(errs),
                    "task_types": [], "input_types": [], "output_types": [],
                    "supported_model_families": [], "version": "",
                })
        return out

    def _entry(self, info, states):
        return {
            "id": info["id"],
            "name": info.get("name", info["id"]),
            "category": info.get("category", ""),
            "description": info.get("description", ""),
            "file": info.get("file", ""),
            "enabled": bool(states.get(info["id"], True)),
            "ok": True,
            "issues": (["与其它 Skill 重名"] if info["id"] in self._dup_names else []),
            "task_types": info.get("task_types") if isinstance(info.get("task_types"), list) else [],
            "input_types": info.get("input_types") if isinstance(info.get("input_types"), list) else [],
            "output_types": info.get("output_types") if isinstance(info.get("output_types"), list) else [],
            "supported_model_families": info.get("supported_model_families") if isinstance(info.get("supported_model_families"), list) else [],
            "version": info.get("version", ""),
        }

    def enabled_skills(self):
        """仅启用且合规的 Skill（自动调度与节点下拉用）。"""
        return [e for e in self.all_entries() if e["ok"] and e["enabled"] and not e["issues"]]

    def get(self, skill_id):
        """取一个启用中的 Skill；不可用返回 (None, 原因)。"""
        states = self._load_states()
        if skill_id in self._issues and skill_id not in self._skills:
            return None, "Skill 文件异常：%s" % "；".join(self._issues[skill_id])
        if skill_id not in self._skills:
            return None, "Skill 不存在（可能已删除，试试重新扫描）：%s" % skill_id
        if not states.get(skill_id, True):
            return None, "Skill 已停用：%s" % skill_id
        if skill_id in self._dup_names:
            return None, "Skill 与其它 Skill 重名，拒绝执行：%s" % skill_id
        return self._skills[skill_id], None

    # ---------- 操作 ----------
    def set_enabled(self, skill_id, enabled):
        states = self._load_states()
        states[skill_id] = bool(enabled)
        try:
            self._save_states(states)
        except OSError as e:
            return "启用状态写入失败：%s" % e
        return None

    def create_skill(self, skill_id, name, description, task_type="prompt_optimization",
                     input_type="text", model_families=None):
        """真实写盘新建 Skill。返回 (None 或错误)。目录/文件已存在则拒绝覆盖。"""
        if not re_ok_id(skill_id):
            return "Skill id 只能用字母、数字、连字符（例：prompt-optimize）"
        d = os.path.join(self.skills_root, skill_id)
        md = os.path.join(d, "SKILL.md")
        if os.path.exists(md):
            return "已存在同名 Skill，不做覆盖：%s" % md
        fams = model_families or ["unknown"]
        fam_lines = "\n".join("  - %s" % f for f in fams)
        content = """---
name: %s
description: %s
task_types:
  - %s
input_types:
  - %s
output_types:
  - text
supported_model_families:
%s
enabled: true
version: "0.1.0"
---

# %s

## 任务目标
（在这里写这个 Skill 要达成什么。）

## 执行规则
1. 保留用户明确指定的内容，不擅自添加冲突项。
2. （补充规则……）

## 输出要求
只输出结果本身，除非用户另有要求。
""" % (name, description, task_type, input_type, fam_lines, name)
        try:
            os.makedirs(d, exist_ok=True)
            with open(md, "w", encoding="utf-8") as f:
                f.write(content)
        except OSError as e:
            return "Skill 写入失败：%s" % e
        self.rescan()
        return None

    def stats(self):
        entries = self.all_entries()
        enabled = sum(1 for e in entries if e["ok"] and e["enabled"] and not e["issues"])
        abnormal = sum(1 for e in entries if not e["ok"] or e["issues"])
        return {"total": len(entries), "enabled": enabled, "abnormal": abnormal}


import re  # noqa: E402  (底部引入，避免顶部杂乱)


def re_ok_id(skill_id):
    return bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", skill_id))
