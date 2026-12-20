# -*- coding: utf-8 -*-
"""LLM 适配层：Ollama 与 OpenAI 兼容 API。

- 只用标准库 urllib，不新增依赖；
- 所有错误都归类为：连接错误 / 鉴权错误 / 模型不存在 / 超时 / 服务返回错误 / 响应格式异常；
- API 密钥绝不写入日志或异常消息。
"""
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request

DEFAULT_TIMEOUT = 30

# 回环地址绕过系统代理：用户机器常挂 clash/v2ray 等系统代理，ComfyUI 进程继承
# HTTP_PROXY 后，连 127.0.0.1 的 Ollama 也被塞进代理——代理挂了报 10061，
# 代理活着但 Ollama 没起报 502 upstream。本机服务直连，绝不走代理。
_LOOPBACK_RE = re.compile(r"^https?://(127\.0\.0\.1|localhost|\[::1\])([:/]|$)", re.I)
_OPENER_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _urlopen_auto(req, timeout):
    """urlopen 的本地感知版：回环地址用无代理 opener，其余照旧。"""
    url = req.full_url if isinstance(req, urllib.request.Request) else req
    if _LOOPBACK_RE.match(url or ""):
        return _OPENER_DIRECT.open(req, timeout=timeout)
    return urllib.request.urlopen(req, timeout=timeout)

# Ollama 自动拉起：程序位置**绝不写死本机路径**（2026-11-30 发布前修复）。
# 顺序：用户配置 > 环境变量 > PATH > 常见安装位置 > 明确报「程序不存在」。
_AUTOSTART_WAIT_SEC = 20
_OLLAMA_ENV_EXE_KEYS = ("BUCHI_OLLAMA_EXE", "OLLAMA_EXECUTABLE")


# 拉起失败的冷却：服务真的起不来时，别让每一次 LLM 调用都再 spawn 一遍
# （既残留一堆 ollama.exe，又每次白等 20 秒）。服务拉起成功后会常驻，
# chat() 里的 _service_reachable 直接命中，根本不会再走到这里。
_last_spawn_at = 0.0
_SPAWN_COOLDOWN_SEC = 60
_last_autostart = None      # 最近一次自动拉起的结构化结果，供连接测试读取
_last_call = None           # 最近一次真实 LLM 调用的证据（不含文本、不含密钥）


def last_call():
    """→ 最近一次真实调用的证据 dict；没调用过返回 {}。"""
    return dict(_last_call or {})


def _common_ollama_paths():
    """跨机器可移植的候选位置：只拼系统环境变量，不含任何个人盘符绝对路径。"""
    out = []
    if os.name == "nt":
        for var in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"):
            base = os.environ.get(var)
            if base:
                out.append(os.path.join(base, "Programs", "Ollama", "ollama.exe"))
                out.append(os.path.join(base, "Ollama", "ollama.exe"))
        out.append(os.path.join(os.path.expanduser("~"), "AppData", "Local",
                                "Programs", "Ollama", "ollama.exe"))
    else:
        out += ["/usr/local/bin/ollama", "/usr/bin/ollama",
                "/opt/ollama/bin/ollama",
                os.path.expanduser("~/.ollama/bin/ollama")]
    return out


def resolve_ollama_program(cfg=None):
    """→ (路径 | None, 来源)。配置了路径但文件不存在也返回 None，绝不静默回退。"""
    cfg = cfg or {}
    configured = str(cfg.get("ollama_executable") or "").strip()
    if configured:
        return ((configured, "用户配置") if os.path.isfile(configured)
                else (None, "用户配置（文件不存在）"))
    for key in _OLLAMA_ENV_EXE_KEYS:
        p = str(os.environ.get(key) or "").strip()
        if p:
            return ((p, "环境变量 " + key) if os.path.isfile(p)
                    else (None, "环境变量 %s（文件不存在）" % key))
    try:
        found = shutil.which("ollama")
    except Exception:  # noqa: BLE001
        found = None
    if found:
        return found, "PATH"
    for p in _common_ollama_paths():
        if os.path.isfile(p):
            return p, "常见安装位置"
    return None, "未找到"


