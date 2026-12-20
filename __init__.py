# -*- coding: utf-8 -*-
"""
ComfyUI-Toolkit-Buchi —— 自家插件工具箱（V3.1 加载器）
=====================================================

目录约定
--------
    custom_nodes/
      └─ ComfyUI-Toolkit-Buchi/          ← 工具箱（本文件在这里）
           ├─ manifest.json              机器可读清单（插件元数据唯一来源）
           ├─ README.md
           ├─ 模型自动填充/                ← 中文目录名，给人看的
           ├─ 智能模型路由/
           ├─ 图文批量处理/
           ├─ 图片导演台/
           └─ skill总监/

    <ComfyUI 当前用户目录>/
      └─ ComfyUI-Toolkit-Buchi-Data/     ← 用户数据（与代码分离，卸载代码不动这里）
           ├─ model_auto_adapter/
           ├─ smart_buchi/
           ├─ batch_buchi/
           ├─ image_director_buchi/
           └─ skill_director_buchi/

    用户目录由 ComfyUI 的 folder_paths.get_user_directory() 决定，
    默认是 user/default，启动带 --user-directory 时随之改变。
    工具箱绝不写死 user/default —— 否则另开的隔离实例会覆写主实例的数据。
    需要强制指定时用环境变量 BUCHI_TOOLKIT_DATA_ROOT（优先级最高）。

三层身份分离
------------
· 目录名（中文）：随便改，不影响任何加载与数据；
· 插件 ID（英文，manifest.id）：程序的真实身份，前端 URL 与用户数据目录都用它；
· 节点类型（NODE_CLASS_MAPPINGS 的 key）：永久不变，旧工作流靠它。

为什么要这个文件
----------------
ComfyUI 只扫描 custom_nodes 的**一层**子目录（nodes.py 的 init_external_custom_nodes），
二级目录它不会自己加载。所以工具箱必须自己把每个二级目录当独立包导入，再把节点表、
显示名、前端扩展目录合并上去 —— 效果与「插件直接平铺在 custom_nodes 下」一致。

约束
----
· 不改 ComfyUI 核心、不加第三方依赖；
· 单插件失败不影响其它插件，失败原因写进 load_status.json；
· 前端扩展键名用固定英文 ID（/extensions/smart_buchi/...），与中文目录名解耦；
· 用户数据首次迁移：只复制、不覆盖、不删源。
"""

import importlib.util
import json
import os
import shutil
import sys
import time
import traceback

TOOLKIT_DIR = os.path.dirname(os.path.abspath(__file__))
TOOLKIT_TAG = "ComfyUI-Toolkit-Buchi"
MANIFEST_FILE = os.path.join(TOOLKIT_DIR, "manifest.json")

# 数据根目录：加载器统一算好写进环境变量，插件自己只管读
DATA_ROOT_ENV = "BUCHI_TOOLKIT_DATA_ROOT"
# 启动前由用户显式指定的数据根（本模块会自己改写 DATA_ROOT_ENV，必须先抓快照）。
# 非空 = 本次是「强制数据根」的隔离运行，自动迁移默认关闭。
_EXTERNAL_DATA_ROOT = os.environ.get(DATA_ROOT_ENV) or ""
# 隔离实例里如果想验证迁移，必须显式打开这个开关
ALLOW_MIGRATE_ENV = "BUCHI_TOOLKIT_ALLOW_MIGRATE"

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

# 加载结果（同时落盘到 <数据根>/load_status.json）
LOADED = {}
FAILED = {}
STATUS = {
    "toolkit": TOOLKIT_TAG,
    "started_at": "",
    "finished_at": "",
    "data_root": "",
    "plugins": [],
}


# --------------------------------------------------------------------------- 基础路径
def _comfy_root():
    """ComfyUI 根目录（folder_paths 所在那层）。"""
    try:
        import folder_paths  # noqa: PLC0415  ComfyUI 运行时才有

        base = getattr(folder_paths, "base_path", None)
        if base and os.path.isdir(base):
            return os.path.abspath(base)
    except Exception:  # noqa: BLE001
        pass
    probe = TOOLKIT_DIR
    while os.path.dirname(probe) != probe:
        if os.path.basename(probe) == "custom_nodes":
            return os.path.dirname(probe)
        probe = os.path.dirname(probe)
    return os.path.dirname(os.path.dirname(TOOLKIT_DIR))


