# -*- coding: utf-8 -*-
"""
Buchi管理 - LoRA 库后端路由（S1 加固版）
=========================================
只读扫描 models/loras；备注库走 storage.py 统一解析（与主插件同一份）；
重复检测「体积预筛 + SHA256」，缓存放 cache/，**绝不删除或改名任何文件**。

S1 变化：
1. 备注库路径统一由 storage.py 解析，删除「回退旧 lora_notes.json / 插件目录」的危险兜底
2. 哈希缓存迁到 <数据根>/cache/，schema 升级为 size + mtime_ns + sha256 + updated_at
3. 备注防断链：文件名匹配不到时，用 sha256 反查同一份资料（文件改名/移动后仍能读回手写备注）
4. list 接口只读缓存，绝不同步计算哈希
5. 新增 POST /buchi_mgr/loras/meta（仅写用户字段白名单）
"""
import hashlib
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

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_EXTS = (".safetensors", ".ckpt", ".pt", ".bin")
_LEGACY_CACHE = os.path.join(_BASE_DIR, "buchi_mgr_loras_hash.json")  # 旧位置，仅用于提示，不再读写

_WRITE_LOCK = threading.Lock()

#: 重复检测防重入锁（非阻塞）：同一时刻只允许一次扫描，
#: 重复请求直接返回 busy，避免并发狂读磁盘 / 抢写缓存。
_DUPS_LOCK = threading.Lock()

# 目录 -> 底模名
_BASE_BY_DIR = {
    "krea2_lora": "Krea2",
    "z-image": "Z-Image",
    "z_image": "Z-Image",
    "qwen": "Qwen2.1",
    "minimax_h3": "MiniMax H3",
    "minimax-h3-image": "MiniMax H3",
    "moss": "MOSS",
    "flux-2-klein": "FLUX2-Klein",
}


# ---------------- 通用 ----------------
def _norm_key(k):
    k = str(k).strip().lower()
    for ext in _EXTS:
        if k.endswith(ext):
            k = k[: -len(ext)]
            break
    return k.strip()


def _warn(msg):
    print("[Buchi LoRA] %s" % msg)


def _notes_path_or_warn():
    """统一数据根下的备注库路径。缺失只告警，绝不回退旧文件。"""
    p = storage.lora_notes_path()
    if not os.path.isfile(p):
        _warn("备注库不存在：%s（不会回退到旧 lora_notes.json，请先确认数据根）" % p)
    return p


def _read_notes_raw():
    """读原始备注 JSON（保留全部字段与 _ 注释键）。损坏时抛异常。"""
    p = _notes_path_or_warn()
    if not os.path.isfile(p):
        return {}, p
    return storage.read_json_strict(p), p


def _core_of(raw):
    if isinstance(raw, dict) and isinstance(raw.get("loras"), dict):
        return raw["loras"]
    return raw if isinstance(raw, dict) else {}


def _load_notes():
    """归一化视图：{norm_key: {trigger, notes, weight, hasManual, confidence, source, sha256}}"""
    try:
        raw, _ = _read_notes_raw()
    except Exception as e:
        _warn("备注库读取失败（已保护原文件）：%s" % e)
        return {}
    core = _core_of(raw)
    out = {}
    for k, v in core.items():
        if str(k).startswith("_"):
            continue
        nk = _norm_key(k)
        if not nk:
            continue
        if isinstance(v, str):
            out[nk] = {"trigger": v.strip(), "notes": "", "weight": "", "usage": "",
                       "hasManual": bool(v.strip()), "confidence": "", "source": "", "sha256": ""}
        elif isinstance(v, dict):
            trig = v.get("trigger", v.get("triggers", ""))
            if isinstance(trig, list):
                trig = ", ".join(str(x) for x in trig)
            manual_notes = str(v.get("notes") or "").strip()
            auto_notes = str(v.get("auto_notes") or "").strip()
            out[nk] = {
                "trigger": str(v.get("trigger") or "").strip() or str(trig or "").strip() or str(v.get("auto_trigger") or "").strip(),
                "notes": manual_notes or auto_notes,
                "weight": str(v.get("weight_hint") or "").strip() or str(v.get("auto_weight_hint") or "").strip(),
                "usage": str(v.get("usage") or "").strip(),
                "hasManual": bool(manual_notes),
                "confidence": str(v.get("auto_confidence") or "").strip(),
                "source": str(v.get("auto_source") or "").strip(),
                "sha256": str(v.get("sha256") or "").strip().lower(),
            }
    return out


