# -*- coding: utf-8 -*-
"""
model_relocator.py
==================
功能二：模型归位（把模型放进 ComfyUI 的模型目录，工作流取值保持不变）。

两种方式（V2.0 阶段 2）：
  copy（默认）  复制到目标目录，源文件原地保留；目标同名不覆盖
  move          复制 → 校验 → 装到目标 → 二次验证 → 确认源未变才删源

安全动作顺序（对应用户最怕的事：模型丢了 / 被覆盖了 / 移完用不了）：
  1. 执行前再预检一次（这中间用户可能动了文件）；同名冲突按 SHA256 分
     “内容相同=不用复制 / 内容不同=禁止覆盖 / 算不出=禁止覆盖”；
  2. 一律先写本事务专属临时文件（与目标同目录）→ 边写边算哈希 → 大小校验
     → 源文件重新算哈希比对（发现复制期间源被改动就停）；
  3. 装到目标用硬链接优先（目标已存在时系统直接报错，不存在覆盖时间窗），
     不支持硬链接时退化为“再查一次 + 原子改名”；
  4. 装好后校验目标大小与哈希，失败则隔离成 .maa-bad-<tx_id>，源文件不动；
  5. 只有 move 才删源，且删之前再确认源文件大小与哈希未变；
  6. 每一步写事务记录，崩溃后 recover_incomplete 只清理带 tx_id 的临时文件；
  7. 完成后刷新 ComfyUI 模型清单，并回读“这个值真的能用了吗”。

绝不覆盖：目标已存在且不是同一份内容 → 直接拒绝，交给用户决定（C02/C09）。
"""

import os
import threading
import time
from typing import Any

from . import logger as logmod
from . import matcher as m
from . import model_detector as md
from . import transaction_manager as txm
from . import validator as vd
from .indexer import INDEX

CHUNK = 8 * 1024 * 1024
_exec_lock = threading.Lock()

_progress: dict[str, Any] = {
    "running": False, "total": 0, "done": 0, "current": "",
    "bytes_total": 0, "bytes_done": 0, "results": [], "cancel": False,
}
_progress_lock = threading.Lock()
_cancel_event = threading.Event()


def snapshot() -> dict[str, Any]:
    with _progress_lock:
        return dict(_progress, results=list(_progress["results"]))


def _set(**kw: Any) -> None:
    with _progress_lock:
        _progress.update(kw)


def _ensure_parent(dst: str, category: str) -> tuple[bool, str]:
    """只在“类别根目录内部”创建必要目录（C01/C12）。"""
    root = md.primary_root(category)
    if not root:
        return False, "类别没有已注册目录"
    parent = os.path.dirname(dst)
    if not md._is_under(parent, root):
        return False, f"目标目录不在 {category} 的模型目录内，拒绝创建"
    if os.path.isdir(parent):
        return True, ""
    try:
        os.makedirs(parent, exist_ok=True)
        ok = os.access(parent, os.W_OK)
        return (True, "") if ok else (False, f"目录创建后不可写: {parent}")
    except OSError as e:
        return False, f"创建目录失败: {e}"


def _copy_with_hash(src: str, tmp: str) -> tuple[bool, str, str]:
    """边复制边算哈希：返回 (是否成功, 写入内容的 sha256, 错误)。

    只读源文件一遍就能拿到“写进临时文件的内容”的指纹，后面再和源文件
    重新算一次对比，就能发现“复制过程中源文件被改动”。
    """
    import hashlib

    h = hashlib.sha256()
    try:
        with open(src, "rb") as fi, open(tmp, "wb") as fo:
            while True:
                if _cancel_event.is_set():
                    return False, "", "用户已取消"
                buf = fi.read(CHUNK)
                if not buf:
                    break
                fo.write(buf)
                h.update(buf)
                with _progress_lock:
                    _progress["bytes_done"] += len(buf)
            fo.flush()
            os.fsync(fo.fileno())
        return True, h.hexdigest(), ""
    except Exception as e:  # noqa: BLE001
        return False, "", f"复制失败: {e}"


