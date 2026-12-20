/**
 * BUCHI 图片导演台 · 姿态引擎
 * ==========================
 * 从现有半成品 ComfyUI-Pose-Station-Buchi/web/pose_station.js 抽出（第 57–417 行），
 * 保持数学一字不改 —— 拖拽手感、预设角度、镜像规则都建立在它上面。
 *
 * 这一层不碰 DOM、不碰 WebGL，纯数据进纯数据出，方便单独验证。
 */

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/* ═══════════ 1. 向量与矩阵 ═══════════ */

export const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a, s) => v(a.x * s, a.y * s, a.z * s);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const crs = (a, b) => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a) => Math.hypot(a.x, a.y, a.z);
export const nz = (a) => { const l = len(a); return l < 1e-9 ? v() : v(a.x / l, a.y / l, a.z / l); };
const rej = (a, u) => { const d = dot(a, u); return v(a.x - u.x * d, a.y - u.y * d, a.z - u.z * d); };

function mmul(a, b) {
  const o = new Array(9);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 3; r++)
      o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
}
const mapp = (m, p) => v(
  m[0] * p.x + m[3] * p.y + m[6] * p.z,
  m[1] * p.x + m[4] * p.y + m[7] * p.z,
  m[2] * p.x + m[5] * p.y + m[8] * p.z
);
const rxa = (a) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const rya = (a) => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rza = (a) => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
/** 欧拉角 → 矩阵，R = Rz·Rx·Ry（ZXY 序） */
const eul2m = (x, y, z) => mmul(mmul(rza(z * D2R), rxa(x * D2R)), rya(y * D2R));

/* ═══════════ 2. 编辑骨架（21 骨） ═══════════
 * o = 相对父骨偏移（米）, d = 本骨静止方向, L = 骨长, w = 粗细。
 * 模型另有 30 根指骨，编辑骨架里没有 —— 手指由 hand.js 单独驱动。
 */
/*
 * ⚠️ 这里的 o / L 不是手写的近似值，而是从真实人偶资源 doll.v1.bin 派生出来的
 *    （跑 tools/derive_skeleton.mjs 重新生成）。原因见该脚本的说明：
 *    手写比例与模型差异最大 2.8 倍，会让手柄浮在离模型关节几十厘米的空中，
 *    拖拽就成了「拖假关节」。派生后编辑骨架的关节位置与模型逐根重合。
 *    d 保持 T 型朝向不变 —— 预设角度、镜像、IK 的语义都建立在它上面。
 */
export const BONES = [
  { n: "pelvis", p: null, o: [0, 0.9476, 0.0149], d: [0, 1, 0], L: 0.0536, w: 0.155 },
  { n: "spine", p: "pelvis", o: [0, 0.0536, 0], d: [0, 1, 0], L: 0.1703, w: 0.15 },
  { n: "chest", p: "spine", o: [0, 0.1703, 0], d: [0, 1, 0], L: 0.3201, w: 0.175 },
  { n: "neck", p: "chest", o: [0, 0.3201, 0], d: [0, 1, 0], L: 0.1124, w: 0.06 },
  { n: "head", p: "neck", o: [0, 0.1124, 0], d: [0, 1, 0], L: 0.1478, w: 0.1 },
  /* ── 手臂长度 = 真人尺寸（2026-10-31 用户：「人偶的比例要和真人一致」） ──
   *
   * 直量 doll.v1.bin（身高 1.75）：上臂 0.2351m = **0.134H**、前臂 0.2337m = 0.134H。
   * 真人参照（Drillis & Contini，按身高归一）：上臂（肩峰→桡骨头）**0.186H**、
   * 前臂（桡骨头→茎突）**0.146H**。也就是说这个基础网格的**上臂只有真人的 72%**、
   * 前臂 92% —— 这就是「人偶看着像小短手」的真正来源（不是观感问题，是量出来的）。
   *
   * 改成真人尺寸：上臂 0.186×1.75 = 0.3255，前臂 0.146×1.75 = 0.2555。
   * ⚠️ 子骨的 `o` 必须同步改成父骨的新 L —— 这套骨架有一条不变式：
   *    子骨头 ≡ 父骨 d × 父骨 L。只改 L 不改 o，肘就会脱离上臂轴线，
   *    IK 会解出十几厘米的误差（2026-10-11 脚掌那次踩过同一个坑）。
   * ⚠️ 网格不用改：重定向器把**模型骨的关节位置写成编辑骨架的关节位置**，
   *    所以这里的长度一改，蒙皮网格会跟着被拉长 —— 这是构造出来的等式，不是巧合。
   * 大腿/小腿**故意不动**：大腿 0.2486H 对真人 0.245H、小腿 0.225H 对 0.246H，
   *    但小腿一拉长 3.6cm，脚踝就会掉到地面以下（脚底 y=0 是硬约束），
   *    而膝→脚底整段 0.281H 对真人 0.285H 本来就对 —— 差在脚踝点，不在腿长。 */
  { n: "clav_l", p: "chest", o: [0.0274, 0.2473, 0.0449], d: [1, 0, 0], L: 0.1565, w: 0.055 },
  { n: "uparm_l", p: "clav_l", o: [0.1565, 0, 0], d: [1, 0, 0], L: 0.3255, w: 0.05 },
  { n: "loarm_l", p: "uparm_l", o: [0.3255, 0, 0], d: [1, 0, 0], L: 0.2555, w: 0.042 },
  { n: "hand_l", p: "loarm_l", o: [0.2555, 0, 0], d: [1, 0, 0], L: 0.032, w: 0.032 },
  { n: "clav_r", p: "chest", o: [-0.0274, 0.2473, 0.0449], d: [-1, 0, 0], L: 0.1565, w: 0.055 },
  { n: "uparm_r", p: "clav_r", o: [-0.1565, 0, 0], d: [-1, 0, 0], L: 0.3255, w: 0.05 },
  { n: "loarm_r", p: "uparm_r", o: [-0.3255, 0, 0], d: [-1, 0, 0], L: 0.2555, w: 0.042 },
  { n: "hand_r", p: "loarm_r", o: [-0.2555, 0, 0], d: [-1, 0, 0], L: 0.032, w: 0.032 },
  /* ── 腿（2026-10-11 修正：原来脚是反的） ──
   * 症状：所有人偶的脚都朝后，像被转了 180°。
   * 根因：重定向器把「模型骨的静止方向」转到 `d`。原来 foot/toe 写的是
   *       「脚尖朝 −z」，而模型实际脚尖朝 **+z**：
   *         foot  d=[0,0,-1]  vs 模型 [0.002,-0.473,0.881] → 夹角 151.8°（整个脚翻过去）
   *         toe   d=[0,0,-1]  vs 模型 [-0.049,0.138,0.989] → 夹角 171.6°
   *         toe   o=[0,0,-0.1427] 把脚掌骨放到了脚踝**正后方 14cm**（应为前下方 12.6cm），
   *                             连位置都错 28.6cm
   * 修法：只动 foot / toe 这四根 —— d 改成从 doll.v1.bin 量出来的真值，
   *       toe 的 o 同步改成真值（脚踝 → 脚掌）。
   *
   * ⚠️ 为什么**没有**顺手把 calf / foot 的 o 也改成模型的 A 字撇开（虽然模型真是撇的）：
   *   这套骨架里有一条隐含不变式：子骨的 o ≡ 父骨的 d × 父骨的 L（子骨头 == 父骨尾）。
   *   腿这条链原来是「竖直化」的（thigh/calf 的 d 都是 [0,-1,0]，o 也照着竖直写），
   *   自洽。一旦只把 o 换成模型的撇开值，膝就离开大腿轴线 5cm，ikSet 立刻解偏；
   *   实测 foot_l 从 0.00cm 掉到 12.98~15.73cm，髋的两个自由度被顶在限位上，
   *   连「把目标设成它自己当前的位置」都会解出 16cm 误差 —— 拖拽会明显跑偏。
   *   要两边都贴合模型，就得连 thigh/calf 的 d 也一起换成真值，那等于把
   *   「向外展 / 向前抬 / 向外旋 / 弯曲」四个自由度的基准整体转 7°~10°，
   *   66 条预设的观感都要跟着重新过一遍 —— 收益（小腿姿势更贴模型）远小于风险。
   *   所以腿的 o/d 一律保持原样，只修脚。
   *
   * 代价（已知、可接受）：脚踝仍停在骨架的竖直腿上（比模型真实脚踝偏内 ~11cm），
   *   也就是小腿到大腿是「竖直」的，不是模型那样往外撇。这是原来就有的观感，
   *   本次改动没有让它变差；脚本身的方向与脚掌位置已经和模型一致。
   * 验证：① 重定向自洽探针（同一帧当当前帧+静止帧）foot/toe 位移 0.2846m → 0.0001m，
   *         foot/toe 的 d 与模型夹角 151.8°/171.6° → 0.0°；
   *       ② verify_logic 的 [3] 两骨 IK 四个目标全部 0.00cm、零越限位；
   *       ③ check_fix 的脚朝向断言与截图通过。 */
  { n: "thigh_l", p: "pelvis", o: [0.114, -0.0249, -0.0022], d: [0, -1, 0], L: 0.4351, w: 0.078 },
  { n: "calf_l", p: "thigh_l", o: [0, -0.4351, 0], d: [0, -1, 0], L: 0.3942, w: 0.055 },
  { n: "foot_l", p: "calf_l", o: [0, -0.3942, 0], d: [0.0017, -0.473, 0.8811], L: 0.1427, w: 0.045 },
  { n: "toe_l", p: "foot_l", o: [0.0002, -0.0675, 0.1257], d: [-0.0485, 0.1375, 0.9893], L: 0.0739, w: 0.032 },
  { n: "thigh_r", p: "pelvis", o: [-0.114, -0.0249, -0.0022], d: [0, -1, 0], L: 0.4351, w: 0.078 },
  { n: "calf_r", p: "thigh_r", o: [0, -0.4351, 0], d: [0, -1, 0], L: 0.3942, w: 0.055 },
  { n: "foot_r", p: "calf_r", o: [0, -0.3942, 0], d: [-0.0017, -0.473, 0.8811], L: 0.1427, w: 0.045 },
  { n: "toe_r", p: "foot_r", o: [-0.0002, -0.0675, 0.1257], d: [0.0485, 0.1375, 0.9893], L: 0.0739, w: 0.032 },
];
export const BI = {};
BONES.forEach((b, i) => (BI[b.n] = i));

