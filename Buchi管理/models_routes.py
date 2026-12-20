# -*- coding: utf-8 -*-
"""
Buchi管理 - 模型管理后端路由（S2）
====================================
只读扫描 ComfyUI `models/` 下的真实模型文件；个人资料与主插件
`智能模型路由/model_notes_db.py` **共用同一份** `model_notes.json`。

⚠ 兼容性硬约束（该文件主插件也在读写，2026-11-13 起已存在 12KB 数据）：
    - 结构：{key: string | {notes, note, aliases, auto_notes, ...}}，
      允许外层再包一层 {"models": {...}}（主插件两种都认）
    - key 归一化规则与主插件一致：小写 + 去后缀 + 去空白
    - 主键用**文件名**（basename），不用相对路径 —— 否则与主插件分裂成两条资料
    - 值是字符串（最简写法）时按「只有备注」解析，写入时升级为 dict 但保留原语义
    - 只写 notes / usage / recommended_params，绝不碰 aliases / auto_* 等主插件字段

扫描规则（动态，不硬编码目录名）：
    1. 遍历 models/ 一级目录，排除 loras / image / configs
    2. 后缀白名单（大小写不敏感）
    3. 跳过无后缀文件（put_xxx_here）、预览图 / sidecar
    4. 过滤后为 0 的目录不进树
    5. 绝不同步计算哈希，绝不写 / 改名 / 删除任何模型文件
"""
import os
import threading
import time

try:
    import folder_paths
    from server import PromptServer
    from aiohttp import web
except Exception:
    folder_paths = None
    PromptServer = None
    web = None

try:  # 作为包的一部分加载（ComfyUI 正常路径）
    from . import storage
    from . import covers
    from . import detail_routes
except ImportError:  # 离线单测直接跑本文件
    import storage
    import covers
    import detail_routes

#: 严格后缀白名单
MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".pkl")

#: 顶层排除目录（小写比较）
EXCLUDE_TOP = {"loras", "image", "configs"}

#: 「大模型」白名单 —— 只扫这两个顶层目录（用户 2026-12-11 定）
#: diffusion_models = 实际底模（Krea2 / Moss / Qwen / Minimax_H3 等）
#: checkpoints     = 完整大模型
#: vae / text_encoders / clip_projections / detection / upscale_models /
#: ultralytics / insightface / sams / LLM / taehv / vosr2 / semantic_bridge /
#: latent_upscale_models / SEEDVR2 等组件类目录一律不计入。
TOP_ONLY = {"diffusion_models"}

#: 归一化时剥离的后缀（与主插件 model_notes_db._normalize_key 对齐，并补齐本插件支持的后缀）
_NORM_EXTS = (".safetensors", ".ckpt", ".pt", ".bin", ".pth", ".gguf", ".onnx", ".pkl")

_WRITE_LOCK = threading.Lock()

#: 重复检测防重入锁（非阻塞）：扫描进行中的重复请求直接返回 busy，
#: 避免两个 20 GB 级扫描并发抢盘、抢写同一份缓存。
_DUPS_LOCK = threading.Lock()


def _warn(msg):
    print("[Buchi 模型] %s" % msg)


# ---------------- 路径 ----------------
def models_root():
    """models/ 根目录。"""
    if folder_paths is not None:
        p = getattr(folder_paths, "models_dir", None)
        if p and os.path.isdir(p):
            return os.path.abspath(p)
        for key in ("checkpoints", "diffusion_models", "vae"):
            try:
                paths = folder_paths.get_folder_paths(key)
            except Exception:
                continue
            if paths:
                return os.path.abspath(os.path.dirname(paths[0]))
    return os.path.join(storage.comfy_root(), "models")


