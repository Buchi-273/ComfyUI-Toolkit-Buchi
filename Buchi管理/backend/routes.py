# -*- coding: utf-8 -*-
"""
routes.py
=========
HTTP 接口层（挂在 ComfyUI 自己的 PromptServer 上，不开新端口）。

约定：
  · 所有耗时活儿（扫描、哈希、移动文件）都丢到线程里跑，绝不阻塞事件循环；
  · 任何异常都转成 {"ok": false, "error": "中文说明"}，前端永远拿得到可显示的东西；
  · 返回给前端的数据只包含界面需要的字段，不泄漏整张索引。
"""

import asyncio
import json
import os
from typing import Any

from aiohttp import web

from . import logger as logmod
from . import duplicates as dup
from . import matcher as m
from . import model_detector as md
from . import model_relocator as reloc
from . import node_registry as nr
from . import path_calibrator as cal
from . import plugins as pg
from . import rollback as rb
from . import scanner as sc
from . import transaction_manager as txm
from . import validator as vd
from . import workflow_lib as wlib
from . import workflow_writer as ww
from .config_manager import CONFIG
from .constants import (
    API_PREFIX,
    CATEGORY_LABELS,
    DISPLAY_NAME,
    PLUGIN_NAME,
    SCHEMA_VERSION,
)
from .indexer import INDEX

_registered = False
_last_error = ""


def _json(data: Any, status: int = 200) -> web.Response:
    return web.json_response(
        data, status=status,
        dumps=lambda o: json.dumps(o, ensure_ascii=False, default=str),
    )


async def _body(request: web.Request) -> dict:
    try:
        data = await request.json()
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _err(msg: str, **extra: Any) -> dict[str, Any]:
    out = {"ok": False, "error": msg}
    out.update(extra)
    return out


async def _run(fn, *args, **kwargs):
    return await asyncio.to_thread(fn, *args, **kwargs)


# ---------------------------------------------------------------- status
async def h_status(request: web.Request) -> web.Response:
    try:
        await _run(INDEX.init_db)
        stats = await _run(INDEX.stats)
        data = {
            "ok": True,
            "plugin": PLUGIN_NAME,
            "display_name": DISPLAY_NAME,
            "schema_version": SCHEMA_VERSION,
            "data_dir": CONFIG.data_dir,
            "comfy_base": os.path.dirname(CONFIG.data_dir) if CONFIG.data_dir else "",
            "db_path": CONFIG.db_path,
            "config": CONFIG.settings,
            "index": stats,
            "scan": sc.STATE.snapshot(),
            "scan_coverage": await _run(sc.coverage),
            "scan_roots": await _run(CONFIG.scan_roots_status),
            "categories": [
                {"name": c, "label": CATEGORY_LABELS.get(c, c), "roots": md.get_roots(c)}
                for c in sorted(md.category_roots().keys())
                if md.get_roots(c)
            ],
            "relocate_running": reloc.snapshot().get("running", False),
            "error": _last_error,
        }
        return _json(data)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"status 失败: {e}", e)
        return _json(_err(f"读取状态失败: {e}"), 500)


