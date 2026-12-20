// views/region.js —— 工作流分区编辑界面
// 自动识别区域列表 + 改名 + 改色 + 合并/拆分 + 未识别节点管理

import { el, div, btn, icon, toast, modal, emptyState, demoBadge } from "../ui-kit.js";
import { analyzeRegions, classifyConfidence, REGION_META, regionColor, regionTitle } from "../../core/analyzer.js";

const COLOR_OPTIONS = [
  "#5b8cff", "#e45756", "#f58518", "#54a24b", "#72b7b2", "#9d7660",
  "#eeca3b", "#b279a2", "#ff9da6", "#7c6cff", "#58a6ff", "#bab0ac",
];

export class RegionView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this.regions = null; // { region: {title, color, nodes:[id], custom:bool} }
    this._built = false;
  }

  onEnter() {
    if (!this._built) this._build();
    this._analyze();
  }

  _build() {
    const p = this.panel;
    const root = this.el;

    const head = div("buchi-bf-view-head");
    head.appendChild(el("div", "buchi-bf-view-title", "工作流分区编辑"));
    head.appendChild(el("div", "buchi-bf-view-desc", "查看自动识别的功能区域，可修改名称、颜色，合并或拆分区域，管理未识别节点。"));
    root.appendChild(head);

    // 工具栏
    const toolbar = div("buchi-bf-card");
    toolbar.style.cssText = "display:flex;align-items:center;gap:12px;flex-wrap:wrap;";
    const reBtn = btn("buchi-bf-btn", "重新识别");
    reBtn.appendChild(icon("spark"));
    reBtn.addEventListener("click", () => this._analyze());
    toolbar.appendChild(reBtn);
    toolbar.appendChild(el("span", "buchi-bf-field-hint", "识别基于节点类型 + 连接语义，不确定节点进入待分类。"));
    root.appendChild(toolbar);

    this.list = div("buchi-bf-region-list");
    this.list.style.marginTop = "12px";
    root.appendChild(this.list);

    // 底部
    const actions = div("buchi-bf-footer-bar");
    actions.appendChild(div("spacer"));
    const btnSave = btn("buchi-bf-btn primary", "保存分区设置");
    btnSave.addEventListener("click", () => this._save());
    actions.appendChild(btnSave);
    root.appendChild(actions);

    this._built = true;
  }

  _analyze() {
    const p = this.panel;
    let graphData;
    try { graphData = p.app.graph.serialize(); } catch (e) { graphData = null; }
    if (!graphData || !(graphData.nodes || []).length) {
      this.list.innerHTML = "";
      this.list.appendChild(emptyState("📄", "当前画布为空", "请先打开工作流。"));
      return;
    }

    const regionById = analyzeRegions(graphData);
    // 按 region 聚合
    const map = {};
    const byId = {};
    for (const n of graphData.nodes) byId[n.id] = n;
    for (const n of graphData.nodes) {
      const r = regionById[n.id] || "unknown";
      if (!map[r]) map[r] = { region: r, nodes: [] };
      map[r].nodes.push(n);
    }
    // 排序
    const ORDER = ["model","prompt","lora","image_input","controlnet","inpaint","sampler","vae","latent","upscale","postprocess","video","output","reroute","note","unknown"];
    const regions = {};
    let seq = 1;
    for (const r of ORDER) {
      if (map[r]) {
        const meta = REGION_META[r] || REGION_META.unknown;
        regions[r] = {
          region: r,
          title: regionTitle(r, seq++),
          color: regionColor(r),
          count: map[r].nodes.length,
          nodeIds: map[r].nodes.map((n) => n.id),
          // 区域置信度：取该区域节点平均置信度（unknown 为 0）
          confidence: r === "unknown" ? 0 : Math.round(map[r].nodes.reduce((s, n) => s + classifyConfidence(n.type), 0) / map[r].nodes.length),
        };
      }
    }
    this.regions = regions;
    this._nodeMap = byId;
    this._graphData = graphData;
    this._renderList();
  }

  _renderList() {
    this.list.innerHTML = "";
    if (!this.regions || Object.keys(this.regions).length === 0) {
      this.list.appendChild(emptyState("📦", "无识别区域"));
      return;
    }
    for (const key in this.regions) {
      this.list.appendChild(this._regionItem(key, this.regions[key]));
    }
  }

  _regionItem(key, r) {
    const item = div("buchi-bf-region-item");
    // 色块
    const swatch = div("buchi-bf-region-swatch");
    swatch.style.background = r.color;
    swatch.style.cursor = "pointer";
    swatch.title = "点击修改颜色";
    swatch.addEventListener("click", () => this._pickColor(key, swatch));
    item.appendChild(swatch);

    // 名称
    const name = el("span", "buchi-bf-region-name", r.title);
    name.title = "点击重命名";
    name.style.cursor = "text";
    name.addEventListener("click", () => this._rename(key, name));
    item.appendChild(name);

    // 节点数
    item.appendChild(el("span", "buchi-bf-region-count", r.count + " 节点"));

    // 置信度
    if (r.confidence > 0) {
      const conf = el("span", "buchi-bf-tag " + (r.confidence >= 80 ? "standard" : r.confidence >= 50 ? "content" : "protected"),
        "置信 " + r.confidence + "%");
      conf.title = "自动识别置信度";
      item.appendChild(conf);
    } else if (r.region === "unknown") {
      const conf = el("span", "buchi-bf-tag protected", "待确认");
      conf.title = "无法自动识别，请手动指派";
      item.appendChild(conf);
    }

    // 操作按钮
    const actions = div("buchi-bf-region-actions");
    const assignBtn = btn("buchi-bf-btn sm ghost", "指派");
    assignBtn.title = "手动指派节点到此区域";
    assignBtn.addEventListener("click", () => this._assign(key));
    const mergeBtn = btn("buchi-bf-btn sm ghost", "合并");
    mergeBtn.title = "合并到相邻区域";
    mergeBtn.addEventListener("click", () => this._merge(key));
    const splitBtn = btn("buchi-bf-btn sm ghost", "拆分");
    splitBtn.title = "拆分此区域";
    splitBtn.addEventListener("click", () => this._split(key));
    actions.appendChild(assignBtn);
    actions.appendChild(mergeBtn);
    actions.appendChild(splitBtn);
    item.appendChild(actions);

    return item;
  }

  _pickColor(key, swatch) {
    const r = this.regions[key];
    const body = div("");
    body.appendChild(el("div", "buchi-bf-field-label", "选择区域颜色"));
    body.appendChild(el("div", "buchi-bf-field-hint", "颜色用于背景框与节点标识"));
    const row = div("buchi-bf-color-row");
    row.style.marginTop = "12px";
    for (const c of COLOR_OPTIONS) {
      const s = div("buchi-bf-color-swatch");
      s.style.background = c;
      if (c === r.color) s.classList.add("active");
      s.addEventListener("click", () => {
        r.color = c;
        swatch.style.background = c;
        modalInst.close();
      });
      row.appendChild(s);
    }
    body.appendChild(row);
    const modalInst = modal({ title: "修改颜色 · " + r.title, body });
  }

  _rename(key, nameEl) {
    const r = this.regions[key];
    const body = div("");
    const input = el("input", "buchi-bf-input");
    input.value = r.title;
    body.appendChild(input);
    body.appendChild(el("div", "buchi-bf-field-hint", "输入新的区域标题（支持中英双语）"));
    const saveBtn = btn("buchi-bf-btn primary sm", "确定");
    saveBtn.addEventListener("click", () => {
      const v = input.value.trim();
      if (v) { r.title = v; nameEl.textContent = v; }
      modalInst.close();
    });
    const modalInst = modal({ title: "重命名区域", body, foot: [saveBtn] });
    input.focus();
  }

  _merge(key) {
    const r = this.regions[key];
    const others = Object.keys(this.regions).filter((k) => k !== key);
    if (!others.length) { toast("没有可合并的区域", "warning"); return; }
    const body = div("");
    body.appendChild(el("div", "buchi-bf-field-label", "合并到哪个区域？"));
    const sel = el("select", "buchi-bf-select");
    sel.style.marginTop = "8px";
    for (const k of others) {
      const o = document.createElement("option");
      o.value = k; o.textContent = this.regions[k].title;
      sel.appendChild(o);
    }
    body.appendChild(sel);
    body.appendChild(el("div", "buchi-bf-field-hint", "合并后节点并入目标区域，原区域移除"));
    const ok = btn("buchi-bf-btn primary sm", "合并");
    ok.addEventListener("click", () => {
      const target = this.regions[sel.value];
      target.count += r.count;
      target.nodeIds = target.nodeIds.concat(r.nodeIds);
      delete this.regions[key];
      this._renderList();
      toast("已合并区域", "success");
      modalInst.close();
    });
    const modalInst = modal({ title: "合并区域 · " + r.title, body, foot: [ok] });
  }

  _split(key) {
    const r = this.regions[key];
    if (r.count < 2) { toast("该区域只有 1 个节点，无法拆分", "warning"); return; }
    const body = div("");
    body.appendChild(el("div", "buchi-bf-field-label", "将前几个节点拆出为新区域？"));
    const input = el("input", "buchi-bf-input");
    input.type = "number";
    input.min = "1"; input.max = String(r.count - 1);
    input.value = "1";
    input.style.marginTop = "8px";
    body.appendChild(input);
    const ok = btn("buchi-bf-btn primary sm", "拆分");
    ok.addEventListener("click", () => {
      let n = parseInt(input.value, 10);
      if (isNaN(n) || n < 1 || n >= r.count) { toast("数量无效", "error"); return; }
      const newKey = key + "_split" + Date.now();
      this.regions[newKey] = {
        region: newKey,
        title: r.title + "（拆分）",
        color: r.color,
        count: n,
        nodeIds: r.nodeIds.slice(0, n),
      };
      r.count -= n;
      r.nodeIds = r.nodeIds.slice(n);
      this._renderList();
      toast("已拆分区域", "success");
      modalInst.close();
    });
    const modalInst = modal({ title: "拆分区域 · " + r.title, body, foot: [ok] });
  }

  _save() {
    this.panel.saveRegions(this.regions);
    toast("分区设置已保存", "success");
  }

  // 手动指派节点到某区域（管理待分类/未识别节点）
  _assign(key) {
    if (!this._graphData) { toast("请先识别分区", "warning"); return; }
    // 列出所有节点，勾选要加入此区域的
    const nodes = this._graphData.nodes || [];
    const body = div("");
    body.appendChild(el("div", "buchi-bf-field-label", "勾选要加入「" + this.regions[key].title + "」的节点"));
    body.appendChild(el("div", "buchi-bf-field-hint", "用于把待分类或误分类的节点手动归入正确区域"));
    const list = div("");
    list.style.cssText = "max-height:260px;overflow-y:auto;margin-top:8px;display:flex;flex-direction:column;gap:4px;";
    for (const n of nodes) {
      const label = el("label", "buchi-bf-check");
      label.style.padding = "3px 0";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = String(n.id);
      cb.checked = this.regions[key].nodeIds.includes(n.id);
      const name = (n.title || n.type || String(n.id));
      label.appendChild(cb);
      label.appendChild(el("span", "", `#${n.id} · ${name.length > 32 ? name.slice(0, 32) + "…" : name}`));
      list.appendChild(label);
    }
    body.appendChild(list);
    const ok = btn("buchi-bf-btn primary sm", "确定指派");
    ok.addEventListener("click", () => {
      const checked = [];
      list.querySelectorAll("input:checked").forEach((c) => checked.push(Number(c.value)));
      // 从其他区域移除这些节点
      for (const k in this.regions) {
        this.regions[k].nodeIds = this.regions[k].nodeIds.filter((id) => !checked.includes(id));
        this.regions[k].count = this.regions[k].nodeIds.length;
      }
      // 加入目标区域
      const target = this.regions[key];
      for (const id of checked) if (!target.nodeIds.includes(id)) target.nodeIds.push(id);
      target.count = target.nodeIds.length;
      // 清理空区域
      for (const k in this.regions) {
        if (this.regions[k].count === 0) delete this.regions[k];
      }
      this._renderList();
      toast("已指派 " + checked.length + " 个节点", "success");
      modalInst.close();
    });
    const modalInst = modal({ title: "指派节点 · " + this.regions[key].title, body, foot: [ok] });
  }
}
