/**
 * BUCHI 图片导演台 · 姿态导出
 * ============================
 * 把当前场景导出成「后端照着画就行」的数据。
 *
 * ★ 核心设计：**2D 关键点在前端算好，后端只按坐标画线和点**。
 *   这样「所见即所得」是结构上保证的 —— 前后端不可能算出两套不一样的结果。
 *   如果让后端拿 3D 数据自己重新投影一次，只要相机模型有一点差异，
 *   界面里看到的和出图的就会错位，而且这种错位很难发现。
 *
 * ★ 另一个要点：**关键点全部取三维人偶骨骼的真实世界坐标**。
 *   骨骼的世界矩阵里已经含了人物的位置 / 朝向 / 缩放，取出来的点
 *   和你在画面上看到的人偶是同一套数，不要另起一套算法重算。
 *
 * 命名与顺序完全照 CMU OpenPose（ControlNet 用的那套）：18 个身体点 + 双手各 21 个点。
 * 后端 nodes.py 里的顺序必须和这里一字不差，改一边就得改另一边。
 */
import { project, camObj, fk, bone, v, D2R, limbK } from "./engine.mjs";
import { RIG_TO_MODEL } from "./doll/doll_view.mjs";

/* ═══════════ 1. 关键点定义（与 OpenPose 对齐） ═══════════ */

/** 身体 18 点。顺序 = COCO/OpenPose 标准，不许改。 */
export const BODY_18 = [
  "nose",                                        // 0
  "neck",                                        // 1
  "r_shoulder", "r_elbow", "r_wrist",            // 2 3 4
  "l_shoulder", "l_elbow", "l_wrist",            // 5 6 7
  "r_hip", "r_knee", "r_ankle",                  // 8 9 10
  "l_hip", "l_knee", "l_ankle",                  // 11 12 13
  "r_eye", "l_eye", "r_ear", "l_ear",            // 14 15 16 17
];

/**
 * 绘制用的 OpenPose 常量 —— **真源在 `skeleton.mjs`**，这里只是转发。
 *
 * 为什么不在本文件里直接定义：本文件 import 了 `doll/doll_view.mjs`（= three.js），
 * 而节点卡片区（`web/js/image_director.js`）跑在 ComfyUI 的普通页面上，不能碰 three.js。
 * 把常量挪到零依赖的 `skeleton.mjs` 后，卡片区也能安全地用同一套颜色画骨架缩略图。
 */
export { LIMB_18, COLOR_18, HAND_EDGE_21, HAND_COLORS } from "./skeleton.mjs";

/** 我们编辑骨架的骨名 → OpenPose 身体点。
 *  nose / eye / ear 没有对应骨，由头部骨骼的朝向推算，见 headPoints。 */
const BODY_BONE = {
  neck: "neck",
  r_shoulder: "uparm_r", l_shoulder: "uparm_l",
  r_elbow: "loarm_r", l_elbow: "loarm_l",
  r_wrist: "hand_r", l_wrist: "hand_l",
  r_hip: "thigh_r", l_hip: "thigh_l",
  r_knee: "calf_r", l_knee: "calf_l",
  r_ankle: "foot_r", l_ankle: "foot_l",
};

/** 模型骨骼里五指的前缀，实际骨名是 `index_01_l` 这样。 */
const FINGER_KEYS = ["thumb", "index", "middle", "ring", "pinky"];

export const HEAD_LEN = 0.1478;   // 头部骨骼静止长度（米），把解剖学系数换算成实际尺寸

/* ═══════════ 2. 小工具 ═══════════ */

const mapp = (m, p) => v(
  m[0] * p.x + m[3] * p.y + m[6] * p.z,
  m[1] * p.x + m[4] * p.y + m[7] * p.z,
  m[2] * p.x + m[5] * p.y + m[8] * p.z,
);
const cross = (a, b) => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const norm = (a) => { const l = Math.hypot(a.x, a.y, a.z) || 1; return v(a.x / l, a.y / l, a.z / l); };
const addv = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
const mulv = (a, k) => v(a.x * k, a.y * k, a.z * k);

/** 三维人偶某根骨的世界坐标（骨骼矩阵里已含人物位置 / 朝向 / 缩放）。
 *  传编辑骨架的名字即可，内部走 RIG_TO_MODEL —— 模型里叫 upperarm_l、spine_03 这些。 */
export function dollPoint(c, name) {
  const b = c.rig && c.rig.byName[RIG_TO_MODEL[name] || name];
  if (!b) return null;
  const e = b.matrixWorld.elements;
  return v(e[12], e[13], e[14]);
}

