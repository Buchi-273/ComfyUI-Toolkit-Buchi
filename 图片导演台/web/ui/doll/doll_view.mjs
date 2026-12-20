/**
 * 人偶渲染模块
 * ============
 * 用 three.js（MIT，本地 vendor，不走 CDN）把 MakeHuman 蒙皮人偶渲染出来，
 * 并支持逐骨驱动姿势。
 *
 * 结构上刻意分成两半：
 *   1. 纯数学部分（建骨骼、算绑定矩阵、造网格几何） —— 不碰 WebGL，能在 Node 里测
 *   2. 渲染部分（WebGLRenderer / 灯光 / 相机） —— 需要浏览器
 * 这样骨骼绑定这种最容易错的地方，可以在命令行里验完再进浏览器。
 *
 * 坐标系约定（和数据里一致）：
 *   +Y 向上，+Z 为正前方，左手在 +x（所以相机放在 +z 看到的是正面）
 */

import * as THREE from "./vendor/three.module.mjs";

export { THREE };

const UP = new THREE.Vector3(0, 1, 0);

/**
 * 由骨骼的头/尾点建出它的静止世界矩阵。
 * 规矩：+Y 轴指向 head->tail，另外两轴取一个稳定的正交基。
 * 左右两侧用同一个参考轴，得到的是镜像基 —— 这正是我们想要的，
 * 因为左右肢体做同样的「弯曲」动作时，数学上就该是镜像的。
 */
export function boneRestMatrix(head, tail) {
  const h = new THREE.Vector3(head[0], head[1], head[2]);
  const t = new THREE.Vector3(tail[0], tail[1], tail[2]);
  const y = new THREE.Vector3().subVectors(t, h);
  if (y.lengthSq() < 1e-12) y.set(0, 1, 0); // 退化骨骼（长度 0）兜底
  y.normalize();
  // 骨骼接近竖直时换参考轴，避免叉乘退化成零向量
  const ref = Math.abs(y.y) > 0.98 ? new THREE.Vector3(0, 0, 1) : UP;
  const x = new THREE.Vector3().crossVectors(ref, y).normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  const m = new THREE.Matrix4().makeBasis(x, y, z);
  m.setPosition(h);
  return m;
}

/**
 * 建骨骼层级 + 蒙皮骨架。
 * @returns {{bones:THREE.Bone[], byName:object, skeleton:THREE.Skeleton, rest:THREE.Quaternion[]}}
 */
export function buildDollRig(doll) {
  const src = doll.bones;
  const bones = [];
  const byName = {};
  const restWorld = [];

  for (let i = 0; i < src.length; i++) {
    const b = new THREE.Bone();
    b.name = src[i].name;
    bones.push(b);
    byName[src[i].name] = b;
    restWorld.push(boneRestMatrix(src[i].head, src[i].tail));
  }

  // 组层级
  for (let i = 0; i < src.length; i++) {
    const p = src[i].parent;
    if (p && byName[p]) byName[p].add(bones[i]);
  }

  // 世界矩阵 -> 局部变换
  const invParent = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  for (let i = 0; i < src.length; i++) {
    const p = src[i].parent;
    if (p && byName[p]) {
      invParent.copy(restWorld[doll.boneIndex[p]]).invert();
      local.multiplyMatrices(invParent, restWorld[i]);
      local.decompose(bones[i].position, bones[i].quaternion, bones[i].scale);
    } else {
      restWorld[i].decompose(bones[i].position, bones[i].quaternion, bones[i].scale);
    }
  }

  // 绑定矩阵的逆：把顶点从世界空间变换到骨骼空间
  const boneInverses = restWorld.map((m) => m.clone().invert());
  const skeleton = new THREE.Skeleton(bones, boneInverses);
  const rest = bones.map((b) => b.quaternion.clone());

  return { bones, byName, skeleton, rest, restWorld };
}

/* ── 胖瘦敏感度表（2026-10-16）──
 * 骨名 → 该部位对「胖瘦」的反应强度（0 = 完全不变，1.4 = 最敏感）。
 * 按解剖常识定：胖起来主要是**腰腹 + 臀 + 大腿 + 上臂**，脸只会略圆，
 * 手脚的尺寸几乎不变。表里没命中的骨走 GIRTH_F_DEFAULT。 */
const GIRTH_F = [
  [/^(?:ball|eye)/i, 0],           // 眼球：绝不能跟着涨
  [/^head/i, 0.18],
  [/^neck/i, 0.45],
  [/^clavicle/i, 0.5],
  [/^spine_03/i, 0.65],            // 胸（有肋骨撑着，变化小于肚子）
  [/^spine_0[12]/i, 1.35],         // 腰腹 —— 「肚子」就在这根上
  [/^pelvis/i, 1.3],               // 臀
  [/^thigh/i, 1.05],
  [/^calf/i, 0.85],
  [/^(?:foot|toe)/i, 0.15],        // 脚只微调：膨胀会让脚底往下探，贴地会跟着漂
  [/^upperarm/i, 0.9],
  [/^lowerarm/i, 0.7],
  [/^hand/i, 0.3],
  [/^(?:index|middle|ring|pinky|thumb)/i, 0.25],
  [/^Root$/i, 0],
];
const GIRTH_F_DEFAULT = 0.5;
function girthFactor(name) {
  for (const r of GIRTH_F) if (r[0].test(name)) return r[1];
  return GIRTH_F_DEFAULT;
}

/* ── 哑光石膏材质（2026-10-31） ─────────────────────────────
 * 用户选了「哑光石膏解剖人（现款升级）」这条路：不改网格、不改骨骼、不改蒙皮，
 * 只换材质与配色 —— 所以 bulk / chest / 四肢比例 / IK / 出图点全部照旧。
 *
 * 石膏的观感由三件事构成，缺一件就变成塑料：
 *   1. **高粗糙度 + 零金属**（0.95 / 0）：高光收敛成一大团柔光，不是一个小亮点；
 *   2. **粉面颗粒**：用程序噪声当 bumpMap，抖掉「平滑塑料」的塑料感；
 *   3. **粗糙度微起伏**：同一层噪声再当 roughnessMap，让反光在表面上是花的，
 *      像没上釉的石膏/陶土。
 *
 * 噪声走 **UV + bumpMap**，不用 onBeforeCompile 改着色器 —— 改着色器一旦
 * three 升级（当前 r160）就会静默失效，而 bumpMap 是稳定接口。
 * 噪声图**只生成一次**并全局缓存：4 个人物 + 缩略图渲染器都共享它，
 * 每次建网格都重画 256×256 是白烧 CPU。
 */
let _plaster = null;
function plasterMaps() {
  if (_plaster) return _plaster;
  const N = 256;
  const cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const ctx = cv.getContext("2d");
  const img = ctx.createImageData(N, N);
  const rcv = document.createElement("canvas");
  rcv.width = rcv.height = N;
  const rctx = rcv.getContext("2d");
  const rimg = rctx.createImageData(N, N);

  /* 可平铺的 value noise：格点坐标对 period 取模，保证接缝处也连续 */
  const hash = (x, y, s) => {
    let h = (x * 374761393 + y * 668265263 + s * 1442695040) | 0;
    h = (h ^ (h >> 13)) * 1274126177;
    return ((h ^ (h >> 16)) >>> 0) / 4294967295;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  const vnoise = (x, y, period, seed) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = smooth(x - xi), fy = smooth(y - yi);
    const w = (ix, iy) => hash(((ix % period) + period) % period, ((iy % period) + period) % period, seed);
    const a = w(xi, yi), b = w(xi + 1, yi), c = w(xi, yi + 1), d = w(xi + 1, yi + 1);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  };

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x / N) * 64, v = (y / N) * 64;
      /* 三档频率：粗颗粒（石膏干后的斑驳）+ 中频 + 细粉面 */
      let n = vnoise(u / 16, v / 16, 4, 11) * 0.46
            + vnoise(u / 4, v / 4, 16, 23) * 0.34
            + vnoise(u, v, 64, 37) * 0.20;
      n = Math.max(0, Math.min(1, n));
      const i = (y * N + x) * 4;
      const g = 128 + (n - 0.5) * 52;          // bump：以中灰为基准，上下摆动
      img.data[i] = img.data[i + 1] = img.data[i + 2] = g;
      img.data[i + 3] = 255;
      const r = 240 + (n - 0.5) * 14;          // roughness 微起伏只留 ±0.027，再大就是脏斑
      rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = r;
      rimg.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);

  const mk = (canvas) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3, 3);
    t.colorSpace = THREE.NoColorSpace;   // 数据贴图，不能当 sRGB 解
    t.anisotropy = 4;
    return t;
  };
  _plaster = { bump: mk(cv), rough: mk(rcv) };
  return _plaster;
}

/* ── 头颅宽深校正到真人比例（2026-10-31） ──────────────────────────
 * 用户：「人偶的比例要和真人一致」。
 * 直量 doll.v1.bin（身高 1.75）：
 *   头宽 0.193m = **0.110H**，真人头宽 0.089H → **宽 24%**
 *   头深 0.224m = **0.128H**，真人头深 0.113H → **深 13%**
 * 所以从正面看这个头又宽又扁，用户的观感是对的，不是「看着不习惯」。
 *
 * 修法：把 y > 1.50 的部分在 X 上收 0.80、Z 上收 0.86（围绕头部前后中心 0.0589），
 * 沿高度留 5cm 的平滑过渡带，脖子不会出现台阶。
 *
 * ⚠️ 为什么按**高度带**收，不按蒙皮权重收：
 *   眼球是独立小球，蒙皮权重在 ball_l / ball_r 上。只收 head 骨的顶点，
 *   眼球会原地不动、从收窄后的头两侧戳出来。按高度带收，
 *   头骨 / 耳 / 眼 / 头发一起等比缩，形状才是一体的。
 * ⚠️ Y 完全不动：头顶仍是 1.75，身高、脚底贴地、IK 都不受影响。
 * ⚠️ 入参必须是**本网格自己的副本**（调用方已 slice），这里原地改写。 */
function shapeHead(pos, nv) {
  /* 2026-11-01 收窄量放宽：0.80/0.86 → 0.88/0.95。
   * 原注释按「头宽 0.110H」算，但那个数是把**头发壳**一起量进去的；
   * 皮肤本身 y1.64 宽 0.174m = 0.099H，乘 0.80 只剩 0.139m = 0.079H，
   * 比真人（0.089H）还窄 —— 正面看就是一张**又窄又长的尖脸**，
   * 用户连说两次「不像人」有一半来自这里。0.88 落在 0.0875H，正好真人档。 */
  const Y0 = 1.50, FADE = 0.05;
  const KX = 0.88, KZ = 0.95, CZ = 0.0589;
  const sm = (t) => t * t * (3 - 2 * t);
  for (let v = 0; v < nv; v++) {
    const i = v * 3;
    const t = sm(Math.max(0, Math.min(1, (pos[i + 1] - Y0) / FADE)));
    if (t <= 0) continue;
    pos[i] *= 1 + (KX - 1) * t;
    pos[i + 2] = CZ + (pos[i + 2] - CZ) * (1 + (KZ - 1) * t);
  }
}

/**
 * 白色连体紧身衣（2026-10-31）
 * ============================
 * 用户：「这个人偶穿上白色连体紧身衣，胸部和下体不要那么明显」。
 *
 * 做法不改网格、不重新绑骨 —— 只做两件事：
 *   ① **按蒙皮主骨把顶点分成「露出的皮肤」和「布料」两块**，写进顶点色。
 *      头 / 手 / 脚是皮肤，其余是白布。分界线正好落在颈根、手腕、脚踝，
 *      人眼一眼就读成「穿着一件连体衣的人」，而不用真的建一件衣服的网格。
 *   ② 布料用**低粗糙度**（哑光棉 vs 微亮莱卡）跟皮肤区分开，靠高光读材质。
 *
 * 为什么用顶点色而不是建衣服网格：这件插件的人偶是**单一 SkinnedMesh + 18 骨**，
 * 一旦加第二层网格，`bulk` 胖瘦、`chest` 胸型、`crotch`、IK 全都要同步两遍，
 * 而且蒙皮权重得再算一套 —— 风险远大于收益。顶点色只改 albedo，一律不碰形状。
 *
 * ⚠️ `skin` 是**正则数组**，命中即算露出皮肤。判定用的是顶点的**主骨**
 * （4 个权重里最大的那个），所以边界是硬的、没有渐变 —— 这正是衣服的观感。
 * ⚠️ 手指有独立骨（`index_01_l` 等），不在 `hand_` 前缀里，必须单独列。
 */
export const SUIT_VARIANTS = {
  /* 不穿：所有顶点恢复纯白乘子，材质 color 用调用方给的配色（就是改造前的样子）。 */
  none: null,

  /* A 平胸亚光：胸完全收平 + 圆领（脖子露出来）+ 全包长袖长裤。最中性。 */
  full: {
    n: "全包·平胸亚光",
    rough: 0.66,
    chest: 1.0,
    crotch: 0.92,
    skin: [/^head$/i, /^neck_/i, /^hand_/i, /^foot_/i, /^ball_/i],
  },

  /* B 高领微胸：胸只收掉一成多 + 高领（脖子也包进衣服）+ 莱卡那种冷白高光。 */
  sport: {
    n: "高领·微胸亮面",
    rough: 0.52,
    chest: 0.86,
    crotch: 0.92,
    skin: [/^head$/i, /^hand_/i, /^foot_/i, /^ball_/i],
  },
};

/* 手指骨（独立骨，不在 hand_ 前缀下），两种款式都要算「露出的皮肤」。 */
const FINGER_RE = /^(?:index|middle|pinky|ring|thumb)_/i;

/** 布料 / 皮肤在顶点色里的相对亮度。布料是纯白，皮肤由调用方的配色压暗得到。
 *  ⚠️ `SUIT_SKIN_K` 不能给太亮（初版 0.90/0.87/0.83）。实测穿上去以后
 *  「白布 0.955 × 底色」和「皮肤 0.9 × 底色」只差 1.05 倍，光照一打全糊成
 *  一片米白，屏幕上看不出穿没穿衣服。压到 0.66/0.60/0.52 之后反差才够
 *  （渲染出来大约 白 0.70 vs 肤色 0.55，sRGB 口径），一眼能认出是件衣服。 */
const SUIT_CLOTH_RGB = [0.955, 0.952, 0.936];
const SUIT_SKIN_K = [0.66, 0.60, 0.52];

/** 包边：皮肤和布料的分界线上压一道暗线（领口 / 袖口 / 裤脚）。
 *  没有它，白布和皮肤只是「两块颜色不同的皮」，看着像涂了白颜料；
 *  有它才像**有边**的布料。做法是找跨类三角形，把两端点标成 seam。
 *  ⚠️ 别用 0.5 那一档（试过）：皮肤色本身算下来就是 0.535，包边和皮肤一样亮，
 *     等于没画。要压到 0.30 才真的看得出是一条线。 */
const SUIT_SEAM_RGB = [0.30, 0.295, 0.285];

/* ═══════════ 肩区权重重建（2026-11-03 v3）═══════════════════════════════
 * 用户连着三次报「人偶肩膀像缺一块 / 两边肩膀塌陷」，前两次都在打补丁：
 *   · 10-31 以为是面被剔掉 → 改 DoubleSide（修不了「面没被带走」）
 *   · 11-01 以为腋下权重全在躯干 → 按「离上臂骨线越近转得越多」硬挪权重
 *   · 11-03 发现硬挪写在了全局单例上，每 build 一次累加一遍
 * 这三次都没解决，因为**根因不是「挪多少」，是「边界是硬的」**。
 *
 * 实测（直读 doll.v1.bin + 离线 LBS 复现，用户截图里的塌陷可 1:1 复现）：
 *   肩区 360 个顶点的 upperarm 权重是**双峰**的 ——
 *   191 个 ≈0、26 个 =1.0，中间只有约 50 个过渡；
 *   等于肩顶一整周只有**一排三角形**在承担 45° 的旋转量。
 *   那块皮被抽成「平板 + 硬棱」：棱外是原地不动的斜方肌，棱内是被转走的
 *   三角肌，中间凹出一个缺口 —— 就是用户说的「塌陷 / 缺一块」。
 *
 * 修法：在肩关节球域内**重建**权重场，用「到两根骨线的距离」做热扩散
 *   wu = (1/du^n) / ((1/du^n) + (1/dc^n))
 * 让 upperarm 权重沿三角肌从 0 连续长到 1，不再一步跳过去；域边缘用
 * smoothstep 与原厂权重混合，**域外一个顶点都不动**（静止姿态 = 原样）。
 *
 * ⚠️ 只改 upperarm 那一档，其余三档按原比例缩放，**不重新分配骨骼归属**。
 *    早期版本把四档直接换成 [upperarm, clavicle, spine_03, spine_02]，
 *    脖子根部本该挂 neck / spine_03 的顶点被改派 → 颈根立刻翘起一道尖棱。
 *
 * 参数是离线渲染逐一比出来的（下垂 45° / 上举 95° / 前伸 70° 三个姿势）：
 *   rad 0.15 只包肩关节、pow 3.0 梯度够陡不糊到胸口、
 *   cap 0.85 给躯干留 15%，上举 95° 时三角肌不会整块被甩上去堆成一坨。
 */
const SHOULDER = { rad: 0.15, pow: 3.0, soft: 0.5, cap: 0.85, pad: 0.012 };

/* ═══════════ 四肢长骨 roll 自动回正（2026-11-04，SHOULDER-LR-FIX-01 终审方案）══════════
 * 用户终审确认：所有「肩膀缺失」都发生在手臂处于**非人类角度**时 —— 上臂骨的扭转
 * (roll) 在极端 DOF 组合下反转约 180°，肩区蒙皮被拧得和胸腔对不上，看着像缺一块；
 * 手工把手臂转 180° 即恢复。本修复在重定向端把这件事自动化：
 *
 *   对四肢长骨的世界旋转增量 D 做 swing-twist 分解（D = S · T，T 为绕骨轴的纯扭转）：
 *   |T| 超过 ARM_ROLL_LIMIT（100°，实测好姿势全部 ≤85°、坏姿势全部 ≥160°，干净分离）
 *   就回卷 180°。骨轴方向不变 → 关节位置、骨骼线、DOF、姿势数据**全部不动**，
 *   只有蒙皮的自转被回正 —— 等价于用户的手工操作，每帧自动做。
 *
 * ⚠️ 只动四肢长骨（上臂/前臂/大腿/小腿）；躯干、头、手、脚的扭转都有语义，不碰。
 * ⚠️ 阈值 100° 而不是 90°：给「叉腰」这类刻意的 ~85° 大扭转留出余量，避免边界抖动。 */
