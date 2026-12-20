// panel.js —— 「校准」侧边栏界面（V2.0 P4）
//
// 结构：状态头 → 统计芯片 → 问题列表 → 缺失 Embedding 提示 → 底部操作区
// 视图：problems（主视图）/ settings（扫描目录配置）/ undo（归位撤销）/
//       plan（归位确认，src→dst 摆在明面上再执行）
//
// 原则：
//   · 所有异常全部展示，包括不能自动修复的（只说明原因，不给假按钮）；
//   · 正常项只显示总数；
//   · 修复成功 → problems.sync(verify) 自动移除；失败 → 卡片保留并显示原因；
//   · 不依赖任何弹窗 DOM；修复执行走 actions.js。

import { api } from "./api_client.js";
import {
  applyCalibration, currentWorkflowName, extractMinimal, refreshModelLists, saveWorkflowAs,
} from "./workflow_hooks.js";
import * as A from "./actions.js";
import * as P from "./problems.js";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function fmtSize(bytes) {
  const b = Number(bytes || 0);
  if (!b) return "-";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}

function shortPath(p, keep = 2) {
  if (!p) return "";
  const parts = String(p).replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.slice(-keep).join("/");
}

export class ProblemsPanel {
  constructor(app) {
    this.app = app;
    this.container = null;
    this.view = "problems";      // problems | settings | undo | plan | saved | dupes | lost
    this.busy = false;           // 修复动作执行中
    this.scanning = false;
    this.expanded = new Set();   // 展开的卡片 key
    this.chosen = new Map();     // key -> {absPath, choice}（多候选手动选择）
    this.planCtx = null;         // relocatePlan 的返回（确认视图用）
    this.pendingSave = null;     // {before, expected} 校准后待保存的副本上下文
    this.lastSave = null;        // 保存副本的结果（saved 视图用）
    this.dupesResult = null;     // 重复模型检测结果
    this.dupesState = null;      // 重复模型检测进度
    this.lostResult = null;      // 失联记录（索引里有、磁盘上没了）
    this.pluginResult = null;    // 当前工作流的插件依赖报告
    this._pluginFor = null;      // 上面这份报告对应的工作流名（切流后重算）
    this._probe = null;          // 最近一次目录探测结果
    this.flashMsg = null;        // {cls, text}
    this._unsub = null;
    this._scanTimer = null;
    this._dupesTimer = null;
  }

  mount(container) {
    this.container = container;
    this._unsub = P.subscribe(() => this.render());
    this.render();
  }

  destroy() {
    if (this._unsub) this._unsub();
    this._unsub = null;
    if (this._scanTimer) { clearInterval(this._scanTimer); this._scanTimer = null; }
    if (this._dupesTimer) { clearInterval(this._dupesTimer); this._dupesTimer = null; }
    if (this.container) this.container.textContent = "";
    this.container = null;
  }

  /**
   * @param {string} text
   * @param {string} cls  ok | warn | bad | ""
   * @param {string} [ownerView]  这条提示归属的视图；默认当前视图。
   *   异步提示可能在一轮操作结束后才回来，届时用户也许已切页，
   *   所以提示带视图归属，避免串到别的页（用户 2026-12-02 反馈）。
   */
  flash(text, cls = "", ownerView) {
    this.flashMsg = text ? { text, cls, view: ownerView || this.view } : null;
    const elx = this.container?.querySelector(".maa-flash");
    // 当前是「当前工作流」总览页、而这条提示属于别的视图 -> 不写进 DOM
    const showHere = !(this.view === "problems" && this.flashMsg && this.flashMsg.view !== "problems");
    if (elx) {
      elx.textContent = showHere ? (this.flashMsg?.text || "") : "";
      elx.className = `maa-flash ${showHere ? (this.flashMsg?.cls || "") : ""}`;
    } else if (this.container) {
      this.render();
    }
  }

  // ================================================================ 渲染
  render() {
    const c = this.container;
    if (!c) return;
    // 「当前工作流」总览页是全流程单流视图，只显示本视图产生的提示，
    // 别的视图的异步提示不能串进来（用户 2026-12-02 反馈）。
    if (this.view === "problems" && this.flashMsg && this.flashMsg.view !== "problems") {
      this.flashMsg = null;
    }
    c.textContent = "";
    const root = el("div", "maa-side-root");
    c.appendChild(root);

    root.appendChild(this._navBar());

    if (this.view === "settings") { this._renderSettings(root); return; }
    if (this.view === "dupes") { this._renderDupes(root); return; }
    if (this.view === "plan") { this._renderPlan(root); return; }
    if (this.view === "saved") { this._renderSaved(root); return; }
    this.view = "problems";
    this._renderProblems(root);
  }

  _navBar() {
    const nav = el("div", "maa-links maa-topnav");
    nav.style.cssText = "display:flex;align-items:center;gap:18px;padding:6px 2px 10px;border-bottom:1px solid rgba(127,127,140,0.22);margin-bottom:8px";
    const add = (text, view, tip) => {
      const b = el("button", `maa-link${this.view === view ? " active" : ""}`, text);
      b.style.cssText = "font-size:15px;font-weight:700;padding:2px 2px 4px";
      if (tip) b.title = tip;
      b.addEventListener("click", () => {
        this.view = view;
        this.render();
        if (view === "problems") {
          this._redetect();
        } else if (view === "dupes") {
          if (!(this.dupesState && this.dupesState.running)) this._runDupes();
        }
      });
      nav.appendChild(b);
    };
    add("校准", "problems", "模型归位与路径校准");
    add("去重", "dupes", "检测查找目录中的重复模型并给出建议");
    add("设置", "settings", "设置模型查找目录（支持多个目录）");
    return nav;
  }

  _flashEl() {
    const f = el("div", `maa-flash ${this.flashMsg?.cls || ""}`, this.flashMsg?.text || "");
    return f;
  }

