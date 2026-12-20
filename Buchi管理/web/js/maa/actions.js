// actions.js —— 两种修复动作的纯逻辑层（从 adapter_dialog.js 抽出）
//
// 为什么要有这个文件（V2.0 P2）：
//   原弹窗把「执行校准」「模型归位」的流程代码长在 UI 类里，侧边栏面板
//   没法复用。这里把执行逻辑原样搬出来，剥离所有 DOM 依赖：
//   · 不 import 弹窗、不碰 this.root / statusEl；
//   · 进度提示通过 onStatus 回调抛给调用方（面板自己决定显示在哪）；
//   · 保留原有参数校验、错误处理和复查（reanalyze）链路，不改行为。
//
// 与后端的契约（P1 审查报告第二节/第三节）：
//   矫正路径 = POST /calibrate（后端校验）→ 前端 applyCalibration（写控件）→ 复查
//   模型归位 = POST /relocate/plan（预检，不落盘）→ 调用方展示并确认 →
//              POST /relocate/execute（真移动，带事务号）→ 刷新列表 → 复查
//
// 本文件不自己弹任何提示，执行结果以结构化对象返回：
//   { kind, applied[], failed[], verify, skipped?/blocked? }

import { api } from "./api_client.js";
import {
  applyCalibration, currentWorkflowName, extractMinimal, refreshModelLists,
} from "./workflow_hooks.js";

// -------------------------------------------------------------- 判定函数
// 与 adapter_dialog.js 的 _canCalibrate / _canRelocate 保持一字不差。
// 判定规则动了这里必须同步看弹窗（P6 删弹窗后以这里为准）。

/** 这一项能不能走「矫正路径」。 */
export function canCalibrate(it) {
  if (it.chosen && it.chosen.choice && it.chosen.already_valid) return false;
  if (!it.category) return false;
  if (it.chosen && it.chosen.choice) return true;
  if (it.status === "calibrate" || it.status === "calibrate_confirm") return true;
  return false;
}

/** 这一项能不能走「模型归位」。 */
export function canRelocate(it) {
  if (!it.category) return false;
  if (it.status === "relocate" || it.status === "relocate_confirm") return true;
  return false;
}

/**
 * 用户手动选定一个候选（多候选/待确认项的必经路径）。
 * 原 adapter_dialog.js:369 _pickCandidate 的逻辑部分。
 * 成功后原地改写 item：chosen 指向所选文件、status 变为 calibrate_confirm。
 */
export async function pickCandidate(it, candidate) {
  const res = await api.resolve(it.category, candidate.abs_path);
  if (!res || !res.ok) {
    return { ok: false, error: res?.error || "这个文件不能直接用在工作流里" };
  }
  it.chosen = { abs_path: candidate.abs_path, choice: res.choice, manual: true };
  it.status = "calibrate_confirm";
  return { ok: true, choice: res.choice };
}

// -------------------------------------------------------------- 选中项解析
// 弹窗用 this.selected: Map<key, {selected, absPath, choice}> 记录勾选与手选。
// 面板沿用同一结构传进来；不传时默认「全部可选中的项都处理」（与弹窗预选一致）。

function isSelected(sel, it) {
  if (!sel) return true;
  const st = sel.get(it.key);
  return !(st && st.selected === false);
}

/** 手选覆盖值：用户点了某个候选后，以手选为准（原 _runCalibrate:506-507 的语义）。 */
function effectiveChoice(it, sel) {
  const st = sel ? sel.get(it.key) || {} : {};
  return {
    choice: st.choice || (it.chosen && it.chosen.choice),
    absPath: st.absPath || (it.chosen && it.chosen.abs_path) || "",
  };
}

// -------------------------------------------------------------- 矫正路径
/**
 * 方法一：矫正路径。模型文件不动，只改工作流里的模型选择值。
 * 原 adapter_dialog.js:497 _runCalibrate 的逻辑部分（去掉 _busy/_flash/_showResult）。
 *
 * @param {object} app   ComfyUI app（写入控件必须用到）
 * @param {object} report analyze 的返回（{items: [...]}）
 * @param {object} opts  { selected?: Map, onStatus?: (msg)=>void }
 * @returns {{kind, applied[], failed[], verify, skipped}}
 */
