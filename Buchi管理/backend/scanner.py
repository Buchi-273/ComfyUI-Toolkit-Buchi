# -*- coding: utf-8 -*-
"""
scanner.py
==========
模型目录扫描：把磁盘上的模型文件写进索引。

必须满足的硬要求（对应项目书第七章 / A 类问题）：
  · 多根目录、多级子目录、多硬盘；
  · 增量扫描：大小 + 修改时间没变就不动数据库；
  · 排除目录/排除模式；权限不足只记录不中断（A08）；
  · 符号链接与循环目录：记录已访问的 (设备号, inode)，绝不无限递归（A09）；
  · 未下载完成的文件（.crdownload/.part…）不进入索引，单独报告（A10）；
  · 扫描只读，绝不改动、移动任何模型文件。
"""

import fnmatch
import json
import os
import threading
import time
from typing import Any, Callable, Iterable

from . import logger as logmod
from . import model_detector as md
from .config_manager import (
    CONFIG,
    TIER_COMFY,
    TIER_CUSTOM,
    TIER_LABELS,
    normalize_scan_roots,
    probe_root,
)
from .constants import IGNORED_SIDECAR_EXT, MODEL_EXTENSIONS
from .indexer import INDEX


class ScanState:
    """进程内共享的扫描状态，供前端轮询。"""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.running = False
        self.phase = "idle"
        self.started = 0.0
        self.finished = 0.0
        self.roots: list[str] = []
        self.current_root = ""
        self.current_dir = ""
        self.scanned = 0
        self.indexed = 0
        self.added = 0
        self.updated = 0
        self.skipped = 0
        self.unchanged = 0
        self.in_progress: list[str] = []
        self.errors: list[dict[str, str]] = []
        self.root_status: list[dict[str, Any]] = []
        self.removed = 0
        self.file_errors = 0          # 单文件级读取/写入失败次数（用于判断目录是否扫全）
        self.cancel = threading.Event()
        self.message = ""

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "running": self.running,
                "phase": self.phase,
                "started": self.started,
                "finished": self.finished,
                "roots": list(self.roots),
                "current_root": self.current_root,
                "current_dir": self.current_dir,
                "scanned": self.scanned,
                "indexed": self.indexed,
                "added": self.added,
                "updated": self.updated,
                "skipped": self.skipped,
                "unchanged": self.unchanged,
                "removed": self.removed,
                "in_progress": list(self.in_progress[:50]),
                "in_progress_count": len(self.in_progress),
                "errors": list(self.errors[:50]),
                "error_count": len(self.errors),
                "root_status": list(self.root_status),
                "message": self.message,
            }

    def reset(self) -> None:
        with self.lock:
            self.phase = "idle"
            self.started = time.time()
            self.finished = 0.0
            self.current_root = ""
            self.current_dir = ""
            self.scanned = self.indexed = self.added = self.updated = 0
            self.skipped = self.unchanged = self.removed = 0
            self.in_progress = []
            self.errors = []
            self.root_status = []
            self.file_errors = 0
            self.message = ""
            self.cancel.clear()


STATE = ScanState()


def _should_skip_dir(name: str, excludes: Iterable[str]) -> bool:
    low = name.lower()
    for pat in excludes:
        p = (pat or "").strip().lower()
        if not p:
            continue
        if p.startswith("*"):
            if fnmatch.fnmatch(low, p):
                return True
        elif low == p:
            return True
    return False