const ARM_ROLL_FIX = true;
/* v4 cap 放开开关（A/B 验证用，验证完默认 true） */
const SHOULDER_V4_CAP = false;   /* A/B 无可见差异，默认关（2026-11-04） */
const ARM_ROLL_LIMIT = (100 * Math.PI) / 180;
const ARM_ROLL_BONES = new Set([
  "upperarm_l", "upperarm_r",
  "thigh_l", "thigh_r",
  /* 2026-12-20 移出 lowerarm_l/r 与 calf_l/r：前臂/小腿是 1-DOF 铰链子骨，
     相对父骨扭转恒为 0°；旧版按 T-pose 全局静止轴做 ±100° 阈值回卷，
     导致 103/233 张卡（含 g27/g1/g2/g53/g60/g142）在肘部把前臂单独拧翻 180°，
     造出横切撕裂与折角。调试开关：window.__ARM_ROLL_FIX = false 可整组关闭对照。 */
  /* 2026-11-04 加手掌：图库反解的手腕 DOF 把掌向拧反 ~180°（实测叉腰 ±160~171°、
     抱臂 ±140~178°，好姿势 ±15°），同样用 100° 阈值回正。 */
  "hand_l", "hand_r",
]);

/** 点到线段距离（px.. 是点，a/b 是骨的两端） */
function segDist(px, py, pz, ax, ay, az, bx, by, bz) {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const L2 = ux * ux + uy * uy + uz * uz || 1e-9;
  let t = ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / L2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const dx = px - (ax + ux * t), dy = py - (ay + uy * t), dz = pz - (az + uz * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/* 结果按 doll 对象缓存：buildDollMesh 会被缩略图烘焙调 200 多次，
   而入参只有静止顶点 + 骨骼位置（都是常量），重算既慢又没必要。 */
const _shoulderCache = new WeakMap();

function shoulderWeights(doll) {
  const cached = _shoulderCache.get(doll);
  if (cached) return cached;

  const NV = doll.vertexCount;
  const si = doll.skinIndices.slice();          // 副本：绝不能写回单例
  const sw = doll.skinWeights.slice();
  const pos = doll.positions;
  const { rad, pow, soft, cap, pad } = SHOULDER;
  const ss = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

  for (const side of ["_l", "_r"]) {
    const ui = doll.boneIndex["upperarm" + side];
    const ci = doll.boneIndex["clavicle" + side];
    if (ui === undefined || ci === undefined) continue;
    const U = doll.bones[ui], C = doll.bones[ci];
    const ux = U.head[0], uy = U.head[1], uz = U.head[2];
    const cx = C.head[0], cy = C.head[1], cz = C.head[2];
    /* v4：臂轴单位向量与臂长（cap 沿臂干放开用） */
    const aX = U.tail[0] - ux, aY = U.tail[1] - uy, aZ = U.tail[2] - uz;
    const La = Math.sqrt(aX * aX + aY * aY + aZ * aZ) || 1;
    const axx = aX / La, axy = aY / La, axz = aZ / La;

    for (let v = 0; v < NV; v++) {
      const v3 = v * 3, v4 = v * 4;
      const px = pos[v3], py = pos[v3 + 1], pz = pos[v3 + 2];
      const ddx = px - ux, ddy = py - uy, ddz = pz - uz;
      const d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
      if (d >= rad) continue;                    // 域外一律不碰
      const amt = ss((rad - d) / (rad * soft));

      const du = segDist(px, py, pz, ux, uy, uz, U.tail[0], U.tail[1], U.tail[2]);
      const dc = segDist(px, py, pz, cx, cy, cz, C.tail[0], C.tail[1], C.tail[2]);
      const hu = 1 / Math.pow(du + pad, pow);
      const hc = 1 / Math.pow(dc + pad, pow);
      const wu = hu / (hu + hc);

      let old = 0, slot = -1;
      for (let k = 0; k < 4; k++) if (si[v4 + k] === ui) { slot = k; old = sw[v4 + k]; break; }
      /* v4 (2026-11-04)：cap 沿臂干向肘部放开到 1.0。
       * 原版球域内侧被 cap 压到 0.85、球域边界外侧原厂 1.0 —— 举臂时这 0.15 的
       * 滞后差正好在二头肌中段（球域边缘 t/L≈0.4~0.5）勒出一道折痕（用户报
       * 「肱二头肌位置胳膊不平滑」）。t/L 0.3→0.55 用 smoothstep 放开，
       * 球域边界两侧恢复连续；三角肌区（t/L<0.3）维持 0.85 不变。 */
      const tL = (ddx * axx + ddy * axy + ddz * axz) / La;
      const capEff = SHOULDER_V4_CAP ? cap + (1 - cap) * ss(Math.max(0, Math.min(1, (tL - 0.3) / 0.25))) : cap;
      const nu = Math.max(0, Math.min(capEff, old * (1 - amt) + wu * amt));
      if (slot < 0) {
        if (nu < 0.01) continue;
        /* 这一档原厂没给 upperarm：替掉权重最小的那一档 */
        let mw = 2;
        for (let k = 0; k < 4; k++) if (sw[v4 + k] < mw) { mw = sw[v4 + k]; slot = k; }
        si[v4 + slot] = ui;
        sw[v4 + slot] = 0;
      }
      let other = 0;
      for (let k = 0; k < 4; k++) if (k !== slot) other += sw[v4 + k];
      if (other < 1e-9) { sw[v4] = 0; sw[v4 + 1] = 0; sw[v4 + 2] = 0; sw[v4 + 3] = 0; sw[v4 + slot] = 1; continue; }
      const sc = (1 - nu) / other;               // 其余三档按原比例缩到 1-nu
      for (let k = 0; k < 4; k++) if (k !== slot) sw[v4 + k] *= sc;
      sw[v4 + slot] = nu;
    }
  }
  /* ═══════ S11 · BICEPS-SKIN-01：上臂局部权重连续化（2026-11-08）═══════
   * 诊断（S11/work/s11_wdiff.mjs，纯 Node + 运行态权重逐边比对）：
   *   · 肘部：运行态与原厂权重完全一致（584 顶点 0 改动）→ 肘部不是权重问题；
   *   · 二头肌：shoulderWeights 改了 326/460 个顶点（中位改动 0.128），
   *     相邻边权重的总变差距离中位数从原厂 0.023 抬到 0.061（2.7×），
   *     新增 264 条 >0.05 的跳变边，最大单边 0.061 → 0.253。
   * 成因：wu = hu/(hu+hc) 的距离反幂比在 pow=3 下局部梯度过陡，
   * 每个顶点各算各的、没有邻域约束 —— 这就是「肱二头肌阶梯状轮廓」的来源。
   * 修法：只在「三角肌下缘→二头肌主体→肘上过渡带」（t/L 0.18~0.82、
   * perp<0.12，即上臂表面）做 3 轮加权拉普拉斯，按骨索引聚合、取 top4、归一化。
   * 肩关节核心（t/L<0.18）与肘关节带（>0.82）一格不动 → 保留 S4 肩部修复
   * 与 S10 已验证的肘部过渡带。范围是按实测跳变边位置定的：最陡的几条边在
   * t/L 0.306~0.358、perp 0.092~0.111（三角肌下缘外侧），不是二头肌正中。
   * ⚠ 不是「全手臂无差别平滑」：仅命中区顶点写回，3 轮、每轮自权重 0.4。 */
  if (S11_SKIN_SMOOTH) smoothBicepsWeights(doll, si, sw);

  const out = { si, sw };
  _shoulderCache.set(doll, out);
  return out;
}

/** S11：网格邻接表（按 doll 单例缓存，缩略图烘焙 200+ 次只建一次） */
const _armAdjCache = new WeakMap();
function armAdjacency(doll) {
  let a = _armAdjCache.get(doll);
  if (a) return a;
  const NV = doll.vertexCount, idx = doll.indices;
  const adj = new Array(NV);
  for (let i = 0; i < NV; i++) adj[i] = [];
  for (let f = 0; f < idx.length; f += 3) {
    const t0 = idx[f], t1 = idx[f + 1], t2 = idx[f + 2];
    adj[t0].push(t1, t2); adj[t1].push(t0, t2); adj[t2].push(t0, t1);
  }
  _armAdjCache.set(doll, adj);
  return adj;
}

/** 二头肌主体局部权重连续化：按骨聚合 → 邻域平均 → top4 → 归一化 */
const S11_SKIN_SMOOTH = true;
function smoothBicepsWeights(doll, si, sw) {
  const NV = doll.vertexCount, pos = doll.positions;
  const adj = armAdjacency(doll);
  const mark = new Uint8Array(NV);
  for (const side of ["_l", "_r"]) {
    const U = doll.bones[doll.boneIndex["upperarm" + side]];
    if (!U) continue;
    const ax = [U.tail[0] - U.head[0], U.tail[1] - U.head[1], U.tail[2] - U.head[2]];
    const La = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    const au = [ax[0] / La, ax[1] / La, ax[2] / La];
    for (let v = 0; v < NV; v++) {
      const v3 = v * 3;
      const dx = pos[v3] - U.head[0], dy = pos[v3 + 1] - U.head[1], dz = pos[v3 + 2] - U.head[2];
      const proj = (dx * au[0] + dy * au[1] + dz * au[2]) / La;
      const perp = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - (proj * La) ** 2));
      if (proj >= 0.18 && proj <= 0.82 && perp < 0.12) mark[v] = 1;
    }
  }
  const acc = new Map();
  const add = (SI, SW, u, w) => {
    for (let k = 0; k < 4; k++) {
      const x = SW[u * 4 + k] * w;
      if (x > 1e-9) { const bi = SI[u * 4 + k]; acc.set(bi, (acc.get(bi) || 0) + x); }
    }
  };
  for (let pass = 0; pass < 3; pass++) {
    const snapSi = si.slice(), snapSw = sw.slice();
    for (let v = 0; v < NV; v++) {
      if (!mark[v]) continue;
      const nb = adj[v]; if (!nb.length) continue;
      acc.clear();
      add(snapSi, snapSw, v, 0.4);
      const wn = 0.6 / nb.length;
      for (let j = 0; j < nb.length; j++) add(snapSi, snapSw, nb[j], wn);
      const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      let sum = 0; for (const e of top) sum += e[1];
      const v4 = v * 4;
      for (let k = 0; k < 4; k++) {
        if (k < top.length) { si[v4 + k] = top[k][0]; sw[v4 + k] = sum > 1e-9 ? top[k][1] / sum : 0; }
        else { si[v4 + k] = 0; sw[v4 + k] = 0; }
      }
    }
  }
}

/* ── 关节区 DQ（对偶四元数）蒙皮（2026-11-10 · ELBOW-DQ-01）────────────
 *
 * 症状（用户 11-10 截图）：捧脸 / 抱头这类「上臂内旋 + 肘急弯」姿势下，
 *   上臂到前臂之间整段变成一片薄壳（像披风 / 空心袖子），肘看不见了。
 * 定性（11-10 只读诊断，S11 已有结论可复用）：几何无罪（19,158 顶点只有 76 条
 *   边界边且全在嘴部）、权重和恒 1.000、无缩放；__ROLL_LOG 里 lowerarm_l 的
 *   去扭角达 +127.4° —— 混合区顶点同时吃「上臂」「前臂」两套**大角度且反向**
 *   的旋转矩阵。
 * 根因 = LBS 的数学本性：它线性平均矩阵分量，两个大角度的旋转平均后秩掉，
 *   体积必然塌成一张面（180° 时甚至退化成零）。权重怎么调都治不好 ——
 *   11-03 那次把肩区权重热扩散改完，垂臂塌治好了、上举反而更糟，就是证据。
 *
 * 修法 = 对**混合区顶点**改用 DQ 混合：混合的是刚体（旋转 + 平移）本身，
 *   混完归一化，任意角度都不掉体积；单骨顶点 DQ 与 LBS 逐位相等，
 *   所以遮罩外零回归。
 * 遮罩不再按半径（11-03 的圆半径只罩住肩），改成**按权重混淆度**：
 *   mask = smoothstep( (1 - wmax/wsum) / 0.30 )，即「离单骨越远越满强度」。
 *   这样肘、肩、腕、膝、髋全部自动覆盖，且换体型（改位置不改权重）也不用重算。
 * 实现 = 材质 onBeforeCompile 替换 <skinning_vertex>：LBS 照算，遮罩内再算一份
 *   DQ 结果按 aDqMask 混合。boneMatX..W 已由 <skinbase_vertex> 声明，勿重复。
 * 开关 = window.__DOLL_DQ = 0 可整体退回纯 LBS（A/B 用，不影响代码路径）。
 */
/* ── 肘部混合带加宽（2026-11-10 · ELBOW-BLEND-01）────────────────────
 * DQ 只解决「矩阵平均掉体积」，解决不了「混合带太窄」：
 * 出厂权重在肘部只有 ~2cm 的过渡，135° 屈曲时内侧要压缩 0.03·2.36≈7cm 的
 * 弧长，2cm 的皮不够折 → 表面回折叠，DoubleSide 下就看见「空心袖口」。
 * 真人的肘是靠 6~10cm 的软组织摊开这个折叠的，所以这里把 (上臂, 前臂)
 * 这一对权重沿前臂轴重排成一条**宽而单调**的坡道：
 *   核心区 |s| ≤ R1 完全按目标坡道；R1~R2 线性回到原权重；超过 R2 不动。
 * 只在「主导骨是上臂或前臂」的顶点上改，其它骨（锁骨/胸/手）权重原样保留，
 * 只把这对骨的和重新归一到 (1 - 其它骨权重)，保证权重和恒为 1。
 * 开关：window.__DOLL_EB = 0 关闭；window.__ELB_R1 可改核心半径（默认 0.085）。
 */
const _elbCache = new WeakMap();
function elbowBlend(doll, SWP) {
  const off = typeof window !== "undefined" && window.__DOLL_EB === 0;
  if (off) return SWP;
  const cached = _elbCache.get(SWP);
  if (cached) return cached;
  const R1 = (typeof window !== "undefined" && window.__ELB_R1 !== undefined)
    ? Number(window.__ELB_R1) : 0.065;
  const R2 = R1 * 1.75;
  /* 平滑轮数：把「上臂占比」当成网格上的标量场做 Jacobi 平均。
     出厂权重在肘部只有 2cm 的切换带宽（实测 s=-1cm 处 0.85 → s=+1cm 处 0.00），
     150° 屈曲时这 2cm 要吃掉 7cm 的压缩弧长 → 表面必然回折成硬边。
     沿骨轴做线性坡道（旧方案）带宽是对的，但坡道不理解网格拓扑，
     在环与环之间仍会跳变；改走**邻域平均**后过渡是沿表面传播的，天然连续。
     开关：window.__ELB_SM（默认 16 轮，0 = 完全关闭改写）。 */
  const SM = (typeof window !== "undefined" && window.__ELB_SM !== undefined)
    ? Number(window.__ELB_SM) : 16;
  if (SM <= 0) return SWP;
  const n = SWP.sw.length / 4;
  const si = SWP.si.slice(), sw = SWP.sw.slice();
  const idx = doll.indices;
  /* 邻接（无向，允许重复边，只作平均权重用），首次建好缓存在 doll 上 */
  if (!doll.__adj) {
    const deg = new Int32Array(n);
    for (let t = 0; t < idx.length; t++) deg[idx[t]]++;
    const offs = new Int32Array(n + 1);
    for (let v = 0; v < n; v++) offs[v + 1] = offs[v] + deg[v] * 2;
    const nb = new Int32Array(offs[n]);
    const cur = offs.slice(0, n);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      nb[cur[a]++] = b; nb[cur[a]++] = c;
      nb[cur[b]++] = a; nb[cur[b]++] = c;
      nb[cur[c]++] = a; nb[cur[c]++] = b;
    }
    doll.__adj = { offs, nb };
  }
  const { offs, nb } = doll.__adj;
  for (const side of ["_l", "_r"]) {
    const ui = doll.boneIndex["upperarm" + side];
    const li = doll.boneIndex["lowerarm" + side];
    if (ui === undefined || li === undefined) continue;
    const L = doll.bones[li];
    const J = L.head;
    let ax = L.tail[0] - L.head[0], ay = L.tail[1] - L.head[1], az = L.tail[2] - L.head[2];
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    const pair = new Float32Array(n);   // 这对骨占总权重的多少
    const A = new Float32Array(n);      // 上臂占比 0..1
    const act = new Uint8Array(n);      // 1 = 参与平滑
    const fix = new Uint8Array(n);      // 1 = 固定边界（不参与更新）
    let cnt = 0;
    for (let v = 0; v < n; v++) {
      const v4 = v * 4;
      let wu = 0, wl = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw[v4 + k], bi = si[v4 + k];
        if (bi === ui) wu += w; else if (bi === li) wl += w;
      }
      const ps = wu + wl;
      if (ps <= 1e-5) continue;
      const v3 = v * 3;
      const dx = doll.positions[v3] - J[0], dy = doll.positions[v3 + 1] - J[1], dz = doll.positions[v3 + 2] - J[2];
      const s = dx * ax + dy * ay + dz * az;
      const rr = Math.hypot(dx - s * ax, dy - s * ay, dz - s * az);
      if (Math.abs(s) > R2 || rr > 0.13) continue;   // 太远，不碰
      pair[v] = ps;
      A[v] = wu / ps;
      act[v] = 1;
      cnt++;
      /* 离肘超过 R1 的一律钉死（Dirichlet 边界），只让中间那段流动 */
      if (Math.abs(s) > R1) fix[v] = 1;
    }
    if (!cnt) continue;
    const A0 = new Float32Array(A);   // R67：出厂权重比例（插值基准）
    const B = new Float32Array(A);
    for (let it = 0; it < SM; it++) {
      for (let v = 0; v < n; v++) {
        if (!act[v] || fix[v]) continue;
        let sum = 0, k = 0;
        for (let p = offs[v]; p < offs[v + 1]; p++) {
          const u = nb[p];
          if (!act[u]) continue;
          sum += B[u]; k++;
        }
        if (k) A[v] = 0.5 * B[v] + 0.5 * (sum / k);
      }
      B.set(A);
    }
    /* R67（2026-11-11）· 坡道强度插值开关。
     * 现象：p056「食指戳脸」这类**中等屈曲（~90°）+ 前臂横过身体**的姿势，
     *   左前臂靠肘一段出现一块暗灰凹坑（DoubleSide 下同样存在 → 不是面剔除，
     *   是坡道把这段表面拖进去了）。`__DOLL_EB=0` 完全关掉后凹坑消失，但肘部
     *   在 150° 屈曲时又会退化成硬折角 —— 两头都不对。
     * 所以这里保留坡道、但允许按比例与**出厂权重**插值：
     *   k=1 完全按坡道（当前行为，默认值，零回归）
     *   k=0 等同 __DOLL_EB=0
     *   中间值 = 坡道打多少折。
     * 开关：window.__ELB_K。 */
    const K = (typeof window !== "undefined" && window.__ELB_K !== undefined)
      ? Math.max(0, Math.min(1, Number(window.__ELB_K))) : 1;
    if (K < 1) {
      for (let v = 0; v < n; v++) {
        if (!act[v]) continue;
        A[v] = A0[v] * (1 - K) + A[v] * K;
      }
    }
    for (let v = 0; v < n; v++) {
      if (!act[v]) continue;
      const v4 = v * 4;
      const ps = pair[v];
      const wuN = ps * A[v], wlN = ps * (1 - A[v]);
      const cand = [];
      if (wuN > 1e-5) cand.push([ui, wuN]);
      if (wlN > 1e-5) cand.push([li, wlN]);
      for (let k = 0; k < 4; k++) {
        const bi = si[v4 + k], w = sw[v4 + k];
        if (bi === ui || bi === li || w <= 1e-5) continue;
        cand.push([bi, w]);
      }
      if (!cand.length) continue;
      cand.sort((a, b) => b[1] - a[1]);
      const top4 = cand.slice(0, 4);
      let sum = 0;
      for (const e of top4) sum += e[1];
      if (sum <= 1e-6) continue;
      for (let k = 0; k < 4; k++) {
        if (k < top4.length) { si[v4 + k] = top4[k][0]; sw[v4 + k] = top4[k][1] / sum; }
        else { si[v4 + k] = 0; sw[v4 + k] = 0; }
      }
    }
  }
  const out = { si, sw };
  _elbCache.set(SWP, out);
  return out;
}

