// views/models.js —— 模型管理（S2：真实数据，无演示卡片）
// 数据源：GET /buchi_mgr/models/list；个人资料：POST /buchi_mgr/models/meta
import { el, div, btn, toast } from "../ui-kit.js";
import { fsListDirs, fsMkdir, fsOpenDir, fsRename, fsMove, fsDelete } from "./fs_ops.js";
import { applyManualOrder, createOrderBadge, getCoverVer, notifyBuchiDataChanged } from "./sort_order.js?v=20261219a";
import { loadWfDir, saveWfDir, setPickContext, getPickContext, renderPickActionBar, getGraphNodeColorMap, lookupGraphItemSlot, createNodeColorLegend, addItemsToGraphNode, removeItemFromGraphNode, showOtherNodeActionMenu } from "./node_picker_bridge.js?v=20261218u";

export class ModelsView {
  constructor(panel, subId) {
    this.panel = panel;
    this.subId = subId;
    this.el = div("buchi-bf-view");
    this._q = "";
    this._type = "";        // 一级类型目录，"" = 全部
    this._sub = "";         // 子目录
    this._filter = "all";   // all | noted | unnoted
    this._sort = "name";    // name | size | mtime
    this._data = null;
    this._loading = false;
    this._grid = null;
    this._dups = null;
    this._sel = [];  // 右侧悬浮窗：最多 3 项（A / B / C）
    this._rootDir = "diffusion_models"; // 模型库仅接入 diffusion_models
    this._dir = localStorage.getItem("buchi_mgr_models_last_dir") || this._rootDir;  // 自动记住上次浏览的文件夹
    this._allDirs = []; // 包含空目录的本地子目录列表
    this._insp = null;
    this._viewMode = localStorage.getItem("buchi_mgr_models_view") || "card";
    this._flat = localStorage.getItem("buchi_mgr_models_flat") === "1";
    this._updates = {};
    this._checked = [];
    this._filterNodeId = null;
    this._onSync = (ev) => {
      const det = ev?.detail || {};
      if (det.kind && det.kind !== "model") return;
      if (det.scope === "order") this._renderCards();
      else if (det.scope === "cover" || det.scope === "meta" || det.scope === "fs") this._load();
    };
    window.addEventListener("buchi:data-changed", this._onSync);
    this._render();
  }

  onEnter() {
    if (!this._data || !this.el.childElementCount) this._render();
    else if (this.subId === "models_clean") this._clearSubBar();
    else this._mountSubBarTools();
  }

  _render() {
    this.el.innerHTML = "";
    this._grid = null;
    this._aside = null;
    if (this.subId === "models_clean") this._renderClean();
    else this._renderList();
  }

  // ---------- 二级栏右侧：搜索 + 节点筛选 + 平铺 + 新建 ----------
  _mountSubBarTools() {
    if (!this.el || !this.el.classList.contains("active")) return;
    const host = this.panel && this.panel.subBarRight;
    if (!host) return;
    if (this.subId === "models_clean") return;
    host.innerHTML = "";
    host.style.gap = "6px";

    const search = el("input", "buchi-bf-input");
    search.placeholder = "搜索模型 / 目录 / 备注...";
    search.value = this._q;
    search.style.cssText = "width:185px;height:28px;padding:3px 9px;font-size:12.5px;flex:0 0 auto;";
    search.oninput = () => { this._q = search.value.trim().toLowerCase(); this._renderCards(); };
    const topHost = this.panel && this.panel.topbarRight;
    if (topHost) {
      topHost.innerHTML = "";
      topHost.appendChild(search);
    } else {
      host.appendChild(search);
    }

    const legend = createNodeColorLegend("model", {
      filterNodeId: this._filterNodeId,
      onToggleFilter: (entry) => {
        this._filterNodeId = (this._filterNodeId === entry.id) ? null : entry.id;
        this._mountSubBarTools();
        this._renderCards();
      },
    });
    if (legend) host.appendChild(legend);

    const flatBtn = btn("buchi-bf-btn sm", this._flat ? "📁 文件夹" : "⊞ 平铺");
    flatBtn.title = this._flat ? "切换回文件夹分组视图" : "按文件夹顺序平铺展示所有模型";
    flatBtn.style.cssText = `height:28px;padding:0 10px;font-size:12.5px;flex:0 0 auto;${this._flat ? "border-color:var(--bf-accent);color:var(--bf-accent);" : ""}`;
    flatBtn.onclick = () => {
      this._flat = !this._flat;
      try { localStorage.setItem("buchi_mgr_models_flat", this._flat ? "1" : "0"); } catch {}
      this._mountSubBarTools();
      this._renderCards();
    };

    const mkBtn = btn("buchi-bf-btn sm", "📁 新建");
    mkBtn.title = "在当前目录下新建文件夹";
    mkBtn.style.cssText = "height:28px;padding:0 10px;font-size:12.5px;flex:0 0 auto;";
    mkBtn.onclick = () => fsMkdir("model", this._dir, () => this._load());

    host.append(flatBtn, mkBtn);
  }

  _clearSubBar() {
    if (!this.el || !this.el.classList.contains("active")) return;
    const host = this.panel && this.panel.subBarRight;
    if (host) host.innerHTML = "";
    const topHost = this.panel && this.panel.topbarRight;
    if (topHost) topHost.innerHTML = "";
  }

