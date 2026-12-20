# -*- coding: utf-8 -*-
"""
plugins.py
==========
第三方节点 / 插件包依赖检测，以及“缺失节点有没有替代方案”的分析。

为什么单独一个模块
------------------
模型检测问的是“文件在不在”，插件检测问的是“这个节点类型出自哪个包、装没装、能不能换”。
两者共用 ComfyUI 的注册表，但判据完全不同，混在 node_registry 里会越写越乱。

三条判据都只用事实，不靠名字猜（需求明确禁止猜）：
  1. 已安装节点 → 所属包：`nodes.NODE_CLASS_MAPPINGS[type].__module__` 的源文件路径，
     落在 custom_nodes/<包名>/ 下就是那个包；不在 custom_nodes 下就是 ComfyUI 官方节点。
  2. 未安装节点 → 归属：静态扫 custom_nodes 下每个包的源码里 NODE_CLASS_MAPPINGS 的键。
     扫不到就标 unknown，绝不按名字相似度瞎归。
  3. 替代分析 → 用接口指纹比：工作流节点 JSON 里本来就写着 inputs[].type / outputs[].type，
     这就是该节点对外的输入输出契约；拿它去比已安装节点的 INPUT_TYPES/RETURN_TYPES。
     只比接口，不比名字，也不推断内部实现是否等价（那部分写进 limitations）。

本模块只读：不改工作流、不装插件、不动文件。
"""

from __future__ import annotations

import os
import re
import sys
import time
from typing import Any

from . import logger as logmod
from .config_manager import comfy_base_dir

# 缓存：注册表快照与静态包扫描都比较贵，但装机不变时就该复用
_CACHE_TTL = 30.0
_cache: dict[str, Any] = {"at": 0.0, "installed": None, "packages": None}

# 官方包的路径特征：这些前缀下的节点算 ComfyUI 自带
_OFFICIAL_HINTS = ("comfy_extras", "comfy_api_nodes", "comfy_api", "nodes.py", "comfy" + os.sep)

# 这些目录名不是插件包（注意：web / js 不能排除，前端节点注册就在里面）
_SKIP_DIRS = {"__pycache__", "node_modules", ".git", "docs", "tests", "dist", "build"}

# NODE_CLASS_MAPPINGS 里取键：匹配 "Xxx": 或 'Xxx':  （允许 update({...}) 形式）
# 键不限定 ASCII——不少中文包直接拿中文当节点名（如 "Minimax H3 图像高清修复 分块"）。
_KEY_RE = re.compile(r"""["']([^"'\r\n]{2,90}?)["']\s*:""")
_MAPPING_MARK = re.compile(r"NODE_CLASS_MAPPINGS\s*(?:=|\+=|\.update\s*\()")

# 纯前端节点：它们不注册到 Python 的 NODE_CLASS_MAPPINGS，工作流里却有。
# 这类绝不能报“缺插件”，否则 rgthree 的分组节点、注释节点全成假缺失。
_FRONTEND_KNOWN = {
    "Note", "MarkdownNote", "Reroute", "PrimitiveNode", "Primitive",
    "Fast Groups Bypasser (rgthree)", "Fast Groups Muter (rgthree)",
    "Label (rgthree)", "Bookmark (rgthree)", "Image Feed (rgthree)",
}
_JS_MARKS = [
    re.compile(r"""registerNodeType\(\s*["']([^"']{2,90})["']"""),
    re.compile(r"""nodeType\s*[:=]\s*["']([^"']{2,90})["']"""),
    re.compile(r"""comfyClass\s*=\s*["']([^"']{2,90})["']"""),
    re.compile(r"""nodeData\.name\s*=\s*["']([^"']{2,90})["']"""),
    # 不少中文包用 XxxNode.type = "节点名" 的方式注册前端节点
    re.compile(r"""[A-Za-z_$][\w$]*Node\.type\s*=\s*["']([^"']{2,90})["']"""),
]


