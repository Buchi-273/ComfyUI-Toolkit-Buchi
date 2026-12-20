// views/node_picker_bridge.js —— Buchi管理 与画布节点的统一选卡/填入桥接
import { toast } from "../ui-kit.js";

const WF_DIR_KEY = "buchi_mgr_wf_last_dir_v1";
const _pickCtx = { lora: null, model: null };

export function getActiveWorkflowKey() {
  try {
    const app = window.app;
    const raw =
      app?.extensionManager?.workflow?.activeWorkflow?.path ||
      app?.extensionManager?.workflow?.activeWorkflow?.filename ||
      app?.graph?.extra?.workflow_name ||
      document.title ||
      "default";
    return String(raw || "default").trim();
  } catch {
    return "default";
  }
}

export function loadWfDir(wfKey, kind) {
  try {
    const map = JSON.parse(localStorage.getItem(WF_DIR_KEY) || "{}");
    const k = `${wfKey || getActiveWorkflowKey()}::${kind}`;
    return typeof map[k] === "string" ? map[k] : "";
  } catch {
    return "";
  }
}

export function saveWfDir(wfKey, kind, dir) {
  try {
    const map = JSON.parse(localStorage.getItem(WF_DIR_KEY) || "{}");
    const k = `${wfKey || getActiveWorkflowKey()}::${kind}`;
    map[k] = String(dir || "");
    localStorage.setItem(WF_DIR_KEY, JSON.stringify(map));
  } catch {}
}

export function setPickContext(kind, ctx) {
  _pickCtx[kind] = ctx || null;
}

export function getPickContext(kind) {
  return _pickCtx[kind] || null;
}

export function clearPickContext(kind) {
  _pickCtx[kind] = null;
}

const NODE_PALETTE = [
  { bg: "#6366f1", border: "#a5b4fc", glow: "rgba(99,102,241,0.55)", name: "紫", nodeColor: "#4f46a5" },
  { bg: "#0891b2", border: "#67e8f9", glow: "rgba(6,182,212,0.55)", name: "青", nodeColor: "#0e7490" },
  { bg: "#ea580c", border: "#fdba74", glow: "rgba(249,115,22,0.55)", name: "橙", nodeColor: "#c2410c" },
  { bg: "#16a34a", border: "#86efac", glow: "rgba(22,163,74,0.55)", name: "绿", nodeColor: "#15803d" },
  { bg: "#db2777", border: "#f9a8d4", glow: "rgba(236,72,153,0.55)", name: "玫", nodeColor: "#be185d" },
  { bg: "#ca8a04", border: "#fde047", glow: "rgba(234,179,8,0.55)", name: "黄", nodeColor: "#a16207" },
  { bg: "#2563eb", border: "#93c5fd", glow: "rgba(59,130,246,0.55)", name: "蓝", nodeColor: "#1d4ed8" },
  { bg: "#9333ea", border: "#d8b4fe", glow: "rgba(168,85,247,0.55)", name: "品", nodeColor: "#7e22ce" },
];

const _normPath = (s) => String(s || "").replace(/\\/g, "/").trim().toLowerCase();

function _makeKeys(v) {
  const s = _normPath(v);
  if (!s || s === "none" || s === "无" || s === "未选择") return [];
  const keys = [s];
  const stripped = s.replace(/^(diffusion_models|checkpoints|unet|loras)\//i, "");
  if (stripped && stripped !== s) keys.push(stripped);
  const base = s.split("/").pop();
  if (base) {
    keys.push(base);
    const noExt = base.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, "");
    if (noExt) keys.push(noExt);
  }
  return keys;
}

/**
 * 扫描当前工作流同类节点，按一节点一颜色分配调色板，并提取每个节点的槽位序号（1, 2, 3...）
 */