def _sha_index(notes):
    """sha256 -> 归一化键（文件改名/移动后的防断链匹配）。"""
    idx = {}
    for nk, v in notes.items():
        sha = v.get("sha256") or ""
        if sha and sha not in idx:
            idx[sha] = nk
    return idx


def _sha_key_index(core):
    """sha256 -> 备注库中的**原始键名**（写回用，避免用归一化键另建条目）。"""
    idx = {}
    for k, v in core.items():
        if str(k).startswith("_") or not isinstance(v, dict):
            continue
        sha = str(v.get("sha256") or "").strip().lower()
        if len(sha) == 64 and sha not in idx:
            idx[sha] = k
    return idx


def _size_text(n):
    if n >= 1024 ** 3:
        return f"{n / 1024 ** 3:.2f}G"
    if n >= 1024 ** 2:
        return f"{n / 1024 ** 2:.0f}M"
    return f"{max(1, n // 1024)}K"


def _scan_loras():
    if folder_paths is None:
        return []
    try:
        root = folder_paths.get_folder_paths("loras")[0]
    except Exception:
        return []
    if not root or not os.path.isdir(root):
        return []
    items = []
    for cur, _, names in os.walk(root):
        for n in names:
            if not n.lower().endswith(_EXTS):
                continue
            full = os.path.join(cur, n)
            rel = os.path.relpath(full, root).replace("\\", "/")
            try:
                st = os.stat(full)
            except OSError:
                continue
            items.append({
                "rel": rel,
                "full": full,
                "name": n,
                "stem": os.path.splitext(n)[0],
                "dir": os.path.dirname(rel) or "",
                "size": st.st_size,
                "mtime": st.st_mtime,
                "mtime_ns": st.st_mtime_ns,
            })
    items.sort(key=lambda x: x["rel"].lower())
    return items


def _base_of(d):
    parts = d.split("/")
    for p in parts:
        b = _BASE_BY_DIR.get(p.lower())
        if b:
            return b
    return parts[0] if parts and parts[0] else "未分类"


# ---------------- 哈希缓存（cache/，可重建） ----------------
def _cache_path():
    return storage.lora_hash_cache_path()


def _load_hash_cache():
    p = _cache_path()
    if not os.path.isfile(p):
        return {}
    try:
        d = storage.read_json_strict(p)
        return d if isinstance(d, dict) else {}
    except Exception as e:
        _warn("哈希缓存损坏，将重建：%s" % e)
        return {}


def _save_hash_cache(d):
    try:
        storage.atomic_write_json(_cache_path(), d, indent=1)
    except Exception as e:
        _warn("哈希缓存写入失败：%s" % e)


def _cache_hit(cache, it):
    """严格校验 size 与 mtime_ns 同时相等；旧 schema（浮点 mtime / sha）一律视为未命中。

    先按相对路径命中；路径未命中（文件改名/移目录）时，退化为
    「size + mtime_ns 完全相同且候选中 sha256 唯一」的模糊命中 —— 仍属严格校验，
    不会把不同内容误认为同一哈希。
    """
    hit = cache.get(it["rel"])
    if isinstance(hit, dict):
        if hit.get("size") == it["size"] and hit.get("mtime_ns") == it["mtime_ns"]:
            sha = str(hit.get("sha256") or "").strip().lower()
            if len(sha) == 64:
                return sha
        return ""

    shas = set()
    for v in cache.values():
        if not isinstance(v, dict):
            continue
        if v.get("size") != it["size"] or v.get("mtime_ns") != it["mtime_ns"]:
            continue
        sha = str(v.get("sha256") or "").strip().lower()
        if len(sha) == 64:
            shas.add(sha)
    if len(shas) == 1:
        return shas.pop()
    return ""


def _sha256(path, chunk=4 * 1024 * 1024):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def _ensure_sha_for_rel(rel):
    """单文件懒补哈希 —— **仅供 meta 保存单条时使用**，list 接口永不调用。

    优先读缓存；缓存未命中才读这 1 个文件。返回 (sha256, item, computed)。
    """
    item = None
    for it in _scan_loras():
        if it["rel"] == rel:
            item = it
            break
    if item is None:
        return "", None, False
    sha = _cache_hit(_load_hash_cache(), item)
    if sha:
        return sha, item, False
    try:
        return _sha256(item["full"]), item, True
    except Exception as e:
        _warn("懒补哈希失败 %s: %s" % (rel, e))
        return "", item, False


