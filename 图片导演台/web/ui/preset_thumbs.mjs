/**
 * 动作库缩略图 · 离屏三维烘焙
 * ============================
 * 底部动作库原来画的是二维骨架棒图（fk + project 手绘）—— 和中间那个三维人偶
 * 是两套视觉语言：卡片里是火柴人，画布上是一具真的人偶。挑动作时要靠脑补
 * 「这根棒子摆到人偶身上长什么样」。
 *
 * 现在改成：用一个**离屏的 three.js 渲染器**把每个预设真渲一遍，烘成小图缓存。
 * 于是底部每一张卡就是中间那个人偶的缩小版 —— 同一套网格、同一套灯光、
 * 同一套机位语言，挑动作时所见即所得。
 *
 * ── 为什么另开一个渲染器，而不是借中间那块画布 ──
 * 中间那块画布尺寸跟着窗口走、还挂着相机交互和叠加层。借来画缩略图会
 * （a）把用户当前的视角搞乱，（b）一旦改成 176×244 就回不去了。
 * 离屏这块独立、尺寸固定、画完就完事，只多占 1 个 WebGL 上下文。
 *
 * ── 为什么要分片 ──
 * 烘一张很快（渲染 + PNG 编码，176×244 几毫秒），但有 66 张 —— 一口气跑完
 * 会在启动时冻住几百毫秒。所以后台分片烘、每几张贴一次让出主线程，
 * 烘好一张回调一次，卡片就一张张从二维骨架「长成」三维人偶。
 *
 * ── 关于「点一定落在人偶身上」 ──
 * 缩略图上还要补关节（和中间一样的青绿骨线 + 橙点）。位置用 project() 算，
 * 而人偶的关节正好被重定向到编辑骨架的关节上（doll_view.mjs 的 createRetargeter
 * 把模型骨的世界位置**直接**写成编辑骨架的原点），所以投影出来的点必然贴在人偶上。
 */

import { THREE, buildDollRig, buildDollMesh, createRetargeter, RIG_TO_MODEL } from "./doll/doll_view.mjs";
import { BONES, ZERO, STAND, D2R, clamp, fk, clampPose, clampLimbs, camObj, project } from "./engine.mjs";

/* 卡片是 88px 宽、约 122px 高（footer 188 − 标题行 48 − 上下留白 18）。
   按 2 倍存，高清屏上才不糊。宽高比 176/244 ≈ 0.721 与卡片一致。 */
export const THUMB_W = 176;
export const THUMB_H = 244;

/** 缩略图的逻辑坐标（二维兜底那条路用它，见 app.mjs 的 thumbPose）。
 *  实际画布 = 逻辑尺寸 × THUMB_W / 84，两边一起缩放，字面量不用改。 */
export const THUMB_LOGIC_W = 84;

const ASPECT = THUMB_W / THUMB_H;
const FOV = 40;              // 与中间编辑区同一个视野角
const AZ = -16, EL = 8;      // 与中间编辑区**默认机位**同一个角度（S.cam 的初值）
const BASE_HEIGHT = 175;     // 预设和人物无关，统一按标准身高烘
const BASE_GIRTH = 0.5;
const MESH_COLOR = 0xe4e0d6;   // 石膏白，与 app.mjs 的 PAL[0] 同一族
const BG = 0x181927;         // = scene3.background，和中间同一块底色

/* 三个小向量工具。engine.mjs 里有同名内部函数但没导出，这里自带一份，
   免得为了缩略图去动引擎的导出面。 */
const _sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const _crs = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const _nz = (a) => {
  const L = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / L, y: a.y / L, z: a.z / L };
};

/**
 * 给一帧骨架算「装得下它」的机位。**纯数学，不碰 DOM**，可以在 Node 里单测。
 *
 * 为什么不用一个写死的距离：预设里既有站姿（高 1.8 m）也有坐、蹲、躺 ——
 * 写死距离的话站立会顶满、躺下会小成一条线。
 *
 * 算法分三步，顺序不能换：
 *   ① 看向这一帧世界包围盒的中心 —— 看向点投影出来正好落在画心（rel=0），
 *      所以这一步就把人摆到中间了；
 *   ② 按包围盒估一个起始距离；
 *   ③ 迭代：量出**投影后**的包围盒，把它的中心拉到 (W/2, H×centerY)、
 *      再把距离收到「包围盒占画幅的 fillX / fillY」。
 *      两个量都留在参数里，是因为卡片有具体形状：底下压着一条动作名标签带，
 *      竖直方向既不能占满、中心也不能放在正中。
 *
 * ⚠️ 坑：「调看向点」和「调距离」必须分开做。第一版把两者塞在同一步里同时改，
 * 结果起始看向点偏低 → 量出来的包围盒离画心几万像素 → 反推的距离被顶到上限，
 * 越迭代越飞（实测 66 个预设全部出画，最惨的一个 y 偏到 1824 px）。
 * 现在的顺序是先摆正、再收距离，收敛到亚像素。
 *
 * ⚠️ 坑二：平移看向点必须沿**相机的 right / up 轴**，不能沿世界轴 ——
 * az/el 一偏，世界轴和画布轴就不重合了，用世界轴调会越调越歪。
 *
 * @param {Array} f    fk() 的结果
 * @param {number} W   画布宽（像素）
 * @param {number} H   画布高（像素）
 */