export function getGraphNodeColorMap(kind) {
  const targetType = kind === "lora" ? "H3SmartLoRALoader" : "H3SmartModelLoader";
  const allNodes = [];
  const visit = (nodes) => {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (!n) continue;
      if (n.subgraph && Array.isArray(n.subgraph._nodes)) visit(n.subgraph._nodes);
      const ws = Array.isArray(n.widgets) ? n.widgets : [];
      const isSmart = n.type === targetType;
      const slots = new Map();
      let seq = 0;
      for (const w of ws) {
        if (!w || typeof w.value !== "string") continue;
        const wn = String(w.name || "").toLowerCase();
        let matchSlot = 0;
        if (kind === "lora") {
          const m = wn.match(/^lora_name(?:_(\d+))?$/);
          if (m) matchSlot = m[1] ? Number(m[1]) : ++seq;
          else if (wn === "lora") matchSlot = ++seq;
        } else {
          const m = wn.match(/^(?:model_name|unet_name|ckpt_name|checkpoint_name)(?:_(\d+))?$/);
          if (m) matchSlot = m[1] ? Number(m[1]) : ++seq;
        }
        if (matchSlot > 0) {
          const ks = _makeKeys(w.value);
          for (const k of ks) {
            if (!slots.has(k)) slots.set(k, matchSlot);
          }
        }
      }
      if (isSmart || slots.size > 0) {
        allNodes.push({
          node: n,
          id: Number(n.id) || 0,
          isSmart,
          title: n.title || (kind === "lora" ? `LoRA #${n.id}` : `模型 #${n.id}`),
          slots,
        });
      }
    }
  };
  try {
    visit(window.app?.graph?._nodes);
  } catch {}
  // 智能节点优先，同类型按节点 ID 升序保证颜色稳定不变
  allNodes.sort((a, b) => (a.isSmart === b.isSmart ? a.id - b.id : a.isSmart ? -1 : 1));
  let dirty = false;
  const entries = allNodes.map((item, idx) => {
    const color = NODE_PALETTE[idx % NODE_PALETTE.length];
    if (item.isSmart && item.node) {
      if (item.node.color !== color.nodeColor || item.node.bgcolor) {
        item.node.color = color.nodeColor;
        item.node.bgcolor = undefined;
        dirty = true;
      }
    }
    return { ...item, index: idx + 1, color };
  });
  if (dirty) {
    try { window.app?.graph?.setDirtyCanvas?.(true, true); } catch {}
  }
  return { entries };
}

export function lookupGraphItemSlot(colorMap, rel, stem, preferredNode = null) {
  if (!colorMap || !colorMap.entries || !colorMap.entries.length) return null;
  const keys = [..._makeKeys(rel), ..._makeKeys(stem)];
  if (!keys.length) return null;
  const checkEntry = (entry) => {
    for (const k of keys) {
      if (entry.slots.has(k)) {
        return {
          slot: entry.slots.get(k),
          index: entry.index,
          color: entry.color,
          title: entry.title,
          node: entry.node,
          isPreferred: preferredNode ? entry.node === preferredNode : false,
        };
      }
    }
    return null;
  };
  if (preferredNode) {
    const pref = colorMap.entries.find((e) => e.node === preferredNode);
    if (pref) {
      const hit = checkEntry(pref);
      if (hit) return hit;
    }
  }
  for (const entry of colorMap.entries) {
    if (preferredNode && entry.node === preferredNode) continue;
    const hit = checkEntry(entry);
    if (hit) return hit;
  }
  return null;
}