const _dqMaskCache = new WeakMap();     // 旧全局行为（window.__DOLL_DQ_MASK === 1）
const _dqMaskZero = new WeakMap();      // 关闭态（window.__DOLL_DQ_MASK === 0）
const _dqMaskElbow = new WeakMap();     // 默认：严格肘部局部 DQ（仅 upperarm+lowerarm 骨对）
function dqMaskOf(SWP, doll) {
  /* ── 2026-12-20 · 严格肘部局部 DQ（Option A）─────────────────────────
   * 背景：R96 曾因旧版全局 aDqMask 覆盖 35.79% 顶点（脊柱/胸/颈/骨盆/大腿/手）
   * 造出胸前凹坑与最大 731mm 位移而全库关闭 DQ；但关闭后纯 LBS 在 90°~145°
   * 屈肘下体积必然塌陷（135° 时半径仅剩 66%，肘尖内缩 2.34cm 形成水平切口）。
   * 修法：默认仅对「upperarm_l+lowerarm_l / upperarm_r+lowerarm_r」骨对、且距
   * 肘关节 lowerarm.head 不超过 7.5cm（4.5→7.5cm smoothstep 淡出）的纯肘区顶点
   * 启用 DQ，并要求该骨对权重占比 > 0.85（0.85→1.0 淡入），彻底隔绝肩/躯干/手。
   * 开关：window.__DOLL_DQ_MASK = 0 全关（纯 LBS）；= 1 旧全局行为；默认仅肘部。 */
  const mode = (typeof window !== "undefined" && window.__DOLL_DQ_MASK !== undefined)
    ? Number(window.__DOLL_DQ_MASK) : 2;
  const cache = mode === 0 ? _dqMaskZero : (mode === 1 ? _dqMaskCache : _dqMaskElbow);
  let m = cache.get(SWP);
  if (m) return m;
  const n = SWP.sw.length / 4;
  m = new Float32Array(n);
  if (mode === 0) { cache.set(SWP, m); return m; }
  const ss = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  if (mode === 2 && doll && doll.positions && doll.boneIndex && doll.bones) {
    const R_IN = (typeof window !== "undefined" && window.__DOLL_DQ_ELB_IN !== undefined)
      ? Number(window.__DOLL_DQ_ELB_IN) : 0.045;
    const R_OUT = (typeof window !== "undefined" && window.__DOLL_DQ_ELB_OUT !== undefined)
      ? Number(window.__DOLL_DQ_ELB_OUT) : 0.075;
    const span = Math.max(1e-4, R_OUT - R_IN);
    const P = doll.positions;
    for (const side of ["_l", "_r"]) {
      const ui = doll.boneIndex["upperarm" + side];
      const li = doll.boneIndex["lowerarm" + side];
      if (ui === undefined || li === undefined) continue;
      const J = doll.bones[li].head;
      for (let v = 0; v < n; v++) {
        const v3 = v * 3;
        const dx = P[v3] - J[0], dy = P[v3 + 1] - J[1], dz = P[v3 + 2] - J[2];
        const d = Math.hypot(dx, dy, dz);
        if (d >= R_OUT) continue;
        const v4 = v * 4;
        let wu = 0, wl = 0;
        for (let k = 0; k < 4; k++) {
          const bi = SWP.si[v4 + k], w = SWP.sw[v4 + k];
          if (bi === ui) wu += w;
          else if (bi === li) wl += w;
        }
        const pairFrac = wu + wl;
        if (pairFrac <= 0.85) continue;
        const wDist = ss((R_OUT - d) / span);
        const wPair = ss((pairFrac - 0.85) / 0.15);
        const val = wDist * wPair;
        if (val > m[v]) m[v] = val;
      }
    }
    cache.set(SWP, m);
    return m;
  }
  for (let v = 0; v < n; v++) {
    let wmax = 0, wsum = 0;
    for (let k = 0; k < 4; k++) {
      const w = SWP.sw[v * 4 + k];
      wsum += w;
      if (w > wmax) wmax = w;
    }
    const b = wsum > 1e-6 ? 1 - wmax / wsum : 0;   // 0=单骨；0.5=两骨均分
    m[v] = ss((b - 0.10) / 0.20);
  }
  cache.set(SWP, m);
  return m;
}

const DQ_GLSL = /* glsl */`
attribute float aDqMask;
vec4 dqQmul(vec4 a, vec4 b) {
  return vec4(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
}
vec4 dqConj(vec4 q) { return vec4(-q.x, -q.y, -q.z, q.w); }
/* GLSL 列主序：m3[col][row]。下面按 three Quaternion.setFromRotationMatrix
   的数学记号（行,列）换算 —— 11-03 那次按行列直写，每根骨都成了逆旋转。 */
void dqMatToQ(mat4 m, out vec4 q) {
  mat3 m3 = mat3(m);
  float m11 = m3[0][0], m12 = m3[1][0], m13 = m3[2][0];
  float m21 = m3[0][1], m22 = m3[1][1], m23 = m3[2][1];
  float m31 = m3[0][2], m32 = m3[1][2], m33 = m3[2][2];
  float tr = m11 + m22 + m33;
  if (tr > 0.0) {
    float w = sqrt(tr + 1.0) * 0.5;
    q = vec4((m32 - m23) / (4.0 * w), (m13 - m31) / (4.0 * w), (m21 - m12) / (4.0 * w), w);
  } else if (m11 > m22 && m11 > m33) {
    float s = 2.0 * sqrt(1.0 + m11 - m22 - m33);
    q = vec4(0.25 * s, (m12 + m21) / s, (m13 + m31) / s, (m32 - m23) / s);
  } else if (m22 > m33) {
    float s = 2.0 * sqrt(1.0 + m22 - m11 - m33);
    q = vec4((m12 + m21) / s, 0.25 * s, (m23 + m32) / s, (m13 - m31) / s);
  } else {
    float s = 2.0 * sqrt(1.0 + m33 - m11 - m22);
    q = vec4((m13 + m31) / s, (m23 + m32) / s, 0.25 * s, (m21 - m12) / s);
  }
}
vec3 dqRotate(vec4 q, vec3 v) {
  return dqQmul(dqQmul(q, vec4(v, 0.0)), dqConj(q)).xyz;
}
`;
const DQ_SKIN = /* glsl */`
vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
vec4 skinned = vec4( 0.0 );
skinned += boneMatX * skinVertex * skinWeight.x;
skinned += boneMatY * skinVertex * skinWeight.y;
skinned += boneMatZ * skinVertex * skinWeight.z;
skinned += boneMatW * skinVertex * skinWeight.w;
vec3 lbsPos = ( bindMatrixInverse * skinned ).xyz;
transformed = lbsPos;
if ( aDqMask > 0.001 ) {
  vec4 qA; dqMatToQ(boneMatX, qA);
  vec4 qB; dqMatToQ(boneMatY, qB);
  vec4 qC; dqMatToQ(boneMatZ, qC);
  vec4 qD; dqMatToQ(boneMatW, qD);
  vec4 qdA = 0.5 * dqQmul(vec4(boneMatX[3].xyz, 0.0), qA);
  vec4 qdB = 0.5 * dqQmul(vec4(boneMatY[3].xyz, 0.0), qB);
  vec4 qdC = 0.5 * dqQmul(vec4(boneMatZ[3].xyz, 0.0), qC);
  vec4 qdD = 0.5 * dqQmul(vec4(boneMatW[3].xyz, 0.0), qD);
  vec4 qr = qA * skinWeight.x;
  vec4 qd = qdA * skinWeight.x;
  if (skinWeight.y > 0.0) { float s = dot(qA, qB) < 0.0 ? -1.0 : 1.0; qr += qB * (s * skinWeight.y); qd += qdB * (s * skinWeight.y); }
  if (skinWeight.z > 0.0) { float s = dot(qA, qC) < 0.0 ? -1.0 : 1.0; qr += qC * (s * skinWeight.z); qd += qdC * (s * skinWeight.z); }
  if (skinWeight.w > 0.0) { float s = dot(qA, qD) < 0.0 ? -1.0 : 1.0; qr += qD * (s * skinWeight.w); qd += qdD * (s * skinWeight.w); }
  float ql = length(qr);
  if (ql > 1e-7) {
    qr /= ql; qd /= ql;
    vec3 dqLocal = dqRotate(qr, skinVertex.xyz) + 2.0 * dqQmul(qd, dqConj(qr)).xyz;
    vec3 dqWorld = ( bindMatrixInverse * vec4( dqLocal, 1.0 ) ).xyz;
    transformed = mix( lbsPos, dqWorld, aDqMask );
  }
}
`;

/* ── 网格细分（SUB-01 · 2026-11-10）─────────────────────────────────
 * 出厂网格沿骨轴大约 1cm 一环（肘区实测 20~30 顶点/1cm 全周）。
 * 150° 屈曲时内侧要压缩 ~7cm 弧长，靠 10 环去折，每环折 15° —— 折出来的是
 * **硬棱和台阶**，视觉上就是「不圆润」，还会在内外表面互相穿过的地方裂出小孔。
 * 权重怎么调都救不了：这是每环只有一个采样点的问题。
 * 所以这里做一次线性 4-1 细分（每个三角拆 4 个），顶点数 ×3.2：
 *   位置/UV/权重都是两端平均，权重再取 top4 归一 —— 不改骨骼、不改索引语义。
 * 开关：window.__DOLL_SUB = 0 关闭（回退到原网格，A/B 用）。 */
