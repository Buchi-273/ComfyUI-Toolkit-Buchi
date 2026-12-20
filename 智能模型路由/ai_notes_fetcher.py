# -*- coding: utf-8 -*-
"""
ai_notes_fetcher.py
===================
为智能模型加载 / 智能 LoRA 加载提供「自动信息抓取 + 本地 Ollama AI 摘要」能力。

数据来源（由近到远，任一层失败均静默降级）：
1. 本地 .safetensors 文件头 metadata（复用 lora_metadata）
2. Civitai API 按 SHA256 哈希精确查询（触发词 / 底模 / 作者说明 / 建议权重）
3. 本地 Ollama（/api/chat）把原始信息提炼成 30 字以内的结构化中文备注与触发词

写入原则：
- 只写 auto_* 字段（auto_trigger / auto_notes / auto_weight_hint），绝不覆盖用户手工填写的 trigger / notes。
"""

import hashlib
import html
import json
import os
import re
import time
import urllib.error
import urllib.request

try:
    import folder_paths
except Exception:  # pragma: no cover
    folder_paths = None

try:
    from .paths_compat import data_dir
    from . import lora_metadata
    from . import lora_notes_db
    from . import model_notes_db
except ImportError:  # pragma: no cover
    from paths_compat import data_dir
    import lora_metadata
    import lora_notes_db
    import model_notes_db


_DEFAULT_CONFIG = {
    "ollama_url": "http://127.0.0.1:11434",
    "ollama_model": "",
    "enable_civitai": True,
    "enable_ollama": True,
}

# 文件哈希内存缓存: {path: (mtime, size, sha256)}
_HASH_CACHE = {}


def _config_path():
    return os.path.join(data_dir(), "ai_notes_config.json")


def load_config():
    cfg = dict(_DEFAULT_CONFIG)
    p = _config_path()
    if os.path.isfile(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                cfg.update({k: raw[k] for k in _DEFAULT_CONFIG if k in raw})
        except Exception:
            pass
    cfg["ollama_url"] = str(cfg.get("ollama_url") or "http://127.0.0.1:11434").rstrip("/")
    cfg["ollama_model"] = str(cfg.get("ollama_model") or "").strip()
    cfg["enable_civitai"] = bool(cfg.get("enable_civitai", True))
    cfg["enable_ollama"] = bool(cfg.get("enable_ollama", True))
    return cfg


def save_config(new_cfg):
    cfg = load_config()
    if isinstance(new_cfg, dict):
        for k in _DEFAULT_CONFIG:
            if k in new_cfg:
                cfg[k] = new_cfg[k]
    cfg["ollama_url"] = str(cfg.get("ollama_url") or "http://127.0.0.1:11434").rstrip("/")
    cfg["ollama_model"] = str(cfg.get("ollama_model") or "").strip()
    cfg["enable_civitai"] = bool(cfg.get("enable_civitai", True))
    cfg["enable_ollama"] = bool(cfg.get("enable_ollama", True))
    p = _config_path()
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)
    return cfg


def _http_json(url, data=None, timeout=15, headers=None):
    req_headers = {"User-Agent": "ComfyUI-Toolkit-Buchi/1.0"}
    if headers:
        req_headers.update(headers)
    body = None
    if data is not None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=body, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


def list_ollama_models(ollama_url=None):
    url = (ollama_url or load_config()["ollama_url"]).rstrip("/") + "/api/tags"
    try:
        res = _http_json(url, timeout=4)
        models = [m.get("name", "") for m in (res.get("models") or []) if m.get("name")]
        return True, models, ""
    except Exception as e:
        return False, [], str(e)


def _resolve_file_path(kind, name):
    if not name or not folder_paths:
        return None
    folders = ["loras"] if kind == "lora" else ["diffusion_models", "unet", "checkpoints"]
    for folder in folders:
        try:
            p = folder_paths.get_full_path(folder, name)
            if p and os.path.isfile(p):
                return p
        except Exception:
            continue
    return None


def _file_sha256(path):
    if not path or not os.path.isfile(path):
        return ""
    try:
        st = os.stat(path)
        sig = (st.st_mtime, st.st_size)
        cached = _HASH_CACHE.get(path)
        if cached and cached[0] == sig[0] and cached[1] == sig[1]:
            return cached[2]
        h = hashlib.sha256()
        with open(path, "rb") as f:
            while True:
                chunk = f.read(4 * 1024 * 1024)
                if not chunk:
                    break
                h.update(chunk)
        digest = h.hexdigest().upper()
        _HASH_CACHE[path] = (sig[0], sig[1], digest)
        return digest
    except Exception:
        return ""