def _norm_name(name: str) -> str:
    """工作流名归一：去掉路径前缀、.json、首尾空白，忽略大小写。只用于“是不是自己”的比较。"""
    s = str(name or "").strip().replace("\\", "/")
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    if s.lower().endswith(".json"):
        s = s[:-5]
    return s.strip().lower()


def custom_nodes_dir() -> str:
    return os.path.join(comfy_base_dir(), "custom_nodes")


def clear_cache() -> None:
    _cache["at"] = 0.0
    _cache["installed"] = None
    _cache["packages"] = None


# ---------------------------------------------------------------- 已安装节点
def _module_file(cls: Any) -> str:
    mod_name = getattr(cls, "__module__", "") or ""
    mod = sys.modules.get(mod_name)
    f = getattr(mod, "__file__", None)
    return str(f or "")


def _pkg_from_file(path: str) -> tuple[str, str]:
    """源文件路径 → (包名, 归属类型)。归属类型：official / custom / third_party / unknown。"""
    if not path:
        return "", "unknown"
    ap = os.path.abspath(path)
    cn = os.path.abspath(custom_nodes_dir())
    try:
        if os.path.commonpath([ap, cn]) == cn:
            rel = os.path.relpath(ap, cn)
            parts = rel.split(os.sep)
            first = parts[0] if parts else ""
            # custom_nodes/<包名>/... 才算包；直接放在 custom_nodes 根下的散装 py 归“散装节点”
            if len(parts) > 1 and first and not first.endswith(".py"):
                return first, "custom"
            return "", "custom"
    except Exception:  # noqa: BLE001
        pass
    low = ap.lower()
    if any(h.lower() in low for h in _OFFICIAL_HINTS):
        return "ComfyUI 官方", "official"
    if "site-packages" in low or "lib" + os.sep in low:
        return "", "third_party"
    return "", "unknown"


def installed_node_map(fresh: bool = False) -> dict[str, dict[str, Any]]:
    """{node_type: {pkg, kind, file}}。只读 ComfyUI 运行中的注册表。"""
    now = time.time()
    if not fresh and _cache["installed"] is not None and now - _cache["at"] < _CACHE_TTL:
        return _cache["installed"]
    out: dict[str, dict[str, Any]] = {}
    try:
        import nodes as comfy_nodes  # noqa: PLC0415

        mapping = getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {}) or {}
        for ntype, cls in mapping.items():
            f = _module_file(cls)
            pkg, kind = _pkg_from_file(f)
            out[str(ntype)] = {"pkg": pkg, "kind": kind, "file": f}
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"读取节点注册表失败: {e}")
    _cache["installed"] = out
    _cache["at"] = now
    return out


# ---------------------------------------------------------------- 静态包扫描
def _read_text(path: str, limit: int = 400_000) -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            return f.read(limit)
    except Exception:  # noqa: BLE001
        return ""


def _node_keys_in_source(text: str) -> set[str]:
    """从源码文本里抠出 NODE_CLASS_MAPPINGS 的键（不执行代码）。"""
    keys: set[str] = set()
    for mk in _MAPPING_MARK.finditer(text):
        seg = text[mk.end(): mk.end() + 40_000]
        # 遇到下一个顶层定义就收手，避免把后面无关的字典键也算进来
        stop = re.search(r"\n(?:NODE_DISPLAY_NAME_MAPPINGS|class |def |[A-Z_]{4,}\s*=)", seg)
        if stop:
            seg = seg[: stop.start()]
        for k in _KEY_RE.finditer(seg):
            v = k.group(1).strip()
            if 2 <= len(v) <= 90:
                keys.add(v)
    return keys


def _js_node_names(text: str) -> set[str]:
    """从 js 源码里抓前端注册的节点名（这类节点没有 Python 后端）。"""
    out: set[str] = set()
    for rx in _JS_MARKS:
        for m in rx.finditer(text):
            v = m.group(1).strip()
            if 2 <= len(v) <= 90:
                out.add(v)
    return out


