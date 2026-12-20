/**
 * BUCHI 图片导演台 · 出图前统一校验（E7）
 * =====================================
 *
 * 目的只有一个：**出图之前，把「各个模块各自的结论」收成一份能判读的体检表**。
 *
 * 背景：E2 给了手部仲裁、E3 给了接触、E4 给了逐关节手指、E5 给了路径闸、E6 给了构图。
 * 每个模块都只对自己的那一段负责，谁也不知道别人干了什么。于是出现两种事故：
 *   ① 后写的把先写的悄悄盖掉（比如接触拉取覆盖了拟合的手臂，却没人记录）；
 *   ② 一个模块判「没问题」，另一个模块的数字说明同一件事其实坏了，但没人对照。
 * 这一层就是对照表：**同样的量，用两个独立来源算一遍，不一致就写进 conflicts。**
 *
 * ── 写者优先级（唯一权威表，改行为必须同时改这里）──────────────
 * 同一字段有多个写者时，右边的赢：
 *
 *   body / hands 关键点   rig 世界坐标投影（唯一来源，无覆盖）
 *   pose 关节角           fit → armRefine → 接触拉取 → handPose
 *                         （后写的赢，但 armPath 闸可整体回滚接触那一步）
 *   手指 curl/spread      档位模板 → fingers2 → jt(逐关节观测) → 用户手动（manual）
 *   手部侧别              SAM3D 位置优先；RTMW 只供形状，冲突时降 UNKNOWN
 *   遮挡                  3D 说陷体内、2D 说在表面 → OCCLUDED（不推不让）
 *   构图                  photoFrame 只记录；中心校正默认关闭（E0 负结果）
 *
 * 说明「后写覆盖前写」的地方都必须在上面的表里出现，且运行时产生 conflict 记录。
 * 这是任务书「不允许各自输出后简单叠加冲突」的落地方式。
 */

/* ═══════════ 1. 常量 ═══════════ */

/* OpenPose 18 点索引 */
const K = {
  nose: 0, neck: 1, rSh: 2, rEl: 3, rWr: 4, lSh: 5, lEl: 6, lWr: 7,
  rHip: 8, rKn: 9, rAn: 10, lHip: 11, lKn: 12, lAn: 13,
};

