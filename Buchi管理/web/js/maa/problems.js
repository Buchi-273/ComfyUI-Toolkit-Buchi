// problems.js —— 问题管理模块（V2.0 P3）
//
// 职责：把 analyze 返回的问题统一登记、更新、删除，供侧边栏「校准」消费。
//
// 数据契约（P1 审查报告 + backend/constants.py 核实，11 种状态全部来自真实后端）：
//   ok / calibrate / calibrate_confirm / relocate / relocate_confirm /
//   ambiguous / missing / type_mismatch / unsupported / unknown_widget / mode_unknown
//   —— 只登记 status !== "ok" 的 10 种问题状态（ok 是正常，不进问题表）。
//
// 去重规则：
//   · 以后端 item.key 为唯一键（同 key 重复检测只保留一条，原记录原地更新）；
//   · 同一节点多个模型 = 不同 key = 分别保留（不按节点 ID 去重）；
//   · 忽略/BYPASS 节点后端本来就不返回 item，天然不进问题表。
//
// 失败保留规则：
//   · 修复失败时 markFailure(key, reason) 把原因挂到对应问题卡片上；
//   · 该问题下次检测仍然存在时失败原因继续显示，直到修复成功（问题被移除）。

import { canCalibrate, canRelocate } from "./actions.js";

// -------------------------------------------------------------- 状态文案表
// 与被删除的 adapter_dialog.js 逐字一致（P6 后以这里为唯一权威版本）。

export const STATUS_TEXT = {
  ok: "正常",
  calibrate: "可校准",
  calibrate_confirm: "待确认校准",
  relocate: "可归位",
  relocate_confirm: "待确认归位",
  ambiguous: "多个候选",
  missing: "缺失",
  type_mismatch: "类型不符",
  unsupported: "暂不支持",
  unknown_widget: "无法识别字段",
  mode_unknown: "状态未知",
};

// 每个状态对应一句“人话标题”，列表里直接用，不用再解释状态机
export const PROBLEM_TITLE = {
  calibrate: "模型路径不一致",
  calibrate_confirm: "模型路径不一致",
  relocate: "模型不在模型目录",
  relocate_confirm: "模型不在模型目录",
  ambiguous: "同名模型有多个候选",
  missing: "模型未找到",
  type_mismatch: "模型类型不一致",
  unsupported: "需要手动处理",
  unknown_widget: "控件无法识别",
  mode_unknown: "节点状态未知",
};

// 严重度（决定徽章颜色与排序）：auto 最先（能一键修），muted 最后（只能手动）
export const STATUS_SEVERITY = {
  ok: "ok",
  calibrate: "auto",
  relocate: "auto",
  calibrate_confirm: "warn",
  relocate_confirm: "warn",
  ambiguous: "warn",
  missing: "bad",
  type_mismatch: "bad",
  unsupported: "muted",
  unknown_widget: "muted",
  mode_unknown: "warn",
};

export const SEVERITY_ORDER = { auto: 0, warn: 1, bad: 2, muted: 3 };

// -------------------------------------------------------------- 存储

const state = {
  entries: new Map(),    // key -> entry
  lastReport: null,      // 最近一次 analyze 原始返回（修复动作直接用它）
  workflow: "",          // 最近一次检测的工作流名
  hash: "",              // 最近一次检测的工作流快照 hash（用于识别工作流切换）
  detectedAt: 0,         // 最近一次成功检测的时间戳
  listeners: new Set(),
};

function notify() {
  for (const fn of state.listeners) {
    try { fn(); } catch (e) { console.warn("[ModelAutoAdapter] 问题面板刷新失败", e); }
  }
}

/** 订阅变化。返回取消订阅函数。 */
export function subscribe(fn) {
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

/**
 * 同步一次检测结果。
 * @param {object} report analyze 的原始返回（{ok, items, embeddings, summary, ...}）
 * @param {object} opts { reset?: boolean, hash?: string, workflow?: string }
 *   reset=true：工作流切换，先清空上一张工作流的问题再登记。
 *   reset=false：同一张工作流的复查（修复后/手动重检测），只做增量更新。
 */
export function sync(report, opts = {}) {
  if (!report || !report.ok) return false;
  const reset = !!opts.reset;

  if (reset) state.entries.clear();

  const now = Date.now();
  const seen = new Set();

  for (const it of (report.items || [])) {
    if (!it || it.status === "ok") continue;          // 正常项不进问题表
    if (!it.key) continue;                            // 后端保证有 key；没有就不猜
    seen.add(it.key);

    const prev = state.entries.get(it.key);
    const entry = {
      key: it.key,
      item: it,                                        // 保存引用：修复动作直接作用于 report.items
      firstSeen: prev && prev.status === it.status ? prev.firstSeen : now,
      status: it.status,
      updatedAt: now,
      // 失败原因：同一问题、状态没变时保留；状态变了说明情况已不同，不保留旧失败信息
      failedReason: prev && prev.status === it.status ? prev.failedReason : null,
      failedAt: prev && prev.status === it.status ? prev.failedAt : 0,
    };
    state.entries.set(it.key, entry);
  }

  // 修复成功的问题（新报告里不存在）自动移除 —— Map 覆盖式登记天然完成
  for (const key of [...state.entries.keys()]) {
    if (!seen.has(key)) state.entries.delete(key);
  }

  state.lastReport = report;
  if (opts.hash !== undefined) state.hash = opts.hash;
  if (opts.workflow !== undefined) state.workflow = opts.workflow;
  state.detectedAt = now;
  notify();
  return true;
}

/** 修复失败：把原因挂到问题上（问题保留、面板显示原因）。 */
export function markFailure(key, reason) {
  const entry = state.entries.get(key);
  if (!entry) return false;
  entry.failedReason = reason || "修复失败";
  entry.failedAt = Date.now();
  notify();
  return true;
}

/** 检测还没跑过/检测挂了时，面板用这个显示空态。 */
export function lastSyncOk() {
  return !!state.lastReport;
}

// -------------------------------------------------------------- 查询

/** 按严重度排序的全部问题（面板列表用）。 */
export function all() {
  const arr = [...state.entries.values()];
  arr.sort((a, b) => {
    const sa = SEVERITY_ORDER[STATUS_SEVERITY[a.status]] ?? 9;
    const sb = SEVERITY_ORDER[STATUS_SEVERITY[b.status]] ?? 9;
    if (sa !== sb) return sa - sb;
    return (a.item.category_label || "").localeCompare(b.item.category_label || "");
  });
  return arr;
}

/** 顶部统计（正常数只给总数，不逐条展示）。 */
export function stats() {
  const s = state.lastReport?.summary || null;
  const problems = state.entries.size;
  let fixable = 0;
  for (const e of state.entries.values()) {
    if (canCalibrate(e.item) || canRelocate(e.item)) fixable++;
  }
  return {
    summary: s,
    problems,
    fixable,
    ok: s?.ok ?? 0,
    total: s?.total ?? 0,
    ignored: s?.ignored ?? 0,
    ignoredOnlyFiles: s?.ignored_only_files ?? 0,
  };
}

/** 缺失的 embedding（后端只做提示，独立展示，不算问题状态）。 */
export function missingEmbeddings() {
  return (state.lastReport?.embeddings || []).filter((e) => e && e.found === false);
}

export function getLastReport() { return state.lastReport; }
export function workflowInfo() { return { name: state.workflow, hash: state.hash, at: state.detectedAt }; }
