# -*- coding: utf-8 -*-
"""
validator.py
============
“真的成了吗”的校验层。

原则（项目书第十三/十四章）：
  不得用“我觉得应该可以”代替“实际验证通过”。
  所以每类操作都有一句可执行的验证：文件大小/哈希、下拉框清单里真的有这个值、
  ComfyUI 队列是否在跑、目标目录是否可写。
"""

import os
from typing import Any

from . import logger as logmod
from . import model_detector as md
from .config_manager import CONFIG
from .matcher import compute_sha256


def verify_file(path: str, expected_size: int | None = None,
                expected_sha: str | None = None) -> dict[str, Any]:
    out = {"ok": False, "path": path, "exists": False, "size": None,
           "size_match": None, "sha256": None, "sha_match": None, "error": ""}
    if not os.path.isfile(path):
        out["error"] = "文件不存在"
        return out
    out["exists"] = True
    try:
        st = os.stat(path)
        out["size"] = int(st.st_size)
    except OSError as e:
        out["error"] = f"无法读取文件状态: {e}"
        return out
    if expected_size is not None:
        out["size_match"] = int(expected_size) == out["size"]
        if not out["size_match"]:
            out["error"] = f"大小不一致：期望 {expected_size}，实际 {out['size']}"
            return out
    if expected_sha:
        out["sha256"] = compute_sha256(path)
        out["sha_match"] = out["sha256"] == expected_sha
        if not out["sha_match"]:
            out["error"] = "SHA256 不一致"
            return out
    out["ok"] = True
    return out


def verify_choice(category: str, value: str, force_refresh: bool = True) -> dict[str, Any]:
    """确认这个取值真的出现在加载器的候选清单里（B09 / C14）。"""
    out = {"ok": False, "category": category, "value": value,
           "in_list": False, "resolved_path": None, "error": ""}
    if not category or not value:
        out["error"] = "缺少类别或取值"
        return out
    try:
        if force_refresh:
            md.refresh_category_cache([category])
        lst = md.filename_list(category)
        out["in_list"] = value in lst
        out["count"] = len(lst)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"读取模型清单失败: {e}"
        return out
    if not out["in_list"]:
        hit = [x for x in md.filename_list(category)
               if os.path.basename(x).lower() == os.path.basename(value).lower()]
        out["error"] = (
            "清单里没有这个取值" + (f"（有同名但路径不同：{hit[0]}）" if hit else
                                "（请确认文件已放到该类别的模型目录）")
        )
        return out
    p = md.resolve_value_path(category, value)
    out["resolved_path"] = p
    if not p:
        out["error"] = "清单里有该值，但解析不到真实文件"
        return out
    out["ok"] = True
    return out


def verify_category_dir(category: str) -> dict[str, Any]:
    root = md.primary_root(category)
    out = {"ok": False, "root": root, "writable": False, "error": ""}
    if not root:
        out["error"] = f"类别 {category} 没有已注册的模型目录"
        return out
    out["exists"] = os.path.isdir(root)
    probe_dir = root
    if not out["exists"]:
        probe_dir = os.path.dirname(root)
    try:
        out["writable"] = os.access(probe_dir, os.W_OK)
    except Exception:  # noqa: BLE001
        out["writable"] = False
    if not out["writable"]:
        out["error"] = f"目录不可写: {probe_dir}"
        return out
    out["ok"] = True
    return out


def queue_running() -> tuple[bool, str]:
    """ComfyUI 是否正在跑任务（C05：正在用的模型不动）。"""
    try:
        from server import PromptServer  # noqa: PLC0415

        q = getattr(PromptServer.instance, "prompt_queue", None)
        if q is None:
            return False, ""
        cur = q.get_current_queue() or ()
        running = bool(cur and cur[0])
        pending = bool(len(cur) > 1 and cur[1])
        if running:
            return True, "ComfyUI 正在执行任务，暂时不移动模型"
        if pending:
            return True, "ComfyUI 队列里还有待执行任务，建议等跑完再移动"
        return False, ""
    except Exception:  # noqa: BLE001
        return False, ""


def preflight_relocation(plans: list[dict]) -> dict[str, Any]:
    """批量归位前的整体预检：队列、目录、冲突、空间。"""
    issues: list[dict] = []
    if CONFIG.get("block_relocation_when_queue_running", True):
        running, why = queue_running()
        if running:
            issues.append({"scope": "queue", "reason": why, "blocking": True})
    cats = sorted({p.get("category") for p in plans if p.get("category")})
    for c in cats:
        v = verify_category_dir(c)
        if not v["ok"]:
            issues.append({"scope": f"category:{c}", "reason": v["error"] or "目录不可用",
                           "blocking": True})
    for p in plans:
        if p.get("noop"):
            continue   # 目标已有同一份文件，不需要执行，也不算阻塞
        if p.get("conflict"):
            issues.append({
                "scope": f"conflict:{p.get('key')}",
                "reason": "目标已存在同名文件，且不是同一个文件",
                "blocking": True,
                "plan": p,
            })
        elif p.get("blocked_reason"):
            issues.append({
                "scope": f"plan:{p.get('key')}",
                "reason": p["blocked_reason"],
                "blocking": True,
                "plan": p,
            })
    blocking = [i for i in issues if i.get("blocking")]
    return {"ok": not blocking, "issues": issues, "blocking_count": len(blocking)}


def verify_workflow_after(report_before: dict, report_after: dict,
                          touched_keys: set[str]) -> dict[str, Any]:
    """对比适配前后的分析结果，确认这些问题真的消失了（T16/T17 的核心）。"""
    before = {i["key"]: i for i in (report_before or {}).get("items", [])}
    after = {i["key"]: i for i in (report_after or {}).get("items", [])}
    fixed, still, unknown = [], [], []
    for k in touched_keys:
        a = after.get(k)
        if a is None:
            unknown.append(k)
            continue
        if a.get("status") == "ok":
            fixed.append(k)
        else:
            still.append({"key": k, "status": a.get("status"), "reason": a.get("reason")})
    return {
        "fixed": fixed,
        "still": still,
        "unknown": unknown,
        "ok": not still and not unknown,
    }