const OK = (p) => !!(p && p[2] > 0 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ang = (a, b, c) => {
  if (!OK(a) || !OK(b) || !OK(c)) return null;
  const u = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const lu = Math.hypot(...u), lv = Math.hypot(...v2);
  if (!(lu > 1) || !(lv > 1)) return null;
  const c0 = (u[0] * v2[0] + u[1] * v2[1]) / (lu * lv);
  return Math.acos(Math.max(-1, Math.min(1, c0))) * 180 / Math.PI;
};

/* ═══════════ 2. 单项检查 ═══════════
 * 每项返回 { k, name, state: "ok"|"warn"|"fail"|"na", detail }
 * state 的语义固定：ok 通过 / warn 有异常但可出图 / fail 不可出图 / na 这张没有该数据
 *
 * 例外（第二批第 4 项）：侧别项 `k:"side"` 另带
 * `sideVerdict: "PASS"|"FAIL"|"UNKNOWN"` 与 `unresolved_reason`；
 * 三态统计见 `auditExport().sideStats`。`state` 保留原四态仅为界面兼容，
 * **不得**用 state 反推三态统计，也不要把 UNKNOWN 并进通过或失败。
 */

/** ① 左右侧：肩线方向与髋线方向必须一致。
 *
 * 判据（投影不变）：`lSh−rSh` 和 `lHip−rHip` 是同一个身体的同两条「右→左」向量，
 *  任何机位、任何朝向、任何透视下这两条都应该指向大致同一侧；dot < 0 说明
 *  有一对标签被单独换掉了（半交换），那正是会画出「左臂长在右边」的错。
 *
 * ⚠️ 为什么不用「同侧肩髋距离小于对角距离」——第一版就是那么写的，实测两例误报：
 *   · 前倾・单腿后抬（yaw −4°）2D 上同侧 105px / 对角 171px，本来是对的；
 *   · 手扶墙顶胯（yaw −116°，人几乎侧对镜头）投影会让一侧髋离相机近得多，
 *     距离顺序在 2D 里**不再保持**（投影不是等距映射）→ 判据本身不成立。
 *   改成方向一致性之后，这两例都正常通过（见 T8 回归）。
 *
 * ⚠️ 能力边界：抓不了「左右两侧全部对调」（镜像照片）—— 那时两条向量一起反向，
 *   方向仍然一致，几何上不可分辨。这种只能靠素材本身没镜像 + E2 的手部仲裁
 *   （`report.handSide`）来兜，不假装这里能判。
 */
function checkSide(p) {
  /* 第二批第 4 项（2026-11-06 独立技术终审批准限定修复）：侧别三态。
     旧逻辑把「证据不足」压成 na / warn，统计时容易被并入通过或被忽略。
     现在每一项都显式给 sideVerdict = PASS / FAIL / UNKNOWN：
       · UNKNOWN 既不计入通过，也不计入失败，必须带 unresolved_reason；
       · 分母由 auditExport 的 sideStats 统一核对，不剔除 UNKNOWN。
     `state` 仍保留原有四态，避免改用新值后界面渲染失配；
     本函数不改任何姿态识别数值，也不改其他检查项。 */
  const mk = (state, verdict, detail, reason) => ({
    k: "side", name: "左右侧", state, sideVerdict: verdict,
    ...(reason ? { unresolved_reason: reason } : {}),
    detail,
  });
  const b = p.body || [];
  const vec = (a, c) => (OK(b[a]) && OK(b[c]) ? [b[c][0] - b[a][0], b[c][1] - b[a][1]] : null);
  const sh = vec(K.rSh, K.lSh), hip = vec(K.rHip, K.lHip);
  if (!sh || !hip) return mk("na", "UNKNOWN",
    "肩或髋点不全，无法校验（无法判定，不计通过也不计失败）", "肩或髋关键点不全，方向证据不足");
  const ls = Math.hypot(...sh), lh = Math.hypot(...hip);
  if (!(ls > 3) || !(lh > 3)) return mk("na", "UNKNOWN",
    "肩线/髋线太短（侧对镜头，无法判定，不计通过也不计失败）", "肩线或髋线太短，方向证据不足");
  const cos = (sh[0] * hip[0] + sh[1] * hip[1]) / (ls * lh);
  const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  if (cos < 0) return mk("fail", "FAIL",
    `肩线 ${deg.toFixed(0)}° 反向于髋线 —— 有一对标签被单独交换`, null);
  if (deg > 60) return mk("warn", "UNKNOWN",
    `肩线/髋线夹角 ${deg.toFixed(0)}°（躯干强扭转，侧别无法判定，不计通过也不计失败）`,
    `肩线与髋线夹角 ${deg.toFixed(0)}°，躯干强扭转，方向证据不足`);
  return mk("ok", "PASS", `肩线与髋线夹角 ${deg.toFixed(0)}°`, null);
}

/** ② 手掌方向：只看仲裁与 2D 校验给出的翻转/冲突记录，不在这里重新判 */
function checkPalm(p, rep) {
  const h2 = (rep && rep.hand2d) || null;
  /* 仲裁记录在 report.handSide（E7 新加），不是导出体里的字段 ——
     导出体只带「最终手型」，带仲裁过程会让节点侧的数据无谓变胖。 */
  const arb = (rep && rep.handSide) || (p && p.handArb) || null;
  const hp = (rep && (rep.hands || rep.hand)) || null;
  const msgs = [];
  let lvl = "ok";
  if (arb) {
    for (const s of ["l", "r"]) {
      const a = arb[s];
      if (!a) continue;
      if (a.state === "conflict" || a.conflict) { msgs.push(`${s} 手 2D/3D 位置冲突（用 SAM3D 位置、RTMW 形状）`); lvl = "warn"; }
      if (a.flip) { msgs.push(`${s} 手经过镜像翻转（ratio≈${a.ratio}）`); lvl = "warn"; }
      if (a.state === "unknown") { msgs.push(`${s} 手侧别不可判（降 UNKNOWN，不做翻转）`); lvl = "warn"; }
    }
  }
  if (h2) {
    for (const s of ["l", "r"]) {
      const q = h2[s];
      if (q && q.action === "flip") { msgs.push(`${s} 手掌朝向按 2D 校验翻转`); lvl = "warn"; }
    }
  }
  /* ── 第 68 轮：掌向**可判性**（hand_fit.palmConf，单一真源，不在这里重判）──
   *
   * 判据是 |n_z|（掌面法向在视线上的分量），与「掌心还是手背」的**符号无关**：
   *   正对/正背镜头 → |n_z|≈1，方向可靠；
   *   掌面侧对镜头 → |n_z|≈0，是掌心还是手背在几何上不可分辨。
   * hand_fit 用 PALM_VIS.front=0.70 / edge=0.18 划档，本轮直接把档位搬到审计里，
   * 让「这只手的朝向是猜的」在导出体检表里能被看到、能被整批筛出来。
   * ⚠️ 只说「不可判」，**不翻转、不改手型**；也不参与 verdict（不升级成 BLOCKED）。 */
  let nMid = 0;
  if (hp) {
    for (const s of ["l", "r"]) {
      const q = hp[s];
      if (!q || !q.palmConf) continue;
      const n = s === "l" ? "左" : "右";
      const vis = q.palmVis == null || !Number.isFinite(q.palmVis) ? "?" : Number(q.palmVis).toFixed(2);
      if (q.palmConf === "edge" || q.palmConf === "doubt") {
        msgs.push(`${n}手掌向不可判（|n_z| ${vis} < 0.18，掌面几乎侧对镜头；未采纳照片掌向，朝向为几何推断）`);
        lvl = "warn";
      } else if (q.palmConf === "mid") nMid++;
    }
  }
  if (!arb && !h2 && !hp) return { k: "palm", name: "手掌方向", state: "na", detail: "这张没有手部仲裁数据" };
  const midTxt = nMid ? `（${nMid} 手掌向精度下降 mid，已采纳）` : "";
  return { k: "palm", name: "手掌方向", state: msgs.length ? lvl : "ok",
    detail: (msgs.length ? msgs.join("；") : "掌向一致，无翻转") + midTxt };
}

/** ③ 手指合理：值域 + 逐关节是否齐全。NaN / 越界会直接画出畸形手。 */
function checkFingers(p) {
  const hs = p.hand || {};
  const bad = [];
  let nJ = 0, nF = 0;
  for (const s of ["l", "r"]) {
    const h = hs[s];
    if (!h) continue;
    for (const [id, st] of Object.entries(h)) {
      if (!st || typeof st !== "object") continue;
      nF++;
      if (st.jt) nJ++;
      for (const key of ["curl", "spread"]) {
        const v = st[key];
        if (v == null) continue;
        if (!Number.isFinite(v) || v < -0.001 || v > 1.001) bad.push(`${s}.${id}.${key}=${v}`);
      }
      if (st.jt) {
        for (const [jk, jv] of Object.entries(st.jt)) {
          if (jv == null) continue;
          if (!Number.isFinite(jv) || jv < -0.001 || jv > 1.001) bad.push(`${s}.${id}.jt.${jk}=${jv}`);
        }
      }
    }
  }
  if (!nF) return { k: "fingers", name: "手指合理", state: "na", detail: "没有手型数据" };
  if (bad.length) return { k: "fingers", name: "手指合理", state: "fail",
    detail: `${bad.length} 个越界值：${bad.slice(0, 4).join("，")}` };
  return { k: "fingers", name: "手指合理", state: "ok",
    detail: `${nF} 根手指值域正常${nJ ? `，其中 ${nJ} 根有逐关节观测` : "（全部走档位模板）"}` };
}

/** ④ 肘部方向：2D 肘角 + E5 手臂路径。肘角 <20° 说明前臂折回躯干内。 */
function checkElbow(p, rep) {
  const b = p.body || [];
  const arms = [["R", K.rSh, K.rEl, K.rWr], ["L", K.lSh, K.lEl, K.lWr]];
  const folded = [];
  for (const [nm, s, e, w2] of arms) {
    const a = ang(b[s], b[e], b[w2]);
    if (a != null && a < 20) folded.push(`${nm} ${a.toFixed(0)}°`);
  }
  const ap = rep && rep.armPath;
  const deep = [];
  if (ap) {
    for (const s of ["l", "r"]) {
      if (ap[s] && Number.isFinite(ap[s].cm) && ap[s].cm <= -4) deep.push(`${s} 手臂压进 ${ap[s].part} ${ap[s].cm}cm`);
    }
  }
  if (deep.length) return { k: "elbow", name: "肘部方向", state: "warn",
    detail: `手臂路径穿模：${deep.join("；")}（见 E5，躺姿/被压时属常见）` };
  if (folded.length) return { k: "elbow", name: "肘部方向", state: "warn",
    detail: `肘角过小（前臂折回）：${folded.join("，")}` };
  if (!ap) return { k: "elbow", name: "肘部方向", state: "na", detail: "没有拟合报告（改过姿势后不保留）" };
  return { k: "elbow", name: "肘部方向", state: "ok",
    detail: `两臂路径净空 ${ap.l ? ap.l.cm : "—"} / ${ap.r ? ap.r.cm : "—"} cm` };
}

/** ⑤ 接触成立：照片判了接触、人偶够不着，属于「看起来像贴住其实悬空」 */
function checkContact(rep) {
  const c = rep && rep.contact;
  if (!c) return { k: "contact", name: "接触成立", state: "na", detail: "这张没有 2D 接触证据" };
  const per = [];
  let lvl = "ok", nWant = 0, nFail = 0;
  /* ⚠️ 键是**大写** L/R（contact.mjs 的 photoContacts2D 就是这套命名），
     小写只在 handFix 的文案里出现。两套都要认，否则这项永远判 na。 */
  for (const s of ["L", "R"]) {
    const w = c[s] || c[s.toLowerCase()];
    if (!w || !w.part) continue;
    nWant++;
    per.push(`${s}→${w.part}${w.region ? "/" + w.region : ""}(${w.state || "?"})`);
    if (w.state === "confirmed" && !w.ok3d) { /* ok3d 不一定提供，忽略 */ }
  }
  const notes = rep.handFix || [];
  const fail = notes.filter((n) => n.includes("够不着") || n.includes("路径被"));
  nFail = fail.length;
  if (nFail) lvl = "warn";
  const detail = (per.length ? per.join("，") : "照片判无接触")
    + (nFail ? `；${nFail} 处没拉到位：${fail.slice(0, 2).join("；")}` : "");
  return { k: "contact", name: "接触成立", state: nWant ? lvl : "na", detail };
}

/** ⑤b 手掌贴合距离（第 68 轮）：照片判了接触，人偶到底离皮肤多远。
 *
 * 为什么这一项必须单独存在：
 *   `checkContact` 只看得懂两种字符串（「够不着」「路径被」），而实测里最糟的一类
 *   **一句话都不留**：差得超过拉取上限（`PULL_MAX`，约 16cm + 掌长 45%）就直接跳过，
 *   以及只有 2D 证据时按纪律不动位置。两条决策本身都对，错的是沉默 ——
 *   P072「双手向内挤并挺出」就是这样：照片判贴胸，人偶掌心离胸 9.4cm / 8.4cm，
 *   报告里一个字都没有，直到人眼看出来。
 *
 * 阈值口径（**首版，未经全库标定，只 warn 不 fail**）：
 *   ≤3cm  贴住/微隙（掌厚约 2cm，这个量级在 720px 画幅上几乎看不出）
 *   3–6cm 轻微空隙，写进明细但不告警
 *   >6cm  明显悬空（≈ 一个手掌宽 8.5cm 的 2/3，P072 的 9.4cm 落在这一档）
 * 之所以不给 fail：手离身体远近本就有「真的没碰」与「够不着」两种，单看数字分不开，
 * 这一项的作用是**让人看得见**，判定留给眼睛。
 */
function checkHandGap(rep) {
  const g = rep && rep.handGap;
  if (!g || (!g.l && !g.r)) {
    return { k: "handGap", name: "手掌贴合距离", state: "na",
      detail: "没有接触距离记录（照片没判到接触 / 旧报告）" };
  }
  const far = [], near = [], visOnly = [], skipped = [];
  const vals = [];
  for (const s of ["l", "r"]) {
    const x = g[s];
    if (!x || !Number.isFinite(x.fitCm)) continue;
    const n = s === "l" ? "左" : "右";
    const at = x.at === "palm" ? "掌心" : "腕";
    const via = Number.isFinite(x.fitCm0) && x.fitCm0 !== x.fitCm ? `（进来时 ${x.fitCm0}cm）` : "";
    const tag = `${n}手↔${x.part}(${at}) ${x.fitCm}cm${via}`;
    if (x.action === "leg_skip") { skipped.push(tag); continue; }
    /* 「仅 2D 证据」与距离无关：它可能只差 1cm，也可能差 20cm，
       都要单独说明「位置为什么没动」（否则会被人读成「拟合把它放那么远」）。 */
    if (x.action === "vis_only") visOnly.push(tag);
    if (x.fitCm > 6) far.push(`${tag}[${x.action}]`);
    else if (x.fitCm > 3) near.push(tag);
    vals.push(`${n} ${x.fitCm}cm`);
  }
  const extra = (visOnly.length ? `；仅 2D 证据未动位置：${visOnly.join("，")}` : "")
    + (skipped.length ? `；腿接触按半身规则跳过：${skipped.join("，")}` : "");
  if (far.length) {
    return { k: "handGap", name: "手掌贴合距离", state: "warn",
      detail: `照片判接触，人偶还悬空 ${far.join("，")}（>6cm，画面上就是「看着像贴住其实没贴上」）${extra}` };
  }
  if (near.length) {
    return { k: "handGap", name: "手掌贴合距离", state: "warn",
      detail: `轻微空隙 ${near.join("，")}（3–6cm）${extra}` };
  }
  return { k: "handGap", name: "手掌贴合距离", state: "ok",
    detail: `贴合处均在 3cm 内（${vals.join(" / ") || "—"}）${extra}` };
}

/** ⑤c 关节限位（第 68 轮）：撞限位 ≠ 识别错，但**必须说出来**。
 *
 * `fitPose3D` 早就在算 `report.atLimit`（每根偏差 >10° 的骨上，哪个 DOF 被钳到端点），
 * UI 面板也会显示一句；但导出体检表里从来没有它，于是「这个姿势是人偶弯不到、
 * 被钳出来的」在批量审计中完全不可见。腕部尤其重要：人偶腕 ±80°，真人能折 95°+，
 * 差的那 15° 会让「手贴胸口、指尖朝下」这类姿势永远差一口气（P072 实测差 14°）。
 * 只报「钳了哪里」，不尝试在审计层补偿 —— 补偿属于求解器的事，且已证明会翻车。
 */
function checkLimit(rep) {
  if (!rep) return { k: "limit", name: "关节限位", state: "na", detail: "没有拟合报告（改过姿势后不保留）" };
  const a = rep.atLimit;
  if (!Array.isArray(a)) return { k: "limit", name: "关节限位", state: "na",
    detail: "报告没有限位记录（旧版本 / 未同步）" };
  if (!a.length) return { k: "limit", name: "关节限位", state: "ok", detail: "没有关节撞到人偶限位" };
  const wr = a.filter((x) => /\.Wr[BIT]/.test(x));
  return { k: "limit", name: "关节限位", state: "warn",
    detail: `${a.length} 处撞限位${wr.length ? `（腕 ${wr.length} 处）` : ""}：${a.slice(0, 4).join("，")}`
      + `${a.length > 4 ? " …" : ""} —— 这些角度是人偶弯不到、被钳到端点的，不是识别错` };
}

/** ⑤d 腕部扭转（第 72 轮）：手骨相对前臂的转角 + 约束饱和 + 安全断言。
 *
 * 为什么必须有这一项：`relLimit`（相对前臂 45° 硬约束）曾因 `enforceHandContacts`
 * 里的 `OR()` 转发器少搬一个键而**静默关闭**，全库 76 张卡的手腕被拧到 112–144°
 * —— 人偶腕限位 ±80°，144° 物理上不可能 —— 而体检表一片 PASS。
 * 没有一处把这个数写出来，就等于没发生。这就是第 68 轮「静默失败」的同一类病。
 *
 * 三档语义（GPT 第 72 轮裁定 Q1）：
 *   0–39°      正常
 *   40–42°     接近约束边界（不算问题，明细里注明）
 *   42–45°     约束饱和 → warn。**饱和 ≠ 不可达**：只是解贴到了天花板
 *   >45°       约束违规 → fail。这是硬上限被突破，属于 bug，不是画面问题
 * 另有两条独立异常：
 *   `turnCap`    90° 安全断言触发（整手回滚）→ fail。裁定 Q3：任何触发都算异常，
 *                不得计入正常成功结果，也不许静默吞掉。
 *   `unreachable` 求解器自报「目标掌向在约束内达不到」（有独立证据，不是靠角度推断）
 *                → warn，附误差角。
 * 度量用 relMatAngle（相对旋转矩阵夹角），不是欧拉键差 —— 后者会给等价解假报 177°。
 */
function checkRel(rep) {
  const r = rep && rep.handRel;
  const num = (v) => (Number.isFinite(v) ? v : (v && Number.isFinite(v.angle) ? v.angle : null));
  if (!r || (num(r.L) == null && num(r.R) == null)) {
    return { k: "handRel", name: "腕部扭转", state: "na",
      detail: "没有腕部扭转记录（旧报告 / 这张没走接触链）" };
  }
  const fail = [], warn = [], sat = [], near = [], good = [];
  for (const s of ["L", "R"]) {
    const x = r[s];
    if (!x) continue;
    /* 旧格式是裸数字，没有 limit/saturated/turnCap —— 按「只报角度」处理 */
    const angle = typeof x === "number" ? x : x.angle;
    if (!Number.isFinite(angle)) continue;
    const n = s === "L" ? "左" : "右";
    const limit = typeof x === "number" ? null : (Number.isFinite(x.limit) ? x.limit : null);
    const cap = typeof x === "object" && x ? x.turnCap : null;
    const unr = typeof x === "object" && x ? x.unreachable : null;

    if (cap) {
      fail.push(`${n}手 90° 安全断言触发（整手回滚，实测 ${cap.asked}° / 上限 ${cap.max}°，轴 ${cap.axis}）`);
    }
    if (limit != null && angle > limit + 0.5) {
      fail.push(`${n}手 ${angle}° 突破硬约束 ${limit}°`);
    }
    if (unr) {
      warn.push(`${n}手目标掌向不可达（差 ${unr.err == null ? "?" : (+unr.err).toFixed(1)}°）`);
    }
    if (typeof x === "object" && x && x.saturated) {
      sat.push(`${n} ${angle}°`);
    } else if (limit != null && angle >= limit - 5) {
      /* 40–42 档（GPT 裁定 Q1：「接近约束边界」）—— 不是问题，但要说出来，
         否则 41° 和 12° 在表上长得一样。 */
      near.push(`${n} ${angle}°（接近边界）`);
    } else {
      good.push(`${n} ${angle}°`);
    }
  }
  if (fail.length) {
    return { k: "handRel", name: "腕部扭转", state: "fail",
      detail: `${fail.join("；")} —— 这两类都是保护机制本身出事，不是画面偏好问题` };
  }
  if (sat.length) {
    return { k: "handRel", name: "腕部扭转", state: "warn",
      detail: `${sat.join("，")} 顶在 45° 硬约束上（约束饱和，不是不可达）`
        + `${near.length ? `；接近边界：${near.join("，")}` : ""}`
        + `${warn.length ? `；${warn.join("；")}` : ""}`
        + ` —— 解已经贴到天花板，掌向若仍不到位应单独看「目标不可达」` };
  }
  const tail = warn.length ? `；${warn.join("；")}` : "";
  return { k: "handRel", name: "腕部扭转",
    state: warn.length ? "warn" : "ok",
    detail: `双手相对前臂转角均在 45° 内（${good.concat(near).join(" / ") || "—"}）${tail}` };
}

/** ⑤e 肩部幅度（第 73 轮 P1，GPT 裁定 Q5）：上臂方向变化 + 欧拉口径并列。
 *
 * 为什么这样设计：第 69 轮送审把「rShF 单次 105°」当成病灶，GPT 裁定「不能直接夹到
 * 90°、要独立标定 + 变化量记录 + 异常标记 + 渲染检查」。第 73 轮实测（233 卡）发现
 * 105°/123° 是**欧拉角等价表示假象**——过头卡 euler 123° 但上臂方向只变 23°、
 * 旋转矩阵角 162°（含绕长轴自转），渲染前后几乎一致、无穿模。真值度量（方向向量夹角）
 * 全库 max 23.3°、>30° 0 张。所以：
 *   - 判定只用 dirDeg（上臂方向向量夹角，排除等价解与自转）；
 *   - eulerDeg 只用来标注「欧拉假报了多少」，本身不触发任何档位；
 *   - 不夹角度、不改求解。裁定明令禁止简单夹到 90°，本项只读。
 * 阈值独立标定（肩活动范围大于腕，不套 45°）：dirDeg ≤30 ok / 30–45 warn / >45 fail。
 * 阴性对照：没有记录一律 na；euler 大 dir 小不得报 fail。
 */
function checkShoulder(rep) {
  const s0 = rep && rep.shoulderDelta;
  const has = s0 && (s0.L || s0.R)
    && ((s0.L && Number.isFinite(s0.L.dirDeg)) || (s0.R && Number.isFinite(s0.R.dirDeg)));
  if (!has) {
    return { k: "shoulder", name: "肩部幅度", state: "na",
      detail: "没有肩部变化量记录（旧报告 / 这张没走接触链）" };
  }
  const fail = [], warn = [], good = [], fake = [];
  for (const s of ["L", "R"]) {
    const x = s0[s];
    if (!x || !Number.isFinite(x.dirDeg)) continue;
    const n = s === "L" ? "左" : "右";
    const dir = x.dirDeg, eu = Number.isFinite(x.eulerDeg) ? x.eulerDeg : null;
    /* 欧拉假报标注：euler 与真值差 ≥30° 时单独说明，避免又被 105° 吓到 */
    if (eu != null && eu - dir >= 30) fake.push(`${n}欧拉 ${eu}° 但上臂实际只转 ${dir}°`);
    const tag = `${n} ${dir}°${x.moved ? "（手被拉过）" : ""}`;
    if (dir > 45) fail.push(tag);
    else if (dir > 30) warn.push(tag);
    else good.push(tag);
  }
  const fakeTail = fake.length ? `；${fake.join("；")} —— 欧拉是等价解假象，判定与上臂真实朝向为准` : "";
  if (fail.length) {
    return { k: "shoulder", name: "肩部幅度", state: "fail",
      detail: `上臂朝向剧变 ${fail.join("，")}（>45°）—— 接触拉取把手臂整条甩过去了，应目检${fakeTail}` };
  }
  if (warn.length) {
    return { k: "shoulder", name: "肩部幅度", state: "warn",
      detail: `上臂朝向变化偏大 ${warn.join("，")}（30–45°）—— 应目检是否走样${fakeTail}` };
  }
  return { k: "shoulder", name: "肩部幅度", state: "ok",
    detail: `双上臂朝向变化均在 30° 内（${good.join(" / ") || "—"}）${fakeTail}` };
}

/** ⑥ 无非法穿透（PEN-AUDIT-01 修复）
 *
 * ⚠️ 判据唯一来源 = 生产 `classifyPenetration()` 的四态结论（pen.states），
 *    不是 penetrationSummary 的数值。全库 233 卡 / 466 手侧实测：
 *    `worst=-11.4cm` 是合法 CONTACT、头颈 0.2cm 反而是 PENETRATE；
 *    任何「零漏检」数值规则误报 ≥19.02%，任何误报 ≤1% 的规则至少漏 4/14 真穿透。
 *    所以这里**不比较任何数值**，只读 states[].level 做等级映射。
 *    旧式分档（旧报告 / 缓存）保留原逻辑；缺失 / 无法判定一律 na，绝不返回 ok。
 */
function checkPenetration(rep) {
  const NA = (detail) => ({ k: "pen", name: "无非法穿透", state: "na", detail });
  const R = (state, detail) => ({ k: "pen", name: "无非法穿透", state, detail });
  const pen = rep && rep.penetration;
  if (!pen) return NA("没有穿模汇总（不能作为穿透检测通过依据）");

  /* ① 当前结构：四态判读必须左右两侧都在且有效，少一侧就不许判通过 */
  const s = pen.states;
  if (s && typeof s === "object") {
    const okSide = (v) => v && typeof v === "object" && typeof v.state === "string" && typeof v.level === "string";
    if (!okSide(s.l) || !okSide(s.r))
      return NA("四态判读不完整（缺一侧或字段无效），不能作为穿透检测通过依据");
    const sides = [["l", s.l], ["r", s.r]];
    const desc = ([k, v]) => `${k}手 ${v.state} ${v.depthCm == null ? "?" : v.depthCm + "cm"}@${v.part || "?"}`;
    const pick = (lv) => sides.filter(([, v]) => v.level === lv);
    const severe = pick("SEVERE"), penetrate = pick("PENETRATE"), boundary = pick("BOUNDARY"), unknown = pick("UNKNOWN");
    /* 优先级：严重穿透 > 非法穿透 > 边界 > 无法判定 > 正常贴合 */
    if (severe.length) return R("fail",
      `严重穿透 ${severe.length} 侧：${severe.map(desc).slice(0, 4).join("，")}（≥2.5cm 明显穿入线）`);
    if (penetrate.length) return R("warn",
      `非法穿透 ${penetrate.length} 侧：${penetrate.map(desc).slice(0, 4).join("，")}`);
    if (boundary.length) return R("warn",
      `边界：接触成立但压陷偏深 ${boundary.length} 侧：${boundary.map(desc).slice(0, 4).join("，")}（只报告）`);
    if (unknown.length) return NA(`${unknown.length} 侧无法判定（${unknown.map(([k, v]) => k + ":" + (v.why || "无有效判读")).join("，")}），不能作为通过依据`);
    return R("ok", "正常贴合 / 净空，无非法穿透（四态判读）");
  }

  /* ② 旧式分档（旧报告 / 缓存）：逐字保留原递归逻辑 */
  const bad = [];
  const walk = (o, path) => {
    if (!o || typeof o !== "object") return;
    if (o.state === "PENETRATE" || o.state === "DEEP") bad.push(`${path}=${o.state}${o.cm != null ? " " + o.cm + "cm" : ""}`);
    for (const [k2, v2] of Object.entries(o)) if (v2 && typeof v2 === "object") walk(v2, path ? path + "." + k2 : k2);
  };
  walk(pen, "");
  if (bad.length) return R("warn", `${bad.length} 处：${bad.slice(0, 4).join("，")}（旧式分档）`);

  /* ③ 纯数值结构但没有四态判读：数值不是判据，绝不伪装成 ok */
  return NA("数值结构无四态判读（旧报告 / 未同步），不能作为穿透检测通过依据");
}

/** ⑦ 头部朝向：yaw 证据弱时不报错，但要说明「头是猜的」 */
function checkHead(rep) {
  if (!rep) return { k: "head", name: "头部朝向", state: "na", detail: "没有拟合报告" };
  if (rep.yawWeak) return { k: "head", name: "头部朝向", state: "warn",
    detail: `躯干扭转证据不足（yaw→0），按正面处理（来源 ${rep.yawFrom || "?"}）` };
  return { k: "head", name: "头部朝向", state: "ok",
    detail: `体轴扭转 ${rep.bodyYaw}°（来源 ${rep.yawFrom || "?"}）` };
}

/** ⑧ 人物位置：人偶框必须落在画幅里，且关键点数量够。少于 8 点 = 出图基本没东西。
 *
 * ⚠️ 2026-11-05 修：这里的「出画」与 E6 曾经各说一套，由 GPT 评审的
 *    「T5 说出画 0 例、T8 报 8 例」冲突追出。真相是两边算的不是同一个框：
 *      · 这里用 18 点全部（含鼻眼耳、含**站姿的腿**）→ 能发现腿出画；
 *      · E6 的构图框为了让两边分母一致，剔掉了照片缺失的关节 → 半身时腿被剔除，
 *        结构上发现不了腿出画。
 *    结论：**出画以这里（全点框）为准**，E6 现在也改成用自己全部关节另算一份
 *    `box.out*`（compose.mjs 的 dAll），两边同源同阈值。构图比例仍用 E6 的比对框。
 *    这样「半身拟合、腿留站姿 → 腿到画布外 700px」这类问题不会再被漏掉。
 */
function checkPosition(p, W, H, rep) {
  const b = p.body || [];
  const n = b.filter(OK).length;
  if (n < 8) return { k: "pos", name: "人物位置", state: "fail",
    detail: `画幅内只有 ${n}/18 个关键点` };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of b) {
    if (!OK(q)) continue;
    x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]);
    x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]);
  }
  /* 出画量：优先用 E6 的人偶全点框（与 18 点框同源，但能给出分边数字）。
     ⚠️ 必须验四个字段都是数字才用 —— 旧报告/缓存里的 compose.box 没有 out* 字段，
     直接 Math.max 会得到 NaN，而 NaN > 1 是 false，于是「出画」会静默变成「没出画」。
     这类「坏数据被当成好结论」比崩溃更难查，宁可回退到 18 点框。 */
  const cb = rep && rep.compose && rep.compose.box;
  const has = cb && ["outL", "outR", "outT", "outB"].every((k) => typeof cb[k] === "number" && Number.isFinite(cb[k]));
  const o = has ? [cb.outL, cb.outR, cb.outT, cb.outB] : null;
  const worst = o ? Math.max(...o.map(Math.abs)) : 0;
  const over = o ? o.some((x) => x > 1) : (x0 < -2 || y0 < -2 || x1 > W + 2 || y1 > H + 2);
  const off = (p.offscreen || []).length;

  /* ⚠️ 「腿出画」不等于「人偶错位」（2026-11-05 实测定性，见 compose.box.hipY 注释）：
     半身 74 例髋 y P50 = 1073（画布 1280，**在画内**），照片最后可见点 1112，两者重合。
     髋对齐了照片底边 → 腿从髋往下 743px 必然出画，**这是构图正确的必然结果**。
     所以这里要分开判：
       · 髋在画内 + 腿出画 → ok（构图如此），只在明细里说明
       · 髋已在画外     → warn（整个人偶被推到画面下方，那是真错位）
     之前一律判 warn，等于把「照片本来就是半身」报成了错误。 */
  const hipIn = has && typeof cb.hipIn === "boolean" ? cb.hipIn : null;
  const legOut = has && hipIn === true && o[3] > 1;
  const shifted = has && hipIn === false;
  /* 有 compose 框 → 只看髋（腿出画不算错）；没有 → 退回 18 点框判出画 */
  const bad = has ? (shifted || off > 0) : (over || off > 0);
  return {
    k: "pos", name: "人物位置",
    state: bad ? "warn" : "ok",
    detail: `框 ${x0.toFixed(0)},${y0.toFixed(0)} → ${x1.toFixed(0)},${y1.toFixed(0)}（画幅 ${W}×${H}）`
      + (shifted ? `；**髋已出画**（人偶整体偏下）` : "")
      + (legOut ? `；腿在画外 ${worst.toFixed(0)}px（照片裁到髋，构图如此）` : "")
      + (over && !has ? `；框出画 ${Math.max(x1 - W, y1 - H, -x0, -y0).toFixed(0)}px` : "")
      + (off ? `；${off} 个点落在相机背后` : ""),
  };
}