def _strip_html(text):
    if not text:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", str(text), flags=re.I)
    s = re.sub(r"</p\s*>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def _fetch_civitai_by_hash(sha256):
    if not sha256:
        return {}
    url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha256}"
    try:
        data = _http_json(url, timeout=12)
        if not isinstance(data, dict):
            return {}
        trained = data.get("trainedWords") or []
        if isinstance(trained, list):
            trained_str = ", ".join([str(x).strip() for x in trained if str(x).strip()])
        else:
            trained_str = str(trained).strip()
        model_info = data.get("model") or {}
        desc_parts = []
        if data.get("description"):
            desc_parts.append(_strip_html(data.get("description")))
        if model_info.get("description"):
            desc_parts.append(_strip_html(model_info.get("description")))
        desc = "\n".join([p for p in desc_parts if p])[:2400]
        return {
            "source": "civitai",
            "title": str(model_info.get("name") or data.get("name") or "").strip(),
            "base_model": str(data.get("baseModel") or "").strip(),
            "trigger": trained_str,
            "description": desc,
        }
    except Exception:
        return {}


def _extract_json_block(text):
    if not text:
        return {}
    s = str(text).strip()
    m = re.search(r"\{[\s\S]*\}", s)
    if not m:
        return {}
    try:
        obj = json.loads(m.group(0))
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _summarize_with_ollama(cfg, kind, name, civitai_info, meta_info):
    ok, models, err = list_ollama_models(cfg["ollama_url"])
    if not ok or not models:
        return {}, f"Ollama 不可用: {err or '未找到本地模型'}"
    model_name = cfg["ollama_model"] if cfg["ollama_model"] in models else models[0]

    raw_desc = (civitai_info.get("description") or "")[:1800]
    raw_trigger = civitai_info.get("trigger") or meta_info.get("trigger") or ""
    base_model = civitai_info.get("base_model") or ""
    tags_hint = ", ".join(meta_info.get("tags") or [])[:300]

    if kind == "lora":
        sys_prompt = (
            "你是 ComfyUI LoRA 信息提炼助手。请严格根据提供的信息输出一个 JSON 对象，不要输出任何多余解释。\n"
            "字段要求：\n"
            '- "trigger": 触发词（英文逗号分隔；原文和元数据都没提到就留空字符串 ""，禁止编造）\n'
            '- "weight_hint": 建议权重（如 "0.7" 或 "0.6-0.8"；没提到就留空 ""）\n'
            '- "notes": 一句话中文使用说明，严格控制在 28 个字以内（包含建议权重、适用场景或技巧；不要废话）\n'
            "规则：严格依据给定内容，没有提及的参数不要编造；如果完全没有网上说明，可根据文件名合理概括用途（标注「按文件名推测」）。"
        )
    else:
        sys_prompt = (
            "你是 ComfyUI 大模型使用技巧提炼助手。请严格根据提供的信息输出一个 JSON 对象，不要输出任何多余解释。\n"
            "字段要求：\n"
            '- "notes": 一句话中文使用技巧，严格控制在 32 个字以内（优先提炼推荐采样器、步数、CFG、量化/适用场景；不要废话）\n'
            "规则：严格依据给定内容，没有提及的参数不要编造；如果完全没有网上说明，可根据文件名概括架构/版本特点。"
        )

    user_parts = [f"文件名: {os.path.basename(str(name))}"]
    if base_model:
        user_parts.append(f"底模架构: {base_model}")
    if raw_trigger:
        user_parts.append(f"已知触发词: {raw_trigger}")
    if tags_hint:
        user_parts.append(f"元数据高频标签: {tags_hint}")
    if raw_desc:
        user_parts.append(f"官方说明原文:\n{raw_desc}")
    else:
        user_parts.append("官方说明原文: （未查到，仅提供文件名与本地元数据）")

    payload = {
        "model": model_name,
        "stream": False,
        "format": "json",
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": "\n".join(user_parts)},
        ],
        "options": {"temperature": 0.2},
    }
    try:
        res = _http_json(cfg["ollama_url"] + "/api/chat", data=payload, timeout=45)
        content = (res.get("message") or {}).get("content") or ""
        parsed = _extract_json_block(content)
        parsed["_ollama_model"] = model_name
        return parsed, ""
    except Exception as e:
        return {}, f"Ollama 调用失败: {e}"