/* ═══════════ 2b. 肢体比例（2026-10-15） ═══════════
 * 问题：人偶模型的手臂只有真人的 ~77%（直量 doll.v1.bin：上臂 0.1343H vs 真人 0.186H），
 *   而照片里的人可能是大人、也可能是小孩 —— 比例本来就不该写死在人偶上。
 *   手臂一弯，肘就被逼到「伸直」才够得到照片里的腕，残差直接 150~200px。
 *
 * 做法：让 fk() 支持**分组长度系数** state.limbs，由照片拟合反解出来，
 *   拟合一次就把人偶的比例调成「照片里那个人」的比例。
 *
 * ⚠️ 为什么是**分段**（上臂 / 前臂 / 大腿 / 小腿 各自一个系数），不是「手臂一个、腿一个」：
 *   实测人偶的「上臂」只有真人的 72%，而「前臂」有 92% —— 缺得最多的就是上臂。
 *   用一个系数缩放整条手臂时，为了够到照片的肘必须把 k 提到 1.4，
 *   前臂就被顺带拉长到 1.4×（真人只要 1.09×），腕一 IK，肘又被推偏了。
 *   见 pose_fit.mjs 里 _fit_len 的对照数据：均匀放大后左肘好了、右肘反而爆炸。
 *   所以按「肩→肘 / 肘→腕 / 髋→膝 / 膝→踝」四段分别估，每段各自对齐照片。
 *
 * 为什么不动躯干、不插手/脚：
 *   · 躯干同时是 metersPerPx（米/像素）的标尺 —— 缩放它会让「照片里的 1 米」自相矛盾。
 *   · 手 / 脚不参与：它们只跟着链移动，自身不变形（脚掌长度和腿长本来就不成比例）。
 *   · 左右分开命名，但拟合默认把左右估出来的值**取平均**再同步写入。
 *
 * ⚠️ 这是**唯一的实现点**：ikSet / bestMidOnCircle / solve2 的 l1/l2 全都是
 *    从 fk(state) 现取骨长（`len(sub(B, A))`），所以这里改完，IK、拟合、拖拽、
 *    缩略图全部自动适配，不用动第二处。
 */
export const LIMB_GROUPS = {
  uparm_l: "aUpL", loarm_l: "aLoL",
  uparm_r: "aUpR", loarm_r: "aLoR",
  thigh_l: "lUpL", calf_l: "lLoL",
  thigh_r: "lUpR", calf_r: "lLoR",
  /* 头长（2026-10-15）。单独一组、也单独给范围（见下面 LIMB_RANGE）。
     它是「头身比」唯一的抓手：真人的头 ≈ 0.13H，人偶只有 0.0845H，
     小孩更极端（1/6~1/4）。只缩四肢做出来的「儿童」是小大人，头不放大一眼假。
     ⚠️ 与四肢不同：head 是叶骨，没有下游骨要跟着挪，所以它**只改骨骼与出图关键点**
     （pose_export 用同一个 limbK 算 nose/eyes/ears），人偶 mesh 的头不会跟着变大。 */
  head: "head",
};
export const LIMB_KEYS = ["aUpL", "aLoL", "aUpR", "aLoR", "lUpL", "lLoL", "lUpR", "lLoR", "head"];
export const LIMB_DEFAULT = {
  aUpL: 1, aLoL: 1, aUpR: 1, aLoR: 1, lUpL: 1, lLoL: 1, lUpR: 1, lLoR: 1, head: 1,
};
/** 合法性夹取：不许把人偶压成侏儒，也不许拉成怪物（照片检测出错的兜底） */
export const LIMB_MIN = 0.75;
export const LIMB_MAX = 1.5;
/* 头长单独给范围：幼儿的头身比（1/4）是成人（1/8）的两倍，用 1.5 封顶不够。
 * 2026-10-17 上限 1.7 → 2.6：人偶头只有 0.0845H（真人 0.13H），而**身高缩小时头会
 * 跟着缩**（height 是整体缩放），所以做「儿童」要 1.97 才够 1/6、「幼儿」要 2.5 才够 1/4.7。
 * 1.7 封顶的结果是儿童最多 1/7 —— 那就是「缩小的大人」，用户说「有点搞笑」。 */
export const LIMB_RANGE = { head: [0.75, 3.0] };
const rangeOf = (k) => LIMB_RANGE[k] || [LIMB_MIN, LIMB_MAX];
export const clampLimbs = (s) => {
  const out = { ...LIMB_DEFAULT };
  if (!s) return out;
  for (const k of LIMB_KEYS) {
    const v = Number(s[k]);
    if (Number.isFinite(v)) { const r = rangeOf(k); out[k] = Math.min(r[1], Math.max(r[0], v)); }
  }
  return out;
};
/** 取某个骨名 / 组名的长度系数（缺省 1）。
 *  fk 与 pose_export 共用这一个函数，保证「界面里的人偶」和「出图的骨骼点」同源 ——
 *  头部关键点是拿系数另算的，两边一旦分家，出图的头就和编辑器里的对不上。 */
export function limbK(limbs, nameOrGroup) {
  if (!limbs) return 1;
  const g = LIMB_GROUPS[nameOrGroup] || nameOrGroup;
  const v = Number(limbs[g]);
  return Number.isFinite(v) && v > 0 ? v : 1;
}
/** 归一化（把「未设置」当 1），并去掉恰好等于 1 的项 —— 存盘时省字节也更好比对 */
export const normLimbs = (s) => {
  const c = clampLimbs(s);
  const out = {};
  for (const k of LIMB_KEYS) {
    const v = Math.round(c[k] * 10000) / 10000;
    if (Math.abs(v - 1) > 1e-4) out[k] = v;
  }
  return out;
};
export const limbsSymmetric = (s) => {
  const c = clampLimbs(s);
  return Math.abs(c.aUpL - c.aUpR) < 1e-4 && Math.abs(c.aLoL - c.aLoR) < 1e-4 &&
    Math.abs(c.lUpL - c.lUpR) < 1e-4 && Math.abs(c.lLoL - c.lLoR) < 1e-4;
};

/* ═══════════ 3. 自由度（38 项 / 界面按部位分组） ═══════════
 * sign 的来历：人偶面朝 -z，每项的 sign 按「旋转矩阵作用于骨骼静止方向后的实际结果」
 * 推出。滑条正值 = 该项标签所述方向的正向运动。
 */