export function fitCamera(f, W = THUMB_W, H = THUMB_H, opt = {}) {
  const az = opt.az !== undefined ? opt.az : AZ;
  let el = opt.el !== undefined ? opt.el : EL;
  const fov = opt.fov !== undefined ? opt.fov : FOV;
  const fillX = opt.fillX !== undefined ? opt.fillX : 0.92;   // 水平方向（撑开的 T 型 / 踢腿靠它定距离）
  const fillY = opt.fillY !== undefined ? opt.fillY : 0.68;   // 竖直方向
  /* 包围盒中心要落在画布的哪个高度比例上。
     卡片底下压着一条「动作名」标签带（`.pcard .nm`，约 31 / 122 px ≈ 25% 高）。
     画面按 0.5 居中的人，脚会被那条带子吃掉 —— 所以人往上提（0.375 ≈ 上四成），
     加上 fillY 0.68，身体正好落在标签带以上：8 ~ 175 px，标签带从 182 px 起。 */
  const centerY = opt.centerY !== undefined ? opt.centerY : 0.375;

  let wMinX = Infinity, wMaxX = -Infinity, wMinY = Infinity, wMaxY = -Infinity;
  let wMinZ = Infinity, wMaxZ = -Infinity;
  for (const b of f) {
    for (const p of [b.o, b.e]) {
      if (p.x < wMinX) wMinX = p.x;
      if (p.x > wMaxX) wMaxX = p.x;
      if (p.y < wMinY) wMinY = p.y;
      if (p.y > wMaxY) wMaxY = p.y;
      if (p.z < wMinZ) wMinZ = p.z;
      if (p.z > wMaxZ) wMaxZ = p.z;
    }
  }
  if (!Number.isFinite(wMinY)) {
    return { az, el, dist: 3, look: { x: 0, y: BASE_HEIGHT * 0.5, z: 0 }, fov, roll: 0, _debug: { hits: 0 } };
  }

  const t = Math.tan((fov * D2R) / 2);
  const look = { x: (wMinX + wMaxX) / 2, y: (wMinY + wMaxY) / 2, z: (wMinZ + wMaxZ) / 2 };

  /* ── 躺卧自动抬高机位（2026-10-29 加）──
   * 问题：仰卧 / 趴卧的人偶，竖直跨度只有 0.3~0.4m、水平跨度却有 1.6~1.8m。
   * 用默认 el=10°（几乎平视）去看，透视会把躺着的身体**压扁成「被缩短的站立人」**
   * —— 姿势其实是对的，但缩略图完全读不出来（实测 45/46/47 三条仰卧全是这样）。
   * 判据：竖直跨度 / 水平跨度 < 0.4 就当躺卧，把机位抬到仰角俯看，
   * 一眼就能看出"人躺在地上"。站 / 坐 / 蹲 / 跪的这个比值都在 0.6 以上，不受影响。 */
  const vSpan = wMaxY - wMinY;
  const hSpan = Math.max(wMaxX - wMinX, wMaxZ - wMinZ, 1e-6);
  if (opt.el === undefined && vSpan / hSpan < 0.4) el = Math.max(el, 58);

  /* 起始距离：竖直装得下身高、水平装得下臂展，取更远的那个。
     斜着看时真实需要更大一点，交给下面的迭代补。 */
  const needV = (wMaxY - wMinY) / fillY / (2 * t);
  const needH = (wMaxX - wMinX) / fillX / (2 * t * (W / H));
  let dist = clamp(Math.max(needV, needH), 0.5, 24);

  let bw = 1, bh = 1, hits = 0, offX = 0, offY = 0, iter = 0;
  for (; iter < 14; iter++) {
    const o = camObj({ az, el, dist, look: { ...look }, fov, roll: 0 });
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
    hits = 0;
    for (const b of f) {
      for (const p of [b.o, b.e]) {
        const s = project(p, o, W, H);
        if (!s) continue;
        hits++;
        if (s.x < bx0) bx0 = s.x;
        if (s.x > bx1) bx1 = s.x;
        if (s.y < by0) by0 = s.y;
        if (s.y > by1) by1 = s.y;
      }
    }
    if (!hits) break;
    bw = Math.max(1, bx1 - bx0);
    bh = Math.max(1, by1 - by0);
    offX = (bx0 + bx1) / 2 - W / 2;
    offY = (by0 + by1) / 2 - H * centerY;

    /* 每像素约合几米（水平竖直各向同性）。换算时**乘**它 —— 第一版写成除，
       等于每步多走了 1/mpp² ≈ 1.5 万倍，25 个预设直接被推到画外。 */
    const mPerPx = (dist * 2 * t) / H;

    /* 先摆正：把投影后的包围盒中心拉回画心 */
    if (Math.abs(offX) > 0.35 || Math.abs(offY) > 0.35) {
      const fwd = _nz(_sub(o.tgt, o.pos));
      const rr = _nz(_crs(fwd, { x: 0, y: 1, z: 0 }));
      const uu = _nz(_crs(rr, fwd));
      /* 像素 → 米。⚠️ 竖直方向要**再翻一次符号**：project() 里
         `y = (0.5 - (rel·uu)/z * fl * 0.5) * H` 自带一个负号，而 x 没有。
         把看向点沿 uu 挪远 → rel·uu 变小 → 屏幕 y 变大 = 内容往下走。
         第一版两个方向用同一个正号，结果竖直方向每轮偏差翻一倍
         （-2.8 → -5.4 → -11 → -22 → -45 → -92 px），63 个预设飞出画外。 */
      const sx = offX * mPerPx;
      const sy = -offY * mPerPx;
      look.x += rr.x * sx + uu.x * sy;
      look.y += rr.y * sx + uu.y * sy;
      look.z += rr.z * sx + uu.z * sy;
    }

    /* 再收距离 */
    const k = Math.max(bw / (W * fillX), bh / (H * fillY));
    if (Math.abs(k - 1) < 0.006 && Math.abs(offX) <= 0.35 && Math.abs(offY) <= 0.35) break;
    dist = clamp(dist * k, 0.5, 24);
  }

  return {
    az, el, dist, look, fov, roll: 0,
    /* 量出来的东西一并带出去 —— 单测不用再算一遍 */
    _debug: { bw, bh, hits, offX, offY, iter },
  };
}