def _spawn_ollama_serve(cfg=None):
    """无窗口拉起 ollama serve。返回结构化结果，**不静默失败**。

    state: autostart_ok | autostart_failed | program_missing | cooldown

    2026-11-11 修「运行 Skill总监 时总是闪过一个黑色运行框」：
    DETACHED_PROCESS 只是"不继承父控制台"，Windows 仍会新建控制台闪黑框。
    改用 CREATE_NO_WINDOW(0x08000000) + STARTUPINFO/SW_HIDE；两者互斥，
    所以不能同时带 DETACHED_PROCESS。
    """
    global _last_spawn_at, _last_autostart
    cfg = cfg or {}
    exe, source = resolve_ollama_program(cfg)
    if not exe:
        res = {"ok": False, "state": "program_missing", "program": "", "source": source,
               "reason": "没找到 Ollama 程序（%s）。请在「模型服务」页填写 ollama 可执行文件路径，"
                         "或设置环境变量 BUCHI_OLLAMA_EXE，或把 ollama 加入 PATH。" % source}
        _last_autostart = res
        return res
    now = time.time()
    if now - _last_spawn_at < _SPAWN_COOLDOWN_SEC:
        res = {"ok": False, "state": "cooldown", "program": exe, "source": source,
               "reason": "上次自动拉起失败，%d 秒内不重复尝试" % _SPAWN_COOLDOWN_SEC}
        _last_autostart = res
        return res
    _last_spawn_at = now

    env = dict(os.environ)
    models_dir = str(cfg.get("ollama_models_dir") or os.environ.get("OLLAMA_MODELS") or "").strip()
    if models_dir and os.path.isdir(models_dir):
        env["OLLAMA_MODELS"] = models_dir
    env["OLLAMA_HOST"] = "127.0.0.1:11434"

    kw = {
        "env": env,
        "close_fds": True,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kw["creationflags"] = 0x08000000 | 0x00000200  # CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
        try:
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = subprocess.SW_HIDE
            kw["startupinfo"] = si
        except (AttributeError, ValueError):
            pass
    try:
        subprocess.Popen([exe, "serve"], **kw)
    except OSError as e:
        res = {"ok": False, "state": "autostart_failed", "program": exe, "source": source,
               "reason": "启动 Ollama 失败：%s" % e}
        _last_autostart = res
        return res
    # 等服务真的就绪，而不是「进程起来了就算成功」
    deadline = time.time() + _AUTOSTART_WAIT_SEC
    while time.time() < deadline:
        try:
            with _urlopen_auto("http://127.0.0.1:11434/api/tags", timeout=2) as r:
                if r.status == 200:
                    res = {"ok": True, "state": "autostart_ok", "program": exe,
                           "source": source, "reason": "服务已自动拉起并可访问"}
                    _last_autostart = res
                    return res
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.5)
    res = {"ok": False, "state": "autostart_failed", "program": exe, "source": source,
           "reason": "已启动 %s，但 %d 秒内服务未就绪" % (exe, _AUTOSTART_WAIT_SEC)}
    _last_autostart = res
    return res


