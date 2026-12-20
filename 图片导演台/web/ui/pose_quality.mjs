/**
 * 识别质量评分 —— 回答一个问题：**这次识别到底能不能用**。
 *
 * 为什么要这个文件（2026-10-31）
 * ------------------------------
 * 用户：「跪立双手扶腿，人偶并没有做到……识别效果特别差，大部分不符合要求」。
 * 查下来最伤的不是拟合算法，而是**输入就已经错了**，而整条链路一声不吭地
 * 把一个错姿势当成成功结果交给用户（还标了个 `L1 拟合收敛`）。
 * `L1` 只代表求解器数值收敛，**不代表姿势对**。所以必须有一把尺子，
 * 在数据进拟合之前先判断「这份关节数据本身可信吗」。
 *
 * 用什么量（全部是模型无关的解剖约束，不是"感觉"）
 * ------------------------------------------------
 * SAM3D 给的 `j3d` 是**人偶坐标系、米**，所以可以直接用**绝对骨长**判定：
 *   1. 绝对长度落在人类范围外     —— 最强的信号（P031 那条大腿只有 0.23 m）
 *   2. 左右同名骨相差太大         —— 人不会一条腿长一条腿短 30%
 *   3. 上臂/前臂、大腿/小腿比例离谱 —— 关节画错位置的典型症状
 *   4. 左右腿交叉（膝盖跑到对侧髋那边）
 *   5. 手腕穿进躯干中轴
 *   6. 2D 关键点覆盖率太低
 *
 * ⚠️ 为什么不拿 2D 长度比做主要判据：透视缩短会让正对镜头摆臂的 2D 骨长
 *    正常地变压得很扁，用 2D 判会大量误报。3D 是米、与视角无关，才靠得住。
 *
 * ⚠️ 这个模块**不判"姿势对不对"，只判"数据可不可信"**。
 *    "名字说扶腿、手却在空中"这种语义错误，要用 fk 之后的位置判，
 *    见 research/diag/audit_gallery.mjs，两边分工不同、不要混。
 *
 * 纯函数、零依赖，浏览器与 Node 都能直接 import。
 */

/* 18 点契约（OpenPose/COCO 那套，全项目一致） */
export const B = {
  nose: 0, neck: 1,
  shR: 2, elR: 3, wrR: 4,
  shL: 5, elL: 6, wrL: 7,
  hipR: 8, knR: 9, anR: 10,
  hipL: 11, knL: 12, anL: 13,
  eyeR: 14, eyeL: 15, earR: 16, earL: 17,
};

/* 成人（1.5~2.0 m）的绝对骨长范围，米。留足余量，只抓"明显不可能"。
 * 取值依据：身高 1.75 m 成人 —— 上臂 0.31、前臂 0.25、大腿 0.43、小腿 0.43、
 * 肩宽 0.40、髋宽 0.30。上下各放 ±35% 左右。 */
const ABS = {
  ua: [0.20, 0.42],   // 上臂
  fa: [0.16, 0.36],   // 前臂
  th: [0.28, 0.60],   // 大腿
  sh: [0.28, 0.60],   // 小腿
  torso: [0.28, 0.72], // 髋中 → 颈
};

const RATIO = {
  ua_fa: [0.70, 1.85],   // 上臂/前臂
  th_sh: [0.80, 1.55],   // 大腿/小腿
};

const SYM_MAX = 0.28;    // 左右同名骨允许的相对差

