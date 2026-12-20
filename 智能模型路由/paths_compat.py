# -*- coding: utf-8 -*-
"""
paths_compat.py
===============
ComfyUI 根目录解析（位置无关）。

背景
----
本插件的几份数据文档（lora_notes.json / model_notes.json / smart_routes.json /
function_templates.json）放在 **ComfyUI 根目录**，与 custom_nodes 平级。
早期用「从插件目录往上数两级」的办法推断，前提是插件直接放在
`custom_nodes/` 下；现在插件收进了 `custom_nodes/ComfyUI-Toolkit-Buchi/`，
多了一层，数层数就会算到 custom_nodes 上去。

这里改成按事实判断：
    1. 优先用 folder_paths.py 的真实位置（ComfyUI 根目录就是它所在的目录）；
    2. 退而往上找名为 custom_nodes 的目录，取它的父级；
    3. 都不行才退回老的「往上两级」。
所以无论插件放在 custom_nodes 下第几层，结果都一样。
"""

import os


def comfy_root() -> str:
    here = os.path.dirname(os.path.abspath(__file__))          # .../custom_nodes/<任意层级>/ComfyUI-Smart-Buchi

    try:
        import folder_paths  # noqa: PLC0415  ComfyUI 运行时才有

        base = os.path.dirname(os.path.abspath(folder_paths.__file__))
        if os.path.isdir(base):
            return base
    except Exception:  # noqa: BLE001
        pass

    probe = here
    while os.path.dirname(probe) != probe:
        if os.path.basename(probe) == "custom_nodes":
            return os.path.dirname(probe)
        probe = os.path.dirname(probe)

    return os.path.dirname(os.path.dirname(here))


# --------------------------------------------------------------------------- 用户数据
# 2026-11-29：四份数据文档从 ComfyUI 根目录挪到工具箱统一数据目录，与代码分离。
# 目录由工具箱加载器通过 BUCHI_TOOLKIT_DATA_ROOT 注入；单插件独立使用时按 comfy_root 推断。
DATA_ROOT_NAME = "ComfyUI-Toolkit-Buchi-Data"
PLUGIN_ID = "smart_buchi"


def data_root() -> str:
    env = os.environ.get("BUCHI_TOOLKIT_DATA_ROOT")
    if env:
        return os.path.abspath(env)
    return os.path.join(comfy_root(), "user", "default", DATA_ROOT_NAME)


def data_dir() -> str:
    d = os.path.join(data_root(), PLUGIN_ID)
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        pass
    return d