  _renderProblems(root) {
    const st = P.stats();
    const wf = P.workflowInfo();

    // ---- 头部：标题 + 一行统计（不再用大卡片） ----
    const head = el("div", "maa-side-head maa-head-row");
    head.appendChild(el("div", "maa-side-title", "模型位置校准"));
    const stats = el("div", "maa-head-stats");
    stats.title = st.summary
      ? `检测于 ${wf.at ? new Date(wf.at).toLocaleTimeString() : "—"}` +
        ((st.summary.refs || 0) > (st.total || 0) ? `；${st.summary.refs} 个节点引用这些模型` : "") +
        (st.ignored > 0 ? `；${st.ignored} 个被忽略/绕过的节点未参与检测` : "")
      : "尚未检测";
    if (st.summary) {
      if (st.ok) stats.appendChild(el("span", "maa-stat ok", `${st.ok} 正常`));
      stats.appendChild(el("span", `maa-stat ${st.problems ? "warn" : "ok"}`,
        st.problems ? `${st.problems} 问题` : "无问题"));
      if (st.ignored > 0) stats.appendChild(el("span", "maa-stat muted", `${st.ignored} 忽略`));
    } else {
      stats.appendChild(el("span", "maa-stat muted", "尚未检测"));
    }
    head.appendChild(stats);
    root.appendChild(head);

    if (!st.summary && st.problems === 0) {
      root.appendChild(el("div", "maa-empty", "还没检测当前工作流，点下面的「重新检测」。"));
    }

    // ---- 反馈条 ----
    root.appendChild(this._flashEl());

    // ---- 问题列表：明确拆分为「路径校准」与「模型归位」两大分区 ----
    const entries = P.all();
    if (st.summary && entries.length === 0) {
      root.appendChild(el("div", "maa-empty maa-empty-ok",
        "当前工作流没有发现模型问题。"));
    }
    if (entries.length) {
      const relocateEntries = entries.filter((e) => {
        const s = e?.item?.status;
        return s === "relocate" || s === "relocate_confirm";
      });
      const calibrateEntries = entries.filter((e) => {
        const s = e?.item?.status;
        return s !== "relocate" && s !== "relocate_confirm";
      });

      if (calibrateEntries.length) {
        const sec = el("div", "maa-section");
        const secTitle = el("div", "maa-group-title",
          `路径校准（${calibrateEntries.length}）· 只改工作流节点路径，不动硬盘文件`);
        secTitle.style.cssText = "margin:8px 0 6px;font-size:12px;font-weight:600;color:#8cb4ff;";
        sec.appendChild(secTitle);
        const list = el("div", "maa-list");
        for (const e of calibrateEntries) list.appendChild(this._problemCard(e));
        sec.appendChild(list);
        root.appendChild(sec);
      }

      if (relocateEntries.length) {
        const sec = el("div", "maa-section");
        const secTitle = el("div", "maa-group-title",
          `模型归位（${relocateEntries.length}）· 移动硬盘文件到正确的模型目录`);
        secTitle.style.cssText = "margin:12px 0 6px;font-size:12px;font-weight:600;color:#f5b864;";
        sec.appendChild(secTitle);
        const list = el("div", "maa-list");
        for (const e of relocateEntries) list.appendChild(this._problemCard(e));
        sec.appendChild(list);
        root.appendChild(sec);
      }
    }

    // ---- 缺失 Embedding（独立提示，不算问题状态） ----
    const embs = P.missingEmbeddings();
    if (embs.length) {
      const box = el("div", "maa-emb");
      box.appendChild(el("div", "maa-group-title", `缺失的 Embedding（${embs.length}）`));
      for (const e of embs) {
        const line = el("div", "maa-emb-row");
        line.appendChild(el("code", "maa-v", e.value));
        line.appendChild(el("div", "maa-row-reason",
          `节点 ${e.node_type} #${e.node_id} —— Embedding 只做提示，不自动处理`));
        box.appendChild(line);
      }
      root.appendChild(box);
    }

    // ---- 底部操作 ----
    root.appendChild(this._footerProblems());
  }

