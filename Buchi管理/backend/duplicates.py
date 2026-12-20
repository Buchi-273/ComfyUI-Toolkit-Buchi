# -*- coding: utf-8 -*-
"""
duplicates.py
=============
重复模型检测（只检测与展示，第一版不删除、不移动任何文件）。

判重口径（项目书锁定）：
  1. 先按文件大小分组 —— 大小不同的文件不可能完全相同，直接排除；
  2. 只有同大小且同组文件数 >= 2 的才进入哈希环节；
  3. 计算 SHA256，哈希一致才算「完全重复」；哈希不同则不是重复；
  4. 哈希结果写回索引缓存（models.sha256 / sha256_at）；文件大小或修改时间
     变化时索引会自动清空缓存（见 indexer.upsert_model），这里再用
     (size, mtime) 与缓存时间做一次自检，避免用到过期哈希。

只读保证：本模块只打开文件读、只写索引表的 sha256 列，绝不改动磁盘上的模型。
"""

import json
import os
import threading
import time
from typing import Any, Callable, Iterable

from . import config_manager as cfg_mod
from . import logger as logmod
from .indexer import INDEX

CHUNK = 4 * 1024 * 1024


class DupState:
    """重复检测的后台任务状态，供前端轮询。"""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.running = False
        self.phase = "idle"          # idle | grouping | hashing | done | cancelled | failed
        self.started = 0.0
        self.finished = 0.0
        self.groups_total = 0        # 同大小的候选组数
        self.files_total = 0         # 需要哈希的文件数
        self.files_done = 0
        self.hashed = 0              # 本次真正计算哈希的文件数
        self.reused = 0              # 命中缓存的文件数
        self.current = ""
        self.message = ""
        self.error = ""
        self.cancel = threading.Event()
        self.result: dict[str, Any] | None = None

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            pct = 0
            if self.files_total:
                pct = int(self.files_done * 100 / self.files_total)
            return {
                "running": self.running,
                "phase": self.phase,
                "started": self.started,
                "finished": self.finished,
                "groups_total": self.groups_total,
                "files_total": self.files_total,
                "files_done": self.files_done,
                "hashed": self.hashed,
                "reused": self.reused,
                "percent": pct,
                "current": self.current,
                "message": self.message,
                "error": self.error,
                "has_result": self.result is not None,
            }

    def reset(self) -> None:
        with self.lock:
            self.running = False
            self.phase = "idle"
            self.started = self.finished = 0.0
            self.groups_total = self.files_total = self.files_done = 0
            self.hashed = self.reused = 0
            self.current = ""
            self.message = ""
            self.error = ""
            self.cancel.clear()
            self.result = None


STATE = DupState()


def sha256_file(path: str, should_stop: Callable[[], bool] | None = None) -> str | None:
    """流式计算 SHA256；中途取消返回 None。"""
    import hashlib

    h = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            while True:
                if should_stop and should_stop():
                    return None
                chunk = f.read(CHUNK)
                if not chunk:
                    break
                h.update(chunk)
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"计算哈希失败：{path}：{e}")
        return None
    return h.hexdigest()


def _rows(min_size: int = 0, categories: Iterable[str] | None = None) -> list[dict]:
    sql = ("SELECT abs_path,file_name,size,mtime,category,root,sha256,sha256_at "
           "FROM models WHERE status IN ('ok','suspicious') AND size >= ?")
    args: list[Any] = [int(min_size or 0)]
    cats = [c for c in (categories or []) if c]
    if cats:
        sql += " AND category IN (%s)" % ",".join("?" * len(cats))
        args.extend(cats)
    try:
        rows = [dict(r) for r in INDEX.con.execute(sql, args).fetchall()]
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"读取模型清单失败: {e}")
        return []
    # 去重只检查 ComfyUI 自身模型目录（tier == "comfy"），不检查外部下载目录（如 F:\下载）
    comfy_roots = [
        os.path.normcase(os.path.normpath(r.get("path", "")))
        for r in (cfg_mod.effective_scan_roots() or [])
        if r.get("tier") == "comfy" and r.get("path")
    ]
    if comfy_roots:
        filtered = []
        for row in rows:
            ap = os.path.normcase(os.path.normpath(row.get("abs_path") or ""))
            if any(ap == rt or ap.startswith(rt + os.sep) for rt in comfy_roots):
                filtered.append(row)
        return filtered
    return rows


def _cached_ok(row: dict) -> bool:
    """索引里的哈希还能不能用：大小/修改时间与记录一致，且哈希计算时间不早于文件修改。"""
    sha = row.get("sha256")
    if not sha:
        return False
    try:
        if int(row.get("size") or 0) <= 0:
            return False
        at = float(row.get("sha256_at") or 0)
        mt = float(row.get("mtime") or 0)
        return at + 0.001 >= mt
    except Exception:  # noqa: BLE001
        return False


