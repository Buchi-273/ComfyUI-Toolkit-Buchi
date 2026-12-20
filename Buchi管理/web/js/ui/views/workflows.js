// views/workflows.js —— 工作流库（目录树 + 卡片 + 一键打开 + 模型/LoRA 依赖联动）
//
// 数据源：后端 /buchi_mgr/workflows/list（只读扫描 user/default/workflows）
// 差异化：工作流真正引用的底模 / LoRA，与备注库关联，直接显示
//         「需要哪些模型、本地有没有、备注与触发词是什么」。
import { el, div, btn, toast } from "../ui-kit.js";
import { applyManualOrder, createOrderBadge } from "./sort_order.js?v=20261219a";

const EXT_ICON = { png: "🖼", jpg: "🖼", jpeg: "🖼", webp: "🖼" };

export class WorkflowsView {
  constructor(panel, subId) {
    this.panel = panel;
    this.subId = subId || "workflows_home";
    this.el = div("buchi-bf-view");
    this._q = "";
    this._group = "";        // 选中的一级分类（"" = 全部）
    this._dir = "";          // 选中的精确目录（"" = 整组）
    this._onlyMissing = false;
    this._onlyFav = false;
    this._sort = "mtime";    // mtime | name | deps
    this._loading = false;
    this._data = null;
    this._dups = null;
    this._drawer = null;
    this._viewMode = localStorage.getItem("buchi_mgr_workflows_view") || "card";
    this._bindCanvasDrop();
    this._render();
  }

  _bindCanvasDrop() {
    if (window.__buchiWfDragBound) return;
    window.__buchiWfDragBound = true;
    const isWfDrag = (e) => {
      const types = e.dataTransfer?.types;
      return types && Array.from(types).includes("application/x-buchi-workflow");
    };
    window.addEventListener("dragover", (e) => {
      if (!isWfDrag(e)) return;
      if (e.target && e.target.closest && e.target.closest(".buchi-bf-root")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }, true);
    window.addEventListener("drop", async (e) => {
      if (!isWfDrag(e)) return;
      if (e.target && e.target.closest && e.target.closest(".buchi-bf-root")) return;
      e.preventDefault();
      e.stopPropagation();
      let payload = null;
      try {
        payload = JSON.parse(e.dataTransfer.getData("application/x-buchi-workflow") || "null");
      } catch {}
      if (!payload || !payload.id) return;
      const app = this.panel?.app || window.app;
      if (!app || typeof app.loadGraphData !== "function") {
        toast("当前画布不可用，无法加载工作流", "error");
        return;
      }
      try {
        const r = await fetch(`/buchi_mgr/workflows/graph?id=${encodeURIComponent(payload.id)}`);
        const graph = await r.json();
        if (!r.ok || !graph || graph.error) throw new Error(graph?.error || `HTTP ${r.status}`);
        await app.loadGraphData(graph, true, true, payload.name || payload.id);
        fetch("/buchi_mgr/workflows/mark-open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: payload.id }),
        }).catch(() => {});
        toast(`已加载工作流：${payload.name || payload.id}`, "success");
      } catch (err) {
        toast(`拖入加载失败：${err.message || err}`, "error");
      }
    }, true);
  }

  onEnter() { this._render(); }