const _subCache = new WeakMap();
function subdivideDoll(doll) {
  const cached = _subCache.get(doll);
  if (cached) return cached;
  const NV = doll.vertexCount;
  const P = doll.positions, UV = doll.uvs, SI = doll.skinIndices, SW = doll.skinWeights;
  const idx = doll.indices;
  const outP = new Float32Array(NV * 3);
  const outUV = new Float32Array(NV * 2);
  const outSI = new Uint16Array(NV * 4);
  const outSW = new Float32Array(NV * 4);
  outP.set(P.subarray(0, NV * 3));
  outUV.set(UV.subarray(0, NV * 2));
  outSI.set(SI.subarray(0, NV * 4));
  outSW.set(SW.subarray(0, NV * 4));
  let np = NV, cap = NV * 6;
  let bufP = new Float32Array(cap * 3), bufUV = new Float32Array(cap * 2);
  let bufSI = new Uint16Array(cap * 4), bufSW = new Float32Array(cap * 4);
  bufP.set(outP); bufUV.set(outUV); bufSI.set(outSI); bufSW.set(outSW);
  /* 边中点：位置/UV/权重都取两端平均（线性细分，原顶点不动） */
  const addMid = (a, b) => {
    if (np >= cap) {
      cap *= 2;
      const gp = new Float32Array(cap * 3); gp.set(bufP); bufP = gp;
      const gu = new Float32Array(cap * 2); gu.set(bufUV); bufUV = gu;
      const gs = new Uint16Array(cap * 4); gs.set(bufSI); bufSI = gs;
      const gw = new Float32Array(cap * 4); gw.set(bufSW); bufSW = gw;
    }
    const i = np++;
    for (let c = 0; c < 3; c++) bufP[i * 3 + c] = 0.5 * (P[a * 3 + c] + P[b * 3 + c]);
    for (let c = 0; c < 2; c++) bufUV[i * 2 + c] = 0.5 * (UV[a * 2 + c] + UV[b * 2 + c]);
    /* 权重：两端的 4 格合并成 8 格再取 top4 归一 */
    const map = new Map();
    for (let k = 0; k < 4; k++) {
      for (const [v, f] of [[a, 0.5], [b, 0.5]]) {
        const bi = SI[v * 4 + k], w = SW[v * 4 + k];
        if (w > 0) map.set(bi, (map.get(bi) || 0) + w * f);
      }
    }
    const arr = [...map.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
    let s = 0;
    for (const e of arr) s += e[1];
    for (let k = 0; k < 4; k++) {
      bufSI[i * 4 + k] = k < arr.length ? arr[k][0] : 0;
      bufSW[i * 4 + k] = k < arr.length && s > 0 ? arr[k][1] / s : 0;
    }
    return i;
  };
  const emap = new Map();
  const mid = (a, b) => {
    const k = a < b ? a * NV + b : b * NV + a;
    let m = emap.get(k);
    if (m === undefined) { m = addMid(a, b); emap.set(k, m); }
    return m;
  };
  const nTri = idx.length / 3;
  const ni = new Uint32Array(nTri * 12);
  let o = 0;
  for (let t = 0; t < nTri; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    ni[o++] = a; ni[o++] = ab; ni[o++] = ca;
    ni[o++] = ab; ni[o++] = b; ni[o++] = bc;
    ni[o++] = ca; ni[o++] = bc; ni[o++] = c;
    ni[o++] = ab; ni[o++] = bc; ni[o++] = ca;
  }
  const view = Object.create(doll);
  view.vertexCount = np;
  view.positions = bufP.subarray(0, np * 3);
  view.uvs = bufUV.subarray(0, np * 2);
  view.skinIndices = bufSI.subarray(0, np * 4);
  view.skinWeights = bufSW.subarray(0, np * 4);
  view.indices = ni;
  view.triCount = nTri * 4;
  view.__subdivided = true;
  _subCache.set(doll, view);
  _subCache.set(view, view);
  return view;
}

/* ═══════ DELTA-MUSH-01 · 关节塌陷的最后一道修 ═══════
 * 2026-11-10 用户第 N 次报「胳膊一点不圆润」。DQ / 权重平滑 / 细分都只能减轻
 * 线性蒙皮的塌陷，不能消除：弯曲到 130°+ 时表面必然回折，外侧被拉成刀面。
 *
 * Delta Mush（Le & Lewis, SIGGRAPH 2015）是业界处理这个的标准做法：
 *   1) 在 rest 形状上算「细节」 delta = p − smooth(p)；
 *   2) 每帧对**蒙皮结果**做同样的拉普拉斯平滑，得到光滑的骨架形状；
 *   3) 输出 = 光滑形状 + delta，细节原样回贴。
 * 它不改变蒙皮本身，等于「把塌陷揉圆，再把表面细节还回去」。
 *
 * 这里的实现走 GPU 之外的**修正层**：CPU 只算手臂顶点的偏移量，
 * 写进 aCorr 属性，着色器在 skinning 之后加上去。这样：
 *   · 不动原蒙皮路径（DQ/LBS 照旧），出问题一关就回到原样；
 *   · 只对手臂顶点计算（约全模型的 1/5），每帧开销可控。
 * 开关：window.__DOLL_DM = 0 关闭；__DOLL_DM_IT 调平滑轮数（默认 2）。
 */
function makeDeltaMush(mesh, rig) {
  const geo = mesh.geometry;
  const pos = geo.getAttribute("position");
  const idx = geo.index;
  const sIA = geo.getAttribute("skinIndex");
  const sWA = geo.getAttribute("skinWeight");
  if (!pos || !idx || !sIA || !sWA || !mesh.skeleton) return null;

  const n = pos.count;
  const IA = idx.array;

  /* ── 邻接表（CSR，允许重复邻居：均匀重复等价于加权，省掉去重成本）── */
  const deg = new Int32Array(n);
  for (let i = 0; i < IA.length; i += 3) {
    deg[IA[i]] += 2; deg[IA[i + 1]] += 2; deg[IA[i + 2]] += 2;
  }
  const off = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
  const nb = new Int32Array(off[n]);
  const cur = off.slice(0, n);
  for (let i = 0; i < IA.length; i += 3) {
    const a = IA[i], b = IA[i + 1], c = IA[i + 2];
    nb[cur[a]++] = b; nb[cur[a]++] = c;
    nb[cur[b]++] = c; nb[cur[b]++] = a;
    nb[cur[c]++] = a; nb[cur[c]++] = b;
  }

  /* ── 只挑「主导骨是手臂」的顶点：躯干/腿不参与，避免把衣服褶皱揉平 ── */
  const bn = mesh.skeleton.bones;
  const BODY = /^(pelvis|spine|neck|head|thigh|calf|foot|ball|root)/;
  const isArm = new Uint8Array(bn.length);
  for (let i = 0; i < bn.length; i++) {
    const nm = (bn[i] && bn[i].name) || "";
    isArm[i] = nm && !BODY.test(nm) ? 1 : 0;
  }
  const vids = [];
  for (let v = 0; v < n; v++) {
    const i4 = v * 4;
    let dw = 0, dom = 0;
    for (let k = 0; k < 4; k++) {
      const w = sWA.array[i4 + k];
      if (w > dw) { dw = w; dom = sIA.array[i4 + k]; }
    }
    if (isArm[dom]) vids.push(v);
  }
  const m = vids.length;
  if (!m) return null;
  const vid = new Int32Array(m);
  for (let i = 0; i < m; i++) vid[i] = vids[i];

  const A3 = new Float32Array(n * 3);   // 反复复用的两块缓冲
  const B3 = new Float32Array(n * 3);
  const DELTA = new Float32Array(n * 3);
  const CORR = new Float32Array(n * 3);

  const smoothInto = (src, dst) => {
    for (let i = 0; i < m; i++) {
      const v = vid[i];
      let sx = 0, sy = 0, sz = 0, c = 0;
      for (let j = off[v], j1 = off[v + 1]; j < j1; j++) {
        const u = nb[j] * 3;
        sx += src[u]; sy += src[u + 1]; sz += src[u + 2]; c++;
      }
      const v3 = v * 3;
      if (c) { dst[v3] = sx / c; dst[v3 + 1] = sy / c; dst[v3 + 2] = sz / c; }
      else { dst[v3] = src[v3]; dst[v3 + 1] = src[v3 + 1]; dst[v3 + 2] = src[v3 + 2]; }
    }
  };

  /* ── 1) rest 细节：delta = p − smooth(p) ── */
  const iterOf = () => (typeof window !== "undefined" && window.__DOLL_DM_IT !== undefined
    ? Math.max(1, Math.min(8, Number(window.__DOLL_DM_IT))) : 2);
  for (let i = 0; i < m; i++) {
    const v = vid[i] * 3;
    A3[v] = pos.getX(vid[i]); A3[v + 1] = pos.getY(vid[i]); A3[v + 2] = pos.getZ(vid[i]);
  }
  /* 邻居可能在手臂集合外，先补齐全量 rest 位置 */
  for (let v = 0; v < n; v++) {
    A3[v * 3] = pos.getX(v); A3[v * 3 + 1] = pos.getY(v); A3[v * 3 + 2] = pos.getZ(v);
  }
  let src = A3, dst = B3;
  const IT = iterOf();
  for (let it = 0; it < IT; it++) { smoothInto(src, dst); const t = src; src = dst; dst = t; }
  for (let i = 0; i < m; i++) {
    const v = vid[i] * 3;
    DELTA[v] = A3[v] - src[v];
    DELTA[v + 1] = A3[v + 1] - src[v + 1];
    DELTA[v + 2] = A3[v + 2] - src[v + 2];
  }

  /* ── aCorr 属性（其余顶点恒 0，着色器里加 0 等于没加）── */
  const attr = new THREE.BufferAttribute(CORR, 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aCorr", attr);

  const _v = new THREE.Vector3();
  let dirty = true;
  const run = () => {
    if (typeof window === "undefined" || window.__DOLL_DM !== 1) return;   /* 默认关：辅助骨已解决，DM 会抹掉解剖起伏 */
    const it = iterOf();
    /* 2) 当前蒙皮结果 */
    for (let i = 0; i < m; i++) {
      const v = vid[i];
      _v.fromBufferAttribute(pos, v);
      mesh.applyBoneTransform(v, _v);
      const v3 = v * 3;
      A3[v3] = _v.x; A3[v3 + 1] = _v.y; A3[v3 + 2] = _v.z;
    }
    /* 3) 平滑 → 光滑形状 */
    src = A3; dst = B3;
    for (let it2 = 0; it2 < it; it2++) { smoothInto(src, dst); const t = src; src = dst; dst = t; }
    /* 4) 修正量 = 光滑形状 + 细节 − 原位置 */
    for (let i = 0; i < m; i++) {
      const v3 = vid[i] * 3;
      CORR[v3] = src[v3] + DELTA[v3] - A3[v3];
      CORR[v3 + 1] = src[v3 + 1] + DELTA[v3 + 1] - A3[v3 + 1];
      CORR[v3 + 2] = src[v3 + 2] + DELTA[v3 + 2] - A3[v3 + 2];
    }
    attr.needsUpdate = true;
  };
  return {
    run,
    invalidate: () => { dirty = true; },
    rebuild: () => { dirty = true; },
    count: m,
  };
}

/* ═══════ ELBOW-HELPER-BONE-01 · 让肘部真正弯成弧 ═══════
 * 2026-11-10：DQ / 权重平滑 / 细分 / 体积 morph / Delta Mush 全试过，肘部在
 * 130°+ 屈曲时仍然是一个「折角 + 圆盘底」——因为整条手臂只有 上臂/前臂 两套
 * 旋转，混合区所有顶点被这两套大角度旋转拉扯，外侧必然被拉平。
 *
 * 标准 rigging 解法是加一根**辅助骨（helper bone）**：夹在上臂与前臂之间，
 * 旋转取两者的一半。这样弯折被摊成「上臂→半角→前臂」两段，外侧形成两个圆弧，
 * 而不是一个死折。业界（Unreal / Maya / 游戏角色）都用这个。
 *
 * 实现要点（不改骨骼层级、不动 FK/IK/出图关键点）：
 *   · 新建 bone「elbow_l / elbow_r」，父级挂 upperarm，局部位置 = 肘点；
 *   · 追加进 skeleton.bones（必须在 mesh.bind 之前，否则 boneInverses 不匹配）；
 *   · 权重：混合区 t∈(0,1) 的顶点按 4t(1-t)·K 分一份给辅助骨（t=0.5 处最多）；
 *   · 每帧 quaternion = slerp(rest 相对旋转, 当前相对旋转, 0.5)。
 * 只影响 mesh 渲染，骨骼线 / 出图关键点完全不变。
 * 2026-11-10（GPT 裁定「目标卡专属修正」）：两根辅助骨改为**常驻** —— 每具 rig
 * 都建，但默认零权重，对输出没有任何影响（零权重顶点等价于 LBS 原结果）。
 * 是否真的分配权重由**卡片级配置**决定：setSkinCorrection(mesh, cfg)。
 * window.__ELB_BONE = 0 仍然保留，作为整条链路的硬开关（回归对比 / 出问题时一键关）。
 */
function buildElbowHelperBones(rig) {
  const out = {};
  if (typeof window !== "undefined" && window.__ELB_BONE === 0) return out;
  if (!rig || !rig.byName || !rig.bones || !rig.bones.length) return out;
  rig.bones[0].updateMatrixWorld(true);
  for (const side of ["l", "r"]) {
    const up = rig.byName["upperarm_" + side];
    const lo = rig.byName["lowerarm_" + side];
    if (!up || !lo) continue;
    const eb = new THREE.Bone();
    eb.name = "elbow_" + side;
    const p = new THREE.Vector3().setFromMatrixPosition(lo.matrixWorld);
    up.worldToLocal(p);
    eb.position.copy(p);
    eb.quaternion.identity();
    up.add(eb);
    up.updateMatrixWorld(true);
    /* ⚠ 常驻后必须补 inverse bind matrix：Skeleton.update() 按 index 取
       boneInverses[i]，少一项直接抛错（原来默认关，这个洞一直没暴露）。
       辅助骨的 bind 姿态 = 建骨当下的 rest 世界矩阵（quaternion 恒为单位）。 */
    rig.skeleton.bones.push(eb);
    rig.skeleton.boneInverses.push(new THREE.Matrix4().copy(eb.matrixWorld).invert());
    rig.byName[eb.name] = eb;
    out[side] = { eb, qRest: lo.quaternion.clone(), lo };
  }
  return out;
}

/** 把上臂/前臂的权重分一份给辅助骨（权重和守恒）
 *  cfg = { k, win, sm }：卡片级配置；不传则退回 window 开关 / 默认值。
 *  ⚠ 只从**基础权重**上分配（调用方保证传入的是 base 副本），禁止在上一次结果上叠加。 */
function applyElbowHelperWeights(SW, doll, ebIdx, geo, meshBoneCount, cfg) {
  if (!ebIdx || ebIdx.l === undefined || ebIdx.r === undefined) return 0;
  const K = (cfg && cfg.k !== undefined) ? Number(cfg.k)
    : (typeof window !== "undefined" && window.__ELB_BONE_K !== undefined)
      ? Number(window.__ELB_BONE_K) : 0.9;
  if (!(K > 0)) return 0;
  /* 沿骨轴的影响半宽（米）。默认 5cm。 */
  const WIN = (cfg && cfg.win !== undefined) ? Number(cfg.win) : 0.05;
  const n = SW.sw.length / 4;
  const si = SW.si, sw = SW.sw;
  const UL = doll.boneIndex["upperarm_l"], LL = doll.boneIndex["lowerarm_l"];
  const UR = doll.boneIndex["upperarm_r"], LR = doll.boneIndex["lowerarm_r"];
  /* 肘点 + 前臂轴（bind 空间），用于把辅助骨权重限制在肘附近 */
  const axisOf = (li) => {
    const L = doll.bones[li];
    const a = [L.head[0], L.head[1], L.head[2], 0, 0, 0];
    let x = L.tail[0] - L.head[0], y = L.tail[1] - L.head[1], z = L.tail[2] - L.head[2];
    const l = Math.hypot(x, y, z) || 1;
    a[3] = x / l; a[4] = y / l; a[5] = z / l;
    return a;
  };
  const axL = axisOf(LL), axR = axisOf(LR);
  let touched = 0;
  for (let v = 0; v < n; v++) {
    const i4 = v * 4;
    let wuL = 0, wlL = 0, wuR = 0, wlR = 0;
    for (let k = 0; k < 4; k++) {
      const bi = si[i4 + k], w = sw[i4 + k];
      if (!w) continue;
      if (bi === UL) wuL += w; else if (bi === LL) wlL += w;
      else if (bi === UR) wuR += w; else if (bi === LR) wlR += w;
    }
    const totL = wuL + wlL, totR = wuR + wlR;
    const side = totL >= totR ? "l" : "r";
    const tot = Math.max(totL, totR);
    if (tot < 1e-4) continue;
    const wl = side === "l" ? wlL : wlR;
    const t = Math.min(1, Math.max(0, wl / tot));
    /* 窄化 ①：t 的二次钟形 */
    const bell = 4 * t * (1 - t);
    let wb = bell * bell * K;
    /* 窄化 ②：只允许肘点附近 ±5cm 参与（混合带 13cm，上臂中段也被算成 t≈0.5，
       一给辅助骨就被半角旋转带走 → 上臂塌出一条竖沟。按骨轴距离再切一刀）。 */
    {
      const ax = side === "l" ? axL : axR;
      const p3 = v * 3;
      const dx = doll.positions[p3] - ax[0], dy = doll.positions[p3 + 1] - ax[1], dz = doll.positions[p3 + 2] - ax[2];
      const along = Math.abs(dx * ax[3] + dy * ax[4] + dz * ax[5]);
      const win = along <= WIN ? 1 : Math.max(0, 1 - (along - WIN) / WIN);
      wb *= win;
    }
    if (wb < 2e-3) continue;
    const eIdx = ebIdx[side];
    /* 候选：上臂/前臂按 (1−wb) 缩，辅助骨拿 tot·wb，其它骨原样 */
    const cand = [];
    let eW = tot * wb;
    for (let k = 0; k < 4; k++) {
      const bi = si[i4 + k], w = sw[i4 + k];
      if (!w) continue;
      if (bi === UL || bi === LL || bi === UR || bi === LR) {
        if (bi === (side === "l" ? UL : UR) || bi === (side === "l" ? LL : LR)) cand.push([bi, w * (1 - wb)]);
      } else cand.push([bi, w]);
    }
    cand.push([eIdx, eW]);
    cand.sort((a, b) => b[1] - a[1]);
    const top = cand.slice(0, 4);
    let sum = 0;
    for (const e of top) sum += e[1];
    if (sum <= 1e-6) continue;
    for (let k = 0; k < 4; k++) {
      if (k < top.length) { si[i4 + k] = top[k][0]; sw[i4 + k] = top[k][1] / sum; }
      else { si[i4 + k] = 0; sw[i4 + k] = 0; }
    }
    touched++;
  }
  /* ── 权重场网格平滑 ──
     解析式分配（钟形 + 位置窗）会在窗口边界留下断层：刚测过，R1 缩到 6cm 时
     肘部直接撕出破洞。这里在网格上做几轮邻域平均，把断层抹平 —— 这是
     rigging 里「weight smoothing」的等价操作，也是辅助骨能用的前提。 */
  if (geo && geo.index) {
    const IA = geo.index.array;
    const ROUNDS = Math.round((cfg && cfg.sm !== undefined) ? Number(cfg.sm)
      : (typeof window !== "undefined" && window.__ELB_BONE_SM !== undefined)
        ? Number(window.__ELB_BONE_SM) : 6);
    if (ROUNDS > 0) {
      const nV = sw.length / 4;
      const B = (meshBoneCount || 64);
      const armV = [];
      for (let v = 0; v < nV; v++) {
        let has = 0;
        for (let k = 0; k < 4; k++) {
          const bi = si[v * 4 + k];
          if ((bi === UL || bi === LL || bi === UR || bi === LR) && sw[v * 4 + k] > 0.15) { has = 1; break; }
        }
        if (has) armV.push(v);
      }
      const nbTmp = new Map();
      for (let i = 0; i < IA.length; i += 3) {
        const a0 = IA[i], b0 = IA[i + 1], c0 = IA[i + 2];
        for (const [x, y] of [[a0, b0], [a0, c0], [b0, a0], [b0, c0], [c0, a0], [c0, b0]]) {
          let arr = nbTmp.get(x); if (!arr) nbTmp.set(x, (arr = []));
          arr.push(y);
        }
      }
      const acc = new Float32Array(B + 8);
      const si2 = new Uint16Array(si.length), sw2 = new Float32Array(sw.length);
      si2.set(si); sw2.set(sw);
      for (let it = 0; it < ROUNDS; it++) {
        for (let i = 0; i < armV.length; i++) {
          const v = armV[i];
          acc.fill(0);
          let tot = 0;
          for (let k = 0; k < 4; k++) {
            const bi = si2[v * 4 + k], w = sw2[v * 4 + k];
            if (w > 0) { acc[bi] += w * 2; tot += w * 2; }   // 自身权重加倍，避免过度扩散
          }
          const nb = nbTmp.get(v);
          if (nb) for (let j = 0; j < nb.length; j++) {
            const u = nb[j];
            for (let k = 0; k < 4; k++) {
              const bi = si2[u * 4 + k], w = sw2[u * 4 + k];
              if (w > 0) { acc[bi] += w; tot += w; }
            }
          }
          if (tot <= 1e-6) continue;
          /* 取前 4 大 */
          const best = [];
          for (let bi = 0; bi < acc.length; bi++) {
            if (acc[bi] > 1e-5) best.push([bi, acc[bi]]);
          }
          best.sort((x, y) => y[1] - x[1]);
          const top = best.slice(0, 4);
          let sum = 0;
          for (const e of top) sum += e[1];
          for (let k = 0; k < 4; k++) {
            if (k < top.length) { si[v * 4 + k] = top[k][0]; sw[v * 4 + k] = top[k][1] / sum; }
            else { si[v * 4 + k] = 0; sw[v * 4 + k] = 0; }
          }
        }
        /* 交错平滑：每轮把结果作为下一轮输入 */
        si2.set(si); sw2.set(sw);
      }
    }
  }

  return touched;
}

/** 造蒙皮网格 */
export function buildDollMesh(doll, rig, opts = {}) {
  /* 默认关：细分能增加面密度，但实测它并不能消掉肘内侧的「回折内壁显形」
     （那个是折叠本身，不是采样不足），先留开关备查。 */
  if (typeof window === "undefined" || window.__DOLL_SUB !== 0) doll = subdivideDoll(doll);
  const geo = new THREE.BufferGeometry();
  /* ⚠️ 必须用**自己的副本**，不能直接把 doll.positions 交给 BufferAttribute 再原地改：
   * 同一个 doll 会被多个角色 / 缩略图渲染器反复 buildDollMesh，
   * 原地改共享数组会让「头颅收窄」被叠乘 N 次（第 3 个人物的头会细成一根）。
   * 副本也正好是下面「头颅宽深校正」的落点 —— 几何和 basePos 从这里分叉：
   * 几何 = 校正后的形状；basePos = 同一份校正后的副本，供体型滑块重算。 */
  const shaped = doll.positions.slice();
  /* 2026-11-01 用户拍板：**用原版底模，不许再自己雕刻**。
   * 「原版」就是 doll.v1.bin 里 MakeHuman 导出的那套网格 —— 肩线、胸、腰、胯、
   * 头宽深都是标准女性人体。之前 shapeHead 按「头宽 0.110H 比真人宽 24%」的
   * 数字硬收窄（0.80 → 0.88），收出来的是一张又窄又长的尖脸 + 削掉太阳穴，
   * 用户连说「哪有一点像人的样子」。数字对、观感错，那就信观感。
   * 函数定义留在下面不删，方便以后想对比时手动开着看；这里**不再调用**。 */
  // shapeHead(shaped, doll.vertexCount);
  geo.setAttribute("position", new THREE.BufferAttribute(shaped, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(doll.uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(doll.indices, 1));
  /* 肩区权重重建（见文件上方 SHOULDER / shoulderWeights 的注释）。
     ⚠️ 拿到的必须是**副本**：doll 是全局单例，233 张缩略图烘焙器共用同一个
     对象，任何写回都会被下一次 build 再叠一遍（11-03 那次「越改越塌」就是它）。*/
  const SWP = shoulderWeights(doll);
  /* 肘部混合带加宽（ELBOW-BLEND-01）：必须在 DQ 遮罩之前做 —— 遮罩是按权重
     混淆度算的，加宽混合带本身也会把更宽一圈顶点算进 DQ 区，这正是想要的。 */
  /* ELBOW-HELPER-BONE-01：必须在 mesh.bind 之前把辅助骨塞进 skeleton，
     否则 boneInverses 数量对不上，整个蒙皮会崩。 */
  const ELB = buildElbowHelperBones(rig);
  const EBP = elbowBlend(doll, SWP);
  const elbIdx = {
    l: ELB.l ? rig.skeleton.bones.indexOf(ELB.l.eb) : undefined,
    r: ELB.r ? rig.skeleton.bones.indexOf(ELB.r.eb) : undefined,
  };
  /* 2026-11-10（GPT 裁定）：辅助骨权重**不在 build 时施加**。
     常驻骨 + 零权重 = 与原行为逐字节一致（全库 247 张默认输出不变）；
     真正分配发生在切卡时 setSkinCorrection(mesh, cfg)，每次都从 base 副本重算。 */
  if (ELB.l || ELB.r) {
    rig._elb = ELB;
    /* 半角系数：GPT 裁定本轮保留 0.5，只作为卡片级可调项暴露（rig._elbHalf）。 */
    rig._elbHalf = 0.5;
    const _q = new THREE.Quaternion();
    rig._elbTick = () => {
      const h = (rig._elbHalf === undefined) ? 0.5 : rig._elbHalf;
      for (const side of ["l", "r"]) {
        const e = ELB[side];
        if (!e) continue;
        _q.copy(e.qRest).slerp(e.lo.quaternion, h);
        e.eb.quaternion.copy(_q);
      }
    };
  }
  const weights = EBP.sw;
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(EBP.si, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  /* ELBOW-DQ-01：混合区强度遮罩（0=纯 LBS，1=满 DQ）。见文件上方 DQ_SKIN 注释。
     遮罩由**权重**算，不依赖顶点位置 → 后面 applyShape 改体型不用重算。 */
  geo.setAttribute("aDqMask", new THREE.Float32BufferAttribute(dqMaskOf(EBP, doll), 1));
  /* 顶点色：紧身衣靠它区分「皮肤 / 布料」。先全填 1（= 不改变材质本色），
     真正的颜色由下面 setSuit 写。没开紧身衣时它就是一块无副作用的乘子。 */
  const suitColorAttr = new THREE.Float32BufferAttribute(new Float32Array(doll.vertexCount * 3).fill(1), 3);
  geo.setAttribute("color", suitColorAttr);
  // 模型里没带法线，自己算（不然光照是错的）
  geo.computeVertexNormals();

  const pl = plasterMaps();
  const material = new THREE.MeshStandardMaterial({
    /* 2026-11-01 换上釉白瓷（用户拿白色时装人偶对标：「和图二差太远了」）。
     * 上一版是 0xded8cc 米黄 + roughness 0.95 —— 实测胸腹只有 116/255、
     * 手 102 且偏蓝，整具人偶是一坨灰绿泥巴。三个数字各自的作用：
     *   · color 0xf6f5f2（冷白，不是米黄）：底子在 240 档才有「白」的资格；
     *   · roughness 0.42（不是 0.95）：0.95 是**没有高光**，球面看不出曲率，
     *     所以看着像泥塑；0.42 才有肩头、胸上、大腿前那一圈宽而柔的亮带；
     *   · bumpScale 0.05（原 0.28）：0.28 的颗粒在 400px 的画布上是脏斑，
     *     不是「石膏气孔」—— 对标图那种干净表面基本要看不见颗粒。 */
    color: opts.color !== undefined ? opts.color : 0xf6f5f2,
    roughness: 0.42,
    metalness: 0.0,
    vertexColors: true,            // 2026-10-31 紧身衣：靠顶点色分皮肤/布料
    bumpMap: pl.bump,
    bumpScale: 0.05,
    roughnessMap: pl.rough,
    /* ⚠️ 2026-10-15：「画框的时候缺失了人偶身体吗」的根因。
       抬臂 / 横抬这类极端姿态下，上臂那几个三角形**绕序会翻**（蒙皮把面转成了背面），
       默认的 FrontSide 把它们整段剔掉 —— 画面上就是「抬起的手臂只剩一根骨骼线、
       没有肉体」，而缩略图（同样几何、另一个渲染器/机位）看着是好的。
       改成双面渲染：从里面也能看见，这种「缺一块」就彻底没了。
       代价只是多画一遍背面，可忽略。 */
    /* 2026-11-10：肘部 150° 屈曲时内侧表面会回折，DoubleSide 把翻过去的内壁
       也画出来 —— 那就是用户看到的「空心袖口 / 椭圆洞」。改成只画正面后，
       穿过折痕看到的是肢体另一侧的正面，视觉上是连续实体。
       window.__DOLL_FRONT = 0 可退回双面（半身裁切要看到截面时用）。 */
    wireframe: (typeof window !== "undefined" && window.__DOLL_WIRE === 1),
    side: (typeof window !== "undefined" && window.__DOLL_FRONT === 0)
      ? THREE.DoubleSide : THREE.FrontSide,
    /* ⚠️ 2026-10-31 自阴影踩到的坑：开了 shadowMap 之后，`side: DoubleSide` 会让
     * three 用双面去渲染阴影深度图 —— 背面也往深度图里写，正面就被自己的背面"挡住"，
     * 表现为脖子、前臂、手指上成片的**点状条纹（acne）**，整具人偶发灰发脏。
     * `shadowSide = FrontSide` 让它只拿正面投深度，条纹立刻消失。
     * 注意：这不影响渲染面（还是双面），只影响阴影深度那一趟。 */
    shadowSide: THREE.FrontSide,
  });

  /* ELBOW-DQ-01 注入：替换 <skinning_vertex>。
     opts.dq === 0 或 window.__DOLL_DQ === 0 → 不注入，走原 LBS（A/B 用）。
     DELTA-MUSH-01：蒙皮算完后再加上 CPU 算好的修正量 aCorr（见 makeDeltaMush）。 */
  const dqOn = opts.dq !== 0 && !(typeof window !== "undefined" && window.__DOLL_DQ === 0);
  const DM_DECL = "\nattribute vec3 aCorr;\n";
  const DM_ADD = "\n  transformed += aCorr;\n";
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>" + DM_DECL + (dqOn ? DQ_GLSL : ""))
      .replace("#include <skinning_vertex>", (dqOn ? DQ_SKIN : "#include <skinning_vertex>") + DM_ADD);
  };
  material.customProgramCacheKey = () => (dqOn ? "doll-dq-dm-v1" : "doll-lbs-dm-v1");

  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.frustumCulled = false; // 蒙皮后包围盒不准，关掉剔除免得被误裁
  mesh.add(rig.bones[0]);
  mesh.bind(rig.skeleton);

  /* S12 · ELBOW-NORM-01：把 morph 引起的法线变化也送进 GPU。
     延迟到 build 末尾计算，因为后面可能还会 applyShape()（紧身衣 / 体型参数）
     改顶点并 computeVertexNormals()，那时才算才有正确的 bind 基准。 */
  let rebuildElbowNormals = null;

  /* ═══════ 肘关节体积补偿（S10 ELBOW-VOL-01 → S11 ELBOW-VOL-02）═══════
   * S11 只读诊断（S11/work/s11_bin.mjs、s11_runtime.mjs、s11_axis.mjs、s11_wdiff.mjs）：
   *   A 网格：0 非流形、0 重复顶点、肘/二头肌 0 sliver；76 条边界边全在头部 → 拓扑无罪。
   *   B 权重：肘部运行态与原厂逐边完全一致 → S10 的「LBS 关节体积塌陷」结论成立。
   *     但 shoulderWeights 把二头肌 326/460 顶点改出 264 条新增跳变边（见上方
   *     BICEPS-SKIN-01），那是「肌肉阶梯」的根因，已单独修复。
   *   C S10 morph 三处硬缺陷（实测，非推测）：
   *     ① 基准漂移：静止 T01 / 肘 0° 时 influence 已是 0.19~0.225，并非 S10 报告
   *        所称的 0。base 在 build 时量一次，之后 retargeter 改了骨骼 → 常驻约
   *        1.3cm 膨胀，静止形状并不等同于 doll.v1.bin。
   *     ② 驱动角错：influence 用 2*acos(|q.w|) 的「总旋转角」，混入肩部旋转与扭转，
   *        且 |q.w| 把 >180° 折回。实测 肘0°→0.225、肘45°→0.088（反而更小）、
   *        肘90°→0.223、肘120°→0.365，抱头 125° 时 |q| 角却是 173° —— 与真实
   *        弯曲角非单调。改用「上臂/肘/腕三骨世界位置夹角」，实测与 FK bend 在
   *        19 组姿态上逐度一致；伸直归零、单调递增、天然排除扭转。
   *     ③ 方向 + 法线：原 delta 是沿径向整圈等比放大（最大 6.75cm），肘尖肘窝同向
   *        同幅，容易把肘撑成球；且 morph 只改 position、没有 morph normal，弯 120°
   *        时 576 个受影响顶点的法线误差 p50=13.6°、p90=90°、198 个 >20° —— 这是
   *        「表面阶梯 / 异常阴影」的着色根因。
   * 修法（保留 S10 的 2 个 morph target 与 __BUCHI_ELBOW_AMP 调参语义）：
   *   · delta 改为沿 **bind 法线**的法向偏移（一阶法线不变，规避 three 的
   *     morph-normal 缺失），不再整圈径向缩放；
   *   · 肘尖/肘窝按屈曲平面方向取不同权重，避免整圈鼓成球；
   *   · influence 由三点弯曲角 + smoothstep 驱动，伸直严格为 0。
   * ⚠ 骨骼 / FK / IK / 出图关键点 / 手部自由度 / 233 张素材一个都不动。 */
  {
    const dNV = doll.vertexCount;
    const NOR = geo.attributes.normal.array;   // 上面 computeVertexNormals() 已算好
    const OFS = (typeof window !== "undefined" && window.__BUCHI_S11_OFS !== undefined)
      ? Number(window.__BUCHI_S11_OFS) : 0.055;   // 满幅法向位移（m），A/B 可调
    /* S12：morph normal 的定标幅度。three r160 `morphnormal_vertex` 是加性的
       （morphTargetsRelative=true → morphTargetBaseInfluence=1），
       所以这里存的是「法线差值 / CAL」，GPU 再乘 influence 加回 N0。
       真实曲面法线 N(t) 对 t 非线性，只能选一个参照点定标。
       实测（06_S12/验收/s12_calibrate.json）：CAL=0.45（= 默认 AMP）时，
       influence=0.45 处误差 p50=0°/max=0.016°，工作区间 [0,0.45] 内 max 2.51°；
       而无 morph normal 时 t=0.45 的误差是 p50=12.6°/p90=21.3°/max=24.1°。
       CAL=0.35 低 t 略好但满幅有 2.73° 残留；CAL≥0.6 会明显发散。*/
    const CAL = (typeof window !== "undefined" && window.__BUCHI_S11_CAL !== undefined)
      ? Number(window.__BUCHI_S11_CAL) : 0.45;
    /* 影响半径（沿上臂轴的带度）。0.075 只覆盖肘前 7.5cm，实测把「坎」留在带上；
       2026-11-10 提到 0.13 让过渡从肘尖一直摊到上臂中段，弯折看起来是弧不是台阶。 */
    const RB = (typeof window !== "undefined" && window.__BUCHI_S11_R !== undefined)
      ? Number(window.__BUCHI_S11_R) : 0.13;
    const ASYM = (typeof window !== "undefined" && window.__BUCHI_S11_ASYM !== undefined)
      ? Number(window.__BUCHI_S11_ASYM) : 0.45;
    const morphs = [], morphNormals = [], elbowDeltas = [], elbowMeta = [];
    const IDX = geo.index.array;
    const ss = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
    for (const side of ["_l", "_r"]) {
      const ui = doll.boneIndex["upperarm" + side];
      const li = doll.boneIndex["lowerarm" + side];
      const hi = doll.boneIndex["hand" + side];
      if (ui === undefined || li === undefined || hi === undefined) continue;
      const U = doll.bones[ui], L = doll.bones[li];
      const ax = [U.tail[0] - U.head[0], U.tail[1] - U.head[1], U.tail[2] - U.head[2]];
      const La = Math.hypot(ax[0], ax[1], ax[2]) || 1;
      const au = [ax[0] / La, ax[1] / La, ax[2] / La];
      const bx = [L.tail[0] - L.head[0], L.tail[1] - L.head[1], L.tail[2] - L.head[2]];
      const Lb = Math.hypot(bx[0], bx[1], bx[2]) || 1;
      const al = [bx[0] / Lb, bx[1] / Lb, bx[2] / Lb];
      /* 屈曲平面法线 = au × al；bind 时两轴近共线则退化到 au × +Z。
         flex = n × au 指向肘窝（屈侧），反向为肘尖（伸侧）。 */
      let nx = au[1] * al[2] - au[2] * al[1];
      let ny = au[2] * al[0] - au[0] * al[2];
      let nz = au[0] * al[1] - au[1] * al[0];
      let nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-3) { nx = au[1]; ny = -au[0]; nz = 0; nl = Math.hypot(nx, ny, nz) || 1; }
      nx /= nl; ny /= nl; nz /= nl;
      const fx = ny * au[2] - nz * au[1];
      const fy = nz * au[0] - nx * au[2];
      const fz = nx * au[1] - ny * au[0];
      const fl = Math.hypot(fx, fy, fz) || 1;
      const flex = [fx / fl, fy / fl, fz / fl];
      const J = L.head;
      const delta = new Float32Array(dNV * 3);
      for (let v = 0; v < dNV; v++) {
        const v3 = v * 3, v4 = v * 4;
        /* 只碰主导骨是上臂/前臂的顶点：手贴胸时躯干的顶点不能跟着鼓 */
        let dom = -1, dw = 0;
        for (let k = 0; k < 4; k++) if (weights[v4 + k] > dw) { dw = weights[v4 + k]; dom = EBP.si[v4 + k]; }
        if (dom !== ui && dom !== li) continue;
        const dx = shaped[v3] - J[0], dy = shaped[v3 + 1] - J[1], dz = shaped[v3 + 2] - J[2];
        const along = dx * au[0] + dy * au[1] + dz * au[2];
        const t = Math.abs(along) / RB;
        if (t >= 1) continue;
        const bell = 1 - ss(t);
        const rx = dx - along * au[0], ry = dy - along * au[1], rz = dz - along * au[2];
        const rl = Math.hypot(rx, ry, rz) || 1;
        const fd = (rx * flex[0] + ry * flex[1] + rz * flex[2]) / rl;
        /* 肘窝侧少推（0.55）、肘尖侧推满（1.0），中间 smoothstep 过渡防折线 */
        const asym = 1 - ASYM * ss(Math.max(0, Math.min(1, (fd + 0.3) / 0.6)));
        const k = bell * asym * OFS;
        delta[v3] = NOR[v3] * k; delta[v3 + 1] = NOR[v3 + 1] * k; delta[v3 + 2] = NOR[v3 + 2] * k;
      }
      morphs.push(new THREE.Float32BufferAttribute(delta, 3));
      elbowDeltas.push(delta);
      morphNormals.push(new THREE.Float32BufferAttribute(new Float32Array(dNV * 3), 3));
      elbowMeta.push({ ui, li, hi });
    }
    if (morphs.length === 2) {
      geo.morphAttributes.position = morphs;
      geo.morphAttributes.normal = morphNormals;   // S12：加性法线 delta，与 position 同长度
      geo.morphTargetsRelative = true;    // r160：这是 BufferGeometry 的属性（不是 Mesh 的）
      mesh.morphTargetsRelative = true;   // attribute 里存的是 delta，不是绝对位置
      mesh.updateMorphTargets();

      /* S12 · ELBOW-NORM-01：由「本 target 满幅 CAL 位移后的位置」重算顶点法线，
         取 (N_cal − N0)/CAL 作为 morph normal delta。
         ⚠ 与 three computeVertexNormals 同口径：面法线按面积加权累加到三顶点再归一化。
         ⚠ 用 geo.attributes.position/normal 的**当前 array**，不是构建早期的快照 ——
           build 末尾 applyShape() 会原地改这两个 array。
         ⚠ r160 把 morph 打包进 DataArrayTexture，只在首次渲染填充一次；
           因此这里必须在 return mesh 之前填好，且不能在运行时 setShape 后重算
           （那样 CPU/GPU 会不一致）。运行时体型变化后的失配是 S10 起就有的既有
           语义（position delta 同样是构建时快照），S12 不扩大也不假装解决它。 */
      rebuildElbowNormals = () => {
        const P0 = geo.attributes.position.array;
        const N0 = geo.attributes.normal.array;
        const NVD = P0.length;
        for (let s = 0; s < 2; s++) {
          const D = elbowDeltas[s];
          const P1 = new Float32Array(NVD);
          for (let i = 0; i < NVD; i++) P1[i] = P0[i] + CAL * D[i];
          const acc = new Float32Array(NVD);
          for (let f = 0; f < IDX.length; f += 3) {
            const a = IDX[f] * 3, b2 = IDX[f + 1] * 3, c2 = IDX[f + 2] * 3;
            const e1x = P1[b2] - P1[a], e1y = P1[b2 + 1] - P1[a + 1], e1z = P1[b2 + 2] - P1[a + 2];
            const e2x = P1[c2] - P1[a], e2y = P1[c2 + 1] - P1[a + 1], e2z = P1[c2 + 2] - P1[a + 2];
            const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
            acc[a] += nx; acc[a + 1] += ny; acc[a + 2] += nz;
            acc[b2] += nx; acc[b2 + 1] += ny; acc[b2 + 2] += nz;
            acc[c2] += nx; acc[c2 + 1] += ny; acc[c2 + 2] += nz;
          }
          const out = morphNormals[s].array;
          for (let v = 0; v < dNV; v++) {
            const v3 = v * 3;
            const l = Math.hypot(acc[v3], acc[v3 + 1], acc[v3 + 2]) || 1;
            out[v3] = (acc[v3] / l - N0[v3]) / CAL;
            out[v3 + 1] = (acc[v3 + 1] / l - N0[v3 + 1]) / CAL;
            out[v3 + 2] = (acc[v3 + 2] / l - N0[v3 + 2]) / CAL;
          }
          morphNormals[s].needsUpdate = true;
        }
      };
      const _S = new THREE.Vector3(), _E = new THREE.Vector3(), _W = new THREE.Vector3();
      const _A = new THREE.Vector3(), _B = new THREE.Vector3();
      mesh.onBeforeRender = () => {
        /* 2026-11-10：DQ 打开时把体积补偿压到 0.12 —— 实测 150° 屈肘下
           AMP=0.45 会在肘尖顶出一个硬折角 + 缺口，而体积 DQ 已经守住了，
           这份 morph 是重复补偿。纯 LBS（__DOLL_DQ=0）仍保留原 0.45。 */
        const dqMaskMode = (typeof window !== "undefined" && window.__DOLL_DQ_MASK !== undefined)
          ? Number(window.__DOLL_DQ_MASK) : 2;
        const AMP = (typeof window !== "undefined" && window.__BUCHI_ELBOW_AMP !== undefined)
          ? Number(window.__BUCHI_ELBOW_AMP) : (dqOn && dqMaskMode !== 0 ? 0.12 : 0.45);
        for (let s = 0; s < 2; s++) {
          const m = elbowMeta[s];
          /* onBeforeRender 时 matrixWorld 已由 renderer 更新；直接取平移列，零分配 */
          _S.setFromMatrixPosition(rig.bones[m.ui].matrixWorld);
          _E.setFromMatrixPosition(rig.bones[m.li].matrixWorld);
          _W.setFromMatrixPosition(rig.bones[m.hi].matrixWorld);
          _A.subVectors(_S, _E); _B.subVectors(_W, _E);
          const la = _A.length(), lb = _B.length();
          let c = (la > 1e-9 && lb > 1e-9) ? _A.dot(_B) / (la * lb) : 1;
          c = Math.max(-1, Math.min(1, c));
          const bend = Math.PI - Math.acos(c);   // 伸直=0，随弯曲单调增大；扭转不改变骨位置
          const t = ss(Math.max(0, Math.min(1, (bend - 0.15) / 1.95)));
          mesh.morphTargetInfluences[s] = t * AMP;
        }
      };
    }
  }

  /* ── 体型：按蒙皮权重做「径向膨胀」/「收细」（2026-10-16） ──
   * 用户原话：「不同人的体型图太差了……可能是胖子或者瘦子」。
   *
   * 只改骨长解决不了 —— 那是**沿骨轴拉伸**，只能表达「高矮 / 四肢长短」，
   * 永远做不出胖瘦（胖瘦是 mesh 的**横截面**，不是骨长）。
   *
   * 做法：对每个顶点，按它的 4 个蒙皮权重，分别沿**各自骨的轴线**取径向分量，
   * 加权放大后写回顶点。轴向位置一动不动 → 身高、关节位置、IK、出图骨骼点
   * 全不受影响，粗/细的只有肉体。这也是角色绑定里最常用的体型调整方式。
   *
   * 为什么数学上是安全的：蒙皮公式是 `bone.matrixWorld · boneInverse · p`，
   * 静止姿势下恒等于 p。所以**改 p 就等于改静止形状** ——
   * 不用重建 boneInverse，也不用动骨骼（骨骼只负责位置和朝向）。
   */
  const basePos = shaped.slice();              // 静止形状的副本（体型滑块每次从它重算）
  const posAttr = geo.getAttribute("position");
  const SI = EBP.si, SW = weights;              // 都是重建后的副本（见 shoulderWeights）
  const NV = doll.vertexCount, pos = posAttr.array;
  const nB = doll.bones.length;
  const bAxis = new Float32Array(nB * 3);      // 每根骨的静止轴线（单位向量）
  const bHead = new Float32Array(nB * 3);
  for (let i = 0; i < nB; i++) {
    const b = doll.bones[i];
    const dx = b.tail[0] - b.head[0], dy = b.tail[1] - b.head[1], dz = b.tail[2] - b.head[2];
    const L = Math.hypot(dx, dy, dz) || 1;
    bAxis[i * 3] = dx / L; bAxis[i * 3 + 1] = dy / L; bAxis[i * 3 + 2] = dz / L;
    bHead[i * 3] = b.head[0]; bHead[i * 3 + 1] = b.head[1]; bHead[i * 3 + 2] = b.head[2];
  }
  const girthOf = new Float32Array(nB);

  /* 胸部压缩强度（按骨名给权重）。
   *
   * 2026-10-17 用户：「人偶即使男性也是那么大的胸部，这不对」。
   * 根因不在系数 —— **doll.v1.bin 这套基础网格就是女性身体**（MakeHuman 默认档）。
   * 所以「成人男」预设再怎么调 bulk/四肢，胸还是在那儿；幼儿档 bulk 1.20 更把
   * 它放大成"胖大妈"。改系数解决不了，只能改形状。
   *
   * 做法和 setGirth 同一套数学：按蒙皮权重，把**径向里朝前的那个分量**（z 正向）
   * 收回去。轴向与左右完全不动 → 身高 / 关节 / IK / 出图骨骼点都不受影响。
   * 只收朝前的分量，背部形状保留，所以看起来是"平坦的胸廓"而不是"被压扁的球"。
   * spine_02 给小值：那是肚子，幼儿的圆肚子要留着。 */
  const CHEST_W = {
    spine_03: 1.00, clavicle_l: 0.72, clavicle_r: 0.72, spine_02: 0.30,
  };
  /* 只在胸部高度带生效（人偶静止时脚底 y=0、总高约 1.75 m）。mesh 顶点坐标不随
     身高 / 四肢系数变（那些改的是骨骼与 xf.scale），所以固定高度是安全的。 */
  const CHEST_Y0 = 1.18, CHEST_Y1 = 1.52, CHEST_FADE = 0.09;
  const smoothstep = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const chestBand = (y) =>
    smoothstep(CHEST_Y0 - CHEST_FADE, CHEST_Y0, y) * (1 - smoothstep(CHEST_Y1, CHEST_Y1 + CHEST_FADE, y));

  /* 当前形状参数。setGirth / setChest 都只是改这几个数再重算一遍 ——
     ⚠ 必须**从 basePos 一次算完**，不能让各函数各改一遍 pos：
       后跑的那个会把前一个的效果整个盖掉。 */
  const shape = { bulk: 1, chest: 0, waist: 0, crotch: 0, bust: 0.55 };

  /* ── 胸围（2026-11-03）──
   * 用户：「把人偶的胸部再设计稍微大一点，和图片一致」「两个胳膊抬起来的时候，
   * 肩膀和胸部的比例看起来很奇怪」。参考图里是偏丰满的时装人偶胸型，
   * MakeHuman 默认那档偏小，抬臂时胸廓又显得更平。
   *
   * 和上面 `chest` 压平是同一套数学、**反方向**：
   *   chest: `oz -= rz * w * cw`（朝前收回去）
   *   bust : `oz += rz * w * bw`（朝前推出来）
   * 仍然只动**径向**，轴向 / 左右都不碰 → 身高、关节、IK、出图骨骼点全部照旧。
   *
   * 两个约束让它只长乳房、不把整个胸廓吹胖：
   *   ① 高度上用一道以胸点为中心的钟形带（BUST_Y ± 3σ 之外基本为 0）；
   *   ② 权重只给 spine_03 满值，clavicle 给一点（锁骨外侧），spine_02（肚子）几乎不给。
   * `chest`（男性平胸）开着时 bust 自动失效 —— 不然男档又被推回来。 */
  const BUST_W = {
    spine_03: 1.00, clavicle_l: 0.26, clavicle_r: 0.26, spine_02: 0.08,
  };
  const BUST_Y = 1.315, BUST_SIG = 0.085;   // 胸点高度 / 钟形半宽（m，静止姿态量得）
  const BUST_MAX = 0.34;                    // bust=1 时最多把胸点径向推出 34%
  const bustBell = (y) => {
    const t = (y - BUST_Y) / BUST_SIG;
    return Math.exp(-t * t);
  };


  /* 下体（2026-10-31）：穿紧身衣以后，裆部的起伏会比裸模更显眼 ——
     一层白布把明暗拉平，剩下的就只有那道缝。所以给一个「把下腹到胯
     **朝前那面**压平」的开关。
     ⚠️ 和 chest 一样：**只收朝前的分量**，不动背面、不动左右。
        动左右会把胯收窄，人偶立刻看着变瘦，那是另一件事。
     ⚠️ 高度带 0.78~1.06 m 是照静止姿势量的（脚底 y=0、身高 1.75），
        mesh 顶点不随身高系数变，所以固定高度安全。 */
  const CROTCH_Y0 = 0.78, CROTCH_Y1 = 1.06, CROTCH_FADE = 0.06;
  const CROTCH_W = { pelvis: 1.0, spine_01: 0.30 };
  const crotchBand = (y) =>
    smoothstep(CROTCH_Y0 - CROTCH_FADE, CROTCH_Y0, y) * (1 - smoothstep(CROTCH_Y1, CROTCH_Y1 + CROTCH_FADE, y));

  /* 腰腹（2026-10-18）：负数 = 收腰。基础网格是女性体型（腰细胯宽没问题），
     但「成人男」的 bulk 会把腰腹(+8%)、胯(+8%)放大得比肩(+3%)还多 ——
     女性脂肪分布 + 平胸 =「孕妇相」（用户截图实测）。男性要的是倒三角：
     腰腹、胯各往回收一截，肩相对就宽了。按蒙皮权重、只动径向，
     关节 / IK / 出图骨骼点照旧不受影响。 */
  const WAIST_F = [
    [/^spine_0[12]/i, 0.85],   // 腰腹
    [/^pelvis/i, 0.75],        // 胯
  ];
  const WAIST_F_DEFAULT = 0;
  function waistFactor(name) {
    for (const r of WAIST_F) if (r[0].test(name)) return r[1];
    return WAIST_F_DEFAULT;
  }

  /**
   * 一次性把形状参数写进顶点。
   * @param {boolean} [normals=true] 是否重算法线（拖滑块时传 false，松手再补）
   */
  function applyShape(normals = true) {
    const k = Math.max(0.6, Math.min(1.8, Number(shape.bulk) || 1));
    const wa = Math.max(-1, Math.min(1, Number(shape.waist) || 0));
    for (let i = 0; i < nB; i++) {
      girthOf[i] = 1 + (k - 1) * girthFactor(doll.bones[i].name) + wa * waistFactor(doll.bones[i].name);
    }
    const ch = Math.max(0, Math.min(1, Number(shape.chest) || 0)) * 0.88;
    /* bust 与 chest 互斥：压平开着（男性档）就不再放大 */
    const bt = Math.max(0, Math.min(1, Number(shape.bust) || 0)) * (1 - ch) * BUST_MAX;
    const cr = Math.max(0, Math.min(1, Number(shape.crotch) || 0)) * 0.72;
    for (let v = 0; v < NV; v++) {
      const v3 = v * 3, v4 = v * 4;
      const px = basePos[v3], py = basePos[v3 + 1], pz = basePos[v3 + 2];
      let ox = 0, oy = 0, oz = 0;
      const band = ch > 0 ? chestBand(py) * ch : 0;
      const bband = bt > 0 ? bustBell(py) * bt : 0;
      const cband = cr > 0 ? crotchBand(py) : 0;
      for (let q = 0; q < 4; q++) {
        const w = SW[v4 + q];
        if (w <= 1e-4) continue;
        const bi = SI[v4 + q];
        /* 辅助骨（elbow_l/r）加在 skeleton 末尾，doll.bones 里没有对应项 ——
           体型参数表也按 doll.bones 长度建的，越界就跳过。 */
        if (bi >= doll.bones.length) continue;
        const b3 = bi * 3;
        const s = girthOf[bi] - 1;
        const cw = band * (CHEST_W[doll.bones[bi].name] || 0);
        const bw = bband * (BUST_W[doll.bones[bi].name] || 0);
        const kw = cband * (CROTCH_W[doll.bones[bi].name] || 0);
        if (s === 0 && cw === 0 && kw === 0 && bw === 0) continue;
        // 顶点相对该骨起点的位移，拆成「沿轴」和「径向」两部分
        const dx = px - bHead[b3], dy = py - bHead[b3 + 1], dz = pz - bHead[b3 + 2];
        const along = dx * bAxis[b3] + dy * bAxis[b3 + 1] + dz * bAxis[b3 + 2];
        const rx = dx - bAxis[b3] * along;
        const ry = dy - bAxis[b3 + 1] * along;
        const rz = dz - bAxis[b3 + 2] * along;
        const m = w * s;
        ox += rx * m; oy += ry * m; oz += rz * m;
        /* 平胸：**朝前**那一面收满，背面也轻收一点（28%）。
           只收正面的话，背面相对就鼓出来 —— 侧面一看像驼背（2026-10-17 幼儿档实测）。 */
        if (cw !== 0) oz -= rz * w * cw * (rz > 0 ? 1 : 0.28);
        /* 丰胸：只推**朝前**那一半（`rz > 0` 才动），背面一点不动 ——
           背面跟着鼓会把肩胛顶起来，侧面看着像驼背。 */
        if (bw !== 0 && rz > 0) oz += rz * w * bw;
        /* 下体：**只收正面**（`rz > 0` 才动），背面一点不动 ——
           屁股的形状跟「下体明显」无关，动了反而塌。 */
        if (kw !== 0 && rz > 0) oz -= rz * w * kw;
      }
      pos[v3] = px + ox; pos[v3 + 1] = py + oy; pos[v3 + 2] = pz + oz;
    }
    /* 平胸光靠「径向收」还不够（2026-10-31 实测）：顶点确实往回退了 6.6 cm，
       但**乳房根部那道折痕还在**，打上光以后照样是两坨 —— 折痕是靠法线读出来的，
       不是靠起伏。所以在胸部高度带、只对朝前那半做几轮拉普拉斯平滑，
       把折痕摊平。不动背面和肩，免得把背和肩线也抹了。 */
    if (ch > 0.2) smoothChest(ch);
    posAttr.needsUpdate = true;
    geo.computeBoundingSphere();
    if (normals) geo.computeVertexNormals();
  }

  /* 胸部高度带的正面顶点做拉普拉斯平滑（就地改 pos）。
     `amt` 越大、`pass` 越多越平；实测 3 轮 × 0.55 足够把折痕摊掉，
     再多就开始把胸廓也抹成一块平板了。 */
  const smoothIdx = doll.indices;
  const smSum = new Float32Array(NV * 3);
  const smCnt = new Uint16Array(NV);
  function smoothChest(amt) {
    const mask = new Uint8Array(NV);
    for (let v = 0; v < NV; v++) {
      const y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      /* z > 0.02：只动朝前那半。带上下各留一点 fade，边界不会出现硬缝。 */
      mask[v] = (y > CHEST_Y0 - CHEST_FADE && y < CHEST_Y1 + CHEST_FADE && z > 0.02) ? 1 : 0;
    }
    const pass = 3, k = Math.min(0.55, 0.30 + amt * 0.30);
    for (let it = 0; it < pass; it++) {
      smSum.fill(0); smCnt.fill(0);
      for (let t = 0; t < smoothIdx.length; t += 3) {
        const a = smoothIdx[t], b = smoothIdx[t + 1], c2 = smoothIdx[t + 2];
        for (let q = 0; q < 3; q++) {
          const i = q === 0 ? a : q === 1 ? b : c2;
          if (!mask[i]) continue;
          const j = q === 0 ? b : q === 1 ? c2 : a;
          const m = q === 0 ? c2 : q === 1 ? a : b;
          smSum[i * 3] += pos[j * 3] + pos[m * 3];
          smSum[i * 3 + 1] += pos[j * 3 + 1] + pos[m * 3 + 1];
          smSum[i * 3 + 2] += pos[j * 3 + 2] + pos[m * 3 + 2];
          smCnt[i] += 2;
        }
      }
      for (let v = 0; v < NV; v++) {
        if (!mask[v] || !smCnt[v]) continue;
        const o = v * 3, n = smCnt[v];
        pos[o] += (smSum[o] / n - pos[o]) * k;
        pos[o + 1] += (smSum[o + 1] / n - pos[o + 1]) * k;
        pos[o + 2] += (smSum[o + 2] / n - pos[o + 2]) * k;
      }
    }
  }

  /**
   * 应用胖瘦。g = 1 就是模型原始形状。
   * @param {number} g                0.6 ~ 1.8
   * @param {boolean} [normals=true]  是否重算法线。重算要遍历 2.7 万个三角形，
   *        拖滑块的过程中可以传 false 省掉（形状先动起来），松手后再补一次。
   */
  function setGirth(g, normals = true) {
    const k = Math.max(0.6, Math.min(1.8, Number(g) || 1));
    if (Math.abs(k - shape.bulk) < 1e-6 && normals === false) return;
    shape.bulk = k;
    applyShape(normals);
  }
  mesh.userData.setGirth = setGirth;

  /**
   * 应用「男 / 女」胸部形状。c = 0 保持模型原样（女性），1 = 完全平胸。
   * 见上面 CHEST_W 的注释：基础网格本身是女性身体，这是唯一能改掉乳房的办法。
   */
  function setChest(c, normals = true) {
    const k = Math.max(0, Math.min(1, Number(c) || 0));
    if (Math.abs(k - shape.chest) < 1e-6 && normals === false) return;
    shape.chest = k;
    applyShape(normals);
  }
  mesh.userData.setChest = setChest;
  /** 下体压平。c = 0 原样，1 = 收到最平（内部再乘 0.72，留一点起伏不然像纸片）。 */
  function setCrotch(c, normals = true) {
    const k = Math.max(0, Math.min(1, Number(c) || 0));
    if (Math.abs(k - shape.crotch) < 1e-6 && normals === false) return;
    shape.crotch = k;
    applyShape(normals);
  }
  mesh.userData.setCrotch = setCrotch;
  /** 胸围。b = 0 原样，1 = 最丰满（内部乘以 BUST_MAX，约 34%）。 */
  function setBust(b, normals = true) {
    const k = Math.max(0, Math.min(1, Number(b) || 0));
    if (Math.abs(k - shape.bust) < 1e-6 && normals === false) return;
    shape.bust = k;
    applyShape(normals);
  }
  mesh.userData.setBust = setBust;
  /** 一次设四个（预设切换时用，避免连算好几遍 1.9 万顶点）。 */
  mesh.userData.setShape = (o, normals = true) => {
    if (o && Number.isFinite(o.bulk)) shape.bulk = Math.max(0.6, Math.min(1.8, o.bulk));
    if (o && Number.isFinite(o.chest)) shape.chest = Math.max(0, Math.min(1, o.chest));
    if (o && Number.isFinite(o.waist)) shape.waist = Math.max(-1, Math.min(1, o.waist));
    if (o && Number.isFinite(o.crotch)) shape.crotch = Math.max(0, Math.min(1, o.crotch));
    if (o && Number.isFinite(o.bust)) shape.bust = Math.max(0, Math.min(1, o.bust));
    applyShape(normals);
  };
  mesh.userData.getShape = () => ({ ...shape });

  /* ── 白色连体紧身衣 ──────────────────────────────────────────────
   * 只改 albedo（顶点色）和材质粗糙度，**不碰任何顶点位置** ——
   * 所以换衣服跟姿势、IK、出图骨骼点、烘焙缩略图完全不冲突。
   * 形状上的「胸平 / 下体平」是另一条路（`setShape`），这里只负责穿。
   * 调用方通常是 `app.mjs` 的 `applySuit()`，传 `SUIT_VARIANTS` 里的键。 */
  function setSuit(name) {
    const v = SUIT_VARIANTS[name] || null;
    const arr = suitColorAttr.array;
    const base = new THREE.Color(opts.color !== undefined ? opts.color : 0xf6f5f2);
    const skin = [base.r * SUIT_SKIN_K[0], base.g * SUIT_SKIN_K[1], base.b * SUIT_SKIN_K[2]];
    const N = doll.vertexCount;
    /* 先算「这个顶点是皮肤还是布」（1 = 皮肤），后面找分界线要用同一份结果。 */
    const isSkin = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!v) { isSkin[i] = 0; continue; }
      /* 主骨判定：4 个蒙皮权重里最大的那根。用主骨而不是「任一权重命中」——
         关节附近的顶点会同时挂两根骨，按任一命中会把袖口的皮肤色
         顺着权重渗进布料里一圈，看着像脏了。 */
      let bi = -1, bw = -1;
      for (let q = 0; q < 4; q++) {
        const w = SW[i * 4 + q];
        if (w > bw) { bw = w; bi = SI[i * 4 + q]; }
      }
      const bn = (bi >= 0 && bi < doll.bones.length) ? doll.bones[bi].name : "";
      isSkin[i] = (FINGER_RE.test(bn) || v.skin.some((re) => re.test(bn))) ? 1 : 0;
    }
    /* 分界线：三角形有一条边跨类，就把两个端点标成 seam。
       ⚠️ 只靠顶点色是**没有边**的 —— 白布和皮肤交界处会自然过渡成一圈糊色，
          加这条暗线才看得出「衣服到这里为止」。 */
    const seam = new Uint8Array(N);
    if (v) {
      const id = doll.indices;
      for (let t = 0; t < id.length; t += 3) {
        const a = id[t], b = id[t + 1], c2 = id[t + 2];
        if (isSkin[a] !== isSkin[b]) { seam[a] = 1; seam[b] = 1; }
        if (isSkin[b] !== isSkin[c2]) { seam[b] = 1; seam[c2] = 1; }
        if (isSkin[c2] !== isSkin[a]) { seam[c2] = 1; seam[a] = 1; }
      }
    }
    for (let i = 0; i < N; i++) {
      const o = i * 3;
      let c;
      if (!v) c = [1, 1, 1];                       // 不穿衣：顶点色不起作用
      else if (seam[i]) c = SUIT_SEAM_RGB;         // 包边
      else c = isSkin[i] ? skin : SUIT_CLOTH_RGB;
      arr[o] = c[0]; arr[o + 1] = c[1]; arr[o + 2] = c[2];
    }
    suitColorAttr.needsUpdate = true;
    /* 穿衣时材质底色必须是**纯白**，否则白布会被人物配色（PAL）染成米黄/灰蓝；
       不穿衣时还原成调用方配色，跟改造前一模一样。 */
    if (v) material.color.setRGB(1, 1, 1);
    else material.color.set(opts.color !== undefined ? opts.color : 0xf6f5f2);
    material.roughness = v ? v.rough : 0.42;
    material.bumpScale = v ? 0.02 : 0.05;    // 2026-11-01 同步材质：原来 0.12/0.28 是脏颗粒
    material.needsUpdate = true;
    mesh.userData.suit = v ? name : "none";
  }
  mesh.userData.setSuit = setSuit;

  /* 2026-11-01 默认改成**不穿**。
   * 上一版默认 "full"，而 full 的 `chest: 1.0` 会把胸**完全压平**、再加一圈布料分界线，
   * 结果是「一块白布裹着的平板」—— 用户原话「哪有一点像人的样子」。
   * 现在对标的是白色时装人偶（裸体白瓷、胸是柔和起伏），所以默认裸模。
   * 紧身衣仍在 SUIT_VARIANTS 里，`__BUCHI.setSuit("full")` 随时能穿回去。
   * 缩略图那三个渲染器不传 opts.suit，跟着这里走，卡片和画布始终同一具。 */
  const suitName = opts.suit === undefined ? "none" : opts.suit;
  let shapeApplied = false;
  if (suitName && suitName !== "none" && SUIT_VARIANTS[suitName]) {
    const v = SUIT_VARIANTS[suitName];
    setSuit(suitName);
    /* 衣服自带的体型参数（胸平 / 下体平）一起落地 —— 只穿不瘦，
       布下面还是原样鼓着，等于白穿。调用方之后可以用 setShape 覆盖。 */
    shape.chest = v.chest;
    shape.crotch = v.crotch;
    applyShape();
    shapeApplied = true;
  }
  /* 不穿衣服时上面那段不跑，默认的丰胸（shape.bust）就永远不落地 ——
     这里补一次。只在真的需要改形状时才算（233 张缩略图不用白跑一遍法线）。 */
  if (!shapeApplied && (shape.bust > 1e-6 || shape.chest > 1e-6 || shape.crotch > 1e-6)) applyShape();

  /* S12：所有 applyShape() 之后、首次渲染之前，用最终 bind 形状填充 morph normal delta。
     r160 的 morph DataArrayTexture 在首次渲染时只灌一次数据，必须在这里就位。 */
  if (rebuildElbowNormals) rebuildElbowNormals();

  /* DELTA-MUSH-01：所有 applyShape() 之后再建（rest 细节要按最终形状算），
     并把每帧更新挂到 rig 上 —— retargeter.update() 末尾会调它。 */
  const dm = makeDeltaMush(mesh, rig);
  if (dm) {
    rig._dm = dm.run;
    mesh.userData.dm = dm;
    /* 改体型会动 bind 顶点 → rest 细节得重算 */
    mesh.userData.dmInvalidate = dm.invalidate;
  }

  /* ── SKIN-FIX-01：卡片级蒙皮修正的状态上下文（2026-11-10 GPT 裁定）──
     baseSi / baseSw 是**不可变副本**。每次切卡都从 base 重算，禁止在上一次
     修正结果上继续叠加 —— 否则来回切卡会累积形变（这正是裁定点名要防的坑）。
     mesh 之间天然隔离：每个角色 attachDoll 时各建一份 geometry/attribute
     （顶点位置共享 doll.positions，但 skinIndex/skinWeight 是各自新建的数组）。 */
  mesh.userData.skinFix = {
    rig,
    doll,
    geo,
    ebIdx: elbIdx,
    nBones: rig.skeleton.bones.length,
    baseSi: new Uint16Array(EBP.si),
    baseSw: new Float32Array(EBP.sw),
    sig: "off",
  };

  return mesh;
}

/* ═══════ SKIN-FIX-01 · 卡片级蒙皮修正（2026-11-10 GPT 裁定落地）═══════
 * 目的：极端姿态（例：双手抱头・展露腋下）单独启用肘部辅助骨，其余 246 张卡
 * 保持基础蒙皮、输出逐字节不变。
 *
 * cfg = null              → 恢复基础权重（辅助骨零权重，等价于原行为）
 * cfg = { k, win, sm, half }
 *   k    辅助骨权重强度（0.9 基准，裁定建议上限先试 1.0）
 *   win  沿前臂轴的影响半宽，米（默认 0.05）
 *   sm   网格邻域平滑轮数（默认 6）
 *   half 辅助骨半角系数（默认 0.5）
 *
 * 每次都从 base 副本重算，不叠加；返回 true 表示真的改写了 attribute。
 */
export function setSkinCorrection(mesh, cfg) {
  const u = mesh && mesh.userData && mesh.userData.skinFix;
  if (!u) return false;
  const sig = cfg
    ? `k${Number(cfg.k)}_w${Number(cfg.win === undefined ? 0.05 : cfg.win)}` +
      `_s${Number(cfg.sm === undefined ? 6 : cfg.sm)}_h${Number(cfg.half === undefined ? 0.5 : cfg.half)}`
    : "off";
  if (u.sig === sig) return false;                 /* 同配置不重算 */
  const geo = u.geo;
  const siA = geo.attributes.skinIndex;
  const swA = geo.attributes.skinWeight;
  if (!siA || !swA || !siA.array || !swA.array) return false;
  siA.array.set(u.baseSi);
  swA.array.set(u.baseSw);
  if (cfg && Number(cfg.k) > 0) {
    applyElbowHelperWeights({ si: siA.array, sw: swA.array }, u.doll, u.ebIdx, geo, u.nBones, cfg);
  }
  siA.needsUpdate = true;
  swA.needsUpdate = true;
  if (u.rig) {
    u.rig._elbHalf = cfg ? (cfg.half === undefined ? 0.5 : Number(cfg.half)) : 0.5;
    /* 半角变了必须立刻重算辅助骨旋转 —— _elbTick 平时只在 retargeter.update()
       末尾跑；改完配置不重摆一次，画面上还是旧半角（实测 half 0.4/0.6 出图逐字节相同）。 */
    if (u.rig._elbTick) u.rig._elbTick();
  }
  u.sig = sig;
  return true;
}

/**
 * 驱动姿势：给每根骨一个本地欧拉角（度），叠加在静止姿态之上。
 * @param {object} pose  { 骨骼名: [rx, ry, rz] }  单位：度
 */
export function applyPose(rig, pose) {
  const e = new THREE.Euler();
  const q = new THREE.Quaternion();
  for (let i = 0; i < rig.bones.length; i++) {
    const bone = rig.bones[i];
    const r = pose && pose[bone.name];
    if (!r || (!r[0] && !r[1] && !r[2])) {
      bone.quaternion.copy(rig.rest[i]);
      continue;
    }
    e.set(r[0] * Math.PI / 180, r[1] * Math.PI / 180, r[2] * Math.PI / 180, "XYZ");
    q.setFromEuler(e);
    bone.quaternion.copy(rig.rest[i]).multiply(q);
  }
  rig.skeleton.update();
}

/** 复位到静止姿态 */
export function resetPose(rig) {
  for (let i = 0; i < rig.bones.length; i++) rig.bones[i].quaternion.copy(rig.rest[i]);
  rig.skeleton.update();
}

/* ─────────────────────── 姿势重定向 ─────────────────────── */

/**
 * 编辑用的骨架 与 模型骨架 的对应表。
 *
 * 为什么要这张表：编辑用的骨架（36 项、T 型基准）是标定过的，预设姿势、
 * 拖拽 IK、镜像全都是围着它在转，不能推倒重来；而模型是 53 骨、A 型基准。
 * 所以做一层「重定向」：把编辑骨架算出来的世界旋转套到模型骨上。
 *
 * 手指骨模型里有、编辑骨架里没有，所以不在表里 —— 它们保持模型自带姿态，
 * 等接入手指控制时再单独驱动。
 */
export const RIG_TO_MODEL = {
  pelvis: "pelvis",
  spine: "spine_01",
  chest: "spine_03",
  neck: "neck_01",
  head: "head",
  clav_l: "clavicle_l",
  uparm_l: "upperarm_l",
  loarm_l: "lowerarm_l",
  hand_l: "hand_l",
  clav_r: "clavicle_r",
  uparm_r: "upperarm_r",
  loarm_r: "lowerarm_r",
  hand_r: "hand_r",
  thigh_l: "thigh_l",
  calf_l: "calf_l",
  foot_l: "foot_l",
  toe_l: "ball_l",
  thigh_r: "thigh_r",
  calf_r: "calf_r",
  foot_r: "foot_r",
  toe_r: "ball_r",
};

/**
 * 建一个「编辑骨架 -> 模型」的重定向器。
 *
 * 每一帧的算法（v2，修正版）：
 *   1. 编辑骨架这一帧相对静止帧的旋转增量 D = R当前 × R静止⁻¹（世界空间）
 *   2. 模型骨的世界旋转 = D × K × R模型静止
 *      （K = 把模型静止方向转到编辑骨架静止方向的校正旋转）
 *   3. 模型骨的世界**位置** = 编辑骨架这一帧里该骨的原点
 *   4. 按层级把世界矩阵换算回局部变换，写进 Bone
 *
 * ── 为什么要改成 v2 ──
 * v1 写的是 `M = T(头) × D × T(-头) × (T(头) × K × R模型静止)`，
 * 其中「头」用的是**模型骨的静止头位置**。把这一串展开会发现它的平移分量
 * 恒等于静止头位置 —— 也就是说每根骨只绕自己的静止点自转，**根本不随父骨移动**。
 * 实测：把左腿前抬 90°，编辑骨架的脚从 (0.09, 0, 0) 走到 (0.09, 0.9, −0.9)（位移 127 cm），
 * 模型脚的世界坐标**一动没动**。整个骨架是钉死在静止位置的，网格只会被扭成一团。
 *
 * v2 把位置交给编辑骨架（它才是用户看得见、拖得动的那一套），
 * 旋转仍然靠 K 把模型从 A 型摆到编辑骨架的 T 型基准上。
 * 于是「模型骨的关节位置 == 编辑骨架的关节位置」不再是一句口号，而是构造出来的等式：
 * 手柄画在哪，模型的关节就在哪。
 *
 * 前提：编辑骨架的骨长/关节位置必须与模型一致 —— 由 tools/derive_skeleton.mjs 从
 * doll.v1.bin 派生（见 engine.mjs 里 BONES 的注释）。否则模型会被编辑骨架的手写比例
 * 拉长压扁（实测手臂 +19%、躯干 −19%）。
 *
 * @param {object} doll     doll_data 解析结果
 * @param {object} rig      buildDollRig 的结果（用来拿骨骼对象和层级）
 * @param {object} opts     { mapping, rigRestDirs: {骨架骨名:[x,y,z]}, rigBoneOrder:[骨名...] }
 */
export function createRetargeter(doll, rig, opts = {}) {
  const mapping = opts.mapping || RIG_TO_MODEL;
  const rigRestDirs = opts.rigRestDirs || {};
  const rigBoneOrder = opts.rigBoneOrder || [];

  // 模型骨的静止世界矩阵（rotation 部分）
  const restM = {};
  for (const b of doll.bones) {
    restM[b.name] = boneRestMatrix(b.head, b.tail);
  }

  // 预计算每一对的静止校正 K：把模型骨的静止方向转到编辑骨架的静止方向
  const pairs = [];
  for (const rigName of rigBoneOrder) {
    const modelName = mapping[rigName];
    if (!modelName || !rig.byName[modelName]) continue;
    const restDir = rigRestDirs[rigName];
    if (!restDir) continue;
    const m = restM[modelName];
    const modelDir = new THREE.Vector3(0, 1, 0).applyMatrix4(new THREE.Matrix4().extractRotation(m));
    const target = new THREE.Vector3(restDir[0], restDir[1], restDir[2]).normalize();
    const k = new THREE.Quaternion().setFromUnitVectors(modelDir.normalize(), target);
    /* roll 回正用的静止世界骨轴：a0 = (K × R_model_rest) 作用在骨轴 Y 上（常量，随对预计算） */
    let a0 = null;
    if (ARM_ROLL_FIX && ARM_ROLL_BONES.has(modelName)) {
      a0 = new THREE.Vector3(0, 1, 0)
        .applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(k)
          .multiply(new THREE.Matrix4().extractRotation(m)))
        .normalize();
    }
    /* 掌向自动检查用的掌心局部向量：静止位掌心朝身体内侧（模型右手在 -X 侧 → 掌心 +X）。
       p.palm 只给手骨，随对预计算成手骨局部系常量。 */
    let palm = null;
    if (modelName === "hand_l" || modelName === "hand_r") {
      const R0 = new THREE.Matrix4().makeRotationFromQuaternion(k)
        .multiply(new THREE.Matrix4().extractRotation(m));
      const medial = modelName === "hand_r" ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(-1, 0, 0);
      palm = medial.applyMatrix4(new THREE.Matrix4().extractRotation(R0).invert()).normalize();
    }
    pairs.push({ rigName, modelName, k, a0, palm });
  }

  // 每根骨的静止局部变换（相对父骨）
  const restLocal = {};
  for (const b of doll.bones) {
    const W = restM[b.name];
    if (b.parent && restM[b.parent]) {
      restLocal[b.name] = new THREE.Matrix4().multiplyMatrices(restM[b.parent].clone().invert(), W);
    } else {
      restLocal[b.name] = W.clone();
    }
  }

  const mWorld = {};   // 这一帧「被驱动」的模型骨世界矩阵
  const q = new THREE.Quaternion();
  /* roll 回正用的临时对象（每帧每骨复用，避免 GC 抖动） */
  const _rollQ1 = new THREE.Quaternion(), _rollQ2 = new THREE.Quaternion(), _rollQ3 = new THREE.Quaternion();
  const _rollV1 = new THREE.Vector3();
  const _rollM1 = new THREE.Matrix4();

  /**
   * 编辑骨架的旋转矩阵是 9 个元素的列主序数组（m[列*3+行]）。
   * 注意：不能直接用 Matrix4.fromArray —— 它默认读 16 个元素，
   * 传 9 个元素会越界读出 NaN。必须自己按行列填。
   */
  function mat3ToM4(a) {
    const m = new THREE.Matrix4();
    m.set(
      a[0], a[3], a[6], 0,
      a[1], a[4], a[7], 0,
      a[2], a[5], a[8], 0,
      0, 0, 0, 1
    );
    return m;
  }

  /**
   * 用编辑骨架的一帧去驱动模型。
   * @param {Array} rigFrame       fk(state) 的结果（每项有 n / r）
   * @param {Array} rigRestFrame   fk(零姿势) 的结果
   * @param {object} [scales]      {编辑骨架骨名: [sx, sy, sz]}，见下方说明
   */
  function update(rigFrame, rigRestFrame, scales) {
    const byName = {};
    for (const b of rigFrame) byName[b.n] = b;
    const restByName = {};
    for (const b of rigRestFrame) restByName[b.n] = b;

    for (const p of pairs) {
      const cur = byName[p.rigName];
      const rest = restByName[p.rigName];
      if (!cur || !rest) continue;

      // D = R当前 × R静止⁻¹（世界空间旋转增量）；旋转矩阵正交，逆就是转置
      const D = mat3ToM4(cur.r).multiply(mat3ToM4(rest.r).transpose());

      // 世界旋转 = D × K × R模型静止（K 把模型从 A 型摆到编辑骨架的 T 型基准）
      const rot = new THREE.Matrix4()
        .makeRotationFromQuaternion(p.k)
        .multiply(new THREE.Matrix4().extractRotation(restM[p.modelName]));

      /* roll 自动回正（2026-11-04，见文件上方 ARM_ROLL_FIX 注释）：
       * D 做 swing-twist 分解，扭转分量超过 ±100° 就回卷 180°。
       * 只动自转、不动骨轴 → 关节位置/骨骼线/姿势数据零改动。 */
      if (p.a0 && window.__ARM_ROLL_FIX !== false) {
        const qD = _rollQ1.setFromRotationMatrix(D);
        const aCur = _rollV1.copy(p.a0).applyQuaternion(qD);
        const S = _rollQ2.setFromUnitVectors(p.a0, aCur);
        const T = _rollQ3.copy(S).invert().multiply(qD);
        const sT = Math.sqrt(Math.max(0, 1 - T.w * T.w));
        if (sT > 1e-6) {
          let ang = 2 * Math.acos(THREE.MathUtils.clamp(T.w, -1, 1));
          if ((T.x * p.a0.x + T.y * p.a0.y + T.z * p.a0.z) < 0) ang = -ang;
          /* ⚠️ 先把角归一化到 (−180,180]：2·acos 的原始域是 [0°,360°]，叠加轴符号后
             会出 ±312° 这类值 —— 它等价于一个 <180° 的正常扭转（如 −312.6° ≡ +47.4°），
             不归一化就回卷会把本来正常的手拧翻 180°（叉腰 hand_l 实测踩中）。 */
          if (ang > Math.PI) ang -= 2 * Math.PI;
          else if (ang <= -Math.PI) ang += 2 * Math.PI;
          /* 排查记录器（window.__ROLL_LOG 打开时记录每次扭转判定） */
          if (window.__ROLL_LOG) window.__ROLL_LOG.push({ n: p.modelName, deg: +(ang * 180 / Math.PI).toFixed(1) });
          if (Math.abs(ang) > ARM_ROLL_LIMIT) {
            const T2 = _rollQ3.setFromAxisAngle(_rollV1.copy(p.a0), ang - Math.sign(ang) * Math.PI);
            const qD2 = _rollQ2.copy(S).multiply(T2);
            D.makeRotationFromQuaternion(qD2);
          }
        }
      }
      const m = D.multiply(rot);

      // 世界位置 = 编辑骨架这一帧里该骨的原点（v1 这里是模型静止头位置，导致骨头钉死不动）
      m.setPosition(cur.o.x, cur.o.y, cur.o.z);

      /* 等比缩放（2026-10-15 加）。用途只有一个：**头身比**。
       *
       * 为什么头必须靠缩放、不能像四肢那样靠骨长：
       *   四肢变长时，子骨（前臂/手）的起点跟着父骨末端走 → 那一段 mesh 被平移，
       *   看起来就是「手臂变长了」。但 head 是**叶骨**，没有子骨要挪 ——
       *   改它的 L 只改骨骼线长度，头 mesh 一动不动，滑块看着像坏的。
       *   给它一个局部缩放，头才真的变大（儿童感）。
       *
       * ⚠️ 缩放向量是**骨局部系**的，而骨局部系的 Y 轴 = 骨长方向（boneRestMatrix
       *    把模型骨的 Y 对齐到 head→tail）。所以：
       *      head  → [√k, k, √k]  纵向长高为主、横向只加一点（人偶的头 mesh 本来就偏宽扁，
       *                            等比放大 = 一个大圆球，幼儿档头比肩还宽 —— 用户说「完全不对」）
       *    传 [sx,sy,sz] 而不是一个数，就是为了能分开控制这两轴。
       *
       * m 是新矩阵（D × rot，第 4 列刚由 setPosition 写好），右乘 S = 局部缩放，
       * 平移分量不受影响；head 没有子骨，缩放不会波及别的骨。 */
      const sc = scales ? scales[p.rigName] : null;
      if (sc) m.scale(new THREE.Vector3(sc[0], sc[1], sc[2]));

      /* ── 掌向自动检查（2026-11-04，用户报「好多手掌方向是反的」）──
       * 解剖规则：肘弯曲时掌心应朝屈肌侧（二头肌方向 = bend_axis × 前臂轴）。
       * 掌心法线与屈肌侧点积 < -0.5（强烈反向）→ 判反掌 → 手骨绕自身骨轴回卷 180°。
       * 肘接近伸直（弯曲轴退化）时不判定；「手背/反手」类特意姿势由
       * window.__PALM_SKIP 为 true 时整体跳过（宿主按姿势名设置）。 */
      if (p.palm && window.__PALM_AUTO !== false) {
        const side = p.rigName.endsWith("_r") ? "_r" : "_l";
        const up = byName["uparm" + side], lo = byName["loarm" + side];
        if (up && lo) {
          const ux2 = up.e.x - up.o.x, uy2 = up.e.y - up.o.y, uz2 = up.e.z - up.o.z;
          const fx2 = lo.e.x - lo.o.x, fy2 = lo.e.y - lo.o.y, fz2 = lo.e.z - lo.o.z;
          const bx = uy2 * fz2 - uz2 * fy2, by2 = uz2 * fx2 - ux2 * fz2, bz2 = ux2 * fy2 - uy2 * fx2;
          const ul2 = Math.hypot(ux2, uy2, uz2) || 1, fl2 = Math.hypot(fx2, fy2, fz2) || 1;
          const bl2 = Math.hypot(bx, by2, bz2);
          if (bl2 > 0.3 * ul2 * fl2) {
            /* flexor = (bend × f) 归一化 */
            const cx3 = by2 * fz2 - bz2 * fy2, cy3 = bz2 * fx2 - bx * fz2, cz3 = bx * fy2 - by2 * fx2;
            const cl3 = Math.hypot(cx3, cy3, cz3) || 1;
            const flexX = cx3 / cl3, flexY = cy3 / cl3, flexZ = cz3 / cl3;
            /* 掌心世界向量（用手骨世界矩阵旋转局部掌心） */
            const pwX = m.elements[0] * p.palm.x + m.elements[4] * p.palm.y + m.elements[8] * p.palm.z;
            const pwY = m.elements[1] * p.palm.x + m.elements[5] * p.palm.y + m.elements[9] * p.palm.z;
            const pwZ = m.elements[2] * p.palm.x + m.elements[6] * p.palm.y + m.elements[10] * p.palm.z;
            const pl2 = Math.hypot(pwX, pwY, pwZ) || 1;
            const dn = (pwX * flexX + pwY * flexY + pwZ * flexZ) / pl2;
            if (window.__ROLL_LOG) window.__ROLL_LOG.push({ n: "palm" + side, dn: +dn.toFixed(2) });
            if (dn < -0.45) {   /* 阈值 -0.45：下巴下比双V 实测 -0.49 也必须被抓到（2026-11-04 用户验证） */
              /* 反掌：绕手骨世界 Y 轴（骨轴方向）回卷 180°（左乘世界旋转，平移列不变） */
              const yl = Math.hypot(m.elements[4], m.elements[5], m.elements[6]) || 1;
              const axW = _rollV1.set(m.elements[4] / yl, m.elements[5] / yl, m.elements[6] / yl);
              const qFlip = _rollQ1.setFromAxisAngle(axW, Math.PI);
              /* ⚠️ 只转朝向、不动位置：premultiply 世界旋转会把平移列一起绕【世界原点】转走
                 （手骨被瞬移、蒙皮三角拉成横跨身体的斜带——2026-11-04 实测踩中）。
                 先存位置，转完写回。 */
              const px0 = m.elements[12], py0 = m.elements[13], pz0 = m.elements[14];
              m.premultiply(_rollM1.makeRotationFromQuaternion(qFlip));
              m.setPosition(px0, py0, pz0);
              if (window.__ROLL_LOG) window.__ROLL_LOG.push({ n: "palmFLIP" + side, dn: +dn.toFixed(2) });
            }
          }
        }
      }
      mWorld[p.modelName] = m;
    }

    // 世界矩阵 -> 局部变换。
    //
    // ⚠️ 这里必须按层级逐根推，不能只看「父骨有没有在映射表里」。
    // 中间一旦有没被驱动的骨（比如 spine_02 不在映射表里），
    // 它的世界矩阵会随祖先一起动，**不等于它的静止世界矩阵**。
    // 直接把世界矩阵当局部用，误差会沿着链累积，最后整条手臂翻到反方向
    // （实测偏差正好 2.0，就是 180 度翻转）。这个坑踩过。
    const world = {};
    const local = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();

    for (const b of doll.bones) {
      const bone = rig.byName[b.name];
      if (!bone) continue;
      const parentW = b.parent ? world[b.parent] : null;

      // 被驱动的用算出来的世界矩阵；没被驱动的按静止局部变换跟着父骨走
      const W = mWorld[b.name]
        ? mWorld[b.name]
        : parentW
        ? new THREE.Matrix4().multiplyMatrices(parentW, restLocal[b.name])
        : restLocal[b.name].clone();
      world[b.name] = W;

      if (parentW) local.multiplyMatrices(parentW.clone().invert(), W);
      else local.copy(W);

      // 位置、旋转、缩放都要写回：父骨动了，子骨的头位置也会跟着动，
      // 只改旋转会让关节脱开；缩放不写回则上面那次 m.scale 会被丢掉（head 就白缩了）。
      local.decompose(pos, q, scl);
      bone.position.copy(pos);
      bone.quaternion.copy(q);
      bone.scale.copy(scl);
    }
    rig.skeleton.update();
    /* ELBOW-HELPER-BONE-01：半角辅助骨（必须在 skeleton.update 后、渲染前） */
    if (rig._elbTick) rig._elbTick();
    /* DELTA-MUSH-01：骨骼矩阵就位后算手臂修正量（CPU → aCorr 属性） */
    if (rig._dm) rig._dm();
  }

  return { update, pairs, count: pairs.length };
}

