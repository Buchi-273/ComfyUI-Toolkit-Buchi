# -*- coding: utf-8 -*-
"""
ComfyUI-batch-Buchi
=================

三个自研节点，组成「攒图 → 反推 → 拆词 → 批量生图」流水线：

    ① 不吃谢谢😊-文本批量处理  —— 卡片式提示词管理、反推收集、TXT 拆分、批量驱动生图
    ② 不吃谢谢😊-文本批量加载  —— 读文件夹/一批 txt、md、docx，汇总成一条
    ③ 不吃谢谢😊-图片批量加载  —— 攒图片、排序挑选、逐张往下送

（2026-10-21 曾加过第四个「😊-开关」节点，后按用户要求删除，
  开关类需求改用 rgthree-comfy 的 Fast Groups Bypasser（中文翻译「忽略多框」）。）

安装位置
--------
ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/图文批量处理/

界面文案全部中文；前端扩展在 web/js/ 下（必须放子目录，放 web/ 根目录不会被加载）。
只用 ComfyUI 已装好的依赖（PIL / numpy / torch）+ Python 标准库，不装新包、
不改系统环境、不改其它插件。
"""

import threading
import time

from .node_text_batch import TXTBuchiTextBatch
from .node_text_load import TXTBuchiTextLoad
from .node_image_batch import TXTBuchiImageBatch
from . import server_routes as _server_routes

NODE_CLASS_MAPPINGS = {
    "TXTBuchiTextBatch": TXTBuchiTextBatch,
    "TXTBuchiTextLoad": TXTBuchiTextLoad,
    "TXTBuchiImageBatch": TXTBuchiImageBatch,
}

# 菜单里显示的中文名（统一「不吃谢谢😊-」前缀，与其它自研插件保持一致）
# 结尾带（Buchi）：节点搜索框里输入 buchi 或 不吃 都能搜到这三个节点。
NODE_DISPLAY_NAME_MAPPINGS = {
    "TXTBuchiTextBatch": "不吃谢谢😊-文本批量处理（Buchi）",
    "TXTBuchiTextLoad": "不吃谢谢😊-文本（Buchi）",
    "TXTBuchiImageBatch": "不吃谢谢😊-图片批量加载（Buchi）",
}

# 前端扩展目录。注意：JS 必须放在 web/js/ 子目录下，
# 放在 web/ 根目录不会被前端的 /extensions 接口列出，导致扩展静默不加载。
WEB_DIRECTORY = "./web"


def _register_routes_later():
    """PromptServer 偶尔还没就绪，起个短线程重试几次就放弃，不影响节点使用。"""
    for _ in range(10):
        try:
            if _server_routes.register_routes():
                return
        except Exception as e:                   # noqa: BLE001
            print("[batch-Buchi] 接口注册重试：%s" % e)
        time.sleep(1.5)
    print("[batch-Buchi] HTTP 接口最终没注册上 —— 节点本身仍可用，"
          "但「选目录 / 拖拽 / 生成缩略图」等按钮会不可用。")


try:
    if not _server_routes.register_routes():
        threading.Thread(target=_register_routes_later, daemon=True).start()
except Exception as _e:                          # noqa: BLE001
    print("[batch-Buchi] HTTP 接口初始化异常：%s" % _e)
    threading.Thread(target=_register_routes_later, daemon=True).start()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
