# -*- coding: utf-8 -*-
"""
model_detector.py
=================
“这个文件属于哪一类模型”“这个路径 ComfyUI 认不认”“这个文件的正确选择值是什么”。

核心思路（很重要，决定了插件能不能适配第三方节点）：
  不靠维护一张“节点 → 字段 → 类别”的大表去猜，而是用 ComfyUI 自己的两个事实：
    1. 一个加载器的下拉框候选清单 = folder_paths.get_filename_list(某个类别)；
    2. 一个文件能不能被某类别使用 = 它是否在 get_folder_paths(该类别) 的目录树里。
  于是：把节点的 combo 选项集与各类别清单做集合比对，就能反推出它读的是哪个类别；
  把本地文件换算成该类别清单里的“原样条目”，就是下拉框里能直接用的值。

另外负责：
  · 未下载完成文件识别（.crdownload/.part/正在写入）
  · safetensors 元数据读取（只读文件头，辅助判断，不作为自动替换依据）
  · 磁盘空间、文件占用探测
"""

import json
import os
import shutil
import struct
import time
from functools import lru_cache
from typing import Any

from . import logger as logmod
from .constants import IN_PROGRESS_SUFFIXES, MODEL_EXTENSIONS

# 这些不是模型目录，不参与类别判定
_NON_MODEL_CATEGORIES = {
    "custom_nodes", "datasets", "configs", "input", "output", "temp",
    "input_directory", "output_directory", "temp_directory", "classifiers",
}


def _fp():
    import folder_paths  # noqa: PLC0415

    return folder_paths


def _norm_abs(p: str) -> str:
    return os.path.normpath(os.path.abspath(p))


def _is_under(child: str, parent: str) -> bool:
    try:
        c = os.path.normcase(_norm_abs(child))
        p = os.path.normcase(_norm_abs(parent))
        return os.path.commonpath([c, p]) == p
    except Exception:  # noqa: BLE001  跨盘时 commonpath 会抛错
        return False


# ---------------------------------------------------------------- 类别
@lru_cache(maxsize=1)
def _category_roots_cached(tag: str) -> tuple:
    """tag 只是用来在配置变化后让缓存失效的哑参数。"""
    fp = _fp()
    out: dict[str, list[str]] = {}
    for cat, (paths, _exts) in fp.folder_names_and_paths.items():
        if cat in _NON_MODEL_CATEGORIES:
            continue
        real = []
        for p in paths:
            if not p:
                continue
            ap = _norm_abs(p)
            if ap not in real:
                real.append(ap)
        out[cat] = real
    return tuple(sorted(out.items()))


def category_roots(cache_tag: str = "") -> dict[str, list[str]]:
    return dict(_category_roots_cached(cache_tag))


def invalidate_roots_cache() -> None:
    _category_roots_cached.cache_clear()


def get_roots(category: str) -> list[str]:
    fp = _fp()
    try:
        roots = fp.get_folder_paths(category) or []
    except Exception:  # noqa: BLE001
        return []
    out: list[str] = []
    for r in roots:
        if not r:
            continue
        ap = _norm_abs(r)
        if ap not in out:
            out.append(ap)
    return out


def primary_root(category: str) -> str | None:
    """类别的主目录（ComfyUI 认为的第一顺位）。

    ComfyUI 的惯例是首个路径优先，loaders 默认也按这个顺序找文件，
    所以模型归位统一落到这里，避免“归位了但工作流还是找不到”。
    """
    roots = get_roots(category)
    if not roots:
        return None
    if category in ("diffusion_models", "unet"):
        for r in roots:
            if os.path.basename(os.path.normpath(r)).lower() == "diffusion_models":
                return r
    return roots[0]


def category_for_path(abs_path: str) -> tuple[str | None, str | None]:
    """给定绝对路径，返回 (类别, 命中的类别根目录)。多重命中时取最长前缀。"""
    if not abs_path:
        return None, None
    best: tuple[str | None, str | None] = (None, None)
    best_len = -1
    for cat, roots in category_roots().items():
        for r in roots:
            if _is_under(abs_path, r):
                if len(r) > best_len:
                    best_len = len(r)
                    best = (cat, r)
    return best