/** ⑧b 腿部（半身专属）：照片里没有腿，人偶的腿只能是「占位」——
 *  真正的风险不是"出画"（出画是构图正确），而是**腿保持站姿**：
 *  上半身在弯腰/托胸/抱膝，下半身还笔直站着，一拉远就露馅。
 *  这一项把「腿现在是什么状态」显式说出来，而不是藏在出画数字里。 */
function checkLegs(rep, H) {
  const c = rep && rep.compose;
  const b = c && c.box;
  if (!b || b.hipY == null) return { k: "legs", name: "腿部", state: "na", detail: "没有构图数据" };
  if (!rep.half) {
    return { k: "legs", name: "腿部", state: "ok",
      detail: `全身：腿已参与拟合，髋→踝投影 ${b.legPx == null ? "—" : b.legPx}px` };
  }
  const out = b.outB != null && b.outB > 1 ? `，膝踝在画外 ${b.outB.toFixed(0)}px` : "";
  return { k: "legs", name: "腿部", state: "warn",
    detail: `半身：照片无腿，腿为**站姿占位**（髋 y ${b.hipY.toFixed(0)} / 画幅 ${H}${out}）；`
      + `单看出图是半身，拉远或换机位会露出站姿腿` };
}

/** ⑨ 构图：直接读 E6 的审计结论，不重复算 */
function checkFrame(rep) {
  const c = rep && rep.compose;
  if (!c || c.verdict === "unknown") return { k: "frame", name: "构图", state: "na", detail: "没有构图审计" };
  const h = c.box ? c.box.hRatio : null;
  const d = `可见范围比 ${h == null ? "—" : h}`;
  if (c.verdict === "ok") return { k: "frame", name: "构图", state: "ok", detail: `${d}，位置一致` };
  if (c.verdict === "offset") return { k: "frame", name: "构图", state: "warn",
    detail: `${d}；中心偏 ${c.box.dxPx}/${c.box.dyPx}px` };
  return { k: "frame", name: "构图", state: "warn",
    detail: `${d}（${c.why === "pose" ? "差异来自四肢末端，属姿势" : c.why === "scale" ? "疑似尺度偏差" : "归因不明"}）` };
}

