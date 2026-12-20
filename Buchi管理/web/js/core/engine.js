// engine.js —— 预览 / 应用 / 撤销 / 结构校验（隔离原型 P1）
//
// 关键约束：
//  - 预览只算不落地（改的是内存里的临时副本）
//  - 应用前保存布局快照，可一键撤销
//  - 只改视觉属性：pos / size / group(title/color/bbox)
//  - 应用前后做结构差异校验（节点 id/type/连接/widget 必须不变）

import { buildLayout, assessLinks } from "./layout.js";

// 允许改的字段白名单
const POS_KEYS = ["pos", "size"];
const GROUP_KEYS = ["title", "bounding", "color"];

/**
 * 深拷贝 graph 序列化数据，避免污染真实 graph。
 */
export function snapshotGraph(graph) {
  try {
    return JSON.parse(JSON.stringify(graph.serialize()));
  } catch (e) {
    return null;
  }
}

/**
 * 生成一套布局方案（纯计算，不改 graph）。
 * @param {object} opts 额外支持：
 *   scope:"all"|"selected" —— 只整理选中节点时，其余节点保持原位
 *   customRegions —— 分区编辑保存的自定义区域覆盖 { region: {title,color,nodeIds} }
 * @returns {{groups, positions, sizes, regionById, assess, data}}
 */
export function previewScheme(app, opts) {
  const data = snapshotGraph(app.graph);
  if (!data) return null;

  // 范围过滤：只整理选中节点
  if (opts && opts.scope === "selected") {
    const selectedIds = getSelectedNodeIds(app);
    if (selectedIds && selectedIds.length) {
      data.__selectedIds = selectedIds;
    }
  }

  const res = buildLayout(data, opts);
  const assess = assessLinks(data, res.positions, res.sizes);
  return { ...res, assess, data };
}

/**
 * 读取当前画布选中的节点 id 列表（无选中返回 null）。
 */
function getSelectedNodeIds(app) {
  try {
    const canvas = app.canvas;
    const sel = (canvas && canvas.selected_nodes) ? Object.keys(canvas.selected_nodes) : null;
    if (sel && sel.length) return sel.map((x) => Number(x));
  } catch (e) { /* ignore */ }
  return null;
}

/**
 * 应用一套方案到真实 graph（改视觉属性）。
 * 返回撤销快照（供 undo 用）。
 */
export function applyScheme(app, layoutResult) {
  const g = app.graph;
  const snapshot = snapshotGraph(g);
  if (!snapshot) return { ok: false, error: "无法快照当前图" };

  try {
    // 1) 应用节点位置与尺寸
    for (const id of Object.keys(layoutResult.positions)) {
      const n = g.getNodeById ? g.getNodeById(Number(id)) || g.getNodeById(id) : null;
      if (!n) continue;
      const pos = layoutResult.positions[id];
      const size = layoutResult.sizes[id];
      if (pos) n.pos = [pos.x, pos.y];
      if (size) n.size = [size.w, size.h];
    }

    // 2) 应用 group
    applyGroups(g, layoutResult.groups);

    // 3) 触发重绘
    g.setDirtyCanvas && g.setDirtyCanvas(true, true);
    g.change && g.change();
    try { app.graph.canvas && app.graph.canvas.draw && app.graph.canvas.draw(true, true); } catch (e) {}

    return { ok: true, snapshot };
  } catch (e) {
    console.error("[Beautifier-Proto] 应用失败", e);
    return { ok: false, error: String(e), snapshot };
  }
}

/**
 * 应用 group（删除旧 group，创建新 group）。
 * ComfyUI 前端 1.61：group 存在 graph._groups，是 LGraphGroup 实例。
 * 序列化字段 = {id, title, bounding:[x,y,w,h], color, flags}。
 *
 * 稳健策略：优先用 graph.add(group 实例)（官方路径）；
 * 拿不到 LGraphGroup 构造器时，退回直接 push 普通对象到 _groups（LiteGraph 会兜底）。
 */
