// preview.js —— 工作流预览渲染器（真实工作流 → SVG 缩略图）
// 把 buildLayout 的结果渲染成 SVG，供「多方案预览」「方案卡片」等视图复用。
// 用真实数据渲染节点框、分区背景框、连线，不造假。

import { analyzeRegions, regionColor, regionTitle } from "../core/analyzer.js";

// 渲染整张工作流的 SVG 缩略图
// @param graphData {nodes, links}
// @param layout {groups, positions, sizes, regionById}
// @returns svg element
export function renderWorkflowSVG(graphData, layout, opts = {}) {
  const nodes = graphData.nodes || [];
  const links = graphData.links || [];
  const positions = layout.positions || {};
  const sizes = layout.sizes || {};
  const groups = layout.groups || [];

  // 计算画布边界
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id in positions) {
    const p = positions[id], s = sizes[id];
    if (!p || !s) continue;
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + s.w); maxY = Math.max(maxY, p.y + s.h);
  }
  if (minX === Infinity) { minX = 0; minY = 0; maxX = 800; maxY = 400; }
  const PAD = 24;
  const W = Math.max(maxX - minX + PAD * 2, 200);
  const H = Math.max(maxY - minY + PAD * 2, 120);

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  const tx = (x) => x - minX + PAD;
  const ty = (y) => y - minY + PAD;

  const defs = document.createElementNS(ns, "defs");
  const grid = document.createElementNS(ns, "pattern");
  grid.setAttribute("id", "bfgrid");
  grid.setAttribute("width", "24"); grid.setAttribute("height", "24");
  grid.setAttribute("patternUnits", "userSpaceOnUse");
  const gcell = document.createElementNS(ns, "path");
  gcell.setAttribute("d", "M24 0H0V24");
  gcell.setAttribute("fill", "none");
  gcell.setAttribute("stroke", "rgba(255,255,255,0.04)");
  gcell.setAttribute("stroke-width", "1");
  grid.appendChild(gcell);
  defs.appendChild(grid);
  svg.appendChild(defs);

  // 背景
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", W); bg.setAttribute("height", H);
  bg.setAttribute("fill", "#0d0f13");
  svg.appendChild(bg);
  const bgGrid = document.createElementNS(ns, "rect");
  bgGrid.setAttribute("width", W); bgGrid.setAttribute("height", H);
  bgGrid.setAttribute("fill", "url(#bfgrid)");
  svg.appendChild(bgGrid);

  // 分区框（group）
  for (const g of groups) {
    const [bx, by, bw, bh] = g.bbox || [0, 0, 0, 0];
    if (!bw || !bh) continue;
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", tx(bx)); rect.setAttribute("y", ty(by));
    rect.setAttribute("width", bw); rect.setAttribute("height", bh);
    rect.setAttribute("rx", "8");
    rect.setAttribute("fill", hexToRgba(g.color, 0.10));
    rect.setAttribute("stroke", hexToRgba(g.color, 0.5));
    rect.setAttribute("stroke-width", "1.5");
    rect.setAttribute("stroke-dasharray", "5 3");
    svg.appendChild(rect);
    // 标题
    const t = document.createElementNS(ns, "text");
    t.setAttribute("x", tx(bx) + 8); t.setAttribute("y", ty(by) + 16);
    t.setAttribute("fill", g.color);
    t.setAttribute("font-size", "10");
    t.setAttribute("font-weight", "600");
    t.setAttribute("font-family", "sans-serif");
    t.textContent = g.title || "";
    svg.appendChild(t);
  }

  // 连线
  const byId = {};
  for (const n of nodes) byId[n.id] = n;
  for (const l of links) {
    if (!Array.isArray(l)) continue;
    const from = l[1], to = l[3];
    const a = positions[from], b = positions[to];
    if (!a || !b) continue;
    const sa = sizes[from], sb = sizes[to];
    const ax = tx(a.x + (sa?.w || 0) / 2), ay = ty(a.y + (sa?.h || 0) / 2);
    const bx = tx(b.x + (sb?.w || 0) / 2), by2 = ty(b.y + (sb?.h || 0) / 2);
    const line = document.createElementNS(ns, "path");
    line.setAttribute("d", `M${ax} ${ay} C${ax} ${(ay + by2) / 2}, ${bx} ${(ay + by2) / 2}, ${bx} ${by2}`);
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "rgba(160,170,190,0.30)");
    line.setAttribute("stroke-width", "1");
    svg.appendChild(line);
  }

  // 节点框
  for (const n of nodes) {
    const p = positions[n.id], s = sizes[n.id];
    if (!p || !s) continue;
    const color = regionColor(layout.regionById?.[n.id] || "unknown");
    const g = document.createElementNS(ns, "g");
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", tx(p.x)); rect.setAttribute("y", ty(p.y));
    rect.setAttribute("width", s.w); rect.setAttribute("height", s.h);
    rect.setAttribute("rx", "5");
    rect.setAttribute("fill", "#1b1e24");
    rect.setAttribute("stroke", hexToRgba(color, 0.55));
    rect.setAttribute("stroke-width", "1");
    g.appendChild(rect);
    // 标题色条
    const bar = document.createElementNS(ns, "rect");
    bar.setAttribute("x", tx(p.x)); bar.setAttribute("y", ty(p.y));
    bar.setAttribute("width", s.w); bar.setAttribute("height", "3");
    bar.setAttribute("rx", "2");
    bar.setAttribute("fill", color);
    g.appendChild(bar);
    // 节点标题文字
    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", tx(p.x) + 6); label.setAttribute("y", ty(p.y) + 14);
    label.setAttribute("fill", "#c6cbd4");
    label.setAttribute("font-size", "8");
    label.setAttribute("font-family", "sans-serif");
    const name = (n.title || n.type || String(n.id));
    label.textContent = name.length > 18 ? name.slice(0, 18) + "…" : name;
    g.appendChild(label);
    svg.appendChild(g);
  }

  return svg;
}