export const DOF = [
  { k: "bodyX", l: "前后倾", g: "身体", b: "pelvis", a: "x", min: -125, max: 125 },
  { k: "bodyY", l: "左右转", g: "身体", b: "pelvis", a: "y", min: -90, max: 90 },
  { k: "bodyZ", l: "左右侧倾", g: "身体", b: "pelvis", a: "z", min: -90, max: 90 },
  { k: "spineX", l: "前后弯", g: "躯干", b: "spine", a: "x", min: -40, max: 60 },
  { k: "spineY", l: "左右扭", g: "躯干", b: "spine", a: "y", min: -45, max: 45 },
  { k: "spineZ", l: "左右侧弯", g: "躯干", b: "spine", a: "z", min: -40, max: 40 },
  { k: "chestX", l: "前后俯", g: "躯干", b: "chest", a: "x", min: -30, max: 45 },
  { k: "chestY", l: "左右扭", g: "躯干", b: "chest", a: "y", min: -45, max: 45 },
  { k: "chestZ", l: "左右侧倾", g: "躯干", b: "chest", a: "z", min: -30, max: 30 },
  { k: "headX", l: "低头抬头", g: "头颈", b: "head", a: "x", min: -75, max: 75 },
  { k: "headY", l: "左右转", g: "头颈", b: "head", a: "y", min: -90, max: 90 },
  { k: "headZ", l: "左右歪头", g: "头颈", b: "head", a: "z", min: -65, max: 65 },
  /* ── 左臂 ──
   * ⚠️ 2026-10-12 修：lShF / lShT 的 sign 与语义标签相反（实测，见下）。
   *   uparm_l 静止方向 d=[+1,0,0]（左臂朝 +X），人偶面朝 +Z。
   *   eul2m 的 y 分量实际是 Ry(−val)，所以 Ry(−val)·[1,0,0] = [cos val, 0, sin val]
   *   → val>0 手朝前。而 val = pose × sign，要「滑条正值 = 向前送」就得 sign=+1。
   *   原来写 sign=−1，正值全变成向后 —— 直拳 / 持枪 / 施法这类明确向前的动作
   *   手整个飞到身后（实测 z 分量 −0.91）。lShT 同理（向内转 = 朝 −X）。
   *   rShF / rHipF 与左侧互为镜像，一并修正。 */
  { k: "lShA", l: "向外抬", g: "左臂", b: "uparm_l", a: "z", sign: -1, min: -110, max: 110 },
  { k: "lShF", l: "向前送", g: "左臂", b: "uparm_l", a: "y", sign: 1, min: -120, max: 180 },
  { k: "lShT", l: "向内转", g: "左臂", b: "uparm_l", a: "x", sign: 1, min: -90, max: 90 },
  { k: "lElb", l: "弯曲", g: "左臂", b: "loarm_l", a: "y", sign: 1, min: 0, max: 150 },
  { k: "lWrB", l: "上下弯", g: "左臂", b: "hand_l", a: "z", sign: -1, min: -60, max: 60 },
  { k: "lWrT", l: "左右转", g: "左臂", b: "hand_l", a: "x", min: -150, max: 150 },
  /* ── 掌向（2026-11-01 新增，为「掌心贴体」而加） ──
   * 原来腕只有两个自由度：`WrB` 绕局部 z（上下弯）、`WrT` 绕局部 x。
   * 而 hand 骨的静止方向就是局部 x 轴 —— 绕 x 旋转**不改骨指向**，只是让掌心
   * 自转（旋前/旋后）。也就是说：腕能弯、能转掌心，**不能左右摆**，手掌只能
   * 停在前臂延长线画出的那条弧上。
   * 后果就是「手扶腰/捧脸」这类姿势：位置算对了，掌心却常常朝着体侧，
   * 或者手背抵着身体、掌心朝外。补上绕局部 y 的摆动后，腕有三个自由度，
   * 任意掌向都表达得出来（`eul2m = Rz·Rx·Ry`，三轴齐备才完备）。 */
  { k: "lWrY", l: "左右摆", g: "左臂", b: "hand_l", a: "y", min: -28, max: 28 },
  /* ── 小臂旋前 / 旋后（2026-11-10 新增，`noEuler`） ──
   * 真人靠桡尺关节让**前臂自己转**，人偶的 loarm 只有弯曲一个自由度，于是所有
   * 「掌心朝向」的扭转全压到腕上。实测 233 张：撞 WrT=±150 上限的手 199 只，
   * 左手掌向误差中位 32.7°、p90 62.2°（右手 10.4°）—— 手腕拧不到 150° 以上，
   * 掌向就被钳成一个"手指横着戳出去"的坏解。
   *
   * ⚠️ **不能用 `a: "x"` 挂在 loarm 上当欧拉项**：engine 的 eul2m 是 Rz·Rx·Ry，
   *    x 项在**肘弯之前**生效（实测 lElb=90 时 pro=90 会把腕挪走 25cm、指向翻 90°）。
   *    真正的旋前是「前臂不动、手绕前臂轴自转」，只能在 fk 里对**手骨世界旋转做前乘**，
   *    见 fk() 里的 `PRO_KEY` 段。所以这里只作为界面/序列化的元数据，`noEuler: true`
   *    让 fk 的欧拉聚合跳过它。 */
  { k: "lPro", l: "小臂旋前", g: "左臂", b: "hand_l", a: "x", min: -180, max: 180, noEuler: true },
  { k: "rShA", l: "向外抬", g: "右臂", b: "uparm_r", a: "z", min: -110, max: 110 },
  { k: "rShF", l: "向前送", g: "右臂", b: "uparm_r", a: "y", sign: -1, min: -120, max: 180 },
  { k: "rShT", l: "向内转", g: "右臂", b: "uparm_r", a: "x", sign: 1, min: -90, max: 90 },
  { k: "rElb", l: "弯曲", g: "右臂", b: "loarm_r", a: "y", sign: -1, min: 0, max: 150 },
  { k: "rWrB", l: "上下弯", g: "右臂", b: "hand_r", a: "z", min: -60, max: 60 },
  { k: "rWrT", l: "左右转", g: "右臂", b: "hand_r", a: "x", sign: -1, min: -150, max: 150 },
  { k: "rWrY", l: "左右摆", g: "右臂", b: "hand_r", a: "y", sign: -1, min: -28, max: 28 },
  { k: "rPro", l: "小臂旋前", g: "右臂", b: "hand_r", a: "x", sign: -1, min: -180, max: 180, noEuler: true },
  { k: "lHipA", l: "向外展", g: "左腿", b: "thigh_l", a: "z", sign: -1, min: -60, max: 80 },
  /* lHipF：sign −1 → +1（2026-10-12）。thigh_l d=[0,−1,0]，绕 X 的 val>0 时
   * Rx(val)·[0,−1,0] = [0,−cos val, −sin val]，z=−sin val<0 = 朝后。
   * 原来 sign=−1 让「滑条正值」对应 val<0 → 手/脚朝前，
   * 于是 presets 里所有「向前抬」的正值（蹲姿 96、坐姿 88、正踢腿 92……）
   * 全拧成向后 —— 蹲姿变成趴地、坐姿变成后仰。 */
  { k: "lHipF", l: "向前抬", g: "左腿", b: "thigh_l", a: "x", sign: 1, min: -100, max: 150 },
  { k: "lHipT", l: "向外旋", g: "左腿", b: "thigh_l", a: "y", sign: -1, min: -90, max: 90 },
  /* ── 下段骨（膝 / 肘）的 sign = −1 —— 让「滑条正值 = 正常屈曲」 ──
   *
   * ⚠️ 2026-10-12 定位到根因（用户第三次报「姿势不符合正常人类」，这次是坐姿）：
   *   实测（probe_bend_dir.mjs）四个下段骨的正值全朝**反**方向弯：
   *     lKne/rKne = +60 → 踝落到膝的 **+Z**（前）侧 = 膝过伸；−60 才是脚跟向后踢 ✓
   *     lElb/rElb = +60 → 腕落到肘的 **−Z**（后）侧 = 反关节；−60 才是前臂往前翘 ✓
   *   髋前抬 88 之后 lKne=+86 小腿朝**前上**（坐在空中、小腿翻上天），
   *   −86 才是标准坐姿（小腿垂直朝下）。截图里那个「折成一团」的坐姿就是这么来的。
   *
   *   为什么之前不敢翻：engine 的 sweep 注释里记着「翻 sign 会让 IK 全线崩」。
   *   真正的原因不是 sign，而是**没连 min/max 一起想清楚**：
   *     IK 写回 `pose = th / sign`，而判越界用的是 `val = th / sign` 同一个量；
   *     fk 里 `val = pose × sign ≡ th` —— 也就是说 sign 只改**存下来的数**、
   *     不改 fk 实算出的几何。于是 sign 一翻，「合法区间」就从 `th ∈ [0,150]`
   *     变成 `th ∈ [−150,0]`，而**解剖学正确的那个解恰好落在哪一侧**也跟着翻。
   *     原来 sign=+1 时正确的屈膝对应 `th = −60`，落进 [0,150] 之外 →
   *     被 pen 判越界丢掉，IK 只好选 +60 那条「膝过伸」的解（它反而在范围内）。
   *     **这才是「人偶姿势不像人」的机制**：不是解不出来，是正确解被限位排除了。
   *   现在 sign=−1、区间仍是 [0,150]：正确屈曲对应 `th = −60` → `pose = +60` ∈ 区间 ✓。
   *   滑条语义没变（正值 = 弯曲），presets 里那些 95 / 86 的正值一次都不用改。 */
  { k: "lKne", l: "弯曲", g: "左腿", b: "calf_l", a: "x", sign: -1, min: 0, max: 150 },
  { k: "lAnk", l: "勾绷", g: "左腿", b: "foot_l", a: "x", min: -50, max: 50 },
  { k: "lToe", l: "弯曲", g: "左腿", b: "toe_l", a: "x", min: 0, max: 60 },
  { k: "rHipA", l: "向外展", g: "右腿", b: "thigh_r", a: "z", sign: 1, min: -60, max: 80 },
  { k: "rHipF", l: "向前抬", g: "右腿", b: "thigh_r", a: "x", sign: 1, min: -100, max: 150 },
  { k: "rHipT", l: "向外旋", g: "右腿", b: "thigh_r", a: "y", sign: 1, min: -90, max: 90 },
  { k: "rKne", l: "弯曲", g: "右腿", b: "calf_r", a: "x", sign: -1, min: 0, max: 150 },
  { k: "rAnk", l: "勾绷", g: "右腿", b: "foot_r", a: "x", min: -50, max: 50 },
  { k: "rToe", l: "弯曲", g: "右腿", b: "toe_r", a: "x", min: 0, max: 60 },
];
export const DK = {};
DOF.forEach((d) => (DK[d.k] = d));
export const ZERO = {};
DOF.forEach((d) => (ZERO[d.k] = 0));
export const STAND = { lShA: -72, rShA: -72, lElb: 8, rElb: 8 };
export const DOF_GROUPS = Array.from(new Set(DOF.map((d) => d.g)));