def _service_reachable(cfg):
    base = _base(cfg.get("base_url", ""))
    try:
        with _urlopen_auto(base + "/api/tags", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False

# ---- 错误分类 ----
E_CONNECT = "连接错误"
E_AUTH = "鉴权错误"
E_MODEL = "模型不存在"
E_TIMEOUT = "超时"
E_SERVICE = "服务返回错误"
E_FORMAT = "响应格式异常"

# 恢复建议
_SUGGEST = {
    E_CONNECT: "请确认服务已启动、地址端口正确",
    E_AUTH: "请检查 API 密钥是否有效",
    E_MODEL: "请确认模型名称，或先拉取/安装该模型",
    E_TIMEOUT: "可在模型服务页调大超时，或换更小的模型",
    E_SERVICE: "查看服务端日志；可稍后重试",
    E_FORMAT: "确认地址指向正确的 API 端点",
}


class LLMError(Exception):
    """带分类的 LLM 调用异常。str(e) 不含密钥。"""

    def __init__(self, etype, message):
        super(LLMError, self).__init__("%s：%s（恢复建议：%s）" % (etype, message, _SUGGEST.get(etype, "检查配置")))
        self.etype = etype
        self.message = message


def _http_json(url, payload=None, api_key=None, timeout=DEFAULT_TIMEOUT, method=None):
    """发请求并解析 JSON。失败抛 LLMError。返回 (data, latency_ms)。"""
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer %s" % api_key
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers,
                                 method=method or ("POST" if data is not None else "GET"))
    t0 = time.time()
    try:
        with _urlopen_auto(req, timeout=timeout) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            body = ""
        if e.code in (401, 403):
            raise LLMError(E_AUTH, "HTTP %d" % e.code)
        if e.code == 404:
            raise LLMError(E_MODEL, "HTTP 404（地址或模型名可能不对）")
        raise LLMError(E_SERVICE, "HTTP %d %s" % (e.code, body))
    except urllib.error.URLError as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, socket.timeout) or "timed out" in str(reason).lower():
            raise LLMError(E_TIMEOUT, "请求超过 %ds 未响应" % timeout)
        raise LLMError(E_CONNECT, str(reason))
    except socket.timeout:
        raise LLMError(E_TIMEOUT, "请求超过 %ds 未响应" % timeout)
    except OSError as e:
        raise LLMError(E_CONNECT, str(e))
    latency = int((time.time() - t0) * 1000)
    try:
        return json.loads(raw.decode("utf-8", "replace")), latency
    except ValueError:
        raise LLMError(E_FORMAT, "返回内容不是合法 JSON")


def _base(url):
    return (url or "").rstrip("/")


# ---------------- 连接测试 ----------------