async def h_config(request: web.Request) -> web.Response:
    if request.method == "GET":
        return _json({"ok": True, "config": CONFIG.settings,
                      "scan_roots": await _run(CONFIG.scan_roots_status),
                      "scan_coverage": await _run(sc.coverage),
                      "data_dir": CONFIG.data_dir})
    patch = await _body(request)
    try:
        new = CONFIG.update(patch)
        return _json({"ok": True, "config": new,
                      "scan_roots": await _run(CONFIG.scan_roots_status)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(f"保存配置失败: {e}"), 500)


# ---------------------------------------------------------------- scan
async def h_scan(request: web.Request) -> web.Response:
    body = await _body(request)
    roots = body.get("roots")
    if roots is not None and not isinstance(roots, list):
        roots = None
    incremental = bool(body.get("incremental", True))
    await _run(INDEX.init_db)
    started = sc.start_scan_thread(roots=roots, incremental=incremental)
    return _json({"ok": started, "started": started,
                  "error": "" if started else "已有扫描在进行中",
                  "state": sc.STATE.snapshot()})


async def h_scan_status(request: web.Request) -> web.Response:
    return _json({"ok": True, "state": sc.STATE.snapshot(), "stats": INDEX.stats()})


async def h_scan_cancel(request: web.Request) -> web.Response:
    return _json({"ok": sc.cancel_scan()})


# ---------------------------------------------------------------- 重复模型
async def h_duplicates(request: web.Request) -> web.Response:
    """上一次重复检测的结果（没有就跑过的话返回空）。

    顺手补一件界面需要、但重复检测本身不该关心的事：这些文件被哪些工作流引用。
    有引用关系才能说清“建议保留哪一份”，否则删哪个都得靠猜。
    """
    try:
        res = await _run(dup.last)
        groups = (res or {}).get("groups") or []
        if groups:
            names = [f.get("file_name") or "" for g in groups for f in (g.get("files") or [])]
            refs = await _run(wlib.refs_for, names)
            for g in groups:
                keep: dict[str, int] = {}
                for f in g.get("files") or []:
                    used_by = refs.get((f.get("file_name") or "").lower()) or []
                    f["referenced"] = bool(used_by)
                    f["workflows"] = used_by
                    if used_by:
                        keep[f["abs_path"]] = len(used_by)
                g["referenced_count"] = sum(1 for f in g["files"] if f.get("referenced"))
                # 建议保留：被引用最多的那个；都不被引用就留第一份（只作提示，不自动动文件）
                if keep:
                    g["suggest_keep"] = max(keep, key=lambda k: keep[k])
                else:
                    g["suggest_keep"] = g["files"][0]["abs_path"] if g.get("files") else ""
        return _json(res)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"读取重复检测结果失败: {e}", e)
        return _json(_err(f"读取失败: {e}"), 500)


async def h_duplicates_scan(request: web.Request) -> web.Response:
    body = await _body(request)
    try:
        min_size = int(body.get("min_size") or 0)
    except Exception:  # noqa: BLE001
        min_size = 0
    try:
        await _run(INDEX.init_db)
        res = await _run(dup.start, min_size)
        return _json(res)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"启动重复检测失败: {e}", e)
        return _json(_err(f"启动失败: {e}"), 500)


async def h_duplicates_status(request: web.Request) -> web.Response:
    return _json(dup.status())


async def h_duplicates_cancel(request: web.Request) -> web.Response:
    return _json(dup.cancel())