/** 拖拽链：chain 是 4 根骨 [根, 上肢, 下肢, 末端] */
export const CHAINS = {
  hand_l: {
    tip: "hand_l", label: "左臂", tipLabel: "左手",
    chain: ["clav_l", "uparm_l", "loarm_l", "hand_l"],
    parts: [["肩", ["lShA", "lShF", "lShT"]], ["肘", ["lElb"]], ["腕", ["lWrB", "lWrT", "lWrY"]]],
    bones: ["clav_l", "uparm_l", "loarm_l", "hand_l"],
  },
  hand_r: {
    tip: "hand_r", label: "右臂", tipLabel: "右手",
    chain: ["clav_r", "uparm_r", "loarm_r", "hand_r"],
    parts: [["肩", ["rShA", "rShF", "rShT"]], ["肘", ["rElb"]], ["腕", ["rWrB", "rWrT", "rWrY"]]],
    bones: ["clav_r", "uparm_r", "loarm_r", "hand_r"],
  },
  foot_l: {
    tip: "foot_l", label: "左腿", tipLabel: "左脚",
    chain: ["pelvis", "thigh_l", "calf_l", "foot_l"],
    parts: [["髋", ["lHipA", "lHipF", "lHipT"]], ["膝", ["lKne"]], ["踝", ["lAnk", "lToe"]]],
    bones: ["pelvis", "thigh_l", "calf_l", "foot_l"],
  },
  foot_r: {
    tip: "foot_r", label: "右腿", tipLabel: "右脚",
    chain: ["pelvis", "thigh_r", "calf_r", "foot_r"],
    parts: [["髋", ["rHipA", "rHipF", "rHipT"]], ["膝", ["rKne"]], ["踝", ["rAnk", "rToe"]]],
    bones: ["pelvis", "thigh_r", "calf_r", "foot_r"],
  },
};

/** 可点选的关节。每项 = 人偶上一个手柄 + 一组它控制的自由度。 */
export const JOINTS = [
  { id: "head", n: "头部", bone: "head", dofs: ["headX", "headY", "headZ"], grp: "头颈" },
  { id: "chest", n: "胸腔", bone: "chest", dofs: ["chestX", "chestY", "chestZ", "spineX", "spineY", "spineZ"], grp: "躯干" },
  { id: "pelvis", n: "骨盆", bone: "pelvis", dofs: ["bodyX", "bodyY", "bodyZ"], grp: "身体" },
  // 手柄必须画在「这个关节真正绕它转的那一点」上。
  // 肩的旋转自由度在 uparm_l 上，所以手柄挂 uparm_l（它的原点就是肩关节）；
  // 肘挂 loarm_l、腕挂 hand_l，以此类推。腿那边 thigh/calf/foot 的原点
  // 本来就是髋/膝/踝，所以腿的表看起来「短一截」是对的。
  { id: "lclav", n: "左肩", bone: "uparm_l", dofs: ["lShA", "lShF", "lShT"], grp: "左臂" },
  { id: "lelbow", n: "左肘", bone: "loarm_l", dofs: ["lElb"], grp: "左臂" },
  { id: "lwrist", n: "左腕", bone: "hand_l", dofs: ["lWrB", "lWrT", "lWrY"], grp: "左臂" },
  { id: "rclav", n: "右肩", bone: "uparm_r", dofs: ["rShA", "rShF", "rShT"], grp: "右臂" },
  { id: "relbow", n: "右肘", bone: "loarm_r", dofs: ["rElb"], grp: "右臂" },
  { id: "rwrist", n: "右腕", bone: "hand_r", dofs: ["rWrB", "rWrT", "rWrY"], grp: "右臂" },
  { id: "lhip", n: "左髋", bone: "thigh_l", dofs: ["lHipA", "lHipF", "lHipT"], grp: "左腿" },
  { id: "lknee", n: "左膝", bone: "calf_l", dofs: ["lKne"], grp: "左腿" },
  { id: "lankle", n: "左踝", bone: "foot_l", dofs: ["lAnk", "lToe"], grp: "左腿" },
  { id: "rhip", n: "右髋", bone: "thigh_r", dofs: ["rHipA", "rHipF", "rHipT"], grp: "右腿" },
  { id: "rknee", n: "右膝", bone: "calf_r", dofs: ["rKne"], grp: "右腿" },
  { id: "rankle", n: "右踝", bone: "foot_r", dofs: ["rAnk", "rToe"], grp: "右腿" },
];
export const JOINT_BY_ID = {};
JOINTS.forEach((j) => (JOINT_BY_ID[j.id] = j));

/* ═══════════ 4. 引擎 ═══════════ */

/** 正向运动学。state = { pose, height, girth, limbs } */
export function fk(state) {
  /* WP3 头颈平移（2026-11-07 · 第 27 轮 A2 授权）：`state.boneOff` 为 `{骨名:[dx,dy,dz]}`，
     单位米、世界系。**缺省为 null → 连分支都不进**，与改动前逐位一致。
     只认显式写进去的骨；子骨 o 由父骨 o 累加而来，所以给 neck 加偏移会连带 head 整棵子树，
     再给 head 加一份就只影响头 —— 这正是 D1/D2 的语义（D1 挪颈，D2 再挪头）。 */
  const BOF = (state && state.boneOff) || null;
  const e = {};
  for (const d of DOF) {
    /* `noEuler` 的项不进欧拉聚合（小臂旋前不是欧拉项，见 DOF 表里的说明）。
       缺省无此字段 → 与改动前逐位一致。 */
    if (d.noEuler) continue;
    const val = (state.pose[d.k] || 0) * (d.sign ?? 1);
    const t = e[d.b] || { x: 0, y: 0, z: 0 };
    t[d.a] += val;
    e[d.b] = t;
  }
  const sc = state.height / 175;
  /* 肢体比例系数（缺省 1 = 原模型比例）。见上方 LIMB_GROUPS 的说明。 */
  const ls = state.limbs;
  const kOf = (n) => limbK(ls, n);
  const out = [];
  for (let i = 0; i < BONES.length; i++) {
    const b = BONES[i];
    const ee = e[b.n] || { x: 0, y: 0, z: 0 };
    const lr = eul2m(ee.x, ee.y, ee.z);
    let o, pr;
    if (!b.p) {
      o = v(b.o[0] * sc, b.o[1] * sc, b.o[2] * sc);
      pr = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    } else {
      const pb = out[BI[b.p]];
      const pdef = BONES[BI[b.p]];
      const pdir = v(pdef.d[0], pdef.d[1], pdef.d[2]);   // 父骨静止方向（= 子骨 o 所在的局部系里，
                                                          //   父骨自己指的那个方向；见下方说明）
      const raw = v(b.o[0] * sc, b.o[1] * sc, b.o[2] * sc);
      /* 子骨偏移里「沿父骨方向」的那一段，要跟着父骨的比例一起缩放 ——
       * 否则父骨拉长了，子骨的起点还停在老位置，关节就脱开了。
       * 垂直分量（肩宽、髋宽这类横向偏移）不动。
       * 例：loarm.o=[0.2351,0,0]、uparm.d=[1,0,0] → 整段都沿父骨，全缩放 ✓
       *     clav.o=[0.0274,0.2473,0.0449]、chest.d=[0,1,0] → 只缩放 y 的 0.2473 ✓
       * 关键：b.o 是在**父骨的局部系**里给的，而 pb.r 正是「父骨局部系 → 世界」的旋转，
       * 所以投影用的必须是父骨的**静止**方向 BONES[p].d，不是 pb.d（那是世界系里的方向）。 */
      const kp = kOf(b.p);
      const along = kp === 1 ? 0 : dot(raw, pdir);
      const off = along ? add(raw, mul(pdir, along * (kp - 1))) : raw;
      o = add(pb.o, mapp(pb.r, off));
      pr = pb.r;
    }
    if (BOF) {
      const bo = BOF[b.n];
      if (bo) o = add(o, v(bo[0] || 0, bo[1] || 0, bo[2] || 0));
    }
    const r0 = mmul(pr, lr);
    /* ── 小臂旋前（pronation）：绕**前臂自身轴**转手骨 ──
     * 只对手骨生效，且是**世界旋转的前乘**：手骨原点（腕）在前臂轴上，
     * 所以转动不改变任何骨的位置与骨指向的父级关系，只让手掌绕轴自转 ——
     * 这正是真人旋前/旋后的运动学。子骨（五指）跟着走，因为它们的 pr 取的是这里。
     * 缺省 `pose[PRO_KEY]` 为 0 → 跳过，**与改动前逐位一致**。 */
    const PRO_KEY = b.n === "hand_l" ? "lPro" : b.n === "hand_r" ? "rPro" : null;
    let r = r0;
    if (PRO_KEY && state.pose && state.pose[PRO_KEY]) {
      const ax = out[BI[b.p]].d;   /* 前臂（loarm）的世界指向 */
      /* sign 让「滑条正值」在左右两侧是同一个解剖方向（右臂前臂轴朝 −x）。 */
      const pv = state.pose[PRO_KEY] * ((DK[PRO_KEY] && DK[PRO_KEY].sign) ?? 1);
      r = mmul(rotAxis({ x: ax.x, y: ax.y, z: ax.z }, pv * D2R), r0);
    }
    const dir = nz(mapp(r, v(b.d[0], b.d[1], b.d[2])));
    out.push({
      n: b.n, o, d: dir, r,
      e: add(o, mul(dir, (b.L || 0) * sc * kOf(b.n))),
      w: b.w * sc * (state.girth * 0.4 + 0.8),
    });
  }
  return out;
}
export const bone = (f, n) => f[BI[n]];
/** 骨长守恒（米，已按身高缩放） */
export const boneLen = (f, n) => len(sub(bone(f, n).e, bone(f, n).o));