def _walk(root: str, excludes: list[str], max_depth: int,
          follow_links: bool, on_dir: Callable[[str], None]) -> tuple[list[str], list[dict]]:
    """迭代式遍历，返回 (文件绝对路径列表, 错误列表)。"""
    files: list[str] = []
    errors: list[dict] = []
    visited: set[tuple[int, int]] = set()
    stack: list[tuple[str, int]] = [(root, 0)]
    while stack:
        if STATE.cancel.is_set():
            break
        cur, depth = stack.pop()
        if depth > max_depth:
            errors.append({"path": cur, "reason": f"超过最大扫描深度 {max_depth}，已跳过"})
            continue
        try:
            st = os.stat(cur, follow_symlinks=True)
            key = (st.st_dev, st.st_ino)
            if key in visited:
                errors.append({"path": cur, "reason": "检测到目录循环引用，已跳过"})
                continue
            visited.add(key)
        except PermissionError:
            errors.append({"path": cur, "reason": "权限不足，无法访问"})
            continue
        except OSError as e:
            errors.append({"path": cur, "reason": f"无法访问: {e}"})
            continue

        on_dir(cur)
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=follow_links):
                            if _should_skip_dir(entry.name, excludes):
                                continue
                            stack.append((entry.path, depth + 1))
                        elif entry.is_file(follow_symlinks=True):
                            files.append(entry.path)
                    except PermissionError:
                        errors.append({"path": entry.path, "reason": "权限不足，已跳过"})
                    except OSError as e:
                        errors.append({"path": entry.path, "reason": f"读取失败: {e}"})
        except PermissionError:
            errors.append({"path": cur, "reason": "权限不足，无法列出目录内容"})
        except OSError as e:
            errors.append({"path": cur, "reason": f"列出目录失败: {e}"})
    return files, errors