export function createNodeColorLegend(kind, { filterNodeId = null, onToggleFilter = null } = {}) {
  const colorMap = getGraphNodeColorMap(kind);
  if (!colorMap.entries.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "buchi-bf-node-legend";
  wrap.style.cssText = "display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;margin-right:4px;";
  colorMap.entries.forEach((e, idx) => {
    const label = `节点${idx + 1}`;
    const active = filterNodeId != null && Number(filterNodeId) === Number(e.id);
    const btnEl = document.createElement("button");
    btnEl.type = "button";
    btnEl.textContent = label;
    btnEl.title = `${e.title} (#${e.id})\n点击仅查看该节点已选内容（再点恢复）`;
    btnEl.style.cssText = active
      ? `height:28px;padding:0 10px;border-radius:7px;font-size:12.5px;font-weight:700;cursor:pointer;background:${e.color.bg};border:1.5px solid ${e.color.border};color:#fff;box-shadow:0 0 10px ${e.color.glow};white-space:nowrap;`
      : `height:28px;padding:0 10px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;background:${e.color.nodeBg};border:1.5px solid ${e.color.bg};color:${e.color.border};white-space:nowrap;`;
    btnEl.onclick = (ev) => {
      ev.stopPropagation();
      if (typeof onToggleFilter === "function") onToggleFilter(e, idx + 1);
    };
    wrap.appendChild(btnEl);
  });
  return wrap;
}

export function removeItemFromGraphNode(kind, node, slotIdx) {
  if (!node || !slotIdx) return false;
  if (typeof node.__h3RemoveSlot === "function") {
    node.__h3RemoveSlot(slotIdx);
    try { window.app?.graph?.setDirtyCanvas?.(true, true); } catch {}
    return true;
  }
  const wName = kind === "lora" ? `lora_name_${slotIdx}` : `model_name_${slotIdx}`;
  const w = (node.widgets || []).find((x) => x && x.name === wName);
  if (w) {
    w.value = "None";
    try { window.app?.graph?.setDirtyCanvas?.(true, true); } catch {}
    return true;
  }
  return false;
}

export function showOtherNodeActionMenu({ anchorEl, kind, item, hit, targetEntry, onDone }) {
  const old = document.getElementById("buchi-bf-node-action-pop");
  if (old) old.remove();
  const pop = document.createElement("div");
  pop.id = "buchi-bf-node-action-pop";
  const rect = anchorEl.getBoundingClientRect();
  pop.style.cssText = [
    "position:fixed",
    `left:${Math.min(window.innerWidth - 190, Math.max(8, rect.left))}px`,
    `top:${Math.min(window.innerHeight - 130, rect.bottom + 4)}px`,
    "z-index:99999",
    "min-width:168px",
    "padding:6px",
    "border-radius:8px",
    "background:#111827",
    "border:1px solid rgba(148,163,184,0.35)",
    "box-shadow:0 8px 24px rgba(0,0,0,0.65)",
    "display:flex",
    "flex-direction:column",
    "gap:4px",
  ].join(";");

  const close = () => {
    pop.remove();
    document.removeEventListener("pointerdown", onOut, true);
  };
  const onOut = (ev) => {
    if (!pop.contains(ev.target)) close();
  };
  setTimeout(() => document.addEventListener("pointerdown", onOut, true), 0);

  const mkItem = (txt, color, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = txt;
    b.style.cssText = `text-align:left;padding:6px 10px;border-radius:6px;border:none;background:rgba(255,255,255,0.05);color:${color || "#e2e8f0"};font-size:12.5px;cursor:pointer;white-space:nowrap;`;
    b.onmouseenter = () => { b.style.background = "rgba(255,255,255,0.12)"; };
    b.onmouseleave = () => { b.style.background = "rgba(255,255,255,0.05)"; };
    b.onclick = (e) => { e.stopPropagation(); close(); fn(); if (onDone) onDone(); };
    return b;
  };

  const targetLbl = targetEntry ? `节点${targetEntry.index}` : "当前节点";
  const hitLbl = hit.index ? `节点${hit.index}` : (hit.title || "原节点");

  if (targetEntry && targetEntry.node && targetEntry.node !== hit.node) {
    pop.appendChild(mkItem(`⇄ 移到${targetLbl}`, "#a5b4fc", () => {
      removeItemFromGraphNode(kind, hit.node, hit.slot);
      addItemsToGraphNode(kind, targetEntry.node, [item]);
    }));
    pop.appendChild(mkItem(`+ 同时加入${targetLbl}`, "#67e8f9", () => {
      addItemsToGraphNode(kind, targetEntry.node, [item]);
    }));
  }
  pop.appendChild(mkItem(`✕ 从${hitLbl}移除`, "#fca5a5", () => {
    removeItemFromGraphNode(kind, hit.node, hit.slot);
  }));
  document.body.appendChild(pop);
}

export function getGraphUsedSet(kind) {
  const cm = getGraphNodeColorMap(kind);
  const used = new Set();
  for (const e of cm.entries) {
    for (const k of e.slots.keys()) used.add(k);
  }
  return used;
}

export function isItemInGraphSet(usedSet, rel, stem) {
  if (!usedSet || !usedSet.size) return false;
  for (const k of [..._makeKeys(rel), ..._makeKeys(stem)]) {
    if (usedSet.has(k)) return true;
  }
  return false;
}

/**
 * 扫描当前画布上可接收 LoRA / 模型的节点，当前选中的节点排最前
 */
export function findGraphTargetNodes(kind) {
  try {
    const app = window.app;
    const nodes = app?.graph?._nodes;
    if (!Array.isArray(nodes)) return [];
    const targetType = kind === "lora" ? "H3SmartLoRALoader" : "H3SmartModelLoader";
    const selectedSet = new Set(Object.values(app?.canvas?.selected_nodes || {}));
    const matched = nodes.filter((n) => n && n.type === targetType);
    matched.sort((a, b) => {
      const sa = selectedSet.has(a) ? 0 : 1;
      const sb = selectedSet.has(b) ? 0 : 1;
      return sa - sb;
    });
    return matched;
  } catch {
    return [];
  }
}

function _matchWidgetValue(node, widgetName, rawRel, fallbackName) {
  const norm = (s) => String(s || "").replace(/\\/g, "/").toLowerCase();
  const relN = norm(rawRel);
  const baseN = relN.split("/").pop() || norm(fallbackName);
  const w = (node?.widgets || []).find((x) => x && x.name === widgetName);
  const vals = Array.isArray(w?.options?.values) ? w.options.values : [];
  let hit = vals.find(
    (v) => v && v !== "None" && (norm(v) === relN || relN.endsWith("/" + norm(v)) || norm(v).endsWith("/" + relN))
  );
  if (!hit && baseN) {
    hit = vals.find((v) => v && v !== "None" && norm(v).split("/").pop() === baseN);
  }
  if (!hit) {
    hit = String(rawRel || fallbackName || "").replace(/^diffusion_models[/\\]/i, "");
  }
  return hit;
}

export function addItemsToGraphNode(kind, targetNode, items) {
  if (!Array.isArray(items) || !items.length) return false;
  const app = window.app;
  let node = targetNode;
  if (!node) {
    try {
      const cls = kind === "lora" ? "H3SmartLoRALoader" : "H3SmartModelLoader";
      node = window.LiteGraph?.createNode?.(cls);
      if (!node || !app?.graph) {
        toast("当前画布不可用，无法创建节点", "error");
        return false;
      }
      const ds = app?.canvas?.ds;
      const cx = ds ? (-ds.offset[0] + (app.canvas.canvas?.width || 800) / (2 * (ds.scale || 1))) : 200;
      const cy = ds ? (-ds.offset[1] + (app.canvas.canvas?.height || 600) / (2 * (ds.scale || 1))) : 200;
      node.pos = [Math.round(cx - 160), Math.round(cy - 100)];
      app.graph.add(node);
    } catch (e) {
      toast("创建节点失败：" + (e.message || e), "error");
      return false;
    }
  }

  const wName = kind === "lora" ? "lora_name_1" : "model_name_1";
  const matchedList = items.map((it) => _matchWidgetValue(node, wName, it.rel || it.id, it.name || it.stem));

  if (kind === "lora" && typeof node.__h3AddLoras === "function") {
    node.__h3AddLoras(matchedList);
    toast(`已加入 ${matchedList.length} 个 LoRA 到「${node.title || "智能LoRA"}」`, "success");
    return true;
  }
  if (kind === "model" && typeof node.__h3AddModels === "function") {
    node.__h3AddModels(matchedList);
    toast(`已加入 ${matchedList.length} 个模型到「${node.title || "智能大模型"}」`, "success");
    return true;
  }
  toast("目标节点未就绪，请先在画布中选中节点后再试", "error");
  return false;
}

/**
 * 渲染底部浮动选卡操作条（同时兼容：1. 从节点唤起填入  2. 自主浏览勾选加入画布节点）
 */
export function renderPickActionBar({ host, kind }) {
  if (!host) return;
  const bar = host.querySelector(`#buchi-bf-pick-bar-${kind}`);
  if (bar) bar.remove();
}