/* ═══════════ 3. 冲突收集 ═══════════
 * 只收**这次真的发生了**的覆盖/回滚，不是把所有可能性列一遍。
 * 每条都写明「谁覆盖了谁」，因为报告里最没用的话就是「有冲突」。
 */
export function collectConflicts(rep) {
  const out = [];
  if (!rep) return out;
  const cr = rep.chestRoll;
  if (cr && cr.rolledBack) out.push({ k: "chestRoll", winner: "不修正", loser: "胸廓侧倾提议",
    why: `四档护栏全否（${cr.rollbackWhy || "arbitration"}）` });
  if (rep.armRefine && rep.armRefine.contactReverted) out.push({ k: "contact", winner: "拟合手臂", loser: "接触拉取",
    why: `拉完 2D 误差 ${rep.armRefine.contactReverted.before} → ${rep.armRefine.contactReverted.after}` });
  const notes = rep.handFix || [];
  const blocked = notes.filter((n) => n.includes("路径被"));
  if (blocked.length) out.push({ k: "contact", winner: "路径闸", loser: "接触拉取",
    why: blocked.slice(0, 2).join("；") });
  const miss = notes.filter((n) => n.includes("够不着"));
  if (miss.length) out.push({ k: "contact", winner: "拟合位置", loser: "照片接触",
    why: miss.slice(0, 2).join("；") });
  if (rep.handArb) {
    for (const s of ["l", "r"]) {
      const a = rep.handArb[s];
      if (a && (a.state === "conflict" || a.conflict)) out.push({ k: "handSide", winner: "SAM3D 位置", loser: "RTMW 位置",
        why: `${s} 手 ratio=${a.ratio == null ? "?" : a.ratio}` });
      if (a && a.flip) out.push({ k: "handSide", winner: "RTMW 镜像", loser: "SAM3D 侧别",
        why: `${s} 手按镜像翻转使用（ratio=${a.ratio == null ? "?" : a.ratio}）` });
    }
  }
  const cp = rep.compose;
  if (cp && cp.verdict === "mismatch") out.push({ k: "frame", winner: "拟合平移", loser: "照片构图",
    why: `可见范围比 ${cp.box ? cp.box.hRatio : "?"}（${cp.why || "?"}）` });
  return out;
}

