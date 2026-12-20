// panel.js —— 主面板（完整多视图产品界面，隔离原型 P1）
// 结构：顶部标题栏 + 左侧导航 + 右侧内容区（8 个视图切换）
// 视图：概览 / 布局方案 / 多方案预览 / 分区编辑 / 节点尺寸 / 高级设置 / 历史记录 / 关于

import { previewScheme, safeApply, undoTo, snapshotGraph } from "../core/engine.js?v=20261212";
import { buildLayout, SCHEMES, assessLinks } from "../core/layout.js?v=20261212";
import { el, div, btn, icon, toast, modal } from "./ui-kit.js?v=20261212";
import { renderWorkflowSVG } from "./preview.js?v=20261212";

import { OverviewView } from "./views/overview.js?v=20261212";
import { SchemeView } from "./views/scheme.js?v=20261212";
import { PreviewView } from "./views/preview.js?v=20261212";
import { RegionView } from "./views/region.js?v=20261212";
import { SizeView } from "./views/size.js?v=20261212";
import { AdvancedView } from "./views/advanced.js?v=20261212";
import { HistoryView } from "./views/history.js?v=20261212";
import { AboutView } from "./views/about.js?v=20261212";
import { ModelsView } from "./views/models.js?v=20261219d";
import { LorasView } from "./views/loras.js?v=20261219d";
import { ImagesView } from "./views/images.js?v=20261219d";
import { WorkflowsView } from "./views/workflows.js?v=20261219a";
import { MaaView } from "./views/maa_view.js?v=20261219d";
import { MissingNodesView } from "./views/missing_nodes.js?v=20261215";
import { PluginsView } from "./views/plugins.js?v=20261215";
import { NodeFavoritesView } from "./views/node_favorites.js?v=20261215";
import { ImgMemoryGuard } from "./views/img_memory_guard.js?v=20261218y";
import { startOnboarding, shouldAutoStartOnboarding } from "./onboarding.js?v=20261215";

const MODULES = [
  { id: "images",    label: "图片管理" },
  { id: "loras",     label: "LoRA管理" },
  { id: "models",    label: "模型管理" },
  { id: "workflows", label: "工作流管理" },
  { id: "workflow",  label: "当前工作流" },
  { id: "plugins",   label: "插件管理" },
];

const LAST_MOD_KEY = "buchi_last_module";

const VIEWS = [
  { id: "maa_calibrate", mod: "workflow", label: "模型校准",   icon: "settings" },
  { id: "missing_nodes", mod: "workflow", label: "缺失节点",   icon: "info" },
  { id: "overview",      mod: "workflow", label: "概览",       icon: "dashboard", hidden: true },
  { id: "scheme",        mod: "workflow", label: "布局调整",   icon: "layout", hidden: true },
  { id: "preview",   mod: "workflow", label: "多方案预览", icon: "preview", hidden: true },
  { id: "region",    mod: "workflow", label: "分区编辑",   icon: "region", hidden: true },
  { id: "size",      mod: "workflow", label: "节点尺寸",   icon: "size", hidden: true },
  { id: "advanced",  mod: "workflow", label: "高级设置",   icon: "settings", hidden: true },
  { id: "history",   mod: "workflow", label: "历史记录",   icon: "history", hidden: true },
  { id: "about",     mod: "workflow", label: "关于",       icon: "info", hidden: true },
  { id: "workflows_home", mod: "workflows", label: "工作流库", icon: "layout" },
  { id: "workflows_clean", mod: "workflows", label: "重复与清理", icon: "settings" },
  { id: "models_list",    mod: "models", label: "模型库",     icon: "dashboard" },
  { id: "models_clean",   mod: "models", label: "重复与清理", icon: "settings" },
  // 隐藏别名：图片详情里仍会跳 models_detail，指向模型库，避免空白页（不新增导航项）
  { id: "models_detail",  mod: "models", label: "模型库",     icon: "dashboard", hidden: true },
  { id: "loras_list",    mod: "loras", label: "LoRA 库",     icon: "dashboard" },
  { id: "loras_clean",   mod: "loras", label: "重复与清理", icon: "settings" },
  { id: "images_gallery",  mod: "images", label: "筛选",   icon: "preview" },
  { id: "images_classify", mod: "images", label: "分类",   icon: "layout" },
  { id: "images_compare",  mod: "images", label: "X/Y",    icon: "layout" },
  { id: "images_assets",   mod: "images", label: "资产库", icon: "folder" },
  { id: "images_detail",  mod: "images", label: "参数反查",   icon: "info", hidden: true },
  { id: "plugins_home",      mod: "plugins", label: "插件库", icon: "settings" },
  { id: "plugins_fav_nodes", mod: "plugins", label: "节点收藏", icon: "star" },
];

export class BeautifierPanel {
  constructor(app) {
    this.app = app;
    this.container = null;
    this._built = false;

    // 全局状态
    this.state = {
      scope: "all",               // all | selected
      scheme: "flow",             // 当前选中的布局方案
      sizeStrategy: "balanced",   // compact | balanced | roomy
      autoGroup: true,
      autoTitle: true,
      resize: true,
      optimizeLinks: true,
      // 高级参数
      direction: "lr",
      gap: 30,
      moduleGap: 60,
      align: "top",
      protectGroups: true,
      handleReroute: "preserve",
      // 运行时
      currentResult: null,        // 最近一次预览结果
      previews: {},               // 多方案预览缓存 { schemeId: result }
      regions: {},                // 分区编辑缓存 { region: {title,color,nodes} }
      undoSnapshot: null,
      redoSnapshot: null,
      history: [],                // 历史记录
    };

    this._viewInstances = {};
    this._navItems = {};
    this._modTabs = {};
    this._currentModule = "workflow";
    this._bindExecutionTimer();
  }