def scan_packages(fresh: bool = False) -> list[dict[str, Any]]:
    """扫 custom_nodes 下每个包，返回 [{pkg, path, enabled, nodes:set, has_init, files}]。

    nodes 是静态抓到的节点类型名，用于回答“这个没装的节点到底属于哪个包”。
    """
    now = time.time()
    if not fresh and _cache["packages"] is not None and now - _cache["at"] < _CACHE_TTL:
        return _cache["packages"]
    root = custom_nodes_dir()
    out: list[dict[str, Any]] = []
    try:
        entries = sorted(os.scandir(root), key=lambda e: e.name.lower())
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"无法列出 custom_nodes: {e}")
        entries = []
    for e in entries:
        try:
            if not e.is_dir():
                continue
        except OSError:
            continue
        name = e.name
        if name in _SKIP_DIRS or name.startswith("."):
            continue
        disabled = name.endswith(".disabled")
        pkg = name[: -len(".disabled")] if disabled else name
        nodes: set[str] = set()
        js_nodes: set[str] = set()
        files = 0
        js_files = 0
        # 递归进子目录：很多包把节点放在 nodes/ 里（如 Goohaitools-comfyui/nodes/*.py），
        # 只读顶层 py 会漏掉整包节点，结果就是“归属未知”。
        try:
            for dirpath, dirnames, filenames in os.walk(e.path):
                depth = os.path.relpath(dirpath, e.path).count(os.sep)
                if depth >= 3:
                    dirnames[:] = []
                    continue
                dirnames[:] = [d for d in dirnames
                               if d not in _SKIP_DIRS and not d.startswith(".")]
                for f in filenames:
                    if f.endswith(".py"):
                        files += 1
                        if files > 300:
                            break
                        nodes |= _node_keys_in_source(_read_text(os.path.join(dirpath, f)))
                    elif f.endswith(".js"):
                        # 只抓前端节点名，用来解释“为什么工作流里有、Python 里没有”
                        js_files += 1
                        if js_files > 200:
                            continue
                        try:
                            if os.path.getsize(os.path.join(dirpath, f)) > 1_500_000:
                                continue
                        except OSError:
                            continue
                        js_nodes |= _js_node_names(_read_text(os.path.join(dirpath, f)))
                if files > 300:
                    break
        except Exception:  # noqa: BLE001
            pass
        out.append({
            "pkg": pkg,
            "path": e.path,
            "enabled": not disabled,
            "has_init": os.path.isfile(os.path.join(e.path, "__init__.py")),
            "py_files": files,
            "nodes": nodes,
            "js_nodes": js_nodes,
        })
    _cache["packages"] = out
    return out


def package_of_node(node_type: str, installed: dict | None = None,
                    packages: list[dict] | None = None) -> dict[str, Any]:
    """这个节点类型出自哪个包。四级判据：运行时注册表 → 静态 py → 静态 js（纯前端）→ 未知。"""
    installed = installed if installed is not None else installed_node_map()
    hit = installed.get(node_type)
    if hit:
        return {"pkg": hit["pkg"], "kind": hit["kind"], "source": "runtime"}

    packages = packages if packages is not None else scan_packages()
    found = [p for p in packages if node_type in p["nodes"]]
    if len(found) == 1:
        return {"pkg": found[0]["pkg"], "kind": "custom",
                "source": "static", "enabled": found[0]["enabled"]}
    if len(found) > 1:
        # 多个包都声明了同名节点 → ComfyUI 会以后加载的为准，这里不猜，交给人看
        return {"pkg": "", "kind": "ambiguous", "source": "static",
                "candidates": [p["pkg"] for p in found]}

    # 纯前端节点：只在 js 里注册，没有 Python 后端。这不是“缺插件”。
    if node_type in _FRONTEND_KNOWN:
        return {"pkg": "", "kind": "frontend", "source": "known"}
    js_hit = [p for p in packages if node_type in (p.get("js_nodes") or set())]
    if len(js_hit) >= 1:
        p = js_hit[0]
        return {"pkg": p["pkg"], "kind": "frontend", "source": "js",
                "enabled": p["enabled"], "candidates": [x["pkg"] for x in js_hit]}
    return {"pkg": "", "kind": "unknown", "source": "none"}


