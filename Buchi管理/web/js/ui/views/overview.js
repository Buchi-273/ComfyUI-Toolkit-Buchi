// views/overview.js —— 概览（主操作界面）
// 信息层级清晰：范围 → 方案快选 → 尺寸策略 → 功能开关 → 操作按钮

import { el, div, btn, icon, field, selectBox, switchBox, toast } from "../ui-kit.js";
import { SCHEMES } from "../../core/layout.js";

export class OverviewView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._build();
  }

  onEnter() { this.panel._refreshGraphStat(); }

  _build() {
    const p = this.panel;
    const root = this.el;

    // 视图头
    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "整理工作流"));
    head.appendChild(el("div", "buchi-bf-view-desc", "选择整理范围与布局方案，一键生成规整、分区清晰的专业工作流。所有操作仅调整视觉布局，不改变节点结构与参数。"));
    root.appendChild(head);

    // ---- 第一步：整理范围 ----
    const step1 = div("buchi-bf-card");
    const s1head = div("buchi-bf-section-title", "① 整理范围");
    step1.appendChild(s1head);
    const scopeRow = div("buchi-bf-grid-2");
    const scopeSel = selectBox(
      [
        { value: "all", label: "整个工作流" },
        { value: "selected", label: "选中节点" },
      ],
      p.state.scope,
      (v) => { p.state.scope = v; }
    );
    scopeRow.appendChild(field("范围", scopeSel, "选择要整理的区域"));
    const countInfo = div("buchi-bf-metric");
    countInfo.appendChild(el("div", "buchi-bf-metric-label", "当前工作流"));
    const cv = el("div", "buchi-bf-metric-value");
    cv.textContent = "—";
    this.countValue = cv;
    countInfo.appendChild(cv);
    scopeRow.appendChild(countInfo);
    step1.appendChild(scopeRow);
    root.appendChild(step1);

    // ---- 第二步：布局方案 ----
    const step2 = div("buchi-bf-card");
    step2.appendChild(div("buchi-bf-section-title", "② 布局方案"));
    const schemeRow = div("buchi-bf-grid-3");
    this.schemeBtns = {};
    for (const s of SCHEMES) {
      const b = btn("buchi-bf-scheme", s.name);
      b.classList.add("sm");
      b.dataset.scheme = s.id;
      b.addEventListener("click", () => this._selectScheme(s.id));
      this.schemeBtns[s.id] = b;
      schemeRow.appendChild(b);
    }
    step2.appendChild(schemeRow);
    step2.appendChild(el("div", "buchi-bf-field-hint", "更多方案详情与对比，请前往「布局方案」或「多方案预览」页。"));
    root.appendChild(step2);

    // ---- 第三步：节点尺寸 ----
    const step3 = div("buchi-bf-card");
    step3.appendChild(div("buchi-bf-section-title", "③ 节点尺寸策略"));
    const sizeRow = div("buchi-bf-grid-3");
    this.sizeBtns = {};
    const sizeOpts = [
      { id: "compact", name: "紧凑", hint: "最小尺寸，信息密集" },
      { id: "balanced", name: "均衡", hint: "默认，兼顾可读与密度" },
      { id: "roomy", name: "宽松", hint: "舒展间距，突出内容" },
    ];
    for (const o of sizeOpts) {
      const b = btn("buchi-bf-scheme", o.name);
      b.classList.add("sm");
      b.title = o.hint;
      b.dataset.size = o.id;
      b.addEventListener("click", () => this._selectSize(o.id));
      this.sizeBtns[o.id] = b;
      sizeRow.appendChild(b);
    }
    step3.appendChild(sizeRow);
    root.appendChild(step3);

    // ---- 第四步：功能开关 ----
    const step4 = div("buchi-bf-card");
    step4.appendChild(div("buchi-bf-section-title", "④ 功能开关"));
    const opts = div("buchi-bf-grid-2");
    opts.appendChild(this._switchRow("自动功能分区", "识别节点类型并自动归入功能区域", "autoGroup"));
    opts.appendChild(this._switchRow("自动背景框与命名", "为每个区域生成背景框和中英标题", "autoTitle"));
    opts.appendChild(this._switchRow("自动调整节点尺寸", "根据内容自动计算节点宽高", "resize"));
    opts.appendChild(this._switchRow("连线优化评估", "评估连线交叉与穿节点情况", "optimizeLinks"));
    step4.appendChild(opts);
    step4.appendChild(this._advancedLink());
    root.appendChild(step4);

    // ---- 操作区 ----
    const actions = div("buchi-bf-footer-bar");
    const spacer = div("spacer");
    actions.appendChild(spacer);
    const btnPreview = btn("buchi-bf-btn", "生成方案");
    btnPreview.appendChild(icon("spark"));
    btnPreview.addEventListener("click", () => this._preview());
    const btnApply = btn("buchi-bf-btn primary", "应用到工作流");
    btnApply.appendChild(icon("check"));
    btnApply.addEventListener("click", () => this._apply());
    const btnUndo = btn("buchi-bf-btn ghost", "撤销");
    btnUndo.appendChild(icon("undo"));
    btnUndo.addEventListener("click", () => this._undo());
    actions.appendChild(btnPreview);
    actions.appendChild(btnApply);
    actions.appendChild(btnUndo);
    root.appendChild(actions);

    this.btnPreview = btnPreview;
    this.btnApply = btnApply;
    this.btnUndo = btnUndo;

    this._selectScheme(p.state.scheme);
    this._selectSize(p.state.sizeStrategy);
    this._refreshCount();
  }

  _switchRow(label, hint, key) {
    const p = this.panel;
    const row = div("");
    const sw = switchBox(p.state[key], (v) => { p.state[key] = v; });
    const labelWrap = div("");
    labelWrap.appendChild(el("div", "buchi-bf-field-label", label));
    labelWrap.appendChild(el("div", "buchi-bf-field-hint", hint));
    labelWrap.style.flex = "1";
    const wrap = div("");
    wrap.style.cssText = "display:flex;align-items:center;gap:12px;padding:8px 0;";
    wrap.appendChild(labelWrap);
    wrap.appendChild(sw.el);
    row.appendChild(wrap);
    return row;
  }

  _advancedLink() {
    const link = btn("buchi-bf-btn ghost sm", "高级设置 →");
    link.style.marginTop = "8px";
    link.addEventListener("click", () => this.panel.navigate("advanced"));
    return link;
  }

  _selectScheme(id) {
    this.panel.state.scheme = id;
    for (const k in this.schemeBtns) {
      this.schemeBtns[k].classList.toggle("active", k === id);
    }
  }

  _selectSize(id) {
    this.panel.state.sizeStrategy = id;
    for (const k in this.sizeBtns) {
      this.sizeBtns[k].classList.toggle("active", k === id);
    }
  }

  _refreshCount() {
    try {
      const d = this.panel.app.graph.serialize();
      this.countValue.textContent = (d.nodes || []).length + " 节点";
    } catch (e) { this.countValue.textContent = "—"; }
  }

  _preview() {
    this._refreshCount();
    const r = this.panel.computePreview();
    if (!r) { toast("生成失败：无法读取当前工作流", "error"); return; }
    this.panel.state.currentResult = r;
    const g = (r.groups || []).length;
    const n = Object.keys(r.positions || {}).length;
    const c = (r.assess || {}).crossings || 0;
    toast(`已生成方案：${n} 节点 · ${g} 分区 · 交叉 ${c} 处`, "success");
    this.btnApply.disabled = false;
  }

  _apply() {
    if (this.panel.applyCurrent()) {
      // 刷新概览按钮状态
    }
  }

  _undo() {
    this.panel.undo();
  }
}