  _problemCard(entry) {
    const it = entry.item;
    const row = el("div", "maa-row maa-row-flat");
    const head = el("div", "maa-row-head");
    const expanded = this.expanded.has(entry.key);
    const selectable = A.canCalibrate(it) || A.canRelocate(it);

    // 状态徽章
    head.appendChild(el("span", `maa-badge ${P.STATUS_SEVERITY[it.status] || "muted"}`,
      P.STATUS_TEXT[it.status] || it.status));

    // ---- 折叠态只有两行：模型名 / 出处 ----
    const main = el("div", "maa-row-main");
    const title = el("div", "maa-row-title");
    title.appendChild(el("code", "maa-v", it.file_name || it.value || "(空)"));
    const cnt = (it.refs || []).length;
    if (cnt > 1) title.appendChild(el("span", "maa-tag", `${cnt} 个节点`));
    main.appendChild(title);

    const where = (it.chosen && it.chosen.abs_path) || ((it.candidates || [])[0] || {}).abs_path;
    const sub = el("div", "maa-row-sub");
    sub.textContent = `${it.category_label || "未知类别"} · ${P.PROBLEM_TITLE[it.status] || "需要处理"}`;
    sub.title = where ? `${sub.textContent}\n实际位置：${where}` : sub.textContent;
    main.appendChild(sub);
    if (where) row.title = `实际位置：${where}`;

    if (entry.failedReason) {
      const f = el("div", "maa-row-fail");
      f.textContent = `上次修复失败：${entry.failedReason}`;
      main.appendChild(f);
    }

    // ---- 展开区：精简显示关键路径、节点与候选 ----
    const detail = el("div", "maa-row-detail");
    if (expanded) {
      const kv = (k, v, cls) => {
        if (!v) return;
        const line = el("div", "maa-row-value");
        line.appendChild(el("span", "maa-k", k));
        line.appendChild(el("code", `maa-v ${cls || ""}`, v));
        detail.appendChild(line);
      };
      kv("原路径", it.value);
      if (it.chosen && it.chosen.abs_path) kv("实际位置", it.chosen.abs_path);
      if (it.chosen && it.chosen.choice && !it.chosen.already_valid) kv("改为", it.chosen.choice, "maa-new");
      if (it.relocate && it.relocate.dst) kv("归位到", it.relocate.dst);

      for (const ref of (it.refs || []).slice(0, 4)) {
        const nline = el("div", "maa-node-line");
        nline.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;";
        nline.appendChild(el("span", "", `#${ref.node_id} ${ref.node_type || ""}${ref.widget ? ` · ${ref.widget}` : ""}`));
        const loc = el("button", "maa-btn-xs", "定位");
        loc.style.cssText = "padding:1px 7px;font-size:11px;border-radius:4px;border:1px solid rgba(148,163,184,0.3);background:rgba(30,41,59,0.7);color:#cbd5e1;cursor:pointer;flex-shrink:0;";
        loc.title = "在画布中居中高亮该节点";
        loc.onclick = (ev) => {
          ev.stopPropagation();
          const g = this.app?.graph || window.app?.graph;
          const c = this.app?.canvas || window.app?.canvas;
          const node = g?.getNodeById?.(Number(ref.node_id)) || g?.getNodeById?.(ref.node_id);
          if (node && c) {
            if (c.centerOnNode) c.centerOnNode(node);
            if (c.selectNode) c.selectNode(node, false);
            g.setDirtyCanvas?.(true, true);
          }
        };
        nline.appendChild(loc);
        detail.appendChild(nline);
      }
      if ((it.refs || []).length > 4) {
        detail.appendChild(el("div", "maa-node-line", `…等 ${it.refs.length} 个节点`));
      }

      const cands = it.candidates || [];
      if (cands.length) {
        const cbox = el("div", "maa-cands");
        cbox.appendChild(el("div", "maa-cands-title", `候选 (${cands.length}) · 点击指定`));
        for (const c of cands) {
          const cur = this.chosen.get(entry.key);
          const picked = cur ? cur.absPath === c.abs_path : false;
          const line = el("button", `maa-cand ${picked ? "picked" : ""}`);
          line.appendChild(el("span", "maa-cand-name", c.file_name));
          line.appendChild(el("span", "maa-cand-meta", fmtSize(c.size)));
          if (c.similarity) {
            line.appendChild(el("span", "maa-cand-meta", `${(c.similarity * 100).toFixed(0)}%`));
          }
          const p2 = el("span", "maa-cand-path", shortPath(c.abs_path, 3));
          p2.title = c.abs_path;
          line.appendChild(p2);
          line.addEventListener("click", () => this._pick(entry, it, c));
          cbox.appendChild(line);
        }
        detail.appendChild(cbox);
      }
    }
    main.appendChild(detail);

    // ---- 右侧：一个主操作 + 展开箭头 ----
    const side = el("div", "maa-row-side");
    if (A.canCalibrate(it)) {
      const b = el("button", "maa-btn primary maa-small", "路径校准");
      b.title = "模型文件不移动，按照模型实际位置修改工作流里的路径";
      b.disabled = this.busy;
      b.addEventListener("click", (e) => { e.stopPropagation(); this._runCalibrateOne(entry); });
      side.appendChild(b);
    } else if (A.canRelocate(it)) {
      const b = el("button", "maa-btn primary maa-small", "模型归位");
      b.title = "按照工作流里的模型位置把模型放好（执行前先展示计划）";
      b.disabled = this.busy;
      b.addEventListener("click", (e) => { e.stopPropagation(); this._runRelocateOne(entry); });
      side.appendChild(b);
    }
    side.appendChild(el("span", "maa-caret", expanded ? "▴" : "▸"));

    const flip = (e) => {
      if (e.target.closest("button, input, .maa-cands, a")) return;
      if (this.expanded.has(entry.key)) this.expanded.delete(entry.key);
      else this.expanded.add(entry.key);
      this.render();
    };
    head.addEventListener("click", flip);
    head.appendChild(main);
    head.appendChild(side);
    row.appendChild(head);
    return row;
  }

  _footerProblems() {
    const foot = el("div", "maa-side-foot");
    const relocN = P.all().filter((e) => A.canRelocate(e.item)).length;
    const calN = P.all().filter((e) => A.canCalibrate(e.item)).length;
    if (relocN >= 1) {
      const batch = el("button", "maa-btn ghost maa-small", `一键模型归位（${relocN}）`);
      batch.title = "按照工作流里的模型位置把模型放好，确认计划后一次执行";
      batch.disabled = this.busy;
      batch.addEventListener("click", () => this._batchRelocate());
      foot.appendChild(batch);
    }
    if (calN >= 1) {
      const calAll = el("button", "maa-btn ghost maa-small", `一键路径校准（${calN}）`);
      calAll.title = "按照模型实际位置批量修改当前工作流里的路径";
      calAll.disabled = this.busy;
      calAll.addEventListener("click", async () => {
        for (const e of P.all().filter((x) => A.canCalibrate(x.item))) {
          await this._runCalibrateOne(e);
        }
      });
      foot.appendChild(calAll);
    }
    if (this.pendingSave) {
      const row1 = el("div", "maa-side-foot-row");
      const save = el("button", "maa-btn primary maa-small", "保存修复副本");
      save.title = "存成新文件，不覆盖原工作流";
      save.disabled = this.busy;
      save.addEventListener("click", () => this._saveCopy(save));
      row1.appendChild(save);
      foot.appendChild(row1);
    }
    return foot;
  }

  // ================================================================ 修复动作
  async _batchRelocate() {
    if (this.busy) return;
    const rep = P.getLastReport();
    if (!rep) { this.flash("先点一次「重新检测」", "warn"); return; }
    this.busy = true;
    this.flash("正在生成批量归位计划…", "");
    const res = await A.relocatePlan(rep, { selected: null });
    this.busy = false;
    if (!res.ready.length) {
      this.flash(res.error || "没有可归位的项（可能全被冲突检查或预检拦下）", "warn");
      this.render();
      return;
    }
    this.planCtx = res;   // 复用同一个确认视图，里面已支持 N 项一次执行
    this.view = "plan";
    this.render();
  }

