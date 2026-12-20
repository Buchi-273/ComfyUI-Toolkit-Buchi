# -*- coding: utf-8 -*-
"""
relations_routes.py —— Buchi管理 V2.0 统一资源关联引擎（Phase 2）
=================================================================

建立工作流、模型、LoRA、插件之间的双向关联索引（只读扫描，带 60s TTL 缓存）：
  - 工作流 → 使用的模型、LoRA、插件、未知节点、缺失资源
  - 模型   → 被哪些工作流引用
  - LoRA   → 被哪些工作流引用
  - 插件   → 被哪些工作流引用（复用 plugins_routes 的精确节点归属）

对外路由：
  GET  /buchi_mgr/relations/summary?refresh=0
  GET  /buchi_mgr/relations/by_resource?kind=model|lora|workflow|plugin&name=<名称或相对路径>
  POST /buchi_mgr/relations/impact_check   { kind, name, action }
"""

import json
import os
import time

try:
    from server import PromptServer
    from aiohttp import web
except Exception:
    PromptServer = None
    web = None

try:
    import folder_paths
except Exception:
    folder_paths = None

try:
    from . import storage
    from . import plugins_routes
except ImportError:
    import storage
    import plugins_routes


_MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".sft", ".gguf")
_CACHE = {"ts": 0.0, "data": None}
_CACHE_TTL = 60.0


def _norm_base(name):
    """取文件名并小写，用于跨路径精确/宽松匹配。"""
    s = str(name or "").replace("\\", "/").strip()
    if not s:
        return ""
    return s.split("/")[-1].lower()


def _workflows_root():
    return os.path.join(storage.comfy_root(), "user", "default", "workflows")


def _local_resource_sets():
    """收集本地已存在的模型与 LoRA 文件名集合（用于准确区分模型/LoRA及判断缺失）。"""
    models_set = set()
    loras_set = set()
    if folder_paths is not None:
        for cat in ("checkpoints", "diffusion_models", "unet", "vae", "clip", "text_encoders", "controlnet", "upscale_models"):
            try:
                for f in folder_paths.get_filename_list(cat) or []:
                    models_set.add(_norm_base(f))
            except Exception:
                pass
        try:
            for f in folder_paths.get_filename_list("loras") or []:
                loras_set.add(_norm_base(f))
        except Exception:
            pass
    return models_set, loras_set


def _extract_strings_from_obj(obj, out_list):
    """递归提取字符串中可能是权重文件名的项。"""
    if isinstance(obj, str):
        low = obj.strip().lower()
        if any(low.endswith(ext) for ext in _MODEL_EXTS):
            out_list.append(obj.strip())
    elif isinstance(obj, list):
        for item in obj:
            _extract_strings_from_obj(item, out_list)
    elif isinstance(obj, dict):
        for v in obj.values():
            _extract_strings_from_obj(v, out_list)