def path_in_category(abs_path: str, category: str | None) -> bool:
    """文件是否落在某个类别的目录树里。

    为什么不直接用索引里的 category 字段：
      ComfyUI 允许同一个目录被多个类别名注册（例如 ComfyUI-GGUF 把
      models/text_encoders 同时注册成 clip_gguf），而且 GGUF 插件装/卸之后
      索引里存着的旧类别名不会自己变。按“路径是否在该类别的根目录下”判断，
      才和 ComfyUI 加载器真正认可的范围一致。
    """
    if not abs_path or not category:
        return False
    for r in get_roots(category):
        if _is_under(abs_path, r):
            return True
    return False


def rel_to_root(abs_path: str, root: str) -> str:
    try:
        return os.path.relpath(_norm_abs(abs_path), _norm_abs(root))
    except Exception:  # noqa: BLE001
        return os.path.basename(abs_path)


# ---------------------------------------------------------------- 选择值
def filename_list(category: str, force_refresh: bool = False) -> list[str]:
    """拿某类别的下拉框候选清单（ComfyUI 原样输出，含子目录与分隔符风格）。"""
    fp = _fp()
    try:
        if force_refresh:
            refresh_category_cache([category])
        return list(fp.get_filename_list(category) or [])
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"读取类别 {category} 清单失败: {e}")
        return []


def refresh_category_cache(categories: list[str] | None = None) -> None:
    """让 ComfyUI 的模型清单缓存失效（B09/C14：刷新后新文件才会出现在下拉框）。"""
    fp = _fp()
    try:
        cache = getattr(fp, "filename_list_cache", None)
        if isinstance(cache, dict):
            if categories:
                for c in categories:
                    cache.pop(c, None)
            else:
                cache.clear()
        helper = getattr(fp, "cache_helper", None)
        if helper is not None and hasattr(helper, "clear"):
            helper.clear()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"刷新模型清单缓存失败: {e}")


def choice_for_path(category: str, abs_path: str, force_refresh: bool = False) -> str | None:
    """把一个绝对路径换算成该类别下拉框里的“原样条目”。

    返回 None 表示：这个文件不在该类别任何已注册目录里，或者后缀不被该类别接受。
    """
    roots = get_roots(category)
    if not roots:
        return None
    target = _norm_abs(abs_path)
    rel = None
    for r in roots:
        if _is_under(target, r):
            rel = rel_to_root(target, r)
            break
    if rel is None:
        return None
    rel_fwd = rel.replace("\\", "/").lower()
    rel_bwd = rel.replace("/", "\\").lower()
    base = os.path.basename(target).lower()

    # 允许后缀过滤导致清单里没有，但仍然要按“清单里的写法”给值，
    # 所以先按路径匹配，匹配不上再看 basename 唯一匹配。
    entries = filename_list(category, force_refresh=force_refresh)
    for e in entries:
        el = e.replace("\\", "/").lower()
        if el == rel_fwd or el == rel_bwd:
            return e
    hits = [e for e in entries if os.path.basename(e).lower() == base]
    if len(hits) == 1:
        return hits[0]
    return None


def value_in_category(category: str, value: str) -> bool:
    if not value:
        return False
    try:
        return value in filename_list(category)
    except Exception:  # noqa: BLE001
        return False


def resolve_value_path(category: str, value: str) -> str | None:
    """把工作流里的取值解析成本地真实路径（用于比较冲突）。"""
    if not value:
        return None
    try:
        fp = _fp()
        p = fp.get_full_path(category, value)
        if p and os.path.isfile(p):
            return _norm_abs(p)
    except Exception:  # noqa: BLE001
        pass
    # 退化为手拼
    for r in get_roots(category):
        cand = os.path.join(r, value.replace("/", os.sep).replace("\\", os.sep))
        if os.path.isfile(cand):
            return _norm_abs(cand)
    return None