// 方案卡片用的迷你缩略图（抽象示意，非真实数据）
export function schemeThumbSVG(schemeId, accent = "#5b8cff") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 160 84");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", "160"); bg.setAttribute("height", "84");
  bg.setAttribute("fill", "#0d0f13"); bg.setAttribute("rx", "4");
  svg.appendChild(bg);

  const rect = (x, y, w, h, fill, stroke) => {
    const r = document.createElementNS(ns, "rect");
    r.setAttribute("x", x); r.setAttribute("y", y);
    r.setAttribute("width", w); r.setAttribute("height", h);
    r.setAttribute("fill", fill); r.setAttribute("stroke", stroke || "none");
    r.setAttribute("stroke-width", "1"); r.setAttribute("rx", "2");
    svg.appendChild(r);
  };
  const line = (x1, y1, x2, y2) => {
    const l = document.createElementNS(ns, "line");
    l.setAttribute("x1", x1); l.setAttribute("y1", y1);
    l.setAttribute("x2", x2); l.setAttribute("y2", y2);
    l.setAttribute("stroke", "rgba(160,170,190,0.35)"); l.setAttribute("stroke-width", "1");
    svg.appendChild(l);
  };

  const nodeFill = "#2a2e38";
  const nodeStroke = accent;

  if (schemeId === "flow") {
    // 横向：3列 × 3行
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) {
      rect(10 + c * 50, 12 + r * 22, 36, 14, nodeFill, nodeStroke);
    }
    for (let c = 0; c < 2; c++) line(46 + c * 50, 26, 60 + c * 50, 26);
  } else if (schemeId === "vertical") {
    // 纵向：3行 × 3列
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      rect(10 + c * 50, 10 + r * 22, 36, 14, nodeFill, nodeStroke);
    }
    for (let r = 0; r < 2; r++) line(28, 24 + r * 22, 28, 32 + r * 22);
  } else if (schemeId === "card") {
    // 卡片：2×2 大卡片，每个含 2 小节点
    const cards = [[12, 10], [84, 10], [12, 46], [84, 46]];
    for (const [cx, cy] of cards) {
      rect(cx, cy, 62, 28, "rgba(91,140,255,0.08)", accent);
      rect(cx + 6, cy + 8, 22, 12, nodeFill, nodeStroke);
      rect(cx + 32, cy + 8, 22, 12, nodeFill, nodeStroke);
    }
  } else if (schemeId === "dense") {
    // 高密度：4×4 小节点
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      rect(8 + c * 38, 8 + r * 19, 30, 13, nodeFill, nodeStroke);
    }
  } else if (schemeId === "showcase") {
    // 展示：3 行大区块，每块横排节点
    for (let r = 0; r < 3; r++) {
      rect(10, 8 + r * 26, 140, 20, "rgba(91,140,255,0.07)", accent);
      for (let c = 0; c < 4; c++) rect(16 + c * 32, 12 + r * 26, 26, 12, nodeFill, nodeStroke);
    }
  } else if (schemeId === "minimal") {
    // 极简：稀疏少量节点，保留错落感
    rect(16, 16, 34, 14, nodeFill, nodeStroke);
    rect(70, 38, 34, 14, nodeFill, nodeStroke);
    rect(118, 10, 30, 14, nodeFill, nodeStroke);
    rect(16, 52, 30, 14, nodeFill, nodeStroke);
    rect(118, 50, 30, 14, nodeFill, nodeStroke);
    line(50, 23, 70, 45); line(104, 45, 118, 17); line(31, 52, 31, 30); line(133, 50, 133, 24);
  }
  return svg;
}

function hexToRgba(hex, alpha) {
  const h = (hex || "#888").replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
