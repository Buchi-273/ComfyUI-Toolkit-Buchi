# -*- coding: utf-8 -*-
"""
workflow_lib.py
===============
工作流库：列出工作流目录里的文件，逐个跑模型检测，并把结果汇成“多工作流”视图。

为什么要单独一层
----------------
单工作流检测（matcher.analyze）是一次性的、同步的、只对一个文件负责；
插件依赖统计必须跨多个文件聚合（“哪个包被哪几个工作流用到”）。
这层只做“遍历 + 聚合 + 进度”，不重复实现任何匹配逻辑，全部复用 matcher。

纪律：
  · 只读工作流 JSON，绝不写回；
  · 单个文件出错只影响它自己，不中断整批；
  · 可随时取消，取消不产出半成品统计（前端会看到 cancelled）。
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any

from . import logger as logmod
from . import matcher as m
from . import plugins as pg
from . import workflow_parser as wp
from . import workflow_writer as ww

# 一次批量最多解析多少个文件：防止用户目录里有几千个备份时把界面拖死
MAX_FILES = 400

_lock = threading.Lock()
STATE: dict[str, Any] = {
    "running": False,
    "cancelled": False,
    "started": 0.0,
    "finished": 0.0,
    "total": 0,
    "done": 0,
    "current": "",
    "error": "",
    "items": [],
    "plugins": None,
    "scope": "",
}
_cancel = threading.Event()
_thread: threading.Thread | None = None


def _scan_dir(root: str, limit: int = MAX_FILES) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not root or not os.path.isdir(root):
        return out
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fn in filenames:
            if not fn.lower().endswith(".json"):
                continue
            p = os.path.join(dirpath, fn)
            try:
                st = os.stat(p)
            except OSError:
                continue
            rel = os.path.relpath(p, root)
            out.append({
                "name": os.path.splitext(fn)[0],
                "rel": rel.replace(os.sep, "/"),
                "path": p,
                "size": st.st_size,
                "mtime": st.st_mtime,
            })
            if len(out) >= limit:
                return sorted(out, key=lambda x: -x["mtime"])
    return sorted(out, key=lambda x: -x["mtime"])


def list_workflows() -> dict[str, Any]:
    root = ww.workflow_root()
    items = _scan_dir(root)
    return {
        "ok": bool(root),
        "dir": root,
        "total": len(items),
        "items": items,
        "truncated": len(items) >= MAX_FILES,
        "error": "" if root else "找不到工作流目录（ComfyUI 的 user 目录下没有 workflows）",
    }


def _collect_node_types(wf: Any, name: str) -> dict[str, dict[str, Any]]:
    """从工作流 JSON 里抽节点类型 + 接口指纹（递归进子图）。

    只认界面格式的 nodes；API 格式（{id:{class_type}}）没有 inputs/outputs 的类型信息，
    但仍能统计“用到哪些节点类型”，接口指纹留空（替代分析会明确说无法比对）。
    """
    out: dict[str, dict[str, Any]] = {}

    def add(ntype: str, nd: dict) -> None:
        ntype = str(ntype or "").strip()
        if not ntype:
            return
        rec = out.setdefault(ntype, {
            "title": "", "count": 0, "workflows": [], "ins": [], "outs": [],
        })
        rec["count"] += 1
        if not rec["title"]:
            rec["title"] = str(nd.get("title") or "") if isinstance(nd, dict) else ""
        if name not in rec["workflows"]:
            rec["workflows"].append(name)
        iface = pg.workflow_node_interface(nd) if isinstance(nd, dict) else {}
        for t in iface.get("ins") or []:
            if t not in rec["ins"]:
                rec["ins"].append(t)
        for t in iface.get("outs") or []:
            if t not in rec["outs"]:
                rec["outs"].append(t)

    def walk(nodes: Any) -> None:
        if not isinstance(nodes, list):
            return
        for nd in nodes:
            if not isinstance(nd, dict):
                continue
            add(nd.get("type"), nd)

    if isinstance(wf, dict):
        walk(wf.get("nodes"))
        sub = wf.get("definitions")
        if isinstance(sub, dict):
            for sg in (sub.get("subgraphs") or []):
                if isinstance(sg, dict):
                    walk(sg.get("nodes"))
        # API 格式
        for k, v in wf.items():
            if isinstance(v, dict) and "class_type" in v:
                add(v.get("class_type"), {})

    return out


def usage_for_workflow(wf: Any, name: str) -> dict[str, dict[str, Any]]:
    """单个工作流的节点使用情况（只读，不落全局状态、不扫工作流目录）。

    「插件」页按用户要求只看**当前打开的工作流**，不再批量扫全库（2026-12-02）。
    """
    return _collect_node_types(wf, name or "当前工作流")


# ---------------------------------------------------------------- 跨工作流：节点被谁用过
# 用户要的是「这个节点除了当前工作流，还有别的流在用吗」。批量结果里本来就带
# 节点→工作流，先复用它；没跑过批量才去扫目录（只解析结构、不算模型，代价小得多）。
_CROSS_TTL = 60.0
_cross_cache: dict[str, Any] = {"at": 0.0, "data": None}


def _types_only(wf: Any) -> set[str]:
    """只要节点类型名，不要接口指纹 —— 跨工作流统计用不着那么细。"""
    out: set[str] = set()

    def walk(nodes: Any) -> None:
        if not isinstance(nodes, list):
            return
        for nd in nodes:
            if isinstance(nd, dict):
                t = str(nd.get("type") or "").strip()
                if t:
                    out.add(t)

    if isinstance(wf, dict):
        walk(wf.get("nodes"))
        sub = wf.get("definitions")
        if isinstance(sub, dict):
            for sg in (sub.get("subgraphs") or []):
                if isinstance(sg, dict):
                    walk(sg.get("nodes"))
        for _k, v in wf.items():
            if isinstance(v, dict) and "class_type" in v:
                out.add(str(v.get("class_type") or "").strip())
    out.discard("")
    return out


def cross_usage(fresh: bool = False) -> dict[str, Any]:
    """{节点类型: [用到它的工作流名]}，用于回答“还有别的流在用吗”。只读。"""
    now = time.time()
    if not fresh and _cross_cache["data"] is not None and now - _cross_cache["at"] < _CROSS_TTL:
        return _cross_cache["data"]

    nodes: dict[str, list[str]] = {}
    source = ""
    files = 0

    # 一级：批量检测快照（口径与插件页一致，且零成本）
    try:
        rep = (status().get("plugins") or {})
        for n in (rep.get("nodes") or []):
            t = str(n.get("type") or "")
            if t:
                nodes[t] = [str(x) for x in (n.get("workflows") or [])]
        if nodes:
            source = "batch"
            files = int(status().get("total") or 0)
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"复用批量结果失败: {e}")

    # 二级：扫工作流目录（只看结构）
    if not nodes:
        found = list_workflows()
        for it in (found.get("items") or []):
            if it["size"] > 8 * 1024 * 1024:
                continue
            try:
                with open(it["path"], "r", encoding="utf-8", errors="ignore") as f:
                    data = json.load(f)
            except Exception:  # noqa: BLE001
                continue
            files += 1
            for t in _types_only(data):
                bucket = nodes.setdefault(t, [])
                if it["name"] not in bucket:
                    bucket.append(it["name"])
        source = "dir"

    data = {"nodes": nodes, "source": source, "files": files, "at": now}
    _cross_cache.update({"at": now, "data": data})
    return data


def _brief_item(report: dict, path: str) -> dict[str, Any]:
    rep = report.get("report") or report
    summ = rep.get("summary") or {}
    items = []
    for it in rep.get("items") or []:
        if it.get("status") == "ok":
            continue
        items.append({
            "status": it.get("status"),
            "value": it.get("value"),
            "category": it.get("category"),
            "node_id": it.get("node_id"),
            "title": it.get("title"),
            "widget": it.get("widget"),
            "reason": it.get("reason"),
        })
    return {
        "name": rep.get("name") or "",
        "path": path,
        "ok": True,
        "summary": {
            "total": summ.get("total", 0),
            "refs": summ.get("refs", 0),
            "ok": summ.get("ok", 0),
            "problems": (summ.get("actionable", 0) + summ.get("human", 0)),
            "missing": summ.get("missing", 0),
            "unconfirmed": summ.get("unconfirmed", 0),
            "needs_action": bool(summ.get("needs_action")),
            "embedding_missing": summ.get("embedding_missing", 0),
        },
        "problems": items,
        "scan_complete": bool((rep.get("scan") or {}).get("complete")),
    }


def _merge_usage(target: dict[str, dict], src: dict[str, dict]) -> None:
    for ntype, info in src.items():
        rec = target.get(ntype)
        if rec is None:
            target[ntype] = {
                "title": info.get("title") or "",
                "count": int(info.get("count") or 0),
                "workflows": list(info.get("workflows") or []),
                "ins": list(info.get("ins") or []),
                "outs": list(info.get("outs") or []),
            }
            continue
        rec["count"] += int(info.get("count") or 0)
        for w in info.get("workflows") or []:
            if w not in rec["workflows"]:
                rec["workflows"].append(w)
        for t in info.get("ins") or []:
            if t not in rec["ins"]:
                rec["ins"].append(t)
        for t in info.get("outs") or []:
            if t not in rec["outs"]:
                rec["outs"].append(t)
        if not rec["title"]:
            rec["title"] = info.get("title") or ""


def _run_batch(paths: list[str], scope: str) -> None:
    usage: dict[str, dict] = {}
    items: list[dict] = []
    for i, p in enumerate(paths):
        if _cancel.is_set():
            with _lock:
                STATE["cancelled"] = True
                STATE["error"] = "已取消"
            break
        with _lock:
            STATE["current"] = os.path.basename(p)
            STATE["done"] = i
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            name = os.path.splitext(os.path.basename(p))[0]
            _merge_usage(usage, _collect_node_types(data, name))
            rep = m.analyze(data, name)
            items.append(_brief_item(rep, p))
        except Exception as e:  # noqa: BLE001
            logmod.debug(f"读取工作流失败 {p}: {e}")
            items.append({"name": os.path.splitext(os.path.basename(p))[0], "path": p,
                          "ok": False, "error": f"读取失败: {e}", "summary": {}, "problems": []})
    merged = {
        "items": items,
        "done": len(items),
        "plugins": pg.analyze(usage) if usage else None,
        "error": STATE.get("error") or "",
        "cancelled": _cancel.is_set(),
    }
    with _lock:
        STATE.update(merged)
        STATE["running"] = False
        STATE["current"] = ""
        STATE["finished"] = time.time()
        STATE["scope"] = scope
    pg.clear_cache()
    _save_snapshot()


# ---------------------------------------------------------------- 结果落盘
# 批量结果只存在内存里的话，ComfyUI 一重启就得重跑一遍（本机要 1-2 分钟），
# 界面上会突然变回“未统计”。所以把精简结果存到插件数据目录，启动时读回来。
_SNAP_NAME = "workflows_batch.json"


def _snap_path() -> str:
    from .config_manager import CONFIG  # noqa: PLC0415

    try:
        CONFIG.ensure_dirs()
        return os.path.join(CONFIG.data_dir, _SNAP_NAME)
    except Exception:  # noqa: BLE001
        return ""


def _save_snapshot() -> None:
    p = _snap_path()
    if not p:
        return
    try:
        data = {
            "finished": STATE.get("finished") or 0,
            "total": STATE.get("total") or 0,
            "items": STATE.get("items") or [],
            "plugins": STATE.get("plugins"),
            "scope": STATE.get("scope") or "",
        }
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        os.replace(tmp, p)
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"保存批量结果失败: {e}")


_loaded = False


def _load_snapshot() -> None:
    global _loaded
    if _loaded:
        return
    _loaded = True
    p = _snap_path()
    if not p or not os.path.isfile(p):
        return
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"读取批量结果失败: {e}")
        return
    with _lock:
        if STATE.get("items"):
            return
        STATE.update({
            "items": data.get("items") or [],
            "plugins": data.get("plugins"),
            "finished": data.get("finished") or 0,
            "total": data.get("total") or 0,
            "done": len(data.get("items") or []),
            "scope": data.get("scope") or "",
        })


def start(paths: list[str] | None = None, all_files: bool = False) -> dict[str, Any]:
    """启动批量分析线程。paths 为空或 all_files=True 时扫整个工作流目录。"""
    global _thread
    with _lock:
        if STATE["running"]:
            return {"ok": False, "error": "批量检测正在进行中"}
    if all_files or not paths:
        found = list_workflows()
        if not found.get("ok"):
            return {"ok": False, "error": found.get("error") or "没有可检测的工作流"}
        paths = [it["path"] for it in found["items"]]
    if not paths:
        return {"ok": False, "error": "工作流目录是空的"}
    _cancel.clear()
    with _lock:
        STATE.update({
            "running": True, "cancelled": False, "started": time.time(),
            "finished": 0.0, "total": len(paths), "done": 0, "current": "",
            "error": "", "items": [], "plugins": None, "scope": "all",
        })
    _thread = threading.Thread(target=_run_batch, args=(paths, "all"), daemon=True,
                               name="maa-workflow-batch")
    _thread.start()
    return {"ok": True, "total": len(paths)}


def cancel() -> dict[str, Any]:
    if not STATE.get("running"):
        return {"ok": False, "error": "当前没有在跑批量检测"}
    _cancel.set()
    return {"ok": True}


def status() -> dict[str, Any]:
    _load_snapshot()
    with _lock:
        snap = dict(STATE)
    snap["progress"] = (snap["done"] / snap["total"]) if snap.get("total") else 0.0
    return snap


# ---------------------------------------------------------------- 文件名被谁引用
_ref_cache: dict[str, Any] = {"key": None, "at": 0.0, "map": {}}
_REF_TTL = 30.0


def refs_for(names: list[str], fresh: bool = False) -> dict[str, list[str]]:
    """{文件名(小写): [用到它的工作流名]}。

    做法是纯文本包含判断：工作流 JSON 里模型名就是字符串，没必要为这个去解析整棵树。
    只读，不写回任何文件。
    """
    key = tuple(sorted({str(n).lower() for n in names if str(n).strip()}))
    now = time.time()
    if (not fresh and _ref_cache["key"] == key
            and now - _ref_cache["at"] < _REF_TTL):
        return _ref_cache["map"]

    out: dict[str, list[str]] = {k: [] for k in key}
    if not key:
        return out
    found = list_workflows()
    root = found.get("dir") or ""
    for it in found.get("items") or []:
        if it["size"] > 8 * 1024 * 1024:
            continue
        try:
            with open(it["path"], "r", encoding="utf-8", errors="ignore") as f:
                text = f.read().lower()
        except Exception:  # noqa: BLE001
            continue
        for k in key:
            if k in text and it["name"] not in out[k]:
                out[k].append(it["name"])
    _ref_cache.update({"key": key, "at": now, "map": out})
    logmod.debug(f"工作流引用扫描完成：{len(key)} 个文件名 / {root}")
    return out
