/**
 * 镜头库构图预览 · 离屏三维烘焙
 * ============================
 * 2026-10-30 用户第二次提要求：「在镜头库里的我要的是皮偶人 不是姿势图」。
 * 第一版预览是 OpenPose 骨架（`kpFromPose` + `drawKp18`）—— 那是**出图产物**的样子，
 * 但挑机位时人要的是「这具人偶在这个机位下长什么样」，骨架读不出胖瘦、朝向、遮挡。
 *
 * 所以改成和动作库缩略图**同一套做法**：一个离屏 three.js 渲染器，把人偶（网格 + 蒙皮）
 * 按机位预设的 az/el/dist/fov/roll 真渲一遍，烘成小图。
 * 于是镜头卡和动作卡、画布中间那具人偶是同一套网格、同一套灯光、同一套机位语言。
 *
 * ── 为什么不借画布那块渲染器 ──
 * 同 preset_thumbs.mjs：中间画布尺寸跟窗口走、挂着交互，借来画缩略图会把视角搞乱。
 *
 * ── 为什么人物固定「立正站姿」 ──
 * 镜头卡之间只能差「机位」这一个变量。跟着当前动作走的话，换个动作整排 19 张全变，
 * 就没法横向比景别和角度了。所以姿势钉死 `ZERO + STAND`（手臂自然垂下），
 * 身高 / 体型也用标准 175cm —— 预设的 dist/ly 本来就是按成人量的。
 *
 * ── 画幅 ──
 * 出图画幅（`S.frame`）决定烘焙图的宽高比：竖版出竖图、横版出横图，
 * 卡片上按画幅框等比内接、框外压暗。所以画幅一变要 `setAspect()` 重烘
 * （19 张、每张几十毫秒，只在切画幅时发生）。
 */

import { THREE, buildDollRig, buildDollMesh, createRetargeter, RIG_TO_MODEL } from "./doll/doll_view.mjs";
import { BONES, ZERO, STAND, D2R, clampPose, fk, bone, camObj } from "./engine.mjs";
import { headPoints, HEAD_LEN } from "./pose_export.mjs";

const BASE_HEIGHT = 175;     // 预设按成人量：站姿 1.75m
const BASE_GIRTH = 0.5;
const OUT_W = 256;           // 烘焙图宽（卡片显示 128，正好 2 倍）
const MESH_COLOR = 0xe4e0d6;   // 石膏白，与 app.mjs 的 PAL[0] 同一族
const BG = 0x181927;         // = 中间画布底色 / 动作卡底色

/** 让出主线程（同 preset_thumbs: 烘的过程中界面还能响应） */
const idle = () => new Promise((res) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => res(), { timeout: 120 });
  else setTimeout(res, 0);
});

/** 一条机位预设 → 相机参数。视线点按预设的 ly / aim 落在**站姿人偶**身上。
 *
 *  `aim`（特写 / 大特写）在 app 里走的是 `facePointWorld()` —— 那要 live 人偶。
 *  这里人偶是烘出来的临时对象，所以直接用同一套 `headPoints()` 推鼻梁 / 双眼中心，
 *  和出图、和拟合用的是同一份解剖系数。 */
export function camOfPreset(p, f) {
  let look = { x: 0, y: p.ly == null ? 0.95 : p.ly, z: 0 };
  if (p.aim) {
    const head = headPoints(bone(f, "head"), HEAD_LEN);      // height 175 → 系数 1
    if (p.aim === "nose") look = head.nose;
    else if (p.aim === "eyes") {
      look = {
        x: (head.l_eye.x + head.r_eye.x) / 2,
        y: (head.l_eye.y + head.r_eye.y) / 2,
        z: (head.l_eye.z + head.r_eye.z) / 2,
      };
    }
  }
  return { az: p.az, el: p.el, dist: p.dist, fov: p.fov, roll: p.roll, look };
}

/**
 * 建镜头预览烘焙器。
 *
 * @param {object}   o
 * @param {object}   o.doll      loadDoll() 的结果
 * @param {Array}    o.presets   CAM_PRESETS
 * @param {Function} o.onReady   第 i 张烘好时回调（重画那张卡）
 * @param {number}   o.aspect    出图画幅宽高比（frame.w / frame.h）
 */