def _parse_workflow_file(fp, rel_path, node_to_plugin, local_models, local_loras):
    """解析单个工作流 JSON，提取节点、插件、模型、LoRA 引用。"""
    info = {
        "rel": rel_path,
        "name": os.path.basename(rel_path),
        "node_count": 0,
        "node_types": [],
        "plugins": [],
        "unknown_nodes": [],
        "models": [],
        "loras": [],
        "missing_models": [],
        "missing_loras": [],
        "parse_error": "",
    }
    try:
        with open(fp, "r", encoding="utf-8", errors="ignore") as f:
            raw = json.load(f)
    except Exception as e:
        info["parse_error"] = str(e)
        return info

    nodes_iter = []
    if isinstance(raw, dict) and isinstance(raw.get("nodes"), list):
        for n in raw["nodes"]:
            if isinstance(n, dict):
                nodes_iter.append((str(n.get("type") or ""), n.get("widgets_values")))
    elif isinstance(raw, dict):
        for n in raw.values():
            if isinstance(n, dict) and n.get("class_type"):
                nodes_iter.append((str(n.get("class_type") or ""), n.get("inputs")))

    info["node_count"] = len(nodes_iter)
    nt_set = set()
    plugin_set = set()
    unknown_set = set()
    model_refs = {}  # base_lower -> original_str
    lora_refs = {}

    for ntype, payload in nodes_iter:
        if ntype:
            nt_set.add(ntype)
            p_name = node_to_plugin.get(ntype)
            if p_name:
                plugin_set.add(p_name)
            elif ntype not in ("Note", "Reroute", "PrimitiveNode", "MarkdownNote"):
                # 检查是否为 ComfyUI 内置节点
                if not plugins_routes._is_builtin_node(ntype) if hasattr(plugins_routes, "_is_builtin_node") else False:
                    unknown_set.add(ntype)

        found_files = []
        _extract_strings_from_obj(payload, found_files)
        is_lora_node = "lora" in ntype.lower()
        for fstr in found_files:
            base = _norm_base(fstr)
            if not base:
                continue
            if base in local_loras or (is_lora_node and base not in local_models):
                lora_refs[base] = fstr
            else:
                model_refs[base] = fstr

    info["node_types"] = sorted(nt_set)
    info["plugins"] = sorted(plugin_set)
    info["unknown_nodes"] = sorted(unknown_set)
    info["models"] = sorted(model_refs.values())
    info["loras"] = sorted(lora_refs.values())

    if local_models:
        info["missing_models"] = sorted([v for k, v in model_refs.items() if k not in local_models])
    if local_loras:
        info["missing_loras"] = sorted([v for k, v in lora_refs.items() if k not in local_loras])

    return info


def build_relations_index(force_refresh=False):
    now = time.time()
    if not force_refresh and _CACHE["data"] is not None and (now - _CACHE["ts"]) < _CACHE_TTL:
        return _CACHE["data"]

    wf_root = _workflows_root()
    node_to_plugin = {}
    try:
        if hasattr(plugins_routes, "_build_node_to_plugin_map"):
            node_to_plugin = plugins_routes._build_node_to_plugin_map()
    except Exception:
        node_to_plugin = {}

    local_models, local_loras = _local_resource_sets()

    workflows = {}        # rel -> info
    model_to_wfs = {}     # base_lower -> [{rel, name, raw_ref}]
    lora_to_wfs = {}      # base_lower -> [{rel, name, raw_ref}]
    plugin_to_wfs = {}    # plugin_name -> [{rel, name}]
    parse_errors = 0

    if os.path.isdir(wf_root):
        for dirpath, _, filenames in os.walk(wf_root):
            for fn in filenames:
                if not fn.lower().endswith(".json"):
                    continue
                fp = os.path.join(dirpath, fn)
                rel = os.path.relpath(fp, wf_root).replace("\\", "/")
                wf_info = _parse_workflow_file(fp, rel, node_to_plugin, local_models, local_loras)
                workflows[rel] = wf_info
                if wf_info["parse_error"]:
                    parse_errors += 1
                    continue

                for m in wf_info["models"]:
                    b = _norm_base(m)
                    model_to_wfs.setdefault(b, []).append({"rel": rel, "name": wf_info["name"], "ref": m})
                for l in wf_info["loras"]:
                    b = _norm_base(l)
                    lora_to_wfs.setdefault(b, []).append({"rel": rel, "name": wf_info["name"], "ref": l})
                for p in wf_info["plugins"]:
                    plugin_to_wfs.setdefault(p, []).append({"rel": rel, "name": wf_info["name"]})

    data = {
        "ts": now,
        "workflow_count": len(workflows),
        "parse_errors": parse_errors,
        "workflows": workflows,
        "model_to_wfs": model_to_wfs,
        "lora_to_wfs": lora_to_wfs,
        "plugin_to_wfs": plugin_to_wfs,
    }
    _CACHE["ts"] = now
    _CACHE["data"] = data
    return data