# ---------------- 备注 sha256 回挂 ----------------
def _attach_sha256(pairs):
    """把 {rel_path: sha256} 回挂到备注库条目（仅写 sha256 字段）。

    - 绝不触碰 notes / trigger / weight_hint 等用户字段
    - 写前滚动备份 + 原子替换；失败只告警，不影响接口返回
    返回 (更新条数, 备注库路径)
    """
    if not pairs:
        return 0, storage.lora_notes_path()
    with _WRITE_LOCK:
        try:
            raw, path = _read_notes_raw()
        except Exception as e:
            _warn("回挂 sha256 失败（备注库不可读）：%s" % e)
            return 0, ""
        if not isinstance(raw, dict) or not raw:
            return 0, path
        core = _core_of(raw)
        changed = 0
        for rel, sha in pairs.items():
            if not sha:
                continue
            nk = _norm_key(os.path.basename(rel))
            target_key = None
            for k in core:
                if str(k).startswith("_"):
                    continue
                if _norm_key(k) == nk:
                    target_key = k
                    break
            if target_key is None:
                continue
            entry = core.get(target_key)
            if isinstance(entry, dict):
                if str(entry.get("sha256") or "").lower() != sha:
                    entry["sha256"] = sha
                    changed += 1
        if changed:
            try:
                storage.atomic_write_json(path, raw, indent=2, backup=True)
            except Exception as e:
                _warn("回挂 sha256 写入失败：%s" % e)
                return 0, path
        return changed, path


# ---------------- 重复检测（同步实现，由线程池调用） ----------------
def _compute_loras_dups(force=False):
    """体积预筛 -> 仅同体积文件算 SHA256（带缓存）。只读，不删任何文件。

    抽成同步函数是为了在路由里用 `asyncio.to_thread` 跑：
    186 个 LoRA 首次全量约 23 秒，同步跑会阻塞 8188 的事件循环。
    """
    items = _scan_loras()
    by_size = {}
    for it in items:
        by_size.setdefault(it["size"], []).append(it)

    cache = {} if force else _load_hash_cache()
    groups = []
    hashed = 0
    skipped = 0
    pairs = {}
    for size, group in by_size.items():
        if len(group) < 2:
            skipped += len(group)
            continue
        buckets = {}
        for it in group:
            sha = _cache_hit(cache, it)
            if not sha:
                try:
                    sha = _sha256(it["full"])
                    hashed += 1
                    cache[it["rel"]] = {
                        "size": it["size"],
                        "mtime_ns": it["mtime_ns"],
                        "sha256": sha,
                        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    }
                except Exception as e:
                    _warn("哈希计算失败 %s: %s" % (it["rel"], e))
                    continue
            pairs[it["rel"]] = sha
            buckets.setdefault(sha, []).append(it)
        for sha, lst in buckets.items():
            if len(lst) > 1:
                groups.append({
                    "sha": sha[:16],
                    "size": size,
                    "sizeText": _size_text(size),
                    "wasted": _size_text(size * (len(lst) - 1)),
                    "items": [{"id": x["rel"], "dir": x["dir"], "name": x["name"],
                               "fullPath": x["full"],
                               "mtime": time.strftime("%Y-%m-%d %H:%M",
                                                      time.localtime(x["mtime"]))}
                              for x in lst],
                })
    groups.sort(key=lambda g: -g["size"] * (len(g["items"]) - 1))
    _save_hash_cache(cache)
    attached, notes_path = _attach_sha256(pairs)

    by_name = {}
    for it in items:
        by_name.setdefault(it["name"].lower(), []).append(it)
    same_name = [{"name": k, "count": len(v),
                  "items": [{"id": x["rel"], "dir": x["dir"], "fullPath": x["full"]}
                            for x in v]}
                 for k, v in by_name.items() if len(v) > 1]

    return {
        "ok": True,
        "totalFiles": len(items),
        "dupGroups": groups,
        "dupWastedGroups": len(groups),
        "sameNameGroups": same_name,
        "hashedNow": hashed,
        "skippedUnique": skipped,
        "shaAttached": attached,
        "notesPath": notes_path,
        "cachePath": _cache_path(),
        "legacyCacheHint": os.path.isfile(_LEGACY_CACHE),
    }


