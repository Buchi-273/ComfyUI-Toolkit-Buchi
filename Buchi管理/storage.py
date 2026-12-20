# -*- coding: utf-8 -*-
"""
storage.py —— Buchi 管理的统一数据存储层（S1）
================================================

设计目标（对齐主插件 `智能模型路由/paths_compat.py`）：

    永久资料（用户手写，永不丢）
        <数据根>/smart_buchi/lora_notes.json      LoRA 备注库（与主插件共用同一份）
        <数据根>/smart_buchi/model_notes.json     模型资料（S2 使用）

    可重建缓存（删了能重扫）
        <数据根>/cache/buchi_mgr_loras_hash.json  重复检测哈希缓存

数据根解析优先级：
    1. 环境变量 BUCHI_TOOLKIT_DATA_ROOT（主插件加载器注入）
    2. <ComfyUI 根>/user/default/ComfyUI-Toolkit-Buchi-Data

ComfyUI 根的推算方式与主插件一致：优先用 folder_paths.__file__ 所在目录，
**不跟随 --user-directory**，保证与主插件读写同一份永久资料。

安全约定：
    - 任何结构迁移/批量改写前必须 backup_file() 生成带时间戳备份
    - 写入一律「同目录临时文件 + fsync + os.replace」原子替换
    - 读到损坏 JSON 抛异常并保留原文件，绝不静默返回 {}
"""

import json
import os
import shutil
import time

DATA_ROOT_NAME = "ComfyUI-Toolkit-Buchi-Data"
PLUGIN_DIR_NAME = "smart_buchi"
CACHE_DIR_NAME = "cache"
ENV_DATA_ROOT = "BUCHI_TOOLKIT_DATA_ROOT"

#: 自动滚动备份保留份数（.pre_s1.bak 等「显式迁移备份」不参与滚动清理）
KEEP_BACKUPS = 8