/* ── 手部可信度（2026-11-05 · 第 1 步新增）────────────────────────────
 *
 * 只读 `hand_fit` 给的 `state`，这里**不重新推导**（单一真源）。
 *
 * 为什么必须加这一项：出图前校验原来只管「手指角度合不合理」，从来没问过
 * 「这套手指是识别出来的，还是模板补齐的」。T9 实测全库 462 只手里有 135 只
 * （29.2%）没有手指观测，却照样输出完整五指、grade 也不报 LOW —— 旧校验
 * 对此完全沉默，等于把推测当观测放行。
 */
function checkHandState(rep) {
  /* ⚠️ 2026-11-06 第 4 批发现：这里原来只读 `rep.hand`（单数），而
     `fitPose3D` 的 report 里字段叫 `hands`（复数）—— 于是这项审计**从来没生效过**，
     233 张一律返回 "na（没有手部识别记录）"。现在两个都认（老数据可能真叫 hand）。 */
  const h = (rep && (rep.hands || rep.hand)) || null;
  if (!h || (!h.l && !h.r)) {
    return { k: "handState", name: "手部可信度", state: "na",
      detail: "没有手部识别记录（纯动作卡或手动摆的手，不适用）" };
  }
  const bad = [];
  const trace = [];
  for (const s of ["l", "r"]) {
    const x = h[s];
    if (!x) continue;
    const n = s === "l" ? "左" : "右";

    /* ── R3（GPT 第 9 轮 Q5）：逐指来源只读不推 ──
       jointSrcByFinger 是 hand_fit 的唯一真源。审计要能回答
       「输出里的手指究竟来自哪里」，而不是只知道一个整手级的 jointSrc。 */
    const byF = x.jointSrcByFinger || null;
    const srcCount = {};
    if (byF) for (const k of Object.keys(byF)) srcCount[byF[k]] = (srcCount[byF[k]] || 0) + 1;
    const srcTxt = Object.keys(srcCount).length
      ? Object.entries(srcCount).map(([k, c]) => `${k}×${c}`).join(" ")
      : (x.jointSrc || "未知");

    /* ── R2：旧存档没有 state，不许当成已验证 ──
       兼容读取（门控行为不变），但审计必须把历史数据的不确定性说出来。 */
    if (x.legacyUnverified || x.stateTag === "LEGACY_UNVERIFIED" || x.state == null) {
      bad.push(`${n}手旧存档未验证（LEGACY_UNVERIFIED），掌向不能当作新契约结果`);
    } else if (x.state === "UNKNOWN") {
      /* 第 9 轮：UNKNOWN 要说清「为什么不是 OCCLUDED」。
         只写「无观测」会让用户以为只是没看到；写出缺哪条证据，才知道下一步该补什么。 */
      bad.push(`${n}手 UNKNOWN（${x.stateWhy || "无观测"}${x.occlusionWhy ? "；" + x.occlusionWhy : ""}）`);
    } else if (x.state === "OCCLUDED" || x.fingerNotObserved) {
      /* OCCLUDED 是「手在但形状不可见」的代理语义，明细里必须带上这句限定，
         不许在报告/UI 里被读成「已确认被身体遮挡」。 */
      bad.push(`${n}手${x.state === "OCCLUDED" ? "形状不可见（2D 检到手、位置仲裁一致；遮挡与视角过偏未区分）" : "手指未观测，模板补齐"}`);
    }

    /* ── 契约自洽（R3）：观测标记与来源/状态必须对得上 ──
       第 4 批 L3 之后，`unobservedFingers` 把「整手有观测、个别指没观测」单列出来了：
       这种**不算矛盾**（矛盾是"声称有观测、实际五根指全是模板"）。
       原来的判据会把前者也报成矛盾，所以这里只在「五根指全无观测」时才算。 */
    const uf0 = Array.isArray(x.unobservedFingers) ? x.unobservedFingers : [];
    const allTier = uf0.length >= 5;
    if (x.fingerObserved && byF && !allTier
      && !Object.values(byF).some((v) => v === "rtmw2d" || v === "mp" || v === "card21")) {
      bad.push(`${n}手声称有观测，但逐指来源全是模板（契约自相矛盾）`);
    }
    if (!x.fingerObserved && x.state === "VISIBLE") {
      bad.push(`${n}手 state=VISIBLE 却没有观测标记（契约自相矛盾）`);
    }
    if (x.sideUnconfirmed) bad.push(`${n}手侧别未确认，可能装到另一边`);

    /* ── 第 4 批 L3：整手有观测，但这几根指没有 ──
       不报 warn（整手仍然可用），但要写进明细：用户看到的那几根指是档位模板，
       不是这只手的样子。**不许**在 UI 上说成「五根指都识别到了」。 */
    if (uf0.length && !allTier) {
      bad.push(`${n}手 ${uf0.length}/5 根指未观测（${uf0.join("/")}），这几根用档位模板补齐`);
    }

    /* ── 第 4 批 L2：掌向 3D 诊断（**只量不纠**）──
       本批不自动纠偏，理由见 pose_fit3d.mjs 7c-2 段：
       掌长轴对得上（P50 16.5°）而掌面法向差 ~50°，分不清「真没约束」还是「轴取错」，
       硬转 50° 会破坏已验收的腕 2D 残差。 */
    const p3 = x.palm3d || null;
    if (p3 && p3.state === "ok") {
      /* ── B1 裁定（第 27 轮，2026-11-07）：45° 只作**统计线**，不进 bad ──
         45° 是在旧口径（局部轴代替法向 + 三轴择优 + fold 折叠）下标的，那个口径把
         真实偏差量成 35.0°；A1 修正后真基线是 **42.81°**，>45° 占 45.5%。
         继续按 45° 告警，等于把「测量修对了」判成「全线失败」。
         所以这里降级成 trace 里的如实回显：**不作失败告警、不作阻断条件**，
         等新基线积累够样本再定阈值（不直接拍 60°）。 */
      trace.push(`${n}掌向${p3.palmErr}°${p3.flipped ? "(反)" : ""}`);
    } else if (p3 && p3.state === "degenerate") {
      bad.push(`${n}手掌面无法解算（三点退化）`);
    }

    /* C5：掌向侧轴的来源与锚点必须可见 —— 只报「有掌向」不够，
       还要能回答「这个掌向是拇指哪个锚点定的、用的哪套轴」。 */
    const anchorTxt = x.thumbAnchor === 2 ? "拇指MCP" : x.thumbAnchor === 1 ? "拇指CMC" : "无锚点";
    if (x.palmSideSrc === "degenerate" || x.palmSideSrc === "conflict") {
      bad.push(`${n}手掌向侧轴降级（${x.palmSideSrc}：${x.palmSideWhy || "—"}）`);
    }

    /* ── D-01：整手 tier 表达不了混合手型 ──
       混合时把逐指档位写进摘要，否则审计只能看到「整手 open」，
       看不出「食指伸、其余蜷」这种真手型。null 一律显示 ?，不补成 relax。 */
    const ft = x.fingersTier || null;
    const FT_N = { thumb: "拇", index: "食", middle: "中", ring: "无", pinky: "小" };
    const ftTxt = (x.tierMixed && ft)
      ? "｜混合[" + Object.keys(FT_N).map((k) => FT_N[k] + (ft[k] || "?")).join(" ") + "]"
      : "";

    trace.push(`${n}[${x.stateTag || x.state || "?"}｜指:${srcTxt}｜侧轴:${x.palmSideSrc || "?"}@${anchorTxt}${ftTxt}]`);
  }

  const summary = trace.join(" ");
  if (!bad.length) {
    return { k: "handState", name: "手部可信度", state: "ok",
      detail: `双手手指均来自真实观测　${summary}`, trace: summary };
  }
  return { k: "handState", name: "手部可信度", state: "warn",
    detail: `${bad.join("；")} —— 只可当预览，不可当识别结果　${summary}`, trace: summary };
}

