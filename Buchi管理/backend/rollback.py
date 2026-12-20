# -*- coding: utf-8 -*-
"""
rollback.py
===========
撤销归位（C11）。

两种归位方式，撤销语义不同（V2.0 阶段 2）：
  copy 归位 → 只删本次复制出来的目标副本，源文件一直在原地，不动
  move 归位 → 把文件搬回原位（老版本行为）

安全底线（两种模式共同）：
  · 只处理状态是 done / installed / source_removed / interrupted 的事务；
  · 撤销前先按事务记录核对目标文件的大小与 SHA256，对不上就拒绝
    （说明这个文件已经不是当初那一份，删/搬都可能毁掉别人的东西）；
  · copy 模式下源文件必须还在且内容未变，否则拒绝（否则撤销等于删掉唯一副本）；
  · move 模式下源位置已经有文件 → 一律拒绝，不覆盖、不合并、不改名；
  · 撤销后再校验一次，成功才标成 undone。
"""

import hashlib
import os
import shutil
from typing import Any

from . import logger as logmod
from . import model_detector as md
from . import transaction_manager as txm
from . import validator as vd
from .indexer import INDEX

CHUNK = 8 * 1024 * 1024
UNDOABLE = ("done", "installed", "source_removed", "interrupted")


def _sha256(path: str) -> str | None:
    try:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            while True:
                b = f.read(CHUNK)
                if not b:
                    break
                h.update(b)
        return h.hexdigest()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"计算 SHA256 失败 {path}: {e}")
        return None


def _matches_record(path: str, size: int, sha: str | None) -> tuple[bool, str]:
    """文件是否还是事务里记的那一份（大小 + 有记录就比哈希）。"""
    try:
        st = os.stat(path)
    except OSError as e:
        return False, f"无法读取: {e}"
    if size and int(st.st_size) != size:
        return False, f"大小不符（记录 {size} B，实际 {st.st_size} B）"
    if sha:
        cur = _sha256(path)
        if not cur:
            return False, "哈希算不出来，无法确认是同一份文件"
        if cur != sha:
            return False, "内容已被改动（SHA256 不符）"
    return True, ""


def undo(tx_id: str, force: bool = False) -> dict[str, Any]:
    tx = INDEX.get_move(tx_id)
    out: dict[str, Any] = {"ok": False, "tx_id": tx_id, "stage": "precheck", "error": ""}
    if not tx:
        out["error"] = "找不到这条移动记录"
        return out
    if tx.get("undone_at"):
        out["error"] = "这条记录已经撤销过了"
        out["stage"] = "already_undone"
        return out
    if tx.get("state") not in UNDOABLE:
        out["error"] = f"状态 {tx.get('state')} 不支持撤销"
        out["stage"] = "bad_state"
        return out

    mode = tx.get("mode") or "move"
    src = tx["src_path"]
    dst = tx["dst_path"]
    size = int(tx.get("size") or 0)
    sha = tx.get("sha256") or None
    out.update({"src": src, "dst": dst, "mode": mode})

    if mode == "copy":
        return _undo_copy(tx_id, src, dst, size, sha, out)
    return _undo_move(tx_id, src, dst, size, sha, out, tx.get("category"))


def _undo_copy(tx_id: str, src: str, dst: str, size: int, sha: str | None,
               out: dict[str, Any]) -> dict[str, Any]:
    """复制模式的撤销：删掉本次复制出来的副本，源文件一直没动过。"""
    if not os.path.isfile(dst):
        out["error"] = "目标副本已不存在，没有可撤销的内容"
        out["stage"] = "dst_missing"
        return out
    if not os.path.isfile(src):
        out["error"] = "源文件已不在原位置，撤销会删掉唯一副本，已拒绝"
        out["stage"] = "src_missing"
        return out
    ok, why = _matches_record(dst, size, sha)
    if not ok:
        out["error"] = f"目标副本已不是本次复制的内容（{why}），撤销被拒绝"
        out["stage"] = "dst_changed"
        return out
    ok, why = _matches_record(src, size, sha)
    if not ok:
        out["error"] = f"源文件已被改动（{why}），撤销被拒绝"
        out["stage"] = "src_changed"
        return out

    try:
        txm.advance(tx_id, "installed", "undo-copy-start")
        os.remove(dst)
    except OSError as e:
        out["error"] = f"删除目标副本失败: {e}"
        out["stage"] = "undo_remove_failed"
        return out

    if os.path.exists(dst):
        out["error"] = "目标副本仍然存在，撤销未完成"
        out["stage"] = "undo_remove_failed"
        return out

    import time as _t

    INDEX.update_move(tx_id, state="undone", stage="undo-copy-done", undone_at=_t.time())
    _drop_index_row(dst)
    _touch_index(src)
    out["ok"] = True
    out["stage"] = "undone"
    logmod.info(f"已撤销复制归位（删除副本，源文件保留）: {dst}")
    return out


