# -*- coding: utf-8 -*-
"""
server_routes.py
================
给前端提供两个 HTTP 接口:

POST /h3_lora_notes/open    用系统默认程序打开 lora_notes.json
POST /h3_lora_notes/reload  清缓存并返回当前文档内容

注册方式
--------
ComfyUI 0.38 不再自动扫描自定义节点里的 ROUTES 常量,
必须主动往 PromptServer.instance.routes 上挂。
这里沿用 MiniMaxH3_Director 的做法(见其 director/http_routes.py::_register_route),
并做多版本兼容:优先 add_route,退回 post/get。

设计约束
--------
只用标准库 subprocess / os,不开新端口、不引第三方依赖。
失败一律返回 ok=False + 中文提示,绝不让前端卡住。
"""

import asyncio
import os
import subprocess
import sys
import threading
import time

from server import PromptServer

from . import lora_notes_db
from . import model_notes_db
from . import compat_check
from . import watermark as wm_mod
from . import template_db as _template_db
from . import bundle_db as _bundle_db
from . import picker_covers as _picker_covers

import folder_paths as _folder_paths

# 导入即自检:水印被动过就在服务端日志里报警
wm_mod.loud_selfcheck()

# 避免重复注册
_REGISTERED = False
# 重试线程只起一次
_RETRY_STARTED = False
_RETRY_LOCK = threading.Lock()


def _json(payload, status=200):
    """用纯标准库拼 JSON 响应,避免为了一个接口引 aiohttp.web 的版本差异。"""
    import json as _json_mod
    body = _json_mod.dumps(payload, ensure_ascii=False).encode("utf-8")
    from aiohttp import web
    return web.Response(body=body, content_type="application/json", status=status)


async def watermark_route(request):
    """
    下发水印(V15 加固 A:文案的唯一权威副本在后端,前端只显示)。
    前端拿到后会用 expect_hash 独立复算一次,对不上就显示"校验失败"。
    """
    p = wm_mod.payload()
    if not p.get("ok"):
        print("[H3 Smart LoRA] !! 水印下发失败:文案已被修改(%s != %s)"
              % (p.get("actual_hash"), p.get("expect_hash")))
    return _json({"ok": True, "watermark": p})



async def open_notes(request):
    """用系统默认程序打开文档。Windows 走 os.startfile,其他系统给手动路径。"""
    path = lora_notes_db.get_db_path()

    if not path or path.startswith("("):
        return _json({"ok": False, "path": path or "", "error": "未找到 lora_notes.json"})

    if not os.path.isfile(path):
        return _json({"ok": False, "path": path, "error": "文档不存在"})

    try:
        if sys.platform.startswith("win"):
            os.startfile(path)          # 标准库 API,非命令注入
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path])
        return _json({"ok": True, "path": path})
    except Exception as e:
        return _json({"ok": False, "path": path, "error": f"{type(e).__name__}: {e}"})


async def reload_notes(request):
    """清缓存重读,返回条目数与全部内容(供前端预览)。"""
    lora_notes_db.reload_db()
    db = lora_notes_db.load_notes_db()
    plain = {}
    for k, v in db.items():
        plain[k] = {
            "trigger": v.get("trigger", ""),
            "notes": v.get("notes", ""),
            "weight_hint": v.get("weight_hint", ""),
        }
    return _json({
        "ok": True,
        "path": lora_notes_db.get_db_path(),
        "count": len(db),
        "entries": plain,
    })


async def query_notes(request):
    """查询单个 LoRA 的登记信息。前端在用户选中 LoRA 时调用,回填触发词与说明。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    entry = lora_notes_db.lookup_lora(name)
    return _json({
        "ok": True,
        "found": entry["found"],
        "trigger": entry["trigger"],
        "notes": entry["notes"],
        "weight_hint": entry["weight_hint"],
        "matched_key": entry["matched_key"],
        "path": lora_notes_db.get_db_path(),
    })


async def save_notes(request):
    """把用户在节点文本框里手工修改的触发词/说明写回文档。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    trigger = str((body or {}).get("trigger", "") or "")
    notes = str((body or {}).get("notes", "") or "")
    ok, path, msg = lora_notes_db.save_notes_entry(name, trigger, notes)
    return _json({
        "ok": ok,
        "path": path,
        "message": msg,
        "trigger": trigger,
        "notes": notes,
    })


