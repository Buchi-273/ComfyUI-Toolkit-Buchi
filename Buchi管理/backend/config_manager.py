# -*- coding: utf-8 -*-
"""
config_manager.py
=================
配置与目录管理。

职责：
  · 定位 ComfyUI 根目录、插件目录、独立数据目录（用户数据不跟代码混在一起）。
  · config.json 的读取/合并/原子写入/备份（只保留最近一次有效备份，见 E06）。
  · model_aliases.json 的读写。
  · 扫描根目录的默认值推导（默认取 ComfyUI 全部模型目录的父目录）。

所有写盘都走「临时文件 + os.replace」，避免断电/崩溃时留下半个 json。
"""

import copy
import json
import os
import shutil
import time
from typing import Any

from . import logger as logmod
from .constants import (
    ALIAS_FILENAME,
    CONFIG_FILENAME,
    DATA_DIR_NAME,
    DB_FILENAME,
    PLUGIN_NAME,
)

DEFAULT_SETTINGS: dict[str, Any] = {
    "enabled": True,
    # 导入工作流时自动检测（唯一入口）
    "auto_detect_on_load": True,
    # 同一份工作流内容在本次会话里只弹一次（切标签页/重复加载不重复打扰）
    "suppress_duplicate_loads": True,
    # 检测延迟，给前端把图配置完的时间
    "detect_delay_ms": 400,
    # 扫描
    # scan_roots 结构（V2.0）：
    #   [{"path": "D:\\AI\\models", "tier": "comfy"|"custom",
    #     "enabled": true, "recursive": true, "label": ""}]
    # 旧版本是纯字符串数组，load() 时会自动迁移（保留原有目录，不丢）。
    "scan_roots": [],            # 空 = 自动推导（见 _derive_default_roots）
    "exclude_dirs": [
        ".git", "__pycache__", "node_modules", "$RECYCLE.BIN",
        "System Volume Information", ".cache", "site-packages",
    ],
    "exclude_patterns": ["*.crdownload", "*.part", "*.tmp", "*.download", "*.aria2"],
    "follow_dir_symlinks": False,
    "max_scan_depth": 12,
    "max_indexed_files": 200000,
    # 匹配
    "compute_sha256_on_scan": False,
    "compute_sha256_on_conflict": True,
    "max_candidates": 8,
    "similar_name_threshold": 0.86,   # 仅用于“给出候选让人选”，永不自动采用
    # 归位
    "block_relocation_when_queue_running": True,
    "min_free_space_mb": 2048,
    "probe_write_lock_before_move": True,
    "relocate_target": "primary_category_root",  # 目标目录策略：类别主目录 + 工作流相对路径
    # 备份
    "backup_keep": 1,
    # 其它
    "log_level": "INFO",
    "language": "zh",
}

_CONFIG_KEYS = set(DEFAULT_SETTINGS.keys())


