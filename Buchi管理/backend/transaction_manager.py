# -*- coding: utf-8 -*-
"""
transaction_manager.py
======================
文件移动事务。

为什么要事务：归位是要动用户模型文件的，中途崩溃/断电/被杀进程都可能留下
“复制了一半的目标文件”或“源没了目标不完整”的状态。这里把每一步都先写进
SQLite（planned → copying → copied → installed → source_removed → done），
启动时根据记录判断哪些没走完，只清理自己创建的临时文件，绝不猜测删除。

状态含义：
  planned          计划已落库，磁盘还没动
  copying          正在写临时文件
  copied           临时文件写完并通过大小校验
  installed        临时文件已改名成目标文件
  source_removed   源文件已删除（跨盘流程的最后一步）
  done             全部完成并校验通过
  failed/cancelled/undone/interrupted  终态或异常态
"""

import os
import threading
import time
import uuid
from typing import Any, Callable

from . import logger as logmod
from .constants import TX_INCOMPLETE_STATES
from .indexer import INDEX

TMP_SUFFIX = ".maa-tmp"


def new_tx_id() -> str:
    return time.strftime("%Y%m%d%H%M%S") + "-" + uuid.uuid4().hex[:8]


def tmp_path_for(dst: str, tx_id: str) -> str:
    d = os.path.dirname(dst)
    return os.path.join(d, f".{os.path.basename(dst)}{TMP_SUFFIX}-{tx_id}")


def create(src: str, dst: str, size: int | None, cross_device: bool,
           category: str | None = None, workflow_value: str | None = None,
           sha256: str | None = None, mode: str = "copy") -> str:
    tx_id = new_tx_id()
    INDEX.create_move({
        "tx_id": tx_id,
        "src_path": os.path.abspath(src),
        "dst_path": os.path.abspath(dst),
        "size": size,
        "sha256": sha256,
        "cross_device": cross_device,
        "state": "planned",
        "stage": "plan",
        "category": category,
        "workflow_value": workflow_value,
        "src_existed": os.path.isfile(src),
        "mode": mode,
    })
    return tx_id


def advance(tx_id: str, state: str, stage: str = "", error: str | None = None) -> None:
    fields: dict[str, Any] = {"state": state}
    if stage:
        fields["stage"] = stage
    if error is not None:
        fields["error"] = error[:2000]
    try:
        INDEX.update_move(tx_id, **fields)
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"更新事务 {tx_id} 状态失败: {e}")


def fail(tx_id: str, message: str) -> None:
    advance(tx_id, "failed", "error", message)


def cleanup_tmp(tx_id: str) -> None:
    """只删本次事务自己的临时文件（命名带 tx_id，绝不会误删别人的东西）。"""
    tx = INDEX.get_move(tx_id)
    if not tx:
        return
    tmp = tmp_path_for(tx["dst_path"], tx_id)
    try:
        if os.path.isfile(tmp):
            os.remove(tmp)
            logmod.info(f"已清理临时文件: {tmp}")
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"清理临时文件失败 {tmp}: {e}")


def recover_incomplete(on_event: Callable[[str], None] | None = None) -> dict[str, Any]:
    """启动时处理上次没走完的事务（C07）。

    原则：能确认身份的临时文件才清理；源/目标都存在时不删任何东西，
    只把状态标成 interrupted 让人能看见。
    """
    report = {"checked": 0, "tmp_cleaned": 0, "marked": 0, "details": []}
    try:
        rows = INDEX.incomplete_moves()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"读取未完成事务失败: {e}")
        return report
    for tx in rows:
        report["checked"] += 1
        tx_id = tx["tx_id"]
        dst, src = tx["dst_path"], tx["src_path"]
        tmp = tmp_path_for(dst, tx_id)
        detail = {
            "tx_id": tx_id, "state": tx["state"], "src": src, "dst": dst,
            "tmp": tmp, "actions": [],
        }
        if os.path.isfile(tmp):
            try:
                os.remove(tmp)
                report["tmp_cleaned"] += 1
                detail["actions"].append("清理临时文件")
            except Exception as e:  # noqa: BLE001
                detail["actions"].append(f"临时文件清理失败: {e}")
        src_ok = os.path.isfile(src)
        dst_ok = os.path.isfile(dst)
        mode = tx.get("mode") or "move"
        if src_ok and dst_ok:
            detail["actions"].append(
                "复制模式：源与目标都在，属正常结果，仅标记"
                if mode == "copy" else "源与目标同时存在：保留两份，未做任何删除"
            )
        elif dst_ok and not src_ok:
            detail["actions"].append("目标存在、源不存在：按已完成复制记录，待人工确认")
        elif src_ok and not dst_ok:
            detail["actions"].append("源存在、目标不存在：按未执行记录")
        advance(tx_id, "interrupted", "recover",
                "; ".join(detail["actions"]) or "启动恢复")
        report["marked"] += 1
        report["details"].append(detail)
    if report["checked"]:
        logmod.info(f"启动恢复：检查 {report['checked']} 条未完成事务")
        INDEX.log_error("recover", f"恢复 {report['checked']} 条未完成事务",
                        str(report["details"])[:2000], level="warning")
    if on_event:
        try:
            on_event(str(report))
        except Exception:  # noqa: BLE001
            pass
    return report


_lock = threading.Lock()


def is_operation_running() -> bool:
    return _lock.locked()
