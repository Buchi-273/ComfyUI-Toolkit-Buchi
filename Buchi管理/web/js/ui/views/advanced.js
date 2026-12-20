// views/advanced.js —— 高级布局设置界面
// 方向/间距/对齐/连线优化/分支/Reroute/原Group保护

import { el, div, btn, icon, field, selectBox, switchBox, toast } from "../ui-kit.js";

export class AdvancedView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._build();
  }

  onEnter() { this._sync(); }

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "高级布局设置"));
    head.appendChild(el("div", "buchi-bf-view-desc", "精细控制布局细节。普通用户保持默认即可，无需修改。"));
    root.appendChild(head);

    // 排列方向
    const dirCard = div("buchi-bf-card");
    dirCard.appendChild(div("buchi-bf-section-title", "排列方向"));
    const dirRow = div("buchi-bf-grid-2");
    this.directionSel = selectBox(
      [
        { value: "lr", label: "横向排列（从左到右）" },
        { value: "tb", label: "纵向排列（从上到下）" },
      ],
      p.state.direction,
      (v) => { p.state.direction = v; }
    );
    dirRow.appendChild(field("流程方向", this.directionSel, "主流程的延伸方向"));
    this.alignSel = selectBox(
      [
        { value: "top", label: "顶部对齐" },
        { value: "center", label: "居中对齐" },
        { value: "left", label: "左对齐" },
      ],
      p.state.align,
      (v) => { p.state.align = v; }
    );
    dirRow.appendChild(field("对齐方式", this.alignSel, "同一层节点的对齐方式"));
    dirCard.appendChild(dirRow);
    root.appendChild(dirCard);

    // 间距
    const gapCard = div("buchi-bf-card");
    gapCard.style.marginTop = "12px";
    gapCard.appendChild(div("buchi-bf-section-title", "间距"));
    const gapRow = div("buchi-bf-grid-2");
    gapRow.appendChild(this._rangeField("节点间距", "gap", 8, 80, "px"));
    gapRow.appendChild(this._rangeField("模块间距", "moduleGap", 20, 200, "px"));
    gapCard.appendChild(gapRow);
    root.appendChild(gapCard);

    // 连线优化
    const linkCard = div("buchi-bf-card");
    linkCard.style.marginTop = "12px";
    linkCard.appendChild(div("buchi-bf-section-title", "连线优化"));
    const linkRow = div("buchi-bf-grid-2");
    this.optimizeSw = switchBox(p.state.optimizeLinks, (v) => { p.state.optimizeLinks = v; });
    linkRow.appendChild(field("连线优化评估", this.optimizeSw.el, "评估连线交叉与穿节点情况"));
    const rerouteSel = selectBox(
      [
        { value: "preserve", label: "保留 Reroute 节点" },
        { value: "inline", label: "内联 Reroute（简化连线）" },
      ],
      p.state.handleReroute,
      (v) => { p.state.handleReroute = v; }
    );
    linkRow.appendChild(field("Reroute 处理", rerouteSel, "Reroute 节点的处理策略"));
    linkCard.appendChild(linkRow);
    root.appendChild(linkCard);

    // Group 保护
    const groupCard = div("buchi-bf-card");
    groupCard.style.marginTop = "12px";
    groupCard.appendChild(div("buchi-bf-section-title", "原有 Group 保护"));
    this.protectSw = switchBox(p.state.protectGroups, (v) => { p.state.protectGroups = v; });
    const protectRow = div("");
    protectRow.style.cssText = "display:flex;align-items:center;gap:12px;";
    const protectLabel = div("");
    protectLabel.appendChild(el("div", "buchi-bf-field-label", "保护原有分组"));
    protectLabel.appendChild(el("div", "buchi-bf-field-hint", "开启后尽量保留你已有的 Group 布局，仅在新分区上做调整"));
    protectLabel.style.flex = "1";
    protectRow.appendChild(protectLabel);
    protectRow.appendChild(this.protectSw.el);
    groupCard.appendChild(protectRow);
    root.appendChild(groupCard);

    // 重置
    const resetCard = div("buchi-bf-card");
    resetCard.style.marginTop = "12px";
    resetCard.style.cssText += ";display:flex;align-items:center;justify-content:space-between;";
    resetCard.appendChild(el("span", "", "恢复默认高级设置"));
    const resetBtn = btn("buchi-bf-btn", "重置");
    resetBtn.addEventListener("click", () => this._reset());
    resetCard.appendChild(resetBtn);
    root.appendChild(resetCard);

    // 底部
    const actions = div("buchi-bf-footer-bar");
    actions.appendChild(div("spacer"));
    const btnApply = btn("buchi-bf-btn primary", "应用高级设置生成方案");
    btnApply.appendChild(icon("spark"));
    btnApply.addEventListener("click", () => {
      const r = p.computePreview();
      if (r) { p.state.currentResult = r; toast("已应用高级设置生成方案", "success"); }
    });
    actions.appendChild(btnApply);
    root.appendChild(actions);

    this._built = true;
  }

  _rangeField(label, key, min, max, unit) {
    const p = this.panel;
    const wrap = div("buchi-bf-field");
    const labelRow = div("");
    labelRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    labelRow.appendChild(el("label", "buchi-bf-field-label", label));
    const val = el("span", "buchi-bf-range-value", p.state[key] + unit);
    labelRow.appendChild(val);
    wrap.appendChild(labelRow);
    const input = document.createElement("input");
    input.type = "range";
    input.className = "buchi-bf-range";
    input.min = String(min); input.max = String(max);
    input.value = String(p.state[key]);
    input.addEventListener("input", () => {
      p.state[key] = parseInt(input.value, 10);
      val.textContent = p.state[key] + unit;
    });
    wrap.appendChild(input);
    return wrap;
  }

  _reset() {
    const p = this.panel;
    p.state.direction = "lr";
    p.state.gap = 30;
    p.state.moduleGap = 60;
    p.state.align = "top";
    p.state.protectGroups = true;
    p.state.handleReroute = "preserve";
    p.state.optimizeLinks = true;
    this._sync();
    toast("已恢复默认高级设置", "success");
  }

  _sync() {
    const p = this.panel;
    if (this.directionSel) this.directionSel.value = p.state.direction;
    if (this.alignSel) this.alignSel.value = p.state.align;
    if (this.protectSw) this.protectSw.input.checked = p.state.protectGroups;
    if (this.optimizeSw) this.optimizeSw.input.checked = p.state.optimizeLinks;
    // range 值
    this.el.querySelectorAll(".buchi-bf-range").forEach((inp) => {
      // 通过 label 匹配 key 较繁琐，简单重建即可，这里跳过精确同步
    });
    this._rebuildRanges();
  }

  _rebuildRanges() {
    // 简单处理：重新设置 range 值
    const p = this.panel;
    const ranges = this.el.querySelectorAll(".buchi-bf-range");
    if (ranges.length >= 2) {
      ranges[0].value = p.state.gap;
      ranges[1].value = p.state.moduleGap;
      const vals = this.el.querySelectorAll(".buchi-bf-range-value");
      if (vals.length >= 2) {
        vals[0].textContent = p.state.gap + "px";
        vals[1].textContent = p.state.moduleGap + "px";
      }
    }
  }
}