  // ---------- 数据 ----------
  async _load(force = false) {
    if (this._loading) return;
    this._loading = true;
    const SNAP_KEY = "buchi_snap_models_v1";
    let hadSnap = !!this._data;
    if (!this._data) {
      try {
        const raw = localStorage.getItem(SNAP_KEY);
        if (raw) {
          const snap = JSON.parse(raw);
          if (snap && snap.data && Array.isArray(snap.data.models)) {
            this._data = snap.data;
            if (Array.isArray(snap.dirs)) this._allDirs = snap.dirs;
            hadSnap = true;
            this._render();
          }
        }
      } catch (_) {}
    }
    try {
      const [resp, dirs] = await Promise.all([
        fetch("/buchi_mgr/models/list" + (force ? "?force=1" : "")),
        fsListDirs("model"),
      ]);
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || "接口返回失败");
      this._data = data;
      this._allDirs = dirs;
      try { localStorage.setItem(SNAP_KEY, JSON.stringify({ data, dirs, ts: Date.now() })); } catch (_) {}
      if (data.notesError) toast(`模型资料读取异常：${data.notesError}`, "error");
      fetch("/h3_picker/civitai_updates_cache", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "model", items: (data.models || []).map((x) => x.rel) }),
      }).then((r) => r.json()).then((u) => {
        if (u && u.updates) { this._updates = u.updates; this._renderCards(); }
      }).catch(() => {});
    } catch (e) {
      if (!hadSnap) {
        this._data = null;
        toast(`读取模型列表失败：${e.message || e}`, "error");
      }
    } finally {
      this._loading = false;
      this._render();
    }
  }

  // ---------- 列表 ----------
  _renderList() {
    const d = this._data;
    const stickyBar = div("buchi-bf-sticky-bar");
    stickyBar.style.cssText = "position:sticky;top:0;z-index:20;background:var(--bf-bg, #13161f);margin:0 0 4px;padding:2px 0 4px;border-bottom:1px solid rgba(255,255,255,0.06);";
    this.el.appendChild(stickyBar);

    this._mountSubBarTools();

    if (!d) {
      const tip = div("buchi-bf-card");
      tip.textContent = this._loading ? "正在扫描模型目录…" : "点击「↻ 刷新」扫描本地模型目录。";
      this.el.appendChild(tip);
      if (!this._loading) this._load();
      return;
    }

    // 文件夹路径面包屑
    this._crumb = div("buchi-bf-dir-crumb");
    this._crumb.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:2px 0;font-size:12px;color:#9aa3b5;";
    stickyBar.appendChild(this._crumb);

    const main = div("buchi-bf-split-main");
    const grid = div("buchi-bf-mgr-grid");
    grid.classList.toggle("is-list", this._viewMode === "list");
    main.appendChild(grid);
    this._grid = grid;
    this._aside = null;
    this._renderCards();
    this._renderInspector();

    this.el.appendChild(main);
  }

  _filtered() {
    const q = this._q;
    let list = (this._data?.models || []).filter(m => {
      if (this._filter === "noted" && !m.hasNotes) return false;
      if (this._filter === "unnoted" && m.hasNotes) return false;
      if (!q) return true;
      return [m.name, m.rel, m.subdir, m.notes, m.usage, m.recommendedParams]
        .some(v => (v || "").toLowerCase().includes(q));
    });
    const cmp = {
      name: (a, b) => a.rel.localeCompare(b.rel),
      size: (a, b) => b.size - a.size,
      mtime: (a, b) => (b.mtime || "").localeCompare(a.mtime || ""),
    }[this._sort] || ((a, b) => 0);
    return list.sort(cmp);
  }

  _renderCrumb(isSearch) {
    if (!this._crumb) return;
    this._crumb.innerHTML = "";
    this._crumb.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:2px 0;font-size:12px;color:#9aa3b5;";
    const left = div("");
    left.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;";
    if (isSearch) {
      left.textContent = `🔍 全局搜索结果（关键词：${this._q}）`;
    } else {
      const allItems = this._data?.models || [];
      const countIn = (dirPrefix) => {
        const p = dirPrefix.replace(/\\/g, "/") + "/";
        return allItems.filter((it) => String(it.rel || "").replace(/\\/g, "/").startsWith(p)).length;
      };
      const relCur = this._dir.startsWith(this._rootDir + "/")
        ? this._dir.slice(this._rootDir.length + 1)
        : "";
      const parts = relCur ? relCur.split("/").filter(Boolean) : [];
      if (parts.length) {
        const back = btn("buchi-bf-btn sm", "← 上一级");
        back.style.cssText = "height:24px;padding:0 8px;font-size:12px;font-weight:500;";
        back.onclick = () => {
          const next = parts.slice(0, -1).join("/");
          this._dir = next ? `${this._rootDir}/${next}` : this._rootDir;
          this._renderCards();
        };
        left.appendChild(back);
      }
      const rootBtn = btn("buchi-bf-btn sm", `📁 diffusion_models（${countIn(this._rootDir)}）`);
      rootBtn.style.cssText = `height:24px;padding:0 8px;font-size:12px;font-weight:500;${!parts.length ? "border-color:var(--bf-accent);color:var(--bf-accent);" : ""}`;
      rootBtn.onclick = () => { if (this._dir !== this._rootDir) { this._dir = this._rootDir; this._renderCards(); } };
      left.appendChild(rootBtn);
      parts.forEach((seg, i) => {
        left.appendChild(el("span", "", "/"));
        const target = `${this._rootDir}/${parts.slice(0, i + 1).join("/")}`;
        const b = btn("buchi-bf-btn sm", `${seg}（${countIn(target)}）`);
        b.style.cssText = `height:24px;padding:0 8px;font-size:12px;font-weight:500;${i === parts.length - 1 ? "border-color:var(--bf-accent);color:var(--bf-accent);" : ""}`;
        b.onclick = () => { if (this._dir !== target) { this._dir = target; this._renderCards(); } };
        left.appendChild(b);
      });
    }
    this._crumb.append(left);
  }

  _splitDir(allItems) {
    const prefix = this._dir ? `${this._dir}/` : "";
    const folderMap = new Map();
    const files = [];
    // 先把后端扫描到的目录（含空目录）纳入
    for (const d of (this._allDirs || [])) {
      const rel = String(d || "").replace(/\\/g, "/");
      if (prefix && !rel.startsWith(prefix)) continue;
      const rest = prefix ? rel.slice(prefix.length) : rel;
      if (!rest) continue;
      const slash = rest.indexOf("/");
      const name = slash >= 0 ? rest.slice(0, slash) : rest;
      const path = prefix + name;
      if (!folderMap.has(name)) {
        folderMap.set(name, { name, path, count: 0, coverUrl: "" });
      }
    }
    for (const item of allItems) {
      const rel = String(item.rel || "").replace(/\\/g, "/");
      if (prefix && !rel.startsWith(prefix)) continue;
      const rest = prefix ? rel.slice(prefix.length) : rel;
      const slash = rest.indexOf("/");
      if (slash >= 0) {
        const name = rest.slice(0, slash);
        const path = prefix + name;
        let f = folderMap.get(name);
        if (!f) {
          f = { name, path, count: 0, coverUrl: "" };
          folderMap.set(name, f);
        }
        f.count++;
        if (!f.coverUrl && item.hasCover) {
          f.coverUrl = `/buchi_mgr/models/cover?rel=${encodeURIComponent(item.rel)}&w=360`;
        }
      } else {
        files.push(item);
      }
    }
    const folders = Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    return { folders, files };
  }

  _renderModelsTable(folders, list, host) {
    if (!this._tblSort) this._tblSort = { key: "name", asc: true };
    const { key, asc } = this._tblSort;
    const sorted = list.slice().sort((a, b) => {
      let d = 0;
      if (key === "size") d = (Number(a.size) || 0) - (Number(b.size) || 0);
      else if (key === "mtime") d = String(a.mtime || "").localeCompare(String(b.mtime || ""));
      else if (key === "arch") d = String(a.arch || a.category || "").localeCompare(String(b.arch || b.category || ""));
      else d = String(a.name || "").localeCompare(String(b.name || ""));
      return asc ? d : -d;
    });

    const wrap = div("");
    wrap.style.cssText = "width:100%;border:1px solid rgba(148,163,184,0.16);border-radius:10px;overflow:hidden;background:rgba(15,23,42,0.45);";
    const cols = "minmax(220px,2fr) 96px 82px 108px minmax(140px,1.4fr)";
    const hdr = div("");
    hdr.style.cssText = `display:grid;grid-template-columns:${cols};align-items:center;gap:8px;padding:8px 12px;background:rgba(30,41,59,0.75);border-bottom:1px solid rgba(148,163,184,0.16);font-size:12.5px;font-weight:700;color:#cbd5e1;user-select:none;`;
    const mkTh = (k, label, align = "left") => {
      const th = document.createElement("div");
      const active = key === k;
      th.style.cssText = `cursor:pointer;text-align:${align};color:${active ? "#a5b4fc" : "#cbd5e1"};white-space:nowrap;`;
      th.textContent = `${label} ${active ? (asc ? "▲" : "▼") : "⇅"}`;
      th.onclick = () => {
        if (this._tblSort.key === k) this._tblSort.asc = !this._tblSort.asc;
        else this._tblSort = { key: k, asc: k === "name" };
        this._renderCards();
      };
      return th;
    };
    const noteTh = document.createElement("div");
    noteTh.textContent = "备注";
    hdr.append(mkTh("name", "模型名称"), mkTh("arch", "架构 / 类型", "center"), mkTh("size", "大小", "right"), mkTh("mtime", "修改时间", "right"), noteTh);
    wrap.appendChild(hdr);

    for (const f of folders) {
      const row = div("");
      row.style.cssText = `display:grid;grid-template-columns:${cols};align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid rgba(148,163,184,0.09);font-size:13px;cursor:pointer;background:rgba(30,41,59,0.28);`;
      row.onclick = () => { this._dir = f.path; this._renderCards(); };
      row.innerHTML = `<div style="font-weight:700;color:#fbbf24;">📁 ${f.name}</div><div style="text-align:center;color:#94a3b8;font-size:12px;">文件夹</div><div style="text-align:right;color:#94a3b8;">${f.count} 项</div><div style="text-align:right;color:#64748b;">-</div><div style="color:#64748b;">点击进入</div>`;
      wrap.appendChild(row);
    }

    const fmtSize = (b) => {
      const n = Number(b) || 0;
      if (!n) return "-";
      return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)}G` : `${(n / 1024 ** 2).toFixed(0)}M`;
    };
    for (const item of sorted) {
      const row = div("");
      const isSel = this._sel.some(x => x.rel === item.rel);
      row.style.cssText = `display:grid;grid-template-columns:${cols};align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid rgba(148,163,184,0.09);font-size:13px;cursor:pointer;background:${isSel ? "rgba(99,102,241,0.16)" : "transparent"};`;
      row.onmouseenter = () => { if (!isSel) row.style.background = "rgba(255,255,255,0.04)"; };
      row.onmouseleave = () => { row.style.background = isSel ? "rgba(99,102,241,0.16)" : "transparent"; };
      row.onclick = () => {
        this._sel = isSel ? [] : [item];
        this._renderCards();
        this._renderInspector();
      };
      const coverUrl = `/buchi_mgr/models/cover?rel=${encodeURIComponent(item.rel)}&w=360`;
      const mtimeShort = String(item.mtime || "").slice(2, 16) || "-";
      row.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;min-width:0;"><img src="${coverUrl}" loading="lazy" onerror="this.style.display='none'" style="width:32px;height:32px;border-radius:6px;object-fit:cover;flex:0 0 32px;background:#111;" /><span style="font-weight:600;color:#f1f5f9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${item.name || ""}">${item.name || ""}</span></div>
        <div style="text-align:center;"><span style="font-size:11.5px;padding:1px 6px;border-radius:4px;background:rgba(59,130,246,0.18);color:#93c5fd;">${item.arch || item.category || "-"}</span></div>
        <div style="text-align:right;color:#cbd5e1;font-size:12.5px;">${item.sizeText || fmtSize(item.size)}</div>
        <div style="text-align:right;color:#94a3b8;font-size:12px;">${mtimeShort}</div>
        <div style="color:#cbd5e1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${item.notes || ""}">${item.notes || "-"}</div>
      `;
      wrap.appendChild(row);
    }
    host.appendChild(wrap);
  }

  _renderCards() {
    try {
      const parts = String(this._dir || this._rootDir).split("/").filter(Boolean);
      const topDir = parts.length >= 2 ? parts.slice(0, 2).join("/") : (parts[0] || this._rootDir);
      localStorage.setItem("buchi_mgr_models_last_dir", topDir);
    } catch (_) {}
    if (!this._grid || !this._data) return;
    const grid = this._grid;
    grid.innerHTML = "";
    // 刷新后把选中的旧对象换成最新列表里的同名项，避免右窗显示过期数据
    const find = (rel) => (this._data?.models || []).find(x => x.rel === rel) || null;
    this._sel = this._sel.map(x => find(x.rel)).filter(Boolean);
    const all = this._filtered();
    const isSearch = !!this._q;
    this._renderCrumb(isSearch);

    let folders = [];
    let list = all;
    if (!isSearch) {
      const sp = this._splitDir(all);
      const orderedFolders = applyManualOrder("models_folder", sp.folders, (f) => f.path);
      if (this._flat) {
        const prefix = this._dir ? `${this._dir}/` : "";
        const inScope = all.filter((item) => {
          const rel = String(item.rel || "").replace(/\\/g, "/");
          return !prefix || rel.startsWith(prefix);
        });
        const folderRank = new Map();
        orderedFolders.forEach((f, idx) => folderRank.set(f.name, idx));
        const groups = new Map();
        for (const item of inScope) {
          const rel = String(item.rel || "").replace(/\\/g, "/");
          const rest = prefix ? rel.slice(prefix.length) : rel;
          const slash = rest.lastIndexOf("/");
          const dirKey = slash >= 0 ? rest.slice(0, slash) : "";
          if (!groups.has(dirKey)) groups.set(dirKey, []);
          groups.get(dirKey).push(item);
        }
        const sortedDirKeys = Array.from(groups.keys()).sort((a, b) => {
          if (a === "" && b !== "") return -1;
          if (a !== "" && b === "") return 1;
          const topA = a.split("/")[0];
          const topB = b.split("/")[0];
          const rA = folderRank.has(topA) ? folderRank.get(topA) : 999999;
          const rB = folderRank.has(topB) ? folderRank.get(topB) : 999999;
          if (rA !== rB) return rA - rB;
          return a.localeCompare(b);
        });
        folders = [];
        list = [];
        for (const dk of sortedDirKeys) {
          list.push(...applyManualOrder("models_file", groups.get(dk), (m) => m.rel));
        }
      } else {
        folders = orderedFolders;
        list = applyManualOrder("models_file", sp.files, (m) => m.rel);
      }
    } else {
      list = applyManualOrder("models_file", list, (m) => m.rel);
    }

    const colorMap = getGraphNodeColorMap("model");
    const activePickNode = getPickContext("model")?.node || null;
    const filterEntry = this._filterNodeId != null
      ? colorMap.entries.find((e) => Number(e.id) === Number(this._filterNodeId))
      : null;
    const targetEntry = filterEntry
      || (activePickNode ? colorMap.entries.find((e) => e.node === activePickNode) : null)
      || colorMap.entries[0]
      || null;

    if (filterEntry) {
      folders = [];
      const matched = [];
      for (const item of all) {
        const hit = lookupGraphItemSlot({ entries: [filterEntry] }, item.rel, item.stem, filterEntry.node);
        if (hit) matched.push({ item, slot: hit.slot });
      }
      matched.sort((a, b) => a.slot - b.slot);
      list = matched.map((x) => x.item);
    }

    if (!folders.length && !list.length) {
      const empty = div("buchi-bf-card", isSearch ? "当前条件下没有模型文件。" : "当前文件夹为空。");
      empty.style.gridColumn = "1 / -1";
      grid.appendChild(empty);
      return;
    }
    if (this._viewMode === "list") {
      this._renderModelsTable(folders, list, grid);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const f of folders) {
      const card = div("buchi-bf-mgr-card");
      card.style.cssText = "cursor:pointer;position:relative;";
      card.innerHTML = `
        <div class="buchi-bf-mgr-cover tall" style="background:linear-gradient(135deg,#252b3b,#151923);position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;box-sizing:border-box;">
          ${f.coverUrl ? `<img src="${f.coverUrl}" loading="lazy" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.32;filter:blur(1px);" />` : ""}
          <div style="position:relative;z-index:1;font-size:44px;line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,.5));">📁</div>
          <div title="${f.path}" style="position:relative;z-index:2;max-width:94%;padding:5px 12px;border-radius:8px;background:rgba(10,14,24,0.65);color:#ffffff;font-size:22px;font-weight:800;line-height:1.25;text-align:center;word-break:break-word;text-shadow:0 2px 8px rgba(0,0,0,0.85);">${f.name}</div>
          <span class="buchi-bf-mgr-badge" style="position:relative;z-index:2;font-size:13px;padding:2px 10px;background:rgba(15,23,42,0.78);border:1px solid rgba(255,255,255,0.16);">${f.count} 个</span>
        </div>
      `;
      const ops = div("");
      ops.style.cssText = "position:absolute;right:8px;bottom:8px;z-index:3;display:flex;gap:6px;";
      const mkOp = (txt, title, fn) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = txt; b.title = title;
        b.style.cssText = "width:30px;height:30px;border-radius:7px;border:1px solid rgba(255,255,255,0.22);background:rgba(0,0,0,0.62);color:#e5e7eb;font-size:15px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;";
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        return b;
      };
      ops.append(
        mkOp("✎", "重命名文件夹", () => fsRename("model", f.path, f.name, true, () => this._load())),
        mkOp("🗑", "删除文件夹（移入回收站）", () => fsDelete("model", f.path, f.name, true, () => this._load()))
      );
      card.appendChild(ops);
      card.appendChild(createOrderBadge("models_folder", f.path, () => this._renderCards()));
      card.addEventListener("click", () => { this._dir = f.path; saveWfDir(null, "model", this._dir); this._renderCards(); });
      frag.appendChild(card);
    }
    for (const m of list) {
      const card = div("buchi-bf-mgr-card");
      card.style.position = "relative";
      card.dataset.id = m.rel;
      card.draggable = true;
      card.title = "可拖动到画布「智能模型加载」节点中直接添加";
      card.addEventListener("dragstart", (e) => {
        try {
          e.dataTransfer.setData("application/x-buchi-asset", JSON.stringify({
            kind: "model",
            rel: m.rel || "",
            name: m.name || m.stem || "",
            type: m.type || "",
          }));
          e.dataTransfer.effectAllowed = "copy";
        } catch (_) {}
      });
      const noteTxt = (m.notes || m.usage || "").replace(/"/g, "&quot;");
      const coverImg = m.hasCover
        ? `<img src="/buchi_mgr/models/cover?rel=${encodeURIComponent(m.rel)}&v=${getCoverVer()}&w=360" loading="lazy" decoding="async" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;" />`
        : "";
      card.innerHTML = `
        <div class="buchi-bf-mgr-cover tall" style="background:#0b0d14;position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;">
          ${coverImg}
          <div class="buchi-bf-mgr-badges" style="position:absolute;left:36px;top:8px;z-index:3;display:flex;gap:4px;">
            <span class="buchi-bf-mgr-badge">${m.sizeText}</span>
          </div>
        </div>
        <div class="buchi-bf-mgr-body" style="padding:8px 10px 10px;display:flex;flex-direction:column;gap:4px;">
          <div class="buchi-bf-mgr-name" title="${m.rel}" style="white-space:normal;word-break:break-all;line-height:1.35;">${m.stem}</div>
          <div class="buchi-bf-mgr-note" title="${noteTxt}" style="white-space:normal;word-break:break-word;line-height:1.35;">${m.notes || m.usage || "（暂无备注）"}</div>
        </div>
      `;
      // 左上角常驻勾选框：点击立即加入/移除节点；在其他节点中时弹出移入/同时加入/移除菜单
      const hit = lookupGraphItemSlot(colorMap, m.rel, m.stem, targetEntry?.node || activePickNode);
      const chkBtn = document.createElement("button");
      chkBtn.type = "button";
      chkBtn.className = "buchi-bf-pick-chk";
      chkBtn.textContent = hit ? String(hit.slot) : "";
      chkBtn.title = hit
        ? `已在「${hit.title}」第 ${hit.slot} 位（点击可移除或切换节点）`
        : `点击立即加入${targetEntry ? `「${targetEntry.title}」` : "智能模型节点"}`;
      chkBtn.style.cssText = [
        "position:absolute", "left:8px", "top:8px", "z-index:6",
        "width:22px", "height:22px", "padding:0", "border-radius:5px",
        "display:inline-flex", "align-items:center", "justify-content:center",
        "font-size:12px", "font-weight:800", "cursor:pointer",
        hit
          ? `background:${hit.color.bg};color:#fff;border:1.5px solid ${hit.color.border};box-shadow:0 2px 8px ${hit.color.glow};`
          : "background:rgba(15,23,42,0.65);color:#fff;border:1.5px solid rgba(255,255,255,0.65);",
      ].join(";");
      chkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.shiftKey && this._lastPickAnchor) {
          const anchorIdx = list.findIndex((x) => x.rel === this._lastPickAnchor);
          const curIdx = list.findIndex((x) => x.rel === m.rel);
          if (anchorIdx >= 0 && curIdx >= 0) {
            const from = Math.min(anchorIdx, curIdx);
            const to = Math.max(anchorIdx, curIdx);
            const toAdd = [];
            let skippedOther = 0;
            for (let i = from; i <= to; i++) {
              const it = list[i];
              const h = lookupGraphItemSlot(colorMap, it.rel, it.stem, targetEntry?.node || activePickNode);
              if (!h) toAdd.push(it);
              else if (!targetEntry || h.node !== targetEntry.node) skippedOther++;
            }
            if (toAdd.length) addItemsToGraphNode("model", targetEntry?.node || null, toAdd);
            if (skippedOther > 0) {
              toast(`已批量加入 ${toAdd.length} 个，跳过 ${skippedOther} 个已在其他节点选用`, "info");
            }
            this._lastPickAnchor = m.rel;
            this._renderCards();
            return;
          }
        }
        this._lastPickAnchor = m.rel;
        if (!hit) {
          addItemsToGraphNode("model", targetEntry?.node || null, [m]);
          this._renderCards();
        } else if (targetEntry && hit.node === targetEntry.node) {
          removeItemFromGraphNode("model", hit.node, hit.slot);
          this._renderCards();
        } else {
          showOtherNodeActionMenu({
            anchorEl: chkBtn,
            kind: "model",
            item: m,
            hit,
            targetEntry,
            onDone: () => this._renderCards(),
          });
        }
      });
      card.appendChild(chkBtn);

      const cmp = document.createElement("button");
      cmp.type = "button";
      cmp.className = "buchi-bf-cmp";
      cmp.textContent = "+ 对比";
      cmp.title = "加入右侧对比位（可与主位并排比较）";
      cmp.addEventListener("click", (e) => { e.stopPropagation(); this._toggleCompare(m); });
      card.appendChild(cmp);

      // 仅当存在实际 Civitai 链接时才显示「C站」按钮
      const coverBox = card.querySelector(".buchi-bf-mgr-cover");
      if (m.civitaiUrl && String(m.civitaiUrl).trim()) {
        const civBtn = document.createElement("button");
        civBtn.type = "button";
        civBtn.textContent = "C站";
        civBtn.title = `打开 Civitai 主页\n${m.civitaiUrl}`;
        civBtn.style.cssText = "position:absolute;left:6px;bottom:6px;z-index:4;padding:2px 7px;border-radius:6px;border:1px solid rgba(99,102,241,0.75);background:linear-gradient(135deg,rgba(59,130,246,0.92),rgba(99,102,241,0.92));color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;line-height:1.4;box-shadow:0 2px 6px rgba(0,0,0,0.45);";
        civBtn.addEventListener("click", (e) => { e.stopPropagation(); window.open(m.civitaiUrl, "_blank", "noopener"); });
        (coverBox || card).appendChild(civBtn);
      }
      const upd = (this._updates || {})[m.rel];
      if (upd && upd.has_update) {
        const uBtn = document.createElement("button");
        uBtn.type = "button";
        uBtn.textContent = "有更新";
        uBtn.title = `C站有新版本：${upd.latest_name || "新版"}${upd.latest_date ? " · " + upd.latest_date : ""}（点击打开）`;
        uBtn.style.cssText = "position:absolute;left:8px;top:34px;z-index:4;padding:2px 7px;border-radius:6px;border:1px solid rgba(251,146,60,0.85);background:linear-gradient(135deg,rgba(249,115,22,0.95),rgba(234,88,12,0.95));color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;line-height:1.4;box-shadow:0 2px 6px rgba(0,0,0,0.45);";
        uBtn.addEventListener("click", (e) => { e.stopPropagation(); if (upd.latest_url) window.open(upd.latest_url, "_blank", "noopener"); });
        card.appendChild(uBtn);
      }

      const ops = div("");
      ops.style.cssText = "position:absolute;right:6px;bottom:6px;z-index:4;display:flex;gap:5px;";
      const mkOp = (txt, title, fn) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = txt; b.title = title;
        b.style.cssText = "width:28px;height:28px;border-radius:6px;border:1px solid rgba(255,255,255,0.28);background:rgba(15,23,42,0.78);color:#e5e7eb;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;";
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        return b;
      };
      const stem = (m.name || "").replace(/\.[^.]+$/, "");
      ops.append(
        mkOp("✎", "编辑个人资料", () => this._openEditor(m)),
        mkOp("Aa", "重命名本地文件", () => fsRename("model", m.rel, stem, false, () => this._load())),
        mkOp("⇄", "移动到其他文件夹", () => fsMove("model", m.rel, m.name, () => this._load())),
        mkOp("🗑", "删除本地文件（移入回收站）", () => fsDelete("model", m.rel, m.name, false, () => this._load()))
      );
      (coverBox || card).appendChild(ops);
      card.appendChild(createOrderBadge("models_file", m.rel, () => this._renderCards()));
      card.onclick = () => this._pickMain(m);
      frag.appendChild(card);
    }
    grid.appendChild(frag);
    this._syncCardState();
    this._renderPickBar();
  }

  _renderPickBar() {
    const all = this._data?.models || [];
    const checkedItems = this._checked.map((rel) => all.find((x) => x.rel === rel)).filter(Boolean);
    renderPickActionBar({
      host: this.el,
      kind: "model",
      checkedItems,
      onClear: () => {
        this._checked = [];
        this._renderCards();
      },
    });
  }

  openForNodePicker(opts = {}) {
    setPickContext("model", opts);
    this._checked = [];
    const saved = loadWfDir(opts.wfKey, "model");
    if (saved && saved.startsWith(this._rootDir)) {
      this._dir = saved;
    } else if (opts.currentValue && opts.currentValue !== "None") {
      const norm = String(opts.currentValue).replace(/\\/g, "/");
      const full = norm.startsWith(this._rootDir + "/") ? norm : `${this._rootDir}/${norm}`;
      const slash = full.lastIndexOf("/");
      if (slash > 0) this._dir = full.slice(0, slash);
    }
    if (this._data) this._renderCards();
    else this._load();
  }

  // ---------- 右侧详情 / 对比栏 ----------
  _syncCardState() {
    if (!this._grid) return;
    const ids = this._sel.map(x => x.rel);
    const aId = ids[0];
    const cmpIds = new Set(ids.slice(1));
    for (const card of this._grid.querySelectorAll(".buchi-bf-mgr-card")) {
      const id = card.dataset.id;
      card.classList.toggle("is-sel", !!aId && id === aId);
      card.classList.toggle("is-cmp", cmpIds.has(id));
      const cmp = card.querySelector(".buchi-bf-cmp");
      if (cmp) {
        const on = cmpIds.has(id);
        cmp.classList.toggle("on", on);
        cmp.textContent = on ? "✓ 对比" : "+ 对比";
      }
    }
  }

  _pickMain(m) {
    const idx = this._sel.findIndex(x => x.rel === m.rel);
    if (idx >= 0) {
      this._sel.splice(idx, 1);
    } else if (this._sel.length === 0) {
      this._sel.push(m);
    } else {
      this._sel[0] = m;
    }
    this._syncCardState();
    this._renderInspector();
  }

  _toggleCompare(m) {
    const idx = this._sel.findIndex(x => x.rel === m.rel);
    if (idx === 0) {
      toast("它已在主位 A，右窗已经有它了", "info");
      return;
    }
    if (idx > 0) {
      this._sel.splice(idx, 1);
    } else if (this._sel.length >= 2) {
      this._sel[1] = m;
    } else {
      this._sel.push(m);
    }
    this._syncCardState();
    this._renderInspector();
  }

  _renderInspector() {
    this._bindNavKeys();
    import("./detail.js?v=20261218m").then(({ syncFloatingInspector }) => {
      syncFloatingInspector({
        kind: "model",
        items: this._sel,
        getId: (x) => x?.rel || x?.id || "",
        onEdit: (x) => this._openEditor(x),
        onSaved: () => this.refresh?.(),
        onRemove: (idx) => {
          this._sel.splice(idx, 1);
          this._syncCardState();
          this._renderInspector();
        },
        onEsc: () => {
          this._sel = [];
          this._syncCardState();
          this._unbindNavKeys();
        },
      });
    });
  }

  _unbindNavKeys() {
    if (this._navKeyHandler) {
      window.removeEventListener("keydown", this._navKeyHandler, true);
      this._navKeyHandler = null;
    }
  }

  _bindNavKeys() {
    this._unbindNavKeys();
    if (!this._sel || !this._sel.length) return;
    this._navKeyHandler = (e) => {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (!this.el || !this.el.isConnected || !this._sel?.length) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      const cards = Array.from(this.el.querySelectorAll(".buchi-bf-mgr-card[data-id]"));
      if (!cards.length) return;
      const curId = this._sel[this._sel.length - 1]?.rel || this._sel[this._sel.length - 1]?.id || "";
      const curIdx = cards.findIndex((c) => c.dataset.id === curId);
      if (curIdx < 0) return;
      const grid = this.el.querySelector(".buchi-bf-mgr-grid");
      const tpl = grid ? (window.getComputedStyle(grid).gridTemplateColumns || "") : "";
      const cols = Math.max(1, tpl.split(/\s+/).filter((s) => s && s !== "none").length);
      let nextIdx = curIdx;
      if (e.key === "ArrowRight") nextIdx = curIdx + 1;
      else if (e.key === "ArrowLeft") nextIdx = curIdx - 1;
      else if (e.key === "ArrowDown") {
        const nr = (Math.floor(curIdx / cols) + 1) * cols;
        nextIdx = nr < cards.length ? nr : (curIdx < cards.length - 1 ? cards.length - 1 : -1);
      } else if (e.key === "ArrowUp") {
        const cr = Math.floor(curIdx / cols);
        nextIdx = cr > 0 ? (cr - 1) * cols : (curIdx > 0 ? 0 : -1);
      }
      e.preventDefault();
      e.stopPropagation();
      if (nextIdx < 0 || nextIdx >= cards.length) {
        toast(e.key === "ArrowLeft" || e.key === "ArrowUp" ? "已经是第一个了" : "已经是最后一个了", "info");
        return;
      }
      const nextCard = cards[nextIdx];
      const nextId = nextCard.dataset.id;
      const nextItem = (this._items || []).find((x) => x && (x.rel === nextId || x.id === nextId));
      if (!nextItem) return;
      this._sel = [nextItem];
      this._syncCardState();
      nextCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
      this._renderInspector();
    };
    window.addEventListener("keydown", this._navKeyHandler, true);
  }


  // 详情大弹窗（封面 + 作者介绍 + 详细信息），按需懒加载 detail.js
  _openDetail(m) {
    import("./detail.js").then(({ openItemDetail }) => {
      openItemDetail({
        kind: "model",
        id: m.rel || m.id,
        fallback: m,
        onEdit: (item) => this._openEditor(item || m),
        onSaved: () => this.refresh?.(),
      });
    }).catch((e) => toast(`详情组件加载失败：${e.message || e}`, "error"));
  }

  // ---------- 编辑弹层（只写用户字段） ----------
  _openEditor(m) {
    const mask = document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;z-index:2200;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;";
    const box = document.createElement("div");
    box.style.cssText = "width:min(560px,92vw);max-height:86vh;overflow:auto;background:#171a22;border:1px solid #2c313d;border-radius:12px;padding:16px;color:#e5e7eb;font-size:13px;box-shadow:0 18px 48px rgba(0,0,0,0.6);";

    const title = el("div", "", `编辑资料 · ${m.stem}`);
    title.style.cssText = "font-weight:650;font-size:14px;margin-bottom:4px;";
    const sub = el("div", "", m.rel);
    sub.style.cssText = "font-size:11.5px;color:#8b93a7;margin-bottom:6px;word-break:break-all;";
    const meta = el("div", "", `${m.ext.replace(".", "").toUpperCase()} · ${m.sizeText} · ${m.mtime}`);
    meta.style.cssText = "font-size:11.5px;color:#8b93a7;margin-bottom:12px;";

    const mk = (label, value, rows) => {
      const wrap = div("");
      wrap.style.cssText = "margin-bottom:10px;";
      const lb = el("div", "", label);
      lb.style.cssText = "font-size:12px;color:#94a3b8;margin-bottom:4px;";
      const ta = document.createElement("textarea");
      ta.value = value || "";
      ta.rows = rows || 2;
      ta.style.cssText = "width:100%;box-sizing:border-box;background:#0f1218;border:1px solid #2c313d;border-radius:8px;padding:7px 9px;color:#e5e7eb;font-size:12.5px;font-family:inherit;resize:vertical;outline:none;";
      wrap.append(lb, ta);
      return { wrap, ta };
    };
    const fNotes = mk("个人备注", m.notes, 3);
    const fUsage = mk("使用说明", m.usage, 2);
    const fParams = mk("推荐参数（采样器 / 步数 / CFG / 分辨率等，自由填写）", m.recommendedParams, 2);

    const tip = el("div", "", "只保存手写字段；写入前自动备份 model_notes.json。"
      + "该文档与主插件「H3 大模型」共用（备注按文件名匹配），保存后节点里的备注框也会同步；模型文件本身始终只读。");
    tip.style.cssText = "font-size:11.5px;color:#8b93a7;margin:2px 0 12px;";

    const row = div("");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = btn("buchi-bf-btn", "取消");
    cancel.onclick = () => mask.remove();
    const save = btn("buchi-bf-btn primary", "保存");
    save.onclick = async () => {
      save.disabled = true;
      const ok = await this._saveMeta(m.rel, {
        notes: fNotes.ta.value,
        usage: fUsage.ta.value,
        recommended_params: fParams.ta.value,
      });
      save.disabled = false;
      if (ok) { mask.remove(); await this._load(); }
    };
    row.append(cancel, save);
    box.append(title, sub, meta, fNotes.wrap, fUsage.wrap, fParams.wrap, tip, row);
    mask.appendChild(box);
    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    fNotes.ta.focus();
  }

  async _saveMeta(id, fields) {
    try {
      const resp = await fetch("/buchi_mgr/models/meta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, fields }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      toast("已保存", "success");
      return true;
    } catch (e) {
      toast(`保存失败：${e.message || e}`, "error");
      return false;
    }
  }

  // ---------- 重复与清理（与 LoRA 同款，严格只读） ----------
  _renderClean() {
    this._clearSubBar();
    const hdr = div("buchi-bf-section-head");
    hdr.appendChild(el("div", "buchi-bf-section-title",
      "重复与缺失检查（严格只读 · 绝不自动删文件）"));
    const scanBtn = btn("buchi-bf-btn primary", this._dups ? "↻ 重新扫描" : "开始只读扫描");
    scanBtn.onclick = () => this._runDups(scanBtn);
    hdr.appendChild(scanBtn);
    this.el.appendChild(hdr);

    if (!this._dups) {
      const card = div("buchi-bf-card");
      card.innerHTML = `<p style="margin:0;color:var(--bf-text-2)">扫描范围：` +
        `<b>diffusion_models</b> + <b>checkpoints</b>（仅大模型，其他组件目录不参与）。` +
        `三级漏斗：① 体积唯一直接跳过 → ② 只读头尾各 1MB 算指纹，不同即淘汰 → ` +
        `③ 仅对指纹相同的少数候选算全量 SHA256。每个文件算完立刻写入缓存，` +
        `之后只处理新增/改动的文件，二次扫描秒出。结果仅供人工核对，插件不执行任何删除或改名。</p>`;
      this.el.appendChild(card);
      return;
    }

    const d = this._dups;
    const kpi = div("buchi-bf-kpi-row");
    const wasted = d.dupGroups.reduce((s, g) => s + (g.size * (g.items.length - 1)), 0);
    kpi.innerHTML = `
      <div class="buchi-bf-kpi"><span>模型总数</span><b>${d.totalFiles} 个</b></div>
      <div class="buchi-bf-kpi"><span>同 Hash 重复</span><b>${d.dupGroups.length} 组</b></div>
      <div class="buchi-bf-kpi"><span>可省空间</span><b>${this._sizeText(wasted)}</b></div>
      <div class="buchi-bf-kpi"><span>同名不同目录</span><b>${d.sameNameGroups.length} 组</b></div>
    `;
    this.el.appendChild(kpi);

    const stat = div("buchi-bf-card");
    stat.innerHTML = `<span style="color:var(--bf-text-2);font-size:12px">` +
      `新增/改动 ${d.newFiles} 个 · 本次算头尾指纹 ${d.quickHashedThisRun} 个 · ` +
      `本次全量哈希 ${d.fullHashedThisRun} 个 · 体积唯一跳过 ${d.skippedUnique} 个 · ` +
      `已核对 ${d.cached} 个</span>`;
    this.el.appendChild(stat);

    if (!d.dupGroups.length) {
      this.el.appendChild(div("buchi-bf-card", "没有发现内容完全相同的大模型文件。"));
    }
    for (const g of d.dupGroups) {
      const card = div("buchi-bf-card");
      const head = div("buchi-bf-section-head");
      head.style.marginBottom = "6px";
      head.innerHTML = `<b>重复组 · ${g.items.length} 份</b>` +
        `<span class="buchi-bf-mgr-arch">单个 ${g.sizeText} · 可省 ${g.wasted}</span>`;
      card.appendChild(head);
      for (const it of g.items) {
        const row = div("buchi-bf-kv");
        row.style.cssText = "display:flex;align-items:center;gap:8px;";
        const nameSpan = el("span", "", it.id);
        nameSpan.style.cssText = "flex:1;min-width:0;word-break:break-all;cursor:pointer;";
        nameSpan.title = `${it.fullPath}\n点击复制完整路径`;
        nameSpan.onclick = () => {
          navigator.clipboard?.writeText(it.fullPath).catch(() => {});
          toast("已复制完整路径", "success");
        };
        const mtimeEl = el("b", "", it.mtime || "");
        mtimeEl.style.cssText = "flex-shrink:0;font-size:12px;color:#94a3b8;";

        const parentDir = String(it.id || "").replace(/\\/g, "/").split("/").slice(0, -1).join("/");
        const fileName = String(it.id || "").replace(/\\/g, "/").split("/").pop() || it.id;
        const openB = btn("buchi-bf-btn sm", "定位");
        openB.style.cssText = "flex-shrink:0;padding:2px 7px;font-size:11.5px;";
        openB.title = "打开所在文件夹";
        openB.onclick = (e) => { e.stopPropagation(); fsOpenDir("model", parentDir); };

        const delB = btn("buchi-bf-btn sm", "清理");
        delB.style.cssText = "flex-shrink:0;padding:2px 7px;font-size:11.5px;color:#fca5a5;border-color:rgba(239,68,68,.4);background:rgba(239,68,68,.12);";
        delB.title = "将此重复文件移入 Windows 回收站（可找回）";
        delB.onclick = (e) => {
          e.stopPropagation();
          fsDelete("model", it.id, fileName, false, async () => {
            const dummy = { disabled: false, textContent: "" };
            await this._runDups(dummy);
          });
        };

        row.append(nameSpan, mtimeEl, openB, delB);
        card.appendChild(row);
      }
      this.el.appendChild(card);
    }

    if (d.sameNameGroups.length) {
      const card = div("buchi-bf-card");
      card.innerHTML = `<div class="buchi-bf-section-title" style="margin-bottom:8px">` +
        `同名不同目录（可能重复，也可能不同版本）</div>`;
      for (const g of d.sameNameGroups) {
        const row = div("buchi-bf-kv");
        row.innerHTML = `<span style="word-break:break-all">${g.name}</span><b>${g.count} 处</b>`;
        row.title = g.items.map(x => x.id).join("\n");
        row.style.cursor = "pointer";
        row.onclick = () => {
          navigator.clipboard?.writeText(g.items.map(x => x.fullPath).join("\n")).catch(() => {});
          toast("已复制全部路径", "success");
        };
        card.appendChild(row);
      }
      this.el.appendChild(card);
    }
  }

  async _runDups(btnEl) {
    if (btnEl.disabled) return;                 // 防连点：扫描中不重复发请求
    btnEl.disabled = true;
    btnEl.textContent = "扫描中…";
    const restore = () => {
      btnEl.disabled = false;
      btnEl.textContent = this._dups ? "↻ 重新扫描" : "开始只读扫描";
    };
    try {
      const resp = await fetch("/buchi_mgr/models/dups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await resp.json().catch(() => ({}));
      if (data.busy) {                          // 后端已有扫描在跑，不排队
        toast(data.message || "扫描进行中，请稍候", "info");
        return;
      }
      if (!data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      this._dups = data;
      this._render();
      toast(`扫描完成：${data.dupGroups.length} 组重复`, "success");
    } catch (e) {
      toast(`扫描失败：${e.message || e}`, "error");
    } finally {
      restore();
    }
  }

  _sizeText(n) {
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)}G`;
    if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)}M`;
    return `${Math.max(1, Math.round(n / 1024))}K`;
  }
}
