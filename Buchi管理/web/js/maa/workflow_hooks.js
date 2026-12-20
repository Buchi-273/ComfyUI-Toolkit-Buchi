// workflow_hooks.js —— 工作流快照 / 指纹 / 把校准结果写回图
//
// 为什么必须在 beforeConfigureGraph 抓快照：
//   ComfyUI 前端在配置图的时候，如果某个 combo 的取值不在候选列表里，
//   会把它**重置成列表第一项**。等 afterConfigureGraph 再读控件值，
//   原始值（也就是我们要修的那个值）已经被冲掉了。
//   所以这里在配置之前，把节点原始 widgets_values 抄一份精简副本。

export const HOOK_STATE = {
  snapshot: null,        // { data, name, at, hash }
  lastAnalysis: null,    // 最近一次分析结果
  session: new Set(),    // 本次会话已提示过的指纹
  seq: 0,
  enabled: true,
  lastFireAt: 0,
};

/** 简易 djb2 哈希，只用于本次会话去重，不参与业务判断。 */
export function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

function pickWidgetValue(node) {
  // widgets_values 可能是数组（常见）、对象（部分节点）或字符串
  const wv = node.widgets_values;
  if (wv === undefined || wv === null) return undefined;
  if (typeof wv === "string") return wv;
  if (Array.isArray(wv)) return wv.map((v) => (typeof v === "object" ? null : v));
  if (typeof wv === "object") return wv;
  return undefined;
}

function pickInputs(node) {
  // 只保留“控件被转成输入”且带静态值的项，其它连线信息不需要
  if (!Array.isArray(node.inputs)) return undefined;
  const out = [];
  for (const inp of node.inputs) {
    if (!inp || typeof inp !== "object") continue;
    if (!inp.widget) continue;
    if (inp.value === undefined || inp.value === null) continue;
    out.push({ name: inp.name, widget: inp.widget, value: inp.value });
  }
  return out.length ? out : undefined;
}

function pickNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n) => {
    if (!n || typeof n !== "object") return null;
    const item = { id: n.id, type: n.type };
    if (n.title) item.title = n.title;
    // 节点执行状态必须带上：后端要靠它判断这个节点会不会真的执行
    // （mode: ALWAYS=0 / ON_EVENT=1 / NEVER=2 / ON_TRIGGER=3 / BYPASS=4）
    if (typeof n.mode === "number") item.mode = n.mode;
    const wv = pickWidgetValue(n);
    if (wv !== undefined) item.widgets_values = wv;
    const ins = pickInputs(n);
    if (ins) item.inputs = ins;
    return item;
  }).filter(Boolean);
}

/** 把完整工作流裁剪成“只含模型判断需要的信息”，体积小、也不外泄提示词之外的东西。 */
export function extractMinimal(graphData) {
  if (!graphData || typeof graphData !== "object") return null;
  const out = { nodes: pickNodes(graphData.nodes) };
  if (graphData.version !== undefined) out.version = graphData.version;
  const defs = graphData.definitions;
  if (defs && Array.isArray(defs.subgraphs)) {
    out.definitions = {
      subgraphs: defs.subgraphs.map((sg) => ({
        id: sg.id, name: sg.name,
        nodes: pickNodes(sg.nodes),
      })),
    };
  }
  return out;
}

export function snapshotFromGraphData(graphData, name) {
  const data = extractMinimal(graphData);
  if (!data) return null;
  const text = JSON.stringify(data);
  return { data, name: name || "", at: Date.now(), hash: hashString(text), size: text.length };
}

/** 兜底：如果拿不到配置前的原始数据，就从当前图里读（此时值可能已被前端重置，需提示） */
export function snapshotFromLiveApp(app) {
  try {
    const data = extractMinimal(app.graph.serialize());
    if (!data) return null;
    const text = JSON.stringify(data);
    return {
      data, name: currentWorkflowName(app), at: Date.now(),
      hash: hashString(text), size: text.length, degraded: true,
    };
  } catch (e) {
    console.warn("[ModelAutoAdapter] 读取当前图失败", e);
    return null;
  }
}