# ------------------------------------------------------------------
# 模型备注(model_notes.json)相关路由 —— 与 lora_notes 同构,但无触发词
# ------------------------------------------------------------------
def _resolve_model_path(name):
    """把下拉里的模型名解析成真实路径;找不到返回 None。"""
    if not name:
        return None
    name = str(name)
    try:
        p = _folder_paths.get_full_path("diffusion_models", name)
        if p and os.path.isfile(p):
            return p
    except Exception:
        pass
    try:
        for d in _folder_paths.get_folder_paths("diffusion_models"):
            p = os.path.join(d, name)
            if os.path.isfile(p):
                return p
    except Exception:
        pass
    return None


async def model_open_notes(request):
    """用系统默认程序打开模型备注文档。"""
    path = model_notes_db.get_db_path()
    if not path or path.startswith("("):
        return _json({"ok": False, "path": path or "", "error": "未找到 model_notes.json"})
    if not os.path.isfile(path):
        return _json({"ok": False, "path": path, "error": "文档不存在"})
    try:
        if sys.platform.startswith("win"):
            os.startfile(path)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path])
        return _json({"ok": True, "path": path})
    except Exception as e:
        return _json({"ok": False, "path": path, "error": f"{type(e).__name__}: {e}"})


async def model_reload_notes(request):
    """清缓存重读,返回条目数与全部内容。"""
    model_notes_db.reload_db()
    db = model_notes_db.load_notes_db()
    plain = {}
    for k, v in db.items():
        plain[k] = {"notes": v.get("notes", ""), "aliases": v.get("aliases", [])}
    return _json({
        "ok": True,
        "path": model_notes_db.get_db_path(),
        "count": len(db),
        "entries": plain,
    })


async def model_query_notes(request):
    """
    查询单个大模型的登记备注,并顺带探测其架构(复用 compat_check.probe_path,
    只读文件头,不加载权重,很快)。前端选中模型时调用,回填备注 + 显示架构。
    """
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    entry = model_notes_db.lookup_model(name)

    family = ""
    family_display = ""
    family_source = ""
    family_evidence = ""
    path = _resolve_model_path(name)
    if path:
        try:
            probe = compat_check.probe_path(path)
            family = probe.get("family") or ""
            family_display = probe.get("family_display") or ""
            family_source = probe.get("source") or ""
            family_evidence = probe.get("evidence") or ""
        except Exception:
            pass

    return _json({
        "ok": True,
        "found": entry["found"],
        "notes": entry["notes"],
        "aliases": entry["aliases"],
        "matched_key": entry["matched_key"],
        "family": family,               # 内部名,供前端把真实架构转告给 LoRA 节点
        "family_display": family_display,
        "family_source": family_source,
        "family_evidence": family_evidence,
        "path": model_notes_db.get_db_path(),
    })


async def model_save_notes(request):
    """把用户在节点文本框里手工修改的备注写回文档。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    notes = str((body or {}).get("notes", "") or "")
    ok, path, msg = model_notes_db.save_notes_entry(name, notes)
    return _json({
        "ok": ok,
        "path": path,
        "message": msg,
        "notes": notes,
    })


# ------------------------------------------------------------------
# 通用模板库(function_templates.json)—— 跨工作流复用,智能路由节点用
# ------------------------------------------------------------------
async def templates_list(request):
    """列出所有通用模板名 + 文档路径。"""
    return _json({
        "ok": True,
        "names": _template_db.list_template_names(),
        "path": _template_db.get_db_path(),
    })


async def templates_get(request):
    """取一个通用模板的完整内容(深复制后下发)。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    t = _template_db.get_template(name)
    return _json({
        "ok": True,
        "found": t is not None,
        "name": name,
        "template": t,
        "path": _template_db.get_db_path(),
    })


async def templates_save(request):
    """存入/更新一个通用模板。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    data = (body or {}).get("template") or {}
    ok, msg = _template_db.save_template(name, data)
    return _json({
        "ok": ok,
        "name": name,
        "message": msg,
        "names": _template_db.list_template_names(),
        "path": _template_db.get_db_path(),
    })


async def templates_delete(request):
    """从通用模板库删掉一个模板(不影响已导入到工作流里的功能)。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    name = str((body or {}).get("name", "") or "")
    ok, msg = _template_db.delete_template(name)
    return _json({
        "ok": ok,
        "name": name,
        "message": msg,
        "names": _template_db.list_template_names(),
        "path": _template_db.get_db_path(),
    })


async def templates_open(request):
    """用系统默认程序打开通用模板文档。"""
    path = _template_db.get_db_path()

    if not path or path.startswith("("):
        return _json({"ok": False, "path": path or "", "error": f"还没有 {_template_db.DB_FILENAME}"})

    if not os.path.isfile(path):
        return _json({"ok": False, "path": path, "error": "文档不存在"})

    try:
        if sys.platform.startswith("win"):
            os.startfile(path)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path])
        return _json({"ok": True, "path": path})
    except Exception as e:
        return _json({"ok": False, "path": path, "error": f"{type(e).__name__}: {e}"})