/** 把「编辑骨架空间」的点套上人物的位置 / 朝向 / 缩放，与骨骼世界坐标对齐 */
export function applyXf(c, p) {
  const a = c.xf.ry * D2R, s = c.xf.scale;
  return v(
    c.xf.x + (p.x * Math.cos(a) + p.z * Math.sin(a)) * s,
    c.xf.y + p.y * s,
    c.xf.z + (-p.x * Math.sin(a) + p.z * Math.cos(a)) * s,
  );
}

/** 投影到输出画幅的像素坐标；落在相机背后返回 null */
const shoot = (p, cam, W, H) => (p ? project(p, cam, W, H) : null);

/** 取一根模型骨的静止骨长（米，未缩放） */
function restLen(doll, name) {
  const i = doll && doll.boneIndex ? doll.boneIndex[name] : undefined;
  const b = i === undefined ? null : doll.bones[i];
  if (!b || !b.head || !b.tail) return 0;
  return Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);
}

/* ═══════════ 3. 头部关键点 ═══════════
 * 人偶模型没有五官骨骼，所以鼻子 / 眼睛 / 耳朵按头部骨骼的朝向和长度推算。
 * 这不是「假数据」—— 头往哪转、仰多少，推出来的五官跟着一起转，
 * 所以 ControlNet 拿到的是真实的头部朝向，只是位置是解剖学近似。
 * 系数取的是标准人体比例（相对头骨底到头顶的长度）。
 */
export function headPoints(h, L) {
  const up = h.d;
  /* ⚠️ 前方是 **+Z**。2026-10-12 用 mesh 顶点本身做了终审（probe_head2.mjs）：
   *   · head mesh 里 z 最大（+0.174）的顶点全部**居中 x=0.000**、在鼻部高度 y=1.586
   *     —— 这就是鼻尖；z 最小（−0.054）的是枕骨（对称分布在 x=±0.031）。
   *   · 旁证：脊柱生理弯曲（腰前凸 +Z / 胸后凸 −Z）、A-pose 小臂 d.z=+0.168、
   *     手指 d.z 全部为正、锁骨胸骨端 z=+0.072 在前、脚 mesh 脚尖 z=+0.20。
   *
   * 系数不是拍的，是从 mesh 顶点直接量出来的真值（相对 head 骨起点、除以骨长 L）：
   *   鼻尖 = (a=−0.11, s=0, f=1.06)   —— head 骨起点在嘴部高度，鼻子比它低、在前方很远
   *   眼窝 = (a=+0.23, s=±0.22, f=0.95) —— 比鼻尖高 4.9cm（真人眼鼻距 4.5~5.5cm ✓）
   *   耳屏 = (a=+0.25, s=±0.60, f=0.30) —— 耳廓外缘 mesh 实测 s=±0.67
   *
   * 老系数（nose a=0.48 / eye a=0.62 / ear a=0.56）把五官整体画高了 5~9cm
   * —— 全在额头以上，等于让拟合拿「额头顶」去对照片里的鼻子/眼睛，
   * 头部爬山怎么拧都差十几像素，这就是「头部识别不好」的真正主因。
   *
   * ⚠️ 自洽测试抓不到这类错：fitPhotoToDoll 的爬山也用同一个 headPoints，
   *    两边同错会互相抵消（probe_head_loop 照样全绿）。只能拿 mesh 真值或
   *    真实检测器输出对账。 */
  const fwd = norm(mapp(h.r, v(0, 0, 1)));     // 人偶面朝 +Z
  const right = norm(cross(fwd, up));          // 人物自己的右手方向（−X）
  const t = (a, f2, s) => addv(addv(addv(h.o, mulv(up, a * L)), mulv(fwd, f2 * L)), mulv(right, s * L));
  return {
    nose:  t(-0.11, 1.06, 0),
    r_eye: t(0.23, 0.95, 0.22),
    l_eye: t(0.23, 0.95, -0.22),
    r_ear: t(0.25, 0.30, 0.60),
    l_ear: t(0.25, 0.30, -0.60),
  };
}

/* ═══════════ 4. 主函数 ═══════════ */

/**
 * 取出一个人物的全部关键点，已投影成输出画幅的像素坐标。
 *
 * @param c    人物对象（要有 .rig / .pose / .height / .girth / .xf）
 * @param doll 人偶资源（取指骨静止长度用）
 * @param cam  camObj(S.cam)
 * @param W,H  输出画幅像素尺寸
 * @returns { body: [[x,y,conf]×18], hands: {l,r}, offscreen: [跑出画面的点名] }
 */