def enrich_single(kind, name, force=False):
    """
    为单个 LoRA 或大模型自动补全信息并写入 auto_* 字段（绝不覆盖手工字段）。
    """
    cfg = load_config()
    base_name = os.path.basename(str(name or "").strip())
    if not base_name or base_name.lower() == "none":
        return {"ok": False, "name": name, "message": "未选择文件"}

    # 检查是否已有手工内容（非 force 时如果手工已写且 auto 已有，直接跳过）
    if kind == "lora":
        existing = lora_notes_db.lookup_lora(base_name)
    else:
        existing = model_notes_db.lookup_model(base_name)

    if not force and existing.get("has_manual"):
        return {
            "ok": True,
            "skipped": True,
            "name": name,
            "message": "已有手工备注，已保留",
            "trigger": existing.get("trigger", ""),
            "notes": existing.get("notes", ""),
            "weight_hint": existing.get("weight_hint", ""),
        }

    file_path = _resolve_file_path(kind, name)

    # 1. 本地 metadata
    meta_info = {"trigger": "", "tags": []}
    if file_path and kind == "lora":
        try:
            meta = lora_metadata.read_metadata(file_path)
            if isinstance(meta, dict):
                tr = lora_metadata.extract_triggers(meta) if hasattr(lora_metadata, "extract_triggers") else ""
                if isinstance(tr, (list, tuple)):
                    meta_info["trigger"] = ", ".join([str(x) for x in tr if x])
                elif tr:
                    meta_info["trigger"] = str(tr)
                tf = meta.get("ss_tag_frequency")
                if isinstance(tf, str):
                    try:
                        tf = json.loads(tf)
                    except Exception:
                        tf = {}
                if isinstance(tf, dict):
                    counts = {}
                    for sub in tf.values():
                        if isinstance(sub, dict):
                            for k, v in sub.items():
                                counts[k] = counts.get(k, 0) + (v if isinstance(v, (int, float)) else 1)
                    top = sorted(counts.items(), key=lambda x: -x[1])[:8]
                    meta_info["tags"] = [k for k, _ in top]
        except Exception:
            pass

    # 2. Civitai SHA256 查询
    civitai_info = {}
    if cfg["enable_civitai"] and file_path:
        sha = _file_sha256(file_path)
        if sha:
            civitai_info = _fetch_civitai_by_hash(sha)

    # 3. Ollama AI 摘要
    ai_res = {}
    ai_err = ""
    if cfg["enable_ollama"]:
        ai_res, ai_err = _summarize_with_ollama(cfg, kind, name, civitai_info, meta_info)

    auto_trigger = str(ai_res.get("trigger") or civitai_info.get("trigger") or meta_info.get("trigger") or "").strip()
    auto_weight = str(ai_res.get("weight_hint") or "").strip()
    auto_notes = str(ai_res.get("notes") or "").strip()

    if not auto_notes and civitai_info.get("description"):
        auto_notes = civitai_info["description"].splitlines()[0][:40]
    if auto_weight and auto_notes and auto_weight not in auto_notes:
        auto_notes = f"权重{auto_weight} | {auto_notes}"

    sources = []
    if civitai_info:
        sources.append("civitai")
    if meta_info["trigger"] or meta_info["tags"]:
        sources.append("metadata")
    if ai_res:
        sources.append(f"ollama:{ai_res.get('_ollama_model', '')}")
    source_str = "+".join(sources) or "none"

    if not auto_notes and not auto_trigger and not auto_weight:
        return {
            "ok": False,
            "name": name,
            "message": ai_err or "未获取到有效信息（请确认本地 Ollama 已启动）",
        }

    # 写入 auto_* 层（不覆盖手工层）
    if kind == "lora":
        ok, _, msg = lora_notes_db.save_auto_entry(
            base_name,
            auto_trigger=auto_trigger,
            auto_notes=auto_notes,
            auto_weight_hint=auto_weight,
            auto_source=source_str,
        )
        merged = lora_notes_db.lookup_lora(base_name)
    else:
        ok, _, msg = model_notes_db.save_auto_entry(
            base_name,
            auto_notes=auto_notes,
            auto_source=source_str,
        )
        merged = model_notes_db.lookup_model(base_name)

    return {
        "ok": ok,
        "name": name,
        "source": source_str,
        "message": msg if ok else (ai_err or msg),
        "trigger": merged.get("trigger", ""),
        "notes": merged.get("notes", ""),
        "weight_hint": merged.get("weight_hint", ""),
    }