function applyGroups(g, groups) {
  // 1) 清空现有 group
  clearGroups(g);

  // 2) 探测 LGraphGroup 构造器（从 graph 现有实例的 constructor 借）
  let GroupCtor = null;
  try {
    if (Array.isArray(g._groups) && g._groups[0]) GroupCtor = g._groups[0].constructor;
  } catch (e) { /* ignore */ }
  if (!GroupCtor) {
    try {
      const lg = (typeof window !== "undefined" && (window.LiteGraph || window.litegraph)) || null;
      if (lg && lg.LGraphGroup) GroupCtor = lg.LGraphGroup;
    } catch (e) { /* ignore */ }
  }

  // 3) 添加新 group（兼容 bbox / bounding 两种字段来源）
  for (let i = 0; i < groups.length; i++) {
    const grp = groups[i];
    const bbox = grp.bbox || grp.bounding || [0, 0, 100, 100];
    const payload = {
      id: grp.id != null ? grp.id : 100000 + i,
      title: grp.title || "",
      bounding: bbox,
      color: grp.color || "#335",
      font_size: 16,
      flags: grp.flags || {},
    };
    try {
      if (GroupCtor && typeof g.add === "function") {
        const inst = new GroupCtor();
        if (typeof inst.configure === "function") inst.configure(payload);
        else Object.assign(inst, payload);
        g.add(inst);
        continue;
      }
    } catch (e) { /* 退回 push */ }
    try { if (Array.isArray(g._groups)) g._groups.push(payload); } catch (e) { /* ignore */ }
  }
}

function clearGroups(g) {
  try { if (Array.isArray(g._groups)) g._groups.length = 0; } catch (e) { /* ignore */ }
  try { if (Array.isArray(g.groups)) g.groups.length = 0; } catch (e) { /* ignore */ }
}

/**
 * 撤销：恢复快照里的布局与 group。
 */
export function undoTo(app, snapshot) {
  if (!snapshot) return { ok: false, error: "无快照" };
  const g = app.graph;
  try {
    // 恢复节点 pos/size
    for (const n of (snapshot.nodes || [])) {
      const node = g.getNodeById ? g.getNodeById(Number(n.id)) || g.getNodeById(n.id) : null;
      if (!node) continue;
      if (n.pos) node.pos = [...n.pos];
      if (n.size) node.size = [...n.size];
    }
    // 恢复 group（复用 applyGroups 的构造逻辑，兼容序列化的 bounding 字段）
    const snapshotGroups = (snapshot.groups || []).map((grp) => ({
      id: grp.id,
      title: grp.title,
      bounding: grp.bounding || grp.bbox || [0, 0, 100, 100],
      color: grp.color || "#335",
      flags: grp.flags || {},
    }));
    applyGroups(g, snapshotGroups);
    g.setDirtyCanvas && g.setDirtyCanvas(true, true);
    g.change && g.change();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * 结构差异校验：比较应用前后，节点 id/type/连接/widget 必须完全一致。
 * @returns {{ok:bool, diffs:string[]}}
 */
export function verifyStructure(before, after) {
  const diffs = [];
  if (!before || !after) return { ok: false, diffs: ["缺少快照数据"] };

  const bn = (before.nodes || []).slice().sort((a, b) => a.id - b.id);
  const an = (after.nodes || []).slice().sort((a, b) => a.id - b.id);

  if (bn.length !== an.length) diffs.push(`节点数变化：${bn.length} -> ${an.length}`);

  for (const b of bn) {
    const a = an.find((x) => x.id === b.id);
    if (!a) { diffs.push(`节点 #${b.id} 丢失`); continue; }
    if ((a.type || "") !== (b.type || "")) diffs.push(`节点 #${b.id} 类型变化：${b.type} -> ${a.type}`);
    if (JSON.stringify(a.inputs || []) !== JSON.stringify(b.inputs || [])) diffs.push(`节点 #${b.id} 输入口变化`);
    if (JSON.stringify(a.outputs || []) !== JSON.stringify(b.outputs || [])) diffs.push(`节点 #${b.id} 输出口变化`);
    if (JSON.stringify(a.widgets_values || []) !== JSON.stringify(b.widgets_values || [])) diffs.push(`节点 #${b.id} 参数变化`);
  }

  // 连接校验
  const bl = (before.links || []).map((l) => l.join(",")).sort();
  const al = (after.links || []).map((l) => l.join(",")).sort();
  if (JSON.stringify(bl) !== JSON.stringify(al)) diffs.push("连接关系变化");

  return { ok: diffs.length === 0, diffs };
}

/**
 * 执行完整「预览→校验→应用」安全流程，返回校验结果。
 */
export function safeApply(app, layoutResult) {
  const before = snapshotGraph(app.graph);
  const applied = applyScheme(app, layoutResult);
  if (!applied.ok) return { ...applied, verify: null };
  const after = snapshotGraph(app.graph);
  const verify = verifyStructure(before, after);
  return { ...applied, verify };
}