  _selectedMapFor(entry) {
    const m = new Map();
    for (const [k, v] of this.chosen) m.set(k, { ...v, selected: true });
    if (entry) {
      // 只修一个卡片时：其它可修项不参与（selected=false），避免「点一个修一片」
      for (const e of P.all()) {
        if (!m.has(e.key)) m.set(e.key, { selected: e.key === entry.key });
      }
    }
    return m;
  }

  async _pick(entry, it, candidate) {
    if (this.busy) return;
    this.busy = true;
    this.flash("正在确认候选文件…");
    const res = await A.pickCandidate(it, candidate);
    this.busy = false;
    if (!res.ok) {
      this.flash(res.error, "bad");
      return;
    }
    this.chosen.set(entry.key, { absPath: candidate.abs_path, choice: res.choice });
    this.flash("已选定候选，点「矫正路径」生效。");
    this.render();
  }

  /** 修复完成后统一收尾：把 verify 同步进问题表 + 标记失败原因。 */
  async _afterAction(result) {
    const failByKey = [];
    for (const f of (result.failed || [])) {
      failByKey.push(f);
    }
    // verify 里还存在的问题 → 更新/保留；不存在 → 自动移除（problems.sync 完成）
    if (result.verify && result.verify.ok) {
      P.sync(result.verify, { reset: false });
    } else if (result.verify) {
      this.flash("修复后的复查没有跑成，问题列表可能不是最新的", "warn");
    }
    // 失败原因挂到对应卡片（有 key 用 key；没有按 node_id+widget 反查）
    for (const f of failByKey) {
      const reason = f.reason || f.error || "未知原因";
      let key = f.key || null;
      if (!key) {
        for (const e of P.all()) {
          const hit = (e.item.refs || []).some(
            (r) => String(r.node_id) === String(f.node_id) && r.widget === f.widget);
          if (hit) { key = e.key; break; }
        }
      }
      if (key) P.markFailure(key, reason);
      else this.flash(`有未完成的修复项：${reason}`, "warn");
    }
    this.render();
  }

  /** 当前图的完整副本（保存副本时用来做 diff，必须在校准写入之前抓）。 */
  _snapshotFull() {
    try {
      return JSON.parse(JSON.stringify(this.app.graph.serialize()));
    } catch (e) {
      return null;
    }
  }

  async _runCalibrateOne(entry) {
    if (this.busy) return;
    this.busy = true;
    this.flash("正在矫正路径…", "");
    const report = P.getLastReport();
    if (!report) { this.busy = false; this.flash("没有可用的检测结果，请先重新检测", "bad"); return; }
    // 先留一份“改之前”的完整工作流，之后保存副本时用它证明只改了该改的字段
    const beforeFull = this._snapshotFull();
    const res = await A.correctPath(this.app, report, {
      selected: this._selectedMapFor(entry),
      onStatus: (m) => this.flash(m, ""),
    });
    this.busy = false;
    if (res.error) {
      P.markFailure(entry.key, res.error);
      this.flash(res.error, "bad");
      this.render();
      return;
    }
    const okN = (res.applied || []).length;
    const failN = (res.failed || []).length;
    if (okN && beforeFull) {
      this.pendingSave = {
        before: beforeFull,
        expected: (res.applied || []).map((a) => ({
          node_id: a.node_id, widget: a.widget, new: a.new,
          node_type: a.node_type, scope: a.scope,
        })),
        at: Date.now(),
      };
    }
    this.flash(
      okN && !failN ? `矫正完成（${okN} 处），问题已自动移除。需要留档就点「保存修复副本」` :
      okN && failN ? `矫正完成 ${okN} 处，未完成 ${failN} 处` :
      "没有实际写入任何取值", failN ? "warn" : "ok");
    await this._afterAction(res);
  }

  async _runRelocateOne(entry) {
    if (this.busy) return;
    this.busy = true;
    this.flash("正在生成归位计划并预检…", "");
    const report = P.getLastReport();
    if (!report) { this.busy = false; this.flash("没有可用的检测结果，请先重新检测", "bad"); return; }
    const res = await A.relocatePlan(report, { selected: this._selectedMapFor(entry) });
    this.busy = false;
    if (res.error) {
      P.markFailure(entry.key, res.error);
      this.flash(res.error, "bad");
      this.render();
      return;
    }
    if (!res.ready.length) {
      const why = (res.blocked[0] && res.blocked[0].blocked_reason)
        || (res.errors[0] && res.errors[0].reason) || "预检未通过";
      P.markFailure(entry.key, `归位预检未通过：${why}`);
      this.flash(`归位预检未通过：${why}`, "bad");
      this.render();
      return;
    }
    this.planCtx = res;
    this.view = "plan";
    this.render();
  }