def _deep_merge(base: dict, patch: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def comfy_base_dir() -> str:
    """ComfyUI 根目录。优先用运行中的 folder_paths.base_path，其次用插件位置推断。"""
    env = os.environ.get("MAA_COMFY_BASE")
    if env and os.path.isdir(env):
        return os.path.abspath(env)
    try:
        import folder_paths  # noqa: PLC0415  ComfyUI 运行时才有

        base = getattr(folder_paths, "base_path", None)
        if base and os.path.isdir(base):
            return os.path.abspath(base)
    except Exception:  # noqa: BLE001
        pass
    # 插件在 <base>/custom_nodes/<任意层级>/<plugin>/backend/ 下：
    # 往上找到名为 custom_nodes 的目录，它的父级才是 ComfyUI 根。
    # （不能按固定层数数，插件收进工具箱后层数会变。）
    probe = os.path.dirname(os.path.abspath(__file__))
    while os.path.dirname(probe) != probe:
        if os.path.basename(probe) == "custom_nodes":
            return os.path.dirname(probe)
        probe = os.path.dirname(probe)
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def plugin_dir() -> str:
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _is_drive_root(p: str) -> bool:
    """是不是盘符根（C:\\ / D:\\ / /）。"""
    try:
        drive, tail = os.path.splitdrive(os.path.abspath(p))
        return bool(drive) and not tail.strip("\\/")
    except Exception:  # noqa: BLE001
        return False


def models_dir() -> str:
    """ComfyUI 当前生效的 models 目录。

    优先用 folder_paths.models_dir：启动时可能用 --models-directory 改过，
    这时 <base>/models 不是真正在用的目录，用它判断层级会判错。
    """
    try:
        import folder_paths  # noqa: PLC0415  ComfyUI 运行时才有

        cur = getattr(folder_paths, "models_dir", None)
        if cur and os.path.isdir(cur):
            return os.path.abspath(cur)
    except Exception:  # noqa: BLE001
        pass
    return os.path.join(comfy_base_dir(), "models")


# ---------------------------------------------------------------- 扫描目录（两级）
# 第一层 comfy  ：ComfyUI 已注册模型目录（含 extra_model_paths 注册进来的）
# 第二层 custom ：用户自己添加的外部目录
TIER_COMFY = "comfy"
TIER_CUSTOM = "custom"
TIER_LABELS = {
    TIER_COMFY: "ComfyUI 模型目录（第一层）",
    TIER_CUSTOM: "自定义目录（第二层）",
}


def _comfy_model_dirs() -> list[str]:
    """ComfyUI 认的模型目录全集（用于判断某个根属于第几层）。"""
    out = {os.path.normcase(os.path.abspath(models_dir()))}
    try:
        from . import model_detector as md  # noqa: PLC0415  避免循环导入

        for roots in md.category_roots().values():
            for r in roots:
                out.add(os.path.normcase(os.path.abspath(r)))
    except Exception:  # noqa: BLE001  folder_paths 还没就绪时只按 models 判断
        pass
    return sorted(out)


def classify_root_tier(path: str) -> str:
    """路径落在 ComfyUI 模型目录树里 → comfy，否则 → custom。"""
    if not path:
        return TIER_CUSTOM
    try:
        target = os.path.normcase(os.path.abspath(path))
    except Exception:  # noqa: BLE001
        return TIER_CUSTOM
    for d in _comfy_model_dirs():
        try:
            if os.path.commonpath([target, d]) == d:
                return TIER_COMFY
        except Exception:  # noqa: BLE001  跨盘
            continue
    return TIER_CUSTOM


def _split_roots_string(v: str) -> list[str]:
    return [x.strip() for x in str(v).replace(";", "\n").splitlines() if x.strip()]


def normalize_scan_roots(raw: Any, previous: Any = None) -> list[dict[str, Any]]:
    """把任意历史形态的 scan_roots 归一成结构化列表。

    兼容三种输入：纯字符串数组（V1.x）、结构化数组（V2.0）、字符串。
    旧条目迁移时按路径自动判定层级；如果同一路径在 previous 里已有 tier/enabled，
    以 previous 为准（不让旧界面保存一次就把层级/启停状态冲掉）。
    """
    prev_map: dict[str, dict[str, Any]] = {}
    if isinstance(previous, list):
        for it in previous:
            if not isinstance(it, dict):
                continue
            p = str(it.get("path") or "").strip()
            if not p:
                continue
            prev_map[os.path.normcase(os.path.abspath(p))] = it

    if isinstance(raw, str):
        items: list[Any] = _split_roots_string(raw)
    elif isinstance(raw, list):
        items = raw
    elif raw is None:
        items = []
    else:
        items = []

    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for it in items:
        if isinstance(it, dict):
            p = str(it.get("path") or "").strip()
        else:
            p = str(it or "").strip()
        if not p:
            continue
        ap = os.path.abspath(p)
        key = os.path.normcase(ap)
        if key in seen:
            continue
        seen.add(key)
        prev = prev_map.get(key) or {}
        raw_tier = it.get("tier") if isinstance(it, dict) else None
        tier = str(raw_tier or prev.get("tier") or "").lower()
        if tier not in (TIER_COMFY, TIER_CUSTOM):
            tier = classify_root_tier(ap)
        enabled = it.get("enabled", prev.get("enabled", True)) if isinstance(it, dict) else prev.get("enabled", True)
        recursive = it.get("recursive", prev.get("recursive", True)) if isinstance(it, dict) else prev.get("recursive", True)
        out.append({
            "path": ap,
            "tier": tier,
            "enabled": bool(enabled),
            "recursive": bool(recursive),
            "label": str((it.get("label") if isinstance(it, dict) else "") or prev.get("label") or ""),
        })
    # 第一层排前面：与搜索优先级保持一致
    out.sort(key=lambda e: (0 if e["tier"] == TIER_COMFY else 1, e["path"].lower()))
    return out


def probe_root(path: str) -> dict[str, Any]:
    """只读探测一个扫描根是否真的可用。绝不因为探测失败而改动任何东西。"""
    out: dict[str, Any] = {
        "exists": False, "is_dir": False, "accessible": False,
        "writable": False, "reason": "",
    }
    if not path:
        out["reason"] = "路径为空"
        return out
    try:
        os.stat(path)
    except FileNotFoundError:
        out["reason"] = "目录不存在（可能被移动、删除，或所在磁盘未接入）"
        return out
    except PermissionError:
        out["reason"] = "权限不足，无法访问"
        return out
    except OSError as e:
        out["reason"] = f"无法访问: {e}"
        return out
    out["exists"] = True
    if not os.path.isdir(path):
        out["reason"] = "该路径存在但不是目录"
        return out
    out["is_dir"] = True
    try:
        with os.scandir(path) as it:
            next(it, None)
        out["accessible"] = True
    except PermissionError:
        out["reason"] = "权限不足，无法列出目录内容"
        return out
    except OSError as e:
        out["reason"] = f"列出目录失败: {e}"
        return out
    try:
        out["writable"] = os.access(path, os.W_OK)
    except Exception:  # noqa: BLE001
        out["writable"] = False
    return out


def _candidate_data_dirs() -> list[str]:
    base = comfy_base_dir()
    out: list[str] = []
    # 1. 工具箱统一数据目录（2026-11-29 起）。加载器通过环境变量注入根目录。
    root = os.environ.get("BUCHI_TOOLKIT_DATA_ROOT")
    if root:
        out.append(os.path.join(root, "model_auto_adapter"))
    out.append(
        os.path.join(base, "user", "default", "ComfyUI-Toolkit-Buchi-Data", "model_auto_adapter")
    )
    # 2. 老位置（兼容未迁移环境）：user/default/Model-Auto-Adapter-Buchi-Data
    out.append(os.path.join(base, "user", "default", DATA_DIR_NAME))
    # 3. 插件目录内（更老的做法）
    out.append(os.path.join(plugin_dir(), DATA_DIR_NAME))
    return out


class ConfigManager:
    """单例式配置管理器（进程内一份）。"""

    def __init__(self) -> None:
        self._settings: dict[str, Any] = copy.deepcopy(DEFAULT_SETTINGS)
        self._aliases: dict[str, Any] = {"aliases": {}}
        self._data_dir = ""
        self._data_dir_ready = False
        self._loaded = False
        self._last_error = ""

    # ---------------- 目录 ----------------
    @property
    def data_dir(self) -> str:
        if not self._data_dir:
            self._data_dir = self._resolve_data_dir()
        return self._data_dir

    def _resolve_data_dir(self) -> str:
        env = os.environ.get("MAA_DATA_DIR")
        if env:
            os.makedirs(env, exist_ok=True)
            return os.path.abspath(env)
        for cand in _candidate_data_dirs():
            try:
                os.makedirs(cand, exist_ok=True)
                # 写一次探针，确认可写（A08 的思想：不可写就换下一个位置）
                probe = os.path.join(cand, ".write_test")
                with open(probe, "w", encoding="utf-8") as f:
                    f.write("ok")
                os.remove(probe)
                return os.path.abspath(cand)
            except Exception:  # noqa: BLE001
                continue
        # 都不可写就用临时目录，至少别崩
        fallback = os.path.join(os.path.expanduser("~"), DATA_DIR_NAME)
        os.makedirs(fallback, exist_ok=True)
        return os.path.abspath(fallback)

    def ensure_dirs(self) -> dict[str, str]:
        d = self.data_dir
        paths = {
            "data": d,
            "history": os.path.join(d, "history"),
            "logs": os.path.join(d, "logs"),
            "backups": os.path.join(d, "backups"),
        }
        for p in paths.values():
            os.makedirs(p, exist_ok=True)
        self._data_dir_ready = True
        logmod.get_logger(paths["logs"]).info(
            "[%s] 数据目录: %s", PLUGIN_NAME, d
        )
        return paths

    @property
    def db_path(self) -> str:
        return os.path.join(self.data_dir, DB_FILENAME)

    @property
    def config_path(self) -> str:
        return os.path.join(self.data_dir, CONFIG_FILENAME)

    @property
    def alias_path(self) -> str:
        return os.path.join(self.data_dir, ALIAS_FILENAME)

    @property
    def history_dir(self) -> str:
        return os.path.join(self.data_dir, "history")

    @property
    def log_dir(self) -> str:
        return os.path.join(self.data_dir, "logs")

    @property
    def backup_dir(self) -> str:
        return os.path.join(self.data_dir, "backups")

    # ---------------- 读写 ----------------
    def load(self) -> dict[str, Any]:
        self.ensure_dirs()
        raw: dict[str, Any] = {}
        if os.path.isfile(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if not isinstance(raw, dict):
                    raise ValueError("config.json 不是对象")
            except Exception as e:  # noqa: BLE001
                self._last_error = f"config.json 读取失败，已回退默认值: {e}"
                logmod.warn(self._last_error)
                raw = {}
        merged = _deep_merge(DEFAULT_SETTINGS, raw)
        # 丢掉未知键，避免别处改坏文件后被无限传播
        merged = {k: v for k, v in merged.items() if k in _CONFIG_KEYS}
        raw_roots = merged.get("scan_roots")
        if not raw_roots:
            raw_roots = self._derive_default_roots()
        merged["scan_roots"] = normalize_scan_roots(raw_roots)
        self._settings = merged
        self._load_aliases()
        self._loaded = True
        # 旧格式（纯字符串数组）迁移后立刻落盘：重启后仍是新结构，且不丢用户已有目录
        migrated = bool(raw) and raw.get("scan_roots") != merged["scan_roots"]
        if migrated:
            logmod.info("scan_roots 已迁移为结构化配置（保留原有目录）")
        if not os.path.isfile(self.config_path) or migrated:
            self.save()
        return self._settings

    def ensure_loaded(self) -> dict[str, Any]:
        """没人显式 init 过就懒加载一次，避免拿到默认值就开跑。"""
        if not self._loaded:
            return self.load()
        return self._settings

    def _load_aliases(self) -> None:
        if not os.path.isfile(self.alias_path):
            self._aliases = {"aliases": {}}
            return
        try:
            with open(self.alias_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                data = {"aliases": {}}
            if not isinstance(data.get("aliases"), dict):
                data["aliases"] = {}
            self._aliases = data
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"model_aliases.json 读取失败: {e}")
            self._aliases = {"aliases": {}}

    def _derive_default_roots(self) -> list[str]:
        """默认扫描根：所有已注册模型目录的共同父级（通常是 <base>/models）。

        推导失败时退化为 <base>/models。
        """
        try:
            import folder_paths  # noqa: PLC0415

            dirs: set[str] = set()
            for cat, (paths, _exts) in folder_paths.folder_names_and_paths.items():
                if cat in ("custom_nodes", "datasets", "configs"):
                    continue
                for p in paths:
                    if p and os.path.isdir(p):
                        dirs.add(os.path.abspath(p))
            if not dirs:
                return [models_dir()]
            common = os.path.commonpath(list(dirs))
            # 注册目录散落在整块盘上（常见于 extra_model_paths 指向外部下载目录）时，
            # commonpath 会退到盘符根；绝不能默认把整块盘都扫了，退回 models 目录。
            if _is_drive_root(common):
                logmod.warn(f"默认扫描根落到盘符根 {common}，改为只扫 {models_dir()}")
                return [models_dir()]
            # commonpath 可能落到某个类别目录本身，往上退一级更稳
            if common and len([d for d in dirs if d.startswith(common)]) == len(dirs):
                if os.path.basename(common) not in ("models",) and os.path.dirname(common):
                    parent = os.path.dirname(common)
                    if all(d.startswith(parent) for d in dirs):
                        common = parent
            return [common]
        except Exception:  # noqa: BLE001
            return [models_dir()]

    def save(self) -> None:
        self.ensure_dirs()
        self._atomic_write_json(self.config_path, self._settings)

    def _atomic_write_json(self, path: str, data: Any) -> None:
        tmp = path + ".tmp-%d" % int(time.time() * 1000)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)

    def get(self, key: str, default: Any = None) -> Any:
        if not self._loaded:
            self.load()
        return self._settings.get(key, DEFAULT_SETTINGS.get(key, default))

    @property
    def settings(self) -> dict[str, Any]:
        if not self._loaded:
            self.load()
        return copy.deepcopy(self._settings)

    # ---------------- 扫描目录（结构化） ----------------
    def scan_root_entries(self) -> list[dict[str, Any]]:
        """当前配置的扫描根（已归一、已排序，第一层在前）。"""
        if not self._loaded:
            self.load()
        raw = self._settings.get("scan_roots")
        entries = normalize_scan_roots(raw)
        if entries != raw:
            # 外部改坏了也不在这里写盘，等下一次 update/load 再落
            self._settings["scan_roots"] = entries
        return copy.deepcopy(entries)

    def scan_roots_status(self) -> list[dict[str, Any]]:
        """/config 用：每个目录带上当前可访问状态（只读探测，不改任何东西）。"""
        out: list[dict[str, Any]] = []
        for e in self.scan_root_entries():
            st = probe_root(e["path"])
            out.append({
                **e,
                "tier_label": TIER_LABELS.get(e["tier"], e["tier"]),
                **st,
                "effective": bool(e.get("enabled", True) and st["accessible"]),
            })
        return out

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        """局部更新；值不合法就忽略并记日志，绝不写入坏数据。"""
        cleaned: dict[str, Any] = {}
        for k, v in (patch or {}).items():
            if k not in _CONFIG_KEYS:
                continue
            if k == "scan_roots":
                # 允许前端仍按“每行一个路径”提交；层级/启停从现有配置继承，
                # 避免旧界面保存一次就把 comfy/custom 和 enabled 状态冲掉。
                cleaned[k] = normalize_scan_roots(v, self._settings.get("scan_roots"))
                continue
            if k in ("exclude_dirs", "exclude_patterns"):
                if isinstance(v, str):
                    v = [x.strip() for x in v.replace(";", "\n").splitlines() if x.strip()]
                if not isinstance(v, list):
                    continue
                v = [str(x) for x in v if str(x).strip()]
            if k in ("detect_delay_ms", "max_scan_depth", "max_indexed_files",
                     "max_candidates", "min_free_space_mb", "backup_keep"):
                try:
                    v = int(v)
                except Exception:  # noqa: BLE001
                    continue
            if k in ("similar_name_threshold",):
                try:
                    v = float(v)
                except Exception:  # noqa: BLE001
                    continue
            cleaned[k] = v
        self._settings = _deep_merge(self._settings, cleaned)
        self.save()
        return self.settings

    # ---------------- 别名 ----------------
    @property
    def aliases(self) -> dict[str, str]:
        # 结构：{"aliases": {"工作流里的名字": "本地完整路径"}}
        return dict(self._aliases.get("aliases") or {})

    def set_alias(self, alias: str, abs_path: str) -> None:
        self._aliases.setdefault("aliases", {})[alias] = abs_path
        self._atomic_write_json(self.alias_path, self._aliases)

    def remove_alias(self, alias: str) -> None:
        al = self._aliases.setdefault("aliases", {})
        al.pop(alias, None)
        self._atomic_write_json(self.alias_path, self._aliases)

    # ---------------- 备份 ----------------
    def backup_db(self) -> str | None:
        """只保留最近一次有效备份：先写新备份，成功后删旧备份（E06）。"""
        dbp = self.db_path
        if not os.path.isfile(dbp):
            return None
        os.makedirs(self.backup_dir, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        new_backup = os.path.join(self.backup_dir, f"model_index-{stamp}.db")
        tmp = new_backup + ".tmp"
        try:
            shutil.copy2(dbp, tmp)
            # 校验：备份文件必须能被 SQLite 打开
            import sqlite3

            con = sqlite3.connect(tmp)
            con.execute("PRAGMA quick_check").fetchone()
            con.close()
            os.replace(tmp, new_backup)
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"数据库备份失败（保留上一份有效备份）: {e}")
            try:
                if os.path.isfile(tmp):
                    os.remove(tmp)
            except Exception:  # noqa: BLE001
                pass
            return None
        # 新备份确认可用后，再清理更早的备份
        try:
            olds = sorted(
                (
                    os.path.join(self.backup_dir, f)
                    for f in os.listdir(self.backup_dir)
                    if f.startswith("model_index-") and f.endswith(".db")
                ),
                key=os.path.getmtime,
                reverse=True,
            )
            keep = max(1, int(self.get("backup_keep", 1)))
            for old in olds[keep:]:
                os.remove(old)
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"清理旧备份失败: {e}")
        return new_backup


CONFIG = ConfigManager()


def init() -> dict[str, str]:
    """插件加载时调用一次；返回数据目录信息。"""
    paths = CONFIG.ensure_dirs()
    CONFIG.load()
    return paths
