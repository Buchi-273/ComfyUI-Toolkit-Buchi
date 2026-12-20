// views/scheme.js —— 布局方案选择界面（六种方案视觉卡片）

import { el, div, btn, icon, toast } from "../ui-kit.js";
import { SCHEMES } from "../../core/layout.js";
import { schemeThumbSVG } from "../preview.js";

export class SchemeView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this.cards = {};
    this._build();
  }

  onEnter() {}

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "布局方案"));
    head.appendChild(el("div", "buchi-bf-view-desc", "六种布局方案，各有明确的布局策略差异。选择最适合你工作流结构的一种。"));
    root.appendChild(head);

    const grid = div("buchi-bf-scheme-grid");
    for (const s of SCHEMES) {
      grid.appendChild(this._card(s));
    }
    root.appendChild(grid);

    // 操作区
    const actions = div("buchi-bf-footer-bar");
    actions.appendChild(div("spacer"));
    const btnUse = btn("buchi-bf-btn primary", "使用此方案");
    btnUse.appendChild(icon("check"));
    btnUse.addEventListener("click", () => this._use());
    const btnPreview = btn("buchi-bf-btn", "预览效果");
    btnPreview.addEventListener("click", () => {
      p.navigate("preview");
    });
    actions.appendChild(btnPreview);
    actions.appendChild(btnUse);
    root.appendChild(actions);

    this._select(p.state.scheme);
  }

  _card(s) {
    const p = this.panel;
    const card = div("buchi-bf-scheme-card");
    card.dataset.scheme = s.id;

    // 缩略图
    const thumb = div("buchi-bf-scheme-thumb");
    thumb.appendChild(schemeThumbSVG(s.id));
    card.appendChild(thumb);

    // 选中勾
    const check = div("buchi-bf-scheme-check", "✓");
    card.appendChild(check);

    // 正文
    const body = div("buchi-bf-scheme-body");
    const nameRow = div("buchi-bf-scheme-name");
    nameRow.appendChild(el("span", "", s.name));
    nameRow.appendChild(el("span", "buchi-bf-scheme-en", s.en));
    body.appendChild(nameRow);
    body.appendChild(el("div", "buchi-bf-scheme-desc", s.desc));
    body.appendChild(el("div", "buchi-bf-scheme-scene", "适用：" + s.scene));
    card.appendChild(body);

    card.addEventListener("click", () => this._select(s.id));
    this.cards[s.id] = card;
    return card;
  }

  _select(id) {
    this.panel.state.scheme = id;
    for (const k in this.cards) {
      this.cards[k].classList.toggle("selected", k === id);
    }
  }

  _use() {
    const s = SCHEMES.find((x) => x.id === this.panel.state.scheme);
    toast(`已选择「${s.name}」`, "success");
    // 直接生成预览，供下一步应用
    const r = this.panel.computePreview({ scheme: this.panel.state.scheme });
    if (r) {
      this.panel.state.currentResult = r;
      toast(`已生成「${s.name}」预览，可到「多方案预览」查看或直接应用`, "info");
    }
  }
}
