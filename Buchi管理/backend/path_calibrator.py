# -*- coding: utf-8 -*-
"""
path_calibrator.py
==================
功能一：校准路径（模型文件不动，只改工作流里的模型选择值）。

这里只做“服务端能负责的那一半”：
  · 校验目标取值确实是该加载器下拉框里的合法条目；
  · 校验它对应的真实文件存在、且不是半截文件；
  · 记住这次映射（下次同样的工作流值直接命中）；
真正改工作流的那一步在前端（改的是内存里的节点控件值，不动磁盘文件）。
改完前端会把结果回传，由 verify_after() 用同一套分析逻辑复查一遍。
"""

import os
from typing import Any

from . import logger as logmod
from . import matcher as m
from . import model_detector as md
from . import validator as vd
from .indexer import INDEX


def approve(items: list[dict[str, Any]]) -> dict[str, Any]:
    """逐项确认要写入工作流的取值。返回 approved / rejected 两摞。"""
    approved: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    refreshed: set[str] = set()

    for it in items or []:
        category = it.get("category") or ""
        node_id = str(it.get("node_id"))
        widget = it.get("widget") or ""
        old = it.get("old") or ""
        new = it.get("new") or ""
        abs_path = it.get("abs_path") or ""

        rec = {"key": it.get("key"), "node_id": node_id, "widget": widget,
               "old": old, "new": new, "category": category, "abs_path": abs_path,
               "scope": it.get("scope") or "root", "reason": ""}

        if not category:
            rec["reason"] = "没有模型类别，无法校准"
            rejected.append(rec)
            continue
        if not new:
            # 允许“清空”吗？不允许：清空会让节点报错
            rec["reason"] = "没有可写入的新取值"
            rejected.append(rec)
            continue

        if category not in refreshed:
            md.refresh_category_cache([category])
            refreshed.add(category)

        v = vd.verify_choice(category, new, force_refresh=False)
        if not v["ok"]:
            rec["reason"] = v.get("error") or "取值不在该加载器的候选清单里"
            rejected.append(rec)
            continue

        real = v.get("resolved_path") or abs_path
        if real:
            if not os.path.isfile(real):
                rec["reason"] = "换算出的本地文件不存在"
                rejected.append(rec)
                continue
            if md.in_progress_suffix(real):
                rec["reason"] = "这个文件看起来还没下载完（临时后缀），先不要用它"
                rejected.append(rec)
                continue

        rec["abs_path"] = real or abs_path
        rec["choice"] = new
        approved.append(rec)
        try:
            if old and real:
                INDEX.add_mapping(category, old, real, new, it.get("node_type"))
            if real:
                INDEX.revive_model(real)
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"记录映射失败: {e}")

    if approved:
        INDEX.record_adaptation("", "", "calibrate", {
            "approved": len(approved), "rejected": len(rejected),
            "items": [{"node": a["node_id"], "widget": a["widget"],
                       "old": a["old"], "new": a["new"]} for a in approved],
        })
    return {"ok": bool(approved), "approved": approved, "rejected": rejected}


def resolve_manual(category: str, abs_path: str) -> dict[str, Any]:
    """用户在候选里手动指定了一个文件，换算成可写入的取值。"""
    out = {"ok": False, "category": category, "abs_path": abs_path,
           "choice": None, "error": ""}
    if not category:
        out["error"] = "缺少模型类别"
        return out
    if not os.path.isfile(abs_path):
        out["error"] = "文件不存在"
        return out
    if md.in_progress_suffix(abs_path):
        out["error"] = "文件还没下载完，暂不能使用"
        return out
    md.refresh_category_cache([category])
    choice = md.choice_for_path(category, abs_path)
    if not choice:
        out["error"] = ("这个文件不在该类别任何已注册目录里，"
                        "不能直接写进工作流（请改用「模型归位」）")
        return out
    v = vd.verify_choice(category, choice, force_refresh=False)
    out["choice"] = choice
    out["ok"] = bool(v["ok"])
    if not v["ok"]:
        out["error"] = v.get("error") or "取值校验未通过"
    return out


def verify_after(before_report: dict, after_report: dict,
                 touched_keys: set[str]) -> dict[str, Any]:
    """适配完成后复查：被处理过的问题项是不是真的变成 ok 了。"""
    res = vd.verify_workflow_after(before_report, after_report, touched_keys)
    res["remaining"] = (after_report or {}).get("summary", {})
    return res


def build_calibration_for_candidate(item: dict[str, Any], candidate: dict[str, Any]) -> dict[str, Any]:
    """把分析项 + 用户选中的候选，合成一条可直接执行的校准指令。"""
    category = item.get("category")
    node_refs = item.get("refs") or []
    out = {"ok": False, "category": category, "updates": [], "error": ""}
    if not category:
        out["error"] = "缺少模型类别"
        return out
    abs_path = candidate.get("abs_path")
    if not abs_path:
        out["error"] = "候选缺少文件路径"
        return out
    r = resolve_manual(category, abs_path)
    if not r["ok"]:
        out["error"] = r["error"]
        return out
    for ref in node_refs:
        out["updates"].append({
            "node_id": ref.get("node_id"),
            "widget": ref.get("widget"),
            "old": ref.get("value"),
            "new": r["choice"],
            "category": category,
            "abs_path": abs_path,
            "key": item.get("key"),
            "node_type": ref.get("node_type"),
            "scope": ref.get("scope"),
            "appliable": ref.get("appliable", True),
        })
    out["ok"] = True
    out["choice"] = r["choice"]
    return out