/**
 * 人偶的「前方」单位向量（世界系）。
 * = 躯干朝上 × （左肩 → 右肩）。静止姿势下 = +z
 * （人偶面朝 +z：脚掌 d=[0,-0.473,0.881] 朝 +z，clav_l/uparm_l 在 +x —— 两处一致）。
 * 用来判断膝是不是朝前弯。
 */
export function forwardOf(state) {
  const f = fk(state);
  return nz(crs(
    nz(sub(bone(f, "spine").e, bone(f, "spine").o)),
    sub(bone(f, "uparm_r").o, bone(f, "uparm_l").o),
  ));
}

/** 四组两骨链：[链名, 上段骨, 下段骨, 末端骨, 是否臂] */
export const IK_CHAINS = {
  hand_l: ["uparm_l", "loarm_l", "hand_l"],
  hand_r: ["uparm_r", "loarm_r", "hand_r"],
  foot_l: ["thigh_l", "calf_l", "foot_l"],
  foot_r: ["thigh_r", "calf_r", "foot_r"],
};

/**
 * 中间关节（肘/膝）**只能落在**「以 root→末端 为轴、半径 h 的圆」上 ——
 * 沿轴分量 along = (l1²−l2²+d²)/2d 只由骨长和目标距离定死，**与怎么弯无关**。
 * 所以「肘/膝该放哪」本质是**圆周上的一个角度**，一维问题。
 *
 * ⚠️ 为什么不能只取「离目标三维最近的点」：
 *   照片拟合的目标是**二维投影残差**。透视下圆上各点深度不同，三维最近点
 *   和二维最近点能差 90° 以上（实测 det_002 右腿：三维最近点投影残差 53.8px，
 *   二维最优只要 2.2px —— 用户看到的「人偶和姿势不匹配」就是这个）。
 *   所以这里把打分权交给调用方（pose_fit 传「投影到照片的像素距离」）。
 *
 * @param score (midWorldLocalPoint) => number|null  越小越好；返回 null 表示该点不可用
 * @return {{pos: object, t: number, s: number}|null}
 *
 * ⚠️ 这里**不**做「膝朝前」这类几何过滤。曾经有过一道（dot(radial, 人偶前方) < 0 就跳过），
 *    它把「提膝」误判成「膝朝后」——提膝时 radial 的 y 分量很大、z 略负，那一判据会错杀。
 *    正确的判据在 ikSet 内部（屈曲角必须在 [0,150]），而调用方按「真解一遍的结果」打分时，
 *    反侧的解自然会因为顶限位、踝够不到而分数变差，不用另加规则。
 */
export function bestMidOnCircle(state, chainKey, tgt, score, stepDeg = 1) {
  const J = IK_CHAINS[chainKey];
  if (!J) return null;
  const [j0, j1, j2] = J;
  const f = fk(state);
  const A = bone(f, j0).o, B = bone(f, j1).o, C = bone(f, j2).o;
  const l1 = len(sub(B, A)), l2 = len(sub(C, B));
  if (l1 < 1e-6 || l2 < 1e-6) return null;
  const dd = sub(tgt, A);
  const d = clamp(len(dd), Math.abs(l1 - l2) + 0.004, l1 + l2 - 0.004);
  const dir = len(dd) < 1e-6 ? v(0, 1, 0) : nz(dd);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const ctr = add(A, mul(dir, along));
  const ref = Math.abs(dir.x) < 0.9 ? v(1, 0, 0) : v(0, 1, 0);
  const u = nz(rej(ref, dir));
  const w = nz(crs(dir, u));

  let best = null;
  for (let t = 0; t < 360; t += stepDeg) {
    const a = t * D2R;
    const K = add(ctr, add(mul(u, h * Math.cos(a)), mul(w, h * Math.sin(a))));
    const s = score(K);
    if (s == null) continue;
    if (!best || s < best.s) best = { s, pos: K, t };
  }
  return best;
}


/** 余弦定理两骨 IK，骨长严格守恒 */
export function solve2(root, tgt, l1, l2, pole) {
  const dd = sub(tgt, root);
  let d = len(dd);
  d = clamp(d, Math.abs(l1 - l2) + 0.004, l1 + l2 - 0.004);
  const dir = len(dd) < 1e-6 ? v(0, 1, 0) : nz(dd);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  let b = pole || v(0, -1, 0);
  b = rej(b, dir);
  if (len(b) < 1e-6) b = rej(v(1, 0, 0), dir);
  b = nz(b);
  return {
    mid: v(root.x + dir.x * along + b.x * h, root.y + dir.y * along + b.y * h, root.z + dir.z * along + b.z * h),
    end: v(root.x + dir.x * d, root.y + dir.y * d, root.z + dir.z * d),
  };
}

/** 两个方向之间的有符号摆角（度） */
export function swing(from, to, ax) {
  if (len(from) < 1e-9 || len(to) < 1e-9) return 0;
  const f2 = nz(from), t2 = nz(to);
  const av = ax === "x" ? v(1, 0, 0) : ax === "y" ? v(0, 1, 0) : v(0, 0, 1);
  return Math.atan2(dot(crs(f2, t2), av), clamp(dot(f2, t2), -1, 1)) * R2D;
}

/**
 * 把末端（腕 / 踝）拖到目标位置。
 *
 * 为什么不沿用旧插件的写法：
 *   旧实现用 `swing(方向A, 方向B, 世界轴)` 求「绕世界固定轴的有符号角」再累加到 pose 上。
 *   但 fk() 里欧拉角是 ZXY 顺序、且 rza/rya 的符号约定与标准旋转相反，
 *   "世界固定轴上的角"和"该自由度实际要转多少"并不是同一个量 ——
 *   实测拖拽会解偏（部分肢体甚至反向），所以这里改成数学上能对齐的正解：
 *
 *     1. 用「最小旋转」把骨头的当前方向转到目标方向（世界空间）
 *     2. 换算回该骨的局部旋转，再分解成 ZXY 欧拉角（与 eul2m 同一套约定）
 *     3. 只取这个自由度负责的那个分量，写回 pose（除以 sign 换成界面角度）
 *
 * 这样"骨方向 = 目标方向"是构造出来的，不靠符号猜测。
 */
const IK_JOINTS = {
  hand_l: ["uparm_l", "loarm_l", "hand_l", "l"],
  hand_r: ["uparm_r", "loarm_r", "hand_r", "r"],
  foot_l: ["thigh_l", "calf_l", "foot_l", "l"],
  foot_r: ["thigh_r", "calf_r", "foot_r", "r"],
};

const MAT3_I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** 3×3 转置（正交旋转矩阵的逆） */
const mtrans = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/* ── 3×3 工具（列主序，与 mapp / mmul 同一约定） ── */

/** 绕单位轴 k 转 t 弧度 */
function rotAxis(k, t) {
  const c = Math.cos(t), s = Math.sin(t), o = 1 - c;
  const { x, y, z } = k;
  return [
    c + x * x * o, y * x * o + z * s, z * x * o - y * s,
    x * y * o - z * s, c + y * y * o, z * y * o + x * s,
    x * z * o + y * s, y * z * o - x * s, c + z * z * o,
  ];
}

/** 把向量 a 转到向量 b 的最小旋转 */
function rotFromTo(a, b) {
  const u = nz(a), w = nz(b);
  const d = clamp(dot(u, w), -1, 1);
  if (d > 1 - 1e-12) return MAT3_I.slice();
  if (d < -1 + 1e-12) {
    const ref = Math.abs(u.x) < 0.9 ? v(1, 0, 0) : v(0, 1, 0);
    return rotAxis(nz(crs(u, ref)), Math.PI);
  }
  return rotAxis(nz(crs(u, w)), Math.acos(d));
}

