// layout.js —— 自动分区 + 六种布局方案 + 连线优化 + 高级参数（隔离原型 P1）
//
// 六种方案（布局策略本质差异，不只是颜色不同）：
//   flow       横向流程式：按数据流从左到右分层，突出执行流程
//   vertical   纵向流程式：按数据流从上到下分层，突出执行流程
//   card       模块卡片式：按功能区域聚成卡片网格，突出模块结构
//   dense      紧凑高密度式：最小间距高密度网格，最大化利用空间
//   showcase   专业展示式：区域纵向排布 + 舒展间距 + 突出标题
//   minimal    极简原生式：最小干预，仅微调对齐与去重叠，保留原有布局
//
// 输出统一：{ groups:[{title,region,color,bbox,nodes:[id]}], positions:{id:{x,y}}, sizes:{id:{w,h}}, regionById, layerById }

import { analyzeRegions, regionTitle, regionColor } from "./analyzer.js";
import { computeNodeSize } from "./sizing.js";

const GAP = 30;          // 默认节点间距
const GROUP_PAD = 24;    // group 内边距

// 六种方案的元信息（供 UI 卡片展示）
export const SCHEMES = [
  { id: "flow",     name: "横向流程式", en: "HORIZONTAL FLOW", desc: "按数据流从左到右分层，主流程一目了然", scene: "强调执行顺序、步骤清晰的线性工作流", direction: "lr" },
  { id: "vertical", name: "纵向流程式", en: "VERTICAL FLOW",   desc: "按数据流从上到下分层，适合窄屏或竖版展示", scene: "长链路、纵向叙事、竖屏预览", direction: "tb" },
  { id: "card",     name: "模块卡片式", en: "MODULE CARDS",    desc: "功能区域聚成独立卡片网格，模块化结构清晰", scene: "多模块并行、分区明显的复合工作流", direction: "lr" },
  { id: "dense",    name: "紧凑高密度式", en: "DENSE GRID",    desc: "最小间距高密度排布，最大化利用画布空间", scene: "超大工作流、节点密集、追求信息密度", direction: "lr" },
  { id: "showcase", name: "专业展示式", en: "SHOWCASE",        desc: "区域纵向排布、舒展间距、标题突出，适合展示分享", scene: "对外演示、截图分享、教学讲解", direction: "tb" },
  { id: "minimal",  name: "极简原生式", en: "MINIMAL",         desc: "最小干预，仅去重叠与对齐，最大限度保留原布局", scene: "已有精心布局、只想微调对齐", direction: "lr" },
];

/**
 * 计算拓扑分层（Sugiyama 简化：BFS 最长路分层）。
 * 返回 nodeId -> layer（整数，沿主方向递增）。
 */
export function computeLayers(graphData) {
  const nodes = graphData.nodes || [];
  const links = graphData.links || [];
  const layer = {};
  const inDegree = {};
  const adj = {};
  const byId = {};
  for (const n of nodes) { byId[n.id] = n; inDegree[n.id] = 0; adj[n.id] = []; }

  for (const l of links) {
    if (!Array.isArray(l)) continue;
    const from = l[1], to = l[3];
    if (byId[from] && byId[to]) {
      adj[from].push(to);
      inDegree[to] = (inDegree[to] || 0) + 1;
    }
  }
  const queue = nodes.filter((n) => (inDegree[n.id] || 0) === 0).map((n) => n.id);
  const inDeg = { ...inDegree };
  for (const id of queue) layer[id] = 0;
  const q = [...queue];
  while (q.length) {
    const id = q.shift();
    for (const to of (adj[id] || [])) {
      inDeg[to]--;
      layer[to] = Math.max(layer[to] || 0, (layer[id] || 0) + 1);
      if (inDeg[to] === 0) q.push(to);
    }
  }
  for (const n of nodes) if (layer[n.id] === undefined) layer[n.id] = 0;
  return layer;
}

/**
 * 主入口：根据方案与高级参数生成完整布局结果。
 * @param {object} graphData serialize 结果
 * @param {object} opts {
 *   scheme, sizeStrategy, autoGroup, resize, optimizeLinks,
 *   direction:"lr"|"tb", gap:number, moduleGap:number, align:"top"|"center"|"left",
 *   protectGroups:bool, handleReroute:"preserve"|"inline"
 * }
 */
