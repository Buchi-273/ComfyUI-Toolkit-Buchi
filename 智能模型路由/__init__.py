# -*- coding: utf-8 -*-
"""
ComfyUI-Smart-Buchi
=====================

智能 LoRA 加载器 —— 加载多个 LoRA,自动读取触发词并写入导演台提示词框。

安装位置
--------
ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/智能模型路由/

数据文档(你自己维护)
---------------------
ComfyUI/lora_notes.json

界面文案全部中文;前端扩展在 web/js/h3_smart_lora.js。
"""

from .nodes import H3SmartLoRALoader
from .model_nodes import H3SmartModelLoader
from .route_nodes import H3SmartRouter
from . import server_routes as _server_routes

NODE_CLASS_MAPPINGS = {
    "H3SmartLoRALoader": H3SmartLoRALoader,
    "H3SmartModelLoader": H3SmartModelLoader,
    "H3SmartRouter": H3SmartRouter,
}

# 菜单里显示中文名与中文分类。
# 每个名字都带 Buchi：节点搜索框里输入 buchi 或 不吃 都能搜到（类名不动，老工作流不受影响）。
NODE_DISPLAY_NAME_MAPPINGS = {
    "H3SmartLoRALoader": "不吃谢谢😊-智能Lora加载（Buchi）",
    "H3SmartModelLoader": "不吃谢谢😊-智能模型加载（Buchi）",
    "H3SmartRouter": "不吃谢谢😊-智能路由节点（Buchi）",
}

# 前端扩展目录。注意:JS 必须放在 web/js/ 子目录下,
# 放在 web/ 根目录不会被前端的 /extensions 接口列出,导致扩展静默不加载。
WEB_DIRECTORY = "./web"

# ComfyUI 0.38 不再自动扫描 ROUTES 常量,必须自己往 PromptServer 上挂。
# 挂失败也不影响节点本身使用 —— 「打开文档」按钮会退化为显示路径提示。
try:
    _server_routes.register_routes()
except Exception as _e:      # noqa: BLE001
    print(f"[H3 智能LoRA] HTTP 接口初始化跳过: {_e}")

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