/* ── 第 20 轮第 1 批新增的四项（2026-11-06，GPT 裁定授权）──────────────
 *
 * 这一批的共同点：**只读 report 里已经记下的字段，不重新推导任何结论**。
 * 四项分别回答四个以前"看不见"的问题：
 *   ⑩ 关键点可见吗     —— 出画 / 可见 / 推断遮挡 / 观测矛盾
 *   ⑪ 腿可不可信       —— G1–G5 门控（VALID / UNKNOWN / INVALID）
 *   ⑫ 靠什么站着       —— GROUNDED / AIRBORNE / SUPPORT_UNKNOWN
 *   ⑬ 手是识别的还是默认 —— 手上有没有真实观测
 */

/** ⑩ 关键点可见性：出画是正常的，**"推断遮挡"和"观测矛盾"才需要说出口**。
 *
 * ⚠️ 措辞纪律（GPT §4）：`OCCLUDED` 是几何推断，不是遮挡观测。
 *   本系统没有任何遮挡信息源（confs 只有 0/1），所以这里一律写「推断」。
 */
function checkVisibility(rep) {
  const v = rep && rep.visibility;
  if (!v || v.error) {
    return { k: "visibility", name: "关键点可见性", state: "na", detail: "没有可见性诊断" };
  }
  const c = v.counts || {};
  const out = c.OUT_OF_IMAGE || 0;
  const occ = c.OCCLUDED || 0;
  const unk = c.UNKNOWN || 0;
  const ts = v.torsoScale || "?";
  const cls = (v.frame && v.frame.cls) || "?";
  const d = `出画 ${out} / 可见 ${c.VISIBLE || 0} / 推断遮挡 ${occ} / 观测矛盾 ${unk}；`
    + `躯干尺度 ${ts}（${cls}）`;
  if (unk > 0 || ts === "extrapolated") {
    return {
      k: "visibility", name: "关键点可见性", state: "warn",
      detail: `${d} —— ${unk > 0 ? "存在观测矛盾点，任何锚点结论都要打问号" : "双髋出画，躯干尺度为外推值，不得用于评价半身整体精度"}`,
    };
  }
  return {
    k: "visibility", name: "关键点可见性", state: "ok",
    detail: `${d}${occ ? "（推断遮挡不是观测，只用于解释误差）" : ""}`,
  };
}

