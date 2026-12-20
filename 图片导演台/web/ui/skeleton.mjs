/**
 * BUCHI 图片导演台 · 骨架绘制（共用底座）
 * ======================================
 *
 * 这个模块**不 import 任何东西** —— 这是它存在的全部理由。
 *
 * `pose_export.mjs` 会 `import` 到 `doll/doll_view.mjs`（也就是 three.js），
 * 而节点卡片区（`web/js/image_director.js`）跑在 ComfyUI 的**普通页面**上，
 * 那里绝不能碰 three.js —— 一旦碰了就会白拖 1.3MB、还会和 ComfyUI 自带的
 * three 打架（Console 里刷 "Multiple instances of Three.js"）。
 * 所以把「OpenPose 常量 + 画骨架」这一小块单独摘出来，谁都能安全引用。
 *
 * 常量的**唯一真源**就在这里。`pose_export.mjs` 直接从这里 re-export，
 * `nodes.py` 里那份由 `tools/verify_logic.mjs` 断言必须一字不差。
 */

/* ═══════════ 1. 常量（与 nodes.py / CMU OpenPose 对齐） ═══════════ */

/** 身体 17 条连线。下标对应 18 个身体点，与 OpenPose 的 limbSeq 一致。 */
export const LIMB_18 = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7],
  [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13],
  [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
];

/** OpenPose 标准 18 色。左右肢体不同颜色是有意的 —— ControlNet 靠颜色分左右。 */
export const COLOR_18 = [
  [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0],
  [85, 255, 0], [0, 255, 0], [0, 255, 85], [0, 255, 170], [0, 255, 255],
  [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255], [170, 0, 255],
  [255, 0, 255], [255, 0, 170], [255, 0, 85],
];

/** 手部 21 点：0 腕，1-4 拇指，5-8 食指，9-12 中指，13-16 无名指，17-20 小指。 */
export const HAND_EDGE_21 = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
];

/** 五指各一色，同一根手指的 4 段共用。 */
export const HAND_COLORS = [
  [255, 80, 80],    // 拇指
  [255, 190, 60],   // 食指
  [120, 220, 120],  // 中指
  [90, 190, 255],   // 无名指
  [200, 130, 255],  // 小指
];

/** 点的有效判据。约定 [x, y, conf]，conf <= 0 表示没取到。 */
export const on = (p) => !!(p && p[2] > 0);

/* ═══════════ 2. 绘制 ═══════════ */

/**
 * 把一份 2D 骨架画到 2D 上下文里。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{body:Array, hands:Object}} kp  坐标已经是**目标画布像素**
 * @param {Object} [o]
 * @param {string} [o.bg]      背景色，默认纯黑（OpenPose 惯例）
 * @param {number} [o.scale]   线宽 / 点半径的缩放系数（缩略图用 0.5 之类）
 * @param {number} [o.alpha]   整体透明度（当参考底图叠在画布上时用）
 */
