# -*- coding: utf-8 -*-
"""
buchi_data.py —— 本插件的用户数据目录（位置无关）
=================================================

数据根目录由工具箱加载器通过环境变量 ``BUCHI_TOOLKIT_DATA_ROOT`` 注入；
单独把插件从工具箱里拿出来用时，按「向上找 custom_nodes」自行推断。

用户数据（Skill、配置、日志、注册表）不再放在插件代码目录里，统一放到：

    <ComfyUI 当前用户目录>/ComfyUI-Toolkit-Buchi-Data/skill_director_buchi/
        ├─ skills/   13 个 Skill（全部按用户数据保护）
        ├─ config/   settings.json / skill_states.json
        ├─ logs/     executions.json
        └─ registries/
"""

import os

PLUGIN_ID = "skill_director_buchi"


def plugin_dir():
    return os.path.dirname(os.path.abspath(__file__))


def data_root():
    env = os.environ.get("BUCHI_TOOLKIT_DATA_ROOT")
    if env:
        return os.path.abspath(env)
    # 单独把插件拿出来用（没走工具箱加载器）时也要尊重 --user-directory，
    # 不能写死 user/default 覆写别的实例的数据。
    try:
        import folder_paths  # noqa: PLC0415
        get_user = getattr(folder_paths, "get_user_directory", None)
        if callable(get_user) and get_user():
            return os.path.join(os.path.abspath(get_user()),
                                "ComfyUI-Toolkit-Buchi-Data")
    except Exception:  # noqa: BLE001
        pass
    probe = plugin_dir()
    while os.path.dirname(probe) != probe:
        if os.path.basename(probe) == "custom_nodes":
            return os.path.join(
                os.path.dirname(probe), "user", "default", "ComfyUI-Toolkit-Buchi-Data"
            )
        probe = os.path.dirname(probe)
    return os.path.join(plugin_dir(), "_data")


def data_dir():
    d = os.path.join(data_root(), PLUGIN_ID)
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        pass
    return d


def resolve(*parts, legacy=None):
    """数据目录优先；数据目录里没有再看插件内的老位置（兼容还没迁移的环境）。"""
    new = os.path.join(data_dir(), *parts)
    if os.path.exists(new):
        return new
    if legacy:
        old = os.path.join(plugin_dir(), legacy, *parts)
        if os.path.exists(old):
            return old
    return new