/** ⑪ 腿链可信度：命中 G1–G5 = 观测自相矛盾，不是"确定错了"。
 *
 * 三种状态在文案上必须分开（GPT §9：UNKNOWN 不得当 INVALID）：
 *   VALID   正常         → ok
 *   UNKNOWN 观测矛盾     → warn（不猜测、不改姿势）
 *   INVALID 解剖不可能   → fail（这种腿拿去出图必然是错的）
 */
function checkLegSupport(rep) {
  const lg = rep && rep.legSupport;
  if (!lg || !lg.l || !lg.r) {
    return { k: "legSupport", name: "腿链可信度", state: "na", detail: "没有腿链门控结果" };
  }
  const nm = { l: "左", r: "右" };
  const unk = [], bad = [];
  for (const s of ["l", "r"]) {
    const st = lg[s].state;
    if (st === "UNKNOWN") unk.push(`${nm[s]}腿 UNKNOWN（${(lg[s].why || [])[0] || "观测矛盾"}）`);
    if (st === "INVALID") bad.push(`${nm[s]}腿 INVALID（${(lg[s].why || [])[0] || "解剖不可能"}）`);
  }
  if (bad.length) {
    return { k: "legSupport", name: "腿链可信度", state: "fail",
      detail: `${bad.join("；")} —— 数据明显不可能，不能作为支撑锚点` };
  }
  if (unk.length) {
    return { k: "legSupport", name: "腿链可信度", state: "warn",
      detail: `${unk.join("；")} —— 观测自相矛盾，按要求不猜测、不改姿势` };
  }
  const kx = [lg.l.kneeAt, lg.r.kneeAt].filter((x) => Number.isFinite(x));
  return { k: "legSupport", name: "腿链可信度", state: "ok",
    detail: `双腿 VALID（膝落在股骨 ${kx.length ? kx.join(" / ") + "×" : "—"}）` };
}

/** ⑫ 支撑状态：人靠什么站着。SUPPORT_UNKNOWN ≠ 没落地，是"不知道"。
 *
 * ⚠️ 本批（第 1 批）**不判腾空**：落地基准还没建立（U-4 属第 5 批），
 *    腾空 / 人偶被照片投影抬高 / 坐台沿三者在几何上不可分。
 *    所以 `cause=placement` 不报 warn —— 它是"功能未实施"，不是这张图的问题；
 *    把 230 张全标黄只会把真正的告警淹掉（GPT：不能用一个指标掩盖另一个指标）。
 */
function checkSupport(rep) {
  const sp = rep && rep.support;
  if (!sp || !sp.state) return { k: "support", name: "支撑状态", state: "na", detail: "没有支撑判定" };
  if (sp.state === "GROUNDED") {
    return { k: "support", name: "支撑状态", state: "ok",
      detail: `已落地（${(sp.sites || []).join("+") || "?"}），最低 ${sp.lowestY == null ? "—" : (sp.lowestY * 100).toFixed(1) + "cm"}` };
  }
  if (sp.state === "AIRBORNE") {
    return { k: "support", name: "支撑状态", state: "warn", detail: `腾空（未接触地面）：${sp.why || ""}` };
  }
  /* ── 第 5 批（U-4）之后：这里必须按**离地多少**分级 ──
   * 第 1 批时 U-4 没实施，"没落地"是功能缺失不是这张图的问题，所以一律 ok，
   * 免得把真告警淹掉。现在 placeOffsetY 已经有了，还能悬空 20cm 以上就是
   * **这张图确实没贴地**（规格 U7：>20cm 必须 warn），不许再写成正常。 */
  if (sp.cause === "placement") {
    const cm = Number.isFinite(sp.lowestY) ? sp.lowestY * 100 : null;
    if (cm != null && cm > 20) {
      return { k: "support", name: "支撑状态", state: "warn",
        detail: `离地 ${cm.toFixed(0)}cm 未落地（照片投影优先；支撑不可判，不猜测）：${sp.why || ""}` };
    }
    return { k: "support", name: "支撑状态", state: "ok",
      detail: `离地 ${cm == null ? "—" : cm.toFixed(1) + "cm"}（<20cm，未做落地校正）` };
  }
  if (sp.cause === "no_parts") {
    return { k: "support", name: "支撑状态", state: "na", detail: sp.why || "没有支撑候选" };
  }
  return { k: "support", name: "支撑状态", state: "warn", detail: `支撑未知（不猜测）：${sp.why || ""}` };
}