/**
 * ZXY 欧拉分解（度）——eul2m 的逆。
 *
 * ⚠️ 这三个符号不是照抄教科书公式能得到的：eul2m 里的 rxa / rya / rza 相对
 * 标准旋转都取了反（定义就是这样），所以它实际等于 Rz_std(−z)·Rx_std(−x)·Ry_std(−y)。
 * 按标准 ZXY 公式写会得到 (x,y,z) 全取反的结果 —— 实测往返误差 2.0（矩阵每一格都错），
 * 而且症状很误导：姿态整体翻转 180°，看起来像 IK 解错了。
 * 这几个符号是把 8 种组合全跑一遍、用「往返矩阵差 < 1e-9」选出来的（见 tools/ 的历史调试）。
 */
function zxyOf(m) {
  return {
    x: -Math.asin(clamp(m[5], -1, 1)) * R2D,
    y: Math.atan2(m[2], m[8]) * R2D,
    z: Math.atan2(m[3], m[4]) * R2D,
  };
}

/**
 * 把末端（腕 / 踝）拖到目标位置。
 *
 * ── 为什么是「解析构造」而不是「搜索」 ──
 * 之前试过 CCD：轮流对每个自由度做三分搜索、最大化「骨指向 · 目标方向」。
 * 能跑，但在自由度耦合时会卡在局部最优 —— 全量 160 个用例里有 48 个解偏，
 * 最差 36 cm，而且加起点、加迭代轮数都救不回来（不是收敛慢，是找错了地方）。
 *
 * 两骨链其实有闭式解，只是有两个约束要一起满足：
 *   ① 上段骨的**方向** = 肩/髋 → 肘/膝 的方向
 *   ② 上段骨的**扭转（roll）**决定了小臂/小腿能扫到的平面（它们只有一个自由度，
 *      绕的是上段骨的局部轴之一），所以 roll 不能随便取
 * 把这两个约束解出来，上段骨的世界旋转就被唯一确定了；小臂/小腿的角度再一步解析求出。
 * 没有搜索、没有局部最优、没有调参。
 *
 * 剩下的唯一自由度是 ②里的「肘/膝朝哪一边弯」—— 那是两骨 IK 固有的 pole 歧义，
 * 默认靠几个方向做起点、取第一支收敛的（保证拖拽连续）；拟合照片时则由调用方
 * 通过 `midTgt`（识别到的肘/膝在三维里的位置）指定，见下面 pole 选择的注释。
 *
 * @param {string} [midTgt] 可选：中间关节（肘/膝）要落到的位置（人偶局部系）。
 *                         传了它，pole 就按「肘/膝谁更贴目标」选 —— 照片拟合必须传，
 *                         否则肘/膝会摆到照片里相反的一侧。
 */