  _renderPlan(root) {
    const ctx = this.planCtx;
    root.appendChild(this._headBar("模型归位 · 确认计划"));
    if (!ctx) { root.appendChild(el("div", "maa-empty", "没有待确认的计划。")); root.appendChild(this._footBack()); return; }

    const body = el("div", "maa-body");
    const plan = ctx.plan || {};
    const blocked = ctx.blocked || [];
    const ready = ctx.ready || [];
    body.appendChild(el("div", "maa-group-title",
      `可执行 ${ready.length} 项，受阻 ${blocked.length} 项，合计 ${fmtSize(plan.total_bytes)}`));
    if (plan.preflight && plan.preflight.blocking_count) {
      const warn = el("div", "maa-alert");
      warn.textContent = `预检发现 ${plan.preflight.blocking_count} 个阻断项：` +
        plan.preflight.issues.filter((i) => i.blocking).map((i) => i.reason).slice(0, 3).join("；");
      body.appendChild(warn);
    }
    const list = el("div", "maa-list");
    for (const p of (plan.plans || [])) {
      const noopRow = !!p.noop;
      const okRow = p.ready && !p.conflict;
      const row = el("div", `maa-row ${okRow || noopRow ? "" : "maa-row-blocked"}`);
      const head = el("div", "maa-row-head");
      head.appendChild(el("span", `maa-badge ${noopRow ? "ok" : okRow ? "auto" : "bad"}`,
        noopRow ? "已就位" : okRow ? "可执行" : "受阻"));
      const main = el("div", "maa-row-main");
      main.appendChild(el("div", "maa-row-title", `${p.category_label} · ${p.workflow_value}`));
      const from = el("div", "maa-row-path", `从 ${p.src}`); from.title = p.src;
      const to = el("div", "maa-row-path", `到 ${p.dst}`); to.title = p.dst;
      main.appendChild(from); main.appendChild(to);
      main.appendChild(el("div", "maa-row-reason",
        `${fmtSize(p.need_bytes)} · 复制（默认保留原文件）· 校验：大小 + SHA256` +
        (p.blocked_reason ? ` · ${p.blocked_reason}` : "")));
      head.appendChild(main);
      row.appendChild(head);
      list.appendChild(row);
    }
    for (const e of (ctx.errors || [])) {
      const row = el("div", "maa-row maa-row-blocked");
      row.appendChild(el("div", "maa-row-title", e.key || ""));
      row.appendChild(el("div", "maa-row-reason", e.reason));
      list.appendChild(row);
    }
    body.appendChild(list);
    root.appendChild(body);

    const foot = el("div", "maa-side-foot");
    const status = el("div", "maa-side-foot-note",
      "确认无误后再执行：执行时会把模型复制到 ComfyUI 目录（默认保留原文件）。禁止覆盖同名文件，失败会保留原文件。");
    foot.appendChild(status);
    const row = el("div", "maa-side-foot-row");
    const back = el("button", "maa-btn ghost", "返回");
    back.addEventListener("click", () => { this.planCtx = null; this.view = "problems"; this.render(); });
    row.appendChild(back);
    const go = el("button", "maa-btn primary", `执行归位（${ready.length} 项）`);
    go.disabled = ready.length === 0 || this.busy;
    go.addEventListener("click", () => this._executePlan(ready));
    row.appendChild(go);
    foot.appendChild(row);
    root.appendChild(foot);
  }

  async _executePlan(ready) {
    if (!ready.length || this.busy) return;
    this.busy = true;
    this.flash("正在复制文件…（大文件请耐心等）", "");
    const res = await A.relocateExecute(this.app, ready, {
      onStatus: (m) => this.flash(m, ""),
    });
    this.busy = false;
    this.planCtx = null;
    this.view = "problems";
    const okN = (res.applied || []).length;
    const failN = (res.failed || []).length;
    this.flash(
      okN && !failN ? `归位完成（${okN} 项），问题已自动移除` :
      okN && failN ? `归位完成 ${okN} 项，未完成 ${failN} 项` :
      (res.error || "没有实际移动任何文件"), failN ? "warn" : "ok");
    await this._afterAction(res);
  }

  // ================================================================ 保存副本
  /**
   * 保存校准副本：
   *   有 pendingSave（刚做完矫正路径）→ 走后端受控写入：diff 通过才落盘，
   *   写完回读解析 + 二次分析，全程不覆盖原文件；
   *   没有校准上下文 → 退回 ComfyUI 自己的另存为（用户可能只是想存档）。
   */
  async _saveCopy(btn) {
    if (this.busy) return;
    if (!this.pendingSave) {
      const ok = await saveWorkflowAs(this.app);
      if (!ok) this.flash("没能打开另存为窗口，请用 ComfyUI 自己的保存按钮", "warn");
      return;
    }
    const after = this._snapshotFull();
    if (!after) {
      this.flash("读不到当前工作流，没法保存副本", "bad");
      return;
    }
    this.busy = true;
    if (btn) btn.disabled = true;
    this.flash("正在比对改动并保存副本…", "");
    try {
      const res = await api.saveCopy({
        before: this.pendingSave.before,
        after,
        name: currentWorkflowName(this.app),
        expected: this.pendingSave.expected,
      });
      this.busy = false;
      if (!res || !res.ok) {
        this.flash(res?.error || "保存失败", "bad");
        this.lastSave = res && res.diff ? res : null;
        if (this.lastSave) this.view = "saved";
        this.render();
        return;
      }
      this.lastSave = res;
      this.pendingSave = null;
      this.view = "saved";
      this.flash(res.warning || "副本已保存，并已验证", res.warning ? "warn" : "ok");
      this.render();
    } catch (e) {
      this.busy = false;
      this.flash(`保存失败: ${e && e.message ? e.message : e}`, "bad");
      this.render();
    }
  }

  _renderSaved(root) {
    const res = this.lastSave;
    root.appendChild(this._headBar("保存结果"));
    const body = el("div", "maa-body");
    if (!res) {
      body.appendChild(el("div", "maa-empty", "没有保存记录。"));
      root.appendChild(body);
      root.appendChild(this._footBack());
      return;
    }
    const ok = !!res.ok;
    const card = el("div", "maa-card");
    card.appendChild(el("div", "maa-card-title", ok ? "已保存为新文件" : "没有保存"));
    const d = res.diff || {};
    const changes = (d.changes || []).length;
    const unexpected = (d.unexpected || []).length;
    const missing = (d.missing || []).length;
    const v = res.verify || {};
    const rows = ok ? [
      ["文件名", res.file_name || "-"],
      ["位置", res.dir || "-"],
      ["大小", fmtSize(res.bytes)],
      ["改动处数", changes],
      ["超出范围的改动", unexpected ? `${unexpected}（已阻止）` : "无"],
      ["没落地的改动", missing ? `${missing}（已阻止）` : "无"],
      ["回读解析", v.parsed ? "通过" : "失败"],
      ["回读与写入一致", v.same_as_written ? "一致" : "不一致"],
      ["重新检测", v.analysis_ok ? "全部已就位" : "仍有引用未就位"],
    ] : [
      ["原因", res.error || "未知"],
      ["实际改动处数", changes],
      ["超出范围的改动", unexpected],
      ["没落地的改动", missing],
    ];
    for (const [k, val] of rows) {
      const row = el("div", "maa-kv");
      row.appendChild(el("span", "maa-k", k));
      row.appendChild(el("span", "maa-v2", String(val)));
      card.appendChild(row);
    }
    body.appendChild(card);

    if (ok && (d.changes || []).length) {
      const card2 = el("div", "maa-card");
      card2.appendChild(el("div", "maa-card-title", "这次改了什么"));
      for (const c of d.changes.slice(0, 12)) {
        const line = el("div", "maa-hint");
        line.textContent = `节点 #${c.node_id}${c.scope ? `（分块 ${c.scope}）` : ""} · ` +
          `第 ${c.index + 1} 个控件：${c.old} → ${c.new}`;
        card2.appendChild(line);
      }
      if (d.changes.length > 12) {
        card2.appendChild(el("div", "maa-hint", `还有 ${d.changes.length - 12} 处未列出`));
      }
      body.appendChild(card2);
    }

    if (ok && res.path) {
      const card3 = el("div", "maa-card");
      card3.appendChild(el("div", "maa-card-title", "完整路径（可复制）"));
      const p = document.createElement("textarea");
      p.className = "maa-textarea";
      p.rows = 2;
      p.readOnly = true;
      p.value = res.path;
      card3.appendChild(p);
      card3.appendChild(el("div", "maa-hint",
        "原件没有被改动。要打开副本，用侧边栏「工作流」列表里的同名文件。"));
      body.appendChild(card3);
    }

    root.appendChild(body);
    root.appendChild(this._footBack());
  }

