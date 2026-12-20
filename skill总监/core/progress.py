# -*- coding: utf-8 -*-
"""节点执行进度中心。

executor 执行期间实时更新，前端通过 GET /skill/progress?node_id= 轮询，
在节点最底部画一行进度描述（调了哪个 Skill / 第几块 / 预计时间 / 报错原因）。

按 node_id 分键：多个 Skill总监节点同时执行互不干扰。
所有方法线程安全（executor 在 ComfyUI 工作线程里跑，前端在 aiohttp 线程里读）。
"""
import threading
import time

_LOCK = threading.Lock()
_ITEMS = {}  # node_id -> dict


class Progress(object):
    """execute() 用的进度上报器（duck-typing，方便测试时替换）。"""

    def __init__(self, node_id):
        self.node_id = node_id

    def update(self, **kw):
        with _LOCK:
            item = _ITEMS.setdefault(self.node_id, {})
            item.update(kw)
            item["ts"] = time.time()

    def fail(self, msg):
        self.update(phase="error", error=str(msg)[:200])

    def finish(self, elapsed_ms=0, **kw):
        self.update(phase="done", elapsed_ms=elapsed_ms, **kw)


def start(node_id):
    """节点开始执行：清掉旧进度并初始化。"""
    with _LOCK:
        _ITEMS[node_id] = {"phase": "run", "ts": time.time()}
    return Progress(node_id)


def get(node_id):
    with _LOCK:
        return dict(_ITEMS.get(node_id) or {})