# ---------------------------------------------------------------- 路径解析
def comfy_root():
    """ComfyUI 根目录（与主插件 paths_compat.comfy_root 等价）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        import folder_paths  # ComfyUI 运行时才有
        base = os.path.dirname(os.path.abspath(folder_paths.__file__))
        if os.path.isdir(base):
            return base
    except Exception:
        pass
    probe = here
    while os.path.dirname(probe) != probe:
        if os.path.basename(probe) == "custom_nodes":
            return os.path.dirname(probe)
        probe = os.path.dirname(probe)
    return os.path.dirname(os.path.dirname(here))


def data_root():
    """数据根：<ComfyUI 根>/user/default/ComfyUI-Toolkit-Buchi-Data 。"""
    env = os.environ.get(ENV_DATA_ROOT)
    if env:
        return os.path.abspath(env)
    return os.path.join(comfy_root(), "user", "default", DATA_ROOT_NAME)


def data_dir():
    """永久资料目录：<数据根>/smart_buchi 。"""
    d = os.path.join(data_root(), PLUGIN_DIR_NAME)
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        pass
    return d


def cache_dir():
    """可重建缓存目录：<数据根>/cache 。"""
    d = os.path.join(data_root(), CACHE_DIR_NAME)
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        pass
    return d


def lora_notes_path():
    """LoRA 备注库（与主插件共用，同一绝对路径）。"""
    return os.path.join(data_dir(), "lora_notes.json")


def model_notes_path():
    """模型资料（S2 首次保存时创建）。"""
    return os.path.join(data_dir(), "model_notes.json")


def lora_hash_cache_path():
    """重复检测哈希缓存（可重建，放 cache/，不写死盘符）。"""
    return os.path.join(cache_dir(), "buchi_mgr_loras_hash.json")


def model_hash_cache_path():
    """模型重复检测哈希缓存（可重建，放 cache/）。"""
    return os.path.join(cache_dir(), "buchi_mgr_models_hash.json")


# ---------------------------------------------------------------- 备份
def _ts():
    return time.strftime("%Y%m%d_%H%M%S")


def backup_file(path, tag="bak", keep=KEEP_BACKUPS):
    """生成 `<path>.<tag>.YYYYMMDD_HHMMSS` 备份。

    tag="pre_s1" 这类显式迁移备份不参与滚动清理。
    返回备份绝对路径；源文件不存在时返回 ""。
    """
    if not path or not os.path.isfile(path):
        return ""
    dst = "%s.%s.%s" % (path, tag, _ts())
    # 同一秒重复备份：追加序号，绝不覆盖已有备份
    n = 1
    while os.path.exists(dst):
        dst = "%s.%s.%s_%d" % (path, tag, _ts(), n)
        n += 1
    try:
        shutil.copy2(path, dst)
    except Exception as e:
        print("[Buchi存储] 备份失败 %s -> %s: %s" % (path, dst, e))
        return ""
    if tag == "bak":
        _roll_backups(path, keep)
    return dst


def _roll_backups(path, keep):
    """只清理 tag=="bak" 的滚动备份，保留最近 keep 份。"""
    folder = os.path.dirname(path)
    base = os.path.basename(path) + ".bak."
    try:
        names = [n for n in os.listdir(folder) if n.startswith(base)]
    except OSError:
        return
    if len(names) <= keep:
        return
    names.sort()
    for n in names[: len(names) - keep]:
        try:
            os.remove(os.path.join(folder, n))
        except OSError:
            pass


# ---------------------------------------------------------------- 读写
def read_json_strict(path, default=None):
    """严格读取。**只有文件真正不存在**才返回空；其余异常一律抛出。

    分支边界（刻意收紧，避免拿空数据覆盖原文件）：
        FileNotFoundError  -> 返回 default（{}），调用方视为「尚无数据」
        权限/占用/是目录   -> ValueError 抛错
        空文件             -> ValueError 抛错
        JSON 解析失败      -> ValueError 抛错
        编码错误(非 UTF-8) -> ValueError 抛错
    """
    empty = {} if default is None else default
    try:
        f = open(path, "r", encoding="utf-8")
    except FileNotFoundError:
        return empty
    except OSError as e:  # PermissionError / IsADirectoryError / 被占用等
        raise ValueError("文件不可读（权限/占用/路径异常），原文件已保护：%s | %s" % (path, e))
    with f:
        try:
            text = f.read()
        except UnicodeDecodeError as e:
            raise ValueError("编码不是 UTF-8，原文件已保护：%s | %s" % (path, e))
        except OSError as e:
            raise ValueError("读取中断（占用/IO 异常），原文件已保护：%s | %s" % (path, e))
    if not text.strip():
        raise ValueError("文件为空（可能上次写入中断），原文件已保护：%s" % path)
    try:
        return json.loads(text)
    except Exception as e:
        raise ValueError("JSON 解析失败（原文件已保护，未修改）：%s | %s" % (path, e))


def atomic_write_json(path, data, indent=2, backup=False):
    """原子写入 UTF-8 无 BOM JSON。backup=True 时先做滚动备份。"""
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    if backup and os.path.isfile(path):
        backup_file(path, "bak")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=indent)
        f.flush()
        try:
            os.fsync(f.fileno())
        except OSError:
            pass
    os.replace(tmp, path)
    return path


# ---------------------------------------------------------------- 字段白名单
USER_FIELDS = ("notes", "trigger", "weight_hint", "usage",
               "recommended_params", "user_trigger", "updated_at")
AUTO_FIELDS = ("auto_notes", "auto_trigger", "auto_source",
               "auto_updated_at", "auto_confidence")


def apply_user_fields(entry, patch, overwrite_empty=False):
    """按白名单把用户字段写入条目，返回实际改动过的字段名列表。

    自动流程**不得**调用本函数写 auto_*；本函数也不触碰 auto_* 与未知字段。
    """
    if not isinstance(entry, dict):
        entry = {}
    changed = []
    for k in USER_FIELDS:
        if k not in patch:
            continue
        v = patch.get(k)
        if v is None:
            continue
        if isinstance(v, str):
            v = v.strip()
            if not v and not overwrite_empty:
                continue
        if entry.get(k) != v:
            entry[k] = v
            changed.append(k)
    if changed:
        entry["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    return changed
