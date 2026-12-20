// -*- coding: utf-8 -*-
/**
 * h3_visual_picker.js
 * ===================
 * 智能模型路由 (Buchi) 新版可视化模型 / LoRA 选择器:
 * - 左侧紧凑多级目录树 (1~3+ 级折叠展开 + 收藏 / 最近)
 * - 顶部实时搜索 + 卡片/列表切换 + 右上角 C站健康图「一键拉图」
 * - 卡片 2 行完整文件名 + 干净真实封面 + 就地手改备注 + Ctrl+V/选图设封面
 */

const STYLE_ID = "h3-visual-picker-style";

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `
.h3vp-mask{position:fixed;inset:0;z-index:10050;pointer-events:none;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;}
.h3vp-box{position:fixed;right:0;top:0;pointer-events:auto;width:50vw;height:100vh;background:#18191e;color:#e5e7eb;border:1px solid #3a3e4d;border-right:none;border-radius:12px 0 0 12px;box-shadow:-12px 0 48px rgba(0,0,0,.65);display:flex;flex-direction:column;overflow:hidden;resize:both;min-width:520px;min-height:420px;box-sizing:border-box;}
.h3vp-tree::-webkit-scrollbar,.h3vp-main::-webkit-scrollbar{width:5px;height:5px;}
.h3vp-tree::-webkit-scrollbar-thumb,.h3vp-main::-webkit-scrollbar-thumb{background:#383c4c;border-radius:999px;}
.h3vp-tree::-webkit-scrollbar-track,.h3vp-main::-webkit-scrollbar-track{background:transparent;}
.h3vp-top{display:flex;align-items:center;gap:8px;padding:10px 14px;background:#1e2028;border-bottom:1px solid #2b2e39;flex-wrap:wrap;cursor:move;user-select:none;}
.h3vp-title{display:flex;align-items:center;gap:7px;font-size:14px;font-weight:700;color:#f3f4f6;margin-right:4px;white-space:nowrap;}
.h3vp-dot{width:8px;height:8px;border-radius:50%;background:#6366f1;}
.h3vp-search{flex:1;min-width:120px;max-width:240px;background:#131419;border:1px solid #2f3340;border-radius:8px;color:#f3f4f6;font-size:13.5px;padding:6px 10px;outline:none;}
.h3vp-search:focus{border-color:#6366f1;}
.h3vp-btn{background:#131419;border:1px solid #2f3340;color:#cbd5e1;border-radius:8px;font-size:13px;padding:5px 10px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:.15s;}
.h3vp-btn:hover{border-color:#6366f1;color:#fff;}
.h3vp-btn.active,.h3vp-btn.primary{background:#4f46e5;border-color:#4f46e5;color:#fff;}
.h3vp-btn:disabled{opacity:.55;cursor:not-allowed;}
.h3vp-seg{display:inline-flex;background:#131419;border:1px solid #2f3340;border-radius:8px;padding:2px;gap:2px;}
.h3vp-seg button{border:none;background:transparent;color:#94a3b8;font-size:13px;padding:4px 9px;border-radius:6px;cursor:pointer;}
.h3vp-seg button.active{background:#4f46e5;color:#fff;font-weight:500;}
.h3vp-body{flex:1;min-height:0;display:flex;overflow:hidden;}
.h3vp-tree{width:214px;flex-shrink:0;background:#1b1d24;border-right:1px solid #2b2e39;padding:8px 6px;overflow-y:auto;user-select:none;font-size:13.5px;}
.h3vp-tree-sec{font-size:12px;color:#7b8698;padding:7px 6px 4px;font-weight:700;letter-spacing:.3px;}
.h3vp-trow{display:flex;align-items:center;border-radius:7px;cursor:pointer;color:#cbd5e1;transition:.12s;}
.h3vp-trow:hover{background:#262934;color:#fff;}
.h3vp-trow.active{background:#4f46e5;color:#fff;font-weight:500;}
.h3vp-trow.dragover{outline:2px dashed #818cf8;background:#2e3350;color:#fff;}
.h3vp-tacts{display:none;align-items:center;gap:2px;padding-right:4px;flex-shrink:0;}
.h3vp-trow:hover .h3vp-tacts{display:inline-flex;}
.h3vp-tact{border:none;background:transparent;color:inherit;cursor:pointer;font-size:11px;padding:1px 3px;border-radius:4px;opacity:.8;}
.h3vp-tact:hover{background:rgba(255,255,255,.16);opacity:1;}
.h3vp-tree-hdr{display:flex;align-items:center;justify-content:space-between;padding:6px 6px 4px;}
.h3vp-ttog{width:16px;height:26px;border:none;background:transparent;color:inherit;cursor:pointer;padding:0;font-size:11px;opacity:.75;flex-shrink:0;}
.h3vp-tbtn{flex:1;min-width:0;display:flex;align-items:center;justify-content:space-between;gap:4px;border:none;background:transparent;color:inherit;padding:5px 6px 5px 2px;cursor:pointer;text-align:left;font-size:14px;}
.h3vp-tname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.h3vp-tcnt{font-size:13px;opacity:.75;flex-shrink:0;}
.h3vp-main{flex:1;min-width:0;padding:12px;overflow-y:auto;background:#14151a;}
.h3vp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(238px,1fr));gap:13px;align-items:stretch;--h3vp-img-h:200px;}
@media (max-width:760px){.h3vp-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}
.h3vp-card{background:#1c1e26;border:1px solid #2c2f3b;border-radius:11px;overflow:hidden;cursor:pointer;display:flex;flex-direction:column;transition:.15s;}
.h3vp-card:hover{border-color:#6366f1;}
.h3vp-card.sel{border-color:#6366f1;box-shadow:0 0 0 2px rgba(99,102,241,.35);}
.h3vp-fcard{background:#1b1e28;border:1px solid #2f3445;border-radius:11px;cursor:pointer;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:0;padding:0;overflow:hidden;transition:.15s;text-align:center;}
.h3vp-fcard:hover{border-color:#f59e0b;background:#232736;}
.h3vp-fcard.dragover{outline:2px dashed #818cf8;background:#2e3350;}
.h3vp-fcover{flex:0 0 auto;height:var(--h3vp-img-h);display:flex;align-items:center;justify-content:center;background:#161922;}
.h3vp-ficon{font-size:52px;line-height:1;}
.h3vp-fmeta{flex:1 1 auto;box-sizing:border-box;padding:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;border-top:1px solid #262a36;}
.h3vp-fname{font-size:15px;font-weight:700;color:#fff;word-break:break-all;line-height:1.35;}
.h3vp-fcnt{font-size:13px;color:#a9b4c6;}
.h3vp-cover{position:relative;flex:0 0 auto;height:var(--h3vp-img-h);background:#131419;overflow:hidden;display:flex;align-items:center;justify-content:center;}
.h3vp-cover img{width:100%;height:100%;object-fit:cover;object-position:center 20%;display:block;}
.h3vp-nocover{display:flex;flex-direction:column;align-items:center;gap:8px;color:#7c879b;font-size:14px;}
.h3vp-setcov{background:#272a36;border:1px solid #3b3f50;color:#cbd5e1;border-radius:6px;font-size:13px;padding:5px 12px;cursor:pointer;}
.h3vp-setcov:hover{border-color:#6366f1;color:#fff;}
.h3vp-fav{position:absolute;right:7px;top:7px;width:24px;height:24px;border-radius:50%;border:none;background:rgba(0,0,0,.55);color:#fbbf24;cursor:pointer;font-size:13px;display:flex;align-items:center;justify-content:center;}
.h3vp-fav.off{color:#cbd5e1;}
.h3vp-topleft{position:absolute;left:7px;top:7px;display:flex;align-items:center;gap:4px;z-index:2;max-width:calc(100% - 42px);}
.h3vp-civitai{height:26px;padding:0 9px;border-radius:6px;border:1px solid rgba(99,102,241,.55);background:rgba(15,17,24,.78);color:#c7d2fe;cursor:pointer;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;line-height:1;flex-shrink:0;}
.h3vp-civitai:hover{background:#4f46e5;border-color:#818cf8;color:#fff;}
.h3vp-civitai.none{border-color:#3f4354;color:#64748b;background:rgba(15,17,24,.65);}
.h3vp-size{height:26px;padding:0 8px;border-radius:6px;border:1px solid rgba(148,163,184,.32);background:rgba(15,17,24,.75);color:#e2e8f0;font-size:13px;font-weight:700;display:flex;align-items:center;line-height:1;flex-shrink:0;pointer-events:none;}
.h3vp-upd{height:26px;padding:0 9px;border-radius:6px;border:1px solid #f59e0b;background:rgba(217,119,6,.92);color:#fff;font-size:13px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:3px;flex-shrink:0;box-shadow:0 2px 6px rgba(0,0,0,.35);}
.h3vp-upd:hover{background:#ea580c;border-color:#fbbf24;}
.h3vp-added{height:26px;padding:0 9px;border-radius:6px;border:1px solid rgba(16,185,129,.75);background:rgba(6,95,70,.88);color:#a7f3d0;font-size:13px;font-weight:700;display:inline-flex;align-items:center;line-height:1;flex-shrink:0;pointer-events:none;box-shadow:0 2px 6px rgba(0,0,0,.35);}
.h3vp-card.msel{border-color:#22d3ee;box-shadow:0 0 0 2px rgba(34,211,238,.45);}
.h3vp-lrow.msel{border-color:#22d3ee;background:#1e2c36;}
.h3vp-picknum{position:absolute;right:7px;bottom:7px;min-width:24px;height:24px;padding:0 6px;border-radius:999px;background:#0891b2;border:2px solid #67e8f9;color:#fff;font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.5);z-index:3;pointer-events:none;}
.h3vp-lnum{min-width:22px;height:22px;padding:0 5px;border-radius:999px;background:#0891b2;border:1px solid #67e8f9;color:#fff;font-size:11px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}
.h3vp-mfoot{display:none;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:#1e2028;border-top:1px solid #2b2e39;font-size:12px;flex-shrink:0;}
.h3vp-mfoot.show{display:flex;}
.h3vp-mcount{color:#cbd5e1;font-weight:600;}
.h3vp-mcount b{color:#67e8f9;font-size:13px;}
.h3vp-macts{display:flex;align-items:center;gap:8px;}
.h3vp-meta{padding:8px 10px 9px;display:flex;flex-direction:column;gap:4px;flex:1 1 auto;box-sizing:border-box;border-top:1px solid #262a36;}
.h3vp-name{font-size:14.5px;font-weight:700;color:#fff;line-height:1.35;letter-spacing:.15px;word-break:break-all;}
.h3vp-note{font-size:13px;color:#c3cddd;line-height:1.4;min-height:18px;padding:2px 4px;border-radius:5px;border:1px solid transparent;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
.h3vp-note:hover{background:#252834;border-color:#383c4d;color:#e2e8f0;}
.h3vp-note-input{width:100%;box-sizing:border-box;background:#111217;border:1px solid #6366f1;border-radius:5px;color:#f3f4f6;font-size:14px;padding:4px 6px;outline:none;}
.h3vp-list{display:flex;flex-direction:column;gap:7px;}
.h3vp-lrow{display:flex;align-items:center;gap:10px;padding:7px 10px;background:#1c1e26;border:1px solid #2c2f3b;border-radius:10px;cursor:pointer;}
.h3vp-lrow:hover{border-color:#6366f1;}
.h3vp-lrow.sel{border-color:#6366f1;background:#232635;}
.h3vp-lthumb{width:78px;height:56px;border-radius:6px;background:#131419;overflow:hidden;flex-shrink:0;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:12px;}
.h3vp-lthumb img{width:100%;height:100%;object-fit:cover;object-position:center 20%;}
.h3vp-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 14px;background:#1e2028;border-top:1px solid #2b2e39;font-size:13px;}
.h3vp-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#94a3b8;font-family:ui-monospace,Consolas,monospace;font-size:12px;}
.h3vp-status{font-size:12px;color:#a5b4fc;margin-right:6px;white-space:nowrap;}
`;
  document.head.appendChild(s);
}

