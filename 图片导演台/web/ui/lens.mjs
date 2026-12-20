/* ═══════════════════════════════════════════════════════════════════════════
 * lens.mjs · 镜头与构图数据链路（2026-11-07 · S8/WP3）
 *
 * 为什么要单独一层：
 *   姿态对了不等于出图对。同一副姿势，镜头拉近 20% 就是另一张图。
 *   以前「相机」这个概念在代码里有三种含义混着用：
 *     ① 拟合相机  —— 识别照片时假设的机位（`photoCam` / `resolveFitCam`）
 *     ② 编辑视角  —— 用户转着看人偶的那个视角（`S.view` / `S.cam` 的交互态）
 *     ③ 输出相机  —— 真正投影出 18 点给后端画线的那台（`buildPoseData.data.camera`）
 *   把三者混起来的后果实测过：转个编辑视角，同一张照片的 2D 残差从 9px 涨到 21px
 *   （第 20 轮第 3 批修的就是这个）。所以这里显式分三段输出，每段带 `known`。
 *
 * 本模块**只做描述，不做标定**：
 *   · 原图真实焦段与机位**不可得**（233/233 是 `diagonal-fallback`）→ 一律 null + reason
 *   · 不猜方位角、不猜真实距离，能算的只有「投影出来的画幅事实」
 *   · 任何降级都写进 `degrade[]`，界面/报告不得把 unknown 当成已知
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 景别档：只按「人偶在画幅里占多高」分，不掺姿势 */
export const SHOT_BANDS = Object.freeze([
  { key: "close", min: 0.85, label: "特写/满框" },
  { key: "medium", min: 0.60, label: "中景" },
  { key: "wide", min: 0.30, label: "全景/大景" },
  { key: "far", min: 0, label: "远景" },
]);

const num = (v) => (Number.isFinite(v) ? v : null);
const r2 = (v) => (Number.isFinite(v) ? +v.toFixed(2) : null);
const r3 = (v) => (Number.isFinite(v) ? +v.toFixed(3) : null);

/** 取一组 18 点里有效点的包围盒（画幅像素系） */
function boxOfBody(body, W, H) {
  if (!Array.isArray(body)) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const p of body) {
    if (!p || !(p[2] > 0) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); n++;
  }
  if (n < 4) return null;
  return {
    n,
    left: x0, right: x1, top: y0, bottom: y1,
    w: x1 - x0, h: y1 - y0,
    cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
    /* 归一化中心：0.5 = 正中；画幅外为 <0 或 >1 */
    cxN: (x0 + x1) / 2 / Math.max(1, W),
    cyN: (y0 + y1) / 2 / Math.max(1, H),
    hN: (y1 - y0) / Math.max(1, H),     // 占画幅高
    wN: (x1 - x0) / Math.max(1, W),     // 占画幅宽
    /* 四边余量（负 = 已经出画多少像素） */
    mTop: y0, mBottom: H - y1, mLeft: x0, mRight: W - x1,
  };
}

function shotOf(hN, cut) {
  if (cut.top || cut.bottom) return { key: "cut", label: "人物被画幅裁切" };
  const b = SHOT_BANDS.find((x) => hN >= x.min) || SHOT_BANDS[SHOT_BANDS.length - 1];
  return { key: b.key, label: b.label };
}

/**
 * 镜头 / 构图总账。
 *
 * @param {object} o
 * @param {number} o.W,o.H        出图画幅
 * @param {object} o.cam          输出相机（buildPoseData 用的那台：az/el/dist/fov/roll/look）
 * @param {object} o.editCam      编辑视角（可为 null，= 与输出同源）
 * @param {object} o.photoCam     原图内参（photoCamOf 的输出或原始 {fov_y,focal_px,source}）
 * @param {number} o.kPx          拟合报告 metersPerPx
 * @param {number} o.depth        拟合质心深度（米）
 * @param {boolean} o.half
 * @param {Array}  o.people       导出后的 people（含 body 18 点画幅像素）
 * @returns {object} 三段相机 + 主体构图 + 降级清单
 */
