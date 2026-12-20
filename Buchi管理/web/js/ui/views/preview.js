// views/preview.js —— 多方案预览界面（最重要）
// 六方案切换 + 整理前后对照 + 真实工作流缩略图 + 功能区域分布 + 指标对比

import { el, div, btn, icon, toast, emptyState, demoBadge } from "../ui-kit.js";
import { SCHEMES } from "../../core/layout.js";
import { renderWorkflowSVG } from "../preview.js";

export class PreviewView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._built = false;
  }

  onEnter() {
    if (!this._built) this._build();
    // 进入时自动生成六方案预览（若有图）
    this._ensurePreviews();
  }

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "多方案预览"));
    head.appendChild(el("div", "buchi-bf-view-desc", "生成六种布局方案并排对比，直观判断哪种最合适。预览仅计算，不落地到工作流。"));
    root.appendChild(head);

    // 工具栏
    const toolbar = div("buchi-bf-card");
    toolbar.style.cssText = "display:flex;align-items:center;gap:12px;flex-wrap:wrap;";
    const genBtn = btn("buchi-bf-btn primary", "生成全部方案");
    genBtn.appendChild(icon("spark"));
    genBtn.addEventListener("click", () => this._generate());
    toolbar.appendChild(genBtn);
    this.toolbarStatus = el("span", "buchi-bf-field-hint", "尚未生成");
    toolbar.appendChild(this.toolbarStatus);
    root.appendChild(toolbar);

    // 对比模式切换
    const modeRow = div("buchi-bf-card");
    modeRow.style.marginTop = "12px";
    modeRow.appendChild(div("buchi-bf-section-title", "对比模式"));
    const modeWrap = div("buchi-bf-grid-3");
    this.modeBtns = {};
    const modes = [
      { id: "all", name: "六方案总览" },
      { id: "before", name: "整理前 vs 整理后" },
      { id: "metrics", name: "指标对比" },
    ];
    for (const m of modes) {
      const b = btn("buchi-bf-scheme sm", m.name);
      b.dataset.mode = m.id;
      b.addEventListener("click", () => this._setMode(m.id));
      this.modeBtns[m.id] = b;
      modeWrap.appendChild(b);
    }
    modeRow.appendChild(modeWrap);
    root.appendChild(modeRow);

    // 内容容器
    this.content = div("");
    this.content.style.marginTop = "16px";
    root.appendChild(this.content);

    // 底部操作
    const actions = div("buchi-bf-footer-bar");
    actions.appendChild(div("spacer"));
    const btnApply = btn("buchi-bf-btn primary", "应用选中方案");
    btnApply.appendChild(icon("check"));
    btnApply.addEventListener("click", () => this._applySelected());
    actions.appendChild(btnApply);
    root.appendChild(actions);

    this.btnApply = btnApply;
    this.btnApply.disabled = true;

    this._mode = "all";
    this._setMode("all");
    this._built = true;
  }

  _setMode(id) {
    this._mode = id;
    for (const k in this.modeBtns) this.modeBtns[k].classList.toggle("active", k === id);
    this._render();
  }

  _ensurePreviews() {
    const p = this.panel;
    let hasGraph = false;
    try { hasGraph = (p.app.graph.serialize().nodes || []).length > 0; } catch (e) {}
    if (!hasGraph) {
      this.content.innerHTML = "";
      this.content.appendChild(emptyState("📄", "当前画布为空", "请先在 ComfyUI 中打开一个工作流，再回到此页生成方案预览。"));
      this.btnApply.disabled = true;
      return;
    }
    // 缓存失效判断：参数变化时重新生成
    const sig = this._signature();
    if (p.state.previews && Object.keys(p.state.previews).length > 0 && p.state._previewSig === sig) {
      this._render();
      return;
    }
    this._generate();
  }

  // 生成参数签名（用于缓存失效判断）
  _signature() {
    const p = this.panel;
    return [
      p.state.sizeStrategy, p.state.autoGroup, p.state.resize,
      p.state.direction, p.state.gap, p.state.moduleGap, p.state.align,
      p.state.protectGroups, JSON.stringify(p.state.regions || {}),
    ].join("|");
  }

  _generate() {
    const p = this.panel;
    this.toolbarStatus.textContent = "生成中…";
    // loading 态
    const old = this.content.querySelector(".buchi-bf-spinner");
    if (!old) {
      const sp = div("buchi-bf-preview-empty");
      const s = el("span", "buchi-bf-spinner");
      sp.appendChild(s);
      sp.appendChild(el("div", "", "正在计算六种布局方案…"));
      this.content.innerHTML = "";
      this.content.appendChild(sp);
    }
    setTimeout(() => {
      try {
        p.computeAllPreviews();
        p.state._previewSig = this._signature();
        this.toolbarStatus.textContent = "已生成 " + Object.keys(p.state.previews).length + " 套方案";
        this._render();
      } catch (e) {
        this.toolbarStatus.textContent = "生成失败：" + e.message;
        toast("生成失败：" + e.message, "error");
      }
    }, 30);
  }

  _render() {
    const p = this.panel;
    const previews = p.state.previews;
    const keys = Object.keys(previews);

    if (keys.length === 0) {
      this.content.innerHTML = "";
      this.content.appendChild(emptyState("🔍", "暂无预览", "点击上方「生成全部方案」按钮。"));
      return;
    }

    if (this._mode === "all") this._renderAll(previews);
    else if (this._mode === "before") this._renderBefore(previews);
    else this._renderMetrics(previews);
  }

  _renderAll(previews) {
    const p = this.panel;
    this.content.innerHTML = "";
    const grid = div("buchi-bf-grid-2");
    grid.style.alignItems = "start";
    for (const s of SCHEMES) {
      const r = previews[s.id];
      if (!r) continue;
      const card = div("buchi-bf-scheme-card");
      card.style.cursor = "pointer";
      card.dataset.scheme = s.id;
      if (p.state.scheme === s.id) card.classList.add("selected");

      const thumb = div("buchi-bf-preview-canvas");
      thumb.appendChild(renderWorkflowSVG(r.data, r));
      card.appendChild(thumb);

      const body = div("buchi-bf-scheme-body");
      const nameRow = div("buchi-bf-scheme-name");
      nameRow.appendChild(el("span", "", s.name));
      nameRow.appendChild(el("span", "buchi-bf-region-count", (r.groups || []).length + " 分区"));
      body.appendChild(nameRow);
      body.appendChild(el("div", "buchi-bf-scheme-desc", `交叉 ${(r.assess||{}).crossings||0} 处 · 穿节点 ${(r.assess||{}).throughNode||0} 处`));
      card.appendChild(body);

      card.addEventListener("click", () => {
        p.state.scheme = s.id;
        p.state.currentResult = r;
        this._render();
      });
      grid.appendChild(card);
    }
    this.content.appendChild(grid);
    this.btnApply.disabled = false;
  }

  _renderBefore(previews) {
    const p = this.panel;
    const r = previews[p.state.scheme];
    this.content.innerHTML = "";
    if (!r) { this.content.appendChild(emptyState("🔍", "请先选择方案")); return; }

    const grid = div("buchi-bf-grid-2");
    grid.style.alignItems = "start";

    // 整理前（原始布局）
    const beforeCard = div("buchi-bf-card");
    beforeCard.appendChild(el("div", "buchi-bf-section-title", "整理前"));
    const beforeCanvas = div("buchi-bf-preview-canvas");
    beforeCanvas.appendChild(this._renderOriginal(r));
    beforeCard.appendChild(beforeCanvas);
    beforeCard.appendChild(el("div", "buchi-bf-field-hint", "原始布局：节点位置与尺寸保持原样"));
    grid.appendChild(beforeCard);

    // 整理后
    const afterCard = div("buchi-bf-card");
    afterCard.appendChild(el("div", "buchi-bf-section-title", "整理后 · " + (SCHEMES.find(s => s.id === p.state.scheme)?.name || "")));
    const afterCanvas = div("buchi-bf-preview-canvas");
    afterCanvas.appendChild(renderWorkflowSVG(r.data, r));
    afterCard.appendChild(afterCanvas);
    afterCard.appendChild(el("div", "buchi-bf-field-hint", "整理后：自动分区、对齐、调整尺寸"));
    grid.appendChild(afterCard);

    this.content.appendChild(grid);

    // 变化统计
    const stats = div("buchi-bf-metrics");
    stats.style.marginTop = "16px";
    stats.appendChild(this._metric("节点数量", Object.keys(r.positions||{}).length, ""));
    stats.appendChild(this._metric("功能分区", (r.groups||[]).length, ""));
    stats.appendChild(this._metric("连线交叉", (r.assess||{}).crossings||0, "cross"));
    stats.appendChild(this._metric("穿节点连线", (r.assess||{}).throughNode||0, "through"));
    this.content.appendChild(stats);

    this.btnApply.disabled = false;
  }

  _renderOriginal(r) {
    // 用原始节点 pos/size 渲染（不经布局）
    const nodes = (r.data?.nodes || []).map((n) => ({ ...n }));
    const positions = {};
    const sizes = {};
    for (const n of nodes) {
      positions[n.id] = { x: (n.pos && n.pos[0]) || 0, y: (n.pos && n.pos[1]) || 0 };
      sizes[n.id] = { w: (n.size && n.size[0]) || 200, h: (n.size && n.size[1]) || 100 };
    }
    return renderWorkflowSVG(r.data, { positions, sizes, groups: [], regionById: r.regionById });
  }

  _renderMetrics(previews) {
    const p = this.panel;
    this.content.innerHTML = "";
    const table = el("table", "buchi-bf-table");
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["方案", "节点数", "分区数", "连线交叉", "穿节点", "评分"].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const s of SCHEMES) {
      const r = previews[s.id];
      if (!r) continue;
      const tr = document.createElement("tr");
      if (p.state.scheme === s.id) tr.style.background = "var(--bf-accent-soft)";
      tr.appendChild(el("td", "", s.name));
      tr.appendChild(el("td", "", String(Object.keys(r.positions||{}).length)));
      tr.appendChild(el("td", "", String((r.groups||[]).length)));
      const c = (r.assess||{}).crossings||0;
      tr.appendChild(el("td", "", String(c)));
      const t = (r.assess||{}).throughNode||0;
      tr.appendChild(el("td", "", String(t)));
      const score = Math.max(0, 100 - c * 0.5 - t * 3);
      const scoreCell = el("td", "", Math.round(score));
      scoreCell.style.color = score > 70 ? "var(--bf-success)" : score > 40 ? "var(--bf-warning)" : "var(--bf-danger)";
      scoreCell.style.fontWeight = "700";
      tr.appendChild(scoreCell);
      tr.style.cursor = "pointer";
      tr.addEventListener("click", () => {
        p.state.scheme = s.id;
        p.state.currentResult = r;
        this._render();
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    this.content.appendChild(table);
    this.content.appendChild(el("div", "buchi-bf-field-hint", "评分 = 100 − 交叉×0.5 − 穿节点×3，仅作粗略参考。点击行可选中方案。"));
    this.btnApply.disabled = false;
  }

  _metric(label, value, kind) {
    const m = div("buchi-bf-metric");
    m.appendChild(el("div", "buchi-bf-metric-label", label));
    const v = el("div", "buchi-bf-metric-value", String(value));
    if (kind === "cross" && value > 50) v.classList.add("bad");
    else if (kind === "cross" && value > 20) v.classList.add("mid");
    else if (kind === "cross") v.classList.add("good");
    else if (kind === "through" && value > 10) v.classList.add("bad");
    else if (kind === "through" && value > 5) v.classList.add("mid");
    else if (kind === "through") v.classList.add("good");
    m.appendChild(v);
    return m;
  }

  _applySelected() {
    if (this.panel.applyCurrent()) {
      this.btnApply.disabled = false;
    }
  }
}
