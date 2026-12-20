// extension.js —— Buchi管理（工作流美化 + 模型校准 + 工作流/模型/LoRA/图片管理）
import { app } from "/scripts/app.js";
import { api as graphEvents } from "/scripts/api.js";
import { BeautifierPanel } from "./ui/panel.js?v=20261219d";
import { api as maaBackend } from "./maa/api_client.js";
import {
  HOOK_STATE, currentWorkflowName, snapshotFromGraphData, snapshotFromLiveApp,
} from "./maa/workflow_hooks.js";
import * as maaProblems from "./maa/problems.js";

const TAB_ID = "buchi-beautifier-proto";
const TAB_TITLE = "Buchi";
const TAB_TOOLTIP = "Buchi管理（工作流美化 / 模型校准 / 资产管理）";
const GRAPH_CHANGE_DEBOUNCE_MS = 2000;

let _panel = null;
let _maaBackendOk = null;
let _maaDetecting = false;
let _graphChangeTimer = null;

function injectStyles() {
  const sheets = [
    ["buchi-bf-styles", "../css/styles.css?v=20261219d"],
    ["maa-styles", "../css/maa_styles.css?v=20261215b"],
  ];
  for (const [id, rel] of sheets) {
    if (document.getElementById(id)) continue;
    try {
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = new URL(rel, import.meta.url).href;
      document.head.appendChild(link);
    } catch (e) {
      console.warn("[Buchi管理] 样式表加载失败:", rel, e);
    }
  }
}

async function ensureMaaBackend() {
  if (_maaBackendOk !== null) return _maaBackendOk;
  try {
    const st = await maaBackend.status();
    _maaBackendOk = !!(st && st.ok);
  } catch (_) {
    _maaBackendOk = false;
  }
  return _maaBackendOk;
}

async function detectMaa({ isAutoLoad = false } = {}) {
  if (_maaDetecting) return;
  if (!(await ensureMaaBackend())) return;
  _maaDetecting = true;
  try {
    const snap = HOOK_STATE.pendingSnapshot || snapshotFromLiveApp(app);
    HOOK_STATE.pendingSnapshot = null;
    if (!snap || !snap.nodes || !snap.nodes.length) {
      maaProblems.clear();
      return;
    }
    const wfName = currentWorkflowName(app);
    const res = await maaBackend.detect(snap, wfName);
    if (res && res.ok) {
      maaProblems.setFromDetect(res, wfName);
    }
  } catch (e) {
    if (!isAutoLoad) console.warn("[Buchi管理] 模型校准检测失败:", e);
  } finally {
    _maaDetecting = false;
  }
}