export function buildLayout(graphData, opts = {}) {
  const scheme = opts.scheme || "flow";
  const sizeStrategy = opts.sizeStrategy || "balanced";
  const autoGroup = opts.autoGroup !== false;
  const resize = opts.resize !== false;
  const direction = opts.direction || "lr";
  const gap = opts.gap != null ? opts.gap : GAP;
  const moduleGap = opts.moduleGap != null ? opts.moduleGap : GAP * 2;
  const align = opts.align || "top";
  const protectGroups = opts.protectGroups !== false;

  let nodes = graphData.nodes || [];

  // 范围过滤：只整理选中节点（其余节点保持原位，但尺寸仍可重算？——原型：位置不参与重排）
  const selectedIds = graphData.__selectedIds || null;
  const selSet = selectedIds ? new Set(selectedIds) : null;
  let activeNodes = nodes;
  if (selSet && selSet.size) {
    activeNodes = nodes.filter((n) => selSet.has(Number(n.id)));
    if (!activeNodes.length) activeNodes = nodes; // 保险：无匹配则全量
  }

  const regionById = analyzeRegions(graphData);

  // 自定义区域覆盖（分区编辑保存的结果）
  if (opts.customRegions) {
    applyCustomRegions(regionById, opts.customRegions, nodes);
  }

  const layerById = computeLayers(graphData);

  const sizes = {};
  for (const n of nodes) {
    const origW = (n.size && n.size[0]) || 220;
    const origH = (n.size && n.size[1]) || 100;
    if (resize) {
      const calc = computeNodeSize(n, sizeStrategy);
      // 保护已有自定义大节点（如带预览图/面板的节点），不强行压缩变形
      sizes[n.id] = { w: Math.max(origW, calc.w), h: Math.max(origH, calc.h) };
    } else {
      sizes[n.id] = { w: origW, h: origH };
    }
  }

  const byRegion = {};
  for (const n of nodes) {
    const r = regionById[n.id] || "unknown";
    (byRegion[r] = byRegion[r] || []).push(n);
  }

  const REGION_ORDER = ["model","prompt","lora","image_input","controlnet","inpaint","sampler","vae","latent","upscale","postprocess","video","output","reroute","note","unknown"];
  const orderedRegions = REGION_ORDER.filter((r) => byRegion[r]);

  const positions = {};

  // 范围过滤时：未选中节点保持原位
  if (selSet && selSet.size) {
    for (const n of nodes) {
      if (!selSet.has(Number(n.id))) {
        positions[n.id] = { x: (n.pos && n.pos[0]) || 0, y: (n.pos && n.pos[1]) || 0 };
      }
    }
  }

  const activeRegions = orderedRegions.filter((r) => activeRegionHas(r, activeNodes, byRegion));
  switch (scheme) {
    case "vertical": layoutFlow(activeRegions, byRegion, activeNodes, layerById, sizes, positions, { direction: "tb", gap, moduleGap, align }); break;
    case "card":     layoutCard(activeRegions, byRegion, sizes, positions, { gap, moduleGap, align }); break;
    case "dense":    layoutDense(activeNodes, layerById, sizes, positions, { gap: Math.max(8, Math.round(gap * 0.5)) }); break;
    case "showcase": layoutShowcase(activeRegions, byRegion, sizes, positions, { gap, moduleGap, align }); break;
    case "minimal":  layoutMinimal(activeNodes, sizes, positions, { gap }); break;
    case "flow":
    default:         layoutFlow(activeRegions, byRegion, activeNodes, layerById, sizes, positions, { direction, gap, moduleGap, align }); break;
  }

  // 可选：对齐归一
  normalize(positions);

  const groups = [];
  if (autoGroup) {
    let seq = 1;
    for (const r of orderedRegions) {
      const rnodes = byRegion[r];
      if (!rnodes.length) continue;
      const ids = rnodes.map((n) => n.id);
      const bbox = computeBBox(ids, positions, sizes, gap);
      const title = (opts.customRegions && opts.customRegions[r] && opts.customRegions[r].title) || regionTitle(r, seq);
      const color = (opts.customRegions && opts.customRegions[r] && opts.customRegions[r].color) || regionColor(r);
      groups.push({ region: r, title, color, bbox, nodes: ids });
      seq++;
    }
  }

  // 保护原有 Group：仅当未启用自动分组框时保留原图已有 group，避免新旧框叠成一团
  if (protectGroups && !autoGroup) {
    const originalGroups = graphData.groups || [];
    for (const og of originalGroups) {
      // 避免与自动生成的 group 完全重名（概率极低，仅防御）
      groups.push({
        region: "__original__",
        title: og.title || "",
        color: og.color || "#335",
        bbox: og.bounding || [0, 0, 100, 100],
        nodes: [],
        _original: true,
        id: og.id,
      });
    }
  }

  return { groups, positions, sizes, regionById, layerById };
}

