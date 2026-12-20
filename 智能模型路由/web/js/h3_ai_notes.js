// h3_ai_notes.js —— 本地 Ollama + Civitai 哈希自动补全前端共享辅助
(function () {
    async function fetchJson(api, url, method, body) {
        const opt = { method: method || "GET" };
        if (body !== undefined) {
            opt.headers = { "Content-Type": "application/json" };
            opt.body = JSON.stringify(body);
        }
        const resp = await api.fetchApi(url, opt);
        return await resp.json();
    }

    async function enrichItems(api, kind, names, force) {
        const list = (names || []).filter((n) => n && String(n).trim() && String(n).trim().toLowerCase() !== "none");
        if (!list.length) return { ok: false, message: "当前节点没有已选中的文件" };
        return await fetchJson(api, "/h3_ai_notes/enrich", "POST", { kind, names: list, force: !!force });
    }

    async function openConfigModal(api, onFlash) {
        const old = document.getElementById("h3-ai-cfg-mask");
        if (old) old.remove();

        const mask = document.createElement("div");
        mask.id = "h3-ai-cfg-mask";
        mask.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center";
        mask.addEventListener("mousedown", (e) => { if (e.target === mask) mask.remove(); });

        const box = document.createElement("div");
        box.style.cssText = [
            "width:420px;max-width:92vw;background:var(--comfy-menu-bg,#262630);color:var(--input-text,#ececf2)",
            "border:1px solid rgba(127,119,221,0.75);border-radius:10px;padding:16px",
            "box-shadow:0 12px 32px rgba(0,0,0,0.55);font-size:13px;line-height:1.6",
        ].join(";");

        box.innerHTML = `
            <div style="font-weight:700;font-size:15px;margin-bottom:10px">AI 自动补全设置（本地 Ollama）</div>
            <div style="margin-bottom:8px">
                <div style="opacity:.8;margin-bottom:3px">Ollama 服务地址</div>
                <input id="h3-ai-url" type="text" style="width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:rgba(0,0,0,0.25);color:inherit" />
            </div>
            <div style="margin-bottom:8px">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px">
                    <span style="opacity:.8">Ollama 模型（留空则自动选第一个）</span>
                    <span id="h3-ai-status" style="font-size:11px;opacity:.75">检测中…</span>
                </div>
                <select id="h3-ai-model" style="width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:#1f1f28;color:inherit"></select>
            </div>
            <div style="display:flex;gap:16px;margin:10px 0 14px">
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                    <input id="h3-ai-civitai" type="checkbox" /> 启用 Civitai 哈希查询
                </label>
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                    <input id="h3-ai-ollama" type="checkbox" /> 启用 Ollama 摘要
                </label>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
                <button id="h3-ai-cancel" style="padding:6px 14px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:inherit;cursor:pointer">取消</button>
                <button id="h3-ai-save" style="padding:6px 14px;border-radius:6px;border:none;background:#6c63ff;color:#fff;cursor:pointer;font-weight:600">保存设置</button>
            </div>
        `;
        mask.appendChild(box);
        document.body.appendChild(mask);

        const urlEl = box.querySelector("#h3-ai-url");
        const modelEl = box.querySelector("#h3-ai-model");
        const statusEl = box.querySelector("#h3-ai-status");
        const civEl = box.querySelector("#h3-ai-civitai");
        const ollEl = box.querySelector("#h3-ai-ollama");

        box.querySelector("#h3-ai-cancel").addEventListener("click", () => mask.remove());

        try {
            const d = await fetchJson(api, "/h3_ai_notes/config", "GET");
            const cfg = d.config || {};
            urlEl.value = cfg.ollama_url || "http://127.0.0.1:11434";
            civEl.checked = cfg.enable_civitai !== false;
            ollEl.checked = cfg.enable_ollama !== false;
            const models = d.ollama_models || [];
            modelEl.innerHTML = `<option value="">（自动选择第一个可用模型）</option>` +
                models.map((m) => `<option value="${m}">${m}</option>`).join("");
            modelEl.value = cfg.ollama_model || "";
            statusEl.textContent = d.ollama_ok
                ? `已连接（${models.length} 个模型）`
                : "未检测到 Ollama 运行";
            statusEl.style.color = d.ollama_ok ? "#6ee7b7" : "#fca5a5";
        } catch (e) {
            statusEl.textContent = "读取配置失败（请重启 ComfyUI）";
            statusEl.style.color = "#fca5a5";
        }

        box.querySelector("#h3-ai-save").addEventListener("click", async () => {
            try {
                const saved = await fetchJson(api, "/h3_ai_notes/config", "POST", {
                    ollama_url: urlEl.value.trim() || "http://127.0.0.1:11434",
                    ollama_model: modelEl.value,
                    enable_civitai: civEl.checked,
                    enable_ollama: ollEl.checked,
                });
                mask.remove();
                if (onFlash) onFlash(saved.ollama_ok ? "Ollama 配置已保存并已连接" : "配置已保存（当前未检测到 Ollama 运行）", !saved.ollama_ok);
            } catch (e) {
                if (onFlash) onFlash("保存失败:" + (e?.message || e), true);
            }
        });
    }

    window.__H3_AI_NOTES__ = { enrichItems, openConfigModal };
})();