def _user_directory():
    """ComfyUI 当前用户目录：--user-directory 由 ComfyUI 写进 folder_paths。

    拿不到时退回 user/default（默认实例行为不变，历史数据位置不变）。
    """
    try:
        import folder_paths  # noqa: PLC0415  ComfyUI 运行时才有

        fn = getattr(folder_paths, "get_user_directory", None)
        if callable(fn):
            path = fn()
            if path:
                return os.path.abspath(path)
    except Exception:  # noqa: BLE001  探测失败绝不能影响加载
        pass
    return os.path.join(_comfy_root(), "user", "default")


def _data_root():
    """数据根优先级：环境变量 > ComfyUI 当前用户目录 > user/default。

    2026-11-30 修复：原来写死 user/default，隔离实例（--user-directory）
    启动时会覆写主实例的 load_status.json。现在跟随 ComfyUI 的用户目录，
    每个实例各写各的，互不干扰；默认实例路径与旧版完全一致，数据不迁移、不丢失。
    """
    env = os.environ.get(DATA_ROOT_ENV)
    if env:
        return os.path.abspath(env)
    return os.path.join(_user_directory(), "ComfyUI-Toolkit-Buchi-Data")


# --------------------------------------------------------------------------- manifest
def _read_manifest():
    try:
        with open(MANIFEST_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or not isinstance(data.get("plugins"), list):
            raise ValueError("plugins 字段缺失或不是数组")
        return data
    except FileNotFoundError:
        print("[%s] 没找到 manifest.json，退回按目录扫描加载" % TOOLKIT_TAG)
        return {}
    except Exception as e:  # noqa: BLE001
        print("[%s] manifest.json 读取失败（%s），退回按目录扫描加载" % (TOOLKIT_TAG, e))
        return {}


def _discover_dirs():
    """扫描二级插件目录（有 __init__.py 的才算）。"""
    out = []
    try:
        entries = sorted(os.listdir(TOOLKIT_DIR))
    except OSError:
        return out
    for name in entries:
        if name.startswith(".") or name.startswith("_") or name == "__pycache__":
            continue
        path = os.path.join(TOOLKIT_DIR, name)
        if os.path.isdir(path) and os.path.isfile(os.path.join(path, "__init__.py")):
            out.append((name, path))
    return out


def _entries():
    """返回待加载插件条目（manifest 优先，磁盘上多出来的目录也补上并标记）。"""
    manifest = _read_manifest()
    dirs = dict(_discover_dirs())
    entries = []
    covered = set()

    for item in manifest.get("plugins", []) or []:
        pid = (item.get("id") or "").strip()
        directory = item.get("directory") or item.get("dir") or ""
        if not pid or not directory:
            print("[%s] manifest 有条目缺 id 或 directory，已跳过：%r" % (TOOLKIT_TAG, item))
            continue
        path = os.path.join(TOOLKIT_DIR, directory)
        covered.add(directory)
        entries.append({
            "id": pid,
            "name": item.get("name") or pid,
            "directory": directory,
            "path": path,
            "entrypoint": item.get("entrypoint") or "__init__.py",
            "web_key": (item.get("web") or {}).get("key") or pid,
            "web_declared": (item.get("web") or {}).get("directory"),
            "data": item.get("data") or {},
            "enabled": item.get("enabled", True) is not False,
            "dependencies": item.get("dependencies") or [],
            "nodes_declared": item.get("nodes") or [],
            "from_manifest": True,
        })

    for name, path in _discover_dirs():
        if name in covered:
            continue
        print("[%s] %s 不在 manifest.json 里，按未登记插件加载（建议补进 manifest）" % (TOOLKIT_TAG, name))
        entries.append({
            "id": name,
            "name": name,
            "directory": name,
            "path": path,
            "entrypoint": "__init__.py",
            "web_key": name,
            "web_declared": None,
            "data": {},
            "enabled": True,
            "dependencies": [],
            "nodes_declared": [],
            "from_manifest": False,
        })

    # 依赖排序（被依赖的先加载）；有环则保持原序
    ordered, seen = [], set()

    def visit(e, stack):
        if e["id"] in seen:
            return
        if e["id"] in stack:
            print("[%s] 插件依赖成环：%s，按现有顺序加载" % (TOOLKIT_TAG, "→".join(stack + [e["id"]])))
            return
        for dep in e["dependencies"]:
            for other in entries:
                if other["id"] == dep:
                    visit(other, stack + [e["id"]])
        if e["id"] not in seen:
            seen.add(e["id"])
            ordered.append(e)

    for e in entries:
        visit(e, [])
    return ordered


# --------------------------------------------------------------------------- 校验
def _validate(entry):
    """结构校验，返回问题列表（空 = 通过）。"""
    problems = []
    if not os.path.isdir(entry["path"]):
        problems.append("目录不存在：%s" % entry["directory"])
        return problems
    entry_py = os.path.join(entry["path"], entry["entrypoint"])
    if not os.path.isfile(entry_py):
        problems.append("入口文件不存在：%s" % entry["entrypoint"])
    if not os.path.isfile(os.path.join(entry["path"], "__init__.py")):
        problems.append("缺少 __init__.py，无法作为包加载")
    web_decl = entry.get("web_declared")
    if web_decl and not os.path.isdir(os.path.join(entry["path"], web_decl)):
        problems.append("前端目录不存在：%s" % web_decl)
    # 声明了节点但源码里没注册，等加载完再核（见 _check_declared_nodes）
    return problems


def _check_declared_nodes(entry, registered):
    declared = [n.get("type") for n in entry["nodes_declared"] if n.get("type")]
    miss = [t for t in declared if t not in registered]
    extra = [t for t in registered if t not in declared]
    return miss, extra


# --------------------------------------------------------------------------- 数据迁移
def _default_user_directory():
    """ComfyUI 默认用户目录（不带 --user-directory 时的位置）。

    注意版本差异：`folder_paths.user_directory` 在部分版本里是 `<ComfyUI>/user`，
    另一些版本是 `<ComfyUI>/user/default`。两个都算默认，判隔离时都要放行。
    """
    return os.path.join(_comfy_root(), "user")


def _is_isolated_run():
    """本次是不是隔离/非默认实例。

    两个判据任一成立即算隔离：
      1. 启动前用户显式设了 BUCHI_TOOLKIT_DATA_ROOT；
      2. 当前用户目录既不是 <ComfyUI>/user，也不是 <ComfyUI>/user/default。
    隔离实例默认**不自动迁移**，避免把主实例（如 8188）的用户数据复制进来。
    """
    if _EXTERNAL_DATA_ROOT:
        return True
    try:
        active = os.path.normcase(os.path.abspath(_user_directory()))
        base = os.path.normcase(os.path.abspath(_default_user_directory()))
        if active in (base, os.path.join(base, "default")):
            return False
        return True
    except Exception:  # noqa: BLE001
        return False


def _migrate_allowed():
    """是否允许自动迁移：默认实例允许；隔离实例要显式打开开关。"""
    flag = (os.environ.get(ALLOW_MIGRATE_ENV) or "").strip().lower()
    if flag in ("1", "true", "yes", "on"):
        return True
    return not _is_isolated_run()


def _resolve_migrate_src(src):
    """把 manifest 里的迁移源解析成绝对路径，并标注它是哪一类来源。

    返回 (abs_path, kind)，kind：
      · "user"        —— 落在当前实例的用户目录树里（安全）
      · "root"        —— 相对 ComfyUI 根目录
      · "absolute"    —— 绝对路径
    `user/<用户名>/...` 会按当前活跃用户目录重定位：默认实例解析结果与旧版一致，
    隔离实例（--user-directory）则落到自己的用户目录里，不会读到主实例。
    """
    raw = (src or "").replace("\\", "/").strip()
    if not raw:
        return "", "root"
    if os.path.isabs(raw):
        return os.path.abspath(raw), "absolute"
    parts = [p for p in raw.split("/") if p and p != "."]
    if parts and parts[0].lower() == "user":
        active = _user_directory()
        rest = parts[1:]
        # 用户在 --user-directory 里已经带了 default 层时避免重复叠一层
        if rest and os.path.normcase(rest[0]) == os.path.normcase(os.path.basename(active)):
            rest = rest[1:]
        return os.path.abspath(os.path.join(active, *rest)), "user"
    return os.path.abspath(os.path.join(_comfy_root(), *parts)), "root"


def _under(path, parent):
    try:
        p = os.path.normcase(os.path.abspath(path))
        q = os.path.normcase(os.path.abspath(parent))
        return os.path.commonpath([p, q]) == q
    except Exception:  # noqa: BLE001
        return False


def _src_is_foreign(src_abs, kind):
    """源路径是否落在别的实例用户目录里（跨实例读取必须挡住）。

    判据：路径在 <ComfyUI>/user 树里，却不在当前实例的用户目录下。
    典型场景：隔离实例（--user-directory 指向别处）遇到写死 user/default 的迁移源。
    """
    users_root = os.path.join(_comfy_root(), "user")
    if _under(src_abs, users_root) and not _under(src_abs, _user_directory()):
        return True
    return False


def _db_quick_check(path):
    """复制过来的 sqlite 库能不能用。返回 (ok, detail)。"""
    try:
        import sqlite3  # noqa: PLC0415

        con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True)
        try:
            row = con.execute("PRAGMA quick_check").fetchone()
            detail = str(row[0]) if row else "no result"
            return detail.lower() == "ok", detail
        finally:
            con.close()
    except Exception as e:  # noqa: BLE001
        return False, str(e)