  _bindExecutionTimer() {
    const api = this.app?.api;
    if (!api || this._execTimerBound) return;
    this._execTimerBound = true;
    const startMap = new Map();
    let lastStart = 0;

    api.addEventListener("execution_start", (ev) => {
      const pid = ev?.detail?.prompt_id;
      const now = Date.now();
      lastStart = now;
      if (pid) startMap.set(pid, now);
    });

    api.addEventListener("executed", (ev) => {
      const detail = ev?.detail;
      const imgs = detail?.output?.images;
      if (!Array.isArray(imgs) || !imgs.length) return;
      const pid = detail?.prompt_id;
      const start = (pid && startMap.get(pid)) || lastStart;
      if (!start) return;
      const elapsed = Number(((Date.now() - start) / 1000).toFixed(1));
      if (!(elapsed > 0)) return;

      window.__buchiElapsedMap = window.__buchiElapsedMap || {};
      for (const im of imgs) {
        if (!im || !im.filename) continue;
        const sub = String(im.subfolder || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        const id = sub ? `${sub}/${im.filename}` : im.filename;
        window.__buchiElapsedMap[id] = elapsed;
        window.__buchiElapsedMap[im.filename] = elapsed;
        fetch("/buchi_mgr/images/meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, elapsed }),
        })
          .then(() => {
            window.dispatchEvent(new CustomEvent("buchi:image-meta-updated", { detail: { id, filename: im.filename, elapsed } }));
          })
          .catch(() => {});
      }
    });

    api.addEventListener("execution_success", () => {
      window.dispatchEvent(new CustomEvent("buchi:execution-finished"));
    });
  }

  // ---------- 生命周期（Keep-Alive：关闭只摘离不销毁，开关 0ms 零卡顿） ----------
  mount(container) {
    this.container = container;
    if (this._built && this._keepAliveEl) {
      container.innerHTML = "";
      if (container.parentElement) {
        this._parentEl = container.parentElement;
        this._savedParentStyle = {
          width: container.parentElement.style.width || "",
          minWidth: container.parentElement.style.minWidth || "",
          overflow: container.parentElement.style.overflow || "",
        };
        container.parentElement.style.width = "0px";
        container.parentElement.style.minWidth = "0px";
        container.parentElement.style.overflow = "visible";
      }
      container.appendChild(this._keepAliveEl);
      if (this._memGuard && this._currentView && this._viewInstances?.[this._currentView]?.el) {
        this._memGuard.activateContainer(this._viewInstances[this._currentView].el);
      }
      this._refreshGraphStat();
      return;
    }
    this._memGuard = this._memGuard || new ImgMemoryGuard(48);
    this._build();
    this._refreshGraphStat();
  }

  destroy() {
    if (this._memGuard && this._keepAliveEl) {
      this._memGuard.suspendAll(this._keepAliveEl);
    }
    const tab = document.getElementById("buchi-bf-expand-tab");
    if (tab) tab.remove();
    for (const id of [
      "buchi-bf-plugin-drawer",
      "buchi-bf-right-img-drawer",
      "buchi-bf-right-item-drawer",
      "buchi-settings-drawer",
    ]) {
      const d = document.getElementById(id);
      if (d) d.remove();
    }
    // 摘离保活：不销毁 DOM 树和视图实例，下次打开 0ms 直接挂回
    if (this._keepAliveEl && this._keepAliveEl.parentNode) {
      this._keepAliveEl.remove();
    }
    if (this._parentEl && this._savedParentStyle) {
      this._parentEl.style.width = this._savedParentStyle.width;
      this._parentEl.style.minWidth = this._savedParentStyle.minWidth;
      this._parentEl.style.overflow = this._savedParentStyle.overflow;
    }
    this._parentEl = null;
    this._savedParentStyle = null;
    this.container = null;
  }

  // ---------- 构建 ----------
  _build() {
    if (!this.container || this._built) return;
    const host = this.container;
    host.innerHTML = "";
    const root = document.createElement("div");
    root.className = "buchi-bf-root";
    root.style.cssText = "width:100%;height:100%;display:flex;flex-direction:column;";
    this._keepAliveEl = root;
    host.appendChild(root);
    if (host.parentElement) {
      this._parentEl = host.parentElement;
      this._savedParentStyle = {
        width: host.parentElement.style.width || "",
        minWidth: host.parentElement.style.minWidth || "",
        overflow: host.parentElement.style.overflow || "",
      };
      host.parentElement.style.width = "0px";
      host.parentElement.style.minWidth = "0px";
      host.parentElement.style.overflow = "visible";
    }

    // 顶部标题栏（含一级目录） + 横排二级目录栏
    root.appendChild(this._buildTopbar());
    root.appendChild(this._buildModuleBar());

    // 主体（不再使用左侧竖向导航，内容区占满）
    const body = div("buchi-bf-body");
    this.content = div("buchi-bf-content");
    this.content.style.width = "100%";
    body.appendChild(this.content);
    root.appendChild(body);

    // 初始化 20 个视图实例
    const viewCtor = {
      overview: OverviewView, maa_calibrate: MaaView, scheme: SchemeView, missing_nodes: MissingNodesView, preview: PreviewView,
      region: RegionView, size: SizeView, advanced: AdvancedView,
      history: HistoryView, about: AboutView,
    };
    for (const v of VIEWS) {
      let inst;
      if (v.mod === "workflow") {
        const Ctor = viewCtor[v.id];
        inst = new Ctor(this);
      } else if (v.mod === "workflows") {
        inst = new WorkflowsView(this, v.id);
      } else if (v.mod === "models") {
        inst = new ModelsView(this, v.id);
      } else if (v.mod === "loras") {
        inst = new LorasView(this, v.id);
      } else if (v.mod === "plugins") {
        inst = (v.id === "plugins_fav_nodes") ? new NodeFavoritesView(this) : new PluginsView(this);
      } else {
        inst = new ImagesView(this, v.id);
      }
      this._viewInstances[v.id] = inst;
      // 按需挂载：非当前视图保持在 JS 内存保活，不把 24 个视图同时塞进 DOM 拖慢开关速度
    }

    // 默认模块与视图：记忆上次打开的一级界面
    const savedMod = localStorage.getItem(LAST_MOD_KEY);
    const initMod = MODULES.some((m) => m.id === savedMod) ? savedMod : "workflow";
    this.switchModule(initMod);

    this._built = true;

    // 新人首次打开自动触发分步引导
    if (shouldAutoStartOnboarding()) {
      setTimeout(() => {
        if (this._built && this.container && this.container.style.display !== "none") {
          startOnboarding(this, { force: false });
        }
      }, 450);
    }
  }