# ---------------------------------------------------------------- 失联记录
async def h_lost(request: web.Request) -> web.Response:
    """索引里“文件已不在本机”的记录（只读：不删记录、不移动也不删除文件）。"""
    try:
        rows = await _run(INDEX.lost_records)
        st = await _run(INDEX.stats)
        cov = await _run(sc.coverage)
        roots_meta: dict[str, dict] = {}
        for tier in (cov.get("tiers") or {}).values():
            for r in (tier.get("roots") or []):
                p = os.path.normcase(os.path.abspath(r.get("path") or ""))
                roots_meta[p] = {**r, "tier_label": tier.get("label") or ""}

        def _scan_root_of(path: str) -> dict | None:
            """记录可能挂在某个类别子目录下，要往上找到它所属的扫描根，才能给出真实原因。"""
            pn = os.path.normcase(os.path.abspath(path or ""))
            best: tuple[int, dict] | None = None
            for rn, meta in roots_meta.items():
                if pn == rn or pn.startswith(rn.rstrip("\\/") + os.sep):
                    if best is None or len(rn) > best[0]:
                        best = (len(rn), meta)
            return best[1] if best else None

        groups: dict[tuple[str, str], dict] = {}
        for row in rows:
            status = row.get("status") or "missing"
            root = row.get("root") or ""
            meta = _scan_root_of(root or row.get("abs_path") or "")
            # 未注册目录里的记录没有 category root，用扫描根兜底，免得显示成“未知目录”
            disp_root = root or (meta or {}).get("path") or ""
            key = (status, disp_root)
            g = groups.get(key)
            if g is None:
                if status == "lost_root":
                    why = (meta or {}).get("reason") or "所属扫描目录当前不可用"
                else:
                    why = "目录还在，但这个文件已经不在里面"
                g = {
                    "root": disp_root,
                    "scan_root": (meta or {}).get("path") or "",
                    "status": status,
                    "status_label": "目录不可用" if status == "lost_root" else "文件已不在",
                    "root_reason": why,
                    "count": 0,
                    "items": [],
                }
                groups[key] = g
            g["count"] += 1
            if len(g["items"]) < 200:
                cat = row.get("category") or ""
                g["items"].append({
                    "file_name": row.get("file_name"),
                    "abs_path": row.get("abs_path"),
                    "category": cat,
                    "category_label": CATEGORY_LABELS.get(cat, cat),
                    "size": int(row.get("size") or 0),
                })

        total = int(st.get("missing") or 0) + int(st.get("lost_root") or 0)
        return _json({
            "ok": True,
            "total": total,
            "missing": int(st.get("missing") or 0),
            "lost_root": int(st.get("lost_root") or 0),
            "shown": len(rows),
            "truncated": len(rows) < total,
            "groups": sorted(groups.values(), key=lambda g: (-g["count"], g["root"])),
            "coverage_complete": bool(cov.get("complete")),
            "note": "只是展示：不删记录，也不移动/删除任何文件。文件回来或目录恢复后，重新检测会自动变回可用。",
        })
    except Exception as e:  # noqa: BLE001
        logmod.error(f"读取失联记录失败: {e}", e)
        return _json(_err(f"读取失联记录失败: {e}"), 500)


# ---------------------------------------------------------------- workflows / plugins
async def h_workflows(request: web.Request) -> web.Response:
    try:
        return _json(await _run(wlib.list_workflows))
    except Exception as e:  # noqa: BLE001
        logmod.error(f"列出工作流失败: {e}", e)
        return _json(_err(f"列出工作流失败: {e}"), 500)


async def h_workflows_analyze(request: web.Request) -> web.Response:
    body = await _body(request)
    paths = body.get("paths")
    if paths is not None and not isinstance(paths, list):
        return _json(_err("paths 需要是数组"), 400)
    try:
        r = await _run(wlib.start, [str(p) for p in (paths or [])], bool(body.get("all")))
        return _json(r, 200 if r.get("ok") else 400)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"启动批量检测失败: {e}", e)
        return _json(_err(f"启动批量检测失败: {e}"), 500)


async def h_workflows_status(request: web.Request) -> web.Response:
    try:
        st = await _run(wlib.status)
        return _json({"ok": True, **st})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_workflows_cancel(request: web.Request) -> web.Response:
    return _json(await _run(wlib.cancel))


async def h_plugins(request: web.Request) -> web.Response:
    """插件依赖报告。只有跑过批量检测才有真实依赖；否则只报环境现状，不编造。"""
    try:
        st = await _run(wlib.status)
        rep = st.get("plugins")
        if rep:
            return _json({"ok": True, "from_batch": True,
                          "batch_at": st.get("finished") or 0,
                          "batch_total": st.get("total") or 0, **rep})
        env = await _run(pg.environment_only)
        return _json({"ok": True, "from_batch": False, **env})
    except Exception as e:  # noqa: BLE001
        logmod.error(f"读取插件信息失败: {e}", e)
        return _json(_err(f"读取插件信息失败: {e}"), 500)