def _ensure_plugin_data(entry):
    """建数据目录；首次运行把老位置的数据复制过来（不覆盖、不删源）。"""
    spec = entry.get("data") or {}
    root_name = spec.get("root") or entry["id"]
    target = os.path.join(_data_root(), root_name)
    result = {
        "root": target, "created": False, "migrated": [], "skipped": [],
        "errors": [], "blocked": [], "disabled": False,
    }
    try:
        if not os.path.isdir(target):
            os.makedirs(target, exist_ok=True)
            result["created"] = True
    except Exception as e:  # noqa: BLE001
        result["errors"].append("创建数据目录失败：%s" % e)
        return result

    sources = spec.get("migrate_from") or []
    if sources and not _migrate_allowed():
        # 隔离实例：不读主实例数据。要看迁移效果请显式设置 BUCHI_TOOLKIT_ALLOW_MIGRATE=1
        result["disabled"] = True
        print("[%s] %s：隔离实例，跳过自动数据迁移（%s=1 可显式开启）"
              % (TOOLKIT_TAG, entry["id"], ALLOW_MIGRATE_ENV))
        return result

    for item in sources:
        # 两种写法：字符串 = 内容平铺到数据根；对象 = {"from": 源, "to": 目标子目录}
        if isinstance(item, dict):
            src = item.get("from") or ""
            sub = (item.get("to") or "").strip("/\\")
        else:
            src, sub = item, ""
        if not src:
            continue
        src_abs, kind = _resolve_migrate_src(src)
        if not src_abs:
            continue
        if _src_is_foreign(src_abs, kind):
            # 例：隔离实例里 manifest 写的 user/default/... 被解析到主实例目录
            result["blocked"].append(src_abs)
            print("[%s] %s：拒绝从其他实例的用户目录迁移数据（%s）"
                  % (TOOLKIT_TAG, entry["id"], src_abs))
            continue
        if not os.path.exists(src_abs):
            continue
        dst_base = os.path.join(target, sub) if sub else target
        try:
            if os.path.isfile(src_abs):
                os.makedirs(dst_base, exist_ok=True)
                dst = os.path.join(dst_base, os.path.basename(src_abs))
                if os.path.exists(dst):
                    result["skipped"].append(dst)
                    continue
                _copy_one(src_abs, dst, result)
                continue
            for dirpath, dirnames, filenames in os.walk(src_abs):
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                rel = os.path.relpath(dirpath, src_abs)
                dst_dir = dst_base if rel == "." else os.path.join(dst_base, rel)
                os.makedirs(dst_dir, exist_ok=True)
                for fn in filenames:
                    if fn.startswith("."):
                        continue
                    dst = os.path.join(dst_dir, fn)
                    if os.path.exists(dst):
                        result["skipped"].append(dst)
                        continue
                    _copy_one(os.path.join(dirpath, fn), dst, result)
        except Exception as e:  # noqa: BLE001
            result["errors"].append("%s → %s 失败：%s" % (src_abs, dst_base, e))
    return result