# ------------------------------------------------------------------
# 配置包(办法2):让三份文档跟着工作流一起走
# ------------------------------------------------------------------
async def bundle_export(request):
    """把三份文档打成配置包,前端塞进 workflow.extra,这份工作流就自带全套配置。"""
    try:
        pack = _bundle_db.export_bundle()
        return _json({
            "ok": True,
            "key": _bundle_db.BUNDLE_KEY,
            "bundle": pack,
            "summary": _bundle_db.export_summary(),
        })
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


async def bundle_import(request):
    """把配置包写回本地三份文档。force=false 时遇到冲突只报告、不覆盖。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    bundle = (body or {}).get("bundle")
    force = bool((body or {}).get("force"))
    try:
        report = _bundle_db.import_bundle(bundle, force=force)
        return _json(report)
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


async def bundle_status(request):
    """当前三份文档各有多少条 —— 给面板显示状态用。"""
    try:
        return _json({
            "ok": True,
            "key": _bundle_db.BUNDLE_KEY,
            "version": _bundle_db.BUNDLE_VERSION,
            "summary": _bundle_db.export_summary(),
        })
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


# ------------------------------------------------------------------
# 【V15】导入 / 导出 —— 对着**文件**做(用户 2026-10-04 定的语义)
#
#   「导出功能模板」= 把此时此刻**这份工作流里**的配置写成一个 json 文件,
#                    返回完整路径(用户原话:"导出以后得告诉我导出到哪里,
#                    不然我找不到啊"),并自动用系统程序打开方便直接改。
#   「导入功能模板」= 把本机四份文档(**不是**文件)读进这份工作流。
#                    合并策略:本机独有的条目永远保留,同名的以本机为准(不动手写的内容),
#                    并把**冲突的名字列出来**给用户看。
#
# 注意方向和 bundle_export/bundle_import 是**相反**的:那两个是"本机↔数据袋"的第一步,
# 这两个是"数据袋↔文件 / 本机→数据袋"的一步。名字都叫导入导出,极易搞混,所以
# 这里在注释里写死方向。
# ------------------------------------------------------------------
async def bundle_save_file(request):
    """把工作流里那份配置导出成一个 json 文件(用户手改用)。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        r = _bundle_db.export_bundle_to_file((body or {}).get("bundle"))
        if not r.get("ok"):
            return _json(r)
        # 顺手打开:用户导出的目的就是去改,直接打开省一步
        opened = False
        try:
            if sys.platform.startswith("win"):
                os.startfile(r["path"])
                opened = True
            elif sys.platform == "darwin":
                subprocess.Popen(["open", r["path"]])
                opened = True
            else:
                subprocess.Popen(["xdg-open", r["path"]])
                opened = True
        except Exception as e:
            # 打不开不是致命错误 —— 文件已经写出来了,告诉用户路径就行
            print(f"[H3 配置包] 自动打开失败({e}),文件已生成")
        r["opened"] = opened
        return _json(r)
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


async def bundle_load_into_workflow(request):
    """
    把**本机**三份文档读进这份工作流(前端拿到的结果写进 graph.extra)。

    后端只用 /h3_bundle/export 的现成接口就够了(它读本机、打成包),
    前端把返回的 bundle 塞进数据袋。这里只做**冲突检查** ——
    告诉用户"本机已经有 X、Y、Z 这几个名字,导入不会覆盖它们"。
    """
    try:
        pack = _bundle_db.export_bundle()
        docs = (pack or {}).get("docs") or {}
        # 本机模板名 vs 工作流里已有的模板名,找同名的(= 会冲突的)
        wf = _bundle_db._flatten_for_template_db(docs.get("templates") or {})
        try:
            import template_db as _t
            local_raw = _t.load_templates()
        except Exception:
            local_raw = {}
        local = _bundle_db._flatten_for_template_db(local_raw)
        dup = sorted(set(wf.keys()) & set(local.keys()))
        return _json({
            "ok": True,
            "bundle": pack,
            "local_count": len(local),
            "workflow_count": len(wf),
            "duplicates": dup,       # 同名的 —— 合并时本机优先,不动
            "summary": _bundle_db.export_summary(),
        })
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