/** ⑬ 手部覆盖：**双手不可用与单手不可用都要告警**（GPT §7）。
 *
 * 为什么不能只报 grade：`grade=LOW` 里混着两种完全不同的处境 ——
 *   「识别到了但质量差」与「压根没识别到，给你一个默认手型」。
 * 后者在 233 张里占 46.8%（109 张两手都不可用），必须让人看见。
 */
function checkHandCoverage(rep) {
  const hs = rep && rep.hands;
  if (!hs || (!hs.l && !hs.r)) {
    return { k: "handCov", name: "手部覆盖", state: "na", detail: "这张没有手部识别记录" };
  }
  const cov = hs.coverage || null;
  const st = (s) => (hs[s] && hs[s].handState) || "?";
  const tag = `左 ${st("l")} / 右 ${st("r")}`;
  if (!cov) {
    return { k: "handCov", name: "手部覆盖", state: "warn",
      detail: `${tag} —— 旧存档没有覆盖统计，不能当作已识别` };
  }
  if (cov.none) {
    return { k: "handCov", name: "手部覆盖", state: "warn",
      detail: `两手都没有真实观测（${tag}）—— 画面上的手型是**默认值**，不是识别结果` };
  }
  if (cov.one) {
    return { k: "handCov", name: "手部覆盖", state: "warn",
      detail: `只有一只手有真实观测（${tag}）—— 另一只手是默认/模板手型` };
  }
  return { k: "handCov", name: "手部覆盖", state: "ok", detail: `双手都有真实观测（${tag}）` };
}

/** ⑭ 镜头与版本：把"不知道"和"哪一版数学"一起写进体检表。
 *
 * 这一项**永远不报 fail**：焦段未知（233/233 都是 diagonal-fallback）是
 * 单目物理上限，不是缺陷；报 fail 只会让人以为出不了图。
 * 但它必须出现 —— 否则"还原了原图机位"这种话会被当真的说出去。
 */
function checkCamVersion(rep) {
  const c = rep && rep.compose && rep.compose.cam;
  if (!c) return { k: "cam", name: "镜头与版本", state: "na", detail: "没有构图/相机审计" };
  const ver = rep.fitVersion || "?";
  const sem = rep.mathSemantics || {};
  const fm = (rep.compose && rep.compose.frameMode) || "contain";
  const d = `拟合 fov ${c.fovUsed == null ? "—" : c.fovUsed + "°"}；`
    + `照片 fov ${c.fovPhoto == null ? "—" : c.fovPhoto + "°"}（${c.photoSrc}`
    + `${c.known ? "" : "，未知：diagonal-fallback"}）；`
    + `画幅模式 ${fm}；数学版本 ${ver}（rotBack ${sem.rotBack || "?"} / 相机 ${sem.photoCam || "?"}）`;
  return { k: "cam", name: "镜头与版本", state: "ok", detail: d };
}

/* ═══════════ 4. 主入口 ═══════════ */

/**
 * @param {object} data  buildPoseData() 的成品（就是发给节点的那份）
 * @param {object} [opt] { fit: 拟合 report（没有就传 null，相关项会标 na） }
 * @returns {{ ok:boolean, items:Array, fails:Array, warns:Array, conflicts:Array, summary:string }}
 */
export function auditExport(data, opt = {}) {
  const rep = opt.fit || null;
  const W = (data && data.frame && data.frame.w) || 0;
  const H = (data && data.frame && data.frame.h) || 0;
  const items = [];
  const people = (data && data.people) || [];

  if (!people.length) {
    /* ⚠️ 早退分支也必须带 verdict（2026-11-05 修）：这是最该 BLOCKED 的一种，
       漏掉会让调用方拿到 null 而不是 BLOCKED，等于把「不能出图」读成「没结论」。 */
    return {
      ok: false, verdict: "BLOCKED",
      items: [{ k: "people", name: "人物", state: "fail", detail: "场景里没有人物" }],
      fails: ["人物"], warns: [], conflicts: [], summary: "没有人物，不能出图",
    };
  }

  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    const tag = people.length > 1 ? `${p.name || "人物" + (i + 1)}·` : "";
    /* 拟合报告只对应「照片拟合出来的那个人」，且姿势被改过之后就失效了。
       多人场景不硬套（会张冠李戴）→ 只有一个人时才用。 */
    const r1 = people.length === 1 ? rep : null;
    for (const it of [
      checkSide(p), checkPosition(p, W, H, r1), checkLegs(r1, H), checkFingers(p),
      checkPalm(p, r1), checkElbow(p, r1), checkContact(r1), checkHandGap(r1), checkRel(r1), checkShoulder(r1), checkLimit(r1),
      checkPenetration(r1), checkHead(r1), checkFrame(r1), checkHandState(r1),
      /* 第 20 轮第 1 批：可见性 / 腿门控 / 支撑 / 手部覆盖 / 镜头版本 */
      checkVisibility(r1), checkLegSupport(r1), checkSupport(r1),
      checkHandCoverage(r1), checkCamVersion(r1),
    ]) {
      items.push({ ...it, name: tag + it.name, person: i });
    }
  }

  const fails = items.filter((x) => x.state === "fail").map((x) => x.name);
  const warns = items.filter((x) => x.state === "warn").map((x) => x.name);
  const conflicts = collectConflicts(people.length === 1 ? rep : null);
  const ok = fails.length === 0;
  /* 第二批第 4 项：侧别三态独立统计。分母是参与校验的人物数，
     UNKNOWN 单独列出，既不并入通过数也不并入失败数。 */
  const sideItems = items.filter((x) => x.k === "side");
  const sideStats = {
    PASS: sideItems.filter((x) => x.sideVerdict === "PASS").length,
    FAIL: sideItems.filter((x) => x.sideVerdict === "FAIL").length,
    UNKNOWN: sideItems.filter((x) => x.sideVerdict === "UNKNOWN").length,
    total: sideItems.length,
    denominator: people.length,
    note: "UNKNOWN 既不计入通过也不计入失败；分母为参与校验的人物数，不剔除 UNKNOWN",
  };
  const summary = (ok
    ? `出图前校验通过（${items.length} 项，${warns.length} 项提示）`
    : `出图前校验未通过：${fails.join("、")}`)
    + (sideStats.UNKNOWN ? `；侧别无法判定 ${sideStats.UNKNOWN} 项（不计通过也不计失败）` : "");
  /* ── 导出三态（2026-11-05 · GPT 第 8 轮 Q2）──
   *   PASS      无 fail，且没有「手部不可信」的告警
   *   DEGRADED  无 fail，但存在 UNKNOWN / 手指未观测 → 允许导出，但必须标明是降级结果
   *   BLOCKED   有 fail → 不允许作为识别成功导出
   * ⚠️ 本轮只**判定并记录**，不改成硬拦（R-04：启用硬拦前必须先定义哪些状态阻止导出、
   *    哪些只警告、是否允许用户显式覆盖）。硬拦是第 5 步的事。
   */
  const hsItem = items.find((x) => x.k === "handState");
  const verdict = fails.length ? "BLOCKED" : ((hsItem && hsItem.state === "warn") ? "DEGRADED" : "PASS");
  return { ok, verdict, items, fails, warns, conflicts, summary, sideStats };
}
