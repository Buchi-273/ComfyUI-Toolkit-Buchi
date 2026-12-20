// views/about.js —— 关于

import { el, div, btn, icon } from "../ui-kit.js";

export class AboutView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._build();
  }

  onEnter() {}

  _build() {
    const root = this.el;
    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "关于"));
    head.appendChild(el("div", "buchi-bf-view-desc", "智能工作流整理美化 · 隔离原型"));
    root.appendChild(head);

    const card = div("buchi-bf-card");
    const info = [
      ["产品", "智能工作流整理美化（Workflow Beautifier）"],
      ["定位", "ComfyUI 统一资源管理工具的一部分"],
      ["阶段", "P1 隔离原型"],
      ["运行环境", "8199 隔离端口，未接入正式插件"],
      ["安全保证", "仅调整节点位置/尺寸/Group 视觉属性，不改变节点结构、连接与参数"],
      ["作者", "Buchi / 不吃谢谢"],
      ["官方仓库", "https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi"],
      ["授权许可", "个人免费 / 非商业使用；禁止倒卖、收费打包及未授权商用（详见 LICENSE）"],
    ];
    const table = el("table", "buchi-bf-table");
    for (const [k, v] of info) {
      const tr = document.createElement("tr");
      tr.appendChild(el("td", "", k));
      tr.appendChild(el("td", "", v));
      table.appendChild(tr);
    }
    card.appendChild(table);
    root.appendChild(card);

    const noteCard = div("buchi-bf-card");
    noteCard.style.marginTop = "12px";
    noteCard.appendChild(div("buchi-bf-section-title", "设计说明"));
    noteCard.appendChild(el("div", "buchi-bf-field-hint",
      "本界面是一套完整的专业工具界面，包含概览、布局方案、多方案预览、分区编辑、节点尺寸、高级设置、历史记录、关于八个功能界面。"));
    root.appendChild(noteCard);
  }
}