export function currentWorkflowName(app) {
  try {
    const wf = app?.extensionManager?.workflow?.activeWorkflow;
    return wf?.name || wf?.filename || "";
  } catch (e) {
    return "";
  }
}

function _findNodeInGraph(g, id) {
  if (!g) return null;
  if (typeof g.getNodeById === "function") {
    const n = g.getNodeById(Number(id));
    if (n) return n;
    const n2 = g.getNodeById(id);
    if (n2) return n2;
  }
  const list = g._nodes || g.nodes || [];
  return list.find((n) => n && String(n.id) === String(id)) || null;
}

function _iterSubgraphs(g) {
  if (!g) return [];
  const raw = g.subgraphs || g._subgraphs;
  if (!raw) return [];
  if (raw instanceof Map) return Array.from(raw.values());
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object") return Object.values(raw);
  return [];
}

function _findSubgraph(rootGraph, sgId) {
  if (!rootGraph || !sgId) return null;
  const visited = new Set();
  const queue = [rootGraph];
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    const raw = cur.subgraphs || cur._subgraphs;
    if (raw instanceof Map && raw.has(sgId)) return raw.get(sgId);
    for (const sg of _iterSubgraphs(cur)) {
      if (!sg) continue;
      if (String(sg.id || "") === String(sgId) || String(sg.name || "") === String(sgId)) {
        return sg;
      }
      queue.push(sg);
    }
  }
  return null;
}

function findNode(app, id, scope) {
  const g = app?.graph;
  if (!g) return null;
  if (typeof scope === "string" && scope.startsWith("subgraph:")) {
    const sgId = scope.slice("subgraph:".length);
    const sg = _findSubgraph(g, sgId);
    if (sg) {
      const hit = _findNodeInGraph(sg, id);
      if (hit) return hit;
    }
    // 兜底：遍历所有子图找 id 匹配的节点
    for (const sub of _iterSubgraphs(g)) {
      const hit = _findNodeInGraph(sub, id);
      if (hit) return hit;
    }
    return null;
  }
  return _findNodeInGraph(g, id);
}

function findWidget(node, name) {
  if (!node || !Array.isArray(node.widgets)) return null;
  return node.widgets.find((w) => w && w.name === name) || null;
}

/**
 * 把校准结果真正写进内存里的节点控件。
 * 只动目标控件：不重建节点、不动连线、不动位置、不碰别的字段（B10）。
 */
export function applyCalibration(app, updates) {
  const applied = [];
  const failed = [];
  for (const u of updates || []) {
    const node = findNode(app, u.node_id, u.scope);
    if (!node) {
      failed.push({ ...u, reason: "图里找不到这个节点（可能已被删除）" });
      continue;
    }
    const w = findWidget(node, u.widget);
    if (!w) {
      failed.push({ ...u, reason: `节点上找不到控件 ${u.widget}` });
      continue;
    }
    const cur = w.value;
    if (u.old !== undefined && u.old !== null && String(cur) !== String(u.old)) {
      failed.push({ ...u, reason: "当前值和你检测时不一样了（工作流被改过），已跳过", current: cur });
      continue;
    }
    try {
      if (w.options && typeof w.options === "object") {
        if (!Array.isArray(w.options.values)) w.options.values = [];
        if (!w.options.values.includes(u.new)) w.options.values.push(u.new);
      }
      w.value = u.new;
      // 同步 widgets_values，保证序列化出去的是新值
      if (Array.isArray(node.widgets_values) && Array.isArray(node.widgets)) {
        const idx = node.widgets.indexOf(w);
        if (idx >= 0 && idx < node.widgets_values.length) node.widgets_values[idx] = u.new;
      }
      if (typeof node.setDirtyCanvas === "function") node.setDirtyCanvas(true, true);
      applied.push({ ...u, previous: cur });
    } catch (e) {
      failed.push({ ...u, reason: `写入失败: ${e && e.message ? e.message : e}` });
    }
  }
  if (applied.length > 0) {
    clearNodeErrors(app, applied.map((x) => x.node_id));
  }
  try {
    app?.graph?.setDirtyCanvas?.(true, true);
    app?.graph?.change?.();
  } catch (e) { /* 忽略 */ }
  return { applied, failed };
}