# ---------------------------------------------------------------- 接口指纹
def _spec_kind(spec: Any) -> str:
    """INPUT_TYPES 里一个输入声明 → 类型标签（COMBO 统一成 COMBO）。"""
    if not isinstance(spec, (list, tuple)) or not spec:
        return ""
    t = spec[0]
    if isinstance(t, list):
        return "COMBO"
    if isinstance(t, str):
        return "COMBO" if t == "COMBO" else t
    if hasattr(t, "options"):
        return "COMBO"
    return str(t)


def _cls_interface(cls: Any) -> dict[str, Any] | None:
    """已安装节点 → {req, opt, outs}；读不到返回 None。

    required / optional 必须分开：只有 required 多出来的输入才真的要求改连线，
    optional 多出来不影响直接替换。
    """
    try:
        it = cls.INPUT_TYPES() or {}
        req: list[str] = []
        opt: list[str] = []
        for _name, spec in (it.get("required") or {}).items():
            k = _spec_kind(spec)
            if k:
                req.append(k)
        for _name, spec in (it.get("optional") or {}).items():
            k = _spec_kind(spec)
            if k:
                opt.append(k)
        outs = [str(x) for x in (getattr(cls, "RETURN_TYPES", ()) or ())]
        return {"req": req, "opt": opt, "outs": outs}
    except Exception:  # noqa: BLE001
        return None


def workflow_node_interface(nd: dict) -> dict[str, Any]:
    """从工作流节点 JSON 读出它的接口契约（这就是“这个节点要什么/给什么”的事实）。

    新版前端把控件也塞进 inputs（widget 形式），这类不算真实连线类型，跳过。
    """
    ins: list[str] = []
    for i in nd.get("inputs") or []:
        if not isinstance(i, dict):
            continue
        if i.get("widget"):
            continue
        t = i.get("type")
        if isinstance(t, str) and t and t != "*":
            ins.append(t)
        elif isinstance(t, list) and t:
            ins.append("COMBO")
    outs = []
    for o in nd.get("outputs") or []:
        if not isinstance(o, dict):
            continue
        t = o.get("type")
        if isinstance(t, str) and t and t != "*":
            outs.append(t)
    return {"ins": ins, "outs": outs}


def _put_index(fresh: bool = False) -> dict[str, list[dict[str, Any]]]:
    """按“第一个输出类型”给已安装节点建索引（只读 RETURN_TYPES，不调 INPUT_TYPES）。"""
    now = time.time()
    key = "puts_" + str(int(now // _CACHE_TTL))
    if not fresh and _cache.get(key) is not None:
        return _cache[key]
    idx: dict[str, list[dict[str, Any]]] = {}
    try:
        import nodes as comfy_nodes  # noqa: PLC0415

        for ntype, cls in (getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {}) or {}).items():
            try:
                outs = [str(x) for x in (getattr(cls, "RETURN_TYPES", ()) or ())]
            except Exception:  # noqa: BLE001
                continue
            for t in set(outs):
                idx.setdefault(t, []).append({"type": str(ntype), "cls": cls, "outs": outs})
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"建立输出类型索引失败: {e}")
    _cache[key] = idx
    return idx


def _grade(want: dict, got: dict) -> tuple[str, list[str], list[str]]:
    """比接口，返回 (级别, 候选缺的输入, 候选多出的必填输入)。

    只看契约，不看名字。按“类型+个数”比，不按集合比——
    ImageBatch 要两个 IMAGE、幽灵节点只要一个，那是不能直接替换的。
    """
    from collections import Counter  # noqa: PLC0415

    w_out, g_out = want.get("outs") or [], got.get("outs") or []
    if not w_out or not g_out:
        return "none", [], []
    if w_out != g_out:
        # 输出序列不一致 → ComfyUI 的连线是按顺序对位的，不能算等价
        return "none", [], []
    w = Counter(want.get("ins") or [])
    g_req = Counter(got.get("req") or [])
    g_opt = Counter(got.get("opt") or [])
    lack = w - (g_req + g_opt)      # 这个节点的输入，候选没有
    extra = g_req - w               # 候选多出来的必填输入
    if not lack and not extra:
        return "full", [], []
    return "partial", sorted(lack.elements()), sorted(extra.elements())