/* ─────────────────────── 二次元素体人偶（VRM 1.0，图 A 风格） ───────────────────────
 * 加载本地开源 VRM 1.0 二次元人偶（assets/anime_base.vrm），换干净二次元素体材质，
 * 通过世界旋转增量（deltaQ = rigCurWorldQ * rigRestWorldQ^-1）实时驱动 51 根骨骼：
 *   · 只驱动旋转、保持 VRM 自身骨架比例与蒙皮，绝不脱节、不穿模；
 *   · 保留 mesh.userData.setMannequin(on, halfCut) 兼容接口，开=二次元素体，关=原 MakeHuman。
 */
const RIG_TO_VRM = [
  ["pelvis", "J_Bip_C_Hips"],
  ["spine_01", "J_Bip_C_Spine"],
  ["spine_02", "J_Bip_C_Chest"],
  ["spine_03", "J_Bip_C_UpperChest"],
  ["neck", "J_Bip_C_Neck"],
  ["head", "J_Bip_C_Head"],
  ["clavicle_l", "J_Bip_L_Shoulder"],
  ["upperarm_l", "J_Bip_L_UpperArm"],
  ["lowerarm_l", "J_Bip_L_LowerArm"],
  ["hand_l", "J_Bip_L_Hand"],
  ["clavicle_r", "J_Bip_R_Shoulder"],
  ["upperarm_r", "J_Bip_R_UpperArm"],
  ["lowerarm_r", "J_Bip_R_LowerArm"],
  ["hand_r", "J_Bip_R_Hand"],
  ["thigh_l", "J_Bip_L_UpperLeg"],
  ["calf_l", "J_Bip_L_LowerLeg"],
  ["foot_l", "J_Bip_L_Foot"],
  ["toe_l", "J_Bip_L_ToeBase"],
  ["thigh_r", "J_Bip_R_UpperLeg"],
  ["calf_r", "J_Bip_R_LowerLeg"],
  ["foot_r", "J_Bip_R_Foot"],
  ["toe_r", "J_Bip_R_ToeBase"],
  ["thumb_01_l", "J_Bip_L_Thumb1"], ["thumb_02_l", "J_Bip_L_Thumb2"], ["thumb_03_l", "J_Bip_L_Thumb3"],
  ["index_01_l", "J_Bip_L_Index1"], ["index_02_l", "J_Bip_L_Index2"], ["index_03_l", "J_Bip_L_Index3"],
  ["middle_01_l", "J_Bip_L_Middle1"], ["middle_02_l", "J_Bip_L_Middle2"], ["middle_03_l", "J_Bip_L_Middle3"],
  ["ring_01_l", "J_Bip_L_Ring1"], ["ring_02_l", "J_Bip_L_Ring2"], ["ring_03_l", "J_Bip_L_Ring3"],
  ["pinky_01_l", "J_Bip_L_Little1"], ["pinky_02_l", "J_Bip_L_Little2"], ["pinky_03_l", "J_Bip_L_Little3"],
  ["thumb_01_r", "J_Bip_R_Thumb1"], ["thumb_02_r", "J_Bip_R_Thumb2"], ["thumb_03_r", "J_Bip_R_Thumb3"],
  ["index_01_r", "J_Bip_R_Index1"], ["index_02_r", "J_Bip_R_Index2"], ["index_03_r", "J_Bip_R_Index3"],
  ["middle_01_r", "J_Bip_R_Middle1"], ["middle_02_r", "J_Bip_R_Middle2"], ["middle_03_r", "J_Bip_R_Middle3"],
  ["ring_01_r", "J_Bip_R_Ring1"], ["ring_02_r", "J_Bip_R_Ring2"], ["ring_03_r", "J_Bip_R_Ring3"],
  ["pinky_01_r", "J_Bip_R_Little1"], ["pinky_02_r", "J_Bip_R_Little2"], ["pinky_03_r", "J_Bip_R_Little3"],
];