def scan(roots: list[str] | None = None,
         incremental: bool = True,
         progress_cb: Callable[[dict], None] | None = None) -> dict[str, Any]:
    """执行一次扫描。阻塞调用，调用方负责放到线程里跑。

    两级语义（V2.0）：
      · comfy  = ComfyUI 已注册模型目录（含 extra_model_paths）→ 第一层
      · custom = 用户自定义外部目录                            → 第二层

    关键安全规则：目录不存在/无权限/中途取消/超过上限，都**不再静默丢弃**，
    而是记进 root_status 与 coverage。上层据此把“找不到”判成 unconfirmed，
    绝不因为扫描没做完就说模型缺失。
    """
    settings = CONFIG.settings
    excludes = list(settings.get("exclude_dirs") or [])
    patterns = [p for p in (settings.get("exclude_patterns") or [])]
    max_depth = int(settings.get("max_scan_depth") or 12)
    follow_links = bool(settings.get("follow_dir_symlinks"))
    max_files = int(settings.get("max_indexed_files") or 200000)

    if roots is None:
        declared = CONFIG.scan_root_entries()
    else:
        # 允许调用方传 ["D:\\x"] 或 [{"path": "D:\\x", "tier": "custom"}]；
        # 旧形态按路径自动归类，并继承已有配置里的 tier/enabled。
        declared = normalize_scan_roots(roots, CONFIG.scan_root_entries())
    if not declared:
        # 一条都没配置：退回 ComfyUI 的 models 目录（只读扫描，绝不乱扫别处）
        from .config_manager import models_dir  # noqa: PLC0415

        fallback = os.path.abspath(models_dir())
        declared = [{
            "path": fallback, "tier": TIER_COMFY,
            "enabled": True, "recursive": True, "label": "默认 models 目录",
        }]
        logmod.warn(f"没有配置扫描目录，临时使用默认目录: {fallback}")

    root_status: list[dict[str, Any]] = []
    targets: list[dict[str, Any]] = []
    for e in declared:
        probe = probe_root(e["path"])
        enabled = bool(e.get("enabled", True))
        root_status.append({
            "path": e["path"],
            "tier": e.get("tier") or TIER_CUSTOM,
            "tier_label": TIER_LABELS.get(e.get("tier") or TIER_CUSTOM, ""),
            "enabled": enabled,
            "accessible": bool(probe["accessible"]),
            "complete": False,
            "reason": probe["reason"],
            "files": 0,
            "errors": 0,
            "index_errors": 0,
        })
        if enabled and probe["accessible"]:
            targets.append({"path": e["path"], "tier": e.get("tier") or TIER_CUSTOM})
        elif not enabled:
            root_status[-1]["reason"] = "已在设置里停用"
        else:
            logmod.warn(f"扫描目录不可用，本次跳过（不会被当成缺失）: {e['path']} - {probe['reason']}")

    if not targets:
        # 一个能扫的都没有：明确失败，但把 coverage 落盘，让上层判 unconfirmed
        # 同时给索引结账：目录被停用/拔盘时，其下记录要标成“失联”而不是继续算可用
        try:
            if INDEX.init_db():
                _settle_status(root_status, time.time())
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"无可用目录时结账失败: {e}")
        cov = _build_coverage(root_status, time.time(), cancelled=False,
                              aborted="没有可访问的扫描目录")
        _save_coverage(cov)
        return {
            "ok": False,
            "error": "没有可访问的扫描目录，请检查「设置」里的目录",
            "root_status": root_status,
            "coverage": cov,
        }


    if not INDEX.init_db():
        return {"ok": False, "error": "索引数据库不可用", "detail": INDEX._last_error}

    scan_paths = [t["path"] for t in targets]
    STATE.running = True
    STATE.reset()
    STATE.roots = list(scan_paths)
    STATE.root_status = root_status
    started = time.time()
    STATE.started = started
    STATE.phase = "walk"
    logmod.info(f"开始扫描模型目录: {scan_paths}")

    existing: dict[str, tuple[int, float, str | None, str]] = {}
    try:
        for r in INDEX.con.execute("SELECT abs_path,size,mtime,category,status FROM models"):
            existing[r["abs_path"]] = (int(r["size"] or 0), float(r["mtime"] or 0.0),
                                       r["category"], r["status"] or "ok")
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"读取已有索引失败（按全新增处理）: {e}")

    all_errors: list[dict] = []
    total_files = 0
    status_by_path = {r["path"]: r for r in root_status}
    capped_roots: set[str] = set()
    try:
        for tgt in targets:
            root = tgt["path"]
            if STATE.cancel.is_set():
                break
            STATE.current_root = root
            pbar = _progress_printer(root)
            err_before = STATE.file_errors
            files, errors = _walk(root, excludes, max_depth, follow_links, pbar)
            all_errors.extend(errors)
            with STATE.lock:
                STATE.errors = all_errors[:200]
            rs = status_by_path.get(root)
            if rs is not None:
                rs["files"] = len(files)
                rs["errors"] = len(errors)
            STATE.phase = "index"
            for path in files:
                if STATE.cancel.is_set():
                    break
                total_files += 1
                if total_files > max_files:
                    all_errors.append({"path": root, "reason": f"文件数超过上限 {max_files}，停止"})
                    capped_roots.add(root)
                    break
                _index_one(path, existing, incremental, patterns)
            if rs is not None:
                rs["index_errors"] = max(0, STATE.file_errors - err_before)
                # 只有“这一根目录真的扫完了”才算覆盖完整
                rs["complete"] = (
                    not errors
                    and rs["index_errors"] == 0
                    and not STATE.cancel.is_set()
                    and root not in capped_roots
                )
                if not rs["complete"] and not rs["reason"]:
                    bits = []
                    if errors:
                        bits.append(f"{len(errors)} 个子目录/文件读取失败")
                    if rs["index_errors"]:
                        bits.append(f"{rs['index_errors']} 个文件无法读取")
                    if root in capped_roots:
                        bits.append(f"文件数超过上限 {max_files}")
                    if STATE.cancel.is_set():
                        bits.append("扫描被中途取消")
                    rs["reason"] = "；".join(bits) or "扫描未完成"
            STATE.current_dir = ""

        STATE.phase = "cleanup"
        # 结账（阶段 5）：只有“确实完整扫过”的目录才判缺失；停用/不可访问的目录另标“失联”。
        settle = _settle_status(root_status, started)
        removed = settle["missing"]
        STATE.removed = removed

        finished = time.time()
        cov = _build_coverage(root_status, finished, cancelled=STATE.cancel.is_set())
        _save_coverage(cov)
        for r in root_status:
            r.pop("index_errors", None)
        STATE.root_status = root_status
        report = {
            "ok": True,
            "started": started,
            "finished": finished,
            "duration": round(finished - started, 2),
            "roots": scan_paths,
            "root_status": root_status,
            "coverage": cov,
            "scanned": STATE.scanned,
            "indexed": STATE.indexed,
            "added": STATE.added,
            "updated": STATE.updated,
            "unchanged": STATE.unchanged,
            "skipped": STATE.skipped,
            "removed": removed,
            "lost_root": settle["lost_root"],
            "lost_dirs": settle["lost_dirs"],
            "unsure_dirs": settle["unsure_dirs"],
            "in_progress": list(STATE.in_progress),
            "errors": all_errors,
            "cancelled": STATE.cancel.is_set(),
        }
        INDEX.record_scan({
            "started": started, "finished": finished, "roots": scan_paths,
            "scanned": STATE.scanned, "added": STATE.added, "updated": STATE.updated,
            "removed": removed, "skipped": STATE.skipped,
            "in_progress": len(STATE.in_progress),
            "errors": all_errors[:100],
        })
        INDEX.set_meta("last_scan_finished", str(finished))
        # 扫描结束即代表磁盘现状变了：模型清单和节点下拉框快照都必须作废，
        # 否则下次检测还在用扫描前的旧清单（换了模型位置却看不出变化）。
        try:
            md.refresh_category_cache()
            from . import node_registry as nr  # noqa: PLC0415

            nr.clear_cache()
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"扫描后清理清单缓存失败: {e}")
        STATE.phase = "done"
        STATE.message = "扫描完成" if cov["complete"] else "扫描完成（有目录未覆盖完整）"
        logmod.info(
            f"扫描完成：{STATE.scanned} 个文件，新增 {STATE.added}，更新 {STATE.updated}，"
            f"未变化 {STATE.unchanged}，缺失 {removed}，跳过 {STATE.skipped}，"
            f"覆盖完整={cov['complete']}"
        )
        return report
    except Exception as e:  # noqa: BLE001
        STATE.phase = "error"
        STATE.message = str(e)
        logmod.error(f"扫描中断: {e}", e)
        INDEX.log_error("scan", str(e))
        return {"ok": False, "error": str(e)}
    finally:
        STATE.running = False
        STATE.finished = time.time()
        STATE.current_root = ""
        STATE.current_dir = ""
        if progress_cb:
            try:
                progress_cb(STATE.snapshot())
            except Exception:  # noqa: BLE001
                pass