export function ikSet(state, chainKey, tgt, f0, midTgt, only) {
  const J = IK_JOINTS[chainKey];
  if (!J) return;
  const [j0, j1, j2] = J;
  const arm = j0.startsWith("uparm");
  const b0 = BONES[BI[j0]], b1 = BONES[BI[j1]];
  const d0 = nz(v(b0.d[0], b0.d[1], b0.d[2]));   // 上段骨的局部静止方向
  const d1 = nz(v(b1.d[0], b1.d[1], b1.d[2]));   // 下段骨（只有一根旋转轴）
  const dofs0 = DOF.filter((d) => d.b === j0);
  const dofs1 = DOF.filter((d) => d.b === j1);
  const k1 = dofs1[0];
  const ax1 = k1.a === "x" ? v(1, 0, 0) : k1.a === "y" ? v(0, 1, 0) : v(0, 0, 1);
  // 下段骨绕 ax1 转时，骨方向扫过的平面 = span{ d1, sweep }。
  //
  // ⚠️ 这里曾经写着「sweep 的方向不能单独翻，翻了 IK 全线崩」——**那个结论是错的**，
  //   2026-10-12 推翻了，别再照它办事。当时试了四种组合（sweep 翻 / sign 翻 /
  //   两者都翻 / th 取负）确实全崩，但根因不是 sweep 也不是 sign：
  //     fk 里 `val = pose × sign ≡ th`（IK 写回 pose = th/sign）—— sign **只改
  //     存下来的数，不改几何**。真正被改的是「合法区间落在 th 的哪一侧」。
  //   于是原来的下段骨 sign=+1 + min/max [0,150] 把**解剖学正确的那一侧**判成了越界
  //   （正确屈膝对应 th=−60，落在 [0,150] 外）→ 被 pen 丢掉 → IK 只好选「膝过伸」那条，
  //   表现成「人偶姿势不像人」（坐姿小腿朝前上翻就是这个）。
  //   正确做法（已落地）：下段骨 sign = −1，**min/max 保持 [0,150] 不动** ——
  //   滑条语义不变（正值 = 弯曲），presets 一个数都不用改。详见 DOF 表里 lKne 的注释。
  //   → 以后要调弯曲方向，先想清楚「正确的那一侧落在 th 的哪边、还在不在范围里」，
  //     而不是去动 sweep。自检工具为开发期本地脚本，不随发布包分发。
  const sweep = nz(crs(d1, ax1));
  const snap = { ...state.pose };

  /* ⚠️ 关于「膝只能朝前弯」——
   *
   * 这里原本有一道 `anatPole`：把 pole 投影到「人偶前方」FWD 上，分量小于 0 就镜像。
   * 那是个**错的判据**，而且错得很隐蔽：它把「提膝」判成「膝朝后」。
   * 提膝时膝在 髋→踝 连线的**上方偏前**（radial 的 y 分量很大、z 略负），
   * dot(radial, FWD) < 0 → 被镜像到反侧 → 唯一正确的一侧被禁掉。
   * 实测：verify_logic 的常规用例 foot_l 目标 (0.12, 0.55, −0.55) 差 42.91 cm，
   * 而把 pole 转 180°（t=270°）只差 0.38 cm。
   *
   * 真正准确的判据其实**已经在 run() 里**：膝的屈曲角必须落在 [0, 150]。
   * 圆上两侧对应的屈曲角正负相反（大小相同，由距离定死），所以这一条能精确二选一。
   * 于是不再需要任何几何启发式 —— 让它自己算，见下面的 `pen`。 */
  const run = (poleRef, force) => {
    let pole = null, locked = false, pen = 0;
    for (let round = 0; round < 8; round++) {
      const f = fk(state);
      const A = bone(f, j0).o, B = bone(f, j1).o, C = bone(f, j2).o;
      const l1 = len(sub(B, A)), l2 = len(sub(C, B));
      if (l1 < 1e-6 || l2 < 1e-6) break;

      if (!locked) {
        // 起点那轮：给了方向就用它（照片拟合），否则沿用「当前朝哪边弯」（拖拽连续）。
        const toCur = nz(sub(C, A));
        const offCur = sub(sub(B, A), mul(toCur, dot(sub(B, A), toCur)));
        pole = (force && poleRef) ? poleRef : (len(offCur) > 2e-3 ? offCur : poleRef);
        locked = true;
      }
      const sol = solve2(A, tgt, l1, l2, pole);
      const dirTgt = nz(sub(sol.mid, A));
      const bend = nz(sub(sol.end, sol.mid));

      // ── ① 上段骨：先按「骨方向」做最小旋转，再绕骨轴修正 roll ──
      const P = bone(f, b0.p).r;          // 上段骨的父骨世界旋转
      const Rcur = bone(f, j0).r;
      const r0 = mmul(rotFromTo(nz(mapp(Rcur, d0)), dirTgt), Rcur);

      // 约束 (r · ax1) · bend = 0 在 roll 圆周上有两个解（A·cosα + B·sinα + C = 0）。
      // 两个都满足几何，但关节范围只有一个容得下 —— 大腿的扭转 lHipT 只有 ±60°，
      // 选错那个会被截断，结果是「大腿方向解偏、末端差 50 cm」。
      // 所以优先选「分解出的角度全在范围内」的解，同分时再选与当前姿态最接近的。
      const g0 = mapp(r0, ax1);
      const kG = dot(dirTgt, g0), kU = dot(dirTgt, bend);
      const A2 = dot(g0, bend) - kG * kU;
      const B2 = dot(crs(dirTgt, g0), bend);
      const C2 = kG * kU;
      const rho = Math.hypot(A2, B2);
      /* ⚠️ 候选顺序 = 能不能解出来的生死线。
       *
       * r0 只保证「上段骨指向肘/膝」，它的 roll 是继承当前姿态的 —— 而 roll 决定了
       * 下段骨能扫过的平面。除非约束恰好退化（rho≈0），r0 的扫掠平面**不包含** bend，
       * 小臂/小腿就够不到目标，末端永远差一点。
       *
       * 而排序是 pen → near → dif，r0 因为「就是当前姿态」near≈0，只要不越限就稳赢。
       * 症状极具误导性：**末端只差 7~12px、所有限位都不顶**，看起来像"解出来了只是差一点"，
       * 实际是选了个几何上根本够不着的解（实测 det_002 左腿 末端 7.5px / 膝偏 36px，
       * 而圆上理论下限只要 4.4px）。
       *
       * 所以：rho>0 时把两个「满足约束」的 roll 解放前面，r0 只在退化时才上。 */
      const cands = [];
      if (rho > 1e-9) {
        const phi = Math.atan2(B2, A2);
        const da = Math.acos(clamp(-C2 / rho, -1, 1));
        cands.push(mmul(rotAxis(dirTgt, phi + da), r0), mmul(rotAxis(dirTgt, phi - da), r0));
      } else {
        cands.push(r0);
      }
      const mdiff = (a, b) => { let s = 0; for (let i = 0; i < 9; i++) s += Math.abs(a[i] - b[i]); return s; };
      // 当前姿态的欧拉值，用来在多个等价解里挑「离现状最近」的（拖拽时姿态才连续）
      const curEul = { x: 0, y: 0, z: 0 };
      for (const d of dofs0) curEul[d.a] += (state.pose[d.k] || 0) * (d.sign ?? 1);

      // ⚠️ 同一个旋转有两组等价欧拉角（ZXY 的二义性）：(x,y,z) 与 (−180−x, y−180, z−180)。
      // 只取 asin 主值会把 x 限死在 ±90°，于是「大腿前抬 121°」被表示成 (−59,180,180) ——
      // 数学上完全等价，但 y/z 各 180° 远超 lHipT(±60) / lHipA 的范围，被判成越界，
      // IK 于是跑去挑另一个分支：人偶当场跳开 49 cm，而且从目标姿势本身调用也会跳。
      // 两组都要算，按「越界量」挑。
      const evals = [];
      for (const c of cands) {
        const base = zxyOf(mmul(mtrans(P), c));
        const vL = mapp(mtrans(c), bend);
        const th = Math.atan2(dot(vL, sweep), dot(vL, d1)) * R2D;
        const val1 = th / (k1.sign ?? 1);
        for (const e of [base, { x: -180 - base.x, y: base.y - 180, z: base.z - 180 }]) {
          let pen = 0, near = 0;
          for (const d of dofs0) {
            const val = e[d.a] / (d.sign ?? 1);
            if (val < d.min) pen += d.min - val;
            else if (val > d.max) pen += val - d.max;
            near += Math.abs(e[d.a] - curEul[d.a]);
          }
          // 下段骨的角也要一起看：只看上段会选出「大腿合法、膝角为负被截成 0」的解
          if (val1 < k1.min) pen += k1.min - val1;
          else if (val1 > k1.max) pen += val1 - k1.max;
          evals.push({ pen, near, e, th, dif: mdiff(c, Rcur) });
        }
      }
      evals.sort((a, b) => (a.pen - b.pen) || (a.near - b.near) || (a.dif - b.dif));
      const pick = evals[0];
      pen = pick.pen;

      for (const d of dofs0) {
        const sg = d.sign ?? 1;
        state.pose[d.k] = clamp(pick.e[d.a] / sg, d.min, d.max);
      }
      // ── ② 下段骨：单轴，直接解析（把目标方向投影到它的扫掠平面上） ──
      state.pose[k1.k] = clamp(pick.th / (k1.sign ?? 1), k1.min, k1.max);

      if (len(sub(tgt, bone(fk(state), j2).o)) < 5e-4) break;
    }
    return { err: len(sub(tgt, bone(fk(state), j2).o)), pen };
  };

  /* ── pole 歧义（肘/膝往哪边弯）怎么定 ──
   *
   * ⚠️ 老写法是「取末端误差最小的那个」。这是错的，两头都错：
   *
   *   ① **拖拽会抖**：两骨链的多个 pole 大多都能把腕/踝放到目标上，残差全在
   *      收敛阈值（5e-4）附近打转，比大小 = 比浮点噪声。赢家一帧一换，
   *      人偶关节就一抖一抖、不跟手（用户 2026-10-11 报的现象）。
   *   ② **照片拟合会摆到反侧**：末端对得上不代表中间关节对得上。
   *      实测 det_002（干净的单人照）：末端 0.0px，**膝却偏 24px**；
   *      det_020（双人照）：末端 1.3px，**膝偏 122px**（画幅宽 720）。
   *      用户看到的就是「人偶和姿态不匹配、姿势不像人」。
   *
   * 关键几何：肘/膝**只能落在**「以 root→末端为轴、半径 h 的圆」上 ——
   * 沿轴的分量 along = (l1²−l2²+d²)/2d 只由骨长和目标距离定死，**与 pole 无关**。
   * 所以 pole 唯一决定的是「在圆上的哪个角度」，而 `solve2` 里的 pole 正好就是
   * 「弯曲方向」。于是：
   *
   *   · 给了 `midTgt`（照片拟合：识别到的肘/膝）→ 最优解有闭式：
   *     **pole 直接取「目标相对 root 的方向」**，肘/膝就落在离目标最近的圆上点。
   *     不用搜、不用试候选（实测 7 个固定方向最好只能到 24px，闭式解落到 1~3px）。
   *   · 没给（用户拖腕/踝）→ 用「沿用当前弯曲侧」那一支，拖起来才连续；
   *     只有它一支都解不出来时，才退回比末端残差。
   *
   * 固定方向候选的来历（仍在用，作为兜底）：起点必须**张成垂直于初始骨方向的
   * 那个平面** —— 肢体伸直时「当前弯曲侧」是零向量，只能靠这些方向定位肘/膝
   * 该往哪边弯。踩过的坑：一开始给的是臂用 ±Z/±Y、腿用 ±Z/±Y，但腿伸直时骨方向
   * 就是 −Y，±Y 投影过去正好退化成零，等于腿只有 ±Z 一个有效方向 ——
   * 「大腿抬到 110° 以上」的姿势就全解不出来（差 50 cm）。
   */
  const ACCEPT = 1.5e-3;         // 末端 1.5mm 以内算解到位
  const dirs = [v(0, 0, 1), v(0, 0, -1), v(0, 1, 0), v(0, -1, 0), v(1, 0, 0), v(-1, 0, 0)];

  /** 试一支：回到出发点、跑、把结果原样收下（不改 state） */
  const attempt = (pole, force) => {
    Object.assign(state.pose, snap);
    const r = run(pole, force);
    return { err: r.err, pen: r.pen, pose: { ...state.pose } };
  };

  /* 候选列表 = 优先级列表（误差打平时，靠前的胜） */
  /* ⚠️ midTgt 是**位置**，而 solve2 的 pole 是**相对 root 的方向** —— 必须先减掉 root。
   * 差值不是小量：rej(midTgt, dir) 与 rej(midTgt−A, dir) 相差 rej(A, dir)（髋在
   * y≈0.75 处，这一项很大），直接传位置等于把 pole 角度整体转偏。
   * 实测症状：把「圆上最优点」当 midTgt 传进来，解出的膝和「不给 midTgt」一模一样，
   * 因为两者都被这个偏移搅成了同一个错误角度。 */
  const A0 = bone(fk({ ...state, pose: snap }), j0).o;

  /* 快通道：调用方已经在圆上扫过、自己选好了弯曲侧，这里只解这一支，不做候选搜索。
   *
   * 为什么需要它：见 pose_fit 里那段说明 —— 光看「理想圆上点」会挑出解剖学上荒谬的
   * 三维解（实测 det_002 右腿：圆上 11.9px 的那个解，实际要求髋外展 −71.7°、
   * 外旋 117.9°，大腿直接拧向侧面）。要识别这种解，只能**真解一遍再看结果**。
   * 扫描 360 个候选 × 每条链，每个候选都跑 8 候选 × 8 轮是浪费 —— 只解这一支就够。 */
  if (only) {
    Object.assign(state.pose, attempt(sub(midTgt, A0), true).pose);
    return;
  }

  /* 「起始姿态是不是几乎伸直」—— 决定「沿用当前弯曲侧」那支还能不能用。
   *
   * ⚠️ 2026-10-14：「轻轻一动就乱七八糟」的**首帧根因**就在这。
   *   肢体伸直时 solve2 里的 pole 退化成零向量，内部兜底会退回**世界 +X** ——
   *   对朝 +Z 站着的人偶来说那是「膝/肘朝正侧面弯」，是个解剖学上不存在的解。
   *   而 `attempt(null,false)` 原来是 unshift 到队首的（"误差打平时靠前的胜"），
   *   伸直时它又没有连续性可言（offCur = 0），于是**第一帧就选了这个侧弯解**：
   *   限位一夹，末端离目标几十厘米 —— 实测拖腕 want 2.45cm → got 46.65cm。
   *   越过这一帧之后姿态已经歪了，后续帧又"沿用"了这条歪的弯曲侧，于是一直歪着。
   *
   *   修法：伸直时（弯曲侧无定义）**不把它放队首**，交给 dirs 里 ±Z / ±Y / ±X 这些
   *   正经方向去定弯曲侧；`run()` 里的 pen（屈曲角落在 [0,150]）自然会剔掉反向弯的那支，
   *   剩下来的就是「膝朝前 / 肘朝后」的正常解。 */
  const straight = (() => {
    const f = fk({ ...state, pose: snap });
    const A = bone(f, j0).o, B = bone(f, j1).o, C = bone(f, j2).o;
    const u = nz(sub(C, A));
    const off = sub(sub(B, A), mul(u, dot(sub(B, A), u)));
    return len(off) < 0.012;                      // 偏离「髋→踝」直线 1.2cm 以内 = 伸直
  })();

  const cands = [];
  if (midTgt) cands.push(attempt(sub(midTgt, A0), true));   // ① 闭式最优：朝目标弯
  for (const d of dirs) cands.push(attempt(d, true));
  if (!midTgt && !straight) cands.unshift(attempt(null, false));   // 有弯曲侧才谈「沿用」
  else cands.push(attempt(null, false));           // 伸直 / 拟合时排最后，不抢前面的位

  /* ⚠️ 选谁：**分两步**，顺序不能反。
   *
   * 第一步，只在「没有顶关节限位」的候选里挑（`pen` = 越界量，由 run() 里
   * 「屈曲角必须落在 [0,150] + 三个自由度必须落在各自区间」算出来）。
   * 这一步同时兼顾了两件事：
   *   · 膝/肘**不能反向弯** —— 圆上两侧对应的屈曲角正负相反，越界的那一侧
   *     必然把角度截断，pen 直接变正，自然被淘汰。不需要任何几何启发式。
   *   · 大腿/上臂不能被夹成「方向解偏」—— 那同样是 pen > 0。
   * 全都没顶限位（正常情况）时，第二步的优先级才起作用。
   *
   * 第二步，在干净的候选里**不取 err 最小者，而取「最优解附近一小段」里的第一个**。
   * 因为两骨链的 pole 几乎不影响末端误差：只要弯曲侧对，膝/肘都落在同一个圆上、
   * 末端总能到目标；末端误差其实由 roll（下段骨的扫掠平面）和关节限位决定，
   * 对所有 pole 都差不多。实测 det_002 右腿：所有候选末端误差都是 4.3px。
   * 于是老写法 `filter(err<=ACCEPT)` 一旦全员不达标（ACCEPT 只有 1.5mm，现实中
   * 只要 roll 顶点限位就必然不达标），就退化成 `sort(err)[0]` —— 在一堆 4.3px 的
   * 浮点噪声里比大小，**把 midTgt 优先级整个丢掉**。症状：把「圆上最优点」当
   * midTgt 喂进来，解出的膝和「不给 midTgt」一模一样（实测差 53.8px，理论下限 2.2px）。
   *
   * 所以在带内**按优先级取第一个**：pole 由 midTgt（拟合）/ 连续性（拖拽）说了算，
   * 末端误差只管剔除离谱的候选。 */
  const clean = cands.filter((c) => c.pen <= 1e-9);
  const pool = clean.length ? clean : cands;
  let bestErr = Infinity;
  for (const c of pool) if (c.err < bestErr) bestErr = c.err;
  const tol = Math.max(ACCEPT, bestErr * 1.05 + 5e-4);
  const pick = pool.find((c) => c.err <= tol) || pool[0];
  Object.assign(state.pose, pick.pose);
}

