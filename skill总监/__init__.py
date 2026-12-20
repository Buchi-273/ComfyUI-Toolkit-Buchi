# -*- coding: utf-8 -*-
"""BUCHI Skill Director —— 独立插件，不依赖、不修改任何其它插件。

导入方式（2026-11-29 改）
------------------------
一律用**包内相对导入**，不再 `sys.path.insert` + 裸名导入：
裸名（core / watermark / server_routes / director_nodes）会污染全局模块命名空间，
一旦别的插件也有同名的 core 或 server_routes，就会互相串包。
"""
import os

# 节点注册
# ⚠ 不能用 `from nodes import ...`：ComfyUI 核心自己有 nodes 模块且先加载，
#   会导致静默拿到核心的 NODE_CLASS_MAPPINGS、本插件节点消失。
from .director_nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

# 前端扩展目录（控制台 JS）
WEB_DIRECTORY = "./web/js"

# HTTP 接口（无 ComfyUI 环境时静默跳过，便于单测）
try:
    from . import watermark as _wm

    _wm.loud_selfcheck()  # 水印自检：文案被动过就在日志醒目报警
    from .server_routes import register_routes

    register_routes()
except Exception as _e:  # noqa: BLE001
    print("[Buchi Skill Director] 路由注册跳过：%s" % _e)

PLUGIN_DIR = os.path.dirname(os.path.abspath(__file__))

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