def _copy_one(src, dst, result):
    """复制单个文件。

    .db 特殊处理：连 -wal/-shm 一起复制（WAL 库正在被另一个实例使用时，
    只拷主库会得到半截状态），复制完做 quick_check，不合格就删掉副本并报错，
    绝不让一个坏库留在新数据目录里。
    """
    base = os.path.basename(src)
    is_db = base.lower().endswith(".db")
    if is_db:
        for suffix in ("-wal", "-shm"):
            side = src + suffix
            if os.path.isfile(side):
                try:
                    shutil.copy2(side, dst + suffix)
                except Exception as e:  # noqa: BLE001
                    result["errors"].append("复制 %s 失败：%s" % (side, e))
    shutil.copy2(src, dst)
    if is_db:
        ok, detail = _db_quick_check(dst)
        if not ok:
            for p in (dst, dst + "-wal", dst + "-shm"):
                try:
                    if os.path.exists(p):
                        os.remove(p)
                except Exception:  # noqa: BLE001
                    pass
            result["errors"].append("迁移的数据库未通过完整性检查，已丢弃：%s（%s）" % (base, detail))
            return
    result["migrated"].append(dst)


# --------------------------------------------------------------------------- 加载
def _load_plugin(entry):
    """把插件目录当独立包导入（带 __path__，插件内部相对导入照常工作）。"""
    module_name = "%s__%s" % (TOOLKIT_TAG, entry["id"])
    cached = sys.modules.get(module_name)
    if cached is not None and getattr(cached, "__toolkit_ready__", False):
        return cached

    spec = importlib.util.spec_from_file_location(
        module_name,
        os.path.join(entry["path"], entry["entrypoint"]),
        submodule_search_locations=[entry["path"]],
    )
    if spec is None or spec.loader is None:
        raise ImportError("无法为 %s 建立模块规格" % entry["directory"])

    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    # 插件入口读这个属性拿自己的数据目录（不依赖目录名、不依赖层数）
    module.BUCHI_DATA_DIR = os.path.join(_data_root(), (entry.get("data") or {}).get("root") or entry["id"])
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(module_name, None)
        raise
    module.__toolkit_ready__ = True
    return module