def _undo_move(tx_id: str, src: str, dst: str, size: int, sha: str | None,
               out: dict[str, Any], category: str | None = None) -> dict[str, Any]:
    """移动模式的撤销：把文件搬回原位。"""
    if not os.path.isfile(dst):
        out["error"] = "目标文件不存在，无法撤销（可能已被你手动移走）"
        out["stage"] = "dst_missing"
        return out
    if os.path.exists(src):
        out["error"] = "原位置已经有文件了，为避免覆盖，撤销被拒绝"
        out["stage"] = "src_conflict"
        return out
    ok, why = _matches_record(dst, size, sha)
    if not ok:
        out["error"] = f"目标文件已不是本次归位的内容（{why}），撤销被拒绝"
        out["stage"] = "dst_changed"
        return out

    parent = os.path.dirname(src)
    try:
        os.makedirs(parent, exist_ok=True)
        if not os.access(parent, os.W_OK):
            out["error"] = f"原目录不可写: {parent}"
            out["stage"] = "src_not_writable"
            return out
    except OSError as e:
        out["error"] = f"无法创建/访问原目录: {e}"
        out["stage"] = "src_dir_failed"
        return out

    same_dev = md.same_device(dst, parent)
    try:
        txm.advance(tx_id, "installed", "undo-start")
        if same_dev:
            os.replace(dst, src)
        else:
            tmp = txm.tmp_path_for(src, tx_id + "-undo")
            try:
                with open(dst, "rb") as fi, open(tmp, "wb") as fo:
                    shutil.copyfileobj(fi, fo, CHUNK)
                    fo.flush()
                    os.fsync(fo.fileno())
                v2 = vd.verify_file(tmp, expected_size=size if size else None)
                if not v2["ok"]:
                    os.remove(tmp)
                    out["error"] = f"回迁副本校验失败: {v2['error']}"
                    out["stage"] = "undo_verify_failed"
                    txm.advance(tx_id, "failed", "undo-verify-failed", out["error"])
                    return out
                if sha and _sha256(tmp) != sha:
                    os.remove(tmp)
                    out["error"] = "回迁副本哈希不一致，撤销已中止（原文件保留）"
                    out["stage"] = "undo_verify_failed"
                    txm.advance(tx_id, "failed", "undo-verify-failed", out["error"])
                    return out
                os.replace(tmp, src)
            except Exception as e:  # noqa: BLE001
                try:
                    if os.path.isfile(tmp):
                        os.remove(tmp)
                except Exception:  # noqa: BLE001
                    pass
                out["error"] = f"回迁失败: {e}"
                out["stage"] = "undo_copy_failed"
                return out
            try:
                os.remove(dst)
            except OSError as e:
                out["error"] = f"已搬回原位置，但目标副本删不掉（{e}），两份都在"
                out["stage"] = "partial"
                txm.advance(tx_id, "undone", "undo-partial", out["error"])
                out["ok"] = True
                _refresh_index(src, dst)
                return out

        v3 = vd.verify_file(src, expected_size=size if size else None)
        if not v3["ok"]:
            out["error"] = f"撤销后校验失败: {v3['error']}"
            out["stage"] = "undo_verify_failed"
            txm.advance(tx_id, "failed", "undo-verify-failed", out["error"])
            return out
        if sha and _sha256(src) != sha:
            out["error"] = "撤销后哈希与记录不一致，请人工检查"
            out["stage"] = "undo_verify_failed"
            txm.advance(tx_id, "failed", "undo-verify-failed", out["error"])
            return out

        import time as _t

        INDEX.update_move(tx_id, state="undone", stage="undo-done", undone_at=_t.time())
        _refresh_index(src, dst)
        md.refresh_category_cache([category] if category else None)
        out["ok"] = True
        out["stage"] = "undone"
        out["verified"] = v3
        logmod.info(f"已撤销归位: {dst} → {src}")
        return out
    except Exception as e:  # noqa: BLE001
        logmod.error(f"撤销异常 {tx_id}: {e}", e)
        out["error"] = f"撤销过程出错: {e}"
        out["stage"] = "error"
        return out


def _refresh_index(src: str, dst: str) -> None:
    try:
        old = INDEX.get_model(dst)
        st = os.stat(src)
        cat, root = md.category_for_path(src)
        INDEX.upsert_model({
            "abs_path": src,
            "file_name": os.path.basename(src),
            "ext": os.path.splitext(src)[1].lower(),
            "size": st.st_size,
            "mtime": st.st_mtime,
            "category": cat,
            "root": root,
            "rel_path": md.rel_to_root(src, root) if root else None,
            "status": "ok",
            "sha256": (old or {}).get("sha256"),
            "sha256_at": (old or {}).get("sha256_at"),
        })
        INDEX.con.execute("DELETE FROM models WHERE abs_path=?", (os.path.abspath(dst),))
        INDEX.con.commit()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"撤销后更新索引失败: {e}")


def _drop_index_row(path: str) -> None:
    try:
        INDEX.con.execute("DELETE FROM models WHERE abs_path=?", (os.path.abspath(path),))
        INDEX.con.commit()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"删除索引记录失败 {path}: {e}")


def _touch_index(path: str) -> None:
    """源文件一直在原地，撤销后只需要把状态刷回 ok。"""
    try:
        INDEX.revive_model(path)
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"刷新索引记录失败 {path}: {e}")


def list_undoable(limit: int = 50) -> list[dict[str, Any]]:
    rows = INDEX.list_moves(limit=limit, states=UNDOABLE)
    out = []
    for r in rows:
        if r.get("undone_at"):
            continue
        r = dict(r)
        mode = r.get("mode") or "move"
        size = int(r.get("size") or 0)
        sha = r.get("sha256") or None
        r["mode"] = mode
        r["dst_exists"] = os.path.isfile(r["dst_path"])
        r["src_exists"] = os.path.exists(r["src_path"])
        if mode == "copy":
            ok_dst, _ = _matches_record(r["dst_path"], size, sha) if r["dst_exists"] else (False, "")
            ok_src = r["src_exists"]
            r["undoable"] = bool(ok_dst and ok_src)
            r["undo_hint"] = (
                "撤销会删掉复制出来的副本，源文件保留"
                if r["undoable"] else
                ("源文件不在原位置" if not ok_src else "目标副本已变化或缺失")
            )
        else:
            r["undoable"] = bool(r["dst_exists"] and not r["src_exists"])
            r["undo_hint"] = "" if r["undoable"] else "原位置已有文件或目标缺失，不能撤销"
        out.append(r)
    return out