def _progress_printer(root: str) -> Callable[[str], None]:
    last = {"t": 0.0}

    def _cb(cur: str) -> None:
        with STATE.lock:
            STATE.current_dir = cur
        now = time.time()
        if now - last["t"] > 1.0:
            last["t"] = now
            logmod.debug(f"扫描中 {cur}")

    return _cb


def _index_one(path: str, existing: dict, incremental: bool, patterns: list[str]) -> None:
    name = os.path.basename(path)
    ext = os.path.splitext(name)[1].lower()
    if ext in IGNORED_SIDECAR_EXT:
        return
    if ext not in MODEL_EXTENSIONS:
        # 未知后缀：不当作模型，但也不报错（A04）
        return
    low = path.lower()
    for pat in patterns:
        if pat and fnmatch.fnmatch(low, pat.lower()):
            with STATE.lock:
                STATE.skipped += 1
            return
    suf = md.in_progress_suffix(path)
    if suf:
        with STATE.lock:
            STATE.in_progress.append(path)
        return
    try:
        st = os.stat(path)
    except PermissionError:
        with STATE.lock:
            STATE.skipped += 1
            STATE.file_errors += 1
            STATE.errors.append({"path": path, "reason": "权限不足"})
        return
    except OSError as e:
        with STATE.lock:
            STATE.skipped += 1
            STATE.file_errors += 1
            STATE.errors.append({"path": path, "reason": str(e)})
        return

    cat, root = md.category_for_path(path)
    rel = md.rel_to_root(path, root) if root else None
    rec = {
        "abs_path": path,
        "file_name": name,
        "ext": ext,
        "size": st.st_size,
        "mtime": st.st_mtime,
        "category": cat,
        "root": root,
        "rel_path": rel,
        "status": "ok",
        "inode_key": f"{st.st_dev}:{st.st_ino}",
    }
    with STATE.lock:
        STATE.scanned += 1

    prev = existing.get(os.path.abspath(path))
    if incremental and prev:
        psize, pmtime, pcat, pstatus = prev
        if psize == st.st_size and abs(pmtime - st.st_mtime) < 0.001 and pcat == cat and pstatus == "ok":
            with STATE.lock:
                STATE.unchanged += 1
            # 只更新 last_seen，避免整表重写
            INDEX.con.execute(
                "UPDATE models SET last_seen=? WHERE abs_path=?", (time.time(), os.path.abspath(path))
            )
            INDEX.con.commit()
            return

    try:
        result = INDEX.upsert_model(rec)
    except Exception as e:  # noqa: BLE001
        with STATE.lock:
            STATE.file_errors += 1
            STATE.errors.append({"path": path, "reason": f"写入索引失败: {e}"})
        return
    with STATE.lock:
        STATE.indexed += 1
        if result == "added":
            STATE.added += 1
        elif result == "updated":
            STATE.updated += 1
        else:
            STATE.unchanged += 1