# ---------------- 路由 ----------------
def register_lora_routes():
    if PromptServer is None or web is None:
        _warn("PromptServer / aiohttp 不可用，LoRA 路由未注册")
        return

    routes = PromptServer.instance.routes

    @routes.get("/buchi_mgr/loras/cover")
    async def buchi_mgr_loras_cover(request):
        """按相对路径返回 LoRA 本地封面（同目录 .preview.png 或内嵌缩略图）。只读，不联网。"""
        rel = (request.query.get("rel") or "").strip().replace("\\", "/")
        if not rel:
            return web.Response(status=400, text="missing rel")
        try:
            root = folder_paths.get_folder_paths("loras")[0]
        except Exception:
            return web.Response(status=404, text="not found")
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
                st_sig = f"lora|{rel}|{slot}|{os.path.getmtime(full)}"
                td, tm = thumb_cache.get_or_build_webp_bytes(data, st_sig, max_width=int(w_raw))
                if td:
                    return web.Response(body=td, content_type=tm, headers={"Cache-Control": "public, max-age=86400"})
            except Exception:
                pass
        return web.Response(body=data, content_type=mime, headers={"Cache-Control": "public, max-age=3600"})

    _lora_list_cache = {"ts": 0.0, "payload": None}

    @routes.get("/buchi_mgr/loras/list")
    async def buchi_mgr_loras_list(request):
        force = str(request.query.get("force") or "").strip().lower() in ("1", "true", "yes")
        now = time.time()
        if not force and _lora_list_cache["payload"] is not None and (now - _lora_list_cache["ts"]) < 60.0:
            return web.json_response(_lora_list_cache["payload"])
        items = _scan_loras()
        notes = _load_notes()
        sha_idx = _sha_index(notes)
        cache = _load_hash_cache()   # 只读缓存，绝不算哈希

        dirs = {}
        out = []
        linked_by_sha = 0
        for it in items:
            nk = _norm_key(it["name"])
            sha = _cache_hit(cache, it)
            note = notes.get(nk)
            matched_by = "name" if note else ""
            if not note and sha:
                alt = sha_idx.get(sha)
                if alt:
                    note = notes.get(alt)
                    matched_by = "sha256"
                    linked_by_sha += 1
            note = note or {}
            d = it["dir"]
            dirs[d] = dirs.get(d, 0) + 1
            out.append({
                "id": it["rel"],
                "name": it["name"],
                "stem": it["stem"],
                "dir": d,
                "base": _base_of(d),
                "size": it["size"],
                "sizeText": _size_text(it["size"]),
                "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(it["mtime"])),
                "trigger": note.get("trigger", ""),
                "notes": note.get("notes", ""),
                "weight": note.get("weight", ""),
                "usage": note.get("usage", ""),
                "hasNote": bool(note.get("notes")),
                "hasManual": bool(note.get("hasManual")),
                "confidence": note.get("confidence", ""),
                "autoSource": note.get("source", ""),
                "sha256": sha,
                "matchedBy": matched_by,
                "hasCover": covers.has_local_cover(it["full"]),
                "civitaiUrl": detail_routes.get_civitai_url(it["full"], "lora"),
            })
        dir_list = sorted(({"name": k or "(根目录)", "dir": k, "count": v} for k, v in dirs.items()),
                          key=lambda x: (-x["count"], x["name"]))
        payload = {
            "ok": True,
            "total": len(out),
            "dirs": dir_list,
            "loras": out,
            "notesPath": storage.lora_notes_path(),
            "notesReady": os.path.isfile(storage.lora_notes_path()),
            "cachePath": _cache_path(),
            "linkedBySha": linked_by_sha,
        }
        _lora_list_cache["ts"] = time.time()
        _lora_list_cache["payload"] = payload
        return web.json_response(payload)

    @routes.post("/buchi_mgr/loras/dups")
    async def buchi_mgr_loras_dups(request):
        """体积预筛 -> 仅同体积文件算 SHA256（带缓存）。只读，不删任何文件。

        两个保护：
          - 防重入锁：扫描进行中的重复请求立刻返回 busy（HTTP 409），不排队不抢盘
          - asyncio.to_thread：首次全量哈希在线程池里跑，不阻塞 8188 事件循环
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
            result = await asyncio.to_thread(_compute_loras_dups, force)
        finally:
            _DUPS_LOCK.release()
        return web.json_response(result)

    @routes.post("/buchi_mgr/loras/meta")
    async def buchi_mgr_loras_meta(request):
        _lora_list_cache["ts"] = 0.0
        _lora_list_cache["payload"] = None
        """保存用户手写字段（白名单）。不触碰 auto_* 与其它未知字段。

        S1 收尾：保存单条时顺带给**这 1 个文件**懒补 sha256（列表接口仍零哈希）。
        写入策略：
          - 按文件名命中条目 -> 写该条目
          - 文件名未命中但 sha256 命中已有条目（改名/重复副本）-> 写回**规范条目**，
            不新建分裂条目，保证手写备注跟随内容而非文件名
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

        patch = {k: v for k, v in fields.items() if k in storage.USER_FIELDS}
        if not patch:
            return web.json_response({"ok": False, "error": "no whitelisted field"}, status=400)

        # 锁外单文件懒补哈希（读 1 个文件，不阻塞其他请求）
        sha, item, sha_computed = _ensure_sha_for_rel(rel)

        with _WRITE_LOCK:
            try:
                raw, path = _read_notes_raw()
            except Exception as e:
                # read_json_strict 对损坏/权限/编码异常一律抛错 → 这里直接阻断写入
                return web.json_response({"ok": False, "error": "备注库不可读（已保护原文件）：%s" % e}, status=500)
            if not isinstance(raw, dict):
                return web.json_response({"ok": False, "error": "备注库结构异常"}, status=500)
            core = _core_of(raw)

            base = os.path.basename(rel)
            stem = os.path.splitext(base)[0] or base   # 与库里既有键名风格一致（无扩展名）
            nk = _norm_key(base)
            target_key = None
            for k in core:
                if str(k).startswith("_"):
                    continue
                if _norm_key(k) == nk:
                    target_key = k
                    break
            matched_by = "name" if target_key else ""

            # 文件名未命中 -> 用 sha256 反查规范条目，避免重复副本写分裂
            if target_key is None and sha:
                mapped = _sha_key_index(core).get(sha)
                if mapped:
                    target_key = mapped
                    matched_by = "sha256"

            entry = core.get(target_key) if target_key else None
            if not isinstance(entry, dict):
                entry = {}
            changed = storage.apply_user_fields(entry, patch, overwrite_empty=True)
            if sha and str(entry.get("sha256") or "").strip().lower() != sha:
                entry["sha256"] = sha
                changed.append("sha256")
            if target_key is None:
                target_key = stem
            core[target_key] = entry
            try:
                storage.atomic_write_json(path, raw, indent=2, backup=True)
            except Exception as e:
                return web.json_response({"ok": False, "error": "写入失败：%s" % e}, status=500)

            # 同一把锁内落缓存，避免并发写坏 cache
            if item is not None and sha:
                cache = _load_hash_cache()
                cur = cache.get(item["rel"])
                if not isinstance(cur, dict) or str(cur.get("sha256") or "").lower() != sha \
                        or cur.get("mtime_ns") != item["mtime_ns"] or cur.get("size") != item["size"]:
                    cache[item["rel"]] = {
                        "size": item["size"],
                        "mtime_ns": item["mtime_ns"],
                        "sha256": sha,
                        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    }
                    _save_hash_cache(cache)

        # 立即通知已加载的智能模型路由 lora_notes_db 刷新缓存并记录同步状态
        sync_ok = True
        sync_error = ""
        try:
            import sys as _sys
            for _mname, _mod in list(_sys.modules.items()):
                if _mname.endswith("lora_notes_db") and hasattr(_mod, "reload_db"):
                    _mod.reload_db()
        except Exception as _se:
            sync_ok = False
            sync_error = str(_se)

        return web.json_response({"ok": True, "key": target_key, "matchedBy": matched_by or "new",
                                  "changed": changed, "sha256": sha,
                                  "shaComputed": sha_computed, "path": path,
                                  "sync_ok": sync_ok, "sync_error": sync_error})