def suggest_alternatives(node_type: str, iface: dict, limit: int = 3) -> dict[str, Any]:
    """给一个“本机没有的节点”找替代。只用接口指纹算，不猜名字。"""
    want_outs = iface.get("outs") or []
    if not want_outs:
        return {"level": "unknown", "candidates": [],
                "reason": "工作流里没有记录这个节点的输出类型，无法比对接口"}
    idx = _put_index()
    pool: list[dict[str, Any]] = []
    seen: set[str] = set()
    for t in set(want_outs):
        for cand in idx.get(t, []):
            if cand["type"] in seen or cand["type"] == node_type:
                continue
            seen.add(cand["type"])
            pool.append(cand)
    if not pool:
        return {"level": "none", "candidates": [], "reason": "本机没有任何节点的输出类型与之匹配"}

    scored: list[tuple[int, dict]] = []
    for cand in pool[:80]:          # 命中池可能很大，但只对前若干做 INPUT_TYPES（有副作用的东西少调）
        got = _cls_interface(cand["cls"])
        if not got:
            continue
        level, lack, extra = _grade(iface, got)
        if level == "none":
            continue
        # 输出节点（预览/保存）接口可能对得上，但它不能往下游接，排在后面
        is_output_node = bool(getattr(cand["cls"], "OUTPUT_NODE", False))
        rank = (0 if level == "full" else 10) + (2 if is_output_node else 0)
        scored.append((rank, {"type": cand["type"], "level": level,
                              "output_node": is_output_node,
                              "missing_inputs": lack, "extra_inputs": extra}))
    scored.sort(key=lambda x: x[0])
    out = [s[1] for s in scored[:limit]]
    level = "none"
    if out:
        level = "full" if any(c["level"] == "full" for c in out) else "partial"
    return {"level": level, "candidates": out,
            "reason": "" if out else "输出类型匹配的节点里，没有一个的接口能对上"}