async def bundle_open_file(request):
    """
    把配置包写到一个临时 json 文件并打开。
    用于「功能列表」按钮:让用户看到/编辑完整的 templates+model_notes+lora_notes。
    请求可带 {bundle} ,没带就用本机三份文档现打一份。
    """
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        bundle = (body or {}).get("bundle")
        pack = bundle if isinstance(bundle, dict) else _bundle_db.export_bundle()
        if not isinstance(pack.get("docs"), dict):
            return _json({"ok": False, "error": "配置包格式不对(没有 docs 字段)"})

        path = os.path.join(_bundle_db._export_dir(), "h3_功能列表_view.json")
        _bundle_db._ensure_parent(path)
        _bundle_db._write_json_atomic(path, pack)

        opened = False
        try:
            if sys.platform.startswith("win"):
                os.startfile(path)
                opened = True
            elif sys.platform == "darwin":
                subprocess.Popen(["open", path])
                opened = True
            else:
                subprocess.Popen(["xdg-open", path])
                opened = True
        except Exception as e:
            print(f"[H3 配置包] 自动打开失败({e}),文件已生成:{path}")
        return _json({"ok": True, "path": path, "opened": opened})
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


async def bundle_save_templates_to_local(request):
    """
    把工作流里的功能模板保存/合并到本机 function_templates.json。
    默认合并(保留本机独有模板,同名以工作流为准);force=true 时整体替换。
    dry_run=true 时只返回合并后的 JSON 数据,不写文件,供前端 showSaveFilePicker 用。
    """
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        bundle = (body or {}).get("bundle")
        if not isinstance(bundle, dict):
            return _json({"ok": False, "error": "请先把配置存进工作流再导出"})
        templates = (bundle.get("docs") or {}).get("templates") or {}
        force = bool((body or {}).get("force"))
        dry_run = bool((body or {}).get("dry_run"))
        r = _bundle_db.save_templates_to_local(templates, force=force, dry_run=dry_run)
        return _json(r)
    except Exception as e:
        return _json({"ok": False, "error": f"{type(e).__name__}: {e}"})


# ------------------------------------------------------------------
# 下拉清单:按「文件夹」分组 + 架构名 —— 智能路由节点的模型/LoRA 选择器用
# ------------------------------------------------------------------
# 缓存:路径清单可能上千,不能每次打开下拉都重新分工。
# 这里只在「文件数 + 总大小 + 总 mtime」变化时重算,正常情况几乎零开销。
_PICK_CACHE = {}


def _classify_file(cat, name):
    """文件名的"用途分类":只去掉 .safetensors 后缀。

    精度标签(int8/fp8/bf16…)和数据后缀**保留** —— 用户要能一眼分清
    "qwen_image_2.1_bf16" 和 "qwen_image_2.1_int8_convrot" 不是同一个东西。
    """
    base = str(name).replace("/", "\\").rsplit("\\", 1)[-1]
    if base.lower().endswith(".safetensors"):
        base = base[:-len(".safetensors")]
    return base or str(name)


def _split_parts(name):
    """把 "Krea2_LoRA\\Krea2-风格\\xxx.safetensors" 拆成 ["Krea2_LoRA","Krea2-风格","xxx.safetensors"]。

    注意:ComfyUI 的 get_filename_list 在 Windows 上给的是**反斜杠**分隔;
    但也兼容一下正斜杠,免得哪天变了又全掉进"根目录"。
    """
    n = str(name).replace("/", "\\")
    return n.split("\\") if n else [""]


def _split_top(name):
    """把 "Krea2\\W\\xxx.safetensors" 拆成 ("Krea2", "W\\xxx.safetensors")。

    V12 起只作为**兼容旧字段**保留(前端已改用目录树下钻),
    真正的拆分走 _split_parts。
    """
    parts = _split_parts(name)
    if len(parts) > 1:
        return parts[0], "\\".join(parts[1:])
    return "（根目录）", parts[0]


def _probe_family(cat, files):
    """取这批文件里最大的那个探一次架构,返回 (family, family_display)。

    只对**叶子目录**调用(有直属文件的那种)。中间目录直接继承子节点的架构显示,
    免得一个 Krea2_LoRA 底下七八个子目录就把磁盘 header 读了七八遍。
    probe_path 自己带 (大小,mtime) 缓存,所以重复调用几乎零开销。
    """
    try:
        best, best_size = None, -1
        for f in files:
            p = _folder_paths.get_full_path(cat, f)
            if not p:
                continue
            try:
                sz = os.path.getsize(p)
            except OSError:
                continue
            if sz > best_size:
                best_size, best = sz, p
        if not best:
            return "", ""
        pr = compat_check.probe_path(best)
        return pr.get("family") or "", pr.get("family_display") or ""
    except Exception:
        return "", ""


