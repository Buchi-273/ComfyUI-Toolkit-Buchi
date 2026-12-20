# -*- coding: utf-8 -*-
"""
logger.py
=========
插件自己的日志：控制台 + 文件（logs/adapter.log），单文件滚动。

为什么不用 logging.basicConfig：
  ComfyUI 已经占用了 root logger，改它的 handler 会影响整个进程。
  这里只挂一个专用 logger，不向上传递，互不干扰。
"""

import logging
import os
import sys
import threading
from logging.handlers import RotatingFileHandler

_LOGGER_NAME = "ModelAutoAdapter"
_initialized = False
_lock = threading.Lock()


def _build(log_dir: str) -> logging.Logger:
    global _initialized
    log = logging.getLogger(_LOGGER_NAME)
    if _initialized:
        return log
    with _lock:
        if _initialized:
            return log
        log.setLevel(logging.DEBUG)
        log.propagate = False
        if not log.handlers:
            fmt = logging.Formatter(
                "[%(asctime)s] [%(levelname)s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S"
            )
            try:
                os.makedirs(log_dir, exist_ok=True)
                fh = RotatingFileHandler(
                    os.path.join(log_dir, "adapter.log"),
                    maxBytes=4 * 1024 * 1024,
                    backupCount=3,
                    encoding="utf-8",
                )
                fh.setFormatter(fmt)
                fh.setLevel(logging.DEBUG)
                log.addHandler(fh)
            except Exception:  # noqa: BLE001  日志失败绝不影响主流程
                pass
            sh = logging.StreamHandler(sys.stdout)
            sh.setFormatter(fmt)
            sh.setLevel(logging.INFO)
            log.addHandler(sh)
        _initialized = True
    return log


_logger = logging.getLogger(_LOGGER_NAME)
_logger.addHandler(logging.NullHandler())


def get_logger(log_dir: str | None = None) -> logging.Logger:
    if log_dir:
        return _build(log_dir)
    return _logger


def info(msg: str) -> None:
    _logger.info(msg)


def warn(msg: str) -> None:
    _logger.warning(msg)


def error(msg: str, exc: BaseException | None = None) -> None:
    _logger.error(msg, exc_info=exc if exc is not None else False)


def debug(msg: str) -> None:
    _logger.debug(msg)


def tail_lines(path: str, limit: int = 300) -> list[str]:
    """读日志尾部若干行给界面看（D09/E01 排错用）。"""
    try:
        if not os.path.isfile(path):
            return []
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            back = min(size, 256 * 1024)
            f.seek(size - back)
            data = f.read().decode("utf-8", errors="replace")
        lines = data.splitlines()
        return lines[-limit:]
    except Exception:  # noqa: BLE001
        return []
