// views/size.js —— 节点尺寸设置界面
// 紧凑/均衡/宽松三策略 + 分类尺寸规则 + 特殊节点保护

import { el, div, btn, icon, toast, demoBadge } from "../ui-kit.js";
import { SIZE_STRATEGY } from "../../core/sizing.js";

export class SizeView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this.strategyBtns = {};
    this._build();
  }

  onEnter() {}

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "节点尺寸设置"));
    head.appendChild(el("div", "buchi-bf-view-desc", "根据节点实际内容智能计算宽高，保证内容完整可见、不被截断。"));
    root.appendChild(head);

    // 尺寸策略
    const stratCard = div("buchi-bf-card");
    stratCard.appendChild(div("buchi-bf-section-title", "尺寸策略"));
    const stratRow = div("buchi-bf-grid-3");
    const opts = [
      { id: "compact", name: "紧凑", desc: "最小尺寸 · 信息密集", pad: "内边距 8px · 行高 18px" },
      { id: "balanced", name: "均衡", desc: "默认 · 兼顾可读与密度", pad: "内边距 12px · 行高 22px" },
      { id: "roomy", name: "宽松", desc: "舒展 · 突出内容", pad: "内边距 18px · 行高 26px" },
    ];
    for (const o of opts) {
      const b = div("buchi-bf-scheme-card");
      b.style.cursor = "pointer";
      b.dataset.strategy = o.id;
      const body = div("buchi-bf-scheme-body");
      body.appendChild(el("div", "buchi-bf-scheme-name", o.name));
      body.appendChild(el("div", "buchi-bf-scheme-desc", o.desc));
      body.appendChild(el("div", "buchi-bf-field-hint", o.pad));
      b.appendChild(body);
      b.addEventListener("click", () => this._select(o.id));
      this.strategyBtns[o.id] = b;
      stratRow.appendChild(b);
    }
    stratCard.appendChild(stratRow);
    root.appendChild(stratCard);

    // 分类尺寸规则
    const ruleCard = div("buchi-bf-card");
    ruleCard.style.marginTop = "12px";
    ruleCard.appendChild(div("buchi-bf-section-title", "节点分类尺寸规则"));
    const table = el("table", "buchi-bf-table");
    const rows = [
      { kind: "compact", tag: "紧凑型", desc: "Reroute、Primitive、Seed、无控件节点", rule: "最小尺寸，紧凑排布" },
      { kind: "standard", tag: "标准型", desc: "模型加载、采样器、普通处理节点", rule: "按标题+控件计算" },
      { kind: "content", tag: "内容型", desc: "长提示词、多控件、复杂参数节点", rule: "加宽加高，容纳内容" },
      { kind: "display", tag: "展示型", desc: "图片/视频预览节点", rule: "大幅加高，预留预览区" },
    ];
    for (const r of rows) {
      const tr = document.createElement("tr");
      const tdTag = document.createElement("td");
      tdTag.appendChild(el("span", "buchi-bf-tag " + r.kind, r.tag));
      tr.appendChild(tdTag);
      tr.appendChild(el("td", "", r.desc));
      tr.appendChild(el("td", "", r.rule));
      table.appendChild(tr);
    }
    ruleCard.appendChild(table);
    root.appendChild(ruleCard);

    // 保护规则
    const protectCard = div("buchi-bf-card");
    protectCard.style.marginTop = "12px";
    protectCard.appendChild(div("buchi-bf-section-title", "特殊节点保护"));
    const protectList = div("");
    const items = [
      "子图（Subgraph）节点保持原尺寸，不强制压缩",
      "内容超长节点不截断，优先加高加宽",
      "预览/展示节点预留充足空间",
      "尺寸上限：宽 ≤ 720px，高 ≤ 1200px，防止异常超大",
    ];
    for (const it of items) {
      const row = div("buchi-bf-check");
      row.style.padding = "4px 0";
      row.innerHTML = "✓ ";
      row.appendChild(document.createTextNode(it));
      protectList.appendChild(row);
    }
    protectCard.appendChild(protectList);
    root.appendChild(protectCard);

    // 底部
    const actions = div("buchi-bf-footer-bar");
    actions.appendChild(div("spacer"));
    const btnApply = btn("buchi-bf-btn primary", "按此策略生成方案");
    btnApply.appendChild(icon("spark"));
    btnApply.addEventListener("click", () => {
      const r = p.computePreview({ sizeStrategy: p.state.sizeStrategy });
      if (r) { p.state.currentResult = r; toast("已按「" + p.state.sizeStrategy + "」策略生成方案", "success"); }
    });
    actions.appendChild(btnApply);
    root.appendChild(actions);

    this._select(p.state.sizeStrategy);
  }

  _select(id) {
    this.panel.state.sizeStrategy = id;
    for (const k in this.strategyBtns) {
      this.strategyBtns[k].classList.toggle("selected", k === id);
    }
  }
}
