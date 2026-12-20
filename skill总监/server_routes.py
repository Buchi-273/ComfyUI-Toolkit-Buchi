# -*- coding: utf-8 -*-
"""HTTP 接口（前端控制台用）。前缀 /buchi_skill_director。

全部接真实逻辑，禁止演示数据。密钥在 GET 响应中遮蔽、绝不入日志。
"""
import asyncio
import json
import os
import traceback

from .core import (
    app_context,
    config_manager,
    llm_adapter,
    local_gguf as _local_gguf,
    progress as _progress,
    smart_router as _smart_router,
    workflow_inspector as _wf_inspector,
)  # 包内相对导入

from . import watermark as wm  # 水印权威副本（与其它 Buchi 插件同一套机制）

PREFIX = "/buchi_skill_director"


def _json(handler, data, status=200):
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.end_headers()
    handler.wfile.write(json.dumps(data, ensure_ascii=False).encode("utf-8"))


async def _body(request):
    """aiohttp：读取 JSON body（异常时返回空 dict）。"""
    try:
        raw = await request.read()
        data = json.loads(raw.decode("utf-8", "replace")) if raw else {}
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


# ---------------- 模型识别（阶段3 的第一阶段实现：文件名/节点类型/编码器组合规则匹配） ----------------

def _registry_data():
    path = os.path.join(app_context.REGISTRIES_DIR, "model_families.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _detect_analyze(payload):
    """payload.items: [{type, widgets[]}] 由前端从画布收集。
    返回分组识别结果 + 证据 + 置信（confirmed/guess/unknown）。只读，不加载模型。"""
    reg = _registry_data()
    families = reg.get("families", [])
    known_nodes = {k.lower(): v for k, v in reg.get("known_nodes", {}).items()
                   if not k.startswith("_")}
    widget_hints = reg.get("widget_hints", {})
    local_rules = ((reg.get("local_rules") or {}).get("families") or {})

    items = payload.get("items") or []
    model_hits = []   # (family_id, evidence, weight)
    loras = []        # {name, weight}
    clips = []        # 编码器文件名小写
    vae = []
    controlnets = []
    unknown_nodes = []

    def fam_by_id(fid):
        for fam in families:
            if fam.get("id") == fid:
                return fam
        return None

    def match_family_by_filename(fname, source_label):
        low = (fname or "").lower()
        if not low:
            return None
        # 用户本地规则优先
        for kw, fid in local_rules.items():
            if kw.lower() in low:
                fam = fam_by_id(fid)
                if fam:
                    return (fam, "本地识别规则命中「%s」→ %s" % (kw, fam.get("display_name", fid)), 3)
        best = None
        for fam in families:
            for hint in fam.get("filename_hints", []):
                if hint.lower() in low:
                    ev = "%s 文件名含「%s」" % (source_label, hint)
                    if best is None or len(hint) > len(best[2]):
                        best = (fam, ev, hint)
        if best:
            return (best[0], best[1], 2)
        return None

    for it in items:
        ntype = str(it.get("type") or "")
        widgets = it.get("widgets") or []
        tl = ntype.lower()
        cat = known_nodes.get(tl)
        # 控件名兜底（第三方节点）
        if cat is None:
            for w in widgets:
                if isinstance(w, str) and w in widget_hints:
                    cat = widget_hints[w]
                    break
        if cat == "model_loader":
            fname = next((w for w in widgets if isinstance(w, str) and w.lower().endswith((".safetensors", ".ckpt", ".pt", ".gguf"))), "")
            m = match_family_by_filename(fname, "主模型")
            if m:
                model_hits.append(m)
            else:
                model_hits.append((None, "主模型文件名不在注册表内（%s）" % (fname or "未知"), 0))
        elif cat == "lora_loader":
            fname = next((w for w in widgets if isinstance(w, str) and w.lower().endswith((".safetensors", ".pt"))), "")
            weight = next((w for w in widgets if isinstance(w, (int, float))), None)
            loras.append({"name": fname or "未知", "weight": weight, "type": "待确认",
                          "evidence": "LoraLoader 节点（%s）" % ntype})
        elif cat == "clip_loader":
            for w in widgets:
                if isinstance(w, str) and w.lower().endswith((".safetensors", ".pt", ".gguf")):
                    clips.append(w)
        elif cat == "vae_loader":
            fname = next((w for w in widgets if isinstance(w, str) and w.lower().endswith((".safetensors", ".pt"))), "")
            vae.append(fname or "未知")
        elif cat == "controlnet":
            controlnets.append(ntype)
        elif cat is None and ntype and not ntype.startswith(("Note", "Reroute", "Primitive", "PreviewImage", "SaveImage")):
            # 不认识的节点：列为未知项候选（只列加载器嫌疑：名字含 loader/load）
            if "loader" in tl or "load" in tl:
                unknown_nodes.append(ntype)

    # 汇总主模型家族：证据权重求和，取最高
    results = {"main_model": None, "loras": loras, "text_encoders": [], "vae": vae,
               "controlnet": controlnets, "unknown": unknown_nodes, "task_type": None}
    score = {}
    evidence = {}
    for fam, ev, w in model_hits:
        if fam is None:
            continue
        fid = fam.get("id")
        score[fid] = score.get(fid, 0) + w
        evidence.setdefault(fid, []).append(ev)
        # 编码器组合佐证
    clip_low = [c.lower() for c in clips]
    for fam in families:
        fid = fam.get("id")
        for combo in fam.get("clip_signatures", []):
            if combo and all(any(k.lower() in c for c in clip_low) for k in combo):
                score[fid] = score.get(fid, 0) + 2
                evidence.setdefault(fid, []).append(
                    "编码器组合 %s 符合 %s 条目" % ("+".join(combo), fam.get("display_name", fid)))
    for fam in families:
        fid = fam.get("id")
        for node in fam.get("companion_nodes", []):
            if any(node.lower() == t.lower() for t in [it.get("type") or "" for it in items]):
                score[fid] = score.get(fid, 0) + 2
                evidence.setdefault(fid, []).append("发现配套节点 %s" % node)

    if score:
        fid = max(score, key=lambda k: score[k])
        fam = fam_by_id(fid)
        evs = evidence.get(fid, [])
        conf = "confirmed" if score[fid] >= 3 else "guess"
        results["main_model"] = {
            "family_id": fid,
            "family": fam.get("display_name", fid) if fam else fid,
            "confidence": conf,
            "evidence": evs[:4],
        }
        task_map = {"image": "t2i", "video": "t2v"}
        if fam:
            results["task_type"] = (fam.get("task_types") or [None])[0]
    else:
        results["main_model"] = {
            "family_id": None, "family": None, "confidence": "unknown",
            "evidence": [e for _, e, w in model_hits if w == 0][:2] or ["未发现可识别的主模型加载节点"],
        }
    results["text_encoders"] = {
        "files": clips,
        "note": ("文本编码器内嵌于 checkpoint（未发现独立 CLIP 节点）" if not clips and clips is not None else ""),
    }
    return results


def register_routes():
    """挂到 ComfyUI 的 PromptServer。独立可导入（无 ComfyUI 时跳过）。"""
    try:
        from server import PromptServer
        from aiohttp import web
    except Exception:
        return  # 测试环境无 ComfyUI，跳过

    routes = PromptServer.instance.routes

    # ---------- 水印（权威副本在后端 watermark.py） ----------
    @routes.get(PREFIX + "/watermark")
    async def watermark_route(request):
        p = wm.payload()
        if not p["ok"]:
            print("[Buchi Skill Director] !! 水印下发失败:文案已被修改(%s != %s)"
                  % (p["actual_hash"], p["expect_hash"]))
        return web.json_response(p, dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 执行进度（前端轮询，画在节点底部） ----------
    @routes.get(PREFIX + "/progress")
    async def progress_route(request):
        nid = request.query.get("node_id", "")
        return web.json_response({"progress": _progress.get(nid) if nid else None},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- Skill ----------
    @routes.get(PREFIX + "/skills")
    async def skills_get(request):
        reg = app_context.registry()
        return web.json_response({
            "skills": reg.all_entries(),
            "stats": reg.stats(),
            "scan_error": reg.last_scan_error,
        }, dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/skills/rescan")
    async def skills_rescan(request):
        reg = app_context.registry()
        reg.rescan()
        return web.json_response({"ok": reg.last_scan_error is None,
                                  "error": reg.last_scan_error,
                                  "stats": reg.stats()},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/skills/toggle")
    async def skills_toggle(request):
        data = await _body(request)
        sid = str(data.get("id", ""))
        reg = app_context.registry()
        err = reg.set_enabled(sid, bool(data.get("enabled")))
        return web.json_response({"ok": err is None, "error": err, "stats": reg.stats()},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/skills/create")
    async def skills_create(request):
        data = await _body(request)
        reg = app_context.registry()
        err = reg.create_skill(
            skill_id=str(data.get("id", "")).strip(),
            name=str(data.get("name", "")).strip() or str(data.get("id", "")).strip(),
            description=str(data.get("description", "")).strip(),
            task_type=str(data.get("task_type", "prompt_optimization")),
            input_type=str(data.get("input_type", "text")),
        )
        return web.json_response({"ok": err is None, "error": err, "stats": reg.stats()},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/skills/open_dir")
    async def skills_open_dir(request):
        """在系统资源管理器中打开 skills 目录（真实行为）。"""
        import subprocess
        import sys
        path = app_context.SKILLS_DIR
        os.makedirs(path, exist_ok=True)
        try:
            if sys.platform == "win32":
                os.startfile(path)  # noqa
            elif sys.platform == "darwin":
                subprocess.Popen(["open", path])
            else:
                subprocess.Popen(["xdg-open", path])
            return web.json_response({"ok": True},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        except OSError as e:
            return web.json_response({"ok": False, "error": str(e)},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.get(PREFIX + "/skills/file")
    async def skills_file(request):
        sid = request.query.get("id", "")
        info, why = app_context.registry().get(sid) if sid else (None, "缺少 id")
        # 异常文件也允许看内容（排查用）：直接按目录读
        path = os.path.join(app_context.SKILLS_DIR, sid, "SKILL.md")
        if not os.path.isfile(path):
            return web.json_response({"ok": False, "error": why or "文件不存在"},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        try:
            with open(path, "r", encoding="utf-8") as f:
                content = f.read()
            return web.json_response({"ok": True, "path": path, "content": content},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        except OSError as e:
            return web.json_response({"ok": False, "error": str(e)},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 配置 ----------
    @routes.get(PREFIX + "/config")
    async def config_get(request):
        cfg = config_manager.masked(app_context.config())
        return web.json_response({"ok": True, "config": cfg},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/config")
    async def config_post(request):
        data = await _body(request)
        cfg, err = config_manager.save(app_context.CONFIG_DIR, data.get("config") or {})
        return web.json_response({"ok": err is None, "error": err,
                                  "config": config_manager.masked(cfg)},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/config/reset")
    async def config_reset(request):
        err = config_manager.reset(app_context.CONFIG_DIR)
        return web.json_response({"ok": err is None, "error": err,
                                  "config": config_manager.masked(app_context.config())},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 模型服务 ----------
    @routes.post(PREFIX + "/service/test")
    async def service_test(request):
        data = await _body(request)
        if data.get("config"):
            cfg, err = config_manager.save(app_context.CONFIG_DIR, data["config"])
            if err:
                return web.json_response({"ok": False, "error": err},
                                         dumps=lambda d: json.dumps(d, ensure_ascii=False))
        # 2026-11-30：区分「服务状态」与「模型是否真的生成」。
        # 「刷新模型列表」传 verify_generation=false，避免每次刷新都真调一次模型。
        verify = data.get("verify_generation", True) is not False
        result = app_context.executor().service_test(verify_generation=verify)
        _err = (result["error"] or {}).get("message") if result["error"] else None
        if result.get("verdict") == "degraded":
            _err = "模型未真正生成：" + ((result.get("generation") or {}).get("error") or "未知原因")
        app_context.log().append("(服务测试)",
                                 result["ok"] and result.get("verdict") != "degraded",
                                 result.get("latency_ms") or 0,
                                 error=_err, source="test")
        return web.json_response(result, dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 模型自动匹配（功能 → 模型） ----------
    @routes.get(PREFIX + "/skill/model")
    async def skill_model_get(request):
        sid = request.query.get("id", "")
        ex = app_context.executor()
        m = ex.resolve_model(sid)
        if m is None:
            return web.json_response({"ok": False, "error": "Skill 不存在或已停用：%s" % sid},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        cfg = app_context.config()
        models, err = llm_adapter.list_models(cfg)
        return web.json_response({"ok": True, "match": m, "available": models,
                                  "service_error": err},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/skill/model")
    async def skill_model_set(request):
        """手动覆盖某 Skill 的模型（会记住）；model 传空串 = 清除覆盖，回归自动匹配。"""
        data = await _body(request)
        sid = str(data.get("id", ""))
        model = str(data.get("model", "")).strip()
        info, why = app_context.registry().get(sid) if sid else (None, "缺少 id")
        if info is None:
            return web.json_response({"ok": False, "error": why or "Skill 不存在"},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        cfg = app_context.config()
        skill_models = dict(cfg.get("skill_models") or {})
        if model:
            hints = []
            try:
                with open(os.path.join(app_context.REGISTRIES_DIR, "model_match.json"),
                          "r", encoding="utf-8") as f:
                    hints = json.load(f).get("vision_model_hints") or []
            except (OSError, ValueError):
                pass
            low = model.lower()
            vision = any(h.lower() in low for h in hints)
            skill_models[sid] = {"model": model, "vision": vision}
        else:
            skill_models.pop(sid, None)
        cfg2, err = config_manager.save(app_context.CONFIG_DIR, {"skill_models": skill_models})
        if err:
            return web.json_response({"ok": False, "error": err},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        m = app_context.executor().resolve_model(sid, cfg2)
        return web.json_response({"ok": True, "match": m},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 执行 ----------
    _MAX_IMAGES = 4          # 单次最多几张图
    _MAX_IMAGE_B64 = 12 * 1024 * 1024  # 单张 base64 上限（约 9MB 原图）

    @routes.post(PREFIX + "/execute")
    async def execute(request):
        data = await _body(request)
        imgs = data.get("images")
        if not isinstance(imgs, list):
            imgs = []
        imgs = [str(x) for x in imgs if x][:_MAX_IMAGES]
        imgs = [x[:_MAX_IMAGE_B64] for x in imgs]
        result = app_context.executor().execute(
            skill_id=str(data.get("skill_id", "")),
            text=str(data.get("text", "")),
            max_tokens=data.get("max_tokens"),
            source="console",
            images=imgs,
        )
        return web.json_response(result, dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 日志 ----------
    @routes.get(PREFIX + "/logs")
    async def logs_get(request):
        limit = int(request.query.get("limit", "50"))
        status = request.query.get("status", "all")
        return web.json_response({
            "entries": app_context.log().recent(limit=limit, status=status),
            "stats": app_context.log().stats(),
        }, dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/logs/clear")
    async def logs_clear(request):
        err = app_context.log().clear()
        return web.json_response({"ok": err is None, "error": err},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    # ---------- 模型识别 ----------
    @routes.post(PREFIX + "/detect/analyze")
    async def detect_analyze(request):
        data = await _body(request)
        try:
            results = _detect_analyze(data)
            return web.json_response({"ok": True, "result": results},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        except Exception as e:
            traceback.print_exc()
            return web.json_response({"ok": False, "error": str(e)},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.post(PREFIX + "/detect/override")
    async def detect_override(request):
        data = await _body(request)
        fam = str(data.get("family_id", "")).strip()
        save_rule = bool(data.get("save_rule"))
        fname = str(data.get("filename", "")).strip()
        path = os.path.join(app_context.REGISTRIES_DIR, "model_families.json")
        try:
            with open(path, "r", encoding="utf-8") as f:
                reg = json.load(f)
        except (OSError, ValueError):
            return web.json_response({"ok": False, "error": "注册表读取失败"},
                                     dumps=lambda d: json.dumps(d, ensure_ascii=False))
        if save_rule and fname:
            reg.setdefault("local_rules", {}).setdefault("families", {})[fname] = fam
            try:
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(reg, f, ensure_ascii=False, indent=2)
            except OSError as e:
                return web.json_response({"ok": False, "error": "本地规则写入失败：%s" % e},
                                         dumps=lambda d: json.dumps(d, ensure_ascii=False))
        # 仅本次有效：直接返回一个"已确认"结果
        families = reg.get("families", [])
        fam_name = next((x.get("display_name") for x in families if x.get("id") == fam), fam)
        return web.json_response({"ok": True, "family_id": fam, "family": fam_name,
                                  "confidence": "confirmed",
                                  "evidence": ["用户手动指定%s" % ("，已保存为本地规则" if save_rule else "（仅本次有效）")]},
                                 dumps=lambda d: json.dumps(d, ensure_ascii=False))

    @routes.get(PREFIX + "/local_models")
    async def local_models_get(request):
        """热扫描 ComfyUI/models/LLM/*.gguf，无需重启即可刷新「本地模型」下拉框。"""
        models = _local_gguf.list_gguf_models()
        return web.json_response(
            {
                "ok": True,
                "auto_option": _local_gguf.AUTO_MODEL_OPTION,
                "models": [_local_gguf.AUTO_MODEL_OPTION] + (models or ["（未在 models/LLM 找到 .gguf）"]),
            },
            dumps=lambda d: json.dumps(d, ensure_ascii=False),
        )

    @routes.post(PREFIX + "/inspect_workflow")
    async def inspect_workflow(request):
        """实时感知当前 ComfyUI 画布上的底模家族、管线类型(T2I/I2I/Edit/T2V/I2V/FLF2V)与已启用 LoRA 触发词。"""
        data = await _body(request)
        try:
            wf = data.get("workflow") if isinstance(data.get("workflow"), dict) else None
            pr = data.get("prompt") if isinstance(data.get("prompt"), dict) else None
            self_id = data.get("self_id")
            text_hint = str(data.get("text") or "")
            task_mode = str(data.get("task_mode") or "自动")
            ctx = _wf_inspector.inspect_graph(
                prompt_dict=pr,
                workflow_dict=wf,
                self_unique_id=self_id,
                load_triggers=bool(data.get("load_triggers", True)),
            )
            # 0ms 本地规则预判推荐 Skill 与本地模型（不调用 LLM）
            rec_skill = ""
            rec_model = ""
            rec_model_reason = ""
            try:
                plan = _smart_router.route_skill(
                    text=text_hint or "preview",
                    requirement=None,
                    has_image=bool(data.get("has_image")),
                    task_mode=task_mode,
                    manual_skill_id="",
                    wf_ctx=ctx,
                    registry=app_context.registry(),
                    enable_llm_router=False,
                )
                steps = plan.get("steps") or []
                rec_skill = steps[-1] if steps else ""
                m_rel, m_why = _local_gguf.select_best_gguf(
                    wf_ctx=ctx,
                    text=text_hint,
                    has_image=bool(data.get("has_image")),
                    task_mode=task_mode,
                    skill_ids=steps,
                )
                rec_model = os.path.basename(m_rel) if m_rel else ""
                rec_model_reason = m_why or ""
            except Exception:
                pass
            return web.json_response(
                {
                    "ok": True,
                    "context": ctx,
                    "summary": _wf_inspector.format_summary(ctx),
                    "recommended_skill": rec_skill,
                    "recommended_model": rec_model,
                    "recommended_model_reason": rec_model_reason,
                },
                dumps=lambda d: json.dumps(d, ensure_ascii=False),
            )
        except Exception as e:
            traceback.print_exc()
            return web.json_response(
                {"ok": False, "error": str(e)},
                dumps=lambda d: json.dumps(d, ensure_ascii=False),
            )

    @routes.post(PREFIX + "/quick_preview")
    async def quick_preview(request):
        """不触发下游生图/生视频节点，直接基于当前画布上下文在节点内试跑扩写并预览结果。"""
        data = await _body(request)
        try:
            from .director_nodes import SkillDirectorNode

            node_inst = SkillDirectorNode()
            wf = data.get("workflow") if isinstance(data.get("workflow"), dict) else None
            extra_pnginfo = {"workflow": wf} if wf else None

            def _run_sync():
                return node_inst.run(
                    输入文本=str(data.get("text") or ""),
                    任务模式=str(data.get("task_mode") or "自动"),
                    Skill选择=str(data.get("skill_choice") or "（自动：按画布与内容智能匹配）"),
                    模型服务=str(data.get("service_mode") or "本地 GGUF（直连）"),
                    超时秒=int(data.get("timeout") or 120),
                    输出长度=int(data.get("max_tokens") or 1024),
                    本地模型=str(data.get("local_model") or _local_gguf.AUTO_MODEL_OPTION),
                    用完释放显存=bool(data.get("unload_after", True)),
                    过滤思考过程=bool(data.get("filter_think", True)),
                    随机种子=int(data.get("seed") or 0),
                    感知画布上下文=bool(data.get("sense_canvas", True)),
                    自动融入LoRA触发词=bool(data.get("inject_lora", True)),
                    unique_id=str(data.get("self_id") or "") or None,
                    extra_pnginfo=extra_pnginfo,
                )

            out = await asyncio.to_thread(_run_sync)
            ui_arr = (out.get("ui") or {}).get("buchi_preview") or []
            res_tup = out.get("result") or ("", "", "")
            pos = str(ui_arr[0] if len(ui_arr) > 0 else res_tup[0])
            status = str(ui_arr[1] if len(ui_arr) > 1 else res_tup[1])
            neg = str(ui_arr[2] if len(ui_arr) > 2 else res_tup[2])
            wf_summary = str(ui_arr[3] if len(ui_arr) > 3 else "")
            return web.json_response(
                {
                    "ok": True,
                    "pos": pos,
                    "neg": neg,
                    "status": status,
                    "wf_summary": wf_summary,
                },
                dumps=lambda d: json.dumps(d, ensure_ascii=False),
            )
        except Exception as e:
            traceback.print_exc()
            return web.json_response(
                {"ok": False, "error": str(e)},
                dumps=lambda d: json.dumps(d, ensure_ascii=False),
            )

    print("[Buchi Skill Director] HTTP 接口已注册：%s/*" % PREFIX)