# ---------------------------------------------------------------- 文件状态
def in_progress_suffix(path: str) -> str | None:
    low = path.lower()
    for suf in IN_PROGRESS_SUFFIXES:
        if low.endswith(suf):
            return suf
    return None


def is_model_like(path: str) -> bool:
    ext = os.path.splitext(path)[1].lower()
    return ext in MODEL_EXTENSIONS


def size_is_changing(path: str, sample_delay: float = 0.0) -> bool:
    """两次取样比对大小，判断是不是还在下载/写入（A10）。"""
    try:
        s1 = os.path.getsize(path)
        if sample_delay > 0:
            time.sleep(sample_delay)
            s2 = os.path.getsize(path)
            return s1 != s2
        return False
    except Exception:  # noqa: BLE001
        return False


def is_file_busy(path: str) -> tuple[bool, str]:
    """探测文件是否被其它进程占用（C05/C06）。

    Windows 上对已加载的模型做“写方式打开”通常会被共享模式挡掉，
    用这个做只读探测比尝试改名安全得多（不改名、不锁文件、不中断别人）。
    """
    if not os.path.isfile(path):
        return False, "文件不存在"
    try:
        fd = os.open(path, os.O_RDWR | getattr(os, "O_BINARY", 0))
        try:
            os.close(fd)
        except OSError:
            pass
        return False, ""
    except PermissionError:
        return True, "文件被其它程序以独占方式占用"
    except OSError as e:
        # 只读介质/权限限制不代表“正在使用”，交给上层决定
        return False, f"探测时出现系统提示（不阻断）: {e}"


def disk_free_bytes(path: str) -> int | None:
    try:
        target = path
        while target and not os.path.isdir(target):
            parent = os.path.dirname(target)
            if parent == target:
                break
            target = parent
        if not target or not os.path.isdir(target):
            return None
        return shutil.disk_usage(target).free
    except Exception:  # noqa: BLE001
        return None


def same_file(a: str, b: str) -> bool:
    try:
        return os.path.samefile(a, b)
    except Exception:  # noqa: BLE001
        return os.path.normcase(_norm_abs(a)) == os.path.normcase(_norm_abs(b))


def same_device(a: str, b_dir: str) -> bool:
    try:
        return os.stat(a).st_dev == os.stat(b_dir).st_dev
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------- 元数据
def read_safetensors_metadata(path: str, max_header: int = 100 * 1024 * 1024) -> dict[str, Any]:
    """只读 safetensors 文件头的 __metadata__，用于辅助判断（A05/A06）。

    失败一律返回 {}，绝不因为读不了元数据就阻断流程。
    """
    if not path.lower().endswith((".safetensors", ".sft")):
        return {}
    try:
        with open(path, "rb") as f:
            raw = f.read(8)
            if len(raw) < 8:
                return {}
            (hlen,) = struct.unpack("<Q", raw)
            if hlen <= 0 or hlen > max_header:
                return {}
            data = f.read(hlen)
            if not data:
                return {}
            head = json.loads(data.decode("utf-8", errors="replace"))
            meta = head.get("__metadata__") or {}
            if isinstance(meta, dict):
                return {str(k): str(v)[:200] for k, v in meta.items()}
            return {}
    except Exception:  # noqa: BLE001
        return {}


def describe_model(path: str) -> dict[str, Any]:
    """给界面展示用的模型摘要。"""
    info: dict[str, Any] = {
        "abs_path": _norm_abs(path),
        "file_name": os.path.basename(path),
        "size": None,
        "mtime": None,
        "category": None,
        "category_root": None,
        "rel_path": None,
        "in_progress": False,
        "metadata": {},
    }
    try:
        st = os.stat(path)
        info["size"] = st.st_size
        info["mtime"] = st.st_mtime
    except Exception:  # noqa: BLE001
        return info
    cat, root = category_for_path(path)
    info["category"] = cat
    info["category_root"] = root
    if root:
        info["rel_path"] = rel_to_root(path, root)
    info["in_progress"] = in_progress_suffix(path) is not None
    if not info["in_progress"]:
        info["metadata"] = read_safetensors_metadata(path)
    return info