# ---------------------------------------------------------------- 汇总分析
def analyze(node_usage: dict[str, dict], limit_alts: int = 3,
            cross: dict[str, list[str]] | None = None,
            scope_name: str = "") -> dict[str, Any]:
    """把“多工作流用到的节点类型”汇总成插件依赖报告。

    node_usage: {node_type: {"title": str, "count": int, "workflows": [名],
                             "ins": [...], "outs": [...]}}
    cross: {node_type: [工作流名]} —— 跨工作流使用情况，用来回答
           “这个节点除了当前流，还有别的流在用吗”。None 表示没有跨库数据，
           此时退回用 node_usage 自带的 workflows（批量检测时它本身就是跨库的）。
    scope_name: 当前工作流名，统计“别的工作流”时要把它自己排除掉。
    """
    installed = installed_node_map()
    packages = scan_packages()
    cross_known = cross is not None
    # 画布没保存过时前端拿不到真实文件名，只能传占位名；这时无法把“自己”从别的流里摘出去，
    # 于是不猜，改成报总数（count_mode=total），由界面说明清楚。
    _pl = str(scope_name or "").strip().lower()
    scope_known = bool(_pl) and not (
        _pl.startswith("unsaved") or _pl.startswith("未保存")
        or _pl in ("当前工作流", "untitled", "未命名")
    )

    # 把自己排除掉：前端给的名字可能带路径前缀/扩展名/尾空格，和目录里的文件名不完全一致，
    # 所以除了按 scope_name 比，还按本节点记录里的 workflows（一定含自己）兜一层。
    def _skip(info: dict) -> set[str]:
        if not scope_known:
            return set()
        s = {_norm_name(scope_name)}
        s |= {_norm_name(str(w)) for w in (info.get("workflows") or []) if str(w)}
        return s

    nodes_out: list[dict[str, Any]] = []
    pkg_map: dict[str, dict[str, Any]] = {}
    for ntype, info in sorted(node_usage.items(), key=lambda kv: -kv[1].get("count", 0)):
        skip_names = _skip(info)
        own = package_of_node(ntype, installed, packages)
        is_installed = ntype in installed
        kind = own.get("kind") or "unknown"
        if is_installed:
            kind = own.get("kind") or "custom"
        # 纯前端节点：没有 Python 后端本来就不用装，绝不报“缺插件”
        frontend_only = (not is_installed) and kind == "frontend"
        # “还有谁在用”：跨库表优先；没有跨库表就用本节点的 workflows 列表
        src_list = (cross or {}).get(ntype)
        if src_list is None:
            src_list = info.get("workflows") or []
        others = sorted({str(w) for w in src_list
                         if str(w) and _norm_name(str(w)) not in skip_names})
        row = {
            "type": ntype,
            "title": info.get("title") or ntype,
            "count": int(info.get("count") or 0),
            "workflows": list(info.get("workflows") or []),
            "used_by": others,
            "other_count": len(others),
            "count_mode": "others" if scope_known else "total",
            "cross_known": cross_known,
            "installed": is_installed,
            "frontend_only": frontend_only,
            "pkg": own.get("pkg") or "",
            "kind": kind,                       # official | custom | third_party | frontend | unknown | ambiguous
            "pkg_source": own.get("source") or "",
            "pkg_candidates": own.get("candidates") or [],
            "pkg_enabled": own.get("enabled"),
            "alternatives": None,
        }
        if not is_installed and not frontend_only:
            iface = {"ins": info.get("ins") or [], "outs": info.get("outs") or []}
            row["alternatives"] = suggest_alternatives(ntype, iface, limit_alts)
        nodes_out.append(row)

        key = row["pkg"] if row["pkg"] else ("ComfyUI 官方" if kind == "official" else "（归属未知）")
        if kind == "official":
            key = "ComfyUI 官方"
        if frontend_only:
            key = "（纯前端节点，无需后端）"
        g = pkg_map.setdefault(key, {
            "pkg": key if kind not in ("official", "frontend") else "",
            "kind": "frontend" if frontend_only else (kind if kind != "official" else "official"),
            "installed": kind == "official" or any(
                p["pkg"] == row["pkg"] for p in packages) if row["pkg"] else (kind == "official"),
            "nodes": [], "node_rows": [], "missing_nodes": [], "workflows": set(), "uses": 0,
        })
        g["nodes"].append(ntype)
        g["node_rows"].append({
            "type": ntype,
            "title": row["title"],
            "installed": is_installed,
            "frontend_only": frontend_only,
            "kind": kind,
            "count": row["count"],
            "other_count": row["other_count"],
            "count_mode": row["count_mode"],
            "used_by": row["used_by"],
        })
        if not is_installed and not frontend_only:
            g["missing_nodes"].append(ntype)
        g["uses"] += int(info.get("count") or 0)
        for w in info.get("workflows") or []:
            g["workflows"].add(w)

    groups = []
    for g in pkg_map.values():
        g["workflows"] = sorted(g["workflows"])
        g["workflow_count"] = len(g["workflows"])
        g["nodes"].sort()
        g["missing_nodes"].sort()
        g["node_count"] = len(g["nodes"])
        g["missing_count"] = len(g["missing_nodes"])
        g["node_rows"].sort(key=lambda r: (-r["other_count"], r["type"]))
        g["shared_node_count"] = sum(1 for r in g["node_rows"] if r["other_count"])
        if g["pkg"]:
            g["installed"] = any(p["pkg"] == g["pkg"] for p in packages)
            g["disabled"] = any(p["pkg"] == g["pkg"] and not p["enabled"] for p in packages)
        else:
            g["disabled"] = False
        groups.append(g)
    groups.sort(key=lambda g: (0 if g["missing_count"] else 1,
                               -g.get("shared_node_count", 0),
                               -g["workflow_count"], g["pkg"] or "zzz"))

    missing_nodes = [n for n in nodes_out if not n["installed"] and not n.get("frontend_only")]
    frontend_nodes = [n for n in nodes_out if n.get("frontend_only")]
    alts = [n for n in missing_nodes if (n.get("alternatives") or {}).get("level") == "full"]
    partial = [n for n in missing_nodes if (n.get("alternatives") or {}).get("level") == "partial"]
    unknown_owner = [n for n in nodes_out
                     if n["kind"] in ("unknown", "ambiguous") and not n.get("frontend_only")]

    # 多工作流共同依赖：被 ≥2 个工作流用到的第三方包，才是“拆一个就全废”的那类
    shared = [g for g in groups if g["kind"] == "custom" and g["workflow_count"] >= 2]

    return {
        "ok": True,
        "generated_at": time.time(),
        "custom_nodes_dir": custom_nodes_dir(),
        "cross_known": cross_known,
        "scope_known": scope_known,
        "scope_name": scope_name,
        "counts": {
            "node_types": len(nodes_out),
            "installed": len(nodes_out) - len(missing_nodes) - len(frontend_nodes),
            "missing": len(missing_nodes),
            "frontend_only": len(frontend_nodes),
            "packages": len(groups),
            "missing_packages": len([g for g in groups if g["missing_count"]]),
            "unknown_owner": len(unknown_owner),
            "with_full_alt": len(alts),
            "with_partial_alt": len(partial),
            "shared_packages": len(shared),
        },
        "nodes": nodes_out,
        "groups": groups,
        "shared": [{"pkg": g["pkg"], "workflows": g["workflows"], "nodes": g["nodes"]} for g in shared],
        "limitations": [
            "替代只按输入输出接口契约比对，不验证内部实现是否等价，也不改写工作流。",
            "未安装节点的归属靠静态扫源码；扫不到就标“归属未知”，不按名字猜。",
            "同一个节点名被多个包声明时标“归属冲突”，由人来判断以哪个为准。",
            ("“别的流也在用”按已保存工作流的文件名统计；当前画布没保存就不会被算进去。"
             if cross_known else
             "没有拿到跨工作流数据，节点“是否被其它流使用”一栏不作结论。"),
        ],
    }