def build_picks(cat, force=False):
    """返回 {ok, category, total, root:{...}, groups:[顶层目录节点...]}。

    V12 起清单是**真正的目录树**(用户 2026-10-04 要求:二三级目录也要分类,
    不能一拉开就二十多个文件平铺)。每个节点:
        id      相对根目录的路径,用反斜杠拼,如 "Krea2_LoRA\\Krea2-风格"
        label   这一层的显示名(最后一段;根是"全部")
        dirs    直接子目录节点数组(已排序)
        files   **直属本层**的文件 [{name,label,size}]
        all     子树内全部文件(给前端按名字反查显示名用,兼容旧遍历写法)
        count   子树内文件总数
        family / family_display   架构(叶子探测,中间继承子节点)

    force=True 时先丢掉「本模块缓存 + ComfyUI 目录清单弱缓存」再重扫一遍,
    用于前端每次打开选择器时拿最新清单 —— 用户在文件夹里挪动/改名后即时生效。
    """
    if force:
        _PICK_CACHE.pop(cat, None)
        try:
            # ComfyUI 的 weak cache:key 是 map_legacy 之后的名字,所以两种都试
            _folder_paths.filename_list_cache.pop(cat, None)
            _folder_paths.filename_list_cache.pop(_folder_paths.map_legacy(cat), None)
        except Exception:
            pass

    try:
        names = list(_folder_paths.get_filename_list(cat))
    except Exception:
        names = []

    # signature:文件数 + 前 3 个名字(够判断有没有变化,不必算全部 mtime)
    sig = (len(names), tuple(names[:3]), tuple(names[-3:]))
    hit = _PICK_CACHE.get(cat)
    if hit and hit[0] == sig:
        return hit[1]

    # ---- 1) 按路径逐段插进树里(不排序,排序在下面统一做)----
    # 节点内部用 __files / __dirs 暂存,最后再转成对外字段
    root = {"id": "", "label": "全部", "__dirs": {}, "__files": []}

    for n in names:
        parts = _split_parts(n)
        fname = parts[-1]
        dirs = parts[:-1]
        node = root
        walked = []
        for seg in dirs:
            walked.append(seg)
            nid = "\\".join(walked)
            nxt = node["__dirs"].get(nid)
            if nxt is None:
                nxt = {"id": nid, "label": seg, "__dirs": {}, "__files": []}
                node["__dirs"][nid] = nxt
            node = nxt
        node["__files"].append((n, fname))

    # ---- 2) 递归收尾:转字段 + 探测架构 + 排序 ----
    def finish(node):
        """把 __dirs/__files 转成对外结构,顺带算 count / all / 架构 / 排序。"""
        files = []
        for full, base in node["__files"]:
            label = _classify_file(cat, base)
            files.append({"name": full, "label": label, "sub": "", "size": 0})
        files.sort(key=lambda f: f["label"].lower())

        dirs = [finish(d) for d in node["__dirs"].values()]
        # 子目录按显示名排;"（根目录）"不是目录名,不会有冲突,这里按字母序即可
        dirs.sort(key=lambda d: d["label"].lower())

        if files:
            fam, fam_disp = _probe_family(cat, [f["name"] for f in files])
        else:
            fam, fam_disp = "", ""
        if not fam:
            # 本层探不到(中间目录 / 根目录散装文件往往不是 safetensors,探不出来)
            # → 继承第一个能给架构的子节点,自己不用再探一次
            for d in dirs:
                if d["family"]:
                    fam, fam_disp = d["family"], d["family_display"]
                    break

        allf = list(files)
        for d in dirs:
            allf.extend(d["all"])

        node["dirs"] = dirs
        node["files"] = files
        node["all"] = allf
        node["count"] = len(files) + sum(d["count"] for d in dirs)
        node["family"] = fam
        node["family_display"] = fam_disp
        node.pop("__dirs", None)
        node.pop("__files", None)
        return node

    finish(root)

    # groups = 顶层目录节点(旧前端遍历 g.files / g.id 的写法还能用,
    # 因为 id / files / count / family 这些字段名一个没变,只是 files 变成直属而已)
    groups = list(root["dirs"])
    # 根目录下**没进任何子目录**的散装文件,单独给一个组(排在最后)
    if root["files"]:
        loose = dict(root)
        loose["id"] = "（根目录）"
        loose["label"] = "（根目录）"
        loose["dirs"] = []
        loose["all"] = list(root["files"])
        loose["count"] = len(root["files"])
        groups.append(loose)

    res = {
        "ok": True,
        "category": cat,
        "total": len(names),
        "max_depth": max((len(_split_parts(n)) - 1 for n in names), default=0),
        "root": root,
        "groups": groups,
    }
    _PICK_CACHE[cat] = (sig, res)
    return res