export function createCamBaker(o = {}) {
  const presets = o.presets || [];
  const onReady = o.onReady || null;
  const cache = new Map();          // i -> { img, ready }
  const info = { ok: false, why: "", baked: 0, total: 0, ms: 0, w: 0, h: 0 };

  let renderer = null, scene = null, cam3 = null, rig = null, mesh = null, ret = null;
  let standF = null, restF = null, tried = false;
  let aspect = o.aspect || 0.75;
  /* 画幅版本号：烘的过程中用户又改了画幅 → gen 变 → 这一轮作废、按新的重来。
     没有它会出现「图上还是旧画幅」的错位（cache 清了，但循环还在跑旧的尺寸）。 */
  let gen = 0;

  const sizeFor = (a) => {
    const w = OUT_W;
    const h = Math.max(48, Math.min(1024, Math.round(w / a)));
    return { w, h };
  };

  function setup() {
    if (info.ok) return true;
    if (tried) return false;
    tried = true;
    if (!o.doll) { info.why = "人偶还没加载完"; return false; }

    const sz = sizeFor(aspect);
    let cv = null;
    try {
      cv = document.createElement("canvas");
      cv.width = sz.w; cv.height = sz.h;
      /* preserveDrawingBuffer 同上：下面要 toDataURL 抠图。antialias 关掉 ——
         本来按 2 倍尺寸渲、再缩到 128px 的卡片上，等于自带超采样。 */
      renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: false, alpha: false, preserveDrawingBuffer: true });
    } catch (e) {
      info.why = "拿不到 WebGL 上下文（" + (e && e.message ? e.message : e) + "）";
      renderer = null;
      return false;
    }
    renderer.setPixelRatio(1);
    renderer.setSize(sz.w, sz.h, false);
    renderer.setClearColor(BG, 1);
    info.w = sz.w; info.h = sz.h;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);

    /* 灯光 / 地面 / 网格 **逐项照抄** preset_thumbs.mjs 的 setup()——
       那边是量过色调曲线定的（环境光占比高，人偶不是一半白一半黑）。
       要改就两边一起改，否则镜头卡和动作卡不是同一具人偶。 */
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

    /* 姿势钉死：立正（手臂自然垂下）。只在建的时候摆一次，之后每张只换相机。 */
    standF = fk({ pose: clampPose({ ...ZERO, ...STAND }), height: BASE_HEIGHT, girth: BASE_GIRTH });
    restF = fk({ pose: { ...ZERO }, height: BASE_HEIGHT, girth: BASE_GIRTH });
    ret.update(standF, restF);
    rig.bones[0].updateMatrixWorld(true);      // skeleton 读 matrixWorld，必须立刷新

    cam3 = new THREE.PerspectiveCamera(38, sz.w / sz.h, 0.02, 200);
    info.ok = true;
    return true;
  }

  function shoot(i) {
    const p = presets[i];
    if (!p) return null;
    const cam = camOfPreset(p, standF);
    const co = camObj(cam);
    cam3.fov = cam.fov;
    cam3.aspect = info.w / info.h;
    cam3.updateProjectionMatrix();
    cam3.position.set(co.pos.x, co.pos.y, co.pos.z);
    cam3.lookAt(co.tgt.x, co.tgt.y, co.tgt.z);
    /* ⚠️ roll 的符号和 app.mjs 的 camera() 一致（正号）。lookAt 会重设四元数，
       所以每次都要在 lookAt 之后再转 —— 不是累加。 */
    if (cam.roll) cam3.rotateZ(cam.roll * D2R);
    renderer.render(scene, cam3);
    return renderer.domElement.toDataURL("image/png");
  }

  function store(i, url) {
    const img = new Image();
    const entry = { img, ready: false };
    cache.set(i, entry);
    const done = () => {
      entry.ready = true;
      if (onReady) { try { onReady(i); } catch (e) { /* 回调出错不该把烘焙拖停 */ } }
    };
    img.src = url;
    if (img.decode) img.decode().then(done, done);
    else img.onload = done;
  }

  let running = false;
  async function bakeAll() {
    if (running) return info.baked;      // 正在烘：它会在轮末自己看到 gen 变了再重来
    if (!setup()) return 0;
    running = true;
    const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
    try {
      for (;;) {
        const my = gen;
        info.total = presets.length;
        info.baked = 0;
        for (let i = 0; i < presets.length; i++) {
          if (my !== gen) break;          // 画幅变了：这轮作废
          if (cache.has(i)) continue;
          const url = shoot(i);
          if (url) { store(i, url); info.baked++; }
          if (i % 2 === 1) await idle();
        }
        if (my === gen) break;
      }
    } finally {
      running = false;
      info.ms = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0);
    }
    return info.baked;
  }

  /** 出图画幅变了：换烘焙尺寸 + 全清缓存 + 重烘。返回是否真的重来了一遍。 */
  function setAspect(a) {
    const n = Number(a);
    if (!(n > 0.1 && n < 10) || Math.abs(n - aspect) < 1e-3) return false;
    aspect = n;
    gen++;
    const sz = sizeFor(aspect);
    cache.clear();
    info.baked = 0;
    if (renderer) {
      renderer.setSize(sz.w, sz.h, false);
      info.w = sz.w; info.h = sz.h;
    }
    bakeAll();
    return true;
  }

  function image(i) {
    const t = cache.get(i);
    return t && t.ready ? t.img : null;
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
    get aspect() { return aspect; },
    image, bakeAll, setAspect, dispose,
  };
}