  // ================================================================ 重新检测
  /**
   * 重新检测 = 先把模型目录按磁盘现状扫一遍（增量，秒级），再分析当前工作流。
   *
   * 为什么必须先扫：用户改完模型位置、点「重新检测」时，期待的是“现在到底怎么样”。
   * 只重跑分析的话，索引里还是旧路径，结果当然一模一样——看起来像按钮没用。
   */
  async _redetect(opts = {}) {
    if (this.busy) return;
    const withScan = opts.withScan !== false;
    this.busy = true;
    try {
      if (withScan) {
        this.flash("正在检查模型目录…", "");
        const ok = await this._quickRescan();
        if (!ok) this.flash("模型目录这次没扫全，按现有索引继续检测", "warn");
      }
      this.flash("正在检测当前工作流…", "");
      const minimal = extractMinimal(this.app.graph.serialize());
      const rep = await api.analyze(minimal, currentWorkflowName(this.app), { refresh: true });
      this.busy = false;
      if (rep && rep.ok) {
        P.sync(rep, { reset: false, workflow: currentWorkflowName(this.app) });
        this.lostResult = null;   // 扫描过一轮了，失联清单要重新取
        // 统计就在标题右侧，不再重复一条绿色横幅
        this.flashMsg = null;
      } else {
        this.flash(rep?.error || "检测失败", "bad");
      }
    } catch (e) {
      this.busy = false;
      this.flash(`检测失败: ${e && e.message ? e.message : e}`, "bad");
    }
    this.render();
  }