def environment_only() -> dict[str, Any]:
    """没跑批量检测时的兜底：只报本机装了什么，不杜撰依赖关系。"""
    installed = installed_node_map()
    packages = scan_packages()
    by_pkg: dict[str, int] = {}
    for _t, info in installed.items():
        key = info.get("pkg") or ("ComfyUI 官方" if info.get("kind") == "official" else "")
        if key:
            by_pkg[key] = by_pkg.get(key, 0) + 1
    pkgs = []
    for p in packages:
        pkgs.append({
            "pkg": p["pkg"], "path": p["path"], "enabled": p["enabled"],
            "installed_nodes": by_pkg.get(p["pkg"], 0),
            "declared_nodes": len(p["nodes"]),
        })
    pkgs.sort(key=lambda x: (-x["installed_nodes"], x["pkg"].lower()))
    return {
        "hint": "先跑一次「批量检测工作流」，才能统计每个插件被哪些工作流用到、缺哪个。",
        "custom_nodes_dir": custom_nodes_dir(),
        "env": {
            "installed_node_types": len(installed),
            "official_node_types": sum(1 for i in installed.values() if i.get("kind") == "official"),
            "packages": len(packages),
            "enabled_packages": sum(1 for p in pkgs if p["enabled"]),
            "declared_only": sum(1 for p in packages if not p["enabled"]),
        },
        "packages": pkgs[:200],
        "limitations": ["这份清单来自本机注册表与源码静态扫描，不代表任何工作流的实际依赖。"],
    }