export function lensOf(o) {
  const { W, H, cam, editCam, photoCam, kPx, depth, half, people } = o || {};
  const degrade = [];
  const c0 = cam || {};

  /* ── ③ 输出相机：唯一真实决定出图的那台，全部字段都是已知量 ── */
  const out = {
    role: "output",
    az: num(c0.az), el: num(c0.el), dist: num(c0.dist),
    fov: num(c0.fov), roll: num(c0.roll == null ? 0 : c0.roll),
    look: c0.look ? { x: r3(c0.look.x), y: r3(c0.look.y), z: r3(c0.look.z) } : null,
    frame: { w: W, h: H },
    /* 这套参数就是投影用的，不存在"估计" —— 所以 known 恒 true */
    known: true,
    source: "editor",
  };
  if (out.az == null || out.fov == null || out.dist == null) {
    degrade.push({ k: "out", why: "输出相机缺 az/dist/fov，投影结果不可复现" });
  }

  /* ── ② 编辑视角：只影响"你看到什么"，绝不影响出图 ── */
  const edit = editCam ? {
    role: "edit",
    az: num(editCam.az), el: num(editCam.el), dist: num(editCam.dist),
    fov: num(editCam.fov), roll: num(editCam.roll == null ? 0 : editCam.roll),
    known: true, source: "editor",
    sameAsOutput: out.az === num(editCam.az) && out.dist === num(editCam.dist) && out.fov === num(editCam.fov),
  } : null;

  /* ── ① 拟合相机：识别照片时假设的机位 ──
     原图真实机位不可得（视觉标定已封死）。这里能给的只有：
       · fov：photoCam 的 fov_y（source=default 时是兜底值 43.47°）
       · depth / kPx：拟合报告算出来的米/像素与质心深度
       · az / el：**null** —— 照片里没有任何尺度参照能反解出方位角 */
  const pc = photoCam || {};
  const fovPhoto = num(pc.fov_y != null ? pc.fov_y : pc.fovY);
  const pcSource = pc.source || "none";
  const pcKnown = !!pc.known || (pcSource !== "default" && pcSource !== "none" && pcSource !== "diagonal-fallback");
  const fit = {
    role: "fit",
    fov: fovPhoto, focalPx: num(pc.focal_px != null ? pc.focal_px : pc.focalPx),
    source: pcSource,
    /* 方位角/俯仰角：照片路线不可得 —— 不猜 */
    az: null, el: null,
    dist: num(depth),
    kPx: num(kPx),
    half: !!half,
    known: pcKnown,
    derived: pcKnown ? "reported" : "diagonal-fallback",
  };
  if (!pcKnown) degrade.push({ k: "fit.fov", why: "原图内参未上报，fov 用的是对角焦距兜底值（" + (fovPhoto == null ? "?" : fovPhoto) + "°），不得当作还原值" });
  degrade.push({ k: "fit.az/el", why: "照片路线没有方位角/俯仰角的可解依据（无尺度参照），保持 null" });
  if (fit.dist == null) degrade.push({ k: "fit.dist", why: "无三维拟合报告（无 j3d 或老卡片），质心深度不可得" });

  /* ── 主体构图：人偶在画幅里的真实位置/占比/裁切 ── */
  const subjects = (Array.isArray(people) ? people : []).map((p, i) => {
    const b = boxOfBody(p && p.body, W, H);
    if (!b) return { index: i, name: p && p.name ? p.name : "人物 " + (i + 1), box: null, why: "无有效身体点" };
    const cut = {
      top: b.mTop < -0.5, bottom: b.mBottom < -0.5,
      left: b.mLeft < -0.5, right: b.mRight < -0.5,
    };
    const sh = shotOf(b.hN, cut);
    return {
      index: i,
      name: p && p.name ? p.name : "人物 " + (i + 1),
      /* 位置：归一化中心（0.5 = 正中）+ 像素中心 */
      position: { cxN: r3(b.cxN), cyN: r3(b.cyN), cx: r2(b.cx), cy: r2(b.cy) },
      /* 占比：占画幅高/宽 */
      occupy: { hN: r3(b.hN), wN: r3(b.wN) },
      /* 裁切：四边余量（负数 = 出画像素） */
      margins: { top: r2(b.mTop), bottom: r2(b.mBottom), left: r2(b.mLeft), right: r2(b.mRight) },
      cut, shot: sh,
      box: { left: r2(b.left), right: r2(b.right), top: r2(b.top), bottom: r2(b.bottom), n: b.n },
      /* 与画幅中心的关系（构图指导用） */
      drift: { dxN: r3(b.cxN - 0.5), dyN: r3(b.cyN - 0.5) },
    };
  });
  if (!subjects.length) degrade.push({ k: "subject", why: "导出数据里没有人物，构图不可判定" });

  /* ── 汇总判定：只判"可判定的部分"，不可判定的原样留 unknown ── */
  const main = subjects[0] || null;
  const verdict = {
    /* 构图：人偶是否完整在画内 */
    framing: main && main.box ? (main.cut.top || main.cut.bottom || main.cut.left || main.cut.right ? "cut" : "inside") : "unknown",
    /* 位置：中心偏移超过 12% 画幅就算"明显没居中"（沿用报告里视觉可辨阈） */
    centering: main && main.position && Math.abs(main.position.cxN - 0.5) > 0.12 ? "off" : (main ? "ok" : "unknown"),
    /* 镜头可复现性：输出相机已知 + 拟合相机已知才算「机位可复现」 */
    reproducible: out.known && fit.known ? "yes" : "partial",
  };

  return {
    version: 1,
    frame: { w: W, h: H },
    out, edit, fit,
    subjects,
    shot: main ? main.shot : { key: "unknown", label: "无人物" },
    verdict,
    degrade,
  };
}
