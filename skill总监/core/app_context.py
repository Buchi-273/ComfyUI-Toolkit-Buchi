# -*- coding: utf-8 -*-
"""插件全局上下文：单例注册表 / 执行器 / 日志 / 目录路径。

控制台与节点共用同一套实例 —— 界面显示的与实际执行的必须是同一份。
"""
import os
import shutil

try:  # 包内导入（工具箱加载时的正常路径）
    from .. import buchi_data
except ImportError:  # pragma: no cover  单测里把插件目录放进了 sys.path
    import buchi_data
from .config_manager import load as load_config
from .execution_log import ExecutionLog
from .skill_executor import Executor
from .skill_registry import SkillRegistry

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 用户数据放在工具箱统一数据目录（与代码分离），不再写进插件目录
SKILLS_DIR = buchi_data.resolve("skills", legacy="skills")
CONFIG_DIR = buchi_data.resolve("config", legacy="config")
LOGS_DIR = buchi_data.resolve("logs", legacy="logs")
REGISTRIES_DIR = buchi_data.resolve("registries", legacy="registries")
for _d in (SKILLS_DIR, CONFIG_DIR, LOGS_DIR, REGISTRIES_DIR):
    try:
        os.makedirs(_d, exist_ok=True)
    except OSError:
        pass


def _sync_missing_builtin_skills():
    """非破坏性补齐：仅把插件内置新增、而用户目录还没有的 Skill 复制过去，绝不覆盖用户已有 Skill。"""
    src_root = os.path.join(PLUGIN_ROOT, "skills")
    if not os.path.isdir(src_root) or os.path.abspath(src_root) == os.path.abspath(SKILLS_DIR):
        return
    try:
        for name in os.listdir(src_root):
            src_d = os.path.join(src_root, name)
            dst_d = os.path.join(SKILLS_DIR, name)
            if os.path.isdir(src_d) and not os.path.exists(dst_d):
                shutil.copytree(src_d, dst_d)
    except OSError:
        pass


_sync_missing_builtin_skills()
STATES_FILE = os.path.join(CONFIG_DIR, "skill_states.json")
LOG_FILE = os.path.join(LOGS_DIR, "executions.json")

_registry = None
_executor = None
_log = None


def registry():
    global _registry
    if _registry is None:
        _registry = SkillRegistry(SKILLS_DIR, STATES_FILE)
    return _registry


def log():
    global _log
    if _log is None:
        _log = ExecutionLog(LOG_FILE)
    return _log


def executor():
    global _executor
    if _executor is None:
        _executor = Executor(registry(), CONFIG_DIR, log(), registries_dir=REGISTRIES_DIR)
    return _executor


def config():
    return load_config(CONFIG_DIR)