/** 当前图里这些节点的取值（用于校准后回读确认）。 */
export function readLiveValues(app, refs) {
  const out = [];
  for (const r of refs || []) {
    const node = findNode(app, r.node_id);
    const w = node ? findWidget(node, r.widget) : null;
    out.push({
      node_id: r.node_id,
      widget: r.widget,
      value: w ? w.value : null,
      found: !!w,
    });
  }
  return out;
}

/** 清除 ComfyUI 画布上残留的节点报错红框（修复/归位/重新检测通过后调用）。 */
export function clearNodeErrors(app, nodeIds) {
  try {
    const idSet = nodeIds ? new Set(nodeIds.map((id) => String(id))) : null;
    const clearMap = (errMap) => {
      if (!errMap || typeof errMap !== "object") return false;
      let changed = false;
      for (const k of Object.keys(errMap)) {
        if (!idSet || idSet.has(String(k))) {
          delete errMap[k];
          changed = true;
        }
      }
      return changed;
    };

    let changed = false;
    if (app?.lastNodeErrors && clearMap(app.lastNodeErrors)) {
      if (Object.keys(app.lastNodeErrors).length === 0) app.lastNodeErrors = null;
      changed = true;
    }
    if (app?.canvas?.last_node_errors && clearMap(app.canvas.last_node_errors)) {
      if (Object.keys(app.canvas.last_node_errors).length === 0) app.canvas.last_node_errors = null;
      changed = true;
    }
    const nodes = app?.graph?._nodes || [];
    for (const node of nodes) {
      if (!idSet || idSet.has(String(node.id))) {
        if (node.has_errors) {
          node.has_errors = false;
          changed = true;
        }
      }
    }
    if (changed) {
      app?.graph?.setDirtyCanvas?.(true, true);
      app?.canvas?.setDirty?.(true, true);
    }
  } catch (e) { /* 忽略 */ }
}

/** 刷新模型下拉框（归位之后新文件才会出现在列表里）。 */
export async function refreshModelLists(app) {
  try {
    if (typeof app?.refreshComboInNodes === "function") {
      await app.refreshComboInNodes();
      clearNodeErrors(app);
      return true;
    }
  } catch (e) {
    console.warn("[ModelAutoAdapter] 刷新模型列表失败", e);
  }
  return false;
}

/** 让 ComfyUI 自己弹一次“另存为”，避免覆盖用户原始工作流。
 *
 * 实测（前端 1.59.15，2026-11-30）：真正的命令名是 `Comfy.SaveWorkflowAs`，
 * 老写法 `Comfy.Workflow.SaveAs` 在这个版本里不存在（execute 直接报
 * "Command ... not found"，按钮点了像没反应）。这里按可用性依次尝试，
 * 全都不行才返回 false，让面板提示用户改用 ComfyUI 自己的保存按钮。
 */
const SAVE_AS_COMMANDS = [
  "Comfy.SaveWorkflowAs",
  "Comfy.Workflow.SaveAs",
  "Comfy.ExportWorkflow",
];

export async function saveWorkflowAs(app) {
  const cmd = app?.extensionManager?.command;
  if (!cmd || typeof cmd.execute !== "function") return false;
  for (const id of SAVE_AS_COMMANDS) {
    try {
      await cmd.execute(id);
      return true;
    } catch (e) {
      // 命令不存在 / 被取消 都继续试下一个
      console.warn(`[ModelAutoAdapter] 另存为命令 ${id} 不可用`, e && e.message ? e.message : e);
    }
  }
  return false;
}