  _buildTopbar() {
    const bar = div("buchi-bf-topbar");
    bar.style.flexWrap = "wrap";
    bar.style.gap = "10px";

    const BUCHI_LOGO_SVG = `<svg viewBox="0 0 36 36" width="100%" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="buchiBgA" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#1e2240"/>
          <stop offset="100%" stop-color="#0f172a"/>
        </linearGradient>
        <linearGradient id="buchiRibTop" x1="8" y1="6" x2="28" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#818cf8"/>
          <stop offset="55%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#22d3ee"/>
        </linearGradient>
        <linearGradient id="buchiRibBot" x1="9" y1="16" x2="29" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#6366f1"/>
          <stop offset="60%" stop-color="#0ea5e9"/>
          <stop offset="100%" stop-color="#67e8f9"/>
        </linearGradient>
      </defs>
      <rect width="36" height="36" rx="9" fill="url(#buchiBgA)"/>
      <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="8.25" stroke="rgba(129,140,248,0.45)" stroke-width="1.2"/>
      <path d="M10.5 8.5H19.8C23.5 8.5 26 10.6 26 13.7C26 16.8 23.5 18.8 19.6 18.8H13.5V15.3H19.1C20.9 15.3 22 14.7 22 13.6C22 12.5 20.9 11.9 19.1 11.9H14.2V27.5H10.5V8.5Z" fill="url(#buchiRibTop)" fill-opacity="0.96"/>
      <path d="M13.5 16.4H20.8C24.9 16.4 27.6 18.7 27.6 22.1C27.6 25.5 24.9 27.8 20.6 27.8H10.5V24.2H20.1C22.2 24.2 23.4 23.4 23.4 22.1C23.4 20.8 22.2 20 20.1 20H13.5V16.4Z" fill="url(#buchiRibBot)" fill-opacity="0.88"/>
    </svg>`;

    const brand = div("buchi-bf-brand");
    brand.style.cursor = "pointer";
    brand.title = "点击刷新当前页面";
    brand.onclick = () => {
      const inst = this._viewInstances && this._currentView ? this._viewInstances[this._currentView] : null;
      if (inst && typeof inst._load === "function") {
        inst._load(true);
        toast("已刷新当前页面", "success");
      } else if (inst && typeof inst.onEnter === "function") {
        inst.onEnter();
        toast("已刷新当前页面", "success");
      } else if (inst && typeof inst._render === "function") {
        inst._render();
        toast("已刷新当前页面", "success");
      }
      this._refreshGraphStat?.();
    };
    const titleEl = el("div", "buchi-bf-topbar-title", "Buchi管理");
    titleEl.style.cssText = "font-size:24px;font-weight:900;line-height:1.1;letter-spacing:0.8px;background:linear-gradient(135deg,#93c5fd 0%,#38bdf8 48%,#818cf8 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text;filter:drop-shadow(0 0 10px rgba(56,189,248,0.38));";
    const verEl = el("span", "buchi-bf-topbar-ver", "V4");
    verEl.style.cssText = "font-size:11px;font-weight:700;color:#e0f2fe;background:linear-gradient(135deg,rgba(56,189,248,0.32),rgba(99,102,241,0.38));border:1px solid rgba(56,189,248,0.55);padding:1px 7px;border-radius:999px;letter-spacing:0.5px;box-shadow:0 0 8px rgba(56,189,248,0.2);";
    brand.append(titleEl, verEl);
    bar.appendChild(brand);

    const divider = div("buchi-bf-topbar-div");
    bar.appendChild(divider);

    // 一级目录（纯文字玻璃态高亮）
    const modWrap = div("buchi-bf-modtabs-inline");
    for (const m of MODULES) {
      const b = btn("buchi-bf-modtab", m.label);
      b.onclick = () => this.switchModule(m.id);
      this._modTabs[m.id] = b;
      modWrap.appendChild(b);
    }
    bar.appendChild(modWrap);

    const spacer = div("buchi-bf-topbar-spacer");
    bar.appendChild(spacer);

    // 顶栏右侧：用于各模块挂载搜索框（紧挨设置按钮左侧）
    this.topbarRight = div("buchi-bf-topbar-right");
    this.topbarRight.style.cssText = "display:flex;align-items:center;gap:6px;flex:0 0 auto;";
    bar.appendChild(this.topbarRight);

    // 图状态
    this.graphStat = null;

    // 统一设置存储与应用（隐藏原生栏自选 + 卡片大小 + 整体文字大小 + 当前工作流设置）
    const SETTINGS_KEY = "buchi_mgr_settings_v1";
    const NATIVE_ITEMS = [
      { id: "assets",    label: "资产",     match: ["资产", "Assets"] },
      { id: "models",    label: "模型",     match: ["模型", "Models"] },
      { id: "workflows", label: "工作流",   match: ["工作流", "Workflows"] },
      { id: "queue",     label: "任务历史", match: ["任务历史", "Queue", "队列"] },
      { id: "nodes",     label: "节点",     match: ["节点", "Nodes", "节点库"] },
      { id: "apps",      label: "应用",     match: ["应用", "Apps"] },
      { id: "groups",    label: "节点与组", match: ["节点与组", "Nodes & Groups"] },
      { id: "templates", label: "模板",     match: ["模板", "Templates"] },
    ];
    const defaultSettings = () => ({
      hideNativeEnabled: localStorage.getItem("buchi_hide_native_sidebar") !== "0",
      hiddenNativeIds: ["assets", "models", "workflows"],
      cardWidth: 215,
      fontSize: 14,
      wfAutoScan: true,
      wfSubgraph: true,
      rememberTab: true,
    });
    const loadSettings = () => {
      try {
        const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
        return { ...defaultSettings(), ...(raw && typeof raw === "object" ? raw : {}) };
      } catch (_) { return defaultSettings(); }
    };
    const saveSettings = (s) => {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
        localStorage.setItem("buchi_hide_native_sidebar", s.hideNativeEnabled ? "1" : "0");
      } catch (_) {}
    };
    const applySettings = (s) => {
      // 1. 隐藏原生侧边栏（按用户自选）
      const hideSet = new Set();
      if (s.hideNativeEnabled && Array.isArray(s.hiddenNativeIds)) {
        for (const it of NATIVE_ITEMS) {
          if (s.hiddenNativeIds.includes(it.id)) it.match.forEach((m) => hideSet.add(m));
        }
      }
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
              wrap.innerHTML = BUCHI_LOGO_SVG;
              oldIcon.replaceWith(wrap);
              b.dataset.buchiIconReplaced = "1";
            }
          }
        }
        const isManaged = NATIVE_ITEMS.some((it) => it.match.includes(txt));
        if (isManaged) b.style.display = hideSet.has(txt) ? "none" : "";
      });
      // 2. 卡片大小与整体字号（含极端组合防重叠标记）
      const rootEl = this.container || document.documentElement;
      const cw = Math.max(165, Math.min(420, Number(s.cardWidth) || 225));
      const cwTier = cw <= 190 ? "xs" : cw <= 255 ? "md" : cw <= 330 ? "lg" : "xl";
      rootEl.style.setProperty("--buchi-card-min-w", `${cw}px`);
      rootEl.dataset.cardSize = cwTier;
      const fs = Math.max(12, Math.min(22, Number(s.fontSize) || 14));
      const fsTier = fs <= 12 ? "xs" : fs <= 14 ? "md" : fs <= 16 ? "lg" : "xl";
      rootEl.style.setProperty("--buchi-font-base", `${fs}px`);
      rootEl.style.setProperty("--buchi-font-scale", String((fs / 14).toFixed(3)));
      rootEl.style.fontSize = `${fs}px`;
      rootEl.dataset.fontSize = fsTier;
      document.documentElement.style.setProperty("--buchi-card-min-w", `${cw}px`);
      document.documentElement.style.setProperty("--buchi-font-base", `${fs}px`);
      const fScale = Number((fs / 14).toFixed(3));
      document.documentElement.style.setProperty("--buchi-font-scale", String(fScale));
      document.documentElement.dataset.buchiFontSize = fsTier;
      // 同步控制 Buchi 全域文字大小（顶栏、工具栏、设置抽屉、右侧详情栏、大图预览浮层等）
      let dynFontStyle = document.getElementById("buchi-global-font-scale-style");
      if (!dynFontStyle) {
        dynFontStyle = document.createElement("style");
        dynFontStyle.id = "buchi-global-font-scale-style";
        document.head.appendChild(dynFontStyle);
      }
      {
        const sc = (px) => `${Math.round(px * fScale * 10) / 10}px`;
        dynFontStyle.textContent = `
          #buchi-settings-drawer,
          #buchi-settings-drawer * {
            font-size: ${sc(13.5)} !important;
          }
          .buchi-top-bar button,
          .buchi-top-bar .buchi-tab,
          .buchi-bf-root .buchi-bf-nav-btn,
          .buchi-bf-root .buchi-bf-subtab,
          .buchi-bf-root button,
          .buchi-bf-root input,
          .buchi-bf-root select,
          .buchi-bf-root .buchi-chip,
          .buchi-bf-root .buchi-badge,
          .buchi-bf-root .buchi-folder-name,
          .buchi-bf-root .buchi-card-title,
          .buchi-bf-root .buchi-card-sub,
          .buchi-bf-root .buchi-card-note,
          #buchi-bf-right-img-drawer,
          #buchi-bf-right-img-drawer *,
          .buchi-img-detail,
          .buchi-img-detail *,
          .buchi-lightbox-side,
          .buchi-lightbox-side *,
          .buchi-res-inline-overlay,
          .buchi-res-inline-overlay * {
            font-size: ${sc(13)} !important;
          }
          .buchi-bf-root .buchi-bf-brand-text,
          .buchi-panel-root .buchi-brand-title,
          .buchi-panel-root .buchi-panel-title {
            font-size: ${sc(22)} !important;
          }
        `;
      }
      // 3. 当前工作流设置挂载到全局，供模型校准/缺失节点读取
      window.__BUCHI_SETTINGS__ = s;
    };

    const toggleSettingsDrawer = () => {
      const existing = document.getElementById("buchi-settings-drawer");
      if (existing) { existing.remove(); settingsBtn.classList.remove("active"); return; }
      settingsBtn.classList.add("active");
      const s = loadSettings();
      const drawer = document.createElement("div");
      drawer.id = "buchi-settings-drawer";
      const rectCandidates = [
        this._keepAliveEl?.getBoundingClientRect?.(),
        bar?.getBoundingClientRect?.(),
        this.container?.getBoundingClientRect?.(),
      ].filter((r) => r && r.width > 0 && r.right > 0);
      const panelRect = rectCandidates.sort((a, b) => b.right - a.right)[0] || bar.getBoundingClientRect();
      const anchorRight = Math.round(panelRect?.right || 0);
      const anchorTop = Math.max(12, Math.round(panelRect?.top || 12));
      const leftPos = Math.min(Math.max(12, anchorRight + 8), Math.max(12, window.innerWidth - 356));
      drawer.style.cssText = [
        "position:fixed", `top:${anchorTop}px`, `left:${leftPos}px`, "bottom:16px", "width:340px", "max-width:92vw",
        "z-index:10005", "background:#141824", "border:1px solid rgba(148,163,184,0.28)",
        "border-radius:12px", "box-shadow:0 16px 44px rgba(0,0,0,0.65)",
        "display:flex", "flex-direction:column", "overflow:hidden", "color:#e2e8f0", "font-size:14px",
        "transform:translateZ(0)", "will-change:transform",
      ].join(";");

      const hdr = document.createElement("div");
      hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(148,163,184,0.16);background:#181d2c;";
      hdr.innerHTML = `<span style="font-size:15px;font-weight:700;color:#f8fafc;">⚙ Buchi 设置</span>`;
      const xBtn = document.createElement("button");
      xBtn.type = "button";
      xBtn.textContent = "✕";
      xBtn.style.cssText = "border:none;background:transparent;color:#94a3b8;font-size:15px;cursor:pointer;padding:2px 6px;";
      xBtn.onclick = () => { drawer.remove(); settingsBtn.classList.remove("active"); };
      hdr.appendChild(xBtn);
      drawer.appendChild(hdr);

      const wmBar = document.createElement("div");
      wmBar.style.whiteSpace = "pre-line";
      wmBar.textContent = "🔒 插件更新关注抖音66953312173\nGitHub: https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi";
      wmBar.style.cssText = [
        "padding:6px 12px", "text-align:center", "font-size:12.5px", "font-weight:600",
        "color:#e5b84b", "background:rgba(255,255,255,0.02)",
        "border-bottom:1px dashed rgba(229,184,75,0.45)",
        "user-select:none", "visibility:hidden", "flex-shrink:0",
      ].join(";");
      drawer.appendChild(wmBar);

      const body = document.createElement("div");
      body.style.cssText = "flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:14px;";
      body.addEventListener("pointerdown", () => {
        wmBar.style.visibility = "visible";
      }, true);

      const mkSec = (title) => {
        const sec = document.createElement("div");
        sec.style.cssText = "background:rgba(255,255,255,0.03);border:1px solid rgba(148,163,184,0.14);border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;";
        const h = document.createElement("div");
        h.style.cssText = "font-size:13.5px;font-weight:700;color:#c7d2fe;";
        h.textContent = title;
        sec.appendChild(h);
        body.appendChild(sec);
        return sec;
      };

      // 1. 隐藏原生侧边栏
      const sec1 = mkSec("1. 隐藏 ComfyUI 原生侧边栏");
      const masterLbl = document.createElement("label");
      masterLbl.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13.5px;color:#f1f5f9;";
      const masterChk = document.createElement("input");
      masterChk.type = "checkbox";
      masterChk.checked = !!s.hideNativeEnabled;
      masterLbl.append(masterChk, document.createTextNode("启用隐藏原生栏"));
      sec1.appendChild(masterLbl);

      const grid1 = document.createElement("div");
      grid1.style.cssText = "display:grid;grid-template-columns:repeat(2,1fr);gap:6px;padding-top:4px;";
      NATIVE_ITEMS.forEach((it) => {
        const l = document.createElement("label");
        l.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;color:#cbd5e1;";
        const c = document.createElement("input");
        c.type = "checkbox";
        c.checked = s.hiddenNativeIds.includes(it.id);
        c.onchange = () => {
          const set = new Set(s.hiddenNativeIds);
          if (c.checked) set.add(it.id); else set.delete(it.id);
          s.hiddenNativeIds = Array.from(set);
          saveSettings(s); applySettings(s);
        };
        l.append(c, document.createTextNode(it.label));
        grid1.appendChild(l);
      });
      masterChk.onchange = () => {
        s.hideNativeEnabled = masterChk.checked;
        saveSettings(s); applySettings(s);
      };
      sec1.appendChild(grid1);

      // 2. 当前工作流设置
      const sec2 = mkSec("2. 当前工作流设置");
      const mkChkRow = (text, key) => {
        const l = document.createElement("label");
        l.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;color:#e2e8f0;";
        const c = document.createElement("input");
        c.type = "checkbox";
        c.checked = !!s[key];
        c.onchange = () => { s[key] = c.checked; saveSettings(s); applySettings(s); };
        l.append(c, document.createTextNode(text));
        return l;
      };
      sec2.appendChild(mkChkRow("进入「模型校准」时自动扫描当前画布", "wfAutoScan"));
      sec2.appendChild(mkChkRow("路径校准自动包含子图（Subgraph）内部节点", "wfSubgraph"));
      sec2.appendChild(mkChkRow("记住上次打开的一级模块", "rememberTab"));

      // 3. 各模块卡片/图片大小（贼小 / 标准 / 大 / 倍儿大）
      const sec3 = mkSec("3. 卡片 / 图片显示大小");
      const cwWrap = document.createElement("div");
      cwWrap.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:6px;";
      const cwOpts = [
        { v: 175, t: "贼小" },
        { v: 225, t: "标准" },
        { v: 295, t: "大" },
        { v: 380, t: "倍儿大" },
      ];
      const cwBtns = [];
      const syncCwBtns = () => {
        const cur = Number(s.cardWidth) || 225;
        let closest = cwOpts[1].v;
        let minDiff = Infinity;
        for (const o of cwOpts) {
          const d = Math.abs(cur - o.v);
          if (d < minDiff) { minDiff = d; closest = o.v; }
        }
        cwBtns.forEach(({ b, v }) => {
          const on = closest === v;
          b.style.background = on ? "rgba(99,102,241,0.35)" : "rgba(255,255,255,0.05)";
          b.style.borderColor = on ? "#818cf8" : "rgba(148,163,184,0.22)";
          b.style.color = on ? "#fff" : "#cbd5e1";
        });
      };
      cwOpts.forEach((o) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = o.t;
        b.style.cssText = "padding:5px 0;border-radius:6px;border:1px solid rgba(148,163,184,0.22);font-size:13px;font-weight:600;cursor:pointer;";
        b.onclick = () => { s.cardWidth = o.v; saveSettings(s); applySettings(s); syncCwBtns(); };
        cwBtns.push({ b, v: o.v });
        cwWrap.appendChild(b);
      });
      syncCwBtns();
      sec3.appendChild(cwWrap);

      // 4. 整体文字大小（贼小 / 标准 / 大 / 倍儿大）
      const sec4 = mkSec("4. 整体文字大小");
      const fsWrap = document.createElement("div");
      fsWrap.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:6px;";
      const fsOpts = [
        { v: 12, t: "贼小" },
        { v: 14, t: "标准" },
        { v: 16, t: "大" },
        { v: 19, t: "倍儿大" },
      ];
      const fsBtns = [];
      const syncFsBtns = () => {
        fsBtns.forEach(({ b, v }) => {
          const on = Number(s.fontSize) === v;
          b.style.background = on ? "rgba(99,102,241,0.35)" : "rgba(255,255,255,0.05)";
          b.style.borderColor = on ? "#818cf8" : "rgba(148,163,184,0.22)";
          b.style.color = on ? "#fff" : "#cbd5e1";
        });
      };
      fsOpts.forEach((o) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = o.t;
        b.style.cssText = "padding:5px 0;border-radius:6px;border:1px solid rgba(148,163,184,0.22);font-size:13px;font-weight:600;cursor:pointer;";
        b.onclick = () => { s.fontSize = o.v; saveSettings(s); applySettings(s); syncFsBtns(); };
        fsBtns.push({ b, v: o.v });
        fsWrap.appendChild(b);
      });
      syncFsBtns();
      sec4.appendChild(fsWrap);

      // 5. 帮助与重置
      const sec5 = mkSec("5. 教程与重置");
      const actRow = document.createElement("div");
      actRow.style.cssText = "display:flex;gap:8px;";
      const tourB = document.createElement("button");
      tourB.type = "button";
      tourB.textContent = "📖 打开新手教程";
      tourB.style.cssText = "flex:1;padding:6px 8px;border-radius:7px;border:1px solid rgba(99,102,241,0.5);background:rgba(99,102,241,0.2);color:#e0e7ff;font-size:13px;font-weight:600;cursor:pointer;";
      tourB.onclick = () => { drawer.remove(); settingsBtn.classList.remove("active"); startOnboarding(this, { force: true }); };
      const resetB = document.createElement("button");
      resetB.type = "button";
      resetB.textContent = "↺ 恢复默认";
      resetB.style.cssText = "padding:6px 10px;border-radius:7px;border:1px solid rgba(148,163,184,0.28);background:rgba(255,255,255,0.05);color:#cbd5e1;font-size:13px;cursor:pointer;";
      resetB.onclick = () => {
        const def = defaultSettings();
        saveSettings(def); applySettings(def);
        drawer.remove(); settingsBtn.classList.remove("active");
        toggleSettingsDrawer();
      };
      actRow.append(tourB, resetB);
      sec5.appendChild(actRow);

      drawer.appendChild(body);
      document.body.appendChild(drawer);

      const closeOnOutside = (ev) => {
        if (!document.body.contains(drawer)) {
          document.removeEventListener("mousedown", closeOnOutside, true);
          return;
        }
        if (drawer.contains(ev.target) || settingsBtn.contains(ev.target)) return;
        drawer.remove();
        settingsBtn.classList.remove("active");
        document.removeEventListener("mousedown", closeOnOutside, true);
      };
      setTimeout(() => document.addEventListener("mousedown", closeOnOutside, true), 0);
    };

    const settingsBtn = btn("buchi-bf-modtab buchi-bf-top-action buchi-bf-tour-btn", "⚙");
    settingsBtn.title = "设置（原生栏隐藏、卡片大小、字号、工作流设置、新手教程）";
    settingsBtn.style.cssText = "padding:0 9px;font-size:16px;min-width:34px;justify-content:center;";
    settingsBtn.onclick = () => toggleSettingsDrawer();

    const collapseBtn = btn("buchi-bf-modtab buchi-bf-top-action", "◀ 收起");
    collapseBtn.title = "收起左侧 Buchi管理 面板";
    collapseBtn.style.cssText = "padding:0 10px;font-size:12.5px;font-weight:600;white-space:nowrap;";

    bar.appendChild(settingsBtn);
    bar.appendChild(collapseBtn);
    setTimeout(() => applySettings(loadSettings()), 150);

    const oldTab = document.getElementById("buchi-bf-expand-tab");
    if (oldTab) oldTab.remove();

    let isLeftCollapsed = false;
    let hiddenAncestors = [];
    let savedCollapseRect = null;
    const syncExpandFloat = () => {
      const old = document.getElementById("buchi-bf-expand-tab");
      if (old) old.remove();
      if (!isLeftCollapsed) return;
      const expandBtn = document.createElement("button");
      expandBtn.id = "buchi-bf-expand-tab";
      expandBtn.type = "button";
      expandBtn.textContent = "▶ 展开";
      expandBtn.title = "展开左侧 Buchi管理 面板";
      const r = savedCollapseRect || { left: 72, top: 10, width: 74, height: 30 };
      expandBtn.style.cssText = [
        "position:fixed",
        `left:${Math.round(r.left)}px`,
        `top:${Math.round(r.top)}px`,
        `width:${Math.max(70, Math.round(r.width))}px`,
        `height:${Math.max(28, Math.round(r.height))}px`,
        "z-index:3000", "padding:0 8px", "border-radius:7px",
        "border:1px solid rgba(148,163,184,0.4)", "background:rgba(30,41,59,0.94)",
        "color:#e2e8f0", "font-size:12.5px", "font-weight:600", "cursor:pointer",
        "display:inline-flex", "align-items:center", "justify-content:center",
        "box-shadow:0 2px 10px rgba(0,0,0,0.5)", "transition:background .15s,color .15s",
      ].join(";");
      expandBtn.onmouseenter = () => { expandBtn.style.background = "rgba(59,130,246,0.55)"; expandBtn.style.color = "#fff"; };
      expandBtn.onmouseleave = () => { expandBtn.style.background = "rgba(30,41,59,0.94)"; expandBtn.style.color = "#e2e8f0"; };
      expandBtn.onclick = () => setLeftCollapsed(false);
      document.body.appendChild(expandBtn);
    };

    const setLeftCollapsed = (collapsed) => {
      const root = document.querySelector(".buchi-bf-root");
      if (!root) return;
      const nextState = !!collapsed;
      if (nextState && !isLeftCollapsed) {
        const cr = collapseBtn.getBoundingClientRect();
        if (cr && cr.width > 0) savedCollapseRect = cr;
      }
      isLeftCollapsed = nextState;
      root.classList.toggle("is-collapsed", isLeftCollapsed);
      root.style.display = isLeftCollapsed ? "none" : "";
      // 向上查找所有属于左侧边栏的外层容器（不含画布 canvas 且宽度小于屏幕 75%），收起时一并隐藏，彻底消除黑框
      if (isLeftCollapsed) {
        hiddenAncestors = [];
        let cur = root.parentElement;
        for (let i = 0; i < 6 && cur && cur !== document.body; i++) {
          if (cur.querySelector && cur.querySelector("canvas")) break;
          const w = cur.getBoundingClientRect().width;
          if (w > 0 && w < window.innerWidth * 0.75) {
            hiddenAncestors.push([cur, cur.style.display]);
            cur.style.display = "none";
            const next = cur.nextElementSibling;
            if (next && /gutter|splitter/i.test(String(next.className || ""))) {
              hiddenAncestors.push([next, next.style.display]);
              next.style.display = "none";
            }
          }
          cur = cur.parentElement;
        }
      } else {
        for (const [elNode, prevDisp] of hiddenAncestors) {
          elNode.style.display = prevDisp || "";
        }
        hiddenAncestors = [];
      }
      syncExpandFloat();
      if (this._memGuard) {
        if (isLeftCollapsed) {
          this._memGuard.suspendAll(this._keepAliveEl);
        } else if (this._currentView && this._viewInstances?.[this._currentView]?.el) {
          this._memGuard.activateContainer(this._viewInstances[this._currentView].el);
        }
      }
      // 同步右侧图片对比抽屉 + 通知模型/LoRA/工作流抽屉重算宽度
      const imgDrawer = document.getElementById("buchi-bf-right-img-drawer");
      if (imgDrawer) {
        if (isLeftCollapsed) {
          imgDrawer.style.left = "64px";
          imgDrawer.style.top = "0px";
          imgDrawer.style.height = "100vh";
        } else {
          const r = root.getBoundingClientRect();
          const topPx = r.top >= 0 ? Math.round(r.top) : 0;
          imgDrawer.style.left = r.right > 0 ? `${Math.round(r.right)}px` : "calc(58px + 50vw)";
          imgDrawer.style.top = `${topPx}px`;
          imgDrawer.style.height = `calc(100vh - ${topPx}px)`;
        }
      }
      window.dispatchEvent(new Event("resize"));
    };
    collapseBtn.onclick = () => setLeftCollapsed(!isLeftCollapsed);
    // 当用户点击 ComfyUI 左侧原生侧边栏的其它模块（任务历史/资产/节点等）时，
    // 自动恢复被收起隐藏的外层容器并关闭 Buchi 浮层，防止原生侧边栏排版挤压乱码
    if (!window.__buchiNativeTabGuardBound) {
      window.__buchiNativeTabGuardBound = true;
      document.addEventListener("click", (ev) => {
        const btnEl = ev.target && ev.target.closest ? ev.target.closest(".side-bar-button, [class*='side-bar'] button, nav button") : null;
        if (!btnEl || btnEl.closest(".buchi-bf-root")) return;
        const txt = (btnEl.textContent || "").trim();
        if (txt === "Buchi" || txt === "Buchi管理") return;
        if (isLeftCollapsed) setLeftCollapsed(false);
        ["buchi-bf-right-img-drawer", "buchi-bf-right-item-drawer", "buchi-settings-drawer", "buchi-bf-expand-tab"].forEach((id) => {
          const elNode = document.getElementById(id);
          if (elNode) elNode.style.display = "none";
        });
      }, true);
    }
    window.__buchiSetLeftCollapsed = setLeftCollapsed;
    window.__buchiIsLeftCollapsed = () => isLeftCollapsed;
    window.__buchiOpenPickerInner = (opts = {}) => {
      try {
        const isLora = (opts.kind || "lora") === "lora";
        if (this.root && this.root.style.display === "none") this.root.style.display = "";
        if (typeof setLeftCollapsed === "function") setLeftCollapsed(false);
        this.switchModule(isLora ? "loras" : "models");
        const targetViewId = isLora ? "loras_list" : "models_list";
        const view = this.views?.[targetViewId] || Object.values(this.views || {}).find((v) => v && typeof v.openForNodePicker === "function" && (isLora ? v.constructor?.name === "LorasView" : v.constructor?.name === "ModelsView"));
        if (view && typeof view.openForNodePicker === "function") {
          view.openForNodePicker(opts);
        }
        return true;
      } catch (e) {
        console.warn("[Buchi管理] 唤起选卡失败:", e);
        return false;
      }
    };

    return bar;
  }

  _refreshGraphStat() {
    if (!this.graphStat) return;
    let nodes = 0, links = 0, groups = 0;
    try {
      const d = this.app?.graph?.serialize();
      if (d) {
        nodes = (d.nodes || []).length;
        links = (d.links || []).length;
        groups = (d.groups || []).length;
      }
    } catch (e) {}
    this.graphStat.innerHTML = "";
    const live = el("span", "");
    live.appendChild(el("span", "buchi-bf-stat-dot"));
    live.appendChild(document.createTextNode("已连接"));
    this.graphStat.appendChild(live);
    const mkStat = (num, label) => {
      const sp = el("span", "");
      const b = el("b", "", String(num));
      sp.appendChild(b);
      sp.appendChild(document.createTextNode(" " + label));
      return sp;
    };
    this.graphStat.appendChild(mkStat(nodes, "节点"));
    this.graphStat.appendChild(mkStat(links, "连线"));
    this.graphStat.appendChild(mkStat(groups, "分组"));
  }

  _buildModuleBar() {
    const bar = div("buchi-bf-modbar");
    bar.style.flexWrap = "wrap";
    for (const v of VIEWS) {
      const b = btn("buchi-bf-modtab", v.label);
      b.style.fontSize = "12px";
      b.style.padding = "5px 10px";
      b.onclick = () => this.navigate(v.id);
      this._navItems[v.id] = b;
      bar.appendChild(b);
    }
    this.subBarRight = div("buchi-bf-subbar-right");
    this.subBarRight.style.cssText = "margin-left:auto;display:none;align-items:center;gap:6px;";
    bar.appendChild(this.subBarRight);
    return bar;
  }

  _syncDrawersForModule(nextMod, prevMod) {
    const fixedOwner = {
      "buchi-bf-plugin-drawer": "plugins",
      "buchi-bf-right-img-drawer": "images",
    };
    for (const id of ["buchi-bf-plugin-drawer", "buchi-bf-right-img-drawer", "buchi-bf-right-item-drawer"]) {
      const d = document.getElementById(id);
      if (!d) continue;
      if (!d.dataset.buchiMod) {
        d.dataset.buchiMod = fixedOwner[id] || prevMod || this._currentModule || "";
      }
      const owner = d.dataset.buchiMod;
      if (owner === nextMod) {
        if (d.dataset.buchiHiddenBySwitch === "1") {
          d.style.display = d.dataset.buchiPrevDisplay || "flex";
          delete d.dataset.buchiHiddenBySwitch;
        }
      } else {
        if (d.style.display !== "none") {
          d.dataset.buchiPrevDisplay = d.style.display || "flex";
          d.style.display = "none";
          d.dataset.buchiHiddenBySwitch = "1";
        }
      }
    }
  }

  switchModule(modId) {
    const prevMod = this._currentModule;
    this._syncDrawersForModule(modId, prevMod);
    this._currentModule = modId;
    try { localStorage.setItem(LAST_MOD_KEY, modId); } catch (e) {}
    for (const id in this._modTabs) {
      this._modTabs[id].classList.toggle("active", id === modId);
    }
    for (const v of VIEWS) {
      const navItem = this._navItems[v.id];
      if (navItem) navItem.style.display = (!v.hidden && v.mod === modId) ? "" : "none";
    }
    if (this.navEl) {
      this.navEl.querySelectorAll(".buchi-bf-nav-group").forEach(g => {
        g.style.display = modId === "workflow" ? "" : "none";
      });
    }
    const first = VIEWS.find(v => v.mod === modId && !v.hidden);
    if (first) this.navigate(first.id);
  }

  _buildNav() {
    const nav = div("buchi-bf-nav");
    // 分组一：设计
    nav.appendChild(el("div", "buchi-bf-nav-group", "设计"));
    for (const v of VIEWS.slice(0, 6)) nav.appendChild(this._navItem(v));
    // 分组二：管理
    nav.appendChild(el("div", "buchi-bf-nav-group", "管理"));
    for (const v of VIEWS.slice(6, 8)) nav.appendChild(this._navItem(v));
    // 其他模块子导航
    for (const v of VIEWS.slice(8)) nav.appendChild(this._navItem(v));
    return nav;
  }

  _navItem(v) {
    const item = btn("buchi-bf-nav-item");
    item.appendChild(icon(v.icon));
    item.appendChild(el("span", "", v.label));
    item.addEventListener("click", () => this.navigate(v.id));
    this._navItems[v.id] = item;
    return item;
  }

  // ---------- 导航 ----------
  navigate(viewId) {
    const target = VIEWS.find(v => v.id === viewId);
    if (this.subBarRight) {
      this.subBarRight.innerHTML = "";
      this.subBarRight.style.display = (target && target.mod === "workflow") ? "none" : "flex";
    }
    if (target && target.mod !== this._currentModule) {
      this._syncDrawersForModule(target.mod, this._currentModule);
      this._currentModule = target.mod;
      for (const id in this._modTabs) this._modTabs[id].classList.toggle("active", id === target.mod);
      for (const v of VIEWS) {
        const navItem = this._navItems[v.id];
        if (navItem) navItem.style.display = (!v.hidden && v.mod === target.mod) ? "" : "none";
      }
      if (this.navEl) {
        this.navEl.querySelectorAll(".buchi-bf-nav-group").forEach(g => {
          g.style.display = target.mod === "workflow" ? "" : "none";
        });
      }
    } else if (target) {
      this._syncDrawersForModule(target.mod, this._currentModule);
    }
    for (const id in this._navItems) {
      this._navItems[id].classList.toggle("active", id === viewId);
    }
    for (const id in this._viewInstances) {
      const isTarget = id === viewId;
      const vEl = this._viewInstances[id].el;
      vEl.classList.toggle("active", isTarget);
      if (!isTarget) {
        if (this._memGuard) this._memGuard.unloadContainer(vEl);
        if (vEl.parentNode) vEl.remove();
      } else if (vEl.parentNode !== this.content) {
        this.content.appendChild(vEl);
      }
    }
    this._currentView = viewId;
    // 进入视图时刷新
    const inst = this._viewInstances[viewId];
    if (inst && inst.onEnter) inst.onEnter();
    if (inst && inst.el && this._memGuard) {
      this._memGuard.activateContainer(inst.el);
    }
  }

  // ---------- 业务操作（供视图调用） ----------
  // 生成单方案预览结果
  computePreview(opts = {}) {
    const merged = {
      scheme: opts.scheme ?? this.state.scheme,
      sizeStrategy: opts.sizeStrategy ?? this.state.sizeStrategy,
      autoGroup: opts.autoGroup ?? this.state.autoGroup,
      autoTitle: opts.autoTitle ?? this.state.autoTitle,
      resize: opts.resize ?? this.state.resize,
      optimizeLinks: opts.optimizeLinks ?? this.state.optimizeLinks,
      direction: opts.direction ?? this.state.direction,
      gap: opts.gap ?? this.state.gap,
      moduleGap: opts.moduleGap ?? this.state.moduleGap,
      align: opts.align ?? this.state.align,
      protectGroups: opts.protectGroups ?? this.state.protectGroups,
      handleReroute: opts.handleReroute ?? this.state.handleReroute,
      scope: opts.scope ?? this.state.scope,
      customRegions: opts.customRegions ?? (Object.keys(this.state.regions).length ? this.state.regions : undefined),
    };
    try {
      return previewScheme(this.app, merged);
    } catch (e) {
      console.error("[Beautifier-Proto] 预览失败", e);
      return null;
    }
  }

  // 生成全部六方案的预览
  computeAllPreviews() {
    const results = {};
    for (const s of SCHEMES) {
      results[s.id] = this.computePreview({ scheme: s.id });
    }
    this.state.previews = results;
    return results;
  }

  // 应用当前方案到工作流
  applyCurrent() {
    const r = this.state.currentResult;
    if (!r) { toast("请先生成方案", "warning"); return false; }
    const applied = safeApply(this.app, r);
    if (!applied.ok) {
      toast("应用失败：" + (applied.error || "未知错误"), "error");
      return false;
    }
    this.state.undoSnapshot = applied.snapshot;
    this.state.redoSnapshot = null;
    // 记录历史
    this._recordHistory(r, applied.verify);
    toast("已应用到工作流 · 结构校验通过", "success");
    this._refreshGraphStat();
    return true;
  }

  // 撤销
  undo() {
    if (!this.state.undoSnapshot) { toast("无可撤销的操作", "info"); return; }
    const before = snapshotGraph(this.app.graph);
    const r = undoTo(this.app, this.state.undoSnapshot);
    if (!r.ok) { toast("撤销失败：" + (r.error || ""), "error"); return; }
    this.state.redoSnapshot = before;
    this.state.undoSnapshot = null;
    toast("已撤销，恢复原布局", "success");
    this._refreshGraphStat();
  }

  // 恢复
  redo() {
    if (!this.state.redoSnapshot) { toast("无可恢复的操作", "info"); return; }
    const before = snapshotGraph(this.app.graph);
    const r = undoTo(this.app, this.state.redoSnapshot);
    if (!r.ok) { toast("恢复失败：" + (r.error || ""), "error"); return; }
    this.state.undoSnapshot = before;
    this.state.redoSnapshot = null;
    toast("已恢复", "success");
    this._refreshGraphStat();
  }

  _recordHistory(result, verify) {
    const item = {
      time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      scheme: SCHEMES.find((s) => s.id === this.state.scheme)?.name || this.state.scheme,
      nodes: Object.keys(result.positions || {}).length,
      groups: (result.groups || []).length,
      crossings: (result.assess || {}).crossings || 0,
      verifyOk: verify ? verify.ok : false,
      snapshot: this.state.undoSnapshot,
    };
    this.state.history.unshift(item);
    if (this.state.history.length > 20) this.state.history.length = 20;
  }

  // 分区编辑：保存自定义区域
  saveRegions(regions) {
    this.state.regions = regions;
  }
}

// 2026-12-11：页面启动时自动应用「隐藏原生栏」与「Buchi管理置顶」，无需先打开面板
(() => {
  const applyOnBoot = () => {
    const hide = localStorage.getItem("buchi_bf_hide_native") === "1";
    const targets = new Set(["资产", "模型", "工作流", "Assets", "Models", "Workflows"]);
    document.querySelectorAll(".side-bar-button, [class*='side-bar'] button, nav button").forEach((b) => {
      const txt = (b.textContent || b.getAttribute("aria-label") || b.title || "").trim();
      if (targets.has(txt)) {
        b.style.display = hide ? "none" : "";
      }
      if ((txt === "Buchi" || txt.includes("Buchi管理")) && b.parentElement) {
        b.style.order = "-999";
        if (b.parentElement.firstElementChild !== b) {
          b.parentElement.prepend(b);
        }
      }
    });
  };
  setTimeout(applyOnBoot, 800);
  setTimeout(applyOnBoot, 2000);
})();