app.registerExtension({
  name: "ComfyUI.Toolkit.Buchi.Manager",
  beforeConfigureGraph(graphData) {
    try {
      HOOK_STATE.pendingSnapshot = snapshotFromGraphData(graphData);
    } catch (_) {
      HOOK_STATE.pendingSnapshot = null;
    }
  },
  afterConfigureGraph() {
    setTimeout(() => detectMaa({ isAutoLoad: true }), 400);
  },
  async setup() {
    try {
      injectStyles();
      const em = app?.extensionManager;
      if (!em || typeof em.registerSidebarTab !== "function") {
        console.warn("[Buchi管理] 前端无 registerSidebarTab，侧边栏不可用");
        return;
      }
      const panel = new BeautifierPanel(app);
      em.registerSidebarTab({
        id: TAB_ID,
        icon: "pi pi-sliders-h",
        title: TAB_TITLE,
        tooltip: TAB_TOOLTIP,
        type: "custom",
        position: "bottom",
        render: (container) => panel.mount(container),
        destroy: () => panel.destroy(),
      });
      // 全局暴露节点选卡入口：点击一下弹出 Buchi 侧边栏，再点同一入口直接收回
      const toggleBuchiSidebar = () => {
        try {
          if (typeof em?.sidebarTab?.toggleSidebarTab === "function") {
            em.sidebarTab.toggleSidebarTab(TAB_ID);
            return;
          }
        } catch (_) {}
        document.querySelectorAll(".side-bar-button, [class*='side-bar'] button, nav button").forEach((b) => {
          if (b.closest(".buchi-bf-root")) return;
          const txt = (b.textContent || "").trim();
          if (txt === "Buchi" || txt === "Buchi管理") b.click();
        });
      };
      let _lastPickerKey = "";
      window.__BUCHI_OPEN_PICKER__ = (opts = {}) => {
        try {
          const root = document.querySelector(".buchi-bf-root");
          const isOpen = !!(root && root.isConnected && root.offsetWidth > 0);
          const curKey = `${opts.kind || ""}:${opts.node?.id ?? ""}:${opts.slotIndex ?? ""}`;
          if (isOpen && _lastPickerKey && _lastPickerKey === curKey) {
            _lastPickerKey = "";
            toggleBuchiSidebar();
            return true;
          }
          _lastPickerKey = curKey;
          if (!isOpen) toggleBuchiSidebar();
          const tryRun = (leftTries) => {
            if (typeof window.__buchiOpenPickerInner === "function" && document.querySelector(".buchi-bf-root")) {
              window.__buchiOpenPickerInner(opts);
              return;
            }
            if (leftTries > 0) setTimeout(() => tryRun(leftTries - 1), 40);
          };
          tryRun(20);
          return true;
        } catch (e) {
          console.warn("[Buchi管理] 唤起选卡失败:", e);
          return false;
        }
      };
      const BUCHI_SIDEBAR_SVG = `<svg viewBox="0 0 36 36" width="100%" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="buchiBgExt" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#2a2010"/><stop offset="100%" stop-color="#141008"/></linearGradient><linearGradient id="buchiRibTopExt" x1="8" y1="6" x2="28" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fff7d6"/><stop offset="50%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#f59e0b"/></linearGradient><linearGradient id="buchiRibBotExt" x1="9" y1="16" x2="29" y2="31" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde68a"/><stop offset="55%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#d97706"/></linearGradient></defs><rect width="36" height="36" rx="9" fill="url(#buchiBgExt)"/><rect x="0.75" y="0.75" width="34.5" height="34.5" rx="8.25" stroke="rgba(251,191,36,0.58)" stroke-width="1.2"/><path d="M10.5 8.5H19.8C23.5 8.5 26 10.6 26 13.7C26 16.8 23.5 18.8 19.6 18.8H13.5V15.3H19.1C20.9 15.3 22 14.7 22 13.6C22 12.5 20.9 11.9 19.1 11.9H14.2V27.5H10.5V8.5Z" fill="url(#buchiRibTopExt)" fill-opacity="0.98"/><path d="M13.5 16.4H20.8C24.9 16.4 27.6 18.7 27.6 22.1C27.6 25.5 24.9 27.8 20.6 27.8H10.5V24.2H20.1C22.2 24.2 23.4 23.4 23.4 22.1C23.4 20.8 22.2 20 20.1 20H13.5V16.4Z" fill="url(#buchiRibBotExt)" fill-opacity="0.92"/></svg>`;
      const applySidebarIcon = () => {
        let done = false;
        document.querySelectorAll(".side-bar-button, [class*='side-bar'] button, nav button").forEach((b) => {
          if (b.closest(".buchi-bf-root")) return;
          const txt = (b.textContent || "").trim();
          if ((txt === "Buchi" || txt === "Buchi管理") && b.parentElement) {
            if (b.parentElement.firstElementChild !== b) {
              b.parentElement.insertBefore(b, b.parentElement.firstElementChild);
            }
            if (!b.dataset.buchiIconReplaced) {
              const oldIcon = b.querySelector("i, svg");
              if (oldIcon) {
                const wrap = document.createElement("span");
                wrap.style.cssText = "display:inline-flex;width:28px;height:28px;align-items:center;justify-content:center;";
                wrap.innerHTML = BUCHI_SIDEBAR_SVG;
                oldIcon.replaceWith(wrap);
                b.style.color = "#fcd34d";
                b.dataset.buchiIconReplaced = "1";
              }
            }
            done = true;
          }
        });
        return done;
      };
      [80, 300, 800, 1800].forEach((ms) => setTimeout(applySidebarIcon, ms));
      // ComfyUI 启动 3 秒后空闲预热：后台悄悄预拉 LoRA/模型列表并更新本地快照，点开 Buchi管理 时直接秒显
      setTimeout(() => {
        const warm = () => {
          fetch("/buchi_mgr/loras/list").then((r) => r.json()).then((d) => {
            if (d && d.ok && Array.isArray(d.loras)) {
              try {
                const prev = JSON.parse(localStorage.getItem("buchi_snap_loras_v1") || "{}");
                localStorage.setItem("buchi_snap_loras_v1", JSON.stringify({ data: d, dirs: prev.dirs || [], ts: Date.now() }));
              } catch (_) {}
            }
          }).catch(() => {});
          fetch("/buchi_mgr/models/list").then((r) => r.json()).then((d) => {
            if (d && d.ok && Array.isArray(d.models)) {
              try {
                const prev = JSON.parse(localStorage.getItem("buchi_snap_models_v1") || "{}");
                localStorage.setItem("buchi_snap_models_v1", JSON.stringify({ data: d, dirs: prev.dirs || [], ts: Date.now() }));
              } catch (_) {}
            }
          }).catch(() => {});
        };
        if (typeof requestIdleCallback === "function") requestIdleCallback(warm, { timeout: 5000 });
        else warm();
      }, 3000);
      _panel = panel;
      window.BuchiBeautifier = { panel: () => panel, app };
      window.BuchiMaa = {
        redetect: () => detectMaa({ isAutoLoad: false }),
        ensureBackend: ensureMaaBackend,
      };
      try {
        graphEvents?.addEventListener?.("graphChanged", () => {
          clearTimeout(_graphChangeTimer);
          _graphChangeTimer = setTimeout(() => detectMaa({ isAutoLoad: true }), GRAPH_CHANGE_DEBOUNCE_MS);
        });
      } catch (_) {}
      console.info("[Buchi管理] 侧边栏与模型校准已注册");
    } catch (e) {
      console.warn("[Buchi管理] 注册失败", e);
    }
  },
});

export function getPanel() { return _panel; }
export { TAB_ID };