def query_by_resource(kind, name, force_refresh=False):
    idx = build_relations_index(force_refresh=force_refresh)
    kind = str(kind or "").strip().lower()
    raw_name = str(name or "").strip()

    if kind == "model":
        base = _norm_base(raw_name)
        wfs = idx["model_to_wfs"].get(base, [])
        return {
            "ok": True,
            "kind": "model",
            "name": raw_name,
            "workflows": wfs,
            "workflow_count": len(wfs),
            "unknown": idx["parse_errors"] > 0,
            "parse_errors": idx["parse_errors"],
        }

    if kind == "lora":
        base = _norm_base(raw_name)
        wfs = idx["lora_to_wfs"].get(base, [])
        return {
            "ok": True,
            "kind": "lora",
            "name": raw_name,
            "workflows": wfs,
            "workflow_count": len(wfs),
            "unknown": idx["parse_errors"] > 0,
            "parse_errors": idx["parse_errors"],
        }

    if kind == "plugin":
        wfs = idx["plugin_to_wfs"].get(raw_name, [])
        return {
            "ok": True,
            "kind": "plugin",
            "name": raw_name,
            "workflows": wfs,
            "workflow_count": len(wfs),
            "unknown": idx["parse_errors"] > 0,
            "parse_errors": idx["parse_errors"],
        }

    if kind == "workflow":
        rel_norm = raw_name.replace("\\", "/")
        wf = idx["workflows"].get(rel_norm)
        if wf is None:
            # 尝试按文件名兜底匹配
            for k, v in idx["workflows"].items():
                if v["name"] == os.path.basename(rel_norm):
                    wf = v
                    break
        if wf is None:
            return {"ok": True, "kind": "workflow", "name": raw_name, "found": False, "unknown": True}
        return {"ok": True, "kind": "workflow", "name": raw_name, "found": True, **wf}

    return {"ok": False, "error": f"不支持的资源类型: {kind}"}


def register_relation_routes():
    if PromptServer is None or web is None or PromptServer.instance is None:
        return False

    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/relations/summary")
    async def _rel_summary(request):
        try:
            refresh = request.query.get("refresh", "0") in ("1", "true", "yes")
            idx = build_relations_index(force_refresh=refresh)
            return web.json_response({
                "ok": True,
                "workflow_count": idx["workflow_count"],
                "parse_errors": idx["parse_errors"],
                "referenced_models": len(idx["model_to_wfs"]),
                "referenced_loras": len(idx["lora_to_wfs"]),
                "referenced_plugins": len(idx["plugin_to_wfs"]),
            })
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.get("/buchi_mgr/relations/by_resource")
    async def _rel_by_resource(request):
        try:
            kind = request.query.get("kind", "")
            name = request.query.get("name", "")
            refresh = request.query.get("refresh", "0") in ("1", "true", "yes")
            res = query_by_resource(kind, name, force_refresh=refresh)
            return web.json_response(res)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    @routes.post("/buchi_mgr/relations/impact_check")
    async def _rel_impact_check(request):
        try:
            body = await request.json()
            kind = str(body.get("kind") or "").strip().lower()
            name = str(body.get("name") or "").strip()
            action = str(body.get("action") or "delete").strip().lower()
            res = query_by_resource(kind, name, force_refresh=False)
            wfs = res.get("workflows", [])
            unknown = bool(res.get("unknown", False))
            has_risk = len(wfs) > 0 or unknown
            if len(wfs) > 0:
                warning = f"该资源被 {len(wfs)} 个工作流引用，执行「{action}」可能导致这些工作流缺失资源。"
            elif unknown:
                warning = f"部分工作流解析失败（{res.get('parse_errors', 0)} 个），无法确认是否完全无引用，请谨慎操作。"
            else:
                warning = "未在本地工作流库中发现引用。"
            return web.json_response({
                "ok": True,
                "kind": kind,
                "name": name,
                "action": action,
                "affected_workflows": wfs,
                "count": len(wfs),
                "unknown": unknown,
                "has_risk": has_risk,
                "warning": warning,
            })
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

    return True