def test_service(cfg, verify_generation=True):
    """真实探测服务。服务状态与「模型是否真生成」分开给明确结果。

    state:
      · service_running      服务本来就在跑
      · service_not_running  服务未启动且自动拉起已关闭
      · program_missing      服务没起，机器上找不到 Ollama 程序
      · autostart_ok         自动拉起成功且服务可访问
      · autostart_failed     尝试拉起但服务未就绪
      · service_unreachable  连不上（含 OpenAI 兼容接口地址/端口/鉴权错误）

    generation：只有真实 chat() 返回非空文本才 ok=True。
    绝不把「一段看起来像生成结果的文本」当成服务可用的证据。

    保留旧字段 {ok, latency_ms, models, error}；新增 state / verdict /
    service / program / autostart / generation，旧前端不会坏。
    """
    base = _base(cfg.get("base_url", ""))
    stype = cfg.get("service_type", "ollama")
    try:
        timeout = int(cfg.get("timeout", DEFAULT_TIMEOUT))
    except (TypeError, ValueError):
        timeout = DEFAULT_TIMEOUT
    out = {
        "ok": False, "latency_ms": None, "models": [], "error": None,
        "state": "service_unreachable", "verdict": "unavailable",
        "service": {"type": stype, "base_url": base, "reachable": False},
        "program": {"path": "", "source": "", "resolved": False},
        "autostart": {"attempted": False, "ok": False, "state": "not_needed",
                      "reason": "", "program": ""},
        "generation": {"attempted": False, "ok": False, "model": "", "chars": 0,
                       "preview": "", "ms": 0, "error": ""},
    }

    # 1) 服务状态 / 程序存在性 / 自动拉起 —— 三者分别判定，不混为一谈
    reachable = False
    try:
        if stype == "ollama":
            reachable = _service_reachable(cfg)
        else:
            _http_json(base + "/models", api_key=cfg.get("api_key") or None,
                       timeout=min(timeout, 10))
            reachable = True
    except LLMError as e:
        out["error"] = {"type": e.etype, "message": e.message}

    if not reachable and stype == "ollama":
        exe, source = resolve_ollama_program(cfg)
        out["program"] = {"path": exe or "", "source": source, "resolved": bool(exe)}
        if not exe:
            out["state"] = "program_missing"
            out["autostart"] = {
                "attempted": False, "ok": False, "state": "program_missing", "program": "",
                "reason": "机器上没找到 Ollama 程序（%s）；服务未启动，也无法自动拉起。" % source}
        elif not cfg.get("auto_start_service", True):
            out["state"] = "service_not_running"
            out["autostart"] = {
                "attempted": False, "ok": False, "state": "disabled", "program": exe,
                "reason": "服务未启动，且自动拉起已关闭（可在配置里开启 auto_start_service）"}
        else:
            sp = _spawn_ollama_serve(cfg)
            out["state"] = sp["state"]
            out["autostart"] = {"attempted": True, "ok": sp["ok"], "state": sp["state"],
                                "reason": sp["reason"], "program": sp["program"]}
            reachable = _service_reachable(cfg)
    elif reachable:
        out["state"] = "service_running"
    else:
        out["state"] = "service_unreachable"
        out["autostart"]["reason"] = out["error"]["message"] if out["error"] else "服务不可达"
    out["service"]["reachable"] = reachable

    # 2) 真实读取模型列表
    if reachable:
        try:
            if stype == "ollama":
                data, ms = _http_json(base + "/api/tags", timeout=timeout)
                models = [m.get("name", "") for m in data.get("models", []) if isinstance(m, dict)]
            else:
                data, ms = _http_json(base + "/models",
                                      api_key=cfg.get("api_key") or None, timeout=timeout)
                arr = data.get("data", []) if isinstance(data, dict) else []
                models = [m.get("id", "") for m in arr if isinstance(m, dict)]
            out.update({"ok": True, "latency_ms": ms, "models": models, "error": None})
        except LLMError as e:
            out["error"] = {"type": e.etype, "message": e.message}
    elif not out["error"]:
        out["error"] = {"type": E_CONNECT,
                        "message": out["autostart"].get("reason") or "服务未启动：请检查地址与端口"}

    # 3) 真实生成探测：区分「服务开着」和「模型真的吐出了内容」
    if verify_generation and out["ok"]:
        model = str(cfg.get("model") or "").strip() or (out["models"][0] if out["models"] else "")
        if not model:
            out["generation"]["error"] = "没有可用模型，无法验证真实生成"
        else:
            probe = dict(cfg)
            probe.update({"model": model, "auto_start_service": False, "retries": 0,
                          "timeout": min(timeout, 60)})
            try:
                # 2026-11-30 实测（P0-1 补测）：qwen3-vl 等思考型/视觉模型会忽略
                # think:false，32 token 预算全被 thinking 占满，content 恒为空，
                # 连通性测试因此误报「服务不可用」。给足预算再判真实生成。
                text, ms = chat(probe, "你是连通性测试助手，只按用户要求回答。",
                                "只回复两个字：正常", max_tokens=512)
                text = (text or "").strip()
                out["generation"] = {
                    "attempted": True, "ok": bool(text), "model": model,
                    "chars": len(text), "preview": text[:40], "ms": ms,
                    "error": "" if text else "服务返回了空内容"}
            except LLMError as e:
                out["generation"] = {"attempted": True, "ok": False, "model": model,
                                     "chars": 0, "preview": "", "ms": 0, "error": str(e)}
        out["verdict"] = "ready" if out["generation"]["ok"] else "degraded"
    else:
        out["verdict"] = "connect_only" if out["ok"] else "unavailable"
    return out


def list_models(cfg):
    r = test_service(cfg, verify_generation=False)
    return r["models"], (r["error"] if not r["ok"] else None)


# ---------------- 对话调用 ----------------