/** 预设 → 这一帧的骨骼。和 app 的 applyPreset 走同一条路（restPose = ZERO + STAND）。
 *
 *  ⚠️ `limbs` 必须一起带上（2026-10-29 修）。图库姿势是拟合反解出来的，带肢体比例系数
 *  （比如前臂 1.23×）。原来这里只传 pose，缩略图按**默认比例**渲染，
 *  而点开卡片后中间那个人偶是按**拟合比例**渲染的 —— 同一张卡前后不是同一具人偶，
 *  用户看到的就是「点进去人变了」。默认值留空兼容老调用。 */
export function frameOfPreset(pose, limbs) {
  const p = clampPose({ ...ZERO, ...STAND, ...(pose || {}) });
  return { pose: p, f: fk({ pose: p, height: BASE_HEIGHT, girth: BASE_GIRTH, limbs: clampLimbs(limbs) }) };
}

/** 让出主线程。
 *  优先用 requestIdleCallback —— 它等浏览器手头没事了再叫我们，所以烘的过程中
 *  用户点点点还是有响应的；没有这个 API 就退回 setTimeout。
 *  （烘 66 张在软件渲染下要 2 秒多，硬占主线程会很卡；有独显的机器一般几十毫秒。） */
const _idle = () => new Promise((res) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => res(), { timeout: 120 });
  else setTimeout(res, 0);
});

/**
 * 建一个缩略图烘焙器。
 *
 * @param {object}  o
 * @param {object}  o.doll      loadDoll() 的结果
 * @param {Array}   o.presets   PRESETS（引用同一个数组，之后用户新存的动作也能补烘）
 * @param {Function} o.onReady  第 i 张烘好时回调（用来重画那张卡）
 */