  _renderClean() {
    const host = this.panel && this.panel.subBarRight;
    if (host && this.el && this.el.classList.contains("active")) host.innerHTML = "";

    const tip = el("div", "", "工作流重复检查（删除将移入 Windows 回收站，可找回）");
    tip.style.cssText = "font-size:12.5px;color:#94a3b8;margin-bottom:10px;";
    this.el.appendChild(tip);

    const scanBtn = btn("buchi-bf-btn primary", this._dups ? "↻ 重新扫描" : "开始扫描");
    scanBtn.style.marginBottom = "12px";
    scanBtn.onclick = () => this._runDups(scanBtn);
    this.el.appendChild(scanBtn);

    if (!this._dups) {
      this._runDups(scanBtn);
      return;
    }

    const d = this._dups;
    const wasted = (d.dupGroups || []).reduce((s, g) => s + (g.size * (g.items.length - 1)), 0);
    const fmtSz = (n) => n >= 1048576 ? `${Math.round(n / 1048576)}M` : `${Math.max(1, Math.round(n / 1024))}K`;

    const kpi = div("buchi-bf-kpi-row");
    kpi.innerHTML = `
      <div class="buchi-bf-kpi"><span>工作流总数</span><b>${d.totalFiles} 个</b></div>
      <div class="buchi-bf-kpi"><span>内容完全相同</span><b>${d.dupGroups.length} 组</b></div>
      <div class="buchi-bf-kpi"><span>可省空间</span><b>${wasted ? fmtSz(wasted) : "0K"}</b></div>
      <div class="buchi-bf-kpi"><span>同名不同目录</span><b>${d.sameNameGroups.length} 组</b></div>
    `;
    this.el.appendChild(kpi);

    if (!d.dupGroups.length) {
      this.el.appendChild(div("buchi-bf-card", "没有发现内容完全相同的重复工作流。"));
    }

    for (const g of d.dupGroups) {
      const card = div("buchi-bf-card");
      const head = div("buchi-bf-section-head");
      head.style.marginBottom = "6px";
      head.innerHTML = `<b>重复组 · ${g.items.length} 份</b><span class="buchi-bf-mgr-arch">单个 ${g.sizeText} · 可省 ${g.wasted}</span>`;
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

        const openB = btn("buchi-bf-btn sm", "定位");
        openB.style.cssText = "flex-shrink:0;padding:2px 7px;font-size:11.5px;";
        openB.onclick = async (e) => {
          e.stopPropagation();
          await fetch("/buchi_mgr/workflows/open_dir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: it.id }),
          }).catch(() => {});
        };

        const delB = btn("buchi-bf-btn sm", "清理");
        delB.style.cssText = "flex-shrink:0;padding:2px 7px;font-size:11.5px;color:#fca5a5;border-color:rgba(239,68,68,.4);background:rgba(239,68,68,.12);";
        delB.onclick = async (e) => {
          e.stopPropagation();
          if (!window.confirm(`确定将重复工作流「${it.id}」移入 Windows 回收站吗？`)) return;
          try {
            const r = await fetch("/buchi_mgr/workflows/trash", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: it.id }),
            });
            const res = await r.json().catch(() => ({}));
            if (!r.ok || !res.ok) throw new Error(res.error || `HTTP ${r.status}`);
            toast(`已移入回收站：${it.name}`, "ok");
            await this._runDups(scanBtn);
          } catch (err) {
            toast(`清理失败：${err.message || err}`, "error");
          }
        };

        row.append(nameSpan, mtimeEl, openB, delB);
        card.appendChild(row);
      }
      this.el.appendChild(card);
    }

    if (d.sameNameGroups.length) {
      const card = div("buchi-bf-card");
      card.innerHTML = `<div class="buchi-bf-section-title" style="margin-bottom:8px">同名不同目录（可能重复，也可能不同版本）</div>`;
      for (const g of d.sameNameGroups) {
        const row = div("buchi-bf-kv");
        row.innerHTML = `<span style="word-break:break-all">${g.name}</span><b>${g.count} 处</b>`;
        row.title = g.items.map(x => x.id).join("\n");
        card.appendChild(row);
      }
      this.el.appendChild(card);
    }
  }

  async _runDups(btnEl) {
    if (btnEl.disabled) return;
    btnEl.disabled = true;
    btnEl.textContent = "扫描中…";
    try {
      const resp = await fetch("/buchi_mgr/workflows/dups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      this._dups = data;
      this._render();
      toast(`扫描完成：${data.dupGroups.length} 组重复工作流`, "success");
    } catch (e) {
      toast(`扫描失败：${e.message || e}`, "error");
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = this._dups ? "↻ 重新扫描" : "开始扫描";
    }
  }

  _render() {
    this.el.innerHTML = "";
    if (this.subId === "workflows_clean") {
      this._renderClean();
      return;
    }
    this._mountSubBarTools();

    if (!this._data) {
      const tip = div("buchi-bf-card");
      tip.textContent = this._loading ? "正在读取工作流目录…" : "点击「↻ 刷新」读取工作流目录。";
      this.el.appendChild(tip);
      if (!this._loading) this._load();
      return;
    }

    // 文件夹路径面包屑（与模型库 / LoRA 库一致的本地文件夹层级）
    this._crumb = div("buchi-bf-dir-crumb");
    this._crumb.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:2px 0;font-size:12px;color:#9aa3b5;";
    this.el.appendChild(this._crumb);

    const main = div("buchi-bf-split-main");
    const grid = div("buchi-bf-mgr-grid");
    grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,minmax(198px,1fr));gap:12px;align-items:stretch;";
    grid.classList.toggle("is-list", this._viewMode === "list");
    main.appendChild(grid);
    this._grid = grid;
    this._renderCards();
    this.el.appendChild(main);
  }

  _mountSubBarTools() {
    if (!this.el || !this.el.classList.contains("active")) return;
    const host = this.panel && this.panel.subBarRight;
    if (!host) return;
    host.innerHTML = "";
    host.style.gap = "6px";
    const tools = div("buchi-bf-hdr-tools");
    tools.style.cssText = "display:flex;align-items:center;gap:6px;flex:0 0 auto;";

    const search = el("input", "buchi-bf-input");
    search.placeholder = "搜索名称 / 备注 / 依赖模型";
    search.value = this._q;
    search.style.cssText = "width:200px;height:26px;padding:3px 8px;font-size:12.5px;flex:0 0 auto;";
    search.oninput = () => { this._q = search.value.trim().toLowerCase(); this._renderCards(); };

    const mkToggle = (label, get, set) => {
      const b = btn("buchi-bf-btn sm", label);
      b.style.cssText = "height:26px;padding:0 9px;font-size:12.5px;flex:0 0 auto;";
      const paint = () => {
        b.style.borderColor = get() ? "#6366f1" : "";
        b.style.color = get() ? "#c7d2fe" : "";
      };
      b.onclick = () => { set(!get()); paint(); this._renderCards(); };
      paint();
      return b;
    };
    const bMiss = mkToggle("⚠ 仅缺失", () => this._onlyMissing, (v) => { this._onlyMissing = v; });
    const bFav = mkToggle("⭐ 仅收藏", () => this._onlyFav, (v) => { this._onlyFav = v; });

    const viewBtn = btn("buchi-bf-btn sm", this._viewMode === "list" ? "▦ 卡片" : "☰ 列表");
    viewBtn.title = "切换显示方式：图片卡片 / 横排详细列表";
    viewBtn.style.cssText = "height:26px;padding:0 10px;font-size:12.5px;flex:0 0 auto;";
    viewBtn.onclick = () => {
      this._viewMode = this._viewMode === "list" ? "card" : "list";
      try { localStorage.setItem("buchi_mgr_workflows_view", this._viewMode); } catch {}
      viewBtn.textContent = this._viewMode === "list" ? "▦ 卡片" : "☰ 列表";
      if (this._grid) this._grid.classList.toggle("is-list", this._viewMode === "list");
    };

    tools.append(search, bMiss, bFav, viewBtn);
    host.appendChild(tools);
  }

  // ---------- 两级目录 chips（一级 = 分类，二级 = 子目录） ----------
  _buildFilters() {
    const wrap = div("");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;margin:8px 0 12px;";

    const dirs = this._data?.dirs || [];
    const groups = {};   // key -> {label, count, subs:{dir:count}}
    for (const d of dirs) {
      if (!d.dir) {
        groups["__root__"] = { label: "根目录", count: d.count, subs: null };
        continue;
      }
      const top = d.dir.split("/")[0];
      if (!groups[top]) groups[top] = { label: top, count: 0, subs: {} };
      groups[top].count += d.count;
      groups[top].subs[d.dir] = (groups[top].subs[d.dir] || 0) + d.count;
    }
    this._groups = groups;

    const mkChip = (label, onClick, active, extraStyle) => {
      const c = document.createElement("button");
      c.type = "button";
      c.textContent = label;
      c.style.cssText = [
        "height:25px", "padding:0 10px", "border-radius:13px", "font-size:12.5px",
        "cursor:pointer", "white-space:nowrap", "line-height:1",
        "border:1px solid " + (active ? "#6366f1" : "rgba(255,255,255,0.13)"),
        "background:" + (active ? "rgba(99,102,241,0.22)" : "rgba(255,255,255,0.04)"),
        "color:" + (active ? "#c7d2fe" : "#9aa3b8"),
        extraStyle || "",
      ].join(";");
      c.onclick = onClick;
      return c;
    };

    const row1 = div("");
    row1.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;";
    row1.appendChild(mkChip(`全部 ${this._data?.total ?? 0}`,
      () => { this._group = ""; this._dir = ""; this._render(); }, !this._group && !this._dir));

    const order = Object.keys(groups).sort((a, b) => {
      if (a === "__root__") return 1;
      if (b === "__root__") return -1;
      return groups[b].count - groups[a].count;
    });
    for (const key of order) {
      const g = groups[key];
      row1.appendChild(mkChip(`${g.label} ${g.count}`, () => {
        this._group = key;
        this._dir = "";
        this._render();
      }, this._group === key && !this._dir));
    }
    wrap.appendChild(row1);

    // 二级：仅当选中一个有子目录的一级分类时出现
    const g = this._group ? groups[this._group] : null;
    if (g && g.subs && Object.keys(g.subs).length) {
      const subKeys = Object.keys(g.subs);
      const showSub = subKeys.length > 1 || subKeys[0] !== this._group;
      if (showSub) {
        const row2 = div("");
        row2.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding-left:6px;";
        const tag = document.createElement("span");
        tag.textContent = "└";
        tag.style.cssText = "color:#4b5563;font-size:12px;";
        row2.appendChild(tag);
        row2.appendChild(mkChip(`整组 ${g.count}`, () => { this._dir = ""; this._render(); }, !this._dir,
          "height:23px;font-size:12px;"));
        for (const sk of subKeys.sort()) {
          const name = sk === this._group ? "（直属）" : sk.split("/").slice(1).join("/");
          row2.appendChild(mkChip(`${name} ${g.subs[sk]}`, () => { this._dir = sk; this._render(); },
            this._dir === sk, "height:23px;font-size:12px;"));
        }
        wrap.appendChild(row2);
      }
    }
    return wrap;
  }

  _renderCrumb(isSearch) {
    if (!this._crumb) return;
    this._crumb.innerHTML = "";
    this._crumb.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:2px 0;font-size:12px;color:#9aa3b5;";
    const left = div("");
    left.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;";
    if (isSearch) {
      const reasons = [];
      if (this._q) reasons.push(`关键词：${this._q}`);
      if (this._onlyMissing) reasons.push("仅缺失");
      if (this._onlyFav) reasons.push("仅收藏");
      left.textContent = `🔍 全局筛选结果（${reasons.join(" · ")}）`;
    } else {
      const allItems = this._data?.items || [];
      const countIn = (dirPrefix) => {
        if (!dirPrefix) return allItems.length;
        const p = dirPrefix.replace(/\\/g, "/");
        return allItems.filter((it) => {
          const d = String(it.dir || "").replace(/\\/g, "/");
          return d === p || d.startsWith(p + "/");
        }).length;
      };
      const parts = this._dir ? this._dir.split("/").filter(Boolean) : [];
      if (parts.length) {
        const back = btn("buchi-bf-btn sm", "← 上一级");
        back.style.cssText = "height:24px;padding:0 8px;font-size:12px;font-weight:500;";
        back.onclick = () => {
          this._dir = parts.slice(0, -1).join("/");
          this._renderCards();
        };
        left.appendChild(back);
      }
      const rootBtn = btn("buchi-bf-btn sm", `📁 workflows（${countIn("")}）`);
      rootBtn.style.cssText = `height:24px;padding:0 8px;font-size:12px;font-weight:500;${!parts.length ? "border-color:var(--bf-accent);color:var(--bf-accent);" : ""}`;
      rootBtn.onclick = () => { if (this._dir) { this._dir = ""; this._renderCards(); } };
      left.appendChild(rootBtn);
      parts.forEach((seg, i) => {
        left.appendChild(el("span", "", "/"));
        const target = parts.slice(0, i + 1).join("/");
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
    for (const item of allItems) {
      const d = String(item.dir || "").replace(/\\/g, "/");
      if (this._dir) {
        if (d === this._dir) {
          files.push(item);
        } else if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const name = rest.split("/")[0];
          const path = prefix + name;
          let f = folderMap.get(name);
          if (!f) { f = { name, path, count: 0, coverUrl: "" }; folderMap.set(name, f); }
          f.count++;
          if (!f.coverUrl && item.thumb) f.coverUrl = item.thumb;
        }
      } else {
        if (!d) {
          files.push(item);
        } else {
          const name = d.split("/")[0];
          let f = folderMap.get(name);
          if (!f) { f = { name, path: name, count: 0, coverUrl: "" }; folderMap.set(name, f); }
          f.count++;
          if (!f.coverUrl && item.thumb) f.coverUrl = item.thumb;
        }
      }
    }
    const folders = Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name, "zh"));
    return { folders, files };
  }

  _filtered() {
    const q = this._q;
    return (this._data?.items || []).filter((x) => {
      if (this._onlyMissing && !x.missing) return false;
      if (this._onlyFav && !x.fav) return false;
      if (!q) return true;
      const hay = [x.name, x.note, x.dir, ...(x.tags || [])].join(" ").toLowerCase();
      return hay.includes(q);
    }).sort((a, b) => {
      if (this._sort === "name") return a.name.localeCompare(b.name, "zh");
      if (this._sort === "deps") return (b.loraCount + b.modelCount) - (a.loraCount + a.modelCount);
      return (b.mtimeTs || 0) - (a.mtimeTs || 0);
    });
  }

  _renderCards() {
    if (!this._grid) return;
    const grid = this._grid;
    grid.innerHTML = "";
    const all = this._filtered();
    const isSearch = !!(this._q || this._onlyMissing || this._onlyFav);
    this._renderCrumb(isSearch);

    let folders = [];
    let list = all;
    if (!isSearch) {
      const sp = this._splitDir(all);
      folders = sp.folders;
      list = sp.files;
    }
    folders = applyManualOrder("workflows_folder", folders, (f) => f.path);
    list = applyManualOrder("workflows_file", list, (w) => w.id);

    if (!folders.length && !list.length) {
      const empty = div("buchi-bf-card", isSearch ? "没有匹配的工作流。" : "当前文件夹为空。");
      empty.style.gridColumn = "1 / -1";
      grid.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const f of folders) {
      const card = div("buchi-bf-mgr-card");
      card.style.cssText = "cursor:pointer;position:relative;display:flex;flex-direction:column;";
      card.innerHTML = `
        <div class="buchi-bf-mgr-cover tall" style="background:linear-gradient(135deg,#252b3b,#151923);position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;display:flex;align-items:center;justify-content:center;">
          ${f.coverUrl ? `<img src="${f.coverUrl}" loading="lazy" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.32;filter:blur(1px);" />` : ""}
          <div style="position:relative;z-index:1;font-size:48px;line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,.5));">📁</div>
          <div class="buchi-bf-mgr-badges">
            <span class="buchi-bf-mgr-badge" style="font-size:12.5px;padding:3px 9px;">${f.count} 个工作流</span>
          </div>
        </div>
        <div class="buchi-bf-mgr-body" style="flex:1 1 auto;display:flex;flex-direction:column;gap:4px;min-height:0;">
          <div class="buchi-bf-mgr-name" title="${f.path}" style="font-size:16px;font-weight:700;line-height:1.35;">${f.name}</div>
          <div class="buchi-bf-mgr-tags" style="font-size:12.5px;"><span>文件夹 · ${f.count} 个工作流</span></div>
        </div>
      `;
      card.appendChild(createOrderBadge("workflows_folder", f.path, () => this._renderCards()));
      card.addEventListener("click", () => { this._dir = f.path; this._renderCards(); });
      frag.appendChild(card);
    }
    for (const w of list) frag.appendChild(this._buildCard(w));
    grid.appendChild(frag);
  }

  _buildCard(w) {
    const card = div("buchi-bf-mgr-card");
    card.style.cssText = "position:relative;display:flex;flex-direction:column;cursor:pointer;";
    card.title = w.id;

    const thumb = w.thumb
      ? `<img src="${w.thumb}" loading="lazy" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:.96;" />`
      : `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:30px;opacity:.5;">🧩</div>`;

    const mModels = Number(w.missingModels ?? (w.missing || 0));
    const mNodes = Number(w.missingNodes ?? 0);
    const missParts = [];
    if (mModels > 0) {
      missParts.push(`<span class="buchi-bf-mgr-badge" style="background:rgba(239,68,68,.88);color:#fff;border-color:transparent;">缺模型(${mModels})</span>`);
    }
    if (mNodes > 0) {
      missParts.push(`<span class="buchi-bf-mgr-badge" style="background:rgba(245,158,11,.90);color:#111827;font-weight:700;border-color:transparent;">缺节点(${mNodes})</span>`);
    }
    const missBadge = missParts.join("");
    const favMark = w.fav ? "⭐" : "";

    const depBadges = [
      w.loraCount ? `<span title="引用 LoRA">🎨 ${w.loraCount}</span>` : "",
      w.modelCount ? `<span title="引用模型">🧠 ${w.modelCount}</span>` : "",
    ].filter(Boolean).join("");

    card.innerHTML = `
      <div class="buchi-bf-mgr-cover tall" style="background:#0b0d14;position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;">
        ${thumb}
        <div class="buchi-bf-mgr-badges" style="pointer-events:none;">
          <span class="buchi-bf-mgr-badge">${w.nodeCount} 节点</span>
          ${missBadge}
        </div>
        <span class="buchi-bf-mgr-arch">${w.dir || "根目录"}</span>
        <button type="button" class="wfx-fav" title="收藏 / 取消收藏"
          style="position:absolute;right:6px;top:6px;z-index:3;width:24px;height:24px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.5);color:#fbbf24;font-size:13px;line-height:1;cursor:pointer;padding:0;">
          ${w.fav ? "★" : "☆"}
        </button>
      </div>
      <div class="buchi-bf-mgr-body" style="flex:1 1 auto;display:flex;flex-direction:column;gap:4px;min-height:0;">
        <div class="buchi-bf-mgr-name" style="font-size:13px;line-height:1.35;white-space:normal;word-break:break-all;" title="${w.name}">${w.stem}</div>
        <div class="buchi-bf-mgr-tags" style="font-size:11.5px;display:flex;gap:8px;flex-wrap:wrap;">
          ${depBadges || `<span style="opacity:.55">无外部模型依赖</span>`}
          <span style="opacity:.55">${w.mtime}</span>
        </div>
        <div class="buchi-bf-mgr-note" title="${(w.note || "").replace(/"/g, "&quot;")}"
          style="font-size:11.5px;line-height:1.4;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">
          ${w.note || (w.tags || []).join(" · ") || "<span style='opacity:.45'>（可写个人备注）</span>"}
        </div>
      </div>
    `;

    const favBtn = card.querySelector(".wfx-fav");
    if (favBtn) {
      favBtn.onclick = (e) => {
        e.stopPropagation();
        this._toggleFav(w, favBtn);
      };
    }
    card.draggable = true;
    card.addEventListener("dragstart", (e) => {
      try {
        e.dataTransfer.setData("application/x-buchi-workflow", JSON.stringify({ id: w.id, name: w.stem || w.name }));
        e.dataTransfer.effectAllowed = "copy";
      } catch {}
    });
    card.onclick = () => {
      if (this._drawer && this._drawer.id === w.id) {
        this._closeDrawer();
      } else {
        this._openDrawer(w);
      }
    };
    card.appendChild(createOrderBadge("workflows_file", w.id, () => this._renderCards()));
    return card;
  }

  async _toggleFav(w, btnEl) {
    const next = !w.fav;
    try {
      const r = await fetch("/buchi_mgr/workflows/meta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: w.id, fields: { fav: next } }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      w.fav = next;
      btnEl.textContent = next ? "★" : "☆";
      // 若开着抽屉，同步
      if (this._drawer && this._drawer.id === w.id) this._drawer.setFav(next);
    } catch (e) {
      toast(`收藏失败：${e.message || e}`, "error");
    }
  }

  // ---------- 数据 ----------
  async _load(force) {
    if (this._loading) return;
    this._loading = true;
    try {
      const r = await fetch(`/buchi_mgr/workflows/list${force ? "?refresh=1" : ""}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || "接口返回失败");
      this._data = d;
    } catch (e) {
      this._data = null;
      toast(`读取工作流失败：${e.message || e}`, "error");
    } finally {
      this._loading = false;
      this._render();
    }
  }

  // ---------- 详情抽屉（紧贴左侧主面板右侧，铺满右半边） ----------
  _openDrawer(w) {
    this._closeDrawer();
    const mask = document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;z-index:1205;pointer-events:none;";

    const box = document.createElement("div");
    box.style.cssText = [
      "position:fixed", "right:10px", "bottom:10px", "pointer-events:auto",
      "background:#151820", "border:1px solid rgba(255,255,255,0.14)", "border-radius:12px",
      "box-shadow:0 12px 36px rgba(0,0,0,.6)", "overflow:hidden",
      "display:flex", "flex-direction:column", "color:#e5e7eb", "font-size:14px",
      "transform:translateX(-12px)", "transition:transform .16s ease",
    ].join(";");

    const positionBox = () => {
      let left = 560;
      let top = 52;
      const root = document.querySelector(".buchi-bf-root");
      if (root && root.classList.contains("is-collapsed")) {
        box.style.left = "88px";
        box.style.top = "52px";
        return;
      }
      if (root) {
        const r = root.getBoundingClientRect();
        if (r.right > 0) left = Math.round(r.right) + 8;
        if (r.top >= 0) top = Math.round(r.top) + 46;
      }
      const bar = document.querySelector(".buchi-bf-root .buchi-bf-topbar");
      if (bar) {
        const br = bar.getBoundingClientRect();
        if (br.height > 0 && br.bottom > 0 && br.bottom < 240) top = Math.round(br.bottom) + 6;
      }
      // 窄屏兜底：右侧不足 360px 时改为覆盖展示
      if (window.innerWidth - left - 10 < 360) {
        left = Math.max(10, window.innerWidth - Math.min(620, Math.round(window.innerWidth * 0.94)) - 10);
      }
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
    };
    positionBox();

    // 头
    const head = document.createElement("div");
    head.style.cssText = "padding:14px 16px 10px;border-bottom:1px solid #262b38;flex:0 0 auto;";
    const nameRow = document.createElement("div");
    nameRow.style.cssText = "display:flex;align-items:flex-start;gap:8px;";
    const h = document.createElement("div");
    h.style.cssText = "flex:1 1 auto;min-width:0;font-size:14.5px;font-weight:650;line-height:1.35;word-break:break-all;";
    h.textContent = w.stem;
    const closeX = document.createElement("button");
    closeX.type = "button";
    closeX.textContent = "×";
    closeX.style.cssText = "flex:0 0 auto;width:26px;height:26px;border-radius:7px;border:1px solid #333a4a;background:#1d2130;color:#c7ccd8;font-size:15px;line-height:1;cursor:pointer;";
    closeX.onclick = () => this._closeDrawer();
    nameRow.append(h, closeX);

    const sub = document.createElement("div");
    sub.style.cssText = "margin-top:4px;font-size:11.5px;color:#8b93a7;word-break:break-all;";
    sub.textContent = `${w.sizeText} · ${w.mtime} · ${w.nodeCount} 节点`;

    const kpis = document.createElement("div");
    kpis.style.cssText = "display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;";
    const chip = (txt, color) => {
      const c = document.createElement("span");
      c.textContent = txt;
      c.style.cssText = `font-size:11.5px;padding:2px 8px;border-radius:9px;border:1px solid ${color}55;background:${color}22;color:${color};line-height:1.6;`;
      return c;
    };
    kpis.append(chip(`🎨 LoRA ${w.loraCount}`, "#a5b4fc"), chip(`🧠 模型 ${w.modelCount}`, "#7dd3fc"));
    if (w.missing) kpis.append(chip(`⚠ 本地缺失 ${w.missing}`, "#fca5a5"));
    else kpis.append(chip("✓ 依赖齐全", "#86efac"));

    head.append(nameRow, sub, kpis);

    // 主体（懒加载 detail）
    const bodyWrap = document.createElement("div");
    bodyWrap.style.cssText = "flex:1 1 auto;overflow:auto;padding:12px 16px 20px;";

    // 底栏
    const foot = document.createElement("div");
    foot.style.cssText = "flex:0 0 auto;display:flex;gap:8px;padding:10px 16px;border-top:1px solid #262b38;background:#141821;";

    const btnOpen = btn("buchi-bf-btn primary", "▶ 打开这个工作流");
    btnOpen.onclick = () => this._loadGraph(w, btnOpen);
    const btnCopy = btn("buchi-bf-btn", "复制依赖清单");
    btnCopy.onclick = () => this._copyDeps(w, btnCopy);
    const btnFav = btn("buchi-bf-btn", w.fav ? "★ 已收藏" : "☆ 收藏");
    const setFav = (v) => { btnFav.textContent = v ? "★ 已收藏" : "☆ 收藏"; };
    btnFav.onclick = async () => {
      await this._toggleFav(w, { textContent: "" });
      setFav(w.fav);
      this._renderCards();
    };
    foot.append(btnOpen, btnCopy, btnFav);

    box.append(head, bodyWrap, foot);
    mask.appendChild(box);
    document.body.appendChild(mask);
    requestAnimationFrame(() => { box.style.transform = "translateX(0)"; });

    const onKey = (e) => { if (e.key === "Escape") this._closeDrawer(); };
    const onResize = () => positionBox();
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);

    this._drawer = { id: w.id, mask, setFav, onKey, onResize };
    this._renderDrawerBody(w, bodyWrap);
  }

  _closeDrawer() {
    if (!this._drawer) return;
    if (this._drawer.onKey) document.removeEventListener("keydown", this._drawer.onKey);
    if (this._drawer.onResize) window.removeEventListener("resize", this._drawer.onResize);
    this._drawer.mask.remove();
    this._drawer = null;
  }

  async _renderDrawerBody(w, host) {
    host.innerHTML = `<div style="opacity:.65;font-size:12.5px;">正在读取工作流详情与依赖…</div>`;
    let d = null;
    try {
      const r = await fetch(`/buchi_mgr/workflows/detail?id=${encodeURIComponent(w.id)}`);
      d = await r.json();
      if (!d.ok) throw new Error(d.error || "读取失败");
    } catch (e) {
      host.innerHTML = `<div style="color:#fca5a5;font-size:12.5px;">读取详情失败：${e.message || e}</div>`;
      return;
    }

    host.innerHTML = "";
    const loras = d.deps?.loras || [];
    const models = d.deps?.models || [];
    const missing = d.deps?.missing || [];

    // 个人备注
    host.appendChild(this._noteBlock(w));

    // 缺失清单优先展示
    if (missing.length) {
      host.appendChild(this._depSection("⚠ 本地缺失（打开后需要补下载）", missing, true));
    }
    if (loras.length) host.appendChild(this._depSection(`🎨 LoRA 依赖 · ${loras.length}`, loras, false));
    if (models.length) host.appendChild(this._depSection(`🧠 模型依赖 · ${models.length}`, models, false));

    // 节点统计
    const stat = {};
    for (const n of (d.nodes || [])) {
      const t = n.type || "?";
      stat[t] = (stat[t] || 0) + 1;
    }
    const tops = Object.entries(stat).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const sec = div("");
    sec.style.cssText = "margin-top:14px;";
    const t = div("");
    t.style.cssText = "font-size:12.5px;font-weight:650;color:#cbd5e1;margin-bottom:6px;";
    t.textContent = `🧩 节点构成 · 共 ${(d.nodes || []).length} 个`;
    sec.appendChild(t);
    const wrap = div("");
    wrap.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;";
    for (const [k, v] of tops) {
      const c = document.createElement("span");
      c.textContent = `${k} ×${v}`;
      c.style.cssText = "font-size:11.5px;padding:2px 7px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:#9aa3b8;";
      wrap.appendChild(c);
    }
    sec.appendChild(wrap);
    host.appendChild(sec);
  }

  _noteBlock(w) {
    const sec = div("");
    sec.style.cssText = "margin-bottom:14px;";
    const label = div("");
    label.style.cssText = "font-size:12.5px;font-weight:650;color:#cbd5e1;margin-bottom:6px;";
    label.textContent = "📝 我的备注 / 标签";
    const ta = document.createElement("textarea");
    ta.value = w.note || "";
    ta.rows = 2;
    ta.placeholder = "这个工作流适合什么场景、出图效果、注意事项…";
    ta.style.cssText = "width:100%;box-sizing:border-box;background:#0f1218;border:1px solid #2c313d;border-radius:8px;padding:7px 9px;color:#e5e7eb;font-size:12.5px;font-family:inherit;resize:vertical;outline:none;";
    const tags = document.createElement("input");
    tags.value = (w.tags || []).join(", ");
    tags.placeholder = "标签，逗号分隔（如：写实, 二采, 常用）";
    tags.style.cssText = "width:100%;box-sizing:border-box;margin-top:6px;background:#0f1218;border:1px solid #2c313d;border-radius:8px;padding:6px 9px;color:#e5e7eb;font-size:12.5px;outline:none;";
    const row = div("");
    row.style.cssText = "display:flex;justify-content:flex-end;margin-top:6px;";
    const save = btn("buchi-bf-btn sm", "保存备注");
    save.onclick = async () => {
      save.disabled = true;
      try {
        const r = await fetch("/buchi_mgr/workflows/meta", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: w.id,
            fields: {
              note: ta.value.trim(),
              tags: tags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
            },
          }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
        w.note = ta.value.trim();
        w.tags = tags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        toast("已保存", "success");
        this._renderCards();
      } catch (e) {
        toast(`保存失败：${e.message || e}`, "error");
      } finally {
        save.disabled = false;
      }
    };
    row.appendChild(save);
    sec.append(label, ta, tags, row);
    return sec;
  }

  _depSection(title, list, isMissing) {
    const sec = div("");
    sec.style.cssText = "margin-bottom:14px;";
    const t = div("");
    t.style.cssText = `font-size:12.5px;font-weight:650;margin-bottom:6px;color:${isMissing ? "#fca5a5" : "#cbd5e1"};`;
    t.textContent = title;
    sec.appendChild(t);

    for (const it of list) {
      const row = document.createElement("div");
      row.style.cssText = [
        "display:flex", "gap:8px", "align-items:flex-start", "padding:7px 8px", "border-radius:9px",
        "border:1px solid " + (it.missing ? "rgba(239,68,68,.35)" : "rgba(255,255,255,.08)"),
        "background:" + (it.missing ? "rgba(239,68,68,.07)" : "rgba(255,255,255,.025)"),
        "margin-bottom:6px",
      ].join(";");

      const thumb = document.createElement("div");
      thumb.style.cssText = "flex:0 0 auto;width:40px;height:40px;border-radius:7px;overflow:hidden;background:#0f1218;display:flex;align-items:center;justify-content:center;font-size:15px;color:#64748b;";
      if (it.coverUrl) {
        thumb.innerHTML = `<img src="${it.coverUrl}" loading="lazy" alt="" style="width:100%;height:100%;object-fit:cover;" />`;
      } else {
        thumb.textContent = it.kind === "lora" ? "🎨" : "🧠";
      }

      const info = document.createElement("div");
      info.style.cssText = "flex:1 1 auto;min-width:0;";

      const n1 = document.createElement("div");
      n1.style.cssText = "font-size:12.5px;font-weight:600;line-height:1.35;word-break:break-all;color:#e5e7eb;";
      n1.textContent = it.stem;
      info.appendChild(n1);

      const meta = [];
      if (it.kind === "lora" && it.strength != null) meta.push(`权重 ${it.strength}`);
      if (it.enabled === false) meta.push("已绕过");
      if (it.sizeText) meta.push(it.sizeText);
      if (it.sub) meta.push(it.sub);
      if (it.missing) meta.push("本地缺失");
      if (meta.length) {
        const m2 = document.createElement("div");
        m2.style.cssText = "font-size:11px;margin-top:2px;color:" + (it.missing ? "#fca5a5" : "#8b93a7") + ";";
        m2.textContent = meta.join(" · ");
        info.appendChild(m2);
      }

      if (it.notes) {
        const nb = document.createElement("div");
        nb.style.cssText = "font-size:11.5px;margin-top:3px;color:#b6bdcc;line-height:1.45;";
        nb.textContent = it.notes;
        info.appendChild(nb);
      }
      if (it.trigger) {
        const tg = document.createElement("div");
        tg.style.cssText = "font-size:11.5px;margin-top:3px;color:#93c5fd;cursor:pointer;";
        tg.textContent = `🏷 ${it.trigger}`;
        tg.title = "点击复制触发词";
        tg.onclick = () => {
          navigator.clipboard?.writeText(it.trigger).catch(() => {});
          toast("已复制触发词", "success");
        };
        info.appendChild(tg);
      }

      row.append(thumb, info);
      sec.appendChild(row);
    }
    return sec;
  }

  async _loadGraph(w, btnEl) {
    const old = btnEl.textContent;
    btnEl.disabled = true;
    btnEl.textContent = "正在加载…";
    try {
      const r = await fetch(`/buchi_mgr/workflows/graph?id=${encodeURIComponent(w.id)}`);
      const d = await r.json();
      if (!d.ok || !d.graph) throw new Error(d.error || "读取工作流失败");
      const app = window.app;
      if (!app || typeof app.loadGraphData !== "function") throw new Error("未找到 ComfyUI 前端 app 实例，请改用原生「打开」");
      await app.loadGraphData(d.graph, true, true, w.stem);
      fetch("/buchi_mgr/workflows/mark-open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: w.id }),
      }).catch(() => {});
      this._closeDrawer();
      toast(`已载入：${w.stem}`, "success");
    } catch (e) {
      toast(`载入失败：${e.message || e}`, "error", 4000);
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = old;
    }
  }

  async _copyDeps(w, btnEl) {
    const old = btnEl.textContent;
    btnEl.disabled = true;
    try {
      const r = await fetch(`/buchi_mgr/workflows/detail?id=${encodeURIComponent(w.id)}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || "读取失败");
      const lines = [`# ${w.stem}`];
      const loras = d.deps?.loras || [];
      const models = d.deps?.models || [];
      if (models.length) {
        lines.push("", "## 模型");
        for (const it of models) lines.push(`- ${it.id || it.name}${it.missing ? "  [本地缺失]" : ""}`);
      }
      if (loras.length) {
        lines.push("", "## LoRA");
        for (const it of loras) lines.push(`- ${it.id || it.name}${it.strength != null ? ` @${it.strength}` : ""}${it.missing ? "  [本地缺失]" : ""}`);
      }
      await navigator.clipboard.writeText(lines.join("\n"));
      toast("依赖清单已复制", "success");
    } catch (e) {
      toast(`复制失败：${e.message || e}`, "error");
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = old;
    }
  }
}