async def h_plugins_current(request: web.Request) -> web.Response:
    """只统计【当前打开的工作流】用到的插件/节点（用户 2026-12-02 定：不看全部工作流）。

    与 /plugins 的区别：不读批量检测快照，也不扫工作流目录 —— 前端把当前画布的
    serialize() 传进来，这里只做“这份图用了哪些节点类型”的归属统计。
    """
    body = await _body(request)
    wf = body.get("workflow")
    name = str(body.get("name") or "当前工作流")
    if wf is None:
        return _json(_err("缺少 workflow 数据"), 400)
    try:
        usage = await _run(wlib.usage_for_workflow, wf, name)
        if not usage:
            return _json({"ok": True, "from_batch": True, "scope": "current",
                          "name": name, "counts": {}, "nodes": [], "groups": [],
                          "limitations": []})
        # 跨工作流使用情况：回答“这个节点除了当前流，还有别的流在用吗”
        try:
            cu = await _run(wlib.cross_usage)
        except Exception as e:  # noqa: BLE001
            logmod.debug(f"跨工作流统计失败: {e}")
            cu = {"nodes": None, "source": "", "files": 0}
        rep = await _run(pg.analyze, usage, 3, cu.get("nodes"), name)
        return _json({"ok": True, "from_batch": True, "scope": "current",
                      "name": name,
                      "cross": {"source": cu.get("source") or "",
                                "files": cu.get("files") or 0},
                      **rep})
    except Exception as e:  # noqa: BLE001
        logmod.error(f"统计当前工作流插件失败: {e}", e)
        return _json(_err(f"统计当前工作流插件失败: {e}"), 500)


async def h_config_probe(request: web.Request) -> web.Response:
    """添加目录前先探一下：存在吗、能读吗、是什么层级。只读，不改配置。"""
    p = request.query.get("path") or ""
    try:
        from .config_manager import classify_root_tier, probe_root  # noqa: PLC0415

        info = await _run(probe_root, p)
        return _json({"ok": True, "path": p, "tier": classify_root_tier(p) if p else "",
                      **info})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


# ---------------------------------------------------------------- analyze
async def h_analyze(request: web.Request) -> web.Response:
    body = await _body(request)
    wf = body.get("workflow")
    name = str(body.get("name") or "")
    if wf is None:
        return _json(_err("缺少 workflow 数据"), 400)
    try:
        # 检测前先作废“上次的模型清单快照”：用户可能刚把模型换了位置。
        # refresh 默认开（前端「重新检测」每次都传），保持旧调用也能拿到新结果。
        if body.get("refresh", True):
            await _run(md.refresh_category_cache)
            await _run(nr.clear_cache)
        await _run(INDEX.init_db)
        report = await _run(m.analyze, wf, name)
        return _json(report)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"分析工作流失败: {e}", e)
        return _json(_err(f"分析失败: {e}"), 500)


# ---------------------------------------------------------------- calibrate
async def h_calibrate(request: web.Request) -> web.Response:
    body = await _body(request)
    items = body.get("items")
    if not isinstance(items, list) or not items:
        return _json(_err("没有要处理的项"), 400)
    try:
        res = await _run(cal.approve, items)
        return _json(res)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"校准失败: {e}", e)
        return _json(_err(f"校准失败: {e}"), 500)


async def h_resolve(request: web.Request) -> web.Response:
    body = await _body(request)
    cat = body.get("category") or ""
    path = body.get("abs_path") or ""
    try:
        return _json(await _run(cal.resolve_manual, cat, path))
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_save_copy(request: web.Request) -> web.Response:
    """把校准后的工作流另存为一份副本（不覆盖原件，写后回读并二次分析）。"""
    body = await _body(request)
    if not isinstance(body.get("after"), dict):
        return _json(_err("没有可保存的工作流内容"), 400)
    try:
        await _run(INDEX.init_db)
        return _json(await _run(ww.save_copy, body))
    except Exception as e:  # noqa: BLE001
        logmod.error(f"保存校准副本失败: {e}", e)
        return _json(_err(f"保存失败: {e}"), 500)