def _register_web_dir(entry, module):
    """注册前端扩展目录，键名固定用英文 ID。"""
    web = getattr(module, "WEB_DIRECTORY", None) or entry.get("web_declared")
    if not web:
        return None, "插件未声明 WEB_DIRECTORY"
    web_dir = os.path.abspath(os.path.join(entry["path"], web))
    if not os.path.isdir(web_dir):
        return None, "前端目录不存在：%s" % web_dir
    comfy_nodes = sys.modules.get("nodes")
    if comfy_nodes is None or not hasattr(comfy_nodes, "EXTENSION_WEB_DIRS"):
        return None, "拿不到 ComfyUI 的 EXTENSION_WEB_DIRS"
    key = entry["web_key"]
    existing = comfy_nodes.EXTENSION_WEB_DIRS.get(key)
    if existing and os.path.abspath(existing) != web_dir:
        return None, "前端键名冲突：%s 已被 %s 占用" % (key, existing)
    comfy_nodes.EXTENSION_WEB_DIRS[key] = web_dir
    return key, ""


def _register_nodes(entry, module):
    """合并节点类与显示名，冲突时保留先到者并记录。"""
    classes = getattr(module, "NODE_CLASS_MAPPINGS", None) or {}
    display = getattr(module, "NODE_DISPLAY_NAME_MAPPINGS", None) or {}
    registered, conflicts = [], []

    for node_name, node_cls in classes.items():
        if node_name in NODE_CLASS_MAPPINGS and NODE_CLASS_MAPPINGS[node_name] is not node_cls:
            conflicts.append(node_name)
            continue
        NODE_CLASS_MAPPINGS[node_name] = node_cls
        registered.append(node_name)
        try:
            node_cls.RELATIVE_PYTHON_MODULE = "custom_nodes.%s" % entry["id"]
        except Exception:  # noqa: BLE001  个别节点类不允许写属性
            pass
    for node_name, label in display.items():
        NODE_DISPLAY_NAME_MAPPINGS.setdefault(node_name, label)
    return registered, conflicts