export function drawPose2D(ctx, kp, o) {
  const opt = o || {};
  const k = opt.scale == null ? 1 : opt.scale;
  const a = opt.alpha == null ? 1 : opt.alpha;
  const lw = Math.max(1, 4 * k);
  const lwH = Math.max(1, 3 * k);
  const r = Math.max(1, 4 * k);
  const rH = Math.max(1, 3 * k);

  if (!ctx || !kp) return;
  ctx.save();
  if (a !== 1) ctx.globalAlpha = a;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const body = kp.body || [];
  for (let i = 0; i < LIMB_18.length; i++) {
    const A = body[LIMB_18[i][0]], B = body[LIMB_18[i][1]];
    if (!on(A) || !on(B)) continue;
    ctx.strokeStyle = "rgb(" + COLOR_18[i].join(",") + ")";
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
  }
  for (let i = 0; i < body.length; i++) {
    const p = body[i];
    if (!on(p)) continue;
    ctx.fillStyle = "rgb(" + COLOR_18[i].join(",") + ")";
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fill();
  }

  for (const side of ["l", "r"]) {
    const pts = (kp.hands || {})[side];
    if (!pts) continue;
    for (let i = 0; i < HAND_EDGE_21.length; i++) {
      const A = pts[HAND_EDGE_21[i][0]], B = pts[HAND_EDGE_21[i][1]];
      if (!on(A) || !on(B)) continue;
      ctx.strokeStyle = "rgb(" + HAND_COLORS[i >> 2].join(",") + ")";
      ctx.lineWidth = lwH;
      ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
    }
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!on(p)) continue;
      ctx.fillStyle = i > 0 ? "rgb(" + HAND_COLORS[(i - 1) >> 2].join(",") + ")" : "#fff";
      ctx.beginPath(); ctx.arc(p[0], p[1], rH, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * 把「关键点尺度」的骨架缩放到目标画布，画成一张图。
 *
 * @param {{body:Array,hands:Object}} kp  坐标是 srcW×srcH 尺度
 * @param {number} W 目标宽（画布像素）
 * @param {number} H 目标高
 */
export function skeletonCanvas(kp, W, H, o, srcW, srcH) {
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(W));
  cv.height = Math.max(1, Math.round(H));
  const ctx = cv.getContext("2d");
  ctx.fillStyle = (o && o.bg) || "#000";
  ctx.fillRect(0, 0, cv.width, cv.height);

  const sw = srcW || W, sh = srcH || H;
  const k = Math.min(cv.width / sw, cv.height / sh);       // contain：整体装得下，不变形
  const dx = (cv.width - sw * k) / 2;
  const dy = (cv.height - sh * k) / 2;
  ctx.setTransform(k, 0, 0, k, dx, dy);
  drawPose2D(ctx, kp, o);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}

/** 同上，直接给 dataURL（卡片缩略图用）。 */
export function skeletonDataURL(kp, W, H, o, srcW, srcH) {
  return skeletonCanvas(kp, W, H, o, srcW, srcH).toDataURL("image/png");
}

/**
 * 「contain」摆放：把 srcW×srcH 的内容等比放进 dstW×dstH 并居中。
 * 返回给 ctx.setTransform / ctx.drawImage 用的那一组数。
 *
 * ⚠️ 用 contain 而不是 cover：照片和出图画幅的长宽比几乎不可能一样，
 * cover 会把人的头或脚裁掉 —— 载入编辑时看到的人就是残的。
 */
export function containBox(srcW, srcH, dstW, dstH) {
  const k = Math.min(dstW / Math.max(1, srcW), dstH / Math.max(1, srcH));
  return { k, dx: (dstW - srcW * k) / 2, dy: (dstH - srcH * k) / 2 };
}

/**
 * 照片构图映射（PHOTO-FRAME，2026-11-04）。
 *
 * 「这张照片里的人，在画布上应该占哪块地方」——只回答这一个问题，纯函数、
 * 零依赖（卡片缩略图区也能引）。
 *
 * 为什么必须单独存一份：照片是 3:4、画布是 9:16，contain 之后人物高度天然
 * 只能到上限的约 70%。以前没人把「上限」记下来，于是把「人偶没占满画面」
 * 当成拟合失败去修（第 12/13 轮实测：人偶已达上限的 94.8%，修无可修）。
 * 记下 target 与上限，后面任何一步都可以问「差的是映射还是拟合」。
 *
 * @param {number} srcW  原图宽（px）
 * @param {number} srcH  原图高（px）
 * @param {number} dstW  画布宽（px）
 * @param {number} dstH  画布高（px）
 * @param {Array}  kp    原图像素坐标下的 18 个身体点 [[x,y,conf], …]（可 null）
 * @returns {object|null} 没有可用关键点时返回 null（调用方按「无构图信息」处理）
 */
export function photoFrameOf(srcW, srcH, dstW, dstH, kp) {
  const box = containBox(srcW, srcH, dstW, dstH);
  const toCanvas = (x, y) => ({ x: x * box.k + box.dx, y: y * box.k + box.dy });

  /* 有效点（conf > 0）才算人物区域 —— 出画的点后端已经把 conf 置 0，
     拿它算框会把人物范围虚撑到画面外。 */
  const pts = [];
  const kpCanvas = (kp || []).map((p) => {
    if (!p || !(p[2] > 0)) return null;
    const q = toCanvas(p[0], p[1]);
    pts.push({ x: p[0], y: p[1] });
    return q;
  });
  if (!pts.length) return null;

  const boundsOf = (arr) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of arr) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  const pb = boundsOf(pts);
  const pbC = boundsOf(kpCanvas.filter(Boolean));

  /* 可见范围 = 人物框与画布求交；covered = 人物在画布内的比例。
     半身照腿在画面外时 covered 仍是 1（框本来就在画面内），所以它衡量的是
     「照片本身有没有被画布裁掉」，不是「人偶有没有出画」。 */
  const vx0 = Math.max(0, pbC.x), vy0 = Math.max(0, pbC.y);
  const vx1 = Math.min(dstW, pbC.x + pbC.w), vy1 = Math.min(dstH, pbC.y + pbC.h);
  const visible = {
    x: vx0, y: vy0,
    w: Math.max(0, vx1 - vx0), h: Math.max(0, vy1 - vy0),
  };
  const area = Math.max(1e-6, pbC.w * pbC.h);

  return {
    version: 1,
    /* ── 第 20 轮第 1 批（A-5）：画幅适配模式 ──
     * 现在是常量 `contain`（唯一实现），写成字段是为了让导出审计能回答
     * 「人偶怎么这么小」这类争议：是映射如此，还是拟合画小了。
     * `fill` / `fit-subject` 是**用户手选模式**（第 6 批产品决策），
     * 切换必须重算 target 与上限，且不得回头改 pose / transform / limbs。 */
    mode: "contain",
    modeNote: "等比整张进画布、居中留边（默认）。不裁人、保留景别与留白 —— 代价是人看着小（全库占高 P50 58.4%）",
    sourceWidth: srcW, sourceHeight: srcH,
    canvasWidth: dstW, canvasHeight: dstH,
    /* contain 变换：画布坐标 = 原图坐标 × scale + offset */
    scale: box.k, offsetX: box.dx, offsetY: box.dy,
    /* 原图坐标系 */
    personBounds: pb,
    personCenter: { x: pb.x + pb.w / 2, y: pb.y + pb.h / 2 },
    /* 画布坐标系（拟合 / 校正直接比这一组） */
    personBoundsCanvas: pbC,
    personCenterCanvas: { x: pbC.x + pbC.w / 2, y: pbC.y + pbC.h / 2 },
    /* 画布内可见多边形 + 比例 */
    personVisibleBounds: visible,
    personCovered: +(visible.w * visible.h / area).toFixed(4),
    /* 理论上限：人物在原图里占多高，contain 之后最多还能占画布多高。
       人偶实际占比 ÷ 这个数 = 「映射上限达成率」，第 13 轮口径的出处。 */
    hRatioSource: +(pb.h / Math.max(1, srcH)).toFixed(4),
    hRatioMax: +(pb.h * box.k / Math.max(1, dstH)).toFixed(4),
    /* 每个身体点在画布上的位置（与 BODY_18 同序，无效为 null） */
    kpCanvas,
  };
}

/**
 * 一张照片里有好几个人时，挑哪个当「这张图的姿态」。
 *
 * 规则：有效身体点最多者优先，同分比检测分数。
 *
 * ⚠️ 卡片缩略图和「载入编辑」都调它，两边必须得出同一个结论 ——
 * 否则会出现「缩略图是左边那个人、载入进来的是右边那个」这种鬼事。
 * 所以这个函数只有这一份，两边都从这里取。
 */
export function pickMainPerson(people) {
  let best = null, bestKey = -Infinity;
  for (const p of people || []) {
    const n = ((p && p.body) || []).filter((q) => q && q[2] > 0).length;
    /* 一个可信关键点都没有的「人」不算人 —— 检测器偶尔会给一个框但点全在
       阈值以下，这种挑出来只会画出一张全黑的缩略图，还骗用户说「识别成功」。
       宁可返回 null，让上层按「没检出人」处理（真实原因也说得出）。 */
    if (n === 0) continue;
    const key = n * 10 + ((p && p.score) || 0);
    if (key > bestKey) { bestKey = key; best = p; }
  }
  return best;
}