async def _read_force(request):
    """从 POST body 里读 force 标记(前端每次打开选择器都要最新清单)。"""
    try:
        body = await request.json()
    except Exception:
        return False
    try:
        return bool((body or {}).get("force"))
    except Exception:
        return False


async def picks_models(request):
    return _json(build_picks("diffusion_models", force=await _read_force(request)))


async def picks_loras(request):
    return _json(build_picks("loras", force=await _read_force(request)))


async def ai_notes_config(request):
    try:
        from . import ai_notes_fetcher
    except ImportError:
        import ai_notes_fetcher
    if request.method == "POST":
        try:
            body = await request.json()
        except Exception:
            body = {}
        cfg = ai_notes_fetcher.save_config(body if isinstance(body, dict) else {})
    else:
        cfg = ai_notes_fetcher.load_config()
    ok, models, err = await asyncio.to_thread(ai_notes_fetcher.list_ollama_models, cfg["ollama_url"])
    return _json({"ok": True, "config": cfg, "ollama_ok": ok, "ollama_models": models, "ollama_error": err})


async def ai_notes_enrich(request):
    try:
        from . import ai_notes_fetcher
    except ImportError:
        import ai_notes_fetcher
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind") or "lora").strip()
    force = bool((body or {}).get("force", False))
    names = (body or {}).get("names")
    if not isinstance(names, list):
        single = (body or {}).get("name")
        names = [single] if single else []
    results = []
    for nm in names:
        if not nm or str(nm).strip().lower() == "none":
            continue
        r = await asyncio.to_thread(ai_notes_fetcher.enrich_single, kind, str(nm), force)
        results.append(r)
    ok_cnt = sum(1 for r in results if r.get("ok") and not r.get("skipped"))
    skip_cnt = sum(1 for r in results if r.get("skipped"))
    fail_cnt = sum(1 for r in results if not r.get("ok"))
    return _json({
        "ok": True,
        "results": results,
        "updated": ok_cnt,
        "skipped": skip_cnt,
        "failed": fail_cnt,
    })


def _add_route(routes, method, path, handler):
    """兼容不同 ComfyUI 版本的路由表 API。

    本机实测:PromptServer.routes 是 aiohttp 的 RouteTableDef,
    它**没有** add_route,但有 post/get/route。按可用性择一即可。
    """
    if method == "POST" and hasattr(routes, "post"):
        routes.post(path)(handler)
    elif method == "GET" and hasattr(routes, "get"):
        routes.get(path)(handler)
    elif hasattr(routes, "route"):
        routes.route(method, path)(handler)
    elif hasattr(routes, "add_route"):
        routes.add_route(method, path, handler)
    else:
        raise AttributeError("Unsupported ComfyUI route table API")


def _retry_loop(max_tries=80, interval=0.5):
    """PromptServer 就绪得晚时,在启动窗口内反复重试注册(后台线程)。"""
    for _ in range(max_tries):
        if _REGISTERED:
            return
        time.sleep(interval)
        try:
            if register_routes():
                print("[H3 Smart LoRA] HTTP 接口已在重试中注册成功")
                return
        except Exception:
            pass
    print("[H3 Smart LoRA] HTTP 接口多次注册失败 —— 「打开文档/自动回填」将不可用。"
          "请【完全关闭并重启 ComfyUI 服务端】后再试。")


def _start_retry():
    global _RETRY_STARTED
    with _RETRY_LOCK:
        if _RETRY_STARTED:
            return
        _RETRY_STARTED = True
    try:
        threading.Thread(target=_retry_loop, daemon=True).start()
    except Exception:
        pass


async def picker_get_cover(request):
    """GET /h3_picker/cover?kind=model|lora&name=... 返回本地同名图或 safetensors 内置缩略图。"""
    from aiohttp import web
    kind = request.rel_url.query.get("kind", "model")
    name = request.rel_url.query.get("name", "")
    raw, mime = await asyncio.to_thread(_picker_covers.get_cover_bytes, kind, name)
    if not raw:
        return web.Response(status=404, text="no cover")
    return web.Response(
        body=raw,
        content_type=mime or "image/png",
        headers={"Cache-Control": "no-cache"},
    )