function loadSet(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); } catch { return new Set(); }
}
function saveSet(key, set) {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch {}
}
function loadArr(key) {
  try { return JSON.parse(localStorage.getItem(key) || "[]"); } catch { return []; }
}
function pushRecent(key, val) {
  if (!val) return;
  const arr = loadArr(key).filter(x => x !== val);
  arr.unshift(val);
  try { localStorage.setItem(key, JSON.stringify(arr.slice(0, 16))); } catch {}
}

// ---------- 按当前工作流独立记忆一级目录（模型 / LoRA 各自独立） ----------
function getWorkflowKey() {
  try {
    const app = window.app;
    const wf = app?.extensionManager?.workflow?.activeWorkflow;
    const wfId = wf?.path || wf?.key || wf?.filename;
    if (wfId) return `wf:${wfId}`;
    const g = app?.graph;
    if (g?.id) return `gid:${g.id}`;
    if (g) {
      if (!g.__h3vpWfUid) g.__h3vpWfUid = `g_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      return g.__h3vpWfUid;
    }
  } catch {}
  return "wf:default";
}

function getTopFolder(relPath) {
  if (!relPath || typeof relPath !== "string") return "";
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const idx = norm.indexOf("/");
  return idx > 0 ? norm.slice(0, idx) : "";
}

function normRelPath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

// 扫描当前工作流中所有同类型节点已添加的模型/LoRA路径集合
function collectAddedInWorkflow(kind) {
  const set = new Set();
  try {
    const nodes = window.app?.graph?._nodes;
    if (!Array.isArray(nodes)) return set;
    for (const n of nodes) {
      const t = String(n?.type || n?.comfyClass || "");
      const isMatch = kind === "lora"
        ? /lora/i.test(t)
        : /(model|unet|checkpoint|diffusion)/i.test(t);
      if (!isMatch) continue;
      const widgets = n?.widgets;
      if (!Array.isArray(widgets)) continue;
      for (const w of widgets) {
        const wn = String(w?.name || "");
        const val = w?.value;
        if (typeof val !== "string" || !val || val === "None" || val === "无") continue;
        if (kind === "lora" && !/lora_name|lora/i.test(wn)) continue;
        if (kind === "model" && !/model_name|unet_name|ckpt_name|diffusion/i.test(wn)) continue;
        set.add(normRelPath(val));
      }
    }
  } catch {}
  return set;
}

function getWfTopDirStore() {
  if (!window.__H3_VP_WF_TOPDIR__) {
    let init = {};
    try { init = JSON.parse(sessionStorage.getItem("h3vp_wf_topdir_v1") || "{}") || {}; } catch {}
    window.__H3_VP_WF_TOPDIR__ = init;
  }
  return window.__H3_VP_WF_TOPDIR__;
}

function loadWfTopDir(wfKey, kind) {
  try {
    return getWfTopDirStore()?.[wfKey]?.[kind] || "";
  } catch {
    return "";
  }
}

function saveWfTopDir(wfKey, kind, topDir) {
  if (!wfKey || !topDir) return;
  try {
    const store = getWfTopDirStore();
    if (!store[wfKey]) store[wfKey] = {};
    store[wfKey][kind] = topDir;
    sessionStorage.setItem("h3vp_wf_topdir_v1", JSON.stringify(store));
  } catch {}
}

function inferTopFolderFromGraph(kind, validTopDirs) {
  try {
    const nodes = window.app?.graph?._nodes;
    if (!Array.isArray(nodes) || !nodes.length) return "";
    const isTargetNode = (n, strict) => {
      const t = String(n?.type || n?.comfyClass || "");
      if (kind === "lora") return strict ? /H3SmartLoRA/i.test(t) : /lora/i.test(t);
      return strict ? /H3SmartModel/i.test(t) : /(model|unet|checkpoint|diffusion)/i.test(t);
    };
    const pickFromNode = (n) => {
      const widgets = n?.widgets;
      if (!Array.isArray(widgets)) return "";
      for (const w of widgets) {
        const val = w?.value;
        if (typeof val !== "string" || !val || val === "None" || val === "无") continue;
        const top = getTopFolder(val);
        if (top && validTopDirs.has(top)) return top;
      }
      return "";
    };
    // 优先从不吃插件同类型节点推断，再兜底扫描工作流中其他同类型节点
    for (const strict of [true, false]) {
      for (const n of nodes) {
        if (!isTargetNode(n, strict)) continue;
        const hit = pickFromNode(n);
        if (hit) return hit;
      }
    }
  } catch {}
  return "";
}

/**
 * 打开可视化模型/LoRA选择器
 * @param {Object} opts
 * @param {"model"|"lora"} opts.kind
 * @param {string} opts.title
 * @param {string[]} opts.items          所有模型相对路径列表
 * @param {Object} opts.notesMap         { name: string } 备注映射
 * @param {string} opts.currentValue     当前已选值
 * @param {Function} opts.onSelect       (newVal: string) => void
 * @param {Function} [opts.onRefresh]    async () => { items, notesMap }
 * @param {Function} [opts.onNoteSaved]  (name, note) => void
 */
// 记录最近一次点击的节点面板容器，供 openVisualPicker 识别“来源节点”
let _lastOwnerNodeEl = null;
if (typeof window !== "undefined" && !window.__H3_VP_OWNER_TRACKED__) {
  window.__H3_VP_OWNER_TRACKED__ = true;
  window.addEventListener("pointerdown", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest(".h3vp-mask, .h3vp-box")) return;
    const hit = t.closest("[data-node-id], .h3-lora-root, .h3-model-root, .dom-widget");
    if (hit) _lastOwnerNodeEl = hit;
  }, true);
}

/** 归一化名称：取文件名、去后缀、小写。
 *  备注库(/h3_*_notes/reload)返回的键本来就是这个形状，卡片这边按相对路径查表，
 *  不归一化就会因为大小写/后缀对不上而全部落空（2026-12-12 修）。
 */
function vpNormName(p) {
  const s = String(p || "").replace(/\\/g, "/");
  const base = s.split("/").pop() || "";
  return base.replace(/\.(safetensors|ckpt|pt|bin|sft)$/i, "").trim().toLowerCase();
}

function vpNormNotes(map) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const key = vpNormName(k) || String(k || "").trim().toLowerCase();
    if (!key) continue;
    const val = typeof v === "string" ? v : (v && v.notes) || "";
    if (val || !(key in out)) out[key] = val;
  }
  return out;
}

function vpNormTriggers(map) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const key = vpNormName(k);
    if (!key) continue;
    if (Array.isArray(v) && v.length) out[key] = v.map(x => String(x).trim()).filter(Boolean);
  }
  return out;
}

export function openVisualPicker(opts) {
  if (typeof window.__BUCHI_OPEN_PICKER__ === "function") {
    const handled = window.__BUCHI_OPEN_PICKER__(opts || {});
    if (handled !== false) return;
  }
  ensureStyles();
  // 若已有打开的浮窗先关闭，避免重叠
  document.querySelectorAll(".h3vp-mask").forEach(el => el.remove());
  const kind = opts.kind === "lora" ? "lora" : "model";
  const favKey = `h3vp_fav_${kind}`;
  const recKey = `h3vp_rec_${kind}`;
  const viewKey = `h3vp_view_${kind}`;

  let items = (opts.items || []).filter(x => x && x !== "None" && x !== "无");
  let notesMap = vpNormNotes(opts.notesMap);
  // 备注库里的手写触发词优先，C站/本地缓存兜底
  let noteTriggers = vpNormTriggers(opts.triggersMap);
  let triggersMap = {};
  if (kind === "lora" && items.length) {
    fetch("/h3_picker/triggers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, names: items }),
    }).then(r => r.json()).then(d => {
      if (d && d.ok && d.triggers) {
        triggersMap = vpNormTriggers(d.triggers);
        if (typeof renderGrid === "function") renderGrid();
      }
    }).catch(() => {});
  }
  const favs = loadSet(favKey);
  const recents = loadArr(recKey);
  const wfKey = getWorkflowKey();
  const validTopDirs = new Set(items.map(getTopFolder).filter(Boolean));

  // 按当前工作流决定默认定位的一级目录：已记忆 > 当前槽位值 > 当前工作流已有同类型节点
  let initTopDir = loadWfTopDir(wfKey, kind);
  if (!initTopDir || !validTopDirs.has(initTopDir)) {
    const fromCur = getTopFolder(opts.currentValue || "");
    if (fromCur && validTopDirs.has(fromCur)) {
      initTopDir = fromCur;
    } else {
      initTopDir = inferTopFolderFromGraph(kind, validTopDirs);
    }
  }
  if (initTopDir && validTopDirs.has(initTopDir)) {
    saveWfTopDir(wfKey, kind, initTopDir);
  } else {
    initTopDir = "";
  }

  const canMulti = typeof opts.onMultiSelect === "function";
  const state = {
    selectedFolder: initTopDir || "__all__",
    expanded: new Set(),
    query: "",
    favOnly: false,
    view: localStorage.getItem(viewKey) || "grid",
    flat: localStorage.getItem(kind === "lora" ? "buchi_mgr_loras_flat" : "buchi_mgr_models_flat") === "1",
    selected: opts.currentValue || "",
    multiMode: canMulti && !!opts.initialMulti,
    multiList: [],
    coverVer: window.__BUCHI_COVER_VER__ || Date.now(),
    pasteTarget: "",
  };

  // ---------- 与 Buchi管理 共用的手动排序与同步 ----------
  const _orderPrefix = "buchi_manual_order_v1_";
  const _folderOrderKey = kind === "lora" ? "loras_folder" : "models_folder";
  const _fileOrderKey = kind === "lora" ? "loras_file" : "models_file";
  const _normOrderPath = (p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const _loadOrderMap = (mk) => {
    try {
      const raw = localStorage.getItem(_orderPrefix + mk);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === "object" ? obj : {};
    } catch { return {}; }
  };
  const _lookupOrder = (map, rawKey) => {
    const k = _normOrderPath(rawKey);
    if (typeof map[k] === "number" && Number.isFinite(map[k])) return map[k];
    if (kind !== "lora") {
      const alt = k.startsWith("diffusion_models/") ? k.slice("diffusion_models/".length) : `diffusion_models/${k}`;
      if (typeof map[alt] === "number" && Number.isFinite(map[alt])) return map[alt];
    }
    return undefined;
  };
  const _saveOrderVal = (mk, rawKey, val) => {
    const map = _loadOrderMap(mk);
    const k = (kind !== "lora" && !_normOrderPath(rawKey).startsWith("diffusion_models/"))
      ? `diffusion_models/${_normOrderPath(rawKey)}`
      : _normOrderPath(rawKey);
    const s = String(val ?? "").trim();
    if (s === "") {
      delete map[k];
      delete map[_normOrderPath(rawKey)];
    } else {
      const num = Number(s);
      if (!Number.isFinite(num)) return false;
      map[k] = num;
    }
    try { localStorage.setItem(_orderPrefix + mk, JSON.stringify(map)); } catch {}
    fetch("/buchi_mgr/sort_order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ moduleKey: mk, map }),
    }).catch(() => {});
    try { window.dispatchEvent(new CustomEvent("buchi:data-changed", { detail: { kind, scope: "order", moduleKey: mk } })); } catch {}
    return true;
  };
  const _applyManualOrder = (mk, arr, getKey) => {
    const map = _loadOrderMap(mk);
    return arr
      .map((item, idx) => {
        const v = _lookupOrder(map, getKey(item));
        return { item, idx, has: typeof v === "number" && Number.isFinite(v), val: v };
      })
      .sort((a, b) => {
        if (a.has && b.has) return a.val !== b.val ? a.val - b.val : a.idx - b.idx;
        if (a.has) return -1;
        if (b.has) return 1;
        return a.idx - b.idx;
      })
      .map((x) => x.item);
  };
  const _createOrderInp = (mk, itemKey) => {
    const map = _loadOrderMap(mk);
    const cur = _lookupOrder(map, itemKey);
    const hasVal = typeof cur === "number" && Number.isFinite(cur);
    const inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "decimal";
    inp.value = hasVal ? String(cur) : "";
    inp.placeholder = "#";
    inp.title = "输入序号排序（与 Buchi管理 同步，清空恢复默认）";
    const styleInp = (filled, focused) => {
      inp.style.cssText = [
        "position:absolute", "top:6px", "left:50%", "transform:translateX(-50%)", "z-index:8",
        "width:38px", "height:22px", "padding:0 4px", "border-radius:5px", "text-align:center",
        "font-size:12px", "font-weight:700", "outline:none", "box-sizing:border-box",
        focused
          ? "background:rgba(37,99,235,0.95);color:#fff;border:1px solid #93c5fd;"
          : filled
            ? "background:rgba(37,99,235,0.88);color:#fff;border:1px solid rgba(147,197,253,0.7);"
            : "background:rgba(15,23,42,0.72);color:#94a3b8;border:1px solid rgba(255,255,255,0.22);",
      ].join(";");
    };
    styleInp(hasVal, false);
    const stop = (e) => e.stopPropagation();
    inp.addEventListener("click", stop);
    inp.addEventListener("mousedown", stop);
    inp.addEventListener("focus", () => { styleInp(!!inp.value.trim(), true); inp.select(); });
    const commit = () => {
      const ok = _saveOrderVal(mk, itemKey, inp.value);
      styleInp(!!inp.value.trim(), false);
      if (ok) renderMain();
    };
    inp.addEventListener("blur", commit);
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { inp.blur(); }
      else if (e.key === "Escape") { inp.value = hasVal ? String(cur) : ""; inp.blur(); }
    });
    return inp;
  };
  // 启动时从后端拉取最新排序
  fetch("/buchi_mgr/sort_order").then((r) => r.json()).then((d) => {
    if (!d || !d.ok || !d.orders) return;
    let changed = false;
    for (const [k, v] of Object.entries(d.orders)) {
      if (!v || typeof v !== "object") continue;
      const merged = Object.assign({}, v, _loadOrderMap(k));
      const s = JSON.stringify(merged);
      if (s !== (localStorage.getItem(_orderPrefix + k) || "{}")) {
        try { localStorage.setItem(_orderPrefix + k, s); } catch {}
        changed = true;
      }
    }
    if (changed && document.body.contains(mask)) renderMain();
  }).catch(() => {});
  const _onBuchiSync = (ev) => {
    if (!document.body.contains(mask)) {
      window.removeEventListener("buchi:data-changed", _onBuchiSync);
      return;
    }
    const det = ev?.detail || {};
    if (det.scope === "cover") state.coverVer = window.__BUCHI_COVER_VER__ || Date.now();
    renderMain();
  };
  window.addEventListener("buchi:data-changed", _onBuchiSync);

  if (initTopDir) {
    state.expanded.add(initTopDir);
  }
  // 默认只展开当前已选模型所在的父目录，避免目录树过长溢出
  if (state.selected && state.selected !== "None") {
    const parts = state.selected.replace(/\\/g, "/").split("/");
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      state.expanded.add(acc);
    }
  }

  const mask = document.createElement("div");
  mask.className = "h3vp-mask notranslate";
  mask.setAttribute("translate", "no");
  mask.innerHTML = `
    <div class="h3vp-box">
      <div class="h3vp-top">
        <div class="h3vp-title"><button class="h3vp-btn h3vp-close" title="关闭" style="padding:3px 7px;margin-right:2px">✕</button><span>${opts.title || (kind === "lora" ? "选择 LoRA" : "选择大模型")}</span></div>
        <button class="h3vp-btn h3vp-back" title="返回上一级目录" disabled>← 返回</button>
        <input class="h3vp-search" type="text" placeholder="搜索文件名、备注..." />
        <button class="h3vp-btn h3vp-recent"><span>🕒</span><span>最近使用</span></button>
        <button class="h3vp-btn h3vp-favonly"><span>☆</span><span>仅收藏</span></button>
        ${canMulti ? `<button class="h3vp-btn h3vp-multi ${state.multiMode ? "active" : ""}" title="开启多选模式，可跨目录勾选多个后一次性填入节点">☑ 多选</button>` : ""}
        <div class="h3vp-seg">
          <button data-v="grid" class="${state.view === "grid" ? "active" : ""}">卡片</button>
          <button data-v="list" class="${state.view === "list" ? "active" : ""}">列表</button>
        </div>
        <button class="h3vp-btn h3vp-flat ${state.flat ? "active" : ""}" title="按文件夹顺序平铺展示所有文件（与 Buchi管理 同步）">${state.flat ? "📁 文件夹" : "⊞ 平铺"}</button>
        <button class="h3vp-btn h3vp-sync" title="从C站为本地无同名图的模型批量拉取健康封面图">⬇ 拉图</button>
        ${kind === "lora" ? `<button class="h3vp-btn h3vp-batch-trig" title="一键从本地或C站批量拉取当前列表 LoRA 的触发词">✨ 拉触发词</button>` : ""}
        <button class="h3vp-btn h3vp-chkupd" title="检测当前列表模型在 Civitai (C站) 是否有新版本">↑ 查更新</button>
        <button class="h3vp-btn h3vp-refresh" title="刷新清单">↻</button>
      </div>
      <div class="h3vp-body">
        <aside class="h3vp-tree"></aside>
        <main class="h3vp-main"></main>
      </div>
      <div class="h3vp-mfoot ${state.multiMode ? "show" : ""}">
        <span class="h3vp-mcount">多选模式：已选 <b>0</b> 个（支持跨目录连续勾选）</span>
        <div class="h3vp-macts">
          <button class="h3vp-btn h3vp-mclear">清空已选</button>
          <button class="h3vp-btn primary h3vp-mconfirm" disabled>确认填入 (0)</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(mask);

  const elBack = mask.querySelector(".h3vp-back");
  const elSearch = mask.querySelector(".h3vp-search");
  const elRecent = mask.querySelector(".h3vp-recent");
  const elFavOnly = mask.querySelector(".h3vp-favonly");
  const elSync = mask.querySelector(".h3vp-sync");
  const elBatchTrig = mask.querySelector(".h3vp-batch-trig");
  if (elBatchTrig) {
    elBatchTrig.onclick = async () => {
      if (elBatchTrig.disabled) return;
      elBatchTrig.disabled = true;
      elBatchTrig.textContent = "⏳ 拉取中…";
      try {
        const targetNames = (typeof getFilteredItems === "function" ? getFilteredItems() : items) || items;
        const r = await fetch("/h3_picker/batch_triggers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, names: targetNames }),
        });
        const d = await r.json();
        if (d && d.ok && d.triggers) {
          Object.assign(triggersMap, vpNormTriggers(d.triggers));
          renderMain();
          elBatchTrig.textContent = `✅ 已拉 ${d.fetched || 0} 个`;
          setTimeout(() => { elBatchTrig.textContent = "✨ 拉触发词"; }, 2200);
        } else {
          elBatchTrig.textContent = "✨ 拉触发词";
        }
      } catch (_) {
        elBatchTrig.textContent = "✨ 拉触发词";
      } finally {
        elBatchTrig.disabled = false;
      }
    };
  }
  const elRefresh = mask.querySelector(".h3vp-refresh");
  const elClose = mask.querySelector(".h3vp-close");
  const elMulti = mask.querySelector(".h3vp-multi");
  const elMfoot = mask.querySelector(".h3vp-mfoot");
  const elMcount = mask.querySelector(".h3vp-mcount");
  const elMclear = mask.querySelector(".h3vp-mclear");
  const elMconfirm = mask.querySelector(".h3vp-mconfirm");
  const elTree = mask.querySelector(".h3vp-tree");
  const elMain = mask.querySelector(".h3vp-main");
  const elStatus = { textContent: "" }; // 顶部标题悬停/轻量提示占位

  const updateMultiBar = () => {
    if (!elMfoot) return;
    elMfoot.classList.toggle("show", !!state.multiMode);
    if (elMulti) elMulti.classList.toggle("active", !!state.multiMode);
    const n = state.multiList.length;
    if (elMcount) elMcount.innerHTML = `多选模式：已选 <b>${n}</b> 个（支持跨目录连续勾选）`;
    if (elMconfirm) {
      elMconfirm.textContent = `确认填入 (${n})`;
      elMconfirm.disabled = n === 0;
    }
  };

  if (elMulti) {
    elMulti.onclick = () => {
      state.multiMode = !state.multiMode;
      updateMultiBar();
      renderMain();
    };
  }
  if (elMclear) {
    elMclear.onclick = () => {
      state.multiList = [];
      updateMultiBar();
      renderMain();
    };
  }
  if (elMconfirm) {
    elMconfirm.onclick = () => {
      if (!state.multiList.length) return;
      const picked = state.multiList.slice();
      for (const p of picked) {
        pushRecent(recKey, p);
      }
      const top = getTopFolder(picked[0]);
      if (top) saveWfTopDir(wfKey, kind, top);
      close();
      opts.onMultiSelect?.(picked);
    };
  }

  const close = () => {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("paste", onPaste);
    mask.remove();
  };

  const confirmPick = (val) => {
    if (val) {
      pushRecent(recKey, val);
      const top = getTopFolder(val);
      if (top) saveWfTopDir(wfKey, kind, top);
    }
    close();
    opts.onSelect?.(val);
  };

  const onKey = (e) => {
    if (e.key === "Escape") close();
  };
  window.addEventListener("keydown", onKey);

  // 支持 Ctrl+V 粘贴剪贴板图片设为当前选中/目标卡片封面
  const onPaste = async (e) => {
    const targetName = state.pasteTarget || state.selected;
    if (!targetName) return;
    const clipItems = e.clipboardData?.items || [];
    for (const ci of clipItems) {
      if (ci.type && ci.type.startsWith("image/")) {
        e.preventDefault();
        const blob = ci.getAsFile();
        if (!blob) return;
        const reader = new FileReader();
        reader.onload = async () => {
          elStatus.textContent = "正在保存封面...";
          try {
            const r = await fetch("/h3_picker/upload_cover", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind, name: targetName, data_url: reader.result }),
            });
            const j = await r.json();
            if (j.ok) {
              state.coverVer = Date.now();
              elStatus.textContent = "封面已保存";
              renderMain();
            } else {
              elStatus.textContent = j.error || "保存失败";
            }
          } catch {
            elStatus.textContent = "保存封面失败";
          }
        };
        reader.readAsDataURL(blob);
        break;
      }
    }
  };
  window.addEventListener("paste", onPaste);

  function getParts(p) {
    return p.replace(/\\/g, "/").split("/");
  }
  function getBaseName(p) {
    const parts = getParts(p);
    return parts[parts.length - 1].replace(/\.safetensors$/i, "");
  }
  function getNote(p) {
    return notesMap[vpNormName(p)] || "";
  }
  function getTrigger(p) {
    const k = vpNormName(p);
    const known = noteTriggers[k];
    if (Array.isArray(known) && known.length) return known;
    return triggersMap[k] || [];
  }
  function coverUrl(p) {
    return `/h3_picker/cover?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(p)}&v=${state.coverVer}`;
  }

  function buildTree() {
    const root = { name: "", full: "", count: 0, children: new Map() };
    items.forEach(p => {
      const dirs = getParts(p).slice(0, -1);
      let cur = root;
      cur.count++;
      let acc = "";
      dirs.forEach(seg => {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!cur.children.has(seg)) cur.children.set(seg, { name: seg, full: acc, count: 0, children: new Map() });
        cur = cur.children.get(seg);
        cur.count++;
      });
    });
    return root;
  }

  function renderTreeNodes(node, depth = 0) {
    let html = "";
    for (const ch of node.children.values()) {
      const hasKids = ch.children.size > 0;
      const isExp = state.expanded.has(ch.full);
      const isSel = state.selectedFolder === ch.full;
      const pad = 4 + depth * 10;
      html += `<div class="h3vp-trow ${isSel ? "active" : ""}" data-dropdir="${ch.full}" style="padding-left:${pad}px">
        <button class="h3vp-ttog" data-tog="${ch.full}">${hasKids ? (isExp ? "▾" : "▸") : ""}</button>
        <button class="h3vp-tbtn" data-dir="${ch.full}"><span class="h3vp-tname" title="${ch.full}">📂 ${ch.name}</span><span class="h3vp-tcnt">${ch.count}</span></button>
        <span class="h3vp-tacts">
          <button class="h3vp-tact" data-act="mkdir" data-path="${ch.full}" title="新建子目录">+</button>
          <button class="h3vp-tact" data-act="rename" data-path="${ch.full}" title="重命名">✎</button>
          <button class="h3vp-tact" data-act="rmdir" data-path="${ch.full}" title="删除空目录">🗑</button>
        </span>
      </div>`;
      if (hasKids && isExp) html += renderTreeNodes(ch, depth + 1);
    }
    return html;
  }

  async function doMoveItem(name, targetDir) {
    elStatus.textContent = `正在移动到 ${targetDir || "根目录"}...`;
    try {
      const r = await fetch("/h3_picker/move_item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, name, target_dir: targetDir }),
      });
      const j = await r.json();
      if (!j.ok) {
        elStatus.textContent = j.error || "移动失败";
        return;
      }
      const newName = j.new_name;
      items = items.map(x => (x === name ? newName : x));
      const nkOld = vpNormName(name), nkNew = vpNormName(newName);
      if (notesMap[nkOld]) { notesMap[nkNew] = notesMap[nkOld]; delete notesMap[nkOld]; }
      if (noteTriggers[nkOld]) { noteTriggers[nkNew] = noteTriggers[nkOld]; delete noteTriggers[nkOld]; }
      if (triggersMap[nkOld]) { triggersMap[nkNew] = triggersMap[nkOld]; delete triggersMap[nkOld]; }
      if (favs.has(name)) { favs.delete(name); favs.add(newName); saveSet(favKey, favs); }
      if (state.selected === name) state.selected = newName;
      state.coverVer = Date.now();
      elStatus.textContent = `已移动（连带 ${j.moved_sidecars || 0} 个配套文件）`;
      try { await window.app?.refreshComboInNodes?.(); } catch {}
      renderTree();
      renderMain();
    } catch {
      elStatus.textContent = "移动请求失败";
    }
  }

  function renderTree() {
    const tree = buildTree();
    const mkQuick = (key, label, cnt, dropDir) =>
      `<div class="h3vp-trow ${state.selectedFolder === key ? "active" : ""}" ${dropDir !== undefined ? `data-dropdir="${dropDir}"` : ""} style="padding-left:6px">
        <button class="h3vp-tbtn" data-dir="${key}"><span class="h3vp-tname">${label}</span><span class="h3vp-tcnt">${cnt}</span></button>
      </div>`;
    elTree.innerHTML = `
      ${mkQuick("__all__", "📁 全部", items.length, "")}
      <div class="h3vp-tree-hdr" style="margin-top:6px">
        <span class="h3vp-tree-sec" style="padding:0">本地目录</span>
        <button class="h3vp-tact" data-act="mkdir" data-path="" title="在根目录新建文件夹" style="font-size:13px;padding:0 5px">+</button>
      </div>
      ${renderTreeNodes(tree, 0)}
    `;
    elTree.querySelectorAll(".h3vp-ttog").forEach(b => {
      b.onclick = (e) => {
        e.stopPropagation();
        const k = b.dataset.tog;
        if (!k) return;
        if (state.expanded.has(k)) state.expanded.delete(k);
        else state.expanded.add(k);
        renderTree();
      };
    });
    elTree.querySelectorAll(".h3vp-tbtn").forEach(b => {
      b.onclick = () => {
        const d = b.dataset.dir;
        state.selectedFolder = d;
        if (d && !d.startsWith("__")) {
          state.expanded.add(d);
          const top = d.split("/")[0];
          if (top) saveWfTopDir(wfKey, kind, top);
        }
        renderTree();
        renderMain();
      };
    });
    // 目录增删改按钮
    elTree.querySelectorAll(".h3vp-tact").forEach(b => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const act = b.dataset.act;
        const p = b.dataset.path || "";
        if (act === "mkdir") {
          const sub = await _vpDarkDialog({ mode: "prompt", title: p ? `在「${p}」下新建子目录` : "在根目录新建文件夹", placeholder: "输入文件夹名称…" });
          if (!sub || !sub.trim()) return;
          const rel = p ? `${p}/${sub.trim()}` : sub.trim();
          const r = await fetch("/h3_picker/mkdir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, path: rel }) });
          const j = await r.json();
          elStatus.textContent = j.ok ? `已新建目录：${rel}` : (j.error || "新建失败");
          if (j.ok) { state.expanded.add(p); renderTree(); }
        } else if (act === "rename") {
          const oldBase = p.split("/").pop();
          const nn = await _vpDarkDialog({ mode: "prompt", title: `重命名目录「${oldBase}」`, defaultValue: oldBase });
          if (!nn || !nn.trim() || nn.trim() === oldBase) return;
          const r = await fetch("/h3_picker/rename_dir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, old_path: p, new_name: nn.trim() }) });
          const j = await r.json();
          elStatus.textContent = j.ok ? "目录已重命名（请点刷新同步清单）" : (j.error || "重命名失败");
          if (j.ok) { try { await window.app?.refreshComboInNodes?.(); } catch {} elRefresh.click(); }
        } else if (act === "rmdir") {
          const ok = await _vpDarkDialog({ mode: "confirm", title: `确定删除空目录「${p}」吗？（非空目录会被自动拦截）` });
          if (!ok) return;
          const r = await fetch("/h3_picker/rmdir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, path: p }) });
          const j = await r.json();
          elStatus.textContent = j.ok ? `已删除空目录：${p}` : (j.error || "删除失败");
          if (j.ok) { state.selectedFolder = "__all__"; renderTree(); renderMain(); }
        }
      };
    });
    // 接收卡片拖拽投放
    elTree.querySelectorAll("[data-dropdir]").forEach(row => {
      row.ondragover = (e) => { e.preventDefault(); row.classList.add("dragover"); };
      row.ondragleave = () => row.classList.remove("dragover");
      row.ondrop = (e) => {
        e.preventDefault();
        row.classList.remove("dragover");
        const dragged = e.dataTransfer?.getData("text/plain");
        if (dragged) doMoveItem(dragged, row.dataset.dropdir || "");
      };
    });
  }

  function getSubfolders(folderKey) {
    if (!folderKey || folderKey.startsWith("__") || state.query || state.favOnly) return [];
    const prefix = folderKey + "/";
    const map = new Map();
    items.forEach(p => {
      const dir = getParts(p).slice(0, -1).join("/");
      if (dir.startsWith(prefix)) {
        const rest = dir.slice(prefix.length).split("/")[0];
        if (rest) {
          const full = `${folderKey}/${rest}`;
          map.set(full, { name: rest, full, count: (map.get(full)?.count || 0) + 1 });
        }
      }
    });
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  function getFiltered() {
    const q = state.query.toLowerCase();
    return items.filter(p => {
      if (state.favOnly && !favs.has(p)) return false;
      if (q) {
        return p.toLowerCase().includes(q) || getNote(p).toLowerCase().includes(q);
      }
      const f = state.selectedFolder;
      if (f === "__fav__") return favs.has(p);
      if (f === "__recent__") return recents.includes(p);
      if (f !== "__all__") {
        // 选中具体目录时，只显示本层直属文件（子目录以文件夹卡片形式排在前面）
        const dir = getParts(p).slice(0, -1).join("/");
        return dir === f;
      }
      return true;
    });
  }

  async function saveNoteToServer(name, newNote) {
    notesMap[vpNormName(name)] = newNote;
    const url = kind === "lora" ? "/h3_lora_notes/save" : "/h3_model_notes/save";
    try {
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, notes: newNote }),
      });
      opts.onNoteSaved?.(name, newNote);
      elStatus.textContent = "备注已保存";
    } catch {
      elStatus.textContent = "备注保存失败";
    }
  }

  function pickLocalImageFor(name) {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.onchange = () => {
      const file = inp.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        elStatus.textContent = "正在上传封面...";
        const r = await fetch("/h3_picker/upload_cover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, name, data_url: reader.result }),
        });
        const j = await r.json();
        if (j.ok) {
          state.coverVer = Date.now();
          elStatus.textContent = "封面已保存";
          renderMain();
        }
      };
      reader.readAsDataURL(file);
    };
    inp.click();
  }

  async function openCivitaiFor(p, btn) {
    const note = getNote(p);
    const m = note && note.match(/https?:\/\/civitai\.(?:com|red)\/models\/[^\s,，。;；)）]+/i);
    if (m) {
      window.open(m[0], "_blank", "noopener");
      return;
    }
    // 必须在用户手势内同步开窗：await 之后再 window.open 会被浏览器弹窗拦截器拦掉
    let win = null;
    try {
      win = window.open("", "_blank");
      if (win) {
        try {
          win.document.write('<title>查找 C 站…</title><body style="margin:0;background:#14151a;color:#9aa6b8;font:14px/1.6 system-ui;padding:32px">正在到 C 站查找这个模型…</body>');
        } catch {}
      }
    } catch {}
    const orig = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "..."; }
    const closeWin = () => { try { if (win && !win.closed) win.close(); } catch {} };
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(`/h3_picker/civitai_url?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(p)}`, { signal: ctl.signal });
      clearTimeout(to);
      const j = await r.json();
      const exact = !!(j.ok && j.found && j.url);
      const target = exact ? j.url : (j.ok && j.searchUrl ? j.searchUrl : "");
      if (target) {
        // 已经预开窗口就直接导航过去，不用再开一个标签
        if (win && !win.closed) {
          try { win.location.replace(target); } catch { window.open(target, "_blank", "noopener"); }
        } else {
          window.open(target, "_blank", "noopener");
        }
        if (!exact) {
          elStatus.textContent = `C站没有精确条目，已按「${j.query || getBaseName(p)}」打开搜索结果`;
          if (btn) btn.title = "点击打开 C 站搜索结果";
        } else if (j.site && j.site !== "civitai") {
          elStatus.textContent = `该模型 C 站无条目，已在 ${j.site} 打开来源页`;
          if (btn) btn.title = `点击在 ${j.site} 打开来源页`;
        } else if (j.by === "search") {
          elStatus.textContent = `C站按名称匹配到：${j.civName || ""}`;
        }
      } else {
        closeWin();
        if (state.noCivitai) state.noCivitai.add(p);
        if (btn) { btn.style.display = "none"; btn.title = j.error || "C站未收录该模型"; }
        elStatus.textContent = `C站没找到「${getBaseName(p)}」：${j.error || "未收录"}`;
      }
      if (btn) setTimeout(() => { btn.textContent = orig; }, 1200);
    } catch (e) {
      closeWin();
      if (btn) { btn.textContent = e && e.name === "AbortError" ? "超时" : "失败"; }
      elStatus.textContent = `C站查询失败：${(e && e.message) || e}`;
      setTimeout(() => { if (btn) btn.textContent = orig; }, 1600);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function toggleSelect(p) {
    if (state.multiMode) {
      const idx = state.multiList.indexOf(p);
      if (idx >= 0) {
        state.multiList.splice(idx, 1);
      } else {
        state.multiList.push(p);
        state.pasteTarget = p;
      }
      updateMultiBar();
      renderMain();
      return;
    }
    if (state.selected === p) {
      state.selected = "";
      state.pasteTarget = "";
      opts.onSelect?.("None");
    } else {
      state.selected = p;
      state.pasteTarget = p;
      pushRecent(recKey, p);
      const top = getTopFolder(p);
      if (top) saveWfTopDir(wfKey, kind, top);
      opts.onSelect?.(p);
    }
    renderTree();
    renderMain();
  }

  function renderMain() {
    elBack.disabled = !state.selectedFolder || state.selectedFolder.startsWith("__");
    const elFlatBtn = mask.querySelector(".h3vp-flat");
    if (elFlatBtn && !elFlatBtn._boundFlat) {
      elFlatBtn._boundFlat = true;
      elFlatBtn.onclick = () => {
        state.flat = !state.flat;
        try { localStorage.setItem(kind === "lora" ? "buchi_mgr_loras_flat" : "buchi_mgr_models_flat", state.flat ? "1" : "0"); } catch {}
        elFlatBtn.classList.toggle("active", state.flat);
        elFlatBtn.textContent = state.flat ? "📁 文件夹" : "⊞ 平铺";
        renderMain();
      };
    }
    const addedSet = collectAddedInWorkflow(kind);
    const rawSubFolders = getSubfolders(state.selectedFolder);
    let subFolders = _applyManualOrder(_folderOrderKey, rawSubFolders, (sf) => sf.full);
    let list = getFiltered();
    const isSpecialView = !!state.search || state.favOnly || (state.selectedFolder && state.selectedFolder.startsWith("__"));
    if (state.flat && !isSpecialView) {
      const prefix = state.selectedFolder ? `${state.selectedFolder.replace(/\\/g, "/")}/` : "";
      const inScope = items.filter((p) => {
        if (!p || p === "None") return false;
        const norm = p.replace(/\\/g, "/");
        return !prefix || norm.startsWith(prefix);
      });
      const folderRank = new Map();
      subFolders.forEach((sf, i) => folderRank.set(sf.name, i));
      const groups = new Map();
      for (const p of inScope) {
        const norm = p.replace(/\\/g, "/");
        const rest = prefix ? norm.slice(prefix.length) : norm;
        const slash = rest.lastIndexOf("/");
        const dk = slash >= 0 ? rest.slice(0, slash) : "";
        if (!groups.has(dk)) groups.set(dk, []);
        groups.get(dk).push(p);
      }
      const sortedKeys = Array.from(groups.keys()).sort((a, b) => {
        if (a === "" && b !== "") return -1;
        if (a !== "" && b === "") return 1;
        const topA = a.split("/")[0], topB = b.split("/")[0];
        const rA = folderRank.has(topA) ? folderRank.get(topA) : 999999;
        const rB = folderRank.has(topB) ? folderRank.get(topB) : 999999;
        if (rA !== rB) return rA - rB;
        return a.localeCompare(b);
      });
      subFolders = [];
      list = [];
      for (const dk of sortedKeys) {
        list.push(..._applyManualOrder(_fileOrderKey, groups.get(dk), (p) => p));
      }
    } else {
      list = _applyManualOrder(_fileOrderKey, list, (p) => p);
    }
    if (!subFolders.length && !list.length) {
      elMain.innerHTML = `<div style="padding:60px 0;text-align:center;color:#7c879b;font-size:14px;">没有匹配的模型</div>`;
      return;
    }

    if (state.view === "grid") {
      elMain.innerHTML = `<div class="h3vp-grid"></div>`;
      const grid = elMain.firstElementChild;
      // 先渲染当前目录下的子文件夹卡片（与 Buchi管理 样式对齐：子项封面背景 + 左上角数量 + 居中大字名称 + 顶部 # 排序）
      subFolders.forEach(sf => {
        const fc = document.createElement("div");
        fc.className = "h3vp-fcard";
        fc.style.position = "relative";
        const sfPrefix = sf.full.replace(/\\/g, "/") + "/";
        const firstItem = items.find((p) => p && p !== "None" && p.replace(/\\/g, "/").startsWith(sfPrefix));
        const bgImg = firstItem
          ? `<img loading="lazy" src="${coverUrl(firstItem)}" onerror="this.style.display='none'" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.32;filter:blur(1px);pointer-events:none;" />`
          : "";
        fc.innerHTML = `
          <div class="h3vp-fcover" style="position:relative;overflow:hidden;flex-direction:column;gap:10px;padding:12px;box-sizing:border-box;">
            ${bgImg}
            <span style="position:absolute;left:8px;top:8px;z-index:2;font-size:12px;padding:3px 8px;border-radius:6px;background:rgba(15,23,42,0.78);color:#e2e8f0;border:1px solid rgba(255,255,255,0.16);">${sf.count} 个文件</span>
            <div class="h3vp-ficon" style="position:relative;z-index:1;font-size:44px;line-height:1;">📁</div>
            <div title="${sf.full}" style="position:relative;z-index:2;max-width:92%;padding:4px 10px;border-radius:8px;background:rgba(10,14,24,0.62);color:#fff;font-size:20px;font-weight:800;line-height:1.3;text-align:center;word-break:break-word;text-shadow:0 2px 8px rgba(0,0,0,0.85);">${sf.name}</div>
          </div>
          <div class="h3vp-fmeta" style="padding:8px 10px;">
            <div class="h3vp-fcnt">文件夹</div>
          </div>
        `;
        fc.appendChild(_createOrderInp(_folderOrderKey, sf.full));
        fc.onclick = () => {
          state.selectedFolder = sf.full;
          state.expanded.add(state.selectedFolder);
          renderTree();
          renderMain();
        };
        fc.ondragover = (e) => { e.preventDefault(); fc.classList.add("dragover"); };
        fc.ondragleave = () => fc.classList.remove("dragover");
        fc.ondrop = (e) => {
          e.preventDefault();
          fc.classList.remove("dragover");
          const dragged = state.draggingItem || e.dataTransfer?.getData("text/plain");
          state.draggingItem = "";
          if (dragged) doMoveItem(dragged, sf.full);
        };
        grid.appendChild(fc);
      });
      list.forEach(p => {
        const card = document.createElement("div");
        const mIdx = state.multiMode ? state.multiList.indexOf(p) : -1;
        card.className = `h3vp-card ${state.selected === p ? "sel" : ""} ${mIdx >= 0 ? "msel" : ""}`;
        card.draggable = true;
        card.ondragstart = (e) => {
          state.draggingItem = p;
          try { e.dataTransfer?.setData("text/plain", p); } catch {}
        };
        card.ondragend = () => { state.draggingItem = ""; };
        const isFav = favs.has(p);
        const note = getNote(p);
        const upd = (state.updates || {})[p];
        const hasNoCiv = state.noCivitai && state.noCivitai.has(p);
        const civHtml = hasNoCiv ? "" : `<button class="h3vp-civitai" title="在 Civitai (C站) 打开此模型">C站</button>`;
        const szBytes = (state.sizes || {})[p];
        const szText = szBytes ? (szBytes >= 1073741824 ? (szBytes / 1073741824).toFixed(1) + "G" : Math.max(1, Math.round(szBytes / 1048576)) + "M") : "";
        const szHtml = szText ? `<span class="h3vp-size">${szText}</span>` : "";
        const addedHtml = addedSet.has(normRelPath(p)) ? `<span class="h3vp-added" title="当前工作流已添加此模型">已添加</span>` : "";
        const updHtml = upd && upd.has_update
          ? `<button class="h3vp-upd" title="C站有新版本：${upd.latest_name || "新版"}${upd.latest_date ? " · " + upd.latest_date : ""}（点击打开）">有更新</button>`
          : "";
        const pickNumHtml = mIdx >= 0 ? `<span class="h3vp-picknum">${mIdx + 1}</span>` : "";
        card.innerHTML = `
          <div class="h3vp-cover">
            <img loading="lazy" src="${coverUrl(p)}" />
            <div class="h3vp-nocover" style="display:none">
              <span>暂无封面</span>
              <button class="h3vp-setcov" title="点击选图，或选中后直接 Ctrl+V 粘贴截图">+ 设封面</button>
            </div>
            <div class="h3vp-topleft">${addedHtml}${civHtml}${szHtml}${updHtml}</div>
            <button class="h3vp-fav ${isFav ? "" : "off"}" title="收藏">${isFav ? "★" : "☆"}</button>
            ${pickNumHtml}
          </div>
          <div class="h3vp-meta">
            <div class="h3vp-name" title="${p}">${getBaseName(p)}</div>
            <div class="h3vp-note" title="点击直接编辑备注">${note || "点击添加备注..."}</div>
            ${kind === "lora" ? (() => {
              const tw = getTrigger(p);
              if (Array.isArray(tw) && tw.length) {
                const txt = tw.join(", ");
                return `<div class="h3vp-trig" style="margin-top:4px;font-size:14px;font-weight:600;color:#a9cdff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;" title="点击复制触发词：${txt.replace(/"/g, "&quot;")}">🏷️ ${txt}</div>`;
              }
              return `<div class="h3vp-trig-fetch" style="margin-top:4px;font-size:13.5px;color:#9aa6b8;cursor:pointer;" title="自动从本地或 C站拉取触发词">✨ 拉取触发词</div>`;
            })() : ""}
          </div>
        `;
        const img = card.querySelector("img");
        const nocov = card.querySelector(".h3vp-nocover");
        img.onerror = () => { img.style.display = "none"; nocov.style.display = "flex"; };

        card.querySelector(".h3vp-setcov").onclick = (e) => {
          e.stopPropagation();
          state.pasteTarget = p;
          pickLocalImageFor(p);
        };
        const civBtn = card.querySelector(".h3vp-civitai");
        if (civBtn) {
          civBtn.onclick = (e) => {
            e.stopPropagation();
            openCivitaiFor(p, e.currentTarget);
          };
        }
        const updBtn = card.querySelector(".h3vp-upd");
        if (updBtn) {
          updBtn.onclick = (e) => {
            e.stopPropagation();
            const u = (state.updates || {})[p];
            if (u && u.latest_url) window.open(u.latest_url, "_blank", "noopener");
            else openCivitaiFor(p, card.querySelector(".h3vp-civitai"));
          };
        }
        card.querySelector(".h3vp-fav").onclick = (e) => {
          e.stopPropagation();
          if (favs.has(p)) favs.delete(p); else favs.add(p);
          saveSet(favKey, favs);
          renderTree();
          renderMain();
        };
        const trigEl = card.querySelector(".h3vp-trig");
        if (trigEl) {
          trigEl.onclick = (e) => {
            e.stopPropagation();
            const txt = getTrigger(p).join(", ");
            if (txt && navigator.clipboard) {
              navigator.clipboard.writeText(txt).catch(() => {});
              const old = trigEl.textContent;
              trigEl.textContent = "✅ 已复制触发词";
              setTimeout(() => { trigEl.textContent = old; }, 1200);
            }
          };
        }
        const trigFetchEl = card.querySelector(".h3vp-trig-fetch");
        if (trigFetchEl) {
          trigFetchEl.onclick = async (e) => {
            e.stopPropagation();
            trigFetchEl.textContent = "⏳ 拉取中…";
            try {
              const r = await fetch("/h3_picker/fetch_trigger", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ kind, name: p }),
              });
              const d = await r.json();
              if (d && d.ok && Array.isArray(d.triggers) && d.triggers.length) {
                triggersMap[vpNormName(p)] = d.triggers;
                renderMain();
              } else {
                trigFetchEl.textContent = "暂无触发词";
              }
            } catch (_) {
              trigFetchEl.textContent = "拉取失败";
            }
          };
        }
        const noteEl = card.querySelector(".h3vp-note");
        noteEl.onclick = (e) => {
          e.stopPropagation();
          const inp = document.createElement("input");
          inp.className = "h3vp-note-input";
          inp.value = getNote(p);
          noteEl.replaceWith(inp);
          inp.focus();
          const finish = () => {
            const val = inp.value.trim();
            saveNoteToServer(p, val);
            renderMain();
          };
          inp.onblur = finish;
          inp.onkeydown = (ke) => { if (ke.key === "Enter") inp.blur(); };
        };
        card.onclick = () => toggleSelect(p);
        card.style.position = "relative";
        card.appendChild(_createOrderInp(_fileOrderKey, p));
        grid.appendChild(card);
      });
    } else {
      elMain.innerHTML = `<div class="h3vp-list"></div>`;
      const ul = elMain.firstElementChild;
      list.forEach(p => {
        const row = document.createElement("div");
        const mIdx = state.multiMode ? state.multiList.indexOf(p) : -1;
        row.className = `h3vp-lrow ${state.selected === p ? "sel" : ""} ${mIdx >= 0 ? "msel" : ""}`;
        row.draggable = true;
        row.ondragstart = (e) => {
          state.draggingItem = p;
          try { e.dataTransfer?.setData("text/plain", p); } catch {}
        };
        row.ondragend = () => { state.draggingItem = ""; };
        const isFav = favs.has(p);
        const note = getNote(p);
        const isAdded = addedSet.has(normRelPath(p));
        row.innerHTML = `
          ${mIdx >= 0 ? `<span class="h3vp-lnum">${mIdx + 1}</span>` : ""}
          <div class="h3vp-lthumb"><img loading="lazy" src="${coverUrl(p)}" /><span>无图</span></div>
          <div style="flex:1;min-width:0">
            <div class="h3vp-name" style="-webkit-line-clamp:1;display:flex;align-items:center;gap:6px" title="${p}">${isAdded ? `<span class="h3vp-added" style="height:20px;font-size:11.5px">已添加</span>` : ""}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${getBaseName(p)}</span></div>
            <div class="h3vp-note" style="padding:0">${note || p}</div>
          </div>
          <button class="h3vp-btn h3vp-lciv" style="padding:3px 7px" title="在 Civitai (C站) 打开此模型">C站</button>
          <button class="h3vp-btn h3vp-lfav" style="padding:3px 7px">${isFav ? "★" : "☆"}</button>
        `;
        const img = row.querySelector("img");
        const sp = row.querySelector(".h3vp-lthumb span");
        sp.style.display = "none";
        img.onerror = () => { img.style.display = "none"; sp.style.display = "block"; };
        row.querySelector(".h3vp-lciv").onclick = (e) => {
          e.stopPropagation();
          openCivitaiFor(p, e.currentTarget);
        };
        row.querySelector(".h3vp-lfav").onclick = (e) => {
          e.stopPropagation();
          if (favs.has(p)) favs.delete(p); else favs.add(p);
          saveSet(favKey, favs);
          renderTree();
          renderMain();
        };
        row.onclick = () => toggleSelect(p);
        ul.appendChild(row);
      });
    }
  }

  // 事件绑定
  elBack.onclick = () => {
    const f = state.selectedFolder;
    if (!f || f.startsWith("__")) return;
    const idx = f.lastIndexOf("/");
    state.selectedFolder = idx > 0 ? f.slice(0, idx) : "__all__";
    renderTree();
    renderMain();
  };
  elSearch.oninput = () => { state.query = elSearch.value.trim(); renderMain(); };
  elRecent.onclick = () => {
    const isRec = state.selectedFolder === "__recent__";
    state.selectedFolder = isRec ? "__all__" : "__recent__";
    elRecent.classList.toggle("active", !isRec);
    renderTree();
    renderMain();
  };
  elFavOnly.onclick = () => {
    state.favOnly = !state.favOnly;
    elFavOnly.classList.toggle("active", state.favOnly);
    elFavOnly.firstElementChild.textContent = state.favOnly ? "★" : "☆";
    renderMain();
  };
  mask.querySelectorAll(".h3vp-seg button").forEach(b => {
    b.onclick = () => {
      state.view = b.dataset.v;
      localStorage.setItem(viewKey, state.view);
      mask.querySelectorAll(".h3vp-seg button").forEach(x => x.classList.toggle("active", x === b));
      renderMain();
    };
  });
  const bgSyncMap = (window.__H3_VP_BG_SYNC__ = window.__H3_VP_BG_SYNC__ || {});
  const bgSync = (bgSyncMap[kind] = bgSyncMap[kind] || {
    running: false, abort: false, done: 0, total: 0, downloaded: 0, skippedLocal: 0, listeners: new Set(),
  });
  if (!bgSync.listeners) bgSync.listeners = new Set();

  const paintSyncBtn = () => {
    if (!document.body.contains(mask)) return;
    if (bgSync.running) {
      elSync.style.borderColor = "#6366f1";
      elSync.textContent = bgSync.abort ? "停止中..." : `拉图 ${bgSync.done}/${bgSync.total}`;
      elSync.title = "后台独立拉图中（关闭弹窗或切换其他节点都不会暂停）；点击可手动停止";
    } else if (bgSync.total > 0 && bgSync.done >= bgSync.total) {
      elSync.style.borderColor = "";
      elSync.textContent = `完成 +${bgSync.downloaded}`;
      elSync.title = `新拉 ${bgSync.downloaded} 张，本地已有跳过 ${bgSync.skippedLocal} 张（共 ${bgSync.done}/${bgSync.total}）`;
    } else {
      elSync.style.borderColor = "";
      elSync.textContent = "⬇ 拉图";
      elSync.title = "从C站为本地无同名图的模型批量拉取健康封面图";
    }
  };

  const listener = (gotNew) => {
    if (!document.body.contains(mask)) {
      bgSync.listeners.delete(listener);
      return;
    }
    paintSyncBtn();
    if (gotNew) {
      state.coverVer = Date.now();
      renderMain();
    }
  };
  bgSync.listeners.add(listener);
  paintSyncBtn();

  const notifyAll = (gotNew) => {
    for (const fn of Array.from(bgSync.listeners)) {
      try { fn(gotNew); } catch {}
    }
  };

  elSync.onclick = () => {
    if (bgSync.running) {
      bgSync.abort = true;
      notifyAll(false);
      return;
    }
    const targets = getFiltered().slice();
    if (!targets.length) return;
    bgSync.running = true;
    bgSync.abort = false;
    bgSync.done = 0;
    bgSync.total = targets.length;
    bgSync.downloaded = 0;
    bgSync.skippedLocal = 0;
    notifyAll(false);

    // 独立后台循环：完全脱离当前弹窗生命周期，切换/关闭任何节点都不会暂停
    (async () => {
      try {
        for (const name of targets) {
          if (bgSync.abort) break;
          let gotNew = false;
          try {
            const r = await fetch("/h3_picker/civitai_sync", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind, names: [name] }),
            });
            const j = await r.json();
            if (j.ok) {
              bgSync.downloaded += j.downloaded || 0;
              bgSync.skippedLocal += j.skipped_local || 0;
              if (j.downloaded > 0) gotNew = true;
            }
          } catch {}
          bgSync.done++;
          notifyAll(gotNew);
        }
      } finally {
        bgSync.running = false;
        bgSync.abort = false;
        notifyAll(false);
      }
    })();
  };
  const elChkUpd = mask.querySelector(".h3vp-chkupd");
  state.updates = {};
  state.noCivitai = new Set();
  state.sizes = {};
  // 打开面板时立即读本地缓存（零网络延迟）
  fetch("/h3_picker/civitai_updates_cache", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, names: items }),
  }).then((r) => r.json()).then((j) => {
    if (j && j.ok) {
      let needRender = false;
      if (j.sizes && Object.keys(j.sizes).length) {
        state.sizes = j.sizes;
        needRender = true;
      }
      if (j.updates && Object.keys(j.updates).length) {
        state.updates = j.updates;
        needRender = true;
      }
      if (Array.isArray(j.missing) && j.missing.length) {
        j.missing.forEach((m) => state.noCivitai.add(m));
        needRender = true;
      }
      if (needRender) renderMain();
    }
  }).catch(() => {});

  let checkingUpd = false;
  let checkUpdAbort = false;
  if (elChkUpd) {
    elChkUpd.onclick = async () => {
      if (checkingUpd) {
        checkUpdAbort = true;
        elChkUpd.textContent = "停止中...";
        return;
      }
      const targets = getVisibleItems();
      const total = targets.length;
      if (!total) return;
      checkingUpd = true;
      checkUpdAbort = false;
      let done = 0, foundUpd = 0;
      elChkUpd.style.borderColor = "#f59e0b";
      elChkUpd.textContent = `查更新 0/${total}`;
      elChkUpd.title = "点击可随时停止检测";
      try {
        for (const name of targets) {
          if (checkUpdAbort) break;
          try {
            const r = await fetch("/h3_picker/civitai_check_updates", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind, names: [name], force: false }),
            });
            const j = await r.json();
            if (j && j.ok && j.updates && j.updates[name]) {
              state.updates[name] = j.updates[name];
              foundUpd++;
              renderMain();
            }
          } catch {}
          done++;
          elChkUpd.textContent = `查更新 ${done}/${total}`;
        }
        elChkUpd.style.borderColor = "";
        elChkUpd.textContent = checkUpdAbort ? `已停 (${foundUpd}新)` : `完成 (${foundUpd}新)`;
        elStatus.textContent = `C站更新检测完成：共查 ${done} 个，发现 ${foundUpd} 个有新版本`;
        setTimeout(() => {
          if (!checkingUpd) {
            elChkUpd.textContent = "↑ 查更新";
            elChkUpd.title = "检测当前列表模型在 Civitai (C站) 是否有新版本";
          }
        }, 3500);
      } finally {
        checkingUpd = false;
        checkUpdAbort = false;
      }
    };
  }
  elRefresh.onclick = async () => {
    if (!opts.onRefresh) return;
    elStatus.textContent = "刷新中...";
    const res = await opts.onRefresh();
    if (res?.items) items = res.items.filter(x => x && x !== "None" && x !== "无");
    if (res?.notesMap) notesMap = vpNormNotes(res.notesMap);
    if (res?.triggersMap) noteTriggers = vpNormTriggers(res.triggersMap);
    state.coverVer = Date.now();
    elStatus.textContent = "已刷新";
    renderTree();
    renderMain();
  };
  elClose.onclick = close;

  // 顶部栏自由拖动浮窗（不阻塞后面 ComfyUI 画布操作）
  const elBox = mask.querySelector(".h3vp-box");
  const elTop = mask.querySelector(".h3vp-top");
  let dragging = false, startX = 0, startY = 0, boxLeft = 0, boxTop = 0;
  elTop.addEventListener("mousedown", (e) => {
    if (e.target.closest("input,button")) return;
    const rect = elBox.getBoundingClientRect();
    elBox.style.transform = "none";
    elBox.style.right = "auto";
    elBox.style.left = rect.left + "px";
    elBox.style.top = rect.top + "px";
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    boxLeft = rect.left;
    boxTop = rect.top;
    e.preventDefault();
  });
  const onDragMove = (e) => {
    if (!dragging) return;
    const nx = Math.max(-elBox.offsetWidth + 120, Math.min(window.innerWidth - 120, boxLeft + (e.clientX - startX)));
    const ny = Math.max(0, Math.min(window.innerHeight - 60, boxTop + (e.clientY - startY)));
    elBox.style.left = nx + "px";
    elBox.style.top = ny + "px";
  };
  const onDragEnd = () => { dragging = false; };
  window.addEventListener("mousemove", onDragMove);
  window.addEventListener("mouseup", onDragEnd);

  // 点击“浮窗以外 且 来源节点以外”的任何地方时，自动关闭弹窗
  const ownerNodeEl = opts.ownerEl || opts.node?.__h3Panel || opts.node?.__h3PanelRoot || _lastOwnerNodeEl;
  const onOutsideDown = (e) => {
    if (!document.body.contains(mask)) {
      window.removeEventListener("pointerdown", onOutsideDown, true);
      return;
    }
    const t = e.target;
    if (elBox.contains(t)) return;
    if (ownerNodeEl && ownerNodeEl.contains(t)) return;
    window.removeEventListener("pointerdown", onOutsideDown, true);
    close();
  };
  setTimeout(() => {
    if (document.body.contains(mask)) {
      window.addEventListener("pointerdown", onOutsideDown, true);
    }
  }, 80);

  renderTree();
  renderMain();
  setTimeout(() => elSearch.focus(), 30);
}

function _vpDarkDialog({ mode = "confirm", title = "", placeholder = "", defaultValue = "" }) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;z-index:10050;background:rgba(6,8,14,0.68);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;";
    const box = document.createElement("div");
    box.style.cssText = "width:360px;max-width:90vw;background:#141824;border:1px solid rgba(148,163,184,0.28);border-radius:12px;padding:16px 18px;box-shadow:0 16px 40px rgba(0,0,0,0.65);color:#e2e8f0;font-size:14px;display:flex;flex-direction:column;gap:12px;";
    const ttl = document.createElement("div");
    ttl.textContent = title;
    ttl.style.cssText = "font-weight:600;line-height:1.45;color:#f8fafc;";
    box.appendChild(ttl);
    let inp = null;
    if (mode === "prompt") {
      inp = document.createElement("input");
      inp.type = "text";
      inp.value = defaultValue || "";
      inp.placeholder = placeholder || "";
      inp.style.cssText = "width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,0.32);background:#0b0e17;color:#f8fafc;font-size:13.5px;outline:none;";
      box.appendChild(inp);
    }
    const row = document.createElement("div");
    row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:2px;";
    const btnCancel = document.createElement("button");
    btnCancel.type = "button";
    btnCancel.textContent = "取消";
    btnCancel.style.cssText = "padding:6px 14px;border-radius:7px;border:1px solid rgba(148,163,184,0.28);background:transparent;color:#cbd5e1;cursor:pointer;font-size:13px;";
    const btnOk = document.createElement("button");
    btnOk.type = "button";
    btnOk.textContent = "确定";
    btnOk.style.cssText = "padding:6px 16px;border-radius:7px;border:none;background:#4f46e5;color:#fff;font-weight:600;cursor:pointer;font-size:13px;";
    const done = (val) => { mask.remove(); resolve(val); };
    btnCancel.onclick = () => done(mode === "prompt" ? null : false);
    btnOk.onclick = () => done(mode === "prompt" ? (inp ? inp.value : "") : true);
    mask.onclick = (e) => { if (e.target === mask) done(mode === "prompt" ? null : false); };
    if (inp) {
      inp.onkeydown = (e) => {
        if (e.key === "Enter") { e.preventDefault(); btnOk.click(); }
        else if (e.key === "Escape") { e.preventDefault(); btnCancel.click(); }
      };
    }
    row.appendChild(btnCancel);
    row.appendChild(btnOk);
    box.appendChild(row);
    mask.appendChild(box);
    document.body.appendChild(mask);
    if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 20);
  });
}