def run(min_size: int = 0, scope: str = "all") -> dict[str, Any]:
    """同步跑一次重复检测（由 start() 放到后台线程里跑）。"""
    with STATE.lock:
        if STATE.running:
            return {"ok": False, "error": "已有重复检测在跑"}
        STATE.running = True
        STATE.phase = "grouping"
        STATE.started = time.time()
        STATE.finished = 0.0
        STATE.groups_total = STATE.files_total = STATE.files_done = 0
        STATE.hashed = STATE.reused = 0
        STATE.current = ""
        STATE.message = "正在按大小分组…"
        STATE.error = ""
        STATE.cancel.clear()
        STATE.result = None

    try:
        rows = _rows(min_size)
        by_size: dict[int, list[dict]] = {}
        for r in rows:
            try:
                size = int(r.get("size") or 0)
            except Exception:  # noqa: BLE001
                continue
            if size <= 0:
                continue
            by_size.setdefault(size, []).append(r)

        # 只保留同大小、文件数 >= 2、且文件真实存在的组
        cand: list[tuple[int, list[dict]]] = []
        for size, items in by_size.items():
            if len(items) < 2:
                continue
            alive = [r for r in items if os.path.isfile(r["abs_path"])]
            if len(alive) >= 2:
                cand.append((size, alive))
        cand.sort(key=lambda x: (-x[0] * (len(x[1]) - 1)))
        total_files = sum(len(items) for _, items in cand)

        with STATE.lock:
            STATE.groups_total = len(cand)
            STATE.files_total = total_files
            STATE.phase = "hashing"
            STATE.message = "正在比对文件内容…"

        groups: list[dict[str, Any]] = []
        for size, items in cand:
            if STATE.cancel.is_set():
                break
            by_hash: dict[str, list[dict]] = {}
            for r in items:
                if STATE.cancel.is_set():
                    break
                path = r["abs_path"]
                with STATE.lock:
                    STATE.current = path
                sha = r.get("sha256") if _cached_ok(r) else None
                if sha:
                    with STATE.lock:
                        STATE.reused += 1
                else:
                    sha = sha256_file(path, STATE.cancel.is_set)
                    if sha is None:
                        continue
                    try:
                        INDEX.set_sha256(path, sha)
                    except Exception:  # noqa: BLE001
                        pass
                    with STATE.lock:
                        STATE.hashed += 1
                by_hash.setdefault(sha, []).append(r)
                with STATE.lock:
                    STATE.files_done += 1

            for sha, same in by_hash.items():
                if len(same) < 2:
                    continue
                files = []
                for r in same:
                    files.append({
                        "abs_path": r["abs_path"],
                        "file_name": r["file_name"],
                        "size": int(r.get("size") or 0),
                        "mtime": r.get("mtime"),
                        "category": r.get("category"),
                        "root": r.get("root"),
                    })
                files.sort(key=lambda x: x["abs_path"].lower())
                groups.append({
                    "sha256": sha,
                    "size": int(size),
                    "count": len(files),
                    "wasted": int(size) * (len(files) - 1),
                    "files": files,
                })

        groups.sort(key=lambda g: -g["wasted"])
        cancelled = STATE.cancel.is_set()
        result = {
            "ok": True,
            "cancelled": cancelled,
            "groups": groups,
            "group_count": len(groups),
            "duplicate_files": sum(g["count"] for g in groups),
            "wasted_bytes": sum(g["wasted"] for g in groups),
            "scanned": len(rows),
            "candidate_groups": len(cand),
            "hashed": STATE.hashed,
            "reused": STATE.reused,
            "min_size": int(min_size or 0),
            "finished": time.time(),
            "policy": "先按文件大小预筛，再比 SHA256；只检测不删除",
        }
        with STATE.lock:
            STATE.result = result
            STATE.phase = "cancelled" if cancelled else "done"
            STATE.running = False
            STATE.finished = time.time()
            STATE.current = ""
            STATE.message = "已取消" if cancelled else "检测完成"
        logmod.info("重复模型检测完成：%d 组 / 可省 %d 字节（哈希 %d，缓存 %d）"
                    % (len(groups), result["wasted_bytes"], STATE.hashed, STATE.reused))
        return result
    except Exception as e:  # noqa: BLE001
        with STATE.lock:
            STATE.running = False
            STATE.phase = "failed"
            STATE.error = str(e)
            STATE.finished = time.time()
            STATE.message = "检测失败"
        logmod.error(f"重复模型检测失败: {e}", e)
        return {"ok": False, "error": str(e)}


def start(min_size: int = 0, scope: str = "all") -> dict[str, Any]:
    """起后台线程跑检测（大模型文件哈希很慢，不能卡住接口）。"""
    with STATE.lock:
        if STATE.running:
            return {"ok": True, "started": False, "reason": "already_running"}
    t = threading.Thread(target=run, kwargs={"min_size": min_size, "scope": scope},
                         name="maa-dupes", daemon=True)
    t.start()
    return {"ok": True, "started": True}


def cancel() -> dict[str, Any]:
    with STATE.lock:
        if not STATE.running:
            return {"ok": True, "cancelled": False}
        STATE.cancel.set()
        STATE.message = "正在取消…"
    return {"ok": True, "cancelled": True}


def status() -> dict[str, Any]:
    return {"ok": True, "state": STATE.snapshot()}


def last() -> dict[str, Any]:
    with STATE.lock:
        if STATE.result is None:
            return {"ok": True, "has_result": False, "groups": [], "group_count": 0,
                    "duplicate_files": 0, "wasted_bytes": 0}
        out = dict(STATE.result)
        out["has_result"] = True
        return out