def _settle_status(root_status: list[dict[str, Any]], scan_started: float) -> dict[str, Any]:
    """扫描结束后给索引“结账”（阶段 5）。

    · 完整扫完的目录      → 本轮没见到的记录标 missing（文件被删/移走，记录保留）
    · 停用 / 不可访问目录 → 其下记录标 lost_root（压根没去看，不能断言文件没了）
    · 扫了但没扫完（取消、读取失败、超上限）→ 一律不动，避免把“没看到”当成“不存在”
    被完整父目录带着扫过的子目录不重复结算。只改 status，不删记录、不碰文件。
    """
    complete: list[str] = []
    lost: list[str] = []
    unsure: list[str] = []
    for rs in root_status:
        p = rs.get("path") or ""
        if not p:
            continue
        if not rs.get("enabled", True) or not rs.get("accessible"):
            lost.append(p)
        elif rs.get("complete"):
            complete.append(p)
        else:
            unsure.append(p)

    def _inside(path: str, root: str) -> bool:
        a = os.path.normcase(os.path.abspath(path))
        b = os.path.normcase(os.path.abspath(root))
        return a == b or a.startswith(b.rstrip("\\/") + os.sep)

    lost_eff = [p for p in lost if not any(_inside(p, c) for c in complete)]
    n_missing = INDEX.mark_missing_under(complete, scan_started) if complete else 0
    n_lost = INDEX.mark_lost_root(lost_eff) if lost_eff else 0
    if n_missing or n_lost:
        logmod.info(f"索引结账：{n_missing} 条标为缺失，{n_lost} 条标为目录失联（记录均保留）")
    return {"missing": n_missing, "lost_root": n_lost,
            "lost_dirs": lost_eff, "unsure_dirs": unsure}


COVERAGE_META_KEY = "last_scan_coverage"