def chat(cfg, system_prompt, user_text, max_tokens=1024, images=None):
    """真实调用 LLM。images：base64 列表（不带 data: 前缀），仅视觉模型用。返回 (输出文本, 耗时ms)。失败抛 LLMError。"""
    global _last_call
    base = _base(cfg.get("base_url", ""))
    model = cfg.get("model", "")
    timeout = int(cfg.get("timeout", DEFAULT_TIMEOUT))
    retries = max(0, int(cfg.get("retries", 0)))
    stype = cfg.get("service_type", "ollama")
    images = [str(x) for x in (images or []) if x]
    if not base:
        raise LLMError(E_CONNECT, "服务地址未配置，请到「模型服务」页填写")
    if not model:
        raise LLMError(E_MODEL, "模型名称未配置，请到「模型服务」页选择")
    if stype == "ollama":
        url = base + "/api/chat"
        user_msg = {"role": "user", "content": user_text}
        if images:
            user_msg["images"] = images  # Ollama 原生字段：base64 数组
        options = {"num_predict": int(max_tokens)}
        # 上下文长度（2026-10-18 修复：settings.json 的 context_length 此前从未下发，
        # 长系统提示 + 长输入会把模型默认窗口挤满，输出从中间被无声截断）
        try:
            _ctx = int(cfg.get("context_length") or 0)
            if _ctx >= 512:
                options["num_ctx"] = _ctx
        except (TypeError, ValueError):
            pass
        if cfg.get("temperature") is not None:
            options["temperature"] = float(cfg["temperature"])
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                user_msg,
            ],
            "stream": False,
            # 思考型模型（qwen3.5 等）默认把输出写进 thinking 字段导致 content 为空；
            # 关闭思考，直接出结果（Skill 规范本身就是"思考过程"）
            "think": False,
            "options": options,
        }
        key = None
        out_getter = lambda d: (d.get("message") or {}).get("content", "")
    else:
        url = base + "/chat/completions"
        if images:
            user_content = [{"type": "text", "text": user_text}] + [
                {"type": "image_url",
                 "image_url": {"url": "data:image/png;base64,%s" % im}}
                for im in images]
        else:
            user_content = user_text
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
            "max_tokens": int(max_tokens),
        }
        if cfg.get("temperature") is not None:
            payload["temperature"] = float(cfg["temperature"])
        key = cfg.get("api_key") or None
        out_getter = lambda d: ((d.get("choices") or [{}])[0].get("message") or {}).get("content", "")

    attempt = 0
    while True:
        attempt += 1
        try:
            data, ms = _http_json(url, payload=payload, api_key=key, timeout=timeout)
        except LLMError as e:
            # Ollama 连接不上 → 自动拉起服务再重试一次（用户无需手动点启动器）
            if (e.etype == E_CONNECT and stype == "ollama" and attempt == 1
                    and cfg.get("auto_start_service", True)
                    and not _service_reachable(cfg)):
                sp = _spawn_ollama_serve(cfg)
                if sp["ok"]:
                    continue  # 服务已就绪，重发本次请求
                # 拉不起来（含「程序不存在」）→ 明确报错，不再静默重试
                raise LLMError(E_CONNECT, "%s；%s" % (e.message, sp["reason"]))
            # 仅超时/连接类错误按配置重试；鉴权/模型不存在重试无意义
            if e.etype in (E_TIMEOUT, E_CONNECT) and attempt <= retries:
                continue
            raise
        out = out_getter(data)
        if not isinstance(out, str) or not out.strip():
            # 思考型模型（qwen3.5 / qwen3-vl 等）把思考写进 thinking 字段。
            # 2026-11-30 实测：部分视觉/思考型模型会忽略 think:false，
            # 32~512 token 预算全被 thinking 占满，content 恒空。
            # 预算按 4 倍递增重试（最多 6 次），仍为空才报错，且错误原因要具体。
            think_txt = ""
            if stype == "ollama":
                think_txt = ((data.get("message") or {}).get("thinking") or "")
                cur = int(payload.get("options", {}).get("num_predict", 0) or 0)
                if think_txt.strip() and cur and cur < 8192:
                    payload.setdefault("options", {})["num_predict"] = min(cur * 4, 8192)
                    if attempt <= max(retries, 0) + 6:
                        continue
            if think_txt.strip():
                raise LLMError(E_FORMAT, "该模型为思考型模型，输出预算被 thinking 占满；"
                               "请提高「最大输出长度」，或换用支持关闭思考的文本模型")
            raise LLMError(E_FORMAT, "服务返回了空内容")
        # 真实调用证据：证明输出来自模型请求，而不是任何兜底/示例文本。
        # 只记元信息与哈希，不记正文、不记密钥。
        text = out.strip()
        _last_call = {
            "at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "service": stype, "model": model, "endpoint": url,
            "ms": ms, "chars": len(text),
            "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()[:12],
        }
        return text, ms