export function keypointsOf(c, doll, cam, W, H) {
  const blank = () => [0, 0, 0];
  const body = new Array(18).fill(null).map(blank);
  const offscreen = [];
  if (!c || !c.ready) return { body, hands: { l: null, r: null }, offscreen };

  /* ⚠️ limbs 必须带上：导出的关键点就是拿 fk 算关节位置再投影的，
     比例不同 → 关节位置不同 → 导出给节点的骨架图会和界面里看到的对不上。
     （照片拟合出来的人偶手臂比模型自带的长，就是这个字段在起作用。） */
  const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
  const h = bone(f, "head");
  /* 头长系数必须带上：headPoints 是用「头骨长 × 解剖系数」推五官的，
     系数不传就等于「体型调成儿童、出图的头还是成人头」。见 engine.LIMB_GROUPS.head。 */
  const head = headPoints(h, HEAD_LEN * (c.height / 175) * limbK(c.limbs, "head"));

  for (let i = 0; i < BODY_18.length; i++) {
    const name = BODY_18[i];
    let p;
    if (name in head) p = applyXf(c, head[name]);
    else if (BODY_BONE[name]) p = dollPoint(c, BODY_BONE[name]);
    if (!p) continue;
    const q = shoot(p, cam, W, H);
    if (!q) { offscreen.push(name); continue; }
    body[i] = [q.x, q.y, 1];
  }

  return {
    body,
    hands: { l: handPoints(c, doll, cam, W, H, "l"), r: handPoints(c, doll, cam, W, H, "r") },
    offscreen,
  };
}

/** 一只手 21 点：0 腕，随后五指各 4 点（近节 / 中节 / 远节 / 指尖） */
function handPoints(c, doll, cam, W, H, side) {
  const wrist = dollPoint(c, `hand_${side}`);
  if (!wrist) return null;

  const out = [];
  const q0 = shoot(wrist, cam, W, H);
  out.push(q0 ? [q0.x, q0.y, 1] : [0, 0, 0]);

  for (const fg of FINGER_KEYS) {
    const n1 = `${fg}_01_${side}`, n2 = `${fg}_02_${side}`, n3 = `${fg}_03_${side}`;
    const p1 = dollPoint(c, n1), p2 = dollPoint(c, n2), p3 = dollPoint(c, n3);

    if (!p1 || !p2 || !p3) {                       // 取不到就补 4 个空点，保持 21 个位置不乱
      for (let i = 0; i < 4; i++) out.push([0, 0, 0]);
      continue;
    }

    // 指尖：末节骨没有子骨可参照，用「上一节方向 × 末节静止骨长」推。
    // 注意别乘人物身高系数 —— 身高只驱动编辑骨架，手指骨长是模型固定的，
    // 不随身高变（跟着变的只有 xf.scale 缩放）。
    const seg = restLen(doll, n3) * c.xf.scale;
    const dir = norm(v(p3.x - p2.x, p3.y - p2.y, p3.z - p2.z));
    const tip = addv(p3, mulv(dir, seg));

    for (const p of [p1, p2, p3, tip]) {
      const q = shoot(p, cam, W, H);
      out.push(q ? [q.x, q.y, 1] : [0, 0, 0]);
    }
  }
  return out;
}

/** 一个人物的完整导出块（存进工作流的就这个） */
export function exportPerson(c, doll, cam, W, H, index) {
  const kp = keypointsOf(c, doll, cam, W, H);
  return {
    name: c.name,
    index,
    height: c.height,
    girth: c.girth,
    /* 胖瘦（2026-10-16）。节点不用它（出图是骨骼点），带上是为了导出的 JSON 自洽 ——
       导回去还能还原出同一个人偶。 */
    bulk: c.bulk,
    /* 肢体比例系数（照片拟合反解出来的）。存进场景卡片才能在重新载入时还原，
       也决定导出的骨架图用哪套比例。 */
    limbs: c.limbs || {},
    transform: { x: c.xf.x, y: c.xf.y, z: c.xf.z, ry: c.xf.ry, scale: c.xf.scale },
    /* 照片构图映射（PHOTO-FRAME，2026-11-04）：原图尺寸 / contain 变换 /
       人物框与中心（原图 + 画布两套）/ 可见范围 / 高度上限。
       只给照片路线用；三维卡片/动作卡没有这回事 → null。
       ⚠️ 它不参与出图（出图只认 body 关键点），存下来是为了重载时能对照
          「当时算出的映射」和「人偶实际落在哪」，别再拿骨点误差硬凑。 */
    photoFrame: c.photoFrame || null,
    pose: { ...c.pose },
    hand: JSON.parse(JSON.stringify(c.hand)),
    preset: c.presetName,
    body: kp.body,
    hands: kp.hands,
    offscreen: kp.offscreen,
  };
}