/** 相机。视口即最终画面，没有第二套机位。 */
export function camObj(cam) {
  const c = v(cam.look.x, cam.look.y, cam.look.z);
  const a = cam.az * D2R, e = cam.el * D2R;
  return {
    pos: v(
      c.x + Math.sin(a) * Math.cos(e) * cam.dist,
      c.y + Math.sin(e) * cam.dist,
      c.z + Math.cos(a) * Math.cos(e) * cam.dist
    ),
    tgt: c, fov: cam.fov, roll: cam.roll,
  };
}

export function project(p, cam, W, H) {
  const rel = sub(p, cam.pos);
  const f = nz(sub(cam.tgt, cam.pos));
  let rr0 = crs(f, v(0, 1, 0));
  if (len(rr0) < 1e-6) rr0 = v(1, 0, 0);
  rr0 = nz(rr0);
  const up0 = nz(crs(rr0, f));
  const roll = (cam.roll || 0) * D2R;
  const rr = roll ? nz(add(mul(rr0, Math.cos(roll)), mul(up0, Math.sin(roll)))) : rr0;
  const uu = roll ? nz(sub(mul(up0, Math.cos(roll)), mul(rr0, Math.sin(roll)))) : up0;
  const z = dot(rel, f);
  if (z <= 1e-4) return null;
  const fl = 1 / Math.tan((cam.fov * D2R) / 2);
  const asp = W / H;
  return {
    x: ((dot(rel, rr) / z) * fl / asp * 0.5 + 0.5) * W,
    y: (0.5 - (dot(rel, uu) / z) * fl * 0.5) * H,
    z,
  };
}

export function unproj(sx, sy, dep, cam, W, H) {
  const f = nz(sub(cam.tgt, cam.pos));
  let rr0 = crs(f, v(0, 1, 0));
  if (len(rr0) < 1e-6) rr0 = v(1, 0, 0);
  rr0 = nz(rr0);
  const uu = nz(crs(rr0, f));
  const fl = 1 / Math.tan((cam.fov * D2R) / 2);
  const asp = W / H;
  return add(cam.pos, add(
    add(mul(rr0, ((sx / W) * 2 - 1) * asp / fl * dep), mul(uu, (1 - (sy / H) * 2) / fl * dep)),
    mul(f, dep)
  ));
}

/* ═══════════ 5. 对称 / 镜像 ═══════════
 * 左右对应关系：绕 x 轴的动作两侧同号，绕 y/z 轴的相反 —— 与 DOF 的 sign 规则一致。
 */
const MIRROR_MAP = [
  ["bodyX", "bodyX", 1], ["bodyY", "bodyY", -1], ["bodyZ", "bodyZ", -1],
  ["spineX", "spineX", 1], ["spineY", "spineY", -1], ["spineZ", "spineZ", -1],
  ["chestX", "chestX", 1], ["chestY", "chestY", -1], ["chestZ", "chestZ", -1],
  ["headX", "headX", 1], ["headY", "headY", -1], ["headZ", "headZ", -1],
];
const PAIR_MAP = [
  ["lShA", "rShA", 1], ["lShF", "rShF", 1], ["lShT", "rShT", -1],
  ["lElb", "rElb", 1], ["lWrB", "rWrB", 1], ["lWrT", "rWrT", -1], ["lWrY", "rWrY", -1],
  ["lHipA", "rHipA", 1], ["lHipF", "rHipF", 1], ["lHipT", "rHipT", -1],
  ["lKne", "rKne", 1], ["lAnk", "rAnk", 1], ["lToe", "rToe", 1],
];

/** 左右镜像：交换左右，中线项反向 */
export function mirrorPose(pose) {
  const o = {};
  for (const [a, b, s] of MIRROR_MAP) o[a] = (pose[a] || 0) * s;
  for (const [a, b, s] of PAIR_MAP) {
    o[a] = (pose[b] || 0) * s;
    o[b] = (pose[a] || 0) * s;
  }
  for (const d of DOF) if (!(d.k in o)) o[d.k] = pose[d.k] || 0;
  return o;
}

/** 对称化：把左侧的值复制到右侧（保留中线） */
export function symmetrizePose(pose) {
  const o = { ...pose };
  for (const [a, b] of PAIR_MAP) {
    const left = pose[a] || 0;
    o[b] = clamp(left, DK[b].min, DK[b].max);
  }
  return o;
}

/** 关节约束：把姿势夹进各自由度的允许范围 */
export function clampPose(pose) {
  const o = { ...pose };
  for (const d of DOF) o[d.k] = clamp(o[d.k] || 0, d.min, d.max);
  return o;
}

/** 全零（静止姿态），用于「恢复当前姿态」 */
export function restPose() { return { ...ZERO, ...STAND }; }

const LOWER_BODY_KEYS = [
  "lHipA", "lHipF", "lHipT", "lKne", "lAnk", "lToe",
  "rHipA", "rHipF", "rHipT", "rKne", "rAnk", "rToe",
];

/** 半身模式锁下半身：将髋/膝/踝/脚趾重置为自然站姿，防止画外脑补腿部乱拧 */
export function lockLowerBody(pose) {
  const o = { ...pose };
  for (const k of LOWER_BODY_KEYS) o[k] = STAND[k] || 0;
  return o;
}

/** 腕部扭转分摊：把超出 ±75° 的 WrT 溢出量分摊到小臂旋前 lPro/rPro，避免撞 ±150° 上限。
 *  注意：不在这里对 WrB/WrY 做硬钳位 —— 旧图库里 227/233 张卡是 [-110, ±145] 饱和解，
 *  直接硬钳到 [-60, ±28] 会把掌向 Z 轴反拧 120°（如双手捧脸变成双手折进锁骨）；
 *  图库脏腕角由 app.mjs 的 sanitizeGalleryWrists 在载入前归零处理。 */
export function rebalanceWristTwist(pose) {
  const o = { ...pose };
  const LIMIT = 75;
  for (const [wr, pro] of [["lWrT", "lPro"], ["rWrT", "rPro"]]) {
    const w = Number(o[wr]) || 0;
    if (Math.abs(w) > LIMIT) {
      const sign = w > 0 ? 1 : -1;
      const overflow = w - sign * LIMIT;
      o[wr] = sign * LIMIT;
      o[pro] = clamp((Number(o[pro]) || 0) + overflow, DK[pro].min, DK[pro].max);
    }
  }
  return o;
}

/* ── 内部函数导出（仅供 tools/ 下的验证脚本使用） ── */
export const __DBG = { solve2, IK_JOINTS, mmul, mapp, mtrans, eul2m, rotAxis, rotFromTo, zxyOf };