  /** 触发一次增量扫描并等它结束（最多等 90 秒，扫不完就先按现有索引走）。 */
  async _quickRescan() {
    const started = await api.scan({ incremental: true });
    if (!started || !started.ok) {
      // 已有扫描在跑时不算失败，等它结束即可
      if (!(started && started.started === false)) return false;
    }
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      const st = await api.scanStatus();
      if (!st || !st.ok) continue;
      const s = st.state || {};
      if (!s.running) return true;
    }
    return false;
  }

  async _runScan(btn) {
    if (this.scanning || this.busy) return;
    this.scanning = true;
    this.flash("正在后台扫描模型目录…", "");
    await api.scan({ incremental: true });
    if (this._scanTimer) clearInterval(this._scanTimer);
    this._scanTimer = setInterval(async () => {
      const st = await api.scanStatus();
      if (!st || !st.ok) return;
      const s = st.state || {};
      if (s.running) {
        this.flash(`扫描中：${s.scanned || 0} 个文件 · ${shortPath(s.current_dir || "", 1)}`, "");
      } else {
        clearInterval(this._scanTimer); this._scanTimer = null;
        this.scanning = false;
        this.flash(`扫描完成：${s.scanned || 0} 个文件（新增 ${s.added || 0}）`, "ok");
        this._redetect({ withScan: false });
      }
    }, 700);
  }

  // ================================================================ 设置视图
  async _renderSettings(root) {
    root.appendChild(this._headBar("查找目录"));
    const body = el("div", "maa-body");
    const st = await api.status();
    const cfg = (st && st.config) || {};
    const idx = (st && st.index) || {};
    const roots = (st && st.scan_roots) || [];
    const draft = roots.map((r) => ({ ...r }));
    if (!this._probe) this._probe = null;   // 最近一次路径探测结果

    // ---- 索引摘要（一行） ----
    const head = el("div", "maa-card");
    head.appendChild(el("div", "maa-card-title", "索引"));
    const line = el("div", "maa-kv");
    line.appendChild(el("span", "maa-k", "已索引模型"));
    line.appendChild(el("span", "maa-v", `${idx.total ?? 0} 个`));
    head.appendChild(line);
    head.appendChild(el("div", "maa-hint",
      `上次扫描 ${idx.indexed_at ? new Date(Number(idx.indexed_at) * 1000).toLocaleString() : "从未"}`));
    body.appendChild(head);

    // ---- 目录列表 ----
    const card = el("div", "maa-card");
    card.appendChild(el("div", "maa-card-title", "查找目录"));
    card.appendChild(el("div", "maa-hint",
      "可添加多个查找目录（例如 F:\\ComfyUI-aki-v3 和 F:\\下载），模型归位、路径校准、重复校准都会在这些目录里查找。"));

    const list = el("div", "maa-dirs");
    const renderList = () => {
      list.textContent = "";
      if (!draft.length) {
        list.appendChild(el("div", "maa-empty", "还没有任何扫描目录。"));
      }
      draft.forEach((r, i) => {
        const row = el("div", "maa-dir");
        const top = el("div", "maa-dir-top");
        const pathInp = document.createElement("input");
        pathInp.type = "text";
        pathInp.className = "maa-input";
        pathInp.value = r.path || "";
        pathInp.placeholder = "输入目录路径…";
        pathInp.style.cssText = "flex:1 1 auto;min-width:0;font-size:12px;padding:4px 6px";
        pathInp.addEventListener("input", () => { r.path = pathInp.value.trim(); });
        top.appendChild(pathInp);
        if (r.enabled !== false && r.accessible === false) {
          top.appendChild(el("span", "maa-tag bad", "不可访问"));
        }
        row.appendChild(top);
        if (r.enabled !== false && r.accessible === false && r.reason) {
          row.appendChild(el("div", "maa-hint", r.reason));
        }
        const ops = el("div", "maa-dir-ops");
        const mkToggle = (label, key) => {
          const lab = el("label", "maa-mini");
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = r[key] !== false;
          cb.addEventListener("change", () => { r[key] = cb.checked; renderList(); });
          lab.appendChild(cb);
          lab.appendChild(el("span", "", label));
          return lab;
        };
        ops.appendChild(mkToggle("启用", "enabled"));
        ops.appendChild(mkToggle("含子目录", "recursive"));
        const del = el("button", "maa-btn ghost maa-small", "删除");
        del.title = "只从查找列表里移除，不会删除磁盘文件";
        del.addEventListener("click", () => { draft.splice(i, 1); renderList(); });
        ops.appendChild(del);
        row.appendChild(ops);
        list.appendChild(row);
      });
    };
    renderList();
    card.appendChild(list);

    // ---- 添加目录 ----
    const addBox = el("div", "maa-add");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "maa-input";
    input.placeholder = "输入查找目录路径，例如 F:\\下载";
    addBox.appendChild(input);

    const probeOut = el("div", "maa-hint", "");
    const doAdd = () => {
      const p = (input.value || "").trim();
      if (!p) return;
      if (draft.some((r) => (r.path || "").toLowerCase() === p.toLowerCase())) {
        probeOut.textContent = "这个目录已经在列表里了";
        return;
      }
      draft.push({ path: p, tier: "", enabled: true, recursive: true });
      input.value = "";
      probeOut.textContent = "";
      renderList();
    };
    const btnAdd = el("button", "maa-btn ghost maa-small", "+ 添加");
    btnAdd.addEventListener("click", doAdd);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doAdd(); } });
    addBox.appendChild(btnAdd);
    card.appendChild(addBox);
    card.appendChild(probeOut);
    body.appendChild(card);

    // ---- 保存 ----
    const foot = el("div", "maa-card");
    const save = el("button", "maa-btn primary", "保存并重新扫描");
    save.addEventListener("click", async () => {
      if (this.busy) return;
      this.busy = true;
      save.disabled = true;
      const payload = draft
        .filter((r) => (r.path || "").trim())
        .map((r) => ({
          path: r.path,
          tier: r.tier || undefined,
          enabled: r.enabled !== false,
          recursive: r.recursive !== false,
        }));
      const w = await api.saveConfig({ scan_roots: payload });
      if (!w || !w.ok) {
        this.busy = false;
        save.disabled = false;
        this.flash(w?.error || "保存失败", "bad");
        return;
      }
      this.flash("目录已保存，正在扫描", "ok");
      const s = await api.scan({ full: false });
      this.busy = false;
      save.disabled = false;
      if (s && s.ok === false && s.error) this.flash(`已保存，但扫描没启动：${s.error}`, "warn");
      else this.flash("目录已保存，扫描已启动", "ok");
      // 扫描完再刷新这一页的可用性状态
      setTimeout(() => { if (this.view === "settings") this.render(); }, 2500);
    });
    foot.appendChild(save);
    body.appendChild(foot);

    root.appendChild(body);
    root.appendChild(this._footBack());
  }

  // ================================================================ 总览
  async _renderDupes(root) {
    root.appendChild(this._headBar("重复校准"));
    const body = el("div", "maa-body");

    body.appendChild(el("div", "maa-note",
      "判重规则：先比文件大小，大小相同才算 SHA256；一致才判为完全重复。"));

    let res = this.dupesResult;
    let st = this.dupesState;
    if (!res && !st) {
      try {
        const [r, s] = await Promise.all([api.duplicates(), api.duplicatesStatus()]);
        if (r && r.ok) res = r;
        if (s && s.ok) st = s.state;
      } catch (e) {
        body.appendChild(el("div", "maa-alert", `读取失败：${e && e.message ? e.message : e}`));
      }
      this.dupesResult = res;
      this.dupesState = st;
    }

    // ---- 状态行 ----
    const running = !!(st && st.running);
    const line = el("div", "maa-kv");
    line.appendChild(el("span", "maa-k", "状态"));
    let text = "还没检测过";
    if (running) {
      text = `正在比对 ${st.files_done}/${st.files_total}（${st.percent}%）`;
    } else if (st && st.phase === "cancelled") {
      text = "上次已取消";
    } else if (res && res.has_result !== false && res.finished) {
      text = `上次检测 ${new Date(Number(res.finished) * 1000).toLocaleString()}`;
    } else if (st && st.phase === "failed") {
      text = `上次失败：${st.error || "未知原因"}`;
    }
    line.appendChild(el("span", "maa-v2", text));
    body.appendChild(line);

    if (running && st.current) {
      const cur = el("div", "maa-row-path");
      cur.textContent = shortPath(st.current, 2);
      cur.title = st.current;
      body.appendChild(cur);
    }

    // ---- 按钮（仅检测中显示取消） ----
    if (running) {
      const row = el("div", "maa-row-actions");
      const b = el("button", "maa-btn ghost maa-small", "取消检测");
      b.addEventListener("click", async () => {
        b.disabled = true;
        await api.duplicatesCancel();
        this.flash("正在取消…", "");
      });
      row.appendChild(b);
      body.appendChild(row);
    }

    root.appendChild(body);
    if (running) this._startDupesPoll();

    // ---- 结果 ----
    const groups = (res && res.groups) || [];
    if (!running && res && res.has_result !== false && groups.length === 0) {
      root.appendChild(el("div", "maa-empty maa-empty-ok", "没有发现重复模型。"));
    }
    if (groups.length) {
      const list = el("div", "maa-list");
      const suggestDelPaths = [];
      for (const g of groups) {
        const kp = g.suggest_keep || (g.files[0] && g.files[0].abs_path);
        for (const f of (g.files || [])) {
          if (f.abs_path && f.abs_path !== kp) suggestDelPaths.push(f.abs_path);
        }
      }
      const sumBar = el("div", "maa-row-actions");
      sumBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px";
      sumBar.appendChild(el("div", "maa-group-title",
        `${groups.length} 组重复 · 可省 ${fmtSize(res.wasted_bytes)}`));
      if (suggestDelPaths.length) {
        const cleanAll = el("button", "maa-btn primary maa-small", `一键清理建议删除（${suggestDelPaths.length}）`);
        cleanAll.title = "把所有标为「建议删除」的重复文件移入回收站（保留每组建议保留项）";
        cleanAll.addEventListener("click", async () => {
          if (!window.confirm(`确定将 ${suggestDelPaths.length} 个重复模型移入回收站？\n（可释放约 ${fmtSize(res.wasted_bytes)}，每组都会保留建议保留的那一份）`)) return;
          cleanAll.disabled = true;
          cleanAll.textContent = "清理中…";
          const r = await api.duplicatesDelete(suggestDelPaths);
          const delN = (r && r.deleted && r.deleted.length) || 0;
          const failN = (r && r.failed && r.failed.length) || 0;
          this.flash(`已移入回收站 ${delN} 个文件` + (failN ? `，失败 ${failN} 个` : ""), failN && !delN ? "bad" : "ok");
          this.dupesResult = null;
          this._runDupes();
        });
        sumBar.appendChild(cleanAll);
      }
      list.appendChild(sumBar);
      for (const g of groups) {
        const card = el("div", "maa-row maa-row-flat");
        const head = el("div", "maa-row-head");
        const main = el("div", "maa-row-main");
        const title = el("div", "maa-row-title");
        title.appendChild(el("span", "maa-v", fmtSize(g.size)));
        title.appendChild(el("span", "maa-tag", `${g.count} 个同内容`));
        main.appendChild(title);
        main.appendChild(el("div", "maa-row-sub",
          `可省 ${fmtSize(g.wasted)} · 指纹 ${String(g.sha256 || "").slice(0, 12)}…`
          + (g.referenced_count ? ` · ${g.referenced_count} 份被工作流引用` : "")));
        head.appendChild(main);
        card.appendChild(head);
        for (const f of g.files) {
          const fr = el("div", "maa-dup-file");
          fr.appendChild(el("code", "maa-v", f.file_name));
          if (f.category) fr.appendChild(el("span", "maa-tag", f.category));
          if (f.referenced) {
            const t = el("span", "maa-tag ok", "被引用");
            t.title = `用到的位置：${(f.workflows || []).join("、")}`;
            fr.appendChild(t);
          }
          const keepPath = g.suggest_keep || (g.files[0] && g.files[0].abs_path);
          if (keepPath && f.abs_path === keepPath) {
            const t = el("span", "maa-tag ok", "建议保留");
            t.title = "优先保留被引用或位于主目录的那一份";
            fr.appendChild(t);
          } else {
            const t = el("span", "maa-tag warn", "建议删除");
            t.title = `与保留项内容完全一致，删除可释放 ${fmtSize(g.size)}`;
            fr.appendChild(t);
            const delBtn = el("button", "maa-btn ghost maa-small", "删除");
            delBtn.style.cssText = "margin-left:auto;padding:1px 8px;font-size:11px;color:#e74c3c;border-color:rgba(231,76,60,0.45)";
            delBtn.title = "将此重复文件移入回收站";
            delBtn.addEventListener("click", async (e) => {
              e.stopPropagation();
              if (!window.confirm(`确定将此重复文件移入回收站？\n${f.abs_path}`)) return;
              delBtn.disabled = true;
              delBtn.textContent = "删除中…";
              const r = await api.duplicatesDelete([f.abs_path]);
              if (r && r.ok && r.deleted && r.deleted.length) {
                g.files = g.files.filter((x) => x.abs_path !== f.abs_path);
                if (g.files.length <= 1) {
                  res.groups = res.groups.filter((x) => x !== g);
                }
                this.flash(`已移入回收站：${f.file_name}`, "ok");
                this.render();
              } else {
                const msg = (r && r.failed && r.failed[0] && r.failed[0].error) || (r && r.error) || "删除失败";
                this.flash(msg, "bad");
                delBtn.disabled = false;
                delBtn.textContent = "删除";
              }
            });
            fr.appendChild(delBtn);
          }
          const p = el("div", "maa-row-path");
          p.textContent = shortPath(f.abs_path, 3);
          p.title = f.abs_path;
          fr.appendChild(p);
          card.appendChild(fr);
        }
        list.appendChild(card);
      }
      root.appendChild(list);
    }
    root.appendChild(this._footBack());
  }

  _startDupesPoll() {
    if (this._dupesTimer) return;
    this._dupesTimer = setInterval(async () => {
      try {
        const s = await api.duplicatesStatus();
        this.dupesState = s && s.ok ? s.state : null;
        if (!this.dupesState || !this.dupesState.running) {
          clearInterval(this._dupesTimer);
          this._dupesTimer = null;
          this.dupesResult = await api.duplicates();
          if (this.view === "dupes") this.render();
          return;
        }
        if (this.view === "dupes") this.render();
      } catch (e) {
        clearInterval(this._dupesTimer);
        this._dupesTimer = null;
      }
    }, 900);
  }

  async _runDupes() {
    this.busy = true;
    this.flash("正在检测重复模型…", "");
    try {
      const r = await api.duplicatesScan(0);
      if (!r || !r.ok) this.flash(r?.error || "启动失败", "bad");
    } catch (e) {
      this.flash(`启动失败：${e && e.message ? e.message : e}`, "bad");
    }
    this.busy = false;
    this.view = "dupes";
    this.render();
    this._startDupesPoll();
  }

  // ================================================================ 失联记录
  _headBar(title) {
    return document.createDocumentFragment();
  }

  _footBack() {
    return document.createDocumentFragment();
  }
}