def _build_coverage(root_status: list[dict[str, Any]], finished_at: float,
                    cancelled: bool = False, aborted: str = "") -> dict[str, Any]:
    """把每个目录的扫描结果汇总成“两级覆盖情况”。

    规则（对应 V2.0 五态判定）：
      · 只有这一层里所有启用的目录都“可访问且扫完”，这一层才算完整；
      · 任一层不完整 → 整次扫描不完整 → 找不到的模型只能判 unconfirmed。
      · 第二层没配置任何目录时，视为“没有需要补扫的地方”，不算不完整。
    """
    tiers: dict[str, Any] = {}
    reasons: list[str] = []
    for tier in (TIER_COMFY, TIER_CUSTOM):
        rows = [r for r in root_status if r.get("tier") == tier]
        enabled = [r for r in rows if r.get("enabled", True)]
        accessible = [r for r in enabled if r.get("accessible")]
        bad = [r for r in enabled if not r.get("accessible")]
        partial = [r for r in accessible if not r.get("complete")]
        if tier == TIER_COMFY:
            ok = bool(enabled) and not bad and not partial
        else:
            ok = not bad and not partial
        if cancelled or aborted:
            ok = False
        tiers[tier] = {
            "label": TIER_LABELS.get(tier, tier),
            "declared": len(rows),
            "enabled": len(enabled),
            "accessible": len(accessible),
            "complete": ok,
            "roots": [
                {
                    "path": r["path"],
                    "accessible": bool(r.get("accessible")),
                    "complete": bool(r.get("complete")),
                    "reason": r.get("reason") or "",
                    "files": int(r.get("files") or 0),
                    "errors": int(r.get("errors") or 0),
                }
                for r in rows
            ],
        }
        if not ok:
            if tier == TIER_COMFY and not enabled:
                reasons.append("ComfyUI 模型目录没有配置任何可扫描目录")
            for r in bad:
                reasons.append(f"{r['path']} 不可访问：{r.get('reason') or '未知原因'}")
            for r in partial:
                reasons.append(f"{r['path']} 扫描不完整：{r.get('reason') or '有子目录读取失败'}")

    if aborted:
        reasons.append(aborted)
    if cancelled:
        reasons.append("扫描被中途取消")
    return {
        "known": True,
        "complete": all(v["complete"] for v in tiers.values()),
        "cancelled": bool(cancelled),
        "aborted": aborted,
        "finished_at": finished_at,
        "tiers": tiers,
        "reasons": reasons[:12],
    }


def _save_coverage(cov: dict[str, Any]) -> None:
    try:
        INDEX.set_meta(COVERAGE_META_KEY, json.dumps(cov, ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"保存扫描覆盖信息失败: {e}")


def coverage() -> dict[str, Any]:
    """最近一次扫描的覆盖情况（只读）。

    known=False 表示还没扫过 / 记录不可读；上层据此判“无法确认”，
    绝不能在没扫完的情况下说模型缺失。
    """
    try:
        raw = INDEX.get_meta(COVERAGE_META_KEY)
    except Exception:  # noqa: BLE001
        raw = None
    if not raw:
        return {"known": False, "complete": False, "tiers": {},
                "reasons": ["还没有完成过一次模型扫描，无法判断模型是否缺失"]}
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and isinstance(data.get("tiers"), dict) and data["tiers"]:
            data["known"] = True
            data.setdefault("reasons", [])
            return data
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"解析扫描覆盖信息失败: {e}")
    return {"known": False, "complete": False, "tiers": {},
            "reasons": ["扫描覆盖记录不可读，请重新扫描"]}


def start_scan_thread(roots: list[str] | None = None, incremental: bool = True) -> bool:
    if STATE.running:
        return False

    def _run() -> None:
        try:
            scan(roots=roots, incremental=incremental)
        except Exception as e:  # noqa: BLE001
            logmod.error(f"扫描线程异常: {e}", e)

    t = threading.Thread(target=_run, name="MAA-Scan", daemon=True)
    t.start()
    return True


def cancel_scan() -> bool:
    if STATE.running:
        STATE.cancel.set()
        return True
    return False


def ensure_index_ready(auto_scan: bool = True) -> bool:
    """首次使用时建索引。已有索引就只做增量。"""
    if not INDEX.init_db():
        return False
    st = INDEX.stats()
    if st.get("total", 0) == 0 and auto_scan:
        logmod.info("索引为空，后台建立首次索引")
        start_scan_thread()
    elif auto_scan:
        start_scan_thread(incremental=True)
    return True
