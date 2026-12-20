// views/maa_view.js —— 「当前工作流 -> 模型校准」视图（复用原模型自动填充 ProblemsPanel）
import { div, toast } from "../ui-kit.js";
import { ProblemsPanel } from "../../maa/panel.js";

function _collectWorkflowDeps(app) {
  const nodes = app?.graph?._nodes || [];
  const models = new Set();
  const loras = new Map();
  const nodeTypes = new Set();
  const extRe = /\.(safetensors|ckpt|pt|pth|gguf|bin|onnx)$/i;

  for (const n of nodes) {
    if (!n) continue;
    const t = String(n.type || n.comfyClass || "");
    if (t) nodeTypes.add(t);
    const ws = n.widgets || [];
    // 智能 LoRA 节点特殊解析（只收录启用的条目及权重）
    if (t === "H3SmartLoRALoader" || t.toLowerCase().includes("smartlora")) {
      const byName = Object.fromEntries(ws.map((w) => [String(w.name || ""), w.value]));
      for (let i = 1; i <= 30; i++) {
        const name = String(byName[`lora_name_${i}`] || "").trim();
        const on = byName[`lora_on_${i}`] ?? byName[`enable_${i}`];
        const wt = byName[`lora_wt_${i}`] ?? byName[`strength_${i}`] ?? 1;
        if (name && name !== "None" && name !== "无" && on !== false) {
          loras.set(name, wt);
        }
      }
      continue;
    }
    for (const w of ws) {
      const val = typeof w?.value === "string" ? w.value.trim() : "";
      if (!val || val === "None" || val === "无" || !extRe.test(val)) continue;
      const wn = String(w.name || "").toLowerCase();
      if (wn.includes("lora") || t.toLowerCase().includes("lora")) {
        if (!loras.has(val)) loras.set(val, "");
      } else {
        models.add(val);
      }
    }
  }
  const lines = [
    `# 工作流依赖清单（共 ${nodes.length} 个节点）`,
    "",
    `## 大模型 / 权重文件（${models.size}）`,
    ...(models.size ? [...models].map((m) => `- ${m}`) : ["- 无"]),
    "",
    `## LoRA（${loras.size}）`,
    ...(loras.size
      ? [...loras.entries()].map(([k, wt]) => (wt !== "" ? `- ${k}（权重：${wt}）` : `- ${k}`))
      : ["- 无"]),
    "",
    `## 使用到的节点类型（${nodeTypes.size} 种）`,
    [...nodeTypes].sort().join("、") || "无",
  ];
  return { text: lines.join("\n"), modelCount: models.size, loraCount: loras.size };
}

export class MaaView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this.el.style.cssText = "height:100%;display:flex;flex-direction:column;overflow:hidden;";
    this._maaPanel = null;
    this._mounted = false;
  }

  onEnter() {
    if (!this._mounted) {
      this._mounted = true;
      const app = this.panel?.app;
      const bar = document.createElement("div");
      bar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-bottom:1px solid rgba(148,163,184,0.16);background:rgba(15,23,42,0.45);flex-shrink:0;";
      bar.innerHTML = `<span style="font-size:12.5px;color:#94a3b8;">分享工作流给别人前，可一键导出所需模型与 LoRA 清单</span>`;
      const expBtn = document.createElement("button");
      expBtn.type = "button";
      expBtn.textContent = "📋 导出依赖清单";
      expBtn.style.cssText = "padding:5px 12px;border-radius:7px;border:1px solid rgba(229,184,75,0.55);background:rgba(229,184,75,0.14);color:#fde68a;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;";
      expBtn.onclick = async () => {
        const res = _collectWorkflowDeps(app);
        try {
          await navigator.clipboard.writeText(res.text);
          toast(`已复制依赖清单（模型 ${res.modelCount} 个 / LoRA ${res.loraCount} 个）`, "success");
        } catch {
          toast("复制失败，请检查浏览器剪贴板权限", "error");
        }
      };
      bar.appendChild(expBtn);
      this.el.appendChild(bar);

      const host = document.createElement("div");
      host.style.cssText = "flex:1;min-height:0;overflow:auto;";
      this.el.appendChild(host);

      this._maaPanel = new ProblemsPanel(app, {
        onRedetect: () => window.BuchiMaa?.redetect?.(),
      });
      this._maaPanel.mount(host);
    }
    window.BuchiMaa?.ensureBackend?.();
    // 进入「模型校准」即自动检测当前工作流，免去每次手动点「重新检测」
    setTimeout(() => {
      try { window.BuchiMaa?.redetect?.(); } catch (_) {}
    }, 80);
  }

  destroy() {
    try { this._maaPanel?.destroy?.(); } catch (_) {}
    this._maaPanel = null;
    this._mounted = false;
  }
}
