// plugins.js —— Buchi管理：轻量插件管理视图（V2.0 冻结版）
// 仅保留 4 项核心能力：本地插件扫描、节点清单、个人备注/使用说明、工作流引用反查。
// 严禁包含安装、更新、依赖修复、自动改配置等高风险入口。

import { el, div, btn, toast } from "../ui-kit.js?v=20261212";
import { isFavNode, toggleFavNode, spawnNodeOnCanvas } from "./node_favorites.js?v=20261215";

const DRAWER_ID = "buchi-bf-plugin-drawer";

export class PluginsView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._items = [];
    this._stats = { total: 0, enabled: 0, disabled: 0, totalNodes: 0, missingNotes: 0, referenced: 0 };
    this._loading = false;
    this._loaded = false;
    this._filter = "all"; // all | enabled | disabled | referenced | missing_note
    this._query = "";
    this._openedId = null;
    this._onResize = () => this._positionDrawer();
  }

  onEnter() {
    if (!this._loaded) {
      this._load(false);
    } else {
      this._render();
    }
  }

  onLeave() {
    const d = document.getElementById(DRAWER_ID);
    if (d) d.style.display = "none";
  }

  async _load(force = false) {
    this._loading = true;
    this._render();
    try {
      const resp = await fetch(`/buchi_mgr/plugins/list${force ? "?refresh=1" : ""}`);
      const data = await resp.json();
      if (!data || !data.ok) throw new Error(data?.error || "扫描插件失败");
      this._items = Array.isArray(data.items) ? data.items : [];
      this._stats = data.stats || this._stats;
      this._loaded = true;
      if (force) toast(`已扫描 ${this._items.length} 个本地插件`, "ok");
    } catch (e) {
      toast(`插件扫描失败: ${e.message || e}`, "err");
    } finally {
      this._loading = false;
      this._render();
      if (this._openedId) {
        const cur = this._items.find(x => x.id === this._openedId);
        if (cur) this._openDrawer(cur, false);
      }
    }
  }

  _getPluginGroup(it) {
    const id = String(it.id || "").toLowerCase();
    const zh = String(it.builtinDesc || "").toLowerCase();
    const rules = [
      ["系统/管理", /comfyui-manager|toolkit-buchi/],
      ["采样器/调度", /res4lyf|detail-daemon/],
      ["推理加速", /te-speed|blockcache|teacache|solattn|nvidia_rtx/],
      ["局部重绘", /inpaint|brushnet/],
      ["高清放大", /upscale|seedvr2|supir|vosr2/],
      ["抠图/检测", /impact-pack|impact-subpack|rmbg|birefnet|segment-anything|pulid|instantid|reactor/],
      ["提示词/翻译", /florence2|wd14|tagger|prompt-assistant|alekpet|joycaption|ollama|llama-te/],
      ["视频生成", /videohelper|minimax|h3concat|animatediff|wanvideo|liveportrait|frame-interpolation/],
      ["模型适配", /krea2|spectrum-moss|clipproj|gguf|ipadapter|controlnet|ic-light/],
      ["数学/逻辑", /comfymath|derfuu|comfyui-logic/],
      ["界面/效率", /rgthree|custom-scripts|crystools|dd-translation|mxtoolkit|use-everywhere/],
      ["通用工具", /kjnodes|essentials|comfyroll|easy-use|layerstyle|apt_preset|imagetoolkit|editutils|post-processing|was-node-suite|goohaitools|inspire-pack|image-saver/],
    ];
    for (const [label, rx] of rules) {
      if (rx.test(id)) return label;
    }
    const zhRules = [
      ["局部重绘", /局部重绘/],
      ["高清放大", /超分|高清放大|分块放大/],
      ["抠图/检测", /抠图|人脸|检测/],
      ["提示词/翻译", /提示词|反推|翻译/],
      ["视频生成", /视频/],
      ["推理加速", /加速/],
      ["数学/逻辑", /数学|逻辑/],
      ["界面/效率", /汉化|监控|效率/],
      ["通用工具", /工具|图像/],
    ];
    for (const [label, rx] of zhRules) {
      if (rx.test(zh)) return label;
    }
    return "其他";
  }

  _getFiltered() {
    const q = (this._query || "").trim().toLowerCase();
    return this._items.filter((it) => {
      if (this._filter === "enabled" && !it.enabled) return false;
      if (this._filter === "disabled" && it.enabled) return false;
      if (this._filter === "referenced" && !(it.workflowCount > 0)) return false;
      if (this._filter === "unreferenced" && it.workflowCount > 0) return false;
      if (this._filter === "large_unused") {
        const sz = Number(it.sizeBytes ?? it.size ?? 0);
        if (it.workflowCount > 0 || sz < 20 * 1024 * 1024) return false;
      }
      if (this._filter === "import_failed") {
        const isFailed = Boolean(it.importFailed) || (
          it.enabled && Number(it.nodeCount || 0) === 0 &&
          !/translation|manager|custom-scripts|crystools|frontend|buchi/i.test(String(it.id || ""))
        );
        if (!isFailed) return false;
      }
      if (!q) return true;
      const hay = [
        it.id, it.dirName, it.author, it.note, it.guide, it.builtinDesc, it.description, this._getPluginGroup(it),
        ...(it.nodes || []).map(n => `${n.type} ${n.displayName} ${n.category}`),
      ].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  _render() {
    this.el.innerHTML = "";

    // 把搜索 + 刷新工具栏直接挂到「插件库」同一行右侧（subBarRight）
    const host = this.panel && this.panel.subBarRight;
    const bar = host || div("");
    if (host) {
      host.innerHTML = "";
      host.style.cssText = "margin-left:auto;display:flex;align-items:center;flex-wrap:wrap;gap:6px;";
    } else {
      bar.style.cssText = "display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:10px;padding:8px 10px;background:var(--bf-bg-2);border:1px solid var(--bf-border);border-radius:8px;";
    }

    const search = document.createElement("input");
    search.type = "text";
    search.className = "buchi-bf-input";
    search.placeholder = "搜插件名 / 节点名 / 备注...";
    search.value = this._query;
    search.style.cssText = "height:26px;padding:0 8px;font-size:12.5px;width:180px;";
    search.oninput = () => {
      this._query = search.value;
      this._renderListOnly();
    };
    bar.appendChild(search);

    const scanBtn = btn("buchi-bf-btn sm", this._loading ? "扫描中..." : "↻ 重新扫描");
    scanBtn.style.cssText = "font-size:12px;height:26px;padding:0 9px;";
    scanBtn.disabled = this._loading;
    scanBtn.onclick = () => this._load(true);
    bar.appendChild(scanBtn);

    if (!host) this.el.appendChild(bar);

    this._listHost = div("");
    this.el.appendChild(this._listHost);
    this._renderListOnly();
  }

  _renderListOnly() {
    if (!this._listHost) return;
    this._listHost.innerHTML = "";
    if (this._loading && !this._items.length) {
      const tip = div("");
      tip.style.cssText = "padding:32px;text-align:center;color:#94a3b8;font-size:13px;";
      tip.textContent = "正在扫描本地 custom_nodes 与工作流引用...";
      this._listHost.appendChild(tip);
      return;
    }

    const list = this._getFiltered();
    if (!list.length) {
      const tip = div("");
      tip.style.cssText = "padding:32px;text-align:center;color:#94a3b8;font-size:13px;";
      tip.textContent = "没有符合条件的插件";
      this._listHost.appendChild(tip);
      return;
    }

    const fmtSize = (b) => {
      if (typeof b !== "number" || b <= 0) return "-";
      if (b >= 1073741824) return Math.round(b / 1073741824) + " GB";
      if (b >= 1048576) return Math.round(b / 1048576) + " MB";
      if (b >= 1024) return Math.round(b / 1024) + " KB";
      return b + " B";
    };
    const fmtStars = (s) => {
      if (typeof s !== "number") return "-";
      return s >= 1000 ? (s / 1000).toFixed(1) + "k" : String(s);
    };

    const fmtDate = (s) => {
      if (!s) return "-";
      const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (!m) return s;
      return `${m[1].slice(2)}/${Number(m[2])}/${Number(m[3])}`;
    };

    const sortKey = this._sortKey || "id";
    const sortDir = this._sortDir || 1; // 1=升序, -1=降序
    const sorted = [...list].sort((a, b) => {
      const cmpStr = (x, y) => String(x || "").localeCompare(String(y || ""), "zh-CN", { sensitivity: "base" });
      const cmpNum = (x, y) => {
        const ax = typeof x === "number" ? x : -1;
        const ay = typeof y === "number" ? y : -1;
        return ax - ay;
      };
      let r = 0;
      if (sortKey === "id") r = cmpStr(a.id, b.id);
      else if (sortKey === "group") r = cmpStr(this._getPluginGroup(a), this._getPluginGroup(b));
      else if (sortKey === "author") r = cmpStr(a.author, b.author);
      else if (sortKey === "installedAt") r = cmpNum(a.installedAt, b.installedAt);
      else if (sortKey === "sizeBytes") r = cmpNum(a.sizeBytes, b.sizeBytes);
      else if (sortKey === "stars") r = cmpNum(a.stars, b.stars);
      else if (sortKey === "nodeCount") r = cmpNum(a.nodeCount, b.nodeCount);
      else if (sortKey === "workflowCount") r = cmpNum(a.workflowCount, b.workflowCount);
      return r !== 0 ? r * sortDir : cmpStr(a.id, b.id);
    });

    const toggleSort = (key, defaultDesc = true) => {
      if (this._sortKey === key) this._sortDir = -(this._sortDir || 1);
      else { this._sortKey = key; this._sortDir = defaultDesc ? -1 : 1; }
      this._renderListOnly();
    };

    const tableWrap = div("");
    tableWrap.style.cssText = "border:1px solid var(--bf-border);border-radius:8px;overflow:hidden;background:var(--bf-bg-2);";

    const gridCols = "minmax(170px, 1fr) 82px 72px 86px 56px 56px 50px 72px 66px";

    // Excel 风格可排序表头
    const header = div("");
    header.style.cssText = `display:grid;grid-template-columns:${gridCols};align-items:center;gap:4px;padding:10px 10px;background:rgba(15,23,42,0.85);border-bottom:1px solid var(--bf-border);font-size:13.5px;font-weight:700;color:#94a3b8;position:sticky;top:0;z-index:2;user-select:none;`;
    const cols = [
      { key: "id", label: "插件名称", desc: false, align: "left" },
      { key: "group", label: "功能", desc: false, align: "center" },
      { key: "author", label: "作者", desc: false, align: "center" },
      { key: "installedAt", label: "安装时间", desc: true, align: "center" },
      { key: "sizeBytes", label: "大小", desc: true, align: "center" },
      { key: "stars", label: "热度", desc: true, align: "center" },
      { key: "nodeCount", label: "节点", desc: true, align: "center" },
      { key: "workflowCount", label: "工作流", desc: true, align: "center" },
      { key: null, label: "操作", align: "center" },
    ];
    for (const c of cols) {
      const cell = div("");
      cell.style.cssText = `text-align:${c.align};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${c.key ? "cursor:pointer;" : ""}`;
      if (c.key) {
        const active = sortKey === c.key;
        const arrow = active ? (sortDir === -1 ? " ▼" : " ▲") : " ⇅";
        cell.innerHTML = `<span style="color:${active ? "#818cf8" : "#cbd5e1"};">${c.label}</span><span style="font-size:11.5px;color:${active ? "#818cf8" : "#475569"};">${arrow}</span>`;
        cell.title = `点击按「${c.label}」升降序排序`;
        cell.onclick = () => toggleSort(c.key, c.desc);
      } else {
        cell.textContent = c.label;
      }
      header.appendChild(cell);
    }
    tableWrap.appendChild(header);

    for (const it of sorted) {
      const row = div("");
      const isOpen = this._openedId === it.id;
      row.style.cssText = [
        `display:grid;grid-template-columns:${gridCols};align-items:center;gap:4px`,
        "padding:10px 10px",
        "border-bottom:1px solid rgba(255,255,255,0.05)",
        `background:${isOpen ? "rgba(99,102,241,0.14)" : "transparent"}`,
        "cursor:pointer;transition:background .12s;font-size:14px;",
      ].join(";");
      row.onmouseenter = () => { if (!isOpen) row.style.background = "rgba(255,255,255,0.035)"; };
      row.onmouseleave = () => { if (!isOpen) row.style.background = "transparent"; };
      row.onclick = () => {
        if (this._openedId === it.id && document.getElementById(DRAWER_ID)) {
          this._closeDrawer();
        } else {
          this._openDrawer(it, false);
        }
      };

      // 1. 插件名称 + 状态 + 摘要
      const nameCol = div("");
      nameCol.style.cssText = "min-width:0;";
      const topLine = div("");
      topLine.style.cssText = "display:flex;align-items:center;gap:6px;min-width:0;";
      const nameEl = el("span", "", it.id);
      nameEl.style.cssText = "font-size:15px;font-weight:700;color:#f1f5f9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      nameEl.title = it.id;
      const stBadge = el("span", "", it.enabled ? "启用" : "禁用");
      stBadge.style.cssText = `flex-shrink:0;font-size:11.5px;padding:1px 6px;border-radius:4px;font-weight:600;${
        it.enabled
          ? "background:rgba(16,185,129,.16);color:#34d399;"
          : "background:rgba(148,163,184,.14);color:#94a3b8;"
      }`;
      topLine.append(nameEl, stBadge);
      if (it.note || it.guide) {
        const noteTag = el("span", "", "注");
        noteTag.title = "已填写个人备注/使用说明";
        noteTag.style.cssText = "flex-shrink:0;font-size:11.5px;padding:1px 6px;border-radius:4px;background:rgba(99,102,241,.22);color:#a5b4fc;";
        topLine.appendChild(noteTag);
      }
      const subText = it.note || it.builtinDesc || it.description || "";
      const sumEl = el("div", "", subText || "—");
      sumEl.title = subText;
      const subColor = it.note ? "#cbd5e1" : (it.builtinDesc ? "#94a3b8" : "#64748b");
      sumEl.style.cssText = `font-size:13px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${subColor};`;
      nameCol.append(topLine, sumEl);

      // 2. 功能分类
      const groupName = this._getPluginGroup(it);
      const groupCol = div("");
      groupCol.style.cssText = "text-align:center;white-space:nowrap;overflow:hidden;";
      const gBadge = el("span", "", groupName);
      gBadge.style.cssText = "display:inline-block;font-size:11.5px;padding:2px 7px;border-radius:4px;background:rgba(139,92,246,.22);color:#c4b5fd;font-weight:600;max-width:100%;overflow:hidden;text-overflow:ellipsis;";
      groupCol.appendChild(gBadge);

      // 3. 作者
      const authorCol = el("div", "", it.author || "-");
      authorCol.title = it.author || "未知";
      authorCol.style.cssText = "text-align:center;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";

      // 4. 安装时间 (26/7/12)
      const timeCol = el("div", "", fmtDate(it.installedAtStr));
      timeCol.title = it.installedAtStr || "-";
      timeCol.style.cssText = "text-align:center;color:#94a3b8;font-variant-numeric:tabular-nums;white-space:nowrap;";

      // 5. 大小
      const sizeCol = el("div", "", fmtSize(it.sizeBytes));
      sizeCol.style.cssText = "text-align:center;color:#cbd5e1;font-variant-numeric:tabular-nums;white-space:nowrap;";

      // 6. 热度 (GitHub Stars)
      const starCol = el("div", "", it.stars != null ? `★ ${fmtStars(it.stars)}` : "-");
      starCol.title = it.stars != null ? `GitHub Stars: ${it.stars}（来自本地 ComfyUI-Manager 缓存）` : "本地缓存无此仓库统计";
      starCol.style.cssText = `text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap;color:${it.stars != null ? "#fbbf24" : "#475569"};`;

      // 7. 节点数
      const nodeCol = el("div", "", String(it.nodeCount ?? 0));
      nodeCol.style.cssText = "text-align:center;color:#cbd5e1;font-variant-numeric:tabular-nums;";

      // 8. 关联工作流数
      const wfCol = el("div", "", String(it.workflowCount ?? 0));
      wfCol.style.cssText = `text-align:center;font-variant-numeric:tabular-nums;font-weight:${it.workflowCount > 0 ? "700" : "400"};color:${it.workflowCount > 0 ? "#34d399" : "#64748b"};`;

      // 9. 操作（跳转文件夹 / 移入回收站）
      const acts = div("");
      acts.style.cssText = "display:flex;align-items:center;justify-content:center;gap:4px;";
      const openBtn = btn("buchi-bf-btn sm", "跳");
      openBtn.title = "在资源管理器中打开插件目录";
      openBtn.style.cssText = "padding:3px 7px;font-size:13px;";
      openBtn.onclick = async (e) => {
        e.stopPropagation();
        try {
          const r = await fetch("/buchi_mgr/plugins/open_dir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dirName: it.dirName }),
          });
          if (r.status === 404) return this._toast("后端新接口未加载，请先重启 ComfyUI", true);
          const d = await r.json();
          if (!d.ok) this._toast("打开目录失败：" + (d.error || "未知错误"), true);
        } catch (err) { this._toast("打开目录失败：" + err.message, true); }
      };

      const delBtn = btn("buchi-bf-btn sm", "删");
      delBtn.title = "将插件目录移入系统回收站（可恢复）";
      delBtn.style.cssText = "padding:3px 7px;font-size:13px;color:#f87171;border-color:rgba(248,113,113,0.35);";
      delBtn.onclick = (e) => {
        e.stopPropagation();
        const old = document.getElementById("buchi-plugin-del-pop");
        if (old) {
          const same = old.dataset.forDir === it.dirName;
          old.remove();
          if (same) return;
        }
        const pop = document.createElement("div");
        pop.id = "buchi-plugin-del-pop";
        pop.dataset.forDir = it.dirName;
        const rect = delBtn.getBoundingClientRect();
        const left = Math.min(Math.max(8, rect.left - 180), window.innerWidth - 250);
        const top = Math.min(rect.bottom + 6, window.innerHeight - 150);
        pop.style.cssText = `position:fixed;z-index:99999;left:${left}px;top:${top}px;width:236px;padding:10px;border-radius:10px;background:#181c28;border:1px solid rgba(248,113,113,0.45);box-shadow:0 10px 28px rgba(0,0,0,0.6);color:#e2e8f0;font-size:12px;display:flex;flex-direction:column;gap:8px;`;
        pop.onclick = (ev) => ev.stopPropagation();
        const closePop = () => { pop.remove(); document.removeEventListener("click", closePop); };
        setTimeout(() => document.addEventListener("click", closePop), 0);

        const warn = document.createElement("div");
        warn.style.cssText = "line-height:1.45;color:#cbd5e1;";
        const wfTip = it.workflowCount > 0
          ? `<div style="color:#fbbf24;margin-top:4px;">⚠ 关联了 ${it.workflowCount} 个本地工作流</div>`
          : "";
        warn.innerHTML = `将 <b>${it.id}</b> 移入系统回收站？${wfTip}`;

        const btnRow = document.createElement("div");
        btnRow.style.cssText = "display:flex;justify-content:flex-end;gap:6px;";
        const cancelB = btn("buchi-bf-btn sm", "取消");
        cancelB.onclick = closePop;
        const okB = btn("buchi-bf-btn sm", "确认移入回收站");
        okB.style.cssText = "background:rgba(239,68,68,0.85);color:#fff;border-color:#ef4444;";
        okB.onclick = async () => {
          okB.disabled = true;
          okB.textContent = "处理中…";
          try {
            const r = await fetch("/buchi_mgr/plugins/trash", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ dirName: it.dirName }),
            });
            if (r.status === 404) { closePop(); return this._toast("后端新接口未加载，请先重启 ComfyUI", true); }
            const d = await r.json();
            closePop();
            if (!d.ok) return this._toast(d.error || "移入回收站失败", true);
            this._toast(`已移入回收站：${it.id}`);
            if (this._openedId === it.id) this._closeDrawer();
            this._load(true);
          } catch (err) { closePop(); this._toast("移入回收站失败：" + err.message, true); }
        };
        btnRow.append(cancelB, okB);
        pop.append(warn, btnRow);
        document.body.appendChild(pop);
      };
      acts.append(openBtn, delBtn);

      row.append(nameCol, groupCol, authorCol, timeCol, sizeCol, starCol, nodeCol, wfCol, acts);
      tableWrap.appendChild(row);
    }
    this._listHost.appendChild(tableWrap);
  }

  _toast(msg, isErr = false) {
    let el = document.getElementById("buchi-plugin-toast");
    if (el) el.remove();
    el = document.createElement("div");
    el.id = "buchi-plugin-toast";
    el.textContent = msg;
    el.style.cssText = `position:fixed;z-index:100000;top:16px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:8px;font-size:12.5px;color:#fff;background:${isErr ? "rgba(220,38,38,0.92)" : "rgba(30,41,59,0.94)"};border:1px solid ${isErr ? "rgba(248,113,113,0.5)" : "rgba(148,163,184,0.35)"};box-shadow:0 8px 24px rgba(0,0,0,0.45);pointer-events:none;`;
    document.body.appendChild(el);
    setTimeout(() => { if (el.isConnected) el.remove(); }, 3200);
  }

  _positionDrawer() {
    const drawer = document.getElementById(DRAWER_ID);
    if (!drawer) return;
    const root = document.querySelector(".buchi-bf-root");
    if (root && root.classList.contains("is-collapsed")) {
      drawer.style.left = "64px";
      drawer.style.top = "0px";
      drawer.style.height = "100vh";
      return;
    }
    if (root) {
      const r = root.getBoundingClientRect();
      const leftPx = r.right > 0 ? Math.round(r.right) + 8 : 560;
      const topPx = r.top >= 0 ? Math.round(r.top) : 0;
      drawer.style.left = `${leftPx}px`;
      drawer.style.top = `${topPx}px`;
      drawer.style.height = `calc(100vh - ${topPx}px)`;
    }
  }

  _closeDrawer() {
    this._openedId = null;
    const old = document.getElementById(DRAWER_ID);
    if (old) old.remove();
    window.removeEventListener("resize", this._onResize);
    this._renderListOnly();
  }

  _openDrawer(item, focusNote = false) {
    this._openedId = item.id;
    this._renderListOnly();

    let drawer = document.getElementById(DRAWER_ID);
    if (drawer) drawer.remove();

    drawer = document.createElement("div");
    drawer.id = DRAWER_ID;
    drawer.style.cssText = [
      "position:fixed", "right:10px", "z-index:1200",
      "background:#111520", "border:1px solid rgba(255,255,255,0.12)",
      "border-radius:10px", "box-shadow:0 12px 36px rgba(0,0,0,0.65)",
      "display:flex", "flex-direction:column", "overflow:hidden", "color:#e2e8f0",
    ].join(";");
    document.body.appendChild(drawer);
    this._positionDrawer();
    window.addEventListener("resize", this._onResize);

    // 顶栏
    const head = div("");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.08);background:#161b29;";
    const titleBox = div("");
    titleBox.innerHTML = `<div style="font-size:16px;font-weight:700;color:#f8fafc;">${item.id}</div><div style="font-size:12px;color:#94a3b8;margin-top:2px;">${item.dirName} · ${item.enabled ? "已启用" : "已禁用"}</div>`;
    const closeB = btn("buchi-bf-btn sm", "✕ 关闭");
    closeB.onclick = () => this._closeDrawer();
    head.append(titleBox, closeB);
    drawer.appendChild(head);

    // 内容区
    const body = div("");
    body.style.cssText = "flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:14px;";

    const mkSec = (title) => {
      const s = div("");
      s.style.cssText = "background:#171c2b;border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:12px 14px;";
      const h = el("div", "", title);
      h.style.cssText = "font-size:13.5px;font-weight:700;color:#e2e8f0;margin-bottom:8px;";
      s.appendChild(h);
      return s;
    };

    // 1. 顶部中文简介 + 紧凑基本信息
    const secInfo = mkSec("插件简介与信息");
    const introText = item.builtinDesc || item.description || "暂无简介";
    const introEl = div("");
    introEl.style.cssText = "font-size:13.5px;line-height:1.6;color:#e2e8f0;margin-bottom:10px;padding:8px 10px;border-radius:6px;background:rgba(99,102,241,0.10);border:1px solid rgba(99,102,241,0.28);";
    introEl.textContent = introText;
    secInfo.appendChild(introEl);

    const repoHtml = item.repoUrl
      ? `<a href="${item.repoUrl}" target="_blank" rel="noopener" style="color:#818cf8;text-decoration:underline;word-break:break-all;">${item.repoUrl}</a>`
      : "未识别";
    const rows = [
      ["作者 / 版本", `${item.author || "未识别"}  ·  ${item.version || "未识别"}`],
      ["安装目录", item.path],
      ["来源仓库", repoHtml],
    ];
    const tbl = document.createElement("table");
    tbl.style.cssText = "width:100%;border-collapse:collapse;font-size:12.5px;";
    tbl.innerHTML = rows.map(([k, v]) => `<tr><td style="padding:3px 8px 3px 0;color:#94a3b8;width:78px;vertical-align:top;">${k}</td><td style="padding:3px 0;color:#cbd5e1;word-break:break-all;">${v}</td></tr>`).join("");
    secInfo.appendChild(tbl);
    body.appendChild(secInfo);

    // 2. 个人备注（金色高亮卡片，失焦自动保存；详细说明与注意事项默认折叠不占空间）
    const noteCard = div("");
    noteCard.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:9px;background:rgba(251,191,36,0.06);border:1px solid rgba(251,191,36,0.42);";
    const noteHead = div("");
    noteHead.style.cssText = "display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:700;color:#fbbf24;";
    const noteTitle = el("span", "", "📝 插件备注（失焦自动保存）");
    const noteStatus = el("span", "", item.updatedAt ? `上次保存：${item.updatedAt}` : "");
    noteStatus.style.cssText = "font-size:11.5px;font-weight:400;color:#94a3b8;";
    noteHead.append(noteTitle, noteStatus);

    const taNote = document.createElement("textarea");
    taNote.rows = 2;
    taNote.value = item.note || "";
    taNote.placeholder = "输入一句话备注（如：常用节点、用途、是否可删）…";
    taNote.style.cssText = "width:100%;box-sizing:border-box;background:#0b0e14;color:#f1f5f9;border:1px solid rgba(251,191,36,0.28);border-radius:6px;padding:7px 9px;font-size:13px;line-height:1.5;resize:vertical;outline:none;";

    const hasMore = !!(item.guide || item.caution);
    const moreToggle = el("button", "", hasMore ? "▾ 收起使用说明与注意事项" : "▸ 展开使用说明 / 注意事项");
    moreToggle.type = "button";
    moreToggle.style.cssText = "align-self:flex-start;background:none;border:none;color:#94a3b8;font-size:12px;cursor:pointer;padding:0;";

    const moreBox = div("");
    moreBox.style.cssText = `display:${hasMore ? "flex" : "none"};flex-direction:column;gap:6px;`;
    const taGuide = document.createElement("textarea");
    taGuide.rows = 2;
    taGuide.value = item.guide || "";
    taGuide.placeholder = "使用说明：常用参数、推荐搭配或踩坑经验…";
    taGuide.style.cssText = "width:100%;box-sizing:border-box;background:#0b0e14;color:#e2e8f0;border:1px solid #2c3446;border-radius:6px;padding:6px 8px;font-size:12.5px;line-height:1.5;resize:vertical;outline:none;";
    const taCaution = document.createElement("textarea");
    taCaution.rows = 2;
    taCaution.value = item.caution || "";
    taCaution.placeholder = "注意事项：依赖冲突、不可随意升级等…";
    taCaution.style.cssText = "width:100%;box-sizing:border-box;background:#0b0e14;color:#e2e8f0;border:1px solid #2c3446;border-radius:6px;padding:6px 8px;font-size:12.5px;line-height:1.5;resize:vertical;outline:none;";
    moreBox.append(taGuide, taCaution);

    moreToggle.onclick = () => {
      const open = moreBox.style.display === "none";
      moreBox.style.display = open ? "flex" : "none";
      moreToggle.textContent = open ? "▾ 收起使用说明与注意事项" : "▸ 展开使用说明 / 注意事项";
    };

    let lastSaved = JSON.stringify([item.note || "", item.guide || "", item.caution || ""]);
    const saveMeta = async () => {
      const cur = JSON.stringify([taNote.value.trim(), taGuide.value.trim(), taCaution.value.trim()]);
      if (cur === lastSaved) return;
      noteStatus.textContent = "保存中…";
      try {
        const resp = await fetch("/buchi_mgr/plugins/meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: item.id,
            note: taNote.value.trim(),
            guide: taGuide.value.trim(),
            caution: taCaution.value.trim(),
          }),
        });
        const data = await resp.json();
        if (!data || !data.ok) throw new Error(data?.error || "保存失败");
        item.note = data.meta.note || "";
        item.guide = data.meta.guide || "";
        item.caution = data.meta.caution || "";
        item.updatedAt = data.meta.updatedAt || "";
        lastSaved = JSON.stringify([item.note, item.guide, item.caution]);
        noteStatus.textContent = "✓ 已自动保存";
        this._stats.missingNotes = this._items.filter(x => !x.note && !x.guide).length;
        this._renderListOnly();
        toast("插件备注已保存", "ok");
      } catch (e) {
        noteStatus.textContent = "保存失败";
        toast(`保存失败: ${e.message || e}`, "err");
      }
    };
    [taNote, taGuide, taCaution].forEach((t) => {
      t.addEventListener("blur", saveMeta);
      t.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); t.blur(); }
      });
    });

    noteCard.append(noteHead, taNote, moreToggle, moreBox);
    body.appendChild(noteCard);

    // 3. 工作流关联（风险预警）
    const secWf = mkSec(`工作流关联（共 ${item.workflowCount} 个工作流引用）`);
    if (item.workflowCount > 0) {
      const warn = div("");
      warn.style.cssText = "padding:8px 10px;margin-bottom:8px;border-radius:6px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);color:#fbbf24;font-size:12px;";
      warn.textContent = `⚠ 风险提示：禁用或删除此插件可能会影响以下 ${item.workflowCount} 个本地工作流。`;
      secWf.appendChild(warn);
      for (const wf of item.workflows) {
        const row = div("");
        row.style.cssText = "padding:7px 9px;margin-bottom:6px;border-radius:6px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);";
        row.innerHTML = `<div style="font-size:13px;font-weight:600;color:#f1f5f9;">${wf.wfName} <span style="font-size:11.5px;color:#34d399;font-weight:500;">· 引用 ${wf.count} 个节点</span></div><div style="font-size:11.5px;color:#94a3b8;margin-top:3px;word-break:break-all;">${wf.nodes.join("、")}</div>`;
        secWf.appendChild(row);
      }
    } else {
      const empty = el("div", "", item.nodeCount > 0 ? "暂未在本地工作流库中发现对此插件节点的引用。" : "当前未检测到已加载节点，无法反查工作流引用。");
      empty.style.cssText = "font-size:12.5px;color:#64748b;";
      secWf.appendChild(empty);
    }
    body.appendChild(secWf);

    // 4. 节点列表
    const secNodes = mkSec(`节点列表（共 ${item.nodeCount} 个已加载节点）`);
    if (item.nodeCount > 0) {
      const nSearch = document.createElement("input");
      nSearch.type = "text";
      nSearch.className = "buchi-bf-input";
      nSearch.placeholder = "筛选节点名称或分类...";
      nSearch.style.cssText = "width:100%;height:26px;padding:0 8px;font-size:12px;margin-bottom:8px;box-sizing:border-box;";
      const nList = div("");
      nList.style.cssText = "display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto;";
      const renderNodes = (kw) => {
        const q = (kw || "").trim().toLowerCase();
        nList.innerHTML = "";
        const arr = (item.nodes || []).filter(n => !q || `${n.displayName} ${n.type} ${n.category}`.toLowerCase().includes(q));
        for (const n of arr) {
          const r = div("");
          r.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:5px;background:rgba(255,255,255,0.03);font-size:12px;";
          const left = div("");
          left.style.cssText = "min-width:0;flex:1;display:flex;align-items:center;gap:8px;";
          left.innerHTML = `<span style="color:#f1f5f9;font-weight:500;">${n.displayName}</span><span style="color:#94a3b8;font-size:11px;">${n.category || n.type}</span>`;
          const acts = div("");
          acts.style.cssText = "display:flex;align-items:center;gap:4px;flex-shrink:0;";
          const faved = isFavNode(n.type);
          const favBtn = document.createElement("button");
          favBtn.type = "button";
          favBtn.textContent = faved ? "★" : "☆";
          favBtn.title = faved ? "取消收藏" : "收藏到「节点收藏」";
          favBtn.style.cssText = faved
            ? "width:22px;height:22px;padding:0;border-radius:4px;border:1px solid rgba(251,191,36,0.5);background:rgba(251,191,36,0.16);color:#fbbf24;font-size:12px;cursor:pointer;"
            : "width:22px;height:22px;padding:0;border-radius:4px;border:1px solid rgba(255,255,255,0.15);background:transparent;color:#94a3b8;font-size:12px;cursor:pointer;";
          favBtn.onclick = () => {
            const added = toggleFavNode({ type: n.type, displayName: n.displayName, category: n.category, plugin: item.id });
            toast(added ? `已收藏节点：${n.displayName}` : `已取消收藏：${n.displayName}`, added ? "success" : "info");
            renderNodes(nSearch.value);
          };
          const addBtn = document.createElement("button");
          addBtn.type = "button";
          addBtn.textContent = "+";
          addBtn.title = "一键放入画布";
          addBtn.style.cssText = "width:22px;height:22px;padding:0;border-radius:4px;border:1px solid rgba(99,102,241,0.45);background:rgba(99,102,241,0.18);color:#c7d2fe;font-size:13px;font-weight:700;cursor:pointer;";
          addBtn.onclick = () => {
            const created = spawnNodeOnCanvas(n.type);
            if (created) toast(`已放入画布：${n.displayName}`, "success");
          };
          acts.append(favBtn, addBtn);
          r.append(left, acts);
          nList.appendChild(r);
        }
      };
      nSearch.oninput = () => renderNodes(nSearch.value);
      renderNodes("");
      secNodes.append(nSearch, nList);
    } else {
      const empty = el("div", "", item.enabled ? "未检测到该目录注册的后端节点（可能为纯前端扩展或未加载）。" : "该插件当前处于禁用状态，无法检测节点。");
      empty.style.cssText = "font-size:12.5px;color:#64748b;";
      secNodes.appendChild(empty);
    }
    body.appendChild(secNodes);

    // 5. README 使用说明预览
    if (item.readme) {
      const secReadme = mkSec("README 使用说明");
      const pre = document.createElement("pre");
      pre.style.cssText = "margin:0;max-height:320px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:12.5px;line-height:1.65;color:#cbd5e1;background:#0b0e14;padding:10px 12px;border-radius:6px;border:1px solid rgba(255,255,255,0.06);";
      pre.textContent = item.readme;
      secReadme.appendChild(pre);
      body.appendChild(secReadme);
    }

    drawer.appendChild(body);
    if (focusNote) setTimeout(() => taNote.focus(), 50);
  }
}