# --------------------------------------------------------------------------- 落盘
def _write_status():
    STATUS["finished_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    paths = [os.path.join(_data_root(), "load_status.json")]
    for p in paths:
        try:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            tmp = p + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(STATUS, f, ensure_ascii=False, indent=2)
            os.replace(tmp, p)
        except Exception as e:  # noqa: BLE001  写状态失败绝不能影响加载
            print("[%s] 写 load_status.json 失败（不影响使用）：%s" % (TOOLKIT_TAG, e))


# --------------------------------------------------------------------------- 主流程
def _boot():
    STATUS["started_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    data_root = _data_root()
    STATUS["data_root"] = data_root
    # 先设环境变量，插件在 import 期就能读到
    os.environ[DATA_ROOT_ENV] = data_root

    for entry in _entries():
        rec = {
            "id": entry["id"],
            "name": entry["name"],
            "directory": entry["directory"],
            "entrypoint": entry["entrypoint"],
            "enabled": entry["enabled"],
            "status": "pending",
            "nodes": [],
            "web_key": None,
            "data_dir": None,
            "migrated_files": 0,
            "errors": [],
            "from_manifest": entry["from_manifest"],
        }
        STATUS["plugins"].append(rec)

        if not entry["enabled"]:
            rec["status"] = "disabled"
            print("[%s] %s 在 manifest 里被禁用，跳过加载" % (TOOLKIT_TAG, entry["directory"]))
            continue

        problems = _validate(entry)
        if problems:
            rec["status"] = "invalid"
            rec["errors"].extend(problems)
            FAILED[entry["id"]] = "；".join(problems)
            print("[%s] %s 结构校验未通过：%s" % (TOOLKIT_TAG, entry["directory"], "；".join(problems)))
            continue

        try:
            data_info = _ensure_plugin_data(entry)
            rec["data_dir"] = data_info["root"]
            rec["migrated_files"] = len(data_info["migrated"])
            rec["migration_disabled"] = bool(data_info.get("disabled"))
            rec["migration_blocked"] = list(data_info.get("blocked") or [])
            rec["errors"].extend(data_info["errors"])
            if data_info["migrated"]:
                print("[%s] %s 首次迁移用户数据 %d 个文件 → %s"
                      % (TOOLKIT_TAG, entry["directory"], len(data_info["migrated"]), data_info["root"]))
            for err in data_info["errors"]:
                if "完整性检查" in err:
                    print("[%s] %s 迁移告警：%s" % (TOOLKIT_TAG, entry["directory"], err))

            module = _load_plugin(entry)
            registered, conflicts = _register_nodes(entry, module)
            web_key, web_err = _register_web_dir(entry, module)

            rec["nodes"] = registered
            rec["web_key"] = web_key
            if web_err:
                rec["errors"].append(web_err)
            if conflicts:
                rec["errors"].append("节点类型冲突（已保留先注册的）：%s" % "、".join(conflicts))

            miss, extra = _check_declared_nodes(entry, registered)
            if entry["from_manifest"] and miss:
                rec["errors"].append("manifest 声明但实际没注册：%s" % "、".join(miss))
            if extra:
                rec["errors"].append("实际注册但 manifest 未声明：%s" % "、".join(extra))

            LOADED[entry["directory"]] = {"nodes": len(registered), "web": web_key, "id": entry["id"]}
            rec["status"] = "ok" if not conflicts else "ok_with_conflict"
            if not registered and not web_key:
                print("[%s] %s 已导入，但没有注册节点也没有前端目录" % (TOOLKIT_TAG, entry["directory"]))
        except Exception as e:  # noqa: BLE001  一个插件坏掉不拖累其它插件
            rec["status"] = "failed"
            rec["errors"].append("导入异常：%s" % e)
            FAILED[entry["id"]] = str(e)
            print("[%s] 插件 %s（%s）加载失败：%s" % (TOOLKIT_TAG, entry["directory"], entry["id"], e))
            traceback.print_exc()

    total_nodes = len(NODE_CLASS_MAPPINGS)
    ok = [r for r in STATUS["plugins"] if r["status"].startswith("ok")]
    if total_nodes or ok:
        print("[%s] 已加载 %d 个插件 / %d 个节点：%s"
              % (TOOLKIT_TAG, len(ok), total_nodes, "、".join(r["directory"] for r in ok)))
    bad = [r for r in STATUS["plugins"] if not r["status"].startswith("ok") and r["status"] != "disabled"]
    if bad:
        print("[%s] 以下插件未正常加载：%s"
              % (TOOLKIT_TAG, "、".join("%s(%s)" % (r["directory"], r["status"]) for r in bad)))
    print("[%s] 用户数据根：%s" % (TOOLKIT_TAG, data_root))
    print("[%s] 作者：Buchi / 不吃谢谢 | 官方仓库：https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi | 个人免费/非商业使用，禁止倒卖与未授权商用" % TOOLKIT_TAG)
    _write_status()


_boot()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "LOADED", "FAILED", "STATUS"]