async def picker_upload_cover(request):
    """POST /h3_picker/upload_cover 保存粘贴/上传的封面图为 <stem>.preview.png。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind", "model"))
    name = str((body or {}).get("name", ""))
    data_url = str((body or {}).get("data_url", ""))
    res = await asyncio.to_thread(_picker_covers.save_cover_from_data_url, kind, name, data_url)
    return _json(res)


async def picker_civitai_sync(request):
    """POST /h3_picker/civitai_sync 从 Civitai 批量拉取健康封面图(跳过已有本地图)。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind", "model"))
    names = (body or {}).get("names") or []
    res = await asyncio.to_thread(_picker_covers.sync_civitai_covers, kind, names)
    return _json(res)


async def picker_triggers(request):
    """POST /h3_picker/triggers 批量获取已缓存/本地的触发词。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind", "lora"))
    names = (body or {}).get("names") or []
    data = await asyncio.to_thread(_picker_covers.get_triggers_map, kind, names)
    return _json({"ok": True, "triggers": data})


async def picker_fetch_trigger(request):
    """POST /h3_picker/fetch_trigger 自动从本地或 Civitai 拉取单个触发词。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind", "lora"))
    name = str((body or {}).get("name", ""))
    res = await asyncio.to_thread(_picker_covers.fetch_trigger_words, kind, name)
    return _json(res)


async def picker_batch_triggers(request):
    """POST /h3_picker/batch_triggers 一键批量拉取触发词。"""
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind", "lora"))
    names = (body or {}).get("names") or []
    res = await asyncio.to_thread(_picker_covers.batch_fetch_triggers, kind, names)
    return _json(res)


async def picker_list_files(request):
    """GET /h3_picker/list_files?kind=lora|model&force=1 强刷并返回最新磁盘文件清单。"""
    kind = str(request.rel_url.query.get("kind", "lora")).lower()
    cat = "loras" if kind == "lora" else "diffusion_models"
    try:
        _PICK_CACHE.pop(cat, None)
        _folder_paths.filename_list_cache.pop(cat, None)
        _folder_paths.filename_list_cache.pop(_folder_paths.map_legacy(cat), None)
    except Exception:
        pass
    try:
        names = list(_folder_paths.get_filename_list(cat))
        if kind == "model":
            # 兼容 checkpoints
            try:
                _folder_paths.filename_list_cache.pop("checkpoints", None)
                ckpts = list(_folder_paths.get_filename_list("checkpoints"))
                for c in ckpts:
                    if c not in names:
                        names.append(c)
            except Exception:
                pass
    except Exception:
        names = []
    return _json({"ok": True, "items": names})