async def h_workflow_dirs(request: web.Request) -> web.Response:
    try:
        root = ww.workflow_root()
        return _json({"ok": bool(root), "dir": root,
                      "writable": bool(root) and os.access(root, os.W_OK)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


# ---------------------------------------------------------------- relocate
async def h_plan(request: web.Request) -> web.Response:
    body = await _body(request)
    items = body.get("items")
    if not isinstance(items, list) or not items:
        return _json(_err("没有要处理的项"), 400)
    try:
        plan = await _run(m.plan_relocation, items)
        if plan.get("plans"):
            plan["preflight"] = await _run(vd.preflight_relocation, plan["plans"])
        return _json(plan)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"生成归位计划失败: {e}", e)
        return _json(_err(f"生成计划失败: {e}"), 500)


async def h_execute(request: web.Request) -> web.Response:
    body = await _body(request)
    plans = body.get("plans")
    if not isinstance(plans, list) or not plans:
        return _json(_err("没有可执行的计划"), 400)
    try:
        mode = str(body.get("mode") or "copy")
        if mode not in ("copy", "move"):
            return _json(_err("mode 只能是 copy 或 move"), 400)
        res = await _run(reloc.execute_plans, plans,
                         {"force": bool(body.get("force")), "mode": mode})
        return _json(res)
    except Exception as e:  # noqa: BLE001
        logmod.error(f"执行归位失败: {e}", e)
        return _json(_err(f"执行失败: {e}"), 500)


async def h_relocate_status(request: web.Request) -> web.Response:
    return _json({"ok": True, "progress": reloc.snapshot()})


async def h_relocate_cancel(request: web.Request) -> web.Response:
    return _json({"ok": reloc.cancel()})


# ---------------------------------------------------------------- undo / history
async def h_undo(request: web.Request) -> web.Response:
    body = await _body(request)
    tx_id = str(body.get("tx_id") or "")
    if not tx_id:
        return _json(_err("缺少 tx_id"), 400)
    try:
        return _json(await _run(rb.undo, tx_id))
    except Exception as e:  # noqa: BLE001
        logmod.error(f"撤销失败: {e}", e)
        return _json(_err(f"撤销失败: {e}"), 500)


async def h_undo_list(request: web.Request) -> web.Response:
    try:
        return _json({"ok": True, "items": await _run(rb.list_undoable, 50),
                      "recent": await _run(INDEX.list_moves, 50, None)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_history(request: web.Request) -> web.Response:
    try:
        return _json({"ok": True, "adaptations": await _run(INDEX.list_adaptations, 30),
                      "moves": await _run(INDEX.list_moves, 50, None)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


# ---------------------------------------------------------------- misc
async def h_categories(request: web.Request) -> web.Response:
    try:
        cats = []
        for c, roots in md.category_roots().items():
            lst = await _run(md.filename_list, c)
            if not lst and not roots:
                continue
            cats.append({"name": c, "label": CATEGORY_LABELS.get(c, c),
                         "roots": roots, "count": len(lst),
                         "primary": md.primary_root(c)})
        cats.sort(key=lambda x: -x["count"])
        return _json({"ok": True, "categories": cats})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


def _search(q: str, cat: str | None) -> list[dict]:
    hits = INDEX.con.execute(
        "SELECT * FROM models WHERE norm_name LIKE ? AND status IN ('ok','suspicious') "
        "ORDER BY size DESC LIMIT 200",
        (f"%{q.lower()}%",),
    ).fetchall()
    items = []
    for r in hits:
        d = dict(r)
        if cat and d.get("category") != cat:
            continue
        items.append({
            "abs_path": d["abs_path"],
            "file_name": d["file_name"],
            "size": d.get("size"),
            "category": d.get("category"),
            "category_label": CATEGORY_LABELS.get(d.get("category") or "", "未注册目录"),
            "choice": md.choice_for_path(cat, d["abs_path"]) if cat else None,
        })
    return items[:50]


async def h_search(request: web.Request) -> web.Response:
    q = (request.query.get("q") or "").strip()
    cat = (request.query.get("category") or "").strip() or None
    if not q:
        return _json({"ok": True, "items": []})
    try:
        return _json({"ok": True, "items": await _run(_search, q, cat)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_alias(request: web.Request) -> web.Response:
    body = await _body(request)
    action = body.get("action") or "list"
    try:
        if action == "list":
            return _json({"ok": True, "aliases": CONFIG.aliases})
        if action == "set":
            alias = str(body.get("alias") or "").strip()
            path = str(body.get("abs_path") or "").strip()
            if not alias or not os.path.isfile(path):
                return _json(_err("别名或文件路径无效"), 400)
            CONFIG.set_alias(alias, os.path.abspath(path))
            return _json({"ok": True, "aliases": CONFIG.aliases})
        if action == "remove":
            CONFIG.remove_alias(str(body.get("alias") or ""))
            return _json({"ok": True, "aliases": CONFIG.aliases})
        return _json(_err("未知操作"), 400)
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_probe(request: web.Request) -> web.Response:
    """诊断用：节点字段识别、候选清单、目录可写性。"""
    q = request.query
    node_type = q.get("node_type") or ""
    try:
        out: dict[str, Any] = {"ok": True}
        if node_type:
            out["known"] = nr.node_known(node_type)
            out["widgets"] = [
                {k: v for k, v in w.items() if k != "options"} | {"option_count": len(w["options"])}
                for w in nr.detect_model_widgets(node_type)
            ]
        cat = q.get("category")
        if cat:
            out["roots"] = md.get_roots(cat)
            out["primary"] = md.primary_root(cat)
            out["count"] = len(md.filename_list(cat))
            out["writable"] = vd.verify_category_dir(cat)
        return _json(out)
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


async def h_recover(request: web.Request) -> web.Response:
    try:
        return _json({"ok": True, "recover": await _run(txm.recover_incomplete)})
    except Exception as e:  # noqa: BLE001
        return _json(_err(str(e)), 500)


# ---------------------------------------------------------------- 注册
def _add(container, method: str, path: str, handler) -> bool:
    """往 PromptServer.routes 上挂接口。

    本机实测（ComfyUI 0.46）：PromptServer.instance.routes 是 web.RouteTableDef，
    而且 main.py 里 prompt_server.add_routes() 是在自定义节点加载**之后**才执行，
    所以这里必须用 RouteTableDef 的装饰器写法，接口才会真正生效。
    同时保留 Application / UrlDispatcher 两种兜底写法，方便换版本。
    """
    full = API_PREFIX + path
    # ① RouteTableDef（当前版本走这条）
    if isinstance(container, web.RouteTableDef) or (
        hasattr(container, "route") and not hasattr(container, "add_route")
    ):
        try:
            container.route(method, full)(handler)
            return True
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"RouteTableDef 注册 {method} {full} 失败: {e}")
    # ② web.Application
    add_route = getattr(container, "add_route", None)
    if callable(add_route):
        try:
            add_route(method, full, handler)
            return True
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"add_route 注册 {method} {full} 失败: {e}")
    # ③ UrlDispatcher
    router = getattr(container, "router", None)
    if router is not None:
        try:
            if hasattr(router, "add_route"):
                router.add_route(method, full, handler)
            else:
                getattr(router, method.lower())(full, handler)
            return True
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"router 注册 {method} {full} 失败: {e}")
    return False


def _move_to_recycle_bin(abs_path: str) -> tuple[bool, str]:
    """优先移入 Windows 回收站（安全可恢复），非 Windows 或失败时退回 os.remove。"""
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes

            class SHFILEOPSTRUCTW(ctypes.Structure):
                _fields_ = [
                    ("hwnd", wintypes.HWND),
                    ("wFunc", wintypes.UINT),
                    ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR),
                    ("fFlags", ctypes.c_uint16),
                    ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p),
                    ("lpszProgressTitle", wintypes.LPCWSTR),
                ]

            op = SHFILEOPSTRUCTW()
            op.wFunc = 3  # FO_DELETE
            op.pFrom = abs_path + "\0\0"
            op.fFlags = 0x0040 | 0x0010 | 0x0004  # FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT
            res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
            if res == 0 and not op.fAnyOperationsAborted and not os.path.exists(abs_path):
                return True, ""
        except Exception:
            pass
    try:
        os.remove(abs_path)
        return True, ""
    except OSError as e:
        return False, str(e)


async def h_duplicates_delete(request: web.Request) -> web.Response:
    body = await _body(request)
    paths = body.get("paths") or []
    if not isinstance(paths, list) or not paths:
        return _json(_err("没有指定要删除的文件"), 400)
    roots = [r.get("path") for r in (cfg_mod.effective_scan_roots() or []) if r.get("path")]
    deleted, failed = [], []
    for raw in paths:
        p = os.path.abspath(str(raw or "").strip())
        if not p or not os.path.isfile(p):
            failed.append({"path": p, "error": "文件不存在"})
            continue
        if roots and not any(md._is_under(p, rt) for rt in roots):
            failed.append({"path": p, "error": "不在已配置的查找目录内，拒绝删除"})
            continue
        ok, err = await _run(_move_to_recycle_bin, p)
        if ok:
            deleted.append(p)
        else:
            failed.append({"path": p, "error": err or "删除失败"})
    return _json({"ok": True, "deleted": deleted, "failed": failed})


ROUTES: list[tuple[str, str, Any]] = [
    ("GET", "/status", h_status),
    ("GET", "/config", h_config),
    ("POST", "/config", h_config),
    ("POST", "/scan", h_scan),
    ("GET", "/scan/status", h_scan_status),
    ("POST", "/scan/cancel", h_scan_cancel),
    ("GET", "/duplicates", h_duplicates),
    ("POST", "/duplicates/scan", h_duplicates_scan),
    ("GET", "/duplicates/status", h_duplicates_status),
    ("POST", "/duplicates/cancel", h_duplicates_cancel),
    ("POST", "/duplicates/delete", h_duplicates_delete),
    ("GET", "/lost", h_lost),
    ("GET", "/workflows", h_workflows),
    ("POST", "/workflows/analyze", h_workflows_analyze),
    ("GET", "/workflows/status", h_workflows_status),
    ("POST", "/workflows/cancel", h_workflows_cancel),
    ("GET", "/plugins", h_plugins),
    ("POST", "/plugins/current", h_plugins_current),
    ("GET", "/config/probe", h_config_probe),
    ("POST", "/analyze", h_analyze),
    ("POST", "/calibrate", h_calibrate),
    ("POST", "/resolve", h_resolve),
    ("POST", "/calibrate/save", h_save_copy),
    ("GET", "/calibrate/dir", h_workflow_dirs),
    ("POST", "/relocate/plan", h_plan),
    ("POST", "/relocate/execute", h_execute),
    ("GET", "/relocate/status", h_relocate_status),
    ("POST", "/relocate/cancel", h_relocate_cancel),
    ("POST", "/undo", h_undo),
    ("GET", "/undo/list", h_undo_list),
    ("GET", "/history", h_history),
    ("GET", "/categories", h_categories),
    ("GET", "/search", h_search),
    ("POST", "/alias", h_alias),
    ("GET", "/probe", h_probe),
    ("POST", "/recover", h_recover),
]


def register_routes(force: bool = False) -> bool:
    """把接口挂到 PromptServer 上（重复调用安全）。"""
    global _registered, _last_error
    if _registered and not force:
        return True
    try:
        from server import PromptServer  # noqa: PLC0415

        inst = getattr(PromptServer, "instance", None)
        app = getattr(inst, "routes", None) if inst is not None else None
        if app is None:
            _last_error = "PromptServer 尚未就绪"
            return False
        ok = 0
        for method, path, handler in ROUTES:
            if _add(app, method, path, handler):
                ok += 1
        _registered = ok > 0
        if _registered:
            logmod.info(f"已注册 {ok} 个 HTTP 接口，前缀 {API_PREFIX}")
            try:
                txm.recover_incomplete()
            except Exception as e:  # noqa: BLE001
                logmod.warn(f"启动恢复检查失败: {e}")
        else:
            _last_error = "没有注册成功任何接口"
        return _registered
    except Exception as e:  # noqa: BLE001
        _last_error = str(e)
        logmod.warn(f"注册 HTTP 接口失败: {e}")
        return False