export function attachMannequin(doll, rig, mesh) {
  if (!doll || !rig || !rig.byName || !mesh) return null;
  if (mesh.userData && mesh.userData._vrmState) return mesh.userData._vrmState;

  const state = {
    wantOn: true,
    halfCut: false,
    loaded: false,
    vrmRoot: null,
    mats: [],
    pairs: [],
    hipRig: null,
    hipVrm: null,
    hipRestRig: new THREE.Vector3(),
    hipRestVrm: new THREE.Vector3(),
    scale: 1,
  };
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.82);

  function applyVisibility() {
    const showVrm = state.wantOn && state.loaded && !!state.vrmRoot;
    // 隐藏原 MakeHuman 及其所有子网格（眼球/身体等），但保留 vrmRoot
    if (Array.isArray(mesh.material)) {
      mesh.material.forEach((m) => { if (m) m.visible = !showVrm; });
    } else if (mesh.material) {
      mesh.material.visible = !showVrm;
    }
    for (const ch of mesh.children) {
      if (ch === state.vrmRoot) continue;
      if (ch.isMesh || ch.name === "eyes" || ch.type === "Group") {
        // 避免隐藏骨骼（Bone），只隐藏网格类子节点
        if (!ch.isBone) ch.visible = !showVrm;
      }
    }
    if (state.vrmRoot) {
      state.vrmRoot.visible = showVrm;
      const planes = state.halfCut ? [clipPlane] : [];
      for (const m of state.mats) m.clippingPlanes = planes;
    }
  }

  // 在同步阶段（rig 刚建好、处于静止 A-pose 时）立刻记录每根 rig 骨的静止世界旋转与骨盆位置，
  // 防止异步加载 VRM 回调时 rig 已被摆成其它姿势而记错基准！
  const rigRootObj = rig.root || (rig.bones && rig.bones[0]) || mesh;
  if (rigRootObj && rigRootObj.updateMatrixWorld) rigRootObj.updateMatrixWorld(true);
  const rigRestInvMap = {};
  for (const [rigName] of RIG_TO_VRM) {
    const rb = rig.byName[rigName];
    if (!rb) continue;
    const rq = new THREE.Quaternion();
    rb.getWorldQuaternion(rq);
    rigRestInvMap[rigName] = rq.invert();
  }
  const hipRigSync = rig.byName["pelvis"] || null;
  if (hipRigSync) hipRigSync.getWorldPosition(state.hipRestRig);

  const qRigW = new THREE.Quaternion();
  const qDelta = new THREE.Quaternion();
  const qTargetW = new THREE.Quaternion();
  const qParentW = new THREE.Quaternion();
  const vRigHip = new THREE.Vector3();

  function syncVrm() {
    if (!state.loaded || !state.vrmRoot || !state.wantOn) return;
    if (rigRootObj && rigRootObj.updateMatrixWorld) rigRootObj.updateMatrixWorld(true);
    state.vrmRoot.updateMatrixWorld(true);

    if (state.hipRig && state.hipVrm) {
      state.hipRig.getWorldPosition(vRigHip);
      const dx = (vRigHip.x - state.hipRestRig.x) / state.scale;
      const dy = (vRigHip.y - state.hipRestRig.y) / state.scale;
      const dz = (vRigHip.z - state.hipRestRig.z) / state.scale;
      state.hipVrm.position.set(
        state.hipRestVrm.x + dx,
        state.hipRestVrm.y + dy,
        state.hipRestVrm.z + dz
      );
    }

    for (const p of state.pairs) {
      p.rigBone.getWorldQuaternion(qRigW);
      qDelta.copy(qRigW).multiply(p.rigRestInvQ);
      qTargetW.copy(qDelta).multiply(p.vrmRestW);
      if (p.vrmBone.parent) {
        p.vrmBone.parent.getWorldQuaternion(qParentW);
        p.vrmBone.quaternion.copy(qParentW.invert()).multiply(qTargetW);
      } else {
        p.vrmBone.quaternion.copy(qTargetW);
      }
      p.vrmBone.updateMatrixWorld(false);
    }
  }

  rig._vrmTick = syncVrm;

  const loader = new GLTFLoader();
  const url = new URL("./assets/anime_base.vrm", import.meta.url).href;
  loader.load(url, (gltf) => {
    const vrmRoot = gltf.scene;
    vrmRoot.name = "vrm_anime_doll";
    vrmRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(vrmRoot);
    const h = Math.max(0.5, box.max.y - box.min.y);
    const s = 1.72 / h;
    state.scale = s;
    vrmRoot.scale.setScalar(s);
    vrmRoot.position.set(0, -box.min.y * s, 0);

    // 统一换干净二次元纯白/浅灰素体材质（图 A 风格）
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0xeef1f6,
      roughness: 0.62,
      metalness: 0.04,
      side: THREE.FrontSide,
    });
    const mats = [baseMat];
    vrmRoot.traverse((obj) => {
      if (obj.isMesh) {
        obj.material = baseMat;
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
      }
    });

    mesh.add(vrmRoot);
    vrmRoot.updateMatrixWorld(true);

    const vrmByName = {};
    vrmRoot.traverse((obj) => { if (obj.name) vrmByName[obj.name] = obj; });

    // VRM 1.0 默认是 T-pose（双臂水平），MakeHuman 静止态是 A-pose（双臂斜下约 45°）。
    // 先把 VRM 上臂下垂 45° 对齐到 A-pose，再记录 vrmRestW，双臂姿态才会严丝合缝！
    const aPoseDrop = 45 * Math.PI / 180;
    if (vrmByName["J_Bip_L_UpperArm"]) vrmByName["J_Bip_L_UpperArm"].rotation.z -= aPoseDrop;
    if (vrmByName["J_Bip_R_UpperArm"]) vrmByName["J_Bip_R_UpperArm"].rotation.z += aPoseDrop;
    vrmRoot.updateMatrixWorld(true);

    const pairs = [];
    for (const [rigName, vrmName] of RIG_TO_VRM) {
      const rigBone = rig.byName[rigName];
      const vrmBone = vrmByName[vrmName];
      const rigRestInvQ = rigRestInvMap[rigName];
      if (!rigBone || !vrmBone || !rigRestInvQ) continue;
      const vrmRestW = new THREE.Quaternion();
      vrmBone.getWorldQuaternion(vrmRestW);
      pairs.push({
        rigBone,
        vrmBone,
        rigRestInvQ,
        vrmRestW,
      });
    }

    state.vrmRoot = vrmRoot;
    state.mats = mats;
    state.pairs = pairs;
    state.hipRig = hipRigSync;
    state.hipVrm = vrmByName["J_Bip_C_Hips"] || null;
    if (state.hipVrm) {
      state.hipRestVrm.copy(state.hipVrm.position);
    }
    state.loaded = true;
    applyVisibility();
    syncVrm();
  }, undefined, (err) => {
    console.warn("[图像导演台] VRM 二次元素体加载失败，回退 MakeHuman：", err);
  });

  mesh.userData = mesh.userData || {};
  mesh.userData._vrmState = state;
  mesh.userData.setMannequin = (on, halfCut = false) => {
    state.wantOn = !!on;
    state.halfCut = !!halfCut;
    applyVisibility();
    syncVrm();
  };
  return state;
}