def _install_no_overwrite(tmp: str, dst: str) -> tuple[bool, str]:
    """把临时文件放到目标位置，且**绝不覆盖**已存在的目标。

    tmp 与 dst 在同一目录（同一卷），所以优先用硬链接：目标已存在时系统
    直接报错，不存在“先检查再改名”的时间窗。文件系统不支持硬链接时退化为
    再查一次 + 原子改名。
    """
    if os.path.exists(dst):
        return False, "目标位置已存在文件（不会覆盖）"
    try:
        os.link(tmp, dst)
        os.remove(tmp)
        return True, ""
    except FileExistsError:
        return False, "目标位置已存在文件（不会覆盖）"
    except OSError:
        pass
    if os.path.exists(dst):
        return False, "目标位置已存在文件（不会覆盖）"
    try:
        os.replace(tmp, dst)
        return True, ""
    except OSError as e:
        return False, f"安装目标文件失败: {e}"


def _relocate_one(plan: dict[str, Any], options: dict[str, Any]) -> dict[str, Any]:
    mode = options.get("mode") or "copy"
    if mode not in ("copy", "move"):
        mode = "copy"
    src = os.path.abspath(plan["src"])
    dst = os.path.abspath(plan["dst"])
    category = plan.get("category") or ""
    value = plan.get("workflow_value") or os.path.basename(dst)
    result: dict[str, Any] = {
        "key": plan.get("key"), "src": src, "dst": dst, "ok": False, "mode": mode,
        "tx_id": None, "stage": "precheck", "error": "", "verified": None, "sha256": None,
    }

    if _cancel_event.is_set():
        result["error"] = "用户已取消"
        result["stage"] = "cancelled"
        return result

    # 1) 执行前再检查一次（这中间用户可能动过文件）
    check = m.check_relocate(src, dst, category)
    if check.get("noop") or check.get("same_file"):
        result["ok"] = True
        result["stage"] = "noop"
        result["error"] = "目标位置已有同一份文件，未做任何复制"
        result["tx_id"] = None
        INDEX.revive_model(dst)
        return result
    if not check["ok"]:
        result["error"] = check["blocked_reason"] or "预检未通过"
        result["stage"] = "blocked"
        return result
    if check.get("conflict"):
        result["error"] = check["blocked_reason"] or "目标已存在同名文件，已停止（不会覆盖）"
        result["stage"] = "conflict"
        return result

    ok_dir, why = _ensure_parent(dst, category)
    if not ok_dir:
        result["error"] = why
        result["stage"] = "target_dir"
        return result

    size = int(check.get("need_bytes") or 0)
    cross = bool(check.get("cross_device"))
    tx_id = txm.create(src, dst, size, cross, category, value, mode=mode)
    result["tx_id"] = tx_id
    result["stage"] = "started"

    try:
        # 2) 复制到本事务专属临时文件（与目标同目录 → 之后改名是原子的）
        tmp = txm.tmp_path_for(dst, tx_id)
        txm.advance(tx_id, "copying", "copy")
        ok, tmp_sha, why = _copy_with_hash(src, tmp)
        if not ok:
            txm.cleanup_tmp(tx_id)
            txm.fail(tx_id, why)
            result["error"] = why
            result["stage"] = "cancelled" if _cancel_event.is_set() else "copy_failed"
            return result
        txm.advance(tx_id, "copied", "copy-done")

        # 3) 大小校验：不一致说明没写完，绝不往下走
        v = vd.verify_file(tmp, expected_size=size)
        if not v["ok"]:
            txm.cleanup_tmp(tx_id)
            txm.fail(tx_id, f"临时文件校验失败: {v['error']}")
            result["error"] = f"复制后大小不一致，已保留源文件: {v['error']}"
            result["stage"] = "verify_failed"
            return result

        # 4) 哈希校验：源文件在复制期间被改动过就停止
        src_sha = m.compute_sha256(src) if size > 0 else None
        if size > 0 and (not src_sha or src_sha != tmp_sha):
            txm.cleanup_tmp(tx_id)
            txm.fail(tx_id, "复制前后哈希不一致（源文件可能在变化）")
            result["error"] = "复制前后哈希不一致，源文件可能还在写入，已保留源文件"
            result["stage"] = "verify_failed"
            return result
        result["sha256"] = tmp_sha
        try:
            INDEX.update_move(tx_id, sha256=tmp_sha)
        except Exception:  # noqa: BLE001
            pass

        # 5) 放到目标位置（目标已存在则拒绝，不覆盖）
        ok, why = _install_no_overwrite(tmp, dst)
        if not ok:
            txm.cleanup_tmp(tx_id)
            txm.fail(tx_id, why)
            result["error"] = why
            result["stage"] = "conflict"
            return result
        txm.advance(tx_id, "installed", "install-done")
        result["stage"] = "installed"

        # 6) 目标文件确认（大小 + 哈希，防止装错东西）
        v = vd.verify_file(dst, expected_size=size)
        if v["ok"] and size > 0:
            dst_sha = m.compute_sha256(dst)
            if not dst_sha or dst_sha != tmp_sha:
                v = {"ok": False, "error": "目标文件哈希与复制内容不一致"}
        if not v["ok"]:
            bad = dst + f".maa-bad-{tx_id}"
            try:
                os.replace(dst, bad)
                result["quarantined"] = bad
            except OSError:
                pass
            txm.fail(tx_id, f"目标文件校验失败: {v['error']}")
            result["error"] = (
                f"目标文件校验失败（已隔离为 {os.path.basename(bad)}，源文件保留）: {v['error']}"
            )
            result["stage"] = "verify_failed"
            return result

        # 7) 只有 move 才删源：先确认源文件自复制以来没变
        if mode == "move":
            src_after = vd.verify_file(src, expected_size=size)
            src_sha2 = m.compute_sha256(src) if size > 0 else None
            if (not src_after["ok"]) or (size > 0 and src_sha2 != tmp_sha):
                txm.fail(tx_id, "源文件在归位期间发生变化，未删除源文件")
                result["ok"] = True
                result["stage"] = "partial"
                result["error"] = "目标已就位，但源文件在过程中发生变化，已保留源文件（未删除）"
                result["verified"] = vd.verify_choice(category, value, force_refresh=True)
                return result
            try:
                os.remove(src)
            except OSError as e:
                txm.fail(tx_id, f"删除源文件失败: {e}")
                result["ok"] = True
                result["stage"] = "source_remove_failed"
                result["error"] = f"目标已就位，但源文件删不掉（{e}），两份都在"
                result["verified"] = vd.verify_choice(category, value, force_refresh=True)
                return result
            txm.advance(tx_id, "source_removed", "source-removed")

        txm.advance(tx_id, "done", "done")

        # 8) 更新索引：复制保留源记录，移动删除源记录
        try:
            old = INDEX.get_model(src)
            st = os.stat(dst)
            dst_cat, dst_root = md.category_for_path(dst)
            INDEX.upsert_model({
                "abs_path": dst,
                "file_name": os.path.basename(dst),
                "ext": os.path.splitext(dst)[1].lower(),
                "size": st.st_size,
                "mtime": st.st_mtime,
                "category": dst_cat,
                "root": dst_root,
                "rel_path": md.rel_to_root(dst, dst_root) if dst_root else None,
                "status": "ok",
                "sha256": tmp_sha,
                "sha256_at": time.time(),
            })
            if old and mode == "move":
                try:
                    INDEX.con.execute("DELETE FROM models WHERE abs_path=?",
                                      (os.path.abspath(src),))
                    INDEX.con.commit()
                except Exception:  # noqa: BLE001
                    pass
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"归位后更新索引失败: {e}")

        # 9) 验证工作流取值真的能用了（C14）
        md.refresh_category_cache([category])
        vch = vd.verify_choice(category, value, force_refresh=True)
        result["verified"] = vch
        result["ok"] = True
        result["stage"] = "done"
        if mode == "copy":
            result["error"] = ""   # 复制保留源文件，属正常完成
        if not vch["ok"]:
            result["ok"] = False
            result["stage"] = "moved_but_not_listed"
            result["error"] = (
                "文件已经就位，但模型清单里仍看不到该值："
                + (vch.get("error") or "请重启 ComfyUI 后重试")
            )
        return result
    except Exception as e:  # noqa: BLE001
        txm.fail(tx_id, str(e))
        logmod.error(f"归位异常 {src} → {dst}: {e}", e)
        result["error"] = f"未预期的错误: {e}"
        result["stage"] = "error"
        return result