def _size_text(n):
    if n >= 1024 ** 3:
        return "%.2fG" % (n / 1024 ** 3)
    if n >= 1024 ** 2:
        return "%.0fM" % (n / 1024 ** 2)
    return "%dK" % max(1, n // 1024)


# ---------------- 扫描 ----------------
def _scan_models():
    """只读扫描，返回 ([{rel, full, name, stem, type, subdir, ext, size, mtime}], root)。"""
    root = models_root()
    if not root or not os.path.isdir(root):
        _warn("models 根目录不存在：%s" % root)
        return [], root
    items = []
    for top in sorted(os.listdir(root)):
        low = top.lower()
        if low in EXCLUDE_TOP:
            continue
        if low not in TOP_ONLY:          # 只认「大模型」两个目录
            continue
        top_path = os.path.join(root, top)
        if not os.path.isdir(top_path):
            continue
        for cur, dirs, names in os.walk(top_path):
            dirs.sort()
            for n in sorted(names):
                ext = os.path.splitext(n)[1].lower()
                if not ext or ext not in MODEL_EXTS:
                    continue
                full = os.path.join(cur, n)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                rel = os.path.relpath(full, root).replace("\\", "/")
                sub = os.path.relpath(cur, top_path).replace("\\", "/")
                items.append({
                    "rel": rel,
                    "full": full,
                    "name": n,
                    "stem": os.path.splitext(n)[0],
                    "type": top,
                    "subdir": "" if sub == "." else sub,
                    "ext": ext,
                    "size": st.st_size,
                    "mtime": st.st_mtime,
                    "mtime_ns": st.st_mtime_ns,
                })
    items.sort(key=lambda x: (x["type"].lower(), x["rel"].lower()))
    return items, root


def _tree_of(items):
    tree = {}
    for it in items:
        t = it["type"]
        node = tree.setdefault(t, {"type": t, "count": 0, "subs": {}})
        node["count"] += 1
        s = it["subdir"] or ""
        node["subs"][s] = node["subs"].get(s, 0) + 1
    out = []
    for t in sorted(tree, key=lambda x: (-tree[x]["count"], x.lower())):
        n = tree[t]
        subs = [{"dir": k, "name": k or "(根)", "count": v}
                for k, v in sorted(n["subs"].items(), key=lambda kv: (-kv[1], kv[0]))]
        out.append({"type": t, "name": t, "count": n["count"], "subs": subs})
    return out


# ---------------- 个人资料（与主插件共用 model_notes.json） ----------------
def _norm_key(k):
    """与主插件 model_notes_db._normalize_key 等价：小写 + 去后缀 + 去空白。"""
    k = str(k).strip().lower()
    for ext in _NORM_EXTS:
        if k.endswith(ext):
            k = k[: -len(ext)]
            break
    return k.strip()


def _core_of(raw):
    """支持主插件两种写法：平铺，或外层包 {"models": {...}}。"""
    if isinstance(raw, dict) and isinstance(raw.get("models"), dict):
        return raw["models"]
    return raw if isinstance(raw, dict) else {}


def _view_of(val):
    """把 string / dict 统一成 {notes, hasManual, usage, params, autoNotes}。"""
    if isinstance(val, str):
        n = val.strip()
        return {"notes": n, "hasManual": bool(n), "usage": "", "params": "",
                "autoNotes": "", "aliases": []}
    if isinstance(val, dict):
        manual = str(val.get("notes", val.get("note", "")) or "").strip()
        auto = str(val.get("auto_notes") or "").strip()
        aliases = val.get("aliases") or []
        if isinstance(aliases, str):
            aliases = [aliases]
        return {
            "notes": manual or auto,
            "hasManual": bool(manual),
            "usage": str(val.get("usage") or "").strip(),
            "params": str(val.get("recommended_params") or "").strip(),
            "autoNotes": auto,
            "aliases": aliases,
        }
    return {"notes": "", "hasManual": False, "usage": "", "params": "",
            "autoNotes": "", "aliases": []}


def _index(core):
    """返回 {归一化key: (原始key, 值)}。同归一化键时保留首个（与主插件一致）。"""
    idx = {}
    for k, v in core.items():
        if str(k).startswith("_"):
            continue
        nk = _norm_key(k)
        if nk and nk not in idx:
            idx[nk] = (k, v)
    return idx


def _find_key(core, name):
    """为某模型文件名找已存在的条目原始 key。先精确，再唯一/最长包含（与主插件同思路但更保守）。"""
    nk = _norm_key(name)
    if not nk:
        return None
    exact, fuzzy = None, []
    for k in core:
        if str(k).startswith("_"):
            continue
        kn = _norm_key(k)
        if not kn:
            continue
        if kn == nk:
            exact = k
            break
        if kn in nk or nk in kn:
            fuzzy.append((len(kn), k))
    if exact is not None:
        return exact
    if not fuzzy:
        return None
    fuzzy.sort(reverse=True)
    best_len = fuzzy[0][0]
    same = [k for L, k in fuzzy if L == best_len]
    return same[0] if len(same) == 1 else None   # 多个同样长的不猜，宁可新增


# ---------------- 路由 ----------------
#: 快筛取样长度：每文件只读「头 1MB + 尾 1MB」，与体积一起作为一级指纹。
#: 内容相同 ⇒ 体积相同且头尾相同（无假阴性）；头尾不同 ⇒ 必定不是重复，无需读全文件。
QUICK_BYTES = 1024 * 1024


def _sha256(path, chunk=8 * 1024 * 1024):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def _quick_sig(path, size, bs=QUICK_BYTES):
    """一级指纹：体积 + 头 bs 字节 + 尾 bs 字节。

    只做顺序两次 read，不扫全文件；77GB 的模型库总耗时以秒计。
    """
    import hashlib
    h = hashlib.sha256()
    h.update(b"%d:" % size)
    with open(path, "rb") as f:
        h.update(f.read(bs))
        if size > bs * 2:
            f.seek(size - bs)
            h.update(f.read(bs))
    return h.hexdigest()


def _load_hash_cache():
    try:
        d = storage.read_json_strict(storage.model_hash_cache_path())
    except Exception as e:
        _warn("模型哈希缓存不可读，将重建：%s" % e)
        return {}
    return d if isinstance(d, dict) else {}


def _cache_entry(cache, it):
    """严格校验 size 与 mtime_ns 同时相等才命中；旧/缺字段一律视为未命中。"""
    hit = cache.get(it["rel"])
    if not isinstance(hit, dict):
        return None
    if hit.get("size") != it["size"]:
        return None
    if hit.get("mtime_ns") != it["mtime_ns"]:
        return None
    return hit


def _digest_of(hit, key):
    v = str((hit or {}).get(key) or "").strip().lower()
    return v if len(v) == 64 else ""


def _flush_cache(cache):
    try:
        storage.atomic_write_json(storage.model_hash_cache_path(), cache,
                                  indent=2, backup=False)
        return True
    except Exception as e:
        _warn("哈希缓存写入失败（不影响本次结果，下次会重算）：%s" % e)
        return False


def _compute_dups(force=False):
    """同步执行的重复检测（由 asyncio.to_thread 调用，避免阻塞事件循环）。

    三级漏斗，越往后越贵：
        1) 体积分组        —— 体积唯一直接跳过（免费）
        2) 头尾指纹        —— 只读 2MB，不同即淘汰（秒级）
        3) 全量 SHA256     —— 只对头尾都一样的文件算（真重复候选）
    缓存在**每个文件算完就增量落盘**，中断/关服后重启可续算，不会从零重来。
    """
    items, _ = _scan_models()
    by_size = {}
    for it in items:
        by_size.setdefault(it["size"], []).append(it)

    cache = {} if force else _load_hash_cache()
    cache_keys_at_start = set(cache.keys())
    groups = []
    skipped = 0
    quick_done = 0
    full_done = 0
    cache_dirty = False
    last_flush = time.time()

    def touch(it, **kv):
        """写入/更新缓存条目并标记待落盘。"""
        nonlocal cache_dirty
        e = cache.get(it["rel"])
        if not isinstance(e, dict):
            e = {}
        e.update({"size": it["size"], "mtime_ns": it["mtime_ns"],
                  "updated_at": time.strftime("%Y-%m-%d %H:%M:%S")})
        e.update(kv)
        cache[it["rel"]] = e
        cache_dirty = True

    for size, group in by_size.items():
        if len(group) < 2:
            skipped += len(group)
            # 体积唯一的文件也要记档：下次只看新增/改动，不再重复判断
            for it in group:
                if _cache_entry(cache, it) is None:
                    touch(it)
            continue

        # ---- 第二级：头尾指纹 ----
        quick_buckets = {}
        for it in group:
            hit = _cache_entry(cache, it)
            qh = _digest_of(hit, "qh")
            if not qh:
                try:
                    qh = _quick_sig(it["full"], size)
                    quick_done += 1
                    touch(it, qh=qh)
                except Exception as e:
                    _warn("指纹计算失败 %s: %s" % (it["rel"], e))
                    continue
            quick_buckets.setdefault(qh, []).append(it)

        # ---- 第三级：只对指纹相同的候选算全量 ----
        for qh, cand in quick_buckets.items():
            if len(cand) < 2:
                continue
            buckets = {}
            for it in cand:
                hit = _cache_entry(cache, it)
                sha = _digest_of(hit, "sha256")
                if not sha:
                    try:
                        sha = _sha256(it["full"])
                        full_done += 1
                        touch(it, sha256=sha)
                    except Exception as e:
                        _warn("哈希计算失败 %s: %s" % (it["rel"], e))
                        continue
                buckets.setdefault(sha, []).append(it)
            for sha, lst in buckets.items():
                if len(lst) > 1:
                    groups.append({
                        "sha": sha[:16],
                        "size": size,
                        "sizeText": _size_text(size),
                        "wasted": _size_text(size * (len(lst) - 1)),
                        "items": [{
                            "id": x["rel"],
                            "name": x["name"],
                            "type": x["type"],
                            "sizeText": _size_text(x["size"]),
                            "mtime": time.strftime("%Y-%m-%d %H:%M",
                                                   time.localtime(x["mtime"])),
                            "fullPath": x["full"],
                        } for x in lst],
                    })

        # 增量落盘：每 3 秒一次，中断也不会白算
        if cache_dirty and (time.time() - last_flush) > 3:
            if _flush_cache(cache):
                cache_dirty = False
                last_flush = time.time()

    by_name = {}
    for it in items:
        by_name.setdefault(_norm_key(it["name"]), []).append(it)
    same_name = []
    for nk, lst in by_name.items():
        if len(lst) > 1:
            same_name.append({
                "name": lst[0]["name"],
                "count": len(lst),
                "items": [{"id": x["rel"], "fullPath": x["full"]} for x in lst],
            })

    if cache_dirty:
        _flush_cache(cache)

    # 缓存里已失效的条目（文件被删/改名）顺手清掉，避免缓存无限膨胀
    live = {it["rel"] for it in items}
    stale = [k for k in cache if k not in live]
    if stale:
        for k in stale:
            cache.pop(k, None)
        _flush_cache(cache)

    groups.sort(key=lambda g: -g["size"])
    return {
        "ok": True,
        "totalFiles": len(items),
        "newFiles": len([it for it in items if it["rel"] not in cache_keys_at_start]),
        "quickHashedThisRun": quick_done,
        "fullHashedThisRun": full_done,
        "skippedUnique": skipped,
        "cached": len([1 for it in items if _cache_entry(cache, it)]),
        "dupGroups": groups,
        "sameNameGroups": same_name,
        "cachePath": storage.model_hash_cache_path(),
        "note": "只读扫描，插件不执行任何删除或改名",
    }


def register_model_routes():
    if PromptServer is None or web is None:
        _warn("PromptServer / aiohttp 不可用，模型路由未注册")
        return

    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/models/cover")
    async def buchi_mgr_models_cover(request):
        """按相对路径返回模型本地封面（同目录 .preview.png 或内嵌缩略图）。

        只读，不联网；找不到返回 404。rel 只用于定位文件，路径做越界防护。
        """
        rel = (request.query.get("rel") or "").strip().replace("\\", "/")
        if not rel:
            return web.Response(status=400, text="missing rel")
        root = models_root()
        # 越界防护：解析后的绝对路径必须落在 models_root 内
        full = os.path.abspath(os.path.join(root, *rel.split("/")))
        if not (full == root or full.startswith(root + os.sep)) or not os.path.isfile(full):
            return web.Response(status=404, text="not found")
        slot = (request.query.get("slot") or "").strip().lower()
        data, mime = covers.get_user_cover_bytes(full) if slot == "user" else covers.get_cover_bytes(full)
        if data is None:
            return web.Response(status=404, text="no cover")
        w_raw = (request.query.get("w") or "").strip()
        if w_raw:
            try:
                from . import thumb_cache
            except Exception:
                import thumb_cache  # type: ignore
            try:
                st_sig = f"model|{rel}|{slot}|{os.path.getmtime(full)}"
                td, tm = thumb_cache.get_or_build_webp_bytes(data, st_sig, max_width=int(w_raw))
                if td:
                    return web.Response(body=td, content_type=tm, headers={"Cache-Control": "public, max-age=86400"})
            except Exception:
                pass
        return web.Response(body=data, content_type=mime, headers={"Cache-Control": "public, max-age=3600"})

    _model_list_cache = {"ts": 0.0, "payload": None}

    @routes.get("/buchi_mgr/models/list")
    async def buchi_mgr_models_list(request):
        force = str(request.query.get("force") or "").strip().lower() in ("1", "true", "yes")
        now = time.time()
        if not force and _model_list_cache["payload"] is not None and (now - _model_list_cache["ts"]) < 60.0:
            return web.json_response(_model_list_cache["payload"])
        items, root = _scan_models()
        try:
            raw = storage.read_json_strict(storage.model_notes_path())
            notes_err = ""
        except Exception as e:
            raw, notes_err = {}, str(e)
            _warn("模型资料读取失败（已保护原文件）：%s" % e)
        core = _core_of(raw)
        idx = _index(core)

        # 同名文件计数（备注按文件名共享，需在 UI 提示）
        name_cnt = {}
        for it in items:
            nk = _norm_key(it["name"])
            name_cnt[nk] = name_cnt.get(nk, 0) + 1

        out = []
        noted = 0
        for it in items:
            nk = _norm_key(it["name"])
            hit = idx.get(nk)
            val = hit[1] if hit else None
            v = _view_of(val) if val is not None else _view_of("")
            has = bool(v["notes"].strip() or v["usage"] or v["params"])
            if has:
                noted += 1
            out.append({
                "id": it["rel"],
                "rel": it["rel"],
                "name": it["name"],
                "stem": it["stem"],
                "type": it["type"],
                "subdir": it["subdir"],
                "ext": it["ext"],
                "size": it["size"],
                "sizeText": _size_text(it["size"]),
                "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(it["mtime"])),
                "notes": v["notes"],
                "usage": v["usage"],
                "recommendedParams": v["params"],
                "hasNotes": has,
                "hasManual": v["hasManual"],
                "noteKey": hit[0] if hit else "",
                "sharedName": name_cnt.get(nk, 1) > 1,
                "hasCover": covers.has_local_cover(it["full"]),
                "civitaiUrl": detail_routes.get_civitai_url(it["full"], "model"),
            })

        payload = {
            "ok": True,
            "total": len(out),
            "noted": noted,
            "modelsRoot": root,
            "tree": _tree_of(items),
            "models": out,
            "notesPath": storage.model_notes_path(),
            "notesReady": os.path.isfile(storage.model_notes_path()),
            "notesError": notes_err,
            "exts": list(MODEL_EXTS),
            "excludeTop": sorted(EXCLUDE_TOP),
            "topOnly": sorted(TOP_ONLY),
            "noteRule": "主键=文件名（与主插件 model_notes.json 共用，同名文件共享一份备注）",
        }
        _model_list_cache["ts"] = time.time()
        _model_list_cache["payload"] = payload
        return web.json_response(payload)

    @routes.post("/buchi_mgr/models/meta")
    async def buchi_mgr_models_meta(request):
        _model_list_cache["ts"] = 0.0
        _model_list_cache["payload"] = None
        """保存用户手写资料（notes / usage / recommended_params）。

        与主插件共用条目：命中已有 key 就原地更新（保留 aliases / auto_*），
        未命中才按完整文件名新增。未传字段不删、不清空。
        """
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)
        rel = str(body.get("id") or "").strip().replace("\\", "/")
        fields = body.get("fields") or {}
        if not rel:
            return web.json_response({"ok": False, "error": "missing id"}, status=400)
        if not isinstance(fields, dict):
            return web.json_response({"ok": False, "error": "fields must be object"}, status=400)

        if "recommendedParams" in fields and "recommended_params" not in fields:
            fields["recommended_params"] = fields.get("recommendedParams")
        patch = {k: v for k, v in fields.items() if k in storage.USER_FIELDS}
        if not patch:
            return web.json_response({"ok": False, "error": "no whitelisted field"}, status=400)

        basename = os.path.basename(rel)
        path = storage.model_notes_path()
        with _WRITE_LOCK:
            try:
                raw = storage.read_json_strict(path)   # 缺失 -> {}；损坏/权限 -> 抛错
            except Exception as e:
                return web.json_response(
                    {"ok": False, "error": "模型备注文档不可读（已保护原文件）：%s" % e}, status=500)
            if not isinstance(raw, dict):
                return web.json_response({"ok": False, "error": "文档顶层不是 JSON 对象"}, status=500)

            core = _core_of(raw)
            key = _find_key(core, basename)
            matched = bool(key)
            if not matched:
                key = basename
            old = core.get(key)

            # 字符串值（主插件最简写法）升级为 dict，但把原备注交给同一套白名单处理
            if isinstance(old, str):
                entry = {}
                if old.strip():
                    entry["notes"] = old.strip()
            elif isinstance(old, dict):
                entry = old
            else:
                entry = {}

            changed = storage.apply_user_fields(entry, patch, overwrite_empty=True)
            core[key] = entry
            try:
                storage.atomic_write_json(path, raw, indent=2, backup=True)
            except Exception as e:
                return web.json_response({"ok": False, "error": "写入失败：%s" % e}, status=500)

        # 立即通知已加载的智能模型路由 model_notes_db 刷新缓存并记录同步状态
        sync_ok = True
        sync_error = ""
        try:
            import sys as _sys
            for _mname, _mod in list(_sys.modules.items()):
                if _mname.endswith("model_notes_db") and hasattr(_mod, "reload_db"):
                    _mod.reload_db()
        except Exception as _se:
            sync_ok = False
            sync_error = str(_se)

        return web.json_response({"ok": True, "key": key, "matched": matched,
                                  "changed": changed, "path": path,
                                  "sync_ok": sync_ok, "sync_error": sync_error})

    @routes.post("/buchi_mgr/models/dups")
    async def buchi_mgr_models_dups(request):
        """体积预筛 → 仅同体积文件算 SHA256（带缓存）。严格只读，不删任何文件。

        ⚠ 大模型体积大（同体积组可能达数十 GB），哈希必须在**线程池**里跑，
        否则会阻塞 8188 的事件循环导致 ComfyUI 界面与队列卡死。
        """
        try:
            body = await request.json()
        except Exception:
            body = {}
        force = bool(body.get("force"))

        import asyncio
        if not _DUPS_LOCK.acquire(blocking=False):
            return web.json_response(
                {"ok": False, "busy": True, "message": "扫描进行中，请稍候"}, status=409)
        try:
            result = await asyncio.to_thread(_compute_dups, force)
        finally:
            _DUPS_LOCK.release()
        return web.json_response(result)