export function createPresetBaker(o = {}) {
  const presets = o.presets || [];
  const onReady = o.onReady || null;

  const cache = new Map();      // i -> { url, img, cam, ready }
  const queued = new Set();     // 「没烘过、排队补烘」的索引
  const info = { ok: false, why: "", baked: 0, total: 0, ms: 0 };

  let renderer = null, scene = null, cam3 = null, rig = null, mesh = null, ret = null, restFrame = null;
  let tried = false;

  function setup() {
    if (info.ok) return true;
    if (tried) return false;                   // 试过一次了，别反复试
    tried = true;
    if (!o.doll) { info.why = "人偶还没加载完"; return false; }

    let cv = null;
    try {
      cv = document.createElement("canvas");
      cv.width = THUMB_W; cv.height = THUMB_H;
      /* preserveDrawingBuffer：下面要拿 toDataURL 把画面抠出来。
         不开这个，画布可能在编码前被清空。离屏固定尺寸，这点开销可以忽略。
         antialias: **关掉**。合成本来就是按 2 倍尺寸渲、再让浏览器缩一半贴到
         88 px 的卡片上，等于自带 2× 超采样，MSAA 纯属白花 ——
         实测这段在软件渲染下占了烘焙总时长的一大半。 */
      renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: false, alpha: false, preserveDrawingBuffer: true });
    } catch (e) {
      info.why = "拿不到 WebGL 上下文（" + (e && e.message ? e.message : e) + "）";
      renderer = null;
      return false;
    }
    renderer.setPixelRatio(1);
    renderer.setSize(THUMB_W, THUMB_H, false);
    renderer.setClearColor(BG, 1);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);

    /* 灯光**逐项照抄**中间编辑区（app.mjs initGL）。
       那边这组数值是量过色调曲线定下来的（环境光占比高，人偶不是一半白一半黑），
       抄错一个数，底部和中间就不是同一具人偶了。 */
    /* 2026-10-31 第二轮：环境光 0.60→0.40、主光 1.60→1.62（与 app.mjs initGL 同步），
       并开**自阴影** —— 卡片上人偶也要有腋下/胯下的暗部，否则跟画布上不是同一具。 */
    /* 主光 30° 俯角 —— 必须跟 app.mjs 同参数，理由见那里的长注释
       （高位直下打会把胸腹压成凹陷）。三份拷贝：app / preset_thumbs / cam_thumbs。 */
    const key = new THREE.DirectionalLight(0xfff8f2, 1.45); key.position.set(-1.5, 2.0, 3.6);
    const fill = new THREE.DirectionalLight(0xf6f8fc, 0.62); fill.position.set(2.6, 1.3, 2.4);
    const rim = new THREE.DirectionalLight(0xffffff, 0.50); rim.position.set(0.2, 2.6, -3.2);
    const amb = new THREE.AmbientLight(0xffffff, 0.72);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    key.castShadow = true;
    key.shadow.mapSize.set(512, 512);          // 缩略图只有 100 多像素，512 足够
    key.shadow.normalBias = 0.015;
    key.shadow.bias = -0.0004;
    key.shadow.camera.left = -1.8; key.shadow.camera.right = 1.8;
    key.shadow.camera.top = 1.8; key.shadow.camera.bottom = -1.8;
    key.shadow.camera.near = 0.5; key.shadow.camera.far = 16;
    key.shadow.camera.updateProjectionMatrix();   // 2026-10-31 随石膏材质重排，与 app.mjs initGL 同步
    scene.add(key, fill, rim, amb);

    /* 地面 + 网格。中间那块网格不透明度 0.85，照搬到这个尺寸有两个问题：
       ① 糊成一片麻；② 网格远端的边线正好落在腰的高度，卡片上看着像系了条腰带。
       压到 0.34 —— 保留「站在同一个台面上」的信息，但不跟人偶抢。 */
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.MeshBasicMaterial({ color: 0xc2cad6, transparent: true, opacity: 0.055, depthWrite: false })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.005;
    scene.add(ground);

    const grid = new THREE.GridHelper(8, 32, 0xdae1ec, 0x98a2b3);
    grid.material.opacity = 0.34;
    grid.material.transparent = true;
    scene.add(grid);

    rig = buildDollRig(o.doll);
    mesh = buildDollMesh(o.doll, rig, { color: MESH_COLOR });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);

    ret = createRetargeter(o.doll, rig, {
      mapping: RIG_TO_MODEL,
      rigRestDirs: Object.fromEntries(BONES.map((b) => [b.n, b.d])),
      rigBoneOrder: BONES.map((b) => b.n),
    });

    restFrame = fk({ pose: { ...ZERO }, height: BASE_HEIGHT, girth: BASE_GIRTH });
    cam3 = new THREE.PerspectiveCamera(FOV, ASPECT, 0.05, 200);

    info.ok = true;
    return true;
  }

  /** 同步烘一张（用完就绪的 rig / 画布，不能和别的烘交错 —— JS 单线程，同步块不会交错）。 */
  function shoot(i) {
    const p = presets[i];
    if (!p || !p.p) return null;
    const { f } = frameOfPreset(p.p, p.limbs);
    ret.update(f, restFrame);
    /* 骨头的世界矩阵要立刷新：skeleton.update() 读的是 bone.matrixWorld，
       而 render() 里的 updateMatrixWorld 排在 skeleton 取数之后。 */
    rig.bones[0].updateMatrixWorld(true);

    const cam = fitCamera(f, THUMB_W, THUMB_H);
    const co = camObj(cam);
    cam3.position.set(co.pos.x, co.pos.y, co.pos.z);
    cam3.lookAt(co.tgt.x, co.tgt.y, co.tgt.z);
    cam3.updateProjectionMatrix();

    renderer.render(scene, cam3);
    return { url: renderer.domElement.toDataURL("image/png"), cam };
  }

  function store(i, r) {
    const img = new Image();
    img.src = r.url;
    const entry = { url: r.url, img, cam: r.cam, ready: false };
    cache.set(i, entry);
    const done = () => {
      entry.ready = true;
      if (onReady) { try { onReady(i); } catch (e) { /* 回调出错不该把烘焙拖停 */ } }
    };
    /* 等解码完再通知 —— 不然回调里第一次 drawImage 会画不出东西。
       decode() 不支持就退到 onload。 */
    if (img.decode) img.decode().then(done, done);
    else img.onload = done;
  }

  /** 后台把还没烘的补齐。可重复调用，已经在跑就直接返回。 */
  let running = false;
  async function bakeAll() {
    if (running) return info.baked;
    if (!setup()) return 0;
    running = true;
    const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
    try {
      info.total = presets.length;
      for (let i = 0; i < presets.length; i++) {
        if (cache.has(i)) continue;
        const r = shoot(i);
        if (r) { store(i, r); info.baked++; }
        /* 每 2 张让出主线程一次：单张要跑蒙皮渲染 + PNG 编码，
           连着烘太多会让界面一格一格地卡。让出一次的开销远小于一次卡顿。 */
        if (i % 2 === 1) await _idle();
      }
    } finally {
      running = false;
      info.ms = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0);
    }
    return info.baked;
  }

  /** 用户新存的动作：排一张、让主线程先喘口气再烘。 */
  function queue(i) {
    if (queued.has(i) || !info.ok) return;
    queued.add(i);
    setTimeout(() => {
      queued.delete(i);
      if (cache.has(i)) return;
      const r = shoot(i);
      if (r) { store(i, r); info.baked++; }
    }, 0);
  }

  /** 烘好了就返回可以 drawImage 的图，否则 null（调用方画二维兜底）。 */
  function image(i) {
    const t = cache.get(i);
    if (t && t.ready) return t.img;
    if (!t) queue(i);
    return null;
  }

  /** 第 i 张用的机位（画关节要用同一套相机投影，否则点会飘）。 */
  function cam(i) {
    const t = cache.get(i);
    return t ? t.cam : null;
  }

  /** 丢掉第 i 张的缓存并重烘（2026-11-03 库管理「替换」用）。
   *
   *  为什么必须有：卡片上的缩略图是**启动时烘好缓存**的。用户把一张卡的动作替换掉之后，
   *  缓存里还是替换前的姿势 —— 卡片换个画法（照片→人偶）却画的是老姿势，
   *  看起来就像"替换没生效"。这里清掉再排一次，画出来才是改后的样子。 */
  function invalidate(i) {
    cache.delete(i);
    queued.delete(i);
    if (info.ok) queue(i);
  }

  function dispose() {
    cache.clear();
    if (renderer) { try { renderer.dispose(); } catch (e) { /* 忽略 */ } }
    renderer = null; scene = null; cam3 = null; rig = null; mesh = null; ret = null;
    info.ok = false;
  }

  return {
    get ok() { return info.ok; },
    get why() { return info.why; },
    get baked() { return info.baked; },
    get total() { return info.total; },
    get ms() { return info.ms; },
    image, cam, bakeAll, invalidate, dispose,
  };
}