def execute_plans(plans: list[dict[str, Any]], options: dict[str, Any] | None = None) -> dict[str, Any]:
    """执行归位计划。返回逐项结果 + 整体结论。

    options.mode: copy（默认，保留源文件）| move（复制→校验→二次验证→删源）。
    """
    options = dict(options or {})
    mode = options.get("mode") or "copy"
    if mode not in ("copy", "move"):
        mode = "copy"
    options["mode"] = mode
    noop = [p for p in plans if p.get("noop")]
    ready = [p for p in plans if p.get("ready") and not p.get("conflict") and not p.get("noop")]
    blocked = [p for p in plans if not (p.get("ready") and not p.get("conflict") and not p.get("noop"))]
    if not ready:
        noop_rows = [{"key": p.get("key"), "src": p.get("src"), "dst": p.get("dst"), "ok": True,
                      "mode": mode, "stage": "noop", "tx_id": None,
                      "error": "目标位置已有同一份文件，未做任何复制"} for p in noop]
        if noop_rows:   # 全都“已经有了”，这不是失败
            return {"ok": True, "mode": mode, "results": noop_rows, "noop_count": len(noop_rows),
                    "message": "目标位置已有同一份文件，无需复制",
                    "blocked": [{"key": p.get("key"), "reason": p.get("blocked_reason")}
                                for p in blocked if not p.get("noop")]}
        return {"ok": False, "error": "没有可执行的归位项", "results": [], "mode": mode,
                "noop": [], "blocked": [{"key": p.get("key"), "reason": p.get("blocked_reason")}
                                        for p in blocked]}

    if not _exec_lock.acquire(blocking=False):
        return {"ok": False, "error": "已有归位任务在执行中"}

    _cancel_event.clear()
    started = time.time()
    _set(running=True, total=len(ready), done=0, current="",
         bytes_total=sum(int(p.get("need_bytes") or 0) for p in ready),
         bytes_done=0, results=[], cancel=False)
    results: list[dict[str, Any]] = [
        {"key": p.get("key"), "src": p.get("src"), "dst": p.get("dst"), "ok": True,
         "mode": mode, "stage": "noop", "tx_id": None,
         "error": "目标位置已有同一份文件，未做任何复制"}
        for p in noop
    ]
    try:
        for p in ready:
            if _cancel_event.is_set():
                results.append({"key": p.get("key"), "ok": False, "stage": "cancelled",
                                "error": "用户已取消", "src": p.get("src"), "dst": p.get("dst")})
                continue
            _set(current=p.get("dst") or p.get("src"))
            logmod.info(f"归位({mode}): {p.get('src')} → {p.get('dst')}")
            r = _relocate_one(p, options)
            results.append(r)
            with _progress_lock:
                _progress["done"] += 1
                _progress["results"].append(r)
            if p.get("workflow_value") and r.get("ok"):
                try:
                    INDEX.add_mapping(p.get("category") or "", p["workflow_value"],
                                      p["dst"], p["workflow_value"], None)
                except Exception:  # noqa: BLE001
                    pass
            # 单项失败就停下，避免连带把别的东西也动了
            if not r.get("ok") and r.get("stage") in ("error", "verify_failed", "install_failed"):
                logmod.warn(f"归位中断于 {p.get('key')}: {r.get('error')}")
                break

        ok_count = sum(1 for r in results if r.get("ok"))
        summary = {
            "ok": ok_count == len(ready) and not blocked and not _cancel_event.is_set(),
            "mode": mode,
            "started": started,
            "finished": time.time(),
            "total": len(ready),
            "ok_count": ok_count,
            "fail_count": len(results) - ok_count,
            "noop": [{"key": p.get("key"), "reason": p.get("blocked_reason")} for p in noop],
            "blocked": [{"key": p.get("key"), "reason": p.get("blocked_reason")}
                        for p in blocked if not p.get("noop")],
            "results": results,
            "cancelled": _cancel_event.is_set(),
        }
        try:
            INDEX.record_adaptation("", "", "relocate", {
                "ok_count": ok_count, "total": len(ready),
                "items": [{"src": r["src"], "dst": r["dst"], "ok": r["ok"],
                           "stage": r["stage"], "tx_id": r.get("tx_id")} for r in results],
            })
        except Exception:  # noqa: BLE001
            pass
        md.invalidate_roots_cache()
        return summary
    finally:
        _set(running=False, current="")
        _exec_lock.release()


def cancel() -> bool:
    if _exec_lock.locked():
        _cancel_event.set()
        _set(cancel=True)
        return True
    return False