// 判断某区域是否包含活跃节点（范围过滤用）
function activeRegionHas(region, activeNodes, byRegion) {
  const activeIds = new Set(activeNodes.map((n) => n.id));
  return (byRegion[region] || []).some((n) => activeIds.has(n.id));
}

// 把自定义区域覆盖写回 regionById（分区编辑：合并/拆分/改名/改色/手动指派）
function applyCustomRegions(regionById, customRegions, nodes) {
  // customRegions 结构：{ regionKey: { title, color, nodeIds } }
  for (const key in customRegions) {
    const r = customRegions[key];
    if (!r || !Array.isArray(r.nodeIds)) continue;
    for (const id of r.nodeIds) {
      regionById[id] = key;
    }
  }
}

// 原点归一，去掉负偏移
function normalize(positions) {
  let minX = Infinity, minY = Infinity;
  for (const id in positions) {
    minX = Math.min(minX, positions[id].x);
    minY = Math.min(minY, positions[id].y);
  }
  if (minX === Infinity) return;
  const dx = minX < 0 ? -minX : 0;
  const dy = minY < 0 ? -minY : 0;
  if (dx || dy) {
    for (const id in positions) { positions[id].x += dx; positions[id].y += dy; }
  }
}

// ---------- 方案一/二：横向/纵向流程式（按功能分区顺序排布，分区内按拓扑层分列，保证分组框绝不重叠） ----------
function layoutFlow(orderedRegions, byRegion, activeNodes, layerById, sizes, positions, { direction = "lr", gap = GAP, moduleGap = GAP * 2 } = {}) {
  const activeSet = new Set(activeNodes.map((n) => n.id));
  const isLR = direction === "lr";
  const regionStepGap = Math.max(moduleGap, GROUP_PAD * 2 + 40);

  let regionCursor = 0;
  for (const r of orderedRegions) {
    const rnodes = (byRegion[r] || []).filter((n) => activeSet.has(n.id));
    if (!rnodes.length) continue;

    // 分区内部按拓扑层分组，避免同区节点挤成一长列
    const byLayer = {};
    for (const n of rnodes) {
      const l = layerById[n.id] || 0;
      (byLayer[l] = byLayer[l] || []).push(n);
    }
    const layers = Object.keys(byLayer).map(Number).sort((a, b) => a - b);

    let subCursor = 0;
    for (const l of layers) {
      const col = byLayer[l].sort((a, b) => a.id - b.id);
      let inner = 0;
      let maxSpan = 0;
      for (const n of col) {
        const s = sizes[n.id];
        if (isLR) positions[n.id] = { x: regionCursor + subCursor, y: inner };
        else positions[n.id] = { x: inner, y: regionCursor + subCursor };
        inner += (isLR ? s.h : s.w) + gap;
        maxSpan = Math.max(maxSpan, isLR ? s.w : s.h);
      }
      subCursor += maxSpan + gap;
    }

    regionCursor += Math.max(0, subCursor - gap) + regionStepGap;
  }
}

// ---------- 方案三：模块卡片式 ----------
function layoutCard(orderedRegions, byRegion, sizes, positions, { gap = GAP, moduleGap = GAP * 2 } = {}) {
  const cols = 3;
  let gx = 0, gy = 0, colH = 0, colMaxW = 0;
  let i = 0;
  for (const r of orderedRegions) {
    const rnodes = byRegion[r];
    if (!rnodes.length) continue;
    const cardW = Math.max(...rnodes.map((n) => sizes[n.id].w)) + GROUP_PAD * 2;
    let cy = 0;
    for (const n of rnodes) {
      const s = sizes[n.id];
      positions[n.id] = { x: gx + GROUP_PAD, y: gy + GROUP_PAD + cy };
      cy += s.h + gap;
    }
    const cardH = cy + GROUP_PAD;
    colH = Math.max(colH, cardH);
    colMaxW = Math.max(colMaxW, cardW);
    i++;
    if (i % cols === 0) { gx += colMaxW + moduleGap; gy = 0; colH = 0; colMaxW = 0; }
    else gy += cardH + moduleGap;
  }
}

// ---------- 方案四：紧凑高密度式 ----------
function layoutDense(nodes, layerById, sizes, positions, { gap = 14 } = {}) {
  const byLayer = {};
  for (const n of nodes) {
    const l = layerById[n.id] || 0;
    (byLayer[l] = byLayer[l] || []).push(n);
  }
  const layers = Object.keys(byLayer).map(Number).sort((a, b) => a - b);
  let x = 0;
  for (const l of layers) {
    const col = byLayer[l].sort((a, b) => a.id - b.id);
    let y = 0, maxW = 0;
    for (const n of col) {
      const s = sizes[n.id];
      positions[n.id] = { x, y };
      y += s.h + gap;
      maxW = Math.max(maxW, s.w);
    }
    x += maxW + gap * 2;
  }
}

