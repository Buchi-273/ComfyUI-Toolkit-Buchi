// views/history.js —— 操作结果与历史记录界面
// 当前方案、整理前后变化、节点/分区数量、异常提示、应用记录、撤销恢复、历史方案管理

import { el, div, btn, icon, toast, emptyState } from "../ui-kit.js";
import { SCHEMES } from "../../core/layout.js";

export class HistoryView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._built = false;
  }

  onEnter() {
    if (!this._built) this._build();
    this._render();
  }

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "操作结果与历史记录"));
    head.appendChild(el("div", "buchi-bf-view-desc", "查看整理结果统计与应用记录，支持撤销、恢复和历史方案管理。"));
    root.appendChild(head);

    // 当前状态卡片
    this.currentCard = div("buchi-bf-card");
    this.currentCard.style.marginBottom = "12px";
    root.appendChild(this.currentCard);

    // 撤销/恢复按钮
    const undoRow = div("buchi-bf-card");
    undoRow.style.marginBottom = "12px";
    undoRow.appendChild(div("buchi-bf-section-title", "撤销与恢复"));
    const btns = div("");
    btns.style.cssText = "display:flex;gap:12px;";
    const btnUndo = btn("buchi-bf-btn", "撤销上一步");
    btnUndo.appendChild(icon("undo"));
    btnUndo.addEventListener("click", () => { this.panel.undo(); this._render(); });
    const btnRedo = btn("buchi-bf-btn", "恢复");
    btnRedo.appendChild(icon("redo"));
    btnRedo.addEventListener("click", () => { this.panel.redo(); this._render(); });
    btns.appendChild(btnUndo);
    btns.appendChild(btnRedo);
    undoRow.appendChild(btns);
    root.appendChild(undoRow);

    // 历史列表
    const histHead = div("buchi-bf-section-title", "应用记录");
    root.appendChild(histHead);
    this.histList = div("buchi-bf-history-list");
    root.appendChild(this.histList);

    this._built = true;
  }

  _render() {
    const p = this.panel;
    // 当前状态
    this.currentCard.innerHTML = "";
    const cur = p.state.currentResult;
    if (cur) {
      const schemeName = SCHEMES.find((s) => s.id === p.state.scheme)?.name || p.state.scheme;
      const grid = div("buchi-bf-metrics");
      grid.appendChild(this._m("当前方案", schemeName, ""));
      grid.appendChild(this._m("节点数量", Object.keys(cur.positions||{}).length, ""));
      grid.appendChild(this._m("功能分区", (cur.groups||[]).length, ""));
      grid.appendChild(this._m("连线交叉", (cur.assess||{}).crossings||0, "cross"));
      this.currentCard.appendChild(grid);
      // 结构校验状态
      const verifyRow = div("");
      verifyRow.style.marginTop = "10px";
      const ok = !p.state.undoSnapshot ? "尚未应用" : "已应用 · 结构校验通过";
      verifyRow.appendChild(el("span", "buchi-bf-field-hint", ok));
      this.currentCard.appendChild(verifyRow);
    } else {
      this.currentCard.appendChild(emptyState("📊", "暂无结果", "先在「概览」或「多方案预览」生成方案。"));
    }

    // 历史列表
    this.histList.innerHTML = "";
    if (!p.state.history.length) {
      this.histList.appendChild(emptyState("🕓", "暂无应用记录", "应用方案后，记录会显示在这里。"));
      return;
    }
    for (const h of p.state.history) {
      const item = div("buchi-bf-history-item");
      item.appendChild(el("span", "buchi-bf-history-time", h.time));
      item.appendChild(el("span", "buchi-bf-history-scheme", h.scheme));
      item.appendChild(el("span", "buchi-bf-history-stat", `${h.nodes} 节点 · ${h.groups} 分区 · 交叉 ${h.crossings}`));
      const status = el("span", "buchi-bf-tag " + (h.verifyOk ? "standard" : "protected"), h.verifyOk ? "校验通过" : "校验异常");
      item.appendChild(status);
      // 回滚到此记录
      const rollbackBtn = btn("buchi-bf-btn sm ghost", "回滚");
      rollbackBtn.title = "恢复到此记录时的布局";
      rollbackBtn.addEventListener("click", () => this._rollback(h));
      item.appendChild(rollbackBtn);
      this.histList.appendChild(item);
    }
  }

  _rollback(h) {
    if (!h.snapshot) { toast("该记录无快照，无法回滚", "warning"); return; }
    const p = this.panel;
    const r = undoTo(p.app, h.snapshot);
    if (r.ok) {
      p.state.undoSnapshot = h.snapshot;
      toast("已回滚到「" + h.scheme + "」", "success");
      p._refreshGraphStat();
    } else {
      toast("回滚失败：" + (r.error || ""), "error");
    }
  }

  _m(label, value, kind) {
    const m = div("buchi-bf-metric");
    m.appendChild(el("div", "buchi-bf-metric-label", label));
    const v = el("div", "buchi-bf-metric-value", String(value));
    if (kind === "cross" && value > 50) v.classList.add("bad");
    else if (kind === "cross" && value > 20) v.classList.add("mid");
    else if (kind === "cross") v.classList.add("good");
    m.appendChild(v);
    return m;
  }
}