async def picker_mkdir(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    res = await asyncio.to_thread(
        _picker_covers.create_dir,
        str((body or {}).get("kind", "model")),
        str((body or {}).get("path", "")),
    )
    return _json(res)


async def picker_rmdir(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    res = await asyncio.to_thread(
        _picker_covers.remove_empty_dir,
        str((body or {}).get("kind", "model")),
        str((body or {}).get("path", "")),
    )
    return _json(res)


async def picker_rename_dir(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    res = await asyncio.to_thread(
        _picker_covers.rename_dir,
        str((body or {}).get("kind", "model")),
        str((body or {}).get("old_path", "")),
        str((body or {}).get("new_name", "")),
    )
    return _json(res)


async def picker_move_item(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    res = await asyncio.to_thread(
        _picker_covers.move_item,
        str((body or {}).get("kind", "model")),
        str((body or {}).get("name", "")),
        str((body or {}).get("target_dir", "")),
    )
    return _json(res)


async def picker_civitai_url(request):
    kind = request.rel_url.query.get("kind", "model")
    name = request.rel_url.query.get("name", "")
    res = await asyncio.to_thread(_picker_covers.lookup_civitai_url, kind, name)
    return _json(res)


async def picker_civitai_updates_cache(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind") or "model")
    names = (body or {}).get("names") or []
    res = await asyncio.to_thread(_picker_covers.get_civitai_updates_cache, kind, names)
    return _json(res)


async def picker_civitai_check_updates(request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    kind = str((body or {}).get("kind") or "model")
    names = (body or {}).get("names") or []
    force = bool((body or {}).get("force", False))
    res = await asyncio.to_thread(_picker_covers.check_civitai_updates, kind, names, force)
    return _json(res)


def register_routes() -> bool:
    """把路由挂到 PromptServer。返回是否成功。失败会自动起后台重试。"""
    global _REGISTERED
    if _REGISTERED:
        return True

    try:
        server = PromptServer.instance
    except Exception:
        server = None

    if server is None:
        print("[H3 Smart LoRA] PromptServer 未就绪,已安排自动重试注册 HTTP 接口")
        _start_retry()
        return False

    try:
        r = server.routes
        _add_route(r, "POST", "/h3_lora_notes/open", open_notes)
        _add_route(r, "POST", "/h3_lora_notes/reload", reload_notes)
        _add_route(r, "POST", "/h3_lora_notes/query", query_notes)
        _add_route(r, "POST", "/h3_lora_notes/save", save_notes)
        _add_route(r, "POST", "/h3_watermark", watermark_route)
        # 大模型加载器:模型备注文档路由
        _add_route(r, "POST", "/h3_model_notes/open", model_open_notes)
        _add_route(r, "POST", "/h3_model_notes/reload", model_reload_notes)
        _add_route(r, "POST", "/h3_model_notes/query", model_query_notes)
        _add_route(r, "POST", "/h3_model_notes/save", model_save_notes)
        # 通用模板库(跨工作流复用)
        _add_route(r, "POST", "/h3_templates/list", templates_list)
        _add_route(r, "POST", "/h3_templates/get", templates_get)
        _add_route(r, "POST", "/h3_templates/save", templates_save)
        _add_route(r, "POST", "/h3_templates/delete", templates_delete)
        _add_route(r, "POST", "/h3_templates/open", templates_open)
        # 模型/LoRA 下拉清单(按文件夹分组 + 架构名)
        _add_route(r, "POST", "/h3_picks/models", picks_models)
        _add_route(r, "POST", "/h3_picks/loras", picks_loras)
        # 配置包(让三份文档跟着工作流走)
        _add_route(r, "POST", "/h3_bundle/export", bundle_export)
        _add_route(r, "POST", "/h3_bundle/import", bundle_import)
        _add_route(r, "POST", "/h3_bundle/status", bundle_status)
        # V15:对文件做的那一对(导出=工作流→文件并打开;导入=本机→工作流)
        _add_route(r, "POST", "/h3_bundle/save_file", bundle_save_file)
        _add_route(r, "POST", "/h3_bundle/load_into_workflow", bundle_load_into_workflow)
        # V21:功能列表/导出功能列表/导入功能列表
        _add_route(r, "POST", "/h3_bundle/open_file", bundle_open_file)
        _add_route(r, "POST", "/h3_bundle/save_templates_to_local", bundle_save_templates_to_local)
        # AI 自动补全(本地 Ollama + Civitai 哈希 + 元数据)
        _add_route(r, "GET", "/h3_ai_notes/config", ai_notes_config)
        _add_route(r, "POST", "/h3_ai_notes/config", ai_notes_config)
        _add_route(r, "POST", "/h3_ai_notes/enrich", ai_notes_enrich)
        # 可视化选择器:封面图读取 / 粘贴上传 / C站健康图一键拉取 / 目录与文件管理
        _add_route(r, "GET", "/h3_picker/cover", picker_get_cover)
        _add_route(r, "POST", "/h3_picker/upload_cover", picker_upload_cover)
        _add_route(r, "POST", "/h3_picker/civitai_sync", picker_civitai_sync)
        _add_route(r, "POST", "/h3_picker/triggers", picker_triggers)
        _add_route(r, "POST", "/h3_picker/fetch_trigger", picker_fetch_trigger)
        _add_route(r, "POST", "/h3_picker/batch_triggers", picker_batch_triggers)
        _add_route(r, "GET", "/h3_picker/list_files", picker_list_files)
        _add_route(r, "POST", "/h3_picker/mkdir", picker_mkdir)
        _add_route(r, "POST", "/h3_picker/rmdir", picker_rmdir)
        _add_route(r, "POST", "/h3_picker/rename_dir", picker_rename_dir)
        _add_route(r, "POST", "/h3_picker/move_item", picker_move_item)
        _add_route(r, "GET", "/h3_picker/civitai_url", picker_civitai_url)
        _add_route(r, "POST", "/h3_picker/civitai_updates_cache", picker_civitai_updates_cache)
        _add_route(r, "POST", "/h3_picker/civitai_check_updates", picker_civitai_check_updates)
        _REGISTERED = True
        print("[H3 Smart LoRA] HTTP 接口已注册: "
              "/h3_lora_notes/open, /reload, /query, /save, /h3_watermark, "
              "/h3_model_notes/open, /reload, /query, /save, "
              "/h3_templates/list, /get, /save, /delete, /open, "
              "/h3_picks/models, /h3_picks/loras, "
              "/h3_bundle/export, /import, /status, /save_file, /load_into_workflow")
        return True
    except Exception as e:
        print(f"[H3 Smart LoRA] HTTP 接口注册失败(将自动重试): {e}")
        _start_retry()
        return False


# 兼容旧接口名
register = register_routes