export async function correctPath(app, report, opts = {}) {
  const sel = opts.selected || null;
  const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : () => {};

  // ① 过滤：勾选 + 可校准
  const items = (report.items || []).filter((it) => {
    if (!isSelected(sel, it)) return false;
    return canCalibrate(it);
  });

  // ② 组装 payload：每个 item 按 refs 逐条展开（appliable=false 的跳过）
  const payload = [];
  for (const it of items) {
    const { choice, absPath } = effectiveChoice(it, sel);
    if (!choice) continue;
    for (const ref of it.refs || []) {
      if (ref.appliable === false) continue;
      payload.push({
        key: it.key,
        node_id: ref.node_id,
        node_type: ref.node_type,
        widget: ref.widget,
        old: ref.value,
        new: choice,
        category: it.category,
        abs_path: absPath,
        scope: ref.scope || "root",
      });
    }
  }
  if (!payload.length) {
    return { kind: "calibrate", applied: [], failed: [], verify: null, skipped: 0,
             error: "没有可校准的项（未适配节点/子图内部需要手动处理）" };
  }

  // ③ 后端校验（取值合法性/文件存在/非半截文件），被拒项会带中文原因
  onStatus("正在校验取值…");
  const res = await api.calibrate(payload);
  if (!res || !res.ok) {
    return { kind: "calibrate", applied: [], failed: [], verify: null,
             error: res?.error || "校准被后端拒绝" };
  }

  // ④ 前端写入：改内存里的节点控件值（唯一只能在前端做的一步）
  onStatus("正在写入工作流…");
  const applied = applyCalibration(app, res.approved || []);

  // ⑤ 复查：同一套 analyze 再跑一遍，确认处理过的项真的变 ok
  let verify = null;
  if (applied.applied.length) {
    onStatus("正在复查…");
    verify = await reanalyze(app);
  }

  return {
    kind: "calibrate",
    applied: applied.applied,
    failed: applied.failed.concat(res.rejected || []),
    verify,
    skipped: (report.items || []).length - items.length,
  };
}

// -------------------------------------------------------------- 模型归位
/**
 * 方法二（前半）：生成归位计划并预检。不落盘、不移动任何文件。
 * 原 adapter_dialog.js:552 _runRelocate 的前半部分。
 *
 * @returns {{plan, ready[], blocked[], errors[], items[]}}
 *   ready/blocked 是给确认界面用的两摞；调用方展示 src→dst 并等用户确认。
 */
export async function relocatePlan(report, opts = {}) {
  const sel = opts.selected || null;

  const items = (report.items || []).filter((it) => {
    if (!isSelected(sel, it)) return false;
    if (!canRelocate(it)) return false;
    // 手选过候选（多候选归位）时，把选择写回 chosen
    const st = sel ? sel.get(it.key) : null;
    if (st && st.absPath) it.chosen = { ...(it.chosen || {}), abs_path: st.absPath };
    return true;
  });
  if (!items.length) {
    return { plan: null, ready: [], blocked: [], errors: [], items,
             error: "没有可归位的项" };
  }

  const plan = await api.plan(items);
  if (!plan || !plan.ok) {
    return { plan: null, ready: [], blocked: [], errors: [], items,
             error: plan?.error || "生成计划失败" };
  }
  const ready = (plan.plans || []).filter((p) => p.ready && !p.conflict);
  const blocked = (plan.plans || []).filter((p) => !p.ready || p.conflict);
  return { plan, ready, blocked, errors: plan.errors || [], items };
}

/**
 * 方法二（后半）：真正执行归位。只处理 relocatePlan 返回的 ready 项。
 * 原 adapter_dialog.js:640 _executePlan 的逻辑部分。
 *
 * @param {object} app   ComfyUI app（移动后要刷新模型下拉框）
 * @param {Array}  ready relocatePlan().ready
 * @param {object} opts  { onStatus?: (msg)=>void }
 * @returns {{kind, applied[], failed[], verify, blocked[]}}
 */
export async function relocateExecute(app, ready, opts = {}) {
  const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : () => {};
  if (!ready || !ready.length) {
    return { kind: "relocate", applied: [], failed: [], verify: null, blocked: [],
             error: "没有可执行的计划" };
  }

  onStatus("正在复制文件…（默认保留原文件，大文件请耐心等）");
  const res = await api.execute(ready, opts.mode || "copy");
  if (!res || (res.ok === false && !res.results)) {
    return { kind: "relocate", applied: [], failed: [], verify: null, blocked: [],
             error: res?.error || "执行失败" };
  }

  // 移动成功后：刷新模型下拉框（新文件才会出现在列表里）→ 复查
  onStatus("正在刷新模型列表并复查…");
  await refreshModelLists(app);
  const verify = await reanalyze(app);

  return {
    kind: "relocate",
    applied: (res.results || []).filter((r) => r.ok),
    failed: (res.results || []).filter((r) => !r.ok).concat(
      (res.blocked || []).map((b) => ({ key: b.key, reason: b.reason }))),
    verify,
    blocked: res.blocked || [],
  };
}

// -------------------------------------------------------------- 复查 / 撤销
/**
 * 用同一套 analyze 复查当前图。原 adapter_dialog.js:665 _reanalyze 的逻辑部分。
 * 失败返回 null（调用方按"复查没跑成"展示，不伪造成功）。
 */
export async function reanalyze(app) {
  try {
    const minimal = extractMinimal(app.graph.serialize());
    const rep = await api.analyze(minimal, currentWorkflowName(app));
    return rep && rep.ok ? rep : null;
  } catch (e) {
    console.warn("[ModelAutoAdapter] 复查失败", e);
    return null;
  }
}

/**
 * 撤销一次归位移动 + 刷新模型列表 + 复查。
 * 原 adapter_dialog.js:751 与 :897 两处撤销按钮的公共逻辑。
 *
 * @returns {{ok, verify?, error?}}
 */
export async function undoMove(app, txId) {
  const r = await api.undo(txId);
  if (!r || !r.ok) {
    return { ok: false, error: r?.error || "撤销失败" };
  }
  await refreshModelLists(app);
  const verify = await reanalyze(app);
  return { ok: true, verify };
}