/* ─────────────────────── 以下需要浏览器（WebGL） ─────────────────────── */

/**
 * 建一个完整的人偶视图（含场景、灯光、相机、地面网格）。
 * 只在浏览器里调用。
 */
export function createDollView(canvas, doll, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background !== undefined ? opts.background : 0x22242b);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);

  // 灯光固定在世界空间，不跟相机转 ——
  // 否则转视角时明暗变化会被误读成「姿态变了」，这对用来读姿势的参考图是致命的。
  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.position.set(2.2, 3.6, 2.8);
  const fill = new THREE.DirectionalLight(0xa8bcff, 0.85);
  fill.position.set(-2.8, 1.4, 1.6);
  const rim = new THREE.DirectionalLight(0xffffff, 0.75);
  rim.position.set(0.4, 2.2, -3.2);
  const ambient = new THREE.AmbientLight(0xffffff, 0.5);
  scene.add(key, fill, rim, ambient);

  // 地面网格（和面板里的观感保持一致）
  const grid = new THREE.GridHelper(4, 16, 0x4a4f5a, 0x33363e);
  grid.material.opacity = 0.55;
  grid.material.transparent = true;
  scene.add(grid);

  const rig = buildDollRig(doll);
  const mesh = buildDollMesh(doll, rig, opts);
  scene.add(mesh);

  // 原图对照用的贴图平面。放在 3D 场景里而不是 2D 叠加层，
  // 这样它自然地垫在人偶后面（2D 叠加层永远在人偶上面，放那里会挡住人偶）。
  let photoPlane = null;
  let photoImg = null;
  const _fwd = new THREE.Vector3();

  const view = {
    THREE, scene, camera, renderer, rig, mesh,

    /** 调整画布尺寸（按 CSS 尺寸 × 像素比） */
    resize(w, h) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
    },

    /** 相机：水平角 az、俯仰 el、距离 dist、注视点 look、视野 fov、画面倾斜 roll */
    setCamera({ az = -20, el = 8, dist = 3.0, look = { x: 0, y: 0.95, z: 0 }, fov = 40, roll = 0 } = {}) {
      const a = az * Math.PI / 180;
      const e = el * Math.PI / 180;
      this.camera.fov = fov;
      this.camera.position.set(
        look.x + Math.sin(a) * Math.cos(e) * dist,
        look.y + Math.sin(e) * dist,
        look.z + Math.cos(a) * Math.cos(e) * dist
      );
      this.camera.lookAt(look.x, look.y, look.z);
      if (roll) this.camera.rotateZ(-roll * Math.PI / 180);
      this.camera.updateProjectionMatrix();
      this._look = look;
      this._dist = dist;
    },

    /** 设置/清除原图对照。传 Image 或 null */
    setPhoto(img) {
      if (photoImg === img) return;
      photoImg = img;
      if (photoPlane) {
        scene.remove(photoPlane);
        if (photoPlane.material.map) photoPlane.material.map.dispose();
        photoPlane.material.dispose();
        photoPlane.geometry.dispose();
        photoPlane = null;
      }
      if (!img) return;
      const tex = new THREE.Texture(img);
      tex.needsUpdate = true;
      const iw = img.naturalWidth || img.width || 1;
      const ih = img.naturalHeight || img.height || 1;
      const h = 1.95;
      const w = h * (iw / ih);
      const geo = new THREE.PlaneGeometry(w, h);
      const mat = new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0.42, depthWrite: false, depthTest: false,
      });
      photoPlane = new THREE.Mesh(geo, mat);
      photoPlane.renderOrder = -1; // 先画，保证在人偶后面
      scene.add(photoPlane);
    },

    /** 把照片平面摆到注视点后方、并正对相机 */
    _placePhoto() {
      if (!photoPlane) return;
      const look = this._look || { x: 0, y: 0.95, z: 0 };
      const dist = this._dist || 3.0;
      this.camera.getWorldDirection(_fwd);
      photoPlane.position.set(
        this.camera.position.x + _fwd.x * dist * 0.78,
        this.camera.position.y + _fwd.y * dist * 0.78,
        this.camera.position.z + _fwd.z * dist * 0.78
      );
      photoPlane.quaternion.copy(this.camera.quaternion);
    },

    applyPose(pose) { applyPose(this.rig, pose); },
    resetPose() { resetPose(this.rig); },
    render() {
      this._placePhoto();
      this.renderer.render(this.scene, this.camera);
    },
  };

  return view;
}