const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/** 点到线段距离 */
function segDist(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const ab2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  let t = ab2 > 1e-12 ? (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / ab2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

const inRange = (v, r) => v >= r[0] && v <= r[1];

/**
 * 给一个人的检测结果打分。
 *
 * @param {Object} person  sam3d_backend 的 people[i]：{body, j3d, hands, score}
 * @param {Object} [det]   整个检测结果的 {w,h}（可选，用来判 2D 覆盖率）
 * @returns {{ok:boolean, level:"ok"|"warn"|"bad", reasons:string[], metrics:Object}}
 */
export function scorePerson(person, det) {
  const reasons = [];
  const metrics = {};
  const warn = [];
  if (!person) return { ok: false, level: "bad", reasons: ["没有检测到人"], metrics };

  const j = person.j3d;
  const b2 = person.body || [];

  /* ── 2D 覆盖率 + 半身/全身判定 ── */
  const hit2 = (k) => !!(b2[B[k]] && b2[B[k]][2] > 0.3);
  const UPPER_KEYS = ["nose", "neck", "shR", "elR", "wrR", "shL", "elL", "wrL", "eyeR", "eyeL", "earR", "earL"];
  const LOWER_KEYS = ["hipR", "knR", "anR", "hipL", "knL", "anL"];
  let hit = 0;
  for (const q of b2) if (q && q[2] > 0.3) hit++;
  const upperHit = UPPER_KEYS.filter(hit2).length;
  const lowerHit = LOWER_KEYS.filter(hit2).length;
  const isHalf = hit2("neck") && hit2("shR") && hit2("shL") && upperHit >= 6 && lowerHit <= 2;
  const mode = isHalf ? "half" : "full";
  const cover = isHalf
    ? upperHit / UPPER_KEYS.length
    : (b2.length ? hit / Math.min(18, b2.length) : 0);
  metrics.mode = mode;
  metrics.cover = +cover.toFixed(2);
  metrics.upperHit = upperHit;
  metrics.lowerHit = lowerHit;
  if (isHalf) {
    if (cover < 0.50) reasons.push("半身关键点只认出 " + upperHit + "/12");
    else if (cover < 0.67) warn.push("半身关键点偏少（" + upperHit + "/12）");
  } else {
    if (cover < 0.55) reasons.push("关键点只认出 " + hit + "/18");
    else if (cover < 0.75) warn.push("关键点偏少（" + hit + "/18）");
  }

  /* 没有 3D 就到这里为止：2D 覆盖率就是唯一能说的话（别编造结论） */
  if (!Array.isArray(j) || j.length < 14) {
    return { ok: reasons.length === 0, level: reasons.length ? "bad" : (warn.length ? "warn" : "ok"), mode, reasons: reasons.concat(warn), metrics };
  }

  const P = (i) => (j[i] && Number.isFinite(j[i][0]) ? j[i] : null);
  const need = isHalf
    ? ["shR", "elR", "wrR", "shL", "elL", "wrL", "neck"]
    : ["shR", "elR", "wrR", "shL", "elL", "wrL", "hipR", "knR", "anR", "hipL", "knL", "anL", "neck"];
  const missing = need.filter((k) => !P(B[k]));
  if (missing.length) reasons.push("3D 关节缺 " + missing.length + " 个");

  const uaR = P(B.shR) && P(B.elR) ? d3(P(B.shR), P(B.elR)) : null;
  const uaL = P(B.shL) && P(B.elL) ? d3(P(B.shL), P(B.elL)) : null;
  const faR = P(B.elR) && P(B.wrR) ? d3(P(B.elR), P(B.wrR)) : null;
  const faL = P(B.elL) && P(B.wrL) ? d3(P(B.elL), P(B.wrL)) : null;
  const thR = P(B.hipR) && P(B.knR) ? d3(P(B.hipR), P(B.knR)) : null;
  const thL = P(B.hipL) && P(B.knL) ? d3(P(B.hipL), P(B.knL)) : null;
  const shR = P(B.knR) && P(B.anR) ? d3(P(B.knR), P(B.anR)) : null;
  const shL = P(B.knL) && P(B.anL) ? d3(P(B.knL), P(B.anL)) : null;

  metrics.bones = {
    ua: [uaL, uaR].map((x) => (x == null ? null : +x.toFixed(3))),
    fa: [faL, faR].map((x) => (x == null ? null : +x.toFixed(3))),
    th: [thL, thR].map((x) => (x == null ? null : +x.toFixed(3))),
    sh: [shL, shR].map((x) => (x == null ? null : +x.toFixed(3))),
  };

  /* ── 1. 绝对骨长 ── */
  const abs = (v, r, name) => {
    if (v == null) return;
    if (!inRange(v, r)) reasons.push(name + "长度 " + (v * 100).toFixed(0) + "cm 不像人（应在 "
      + (r[0] * 100).toFixed(0) + "~" + (r[1] * 100).toFixed(0) + "cm）");
  };
  abs(uaL, ABS.ua, "左上臂"); abs(uaR, ABS.ua, "右上臂");
  abs(faL, ABS.fa, "左前臂"); abs(faR, ABS.fa, "右前臂");
  if (!isHalf) {
    abs(thL, ABS.th, "左大腿"); abs(thR, ABS.th, "右大腿");
    abs(shL, ABS.sh, "左小腿"); abs(shR, ABS.sh, "右小腿");
  }

  /* ── 2. 左右对称 ── */
  const sym = (a, b, name) => {
    if (a == null || b == null) return;
    const d = Math.abs(a - b) / Math.max(a, b, 1e-6);
    if (d > SYM_MAX) reasons.push(name + "左右差 " + (d * 100).toFixed(0) + "%");
  };
  sym(uaL, uaR, "上臂"); sym(faL, faR, "前臂");
  if (!isHalf) {
    sym(thL, thR, "大腿"); sym(shL, shR, "小腿");
  }

  /* ── 3. 比例 ── */
  const ratio = (a, b, r, name) => {
    if (a == null || b == null || b < 1e-6) return;
    const v = a / b;
    if (!inRange(v, r)) reasons.push(name + "比例 " + v.toFixed(2) + " 离谱");
  };
  ratio(uaL, faL, RATIO.ua_fa, "左臂上/前"); ratio(uaR, faR, RATIO.ua_fa, "右臂上/前");
  if (!isHalf) {
    ratio(thL, shL, RATIO.th_sh, "左腿上/小"); ratio(thR, shR, RATIO.th_sh, "右腿上/小");
  }

  /* ── 4. 左右腿交叉 ──
     注意「交叉」本身是合法姿势（盘腿、二郎腿、坐姿一腿压另一腿），
     不能见交叉就判数据错。2026-10-31 实测：坐姿・单腿高抬 和 四肢着地・单腿后高抬
     被误判 bad，但骨长左右对称到 1mm、交叉量只有 0.4/1.7cm —— 那是投影重叠。
     真串人的特征是「膝跨过对侧髋一大截（>0.9 倍髋宽）且两膝 3D 几乎重合」。
     两道同时满足才报，宁可漏报也不误伤。 */
  if (!isHalf && P(B.knR) && P(B.knL) && P(B.hipR) && P(B.hipL)) {
    const sideL = P(B.hipL)[0] - P(B.hipR)[0];
    const sideK = P(B.knL)[0] - P(B.knR)[0];
    const crossRatio = sideK / (sideL || 1e-6);
    const kneeGap = d3(P(B.knL), P(B.knR));
    metrics.legCross = +crossRatio.toFixed(3);
    metrics.kneeGap = +kneeGap.toFixed(3);
    if (sideL * sideK < 0 && Math.abs(crossRatio) > 0.9 && kneeGap < 0.07) {
      reasons.push("两条腿左右交叉了");
    }
  }

  /* ── 5. 手穿躯干（仅全身且 2D 手腕可见时校验：半身像髋点是模型脑补的，背手也会误报） ── */
  if (!isHalf && P(B.neck) && P(B.hipR) && P(B.hipL)) {
    const a = mid(P(B.hipR), P(B.hipL)), b = P(B.neck);
    for (const [k, nm] of [["wrL", "左手"], ["wrR", "右手"]]) {
      if (!P(B[k]) || !hit2(k)) continue;
      const dd = segDist(P(B[k]), a, b);
      if (dd < 0.055) reasons.push(nm + "穿进躯干（离中轴 " + (dd * 100).toFixed(0) + "cm）");
    }
  }

  /* ── 6. 俯卧 / 遮挡腿部疑似脑补（如俯卧肘撑时双膝/双踝缩到胸口上方） ── */
  if (!isHalf && hit2("shR") && hit2("shL") && hit2("hipR") && hit2("hipL")
      && hit2("knR") && hit2("knL") && hit2("anR") && hit2("anL")) {
    const shY = (b2[B.shR][1] + b2[B.shL][1]) / 2;
    const hipY = (b2[B.hipR][1] + b2[B.hipL][1]) / 2;
    const torso2d = Math.max(1, hipY - shY);
    if (torso2d > 20) {
      const kneesUp = b2[B.knR][1] < hipY + 0.15 * torso2d && b2[B.knL][1] < hipY + 0.15 * torso2d;
      const anklesAboveKnees = b2[B.anR][1] < b2[B.knR][1] - 0.08 * torso2d
        && b2[B.anL][1] < b2[B.knL][1] - 0.08 * torso2d;
      const anklesBelowSh = b2[B.anR][1] > shY && b2[B.anL][1] > shY;
      if (kneesUp && anklesAboveKnees && anklesBelowSh) {
        warn.push("疑似俯卧/遮挡姿势，腿部关键点可能被模型脑补");
      }
    }
  }

  const all = reasons.concat(warn);
  const level = reasons.length ? "bad" : (warn.length ? "warn" : "ok");
  return { ok: reasons.length === 0, level, mode, reasons: all, metrics };
}

/** 整份检测结果里挑出**将要用到的那一个人**（与 pickMainPerson 规则一致）后打分。 */
export function scoreDetection(det) {
  const people = (det && det.people) || [];
  if (!people.length) return { ok: false, level: "bad", reasons: ["这张图没检出人"], metrics: {}, index: -1 };
  let best = 0, bestKey = -Infinity;
  people.forEach((p, i) => {
    const n = ((p && p.body) || []).filter((q) => q && q[2] > 0).length;
    const key = n * 10 + ((p && p.score) || 0);
    if (key > bestKey) { bestKey = key; best = i; }
  });
  const r = scorePerson(people[best], det);
  r.index = best;
  r.multi = people.length;
  return r;
}