// ---------- 方案五：专业展示式 ----------
function layoutShowcase(orderedRegions, byRegion, sizes, positions, { gap = GAP, moduleGap = GAP * 2 } = {}) {
  let y = 0;
  for (const r of orderedRegions) {
    const rnodes = byRegion[r];
    if (!rnodes.length) continue;
    let x = GROUP_PAD;
    let rowH = 0;
    for (const n of rnodes) {
      const s = sizes[n.id];
      positions[n.id] = { x, y: y + GROUP_PAD };
      x += s.w + gap * 1.5;
      rowH = Math.max(rowH, s.h);
    }
    y += rowH + GROUP_PAD * 2 + moduleGap;
  }
}

// ---------- 方案六：极简原生式 ----------
// 最小干预：保留原 pos，仅消除明显重叠（简单网格化去重叠），不重排。
function layoutMinimal(nodes, sizes, positions, { gap = GAP } = {}) {
  // 先记录原坐标
  for (const n of nodes) {
    positions[n.id] = { x: (n.pos && n.pos[0]) || 0, y: (n.pos && n.pos[1]) || 0 };
  }
  // 简单去重叠：按 y 排序，若同层节点水平重叠则错开
  const sorted = [...nodes].sort((a, b) => (positions[a.id].y - positions[b.id].y) || (positions[a.id].x - positions[b.id].x));
  const placed = [];
  for (const n of sorted) {
    let p = positions[n.id];
    const s = sizes[n.id];
    let tries = 0;
    while (overlaps(p, s, placed) && tries < 500) {
      p = { x: p.x, y: p.y + (s.h + gap) };
      tries++;
    }
    positions[n.id] = p;
    placed.push({ p, s });
  }
}

function overlaps(p, s, placed) {
  for (const q of placed) {
    if (p.x < q.p.x + q.s.w && p.x + s.w > q.p.x && p.y < q.p.y + q.s.h && p.y + s.h > q.p.y) return true;
  }
  return false;
}

// ---------- 公共：group 包围盒 ----------
function computeBBox(ids, positions, sizes, gap) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of ids) {
    const p = positions[id], s = sizes[id];
    if (!p || !s) continue;
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + s.w); maxY = Math.max(maxY, p.y + s.h);
  }
  if (minX === Infinity) return [0, 0, 0, 0];
  return [minX - GROUP_PAD, minY - GROUP_PAD, (maxX - minX) + GROUP_PAD * 2, (maxY - minY) + GROUP_PAD * 2];
}

/**
 * 连线优化评估（原型阶段：返回评估，不改连线——连线是禁改项）。
 */
export function assessLinks(graphData, positions, sizes) {
  const links = graphData.links || [];
  let crossings = 0, throughNode = 0;
  const byId = {};
  for (const n of graphData.nodes) byId[n.id] = n;

  const segs = [];
  for (const l of links) {
    if (!Array.isArray(l)) continue;
    const from = l[1], to = l[3];
    const a = positions[from], b = positions[to];
    if (!a || !b) continue;
    segs.push({ a: { x: a.x + (sizes[from]?.w || 0) / 2, y: a.y + (sizes[from]?.h || 0) / 2 }, b: { x: b.x + (sizes[to]?.w || 0) / 2, y: b.y + (sizes[to]?.h || 0) / 2 } });
  }
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) if (segmentsCross(segs[i], segs[j])) crossings++;
  for (const s of segs) {
    for (const n of graphData.nodes) {
      const p = positions[n.id], sz = sizes[n.id];
      if (!p || !sz) continue;
      if (segmentThroughBox(s, { x: p.x, y: p.y, w: sz.w, h: sz.h })) { throughNode++; break; }
    }
  }
  return { crossings, throughNode };
}

function ccw(a, b, c) { return (c.y - a.y) * (b.x - a.x) - (b.y - a.y) * (c.x - a.x); }
function segmentsCross(s1, s2) {
  const d1 = ccw(s1.a, s1.b, s2.a), d2 = ccw(s1.a, s1.b, s2.b);
  const d3 = ccw(s2.a, s2.b, s1.a), d4 = ccw(s2.a, s2.b, s1.b);
  return (d1 * d2 < 0) && (d3 * d4 < 0);
}
function segmentThroughBox(s, box) {
  const mx = (s.a.x + s.b.x) / 2, my = (s.a.y + s.b.y) / 2;
  return mx > box.x && mx < box.x + box.w && my > box.y && my < box.y + box.h;
}
