/**
 * Image Director-Buchi · 节点前端
 * =================================
 *
 * 节点上长这样（自上而下）：
 *
 *   ┌ 打开导演台 ┬ 读取上游图片 ┬ 清空场景 ┐
 *   │ 状态行：共 N 张 · 已选 M 张    ☐ 全选 │
 *   │ ┌───────┬───────┬───────┐            │
 *   │ │原图│姿态│原图│姿态│原图│姿态│      │   ← 卡片区（就是数据本身）
 *   │ └───────┴───────┴───────┘            │
 *
 * 每张卡片两条缩略图：左「原图」、右「原图对应的场景姿态骨骼图」；
 * 右上角 ✕ 删除、右下角 ↑↓ 改顺序、单击选中、Ctrl + 单击多选。
 * 卡片数据存在隐藏控件 scenes_json 里，跟着工作流一起保存。
 *
 * 「打开导演台」→ 全屏浮层（web/ui/），里面是三维人偶编辑器。
 * 浮层要读写节点数据，走 window.__BUCHI_API__ 这个桥。
 */

const NODE_TYPE = "ImageDirectorBuchi";
/* 导演台前端模块的基址。
 *
 * ⚠️ 2026-10-31：**不能**再走 ComfyUI 自带的 `/extensions/`。
 * 那个路由只回 `Etag` + `Last-Modified`，**没有 Cache-Control** —— 浏览器对它走
 * 「启发式缓存」（(now − mtime) × 10% 内压根不发请求），于是改了 .mjs 用户刷新
 * 也还是旧代码。用户连着两次报「说换石膏没换」「说换真人图没换」，都是这个坑，
 * 不是代码没改。
 *
 * 现在改从插件自己的路由取（nodes.py 的 `_register_routes` 里注册，一律 no-store）。
 * 路径推导保持**子目录部署安全**：把 `.../extensions/<插件>/js/xxx.js` 换成
 * `.../buchi_director/ui/`，其余前缀（host / 反向代理子路径）原样保留；
 * 万一路径形态变了（认不出 /extensions/），退回原来的相对写法，功能不受影响。 */
const UI_BASE = (() => {
  const u = new URL(import.meta.url);
  const p = u.pathname.replace(/\/extensions\/[^/]+\/js\/[^/]*$/, "/buchi_director/ui/");
  return new URL(p === u.pathname ? "../ui/" : p, u.origin);
})();
const WATERMARK = "🔒 插件更新关注抖音66953312173\nGitHub: https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi";

/* ── 面板尺寸的三个数（2026-10-11 修「拉不动 + 蓝框超框」时定的） ──
 *
 * 面板在节点里占多高，由**前端**决定，我们只能「申报一个最小高度」+「把 DOM 填满」。
 * 老写法把高度写死在 CSS 里（root:height:auto、卡片区:height:196px），
 * 再在 onResize 里 node.setSize() 硬掰 —— 结果是两头都不对：
 *   ① 用户每拖一下就被弹回去（节点「拉不动」）；
 *   ② 真正分给面板的格子只有 50px（前端 DOM 控件的默认 minHeight），
 *      面板自己长到 300 多 px，就伸出节点外（「蓝框超框」）。
 *
 * 现在的分工：
 *   · 前端负责算格子 → 我们覆盖 computeLayoutSize，申报真实最小高度；
 *   · 我们负责填满格子 → root 用 height:100%，卡片区 flex:1 撑开；
 *   · 谁都不再 node.setSize()（只在建面板时「一次性长够」）。
 */
const LIST_MIN = 108;        // 卡片区最小高度：够看见一张卡的上半截 + 滚动条
const HEADER_FALLBACK = 132; // 表头（按键/状态/提示/水印）兜底高度，真机量到后换成实测值
const DOM_MARGIN = 20;       // 前端给 DOM 控件上下各留 10px 外边距（见 DomWidgets.updateWidgets）


/* ═══════════════════ 0. 拿 app 对象 ═══════════════════
 *
 * ⚠️ 这里**绝对不能**裸写 `app`（写成 `app.registerExtension(...)` 那样）。
 *
 * 实测时间线（同一时钟，真实 Chrome 打开 8188）：
 *   · 官方桥 window.comfyAPI.app.app  在  +309ms  就可用
 *   · 本文件被 ComfyUI 加载            在  +666ms
 *   · 老式全局 window.app              到 +8875ms 才出现
 * 本文件在模块顶层求值，早于 window.app 八秒多 —— 裸用 `app` 当场
 * `ReferenceError: app is not defined`，整个扩展（卡片区、水印、浮层桥）
 * 一个都没装上，节点上就「什么都没有」。
 *
 * 所以：官方桥优先，老式全局兜底，两个都没有就轮询重试（最多 10 秒）。
 * 老插件 Pose-Station-Buchi 用的就是这个「等 app + 延迟注册」写法。
 */
function resolveApp() {
  try {
    const a = window.comfyAPI && window.comfyAPI.app && window.comfyAPI.app.app;
    if (a && typeof a.registerExtension === "function") return a;
  } catch (e) { /* 桥还没建好 */ }
  try {
    const b = (typeof window !== "undefined" && window.app) ||
              (typeof globalThis !== "undefined" && globalThis.app);
    if (b && typeof b.registerExtension === "function") return b;
  } catch (e) { /* 忽略 */ }
  return null;
}

/** 运行期取 app（节点回调、交互里用）。取不到返回 null，调用方自己兜。 */
const APP = () => resolveApp();

/* ═══════════════════ 1. 通用小工具 ═══════════════════ */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 给节点原型上的方法挂回调：先跑原来的，再跑我们的（异常不影响原逻辑） */
function chain(obj, name, fn) {
  if (!obj) return;
  const orig = obj[name];
  obj[name] = function () {
    let r;
    if (typeof orig === "function") r = orig.apply(this, arguments);
    try { fn.apply(this, arguments); } catch (e) { console.warn("[图像导演台]", e); }
    return r;
  };
}

function findWidget(node, name) {
  return ((node && node.widgets) || []).find((w) => w.name === name) || null;
}
function getVal(node, name, dflt) {
  const w = findWidget(node, name);
  return w ? w.value : dflt;
}
function setVal(node, name, v) {
  const w = findWidget(node, name);
  if (!w) return false;
  if (w.value !== v) {
    w.value = v;
    try { w.callback?.(v, APP()?.canvas, node, null, null); } catch (e) { /* 忽略 */ }
  }
  return true;
}

/** 内部控件在节点上藏起来（值照常序列化进工作流）。 */
function hideWidget(node, name) {
  const w = findWidget(node, name);
  if (!w) return;
  w.type = "idHidden";
  w.computeSize = () => [0, -4];
  w.computeLayoutSize = () => ({ minHeight: 0, minWidth: 0 });
  w.hidden = true;
  try {
    if (w.element) w.element.style.display = "none";
    if (w.inputEl) w.inputEl.style.display = "none";
  } catch (e) { /* 忽略 */ }
}

/** 控件显示名中文化（2026-10-31 用户要求）。**只改 label，不改 name** ——
    工作流按 name + 位置序列化，改 name 会把老档的值打乱。
    nodes.py 里已经写了 label；这里再兜一层：万一某个前端版本不认
    INPUT_TYPES 里的 label，就在建节点时手动补上。 */
const WIDGET_LABELS = {
  frame_w: "画幅宽度",
  frame_h: "画幅高度",
  fov_y: "垂直视角°",
};
function applyWidgetLabels(node) {
  for (const name in WIDGET_LABELS) {
    const w = findWidget(node, name);
    if (!w) continue;
    try {
      // 前端若已按 nodes.py 的 label 显示，就别覆盖（保留那边为准）
      if (!w.label || w.label === name) w.label = WIDGET_LABELS[name];
    } catch (e) { /* 忽略 */ }
  }
}

/** 这个节点现在被选中了吗（水印显隐的判据）。 */
function nodeSelected(node) {
  try {
    const cv = APP() && APP().canvas;
    if (!cv) return false;
    if (cv.selected_nodes && cv.selected_nodes[node.id]) return true;
    if (cv.selectedItems && typeof cv.selectedItems.has === "function" && cv.selectedItems.has(node)) return true;
  } catch (e) { /* 忽略 */ }
  return false;
}

/* ═══════════════════ 2. 场景卡片数据 ═══════════════════
 *
 *   { id, name, photo, photoFrom, pose, data, selected }
 *     photo     原图地址（上游图片的 /view 地址，或「保存场景」的截图）
 *     photoFrom "upstream" | "shot" —— 判断保存时该不该覆盖原图列
 *     pose      姿态骨骼图缩略图（dataURL）
 *     data      可编辑数据（摆好姿势的那份姿态），浮层左栏载入用
 */

function getScenes(node) {
  try {
    const raw = String(getVal(node, "scenes_json", "[]") || "[]");
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a : [];
  } catch (e) {
    console.warn("[图像导演台] scenes_json 解析失败，按空处理", e);
    return [];
  }
}

function setScenes(node, list) {
  setVal(node, "scenes_json", JSON.stringify(list || []));
  renderCards(node);
  syncStatus(node);
  try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
  /* 2026-10-30 S7：浮层左栏和素材抽屉列的是**同一份**数据，所以任何一次写
     都要让浮层重画一遍 —— 否则在节点上点卡片 ✕ 删掉一张，浮层里那一行还留着，
     点它会去操作一个已经不存在的 id（什么都不发生，用户只会觉得"删不掉"）。
     浮层没开时这个调用是空转，开销可以忽略。 */
  try { window.__BUCHI?.refreshScenes?.(); } catch (e) { /* 忽略 */ }
  /* 老卡的骨架封面补成人偶封面（见 upgradeSkellyThumbs）。延后跑，
     不挡这次写回；命中不到就什么都不做。 */
  try { upgradeSkellyThumbs(node); } catch (e) { /* 忽略 */ }
}

/* ── 把「黑底骨架」封面补成「人偶 + 骨骼节点」 ────────────────────────
 *
 *  2026-10-30 用户：「这个识别出来的不能是人偶然后带骨骼节点的吗」。
 *  起因：素材卡右上角「↑ 收进方案」走 collectFromMaterial —— 它直接把卡片
 *  push 进去，不走 saveScene，所以没有封面烘焙。这里兜住**已经存下来的老卡**：
 *  不用用户一张张重新点一遍。
 *
 *  判据：`pose` 是 PNG（骨架图固定 toDataURL("image/png")），人偶缩略图是 JPEG。
 *  补完就变成 JPEG，不会反复命中。
 *
 *  ⚠️ 一次最多补 12 张：每张要摆姿 + 渲一帧（30~80ms），一口气几十张会卡住
 *     整个工作流页面。剩下的下次写回时接着补。 */
function isSkellyCover(p) {
  return typeof p === "string" && p.indexOf("data:image/png") === 0;
}
function upgradeSkellyThumbs(node) {
  if (node.__idDollBusy) return;
  node.__idDollBusy = true;
  setTimeout(() => {
    node.__idDollBusy = false;
    const list = getScenes(node);
    const todo = list.filter((s) => kindOf(s) === "shot" && s.data
      && s.data.people && s.data.people.length
      && !s.data.dollPng && isSkellyCover(s.pose));
    if (!todo.length) return;
    let n = 0;
    for (const s of todo.slice(0, 12)) {
      try {
        const t = window.__BUCHI?.bakeDollFor?.(s.data);
        if (t) { s.pose = t; n++; }
      } catch (e) { /* 单张失败不影响其他 */ }
    }
    if (n) setScenes(node, list);
  }, 600);
}

function newId() {
  return "s" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
}

/* 卡片分成四种身份（2026-10-17 定的两段式，2026-10-30 扩成四类素材）：
 *
 *   "material" 素材 —— 导入的原图，只当原料，**不参与输出**
 *   "pose"     姿势素材 —— 只有姿势，**不带镜头参数**（S7 新增）
 *   "camera"   镜头素材 —— 只有机位，**不带姿势数据**（S7 新增）
 *   "shot"     组合素材（方案）—— 姿势 + 镜头快照，勾上的才出图
 *
 * 为什么 pose / camera 也归「素材区」而不是「方案区」：
 *   出图的**最小单元是「组合」** —— `run()` 要的是「人摆在哪 + 用哪个机位」两件事
 *   同时确定。只有姿势或只有机位的卡单独出不了图（缺一半），所以它们和原图一样
 *   只当原料：能存、能载入、能互相拼，但**不占输出数量**。
 *
 * 老卡没有 kind 字段，一律当 shot —— 保持原行为。 */
const KINDS = ["material", "pose", "camera", "shot"];
function kindOf(s) {
  const k = s && s.kind;
  return KINDS.includes(k) ? k : "shot";
}

/** 删掉一张卡（卡片右上 ✕ 和浮层左栏的删除按钮共用这一条）。
 *
 *  2026-10-17 抽出来：用户报「左栏场景列表里的怎么删除啊」—— 左栏原来只是节点卡片区的
 *  只读镜像，删东西得先关浮层去节点上找 ✕，很不合理。左栏要能删，就得有个共同实现，
 *  不能被两处各写一遍（早晚有一处忘记清 parent）。
 *
 *  ⚠️ 删父卡必须把子卡的 parent 清掉，否则徽章一直显示「↳」却找不到父卡，用户会当 bug。 */
function dropScene(node, id) {
  const list = getScenes(node);
  const k = list.findIndex((x) => x.id === id);
  if (k < 0) return null;
  const gone = list[k];
  list.splice(k, 1);
  list.forEach((x) => { if (x.parent === gone.id) x.parent = ""; });
  if (node.__idActive === gone.id) {
    node.__idActive = list[Math.min(k, list.length - 1)]?.id || null;
  }
  setScenes(node, list);
  writeActivePose(node);
  return gone;
}

/* 卡片「从哪来」（2026-10-17 第 2 批）：
 *
 *   photo   原图素材（导入进来的，不输出）
 *   detect  原图识别 → 直接收进方案（没动过手）
 *   edit    在别人的基础上改出来的（挂了 parent）
 *   preset  从动作库 / 镜头库套出来的
 *   scratch 从零摆出来的
 *   import  从外部 JSON 导入的
 *
 * ⚠ 老卡没有 origin —— **不猜**，就不显示徽章。硬猜成"手改"会让
 *   「识别版和手改版并列」这件事在升级后立刻失真，用户没法分辨哪张是原始的。 */
const ORIGIN_META = {
  photo:   { t: "原图", c: "#8b93a7" },
  detect:  { t: "识别", c: "#4a9eff" },
  edit:    { t: "手改", c: "#ff9d3c" },
  preset:  { t: "预设", c: "#b07cff" },
  scratch: { t: "自建", c: "#43c6b8" },
  import:  { t: "导入", c: "#4caf7d" },
};
function originOf(s) {
  const o = s && s.origin;
  return (o && ORIGIN_META[o]) ? o : "";
}

/** 角上的来源徽章（方案卡 / 左栏行共用一套配色）。 */
function originBadge(s) {
  const o = originOf(s);
  if (!o) return null;
  const m = ORIGIN_META[o];
  const el = document.createElement("span");
  el.className = "id-badge";
  el.dataset.origin = o;
  el.textContent = (s.parent ? "↳" : "") + m.t;
  el.style.cssText = "position:absolute;left:3px;bottom:3px;z-index:4;"
    + "font-size:8px;line-height:11px;padding:0 3px;border-radius:3px;"
    + "font-weight:700;letter-spacing:.2px;pointer-events:none;"
    + "background:" + m.c + ";color:#0b0c11";
  return el;
}

/* ═══════════════════ 3. 节点上的卡片区 ═══════════════════ */

/* ── 卡片尺寸（2026-10-30 用户要求：跟图片批量处理节点一样，拖右下角手柄放大缩小） ──
 *
 * 两段卡片不是一个尺寸模型，所以存两个数：
 *   · 素材卡（原图 / 姿势 / 镜头）= 小方块，边长 mat
 *   · 方案卡 = 竖版 3:4，宽度 shot（高度由 aspect-ratio 自己算）
 * 手柄只拖一个方向也够用 —— 按比例联动，两段的视觉倍率始终一致。
 *
 * 落盘：隐藏控件 card_size（"56x132"），跟着工作流保存；空 / 坏值回退默认。
 * 生效：往卡片区的 CSS 变量 --id-mat / --id-shot 里写，**只动样式不重绘** ——
 *      拖动过程中重建卡片会卡，而且会把滚动位置和双击判定搞乱。 */
/* 2026-10-31：默认尺寸 56 → 68 / 132 → 150。
   原因：原图卡现在是「原图 + 骨骼图」两格并排，一格只有 56px 时骨骼线糊成一团
   （实测缩略图里只看得清一条竖线）。68 一格 = 整卡 138px，骨骼还能认出来。
   ⚠️ 老工作流里存着 card_size="56x132" 的照旧按 56/132 渲染 —— 这里只改默认值，
      不做迁移，别去动用户已经调好的尺寸。 */
const CARD_DEF = { mat: 68, shot: 150 };
const CARD_MIN = { mat: 32, shot: 68 };
const CARD_MAX = { mat: 220, shot: 520 };
/* 方案宽 / 素材边长的默认比例：拖动时按它联动（素材 68 → 方案 150）。 */
const CARD_RATIO = CARD_DEF.shot / CARD_DEF.mat;

function clampN(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

/** 读卡片尺寸（坏值一律回退默认，绝不把 NaN 灌进 CSS）。 */
function getCardSize(node) {
  const raw = String(getVal(node, "card_size", "") || "");
  const m = raw.match(/(\d+)\s*[x×*]\s*(\d+)/i);
  let mat = CARD_DEF.mat;
  let shot = CARD_DEF.shot;
  if (m) {
    mat = parseInt(m[1], 10) || mat;
    shot = parseInt(m[2], 10) || shot;
  }
  return {
    mat: clampN(Math.round(mat), CARD_MIN.mat, CARD_MAX.mat),
    shot: clampN(Math.round(shot), CARD_MIN.shot, CARD_MAX.shot),
  };
}

/** 把尺寸灌进卡片区的 CSS 变量（只动样式，不落盘）。 */
function applyCardSize(node) {
  const list = node.__idList;
  if (!list) return;
  const s = getCardSize(node);
  list.style.setProperty("--id-mat", s.mat + "px");
  list.style.setProperty("--id-shot", s.shot + "px");
}

/** 写卡片尺寸（落盘到隐藏控件，跟着工作流保存）。 */
function setCardSize(node, mat, shot) {
  const m = clampN(Math.round(mat), CARD_MIN.mat, CARD_MAX.mat);
  const s = clampN(Math.round(shot), CARD_MIN.shot, CARD_MAX.shot);
  setVal(node, "card_size", m + "x" + s);
  applyCardSize(node);
  return { mat: m, shot: s };
}

/** 卡片区右下角的缩放手柄（抄「图片批量处理节点」那套手感）：
 *  拖动 = 两段卡片按比例一起放大 / 缩小；双击 = 恢复默认（CARD_DEF，现为 68×150）。
 *  ⚠️ 拖动过程中**只写 CSS 变量、绝不重绘卡片** —— 重绘会丢滚动位置，
 *     双击进导演台也会被重建的元素吃掉。松手才落盘。 */
function makeSizeHandle(node) {
  const h = document.createElement("div");
  h.setAttribute("data-act", "card-resize");
  h.title = "拖动：卡片一起放大 / 缩小（原图段 + 输出段按比例联动）\n双击：恢复默认大小";
  h.style.cssText = [
    "position:absolute", "right:2px", "bottom:2px",
    "width:14px", "height:14px", "z-index:7",
    "cursor:nwse-resize", "opacity:.55", "border-radius:3px",
    "background:repeating-linear-gradient(135deg,"
      + "rgba(127,127,140,0.9) 0 1.5px, transparent 1.5px 4px)",
  ].join(";");

  h.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const s0 = getCardSize(node);
    const x0 = e.clientX;
    const y0 = e.clientY;
    let now = { mat: s0.mat, shot: s0.shot };
    try { h.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    h.style.opacity = "1";

    const move = (ev) => {
      /* 对角拖动取平均：只往右拖也变大，只往下拖也变大，斜着拖最快 */
      const d = ((ev.clientX - x0) + (ev.clientY - y0)) / 2;
      const mat = clampN(Math.round(s0.mat + d), CARD_MIN.mat, CARD_MAX.mat);
      const shot = clampN(Math.round(mat * CARD_RATIO), CARD_MIN.shot, CARD_MAX.shot);
      now = { mat, shot };
      const list = node.__idList;
      if (list) {
        list.style.setProperty("--id-mat", mat + "px");
        list.style.setProperty("--id-shot", shot + "px");
      }
    };
    const up = () => {
      h.removeEventListener("pointermove", move);
      h.removeEventListener("pointerup", up);
      h.removeEventListener("pointercancel", up);
      h.style.opacity = ".55";
      try { h.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      setCardSize(node, now.mat, now.shot);
      if (now.mat !== s0.mat) setHint(node, "卡片大小：" + now.mat + "×" + now.shot + "（双击手柄恢复默认）");
    };
    h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up);
    h.addEventListener("pointercancel", up);
  });

  h.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    setCardSize(node, CARD_DEF.mat, CARD_DEF.shot);
    setHint(node, "卡片大小已恢复默认（" + CARD_DEF.mat + "×" + CARD_DEF.shot + "）");
  });

  return h;
}

function mkBtn(label, onClick) {
  const b = document.createElement("button");
  b.textContent = label;
  b.style.cssText = [
    "box-sizing:border-box", "padding:3px 6px", "font-size:11px",
    "border-radius:5px", "cursor:pointer", "line-height:1.5",
    "border:1px solid rgba(127,127,140,0.45)",
    "background:var(--comfy-input-bg,#fff)", "color:var(--input-text,#222)",
    "white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis",
    "flex:1 1 84px", "min-width:72px",
  ].join(";");
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  b.addEventListener("pointerdown", (e) => e.stopPropagation());
  return b;
}

function buildPanel(node) {
  if (node.__idBuilt) return;
  node.__idBuilt = true;

  const root = document.createElement("div");
  /* height:100% + flex 列：前端把面板放进一个定高的格子里（.dom-widget 有显式 height），
     这里必须**填满那个格子**，不能再用 height:auto 让内容自己往外长。 */
  root.style.cssText = [
    "box-sizing:border-box", "padding:6px 8px",
    "background:rgba(90,140,220,0.06)",
    "border:1px solid rgba(90,140,220,0.28)", "border-radius:8px",
    "font-size:11px", "line-height:1.5", "color:var(--input-text,#333)",
    "height:100%", "min-height:0", "overflow:hidden",
    "display:flex", "flex-direction:column",
    "word-break:break-word",
  ].join(";");
  root.style.setProperty("width", "100%", "important");
  root.style.setProperty("max-width", "100%", "important");

  /* ── 按键行 ── */
  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px;flex:0 0 auto";
  const bOpen = mkBtn("打开导演台", () => toggleDirector(node));
  node.__idOpenBtn = bOpen;
  bOpen.style.flex = "2 1 110px";
  bOpen.style.fontWeight = "700";
  bOpen.style.borderColor = "rgba(80,160,255,0.75)";
  bOpen.title = "点击打开或关闭右侧三维导演台";
  /* 2026-11-20 第97轮 WP1：删除「读取上游图片」「重新识别」两个按钮。
     节点不再读取/识别上传图片；姿势识别在节点外完成，从 pose_in 传入。 */
  row.append(
    bOpen,
    mkBtn("清空场景", () => { setScenes(node, []); node.__idActive = null; setHint(node, "场景已清空"); }),
  );
  root.appendChild(row);

  /* ── 画幅说明行（常驻，不动态） ──
     用户 2026-10-11 盯着节点上的「宽 / 高」问「值得的是什么」——那两个数是
     **出图画幅**（最终骨架图的像素宽×高），但节点上只有光秃秃两个 INT 控件，
     看不出所以然。这里用一行小字说清楚，并指明它和导演台里画幅的同步关系。 */
  const frameNote = document.createElement("div");
  frameNote.style.cssText = [
    "font-size:10px", "color:var(--descrip-text,#888)",
    "padding:0 1px 3px", "line-height:1.35", "flex:0 0 auto",
    "overflow:hidden", "text-overflow:ellipsis", "white-space:nowrap",
  ].join(";");
  frameNote.textContent = "出图画幅 = 节点上「宽 / 高」两个数（像素）—— 导演台里改画幅会自动同步过来";
  frameNote.title = frameNote.textContent;
  root.appendChild(frameNote);

  /* ── 状态行 + 全选 ── */
  const status = document.createElement("div");
  status.style.cssText = [
    "display:flex", "align-items:center", "gap:8px",
    "font-size:10px", "color:var(--descrip-text,#888)",
    "padding:1px 1px 3px", "min-height:16px", "flex:0 0 auto",
  ].join(";");
  const stxt = document.createElement("span");
  stxt.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  status.appendChild(stxt);
  status.setText = (s) => { stxt.textContent = s || ""; };

  /* 全选：一次勾上全部卡片（用户定的位置 —— 在卡片框里，
     不是浮层里，跟「图片批量加载」那个节点一致）。 */
  const lab = document.createElement("label");
  lab.style.cssText = "display:flex;align-items:center;gap:3px;cursor:pointer;user-select:none;flex:0 0 auto";
  lab.title = "全选：一次勾上全部卡片\n（取消勾就把勾选全部清掉）";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.style.cssText = "margin:0;cursor:pointer";
  const cbTxt = document.createElement("span");
  cbTxt.textContent = "全选";
  lab.append(cb, cbTxt);
  lab.addEventListener("pointerdown", (e) => e.stopPropagation());
  cb.addEventListener("change", (e) => {
    e.stopPropagation();
    const list = getScenes(node);
    if (!list.length) return;
    /* 只勾「能出图的」：有 data 且不是镜头素材（镜头里没有人）。
       2026-10-31 原图卡也能勾了 —— 全选要跟着一起勾，否则按了「全选」只出来一两张。 */
    list.forEach((s) => {
      if (!s.data || kindOf(s) === "camera") return;
      s.selected = !!cb.checked;
    });
    setScenes(node, list);
    writeActivePose(node);
  });
  status.appendChild(lab);
  node.__idAllCb = cb;
  root.appendChild(status);
  node.__idStatus = status;

  /* ── 提示行（读取上游 / 发送成功的消息） ── */
  const hint = document.createElement("div");
  hint.style.cssText = [
    "font-size:10px", "color:#e0a63c", "padding:0 1px 4px",
    "min-height:14px", "line-height:1.4", "flex:0 0 auto",
  ].join(";");
  root.appendChild(hint);
  node.__idHint = hint;

  /* ── 卡片区 ──
   * flex:1 1 auto + min-height：节点拖多大卡片区就多大；拖到最小就
   * 收在 LIST_MIN 上并出滚动条。**不能再写死 height:196px** —— 那样
   * 卡片区不跟节点走，节点一变小它就伸出去。 */
  /* 外面再包一层「定位壳」：缩放手柄要贴在卡片区右下角**不跟着滚**，
     直接挂在 list 上会随内容滚走。壳子 data-id-flex 是给 measureHeader 认的
     —— 它按 root.children 逐个累加高度算表头，把壳子算进表头会一路越算越大。 */
  const flex = document.createElement("div");
  flex.setAttribute("data-id-flex", "1");
  flex.style.cssText = [
    "position:relative", "box-sizing:border-box", "min-width:0",
    "flex:1 1 auto", "display:flex",
    /* 最小高度由壳子保证（面板算高也按 LIST_MIN），里面的 list 只负责滚 */
    "min-height:" + LIST_MIN + "px",
  ].join(";");
  root.appendChild(flex);
  node.__idFlex = flex;

  const list = document.createElement("div");
  list.className = "id-cards";
  /* 外层不再自己当 grid —— 里面装「原图」「输出」两段，
     每段自带网格。这样两段可以独立折叠，滚动条还是整块一条。 */
  list.style.cssText = [
    "box-sizing:border-box", "display:block", "min-width:0", "width:100%",
    "padding:6px", "border-radius:6px",
    "background:rgba(127,127,140,0.07)",
    "border:1px solid rgba(127,127,140,0.22)",
    "overflow-y:auto", "overflow-x:hidden",
    "flex:1 1 auto", "min-height:0",
  ].join(";");
  flex.appendChild(list);
  node.__idList = list;
  /* 尺寸变量先灌上 —— 卡片是后面 renderCards 才建的，变量挂在 list 上就够了 */
  applyCardSize(node);
  flex.appendChild(makeSizeHandle(node));

  /* ── 水印：只有这个节点被选中时才显示（用户 2026-10-08 定的统一逻辑）。
       用 visibility 不用 display —— 保留占位，节点高度不会点一下跳一下。 ── */
  const wm = document.createElement("div");
  wm.style.cssText = [
    "box-sizing:border-box", "margin-top:4px", "padding-top:4px",
    "border-top:1px dashed rgba(214,163,32,0.75)",
    "font-size:10px", "line-height:1.5", "text-align:center",
    "color:#e0b23c", "user-select:none", "letter-spacing:.3px",
    /* 必须 nowrap：节点拖窄 / 面板刚挂上（宽度还是 0）时，
       这行字会一个字一行折成二十几行，把「表头高度」量到 470px，
       节点就被撑到 690 高。折行是不允许的。 */
    "white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis",
    "flex:0 0 auto",
  ].join(";");
  wm.textContent = WATERMARK;
  root.appendChild(wm);
  node.__idWm = wm;
  wm.style.visibility = nodeSelected(node) ? "" : "hidden";

  /* ── 挂成 DOM widget ── */
  try {
    node.addDOMWidget("idpanel", "div", root, { serialize: false, hideOnZoom: false });
  } catch (e) {
    console.warn("[图像导演台] addDOMWidget 不可用，卡片区降级", e);
  }
  const dw = findWidget(node, "idpanel");
  if (dw) { dw.serialize = false; if (dw.options) dw.options.serialize = false; }

  // 点面板里任何地方都算「点了这个节点」——水印才会出来
  // （捕获阶段补选中：卡片和按钮自己 stopPropagation 了，冒泡收不到）
  root.addEventListener("pointerdown", () => {
    try {
      const cv = APP() && APP().canvas;
      if (cv && cv.selectNode && !nodeSelected(node)) cv.selectNode(node);
    } catch (e) { /* 忽略 */ }
  }, { capture: true });

  // 面板上的滚轮 / 指针事件别传给画布（否则滚卡片会把画布缩放）
  ["wheel", "pointerdown", "pointerup", "mousedown", "contextmenu"].forEach((ev) => {
    root.addEventListener(ev, (e) => e.stopPropagation(), { passive: false });
  });

  node.__idRoot = root;
  /* 建完先申报一次布局（用兜底表头高），再等 DOM 真的挂上页面量到真表头。
     量到的那一帧才做「一次性撑高」—— 用真值算，不会有几像素的虚高。 */
  applyPanelLayout(node);
  setTimeout(() => { renderCards(node); syncStatus(node); applyPanelLayout(node); }, 0);
  scheduleFit(node);
}

/** 等表头量得到，再一次性把节点撑到装得下面板的高度。
 *  DOM 控件是被前端异步挂进页面的，刚建好那一帧量到的全是 0 —— 追帧到量到为止。 */
function scheduleFit(node) {
  let tries = 0;
  const tick = () => {
    if (!node.__idRoot || node.__idHeaderReal) return;
    if (measureHeader(node)) {
      applyPanelLayout(node);
      fitPanel(node);
      try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
      return;
    }
    if (++tries < 90) requestAnimationFrame(tick);
    else fitPanel(node);   // 面板一直没挂上（不在画布上）→ 用兜底值兜一次
  };
  requestAnimationFrame(tick);
}

function setHint(node, msg) {
  if (node.__idHint) node.__idHint.textContent = msg || "";
}

/** 量表头（按键行 + 状态行 + 提示行 + 水印 + 内边距）有多高。
 *  量到真值就记下并返回 true（值没变则返回 false）—— 之后 computeLayoutSize 用真实值。
 *  ⚠️ 不能用「root.offsetHeight − list.offsetHeight」：节点被拖小时卡片区
 *  会触底到 min-height，那时的差值就不是表头了（会算小、越拖越小）。 */
function measureHeader(node) {
  const root = node.__idRoot, list = node.__idList;
  if (!root || !list) return false;
  /* ⚠️ 宽度没排好之前**不能量**：DOM 控件刚挂上页面时宽度接近 0，
     水印那行字会一个字一行折成二十几行，量出来是 470px（真值 128px），
     节点就会被撑到 690 高。等它有正常宽度了再量。 */
  if ((root.clientWidth || 0) < 80) return false;
  const cs = getComputedStyle(root);
  let h = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
        + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  for (const c of Array.from(root.children)) {
    /* 跳过卡片区本身，以及包着它的定位壳（壳子撑满剩余高度，
       算进表头的话表头高度会跟着节点高度一起涨，节点就被越撑越大）。 */
    if (c === list || c.hasAttribute("data-id-flex")) continue;
    const s = getComputedStyle(c);
    h += (c.offsetHeight || 0) + (parseFloat(s.marginTop) || 0) + (parseFloat(s.marginBottom) || 0);
  }
  if (!(h > 0)) return false;                     // 还没挂上页面，量不到
  if (node.__idHeaderReal && Math.abs((node.__idHeaderH || 0) - h) < 1) return false;
  node.__idHeaderH = h;
  node.__idHeaderReal = true;
  return true;
}

/** 面板在节点里要占多高（含前端给的上下 10px 外边距）。 */
function panelMinHeight(node) {
  const header = node.__idHeaderH || HEADER_FALLBACK;
  return Math.round(header + LIST_MIN + DOM_MARGIN);
}

/** 把「面板要占多高」告诉前端。
 *  ⚠️ 必须写 computeLayoutSize，**不是** computeSize：
 *  新版前端的 DOM 控件基类（BaseWidget）根本没有 computeSize，
 *  老代码 `if (dw && dw.computeSize) dw.computeSize = ...` 这个判断永远为假 ——
 *  于是占位高度一直用默认的 50px，面板 300 多 px 自然伸出节点外。
 *  computeLayoutSize 只给 minHeight、不给 maxHeight：前端 distributeSpace
 *  会把节点里的**剩余空间全部**分给面板，节点拖多大卡片区就多大。 */
function applyPanelLayout(node) {
  const dw = findWidget(node, "idpanel");
  if (!dw) return null;
  const minH = panelMinHeight(node);
  if (typeof dw.computeLayoutSize === "function") {
    dw.computeLayoutSize = () => ({ minHeight: minH, minWidth: 0 });
  } else {
    // 很老的前端没有 computeLayoutSize，退回 computeSize
    dw.computeSize = (w) => [Math.max(60, Math.round(w || 320)), minH];
  }
  return dw;
}

/** 一次性把节点撑到「装得下面板」的高度。
 *  ⚠️ 只在建面板 / 载入工作流时跑，**绝不挂在 onResize 上**。
 *  以前挂在 onResize 的结果：用户每拖一下就 node.setSize 弹回原位，
 *  节点的「拉大放小」整个失效；而且它算出来的高度跟前端实际分配的高度
 *  是两套数，互相打架 —— 面板就被切/被撑。现在高度交给前端算，这里只兜底。 */
function fitPanel(node) {
  const root = node.__idRoot;
  if (!root || node.__idFitting) return;
  node.__idFitting = true;
  try {
    const dw = applyPanelLayout(node);
    if (!dw) return;
    const w = Math.round(node.size?.[0] || 0) || 340;
    let need = 0;
    try { need = Math.round((node.computeSize?.([w, 0]) || [0, 0])[1] || 0); } catch (e) { need = 0; }
    if (!(need > 0)) need = panelMinHeight(node) + 80;
    need = Math.max(need, 120);
    if (Math.round(node.size?.[1] || 0) < need - 1) {
      node.setSize([node.size?.[0] || w, need]);
      node.setDirtyCanvas?.(true, true);
    }
  } catch (e) { /* 忽略 */ }
  finally { node.__idFitting = false; }
}

/* ── 卡片渲染 ── */
function renderCards(node) {
  const list = node.__idList;
  if (!list) return;
  const scenes = getScenes(node);
  const keepTop = list.scrollTop || 0;
  list.innerHTML = "";

  if (!scenes.length) {
    const empty = document.createElement("div");
    empty.style.cssText = [
      "display:flex", "align-items:center",
      /* 空状态也一样要能缩进 LIST_MIN 里（不然节点拖到最小会被它顶出滚动条） */
      "justify-content:center", "min-height:" + Math.max(40, LIST_MIN - 12) + "px", "width:100%",
      "font-size:11px", "color:var(--descrip-text,#888)",
      "text-align:center", "line-height:1.8", "pointer-events:none",
      "white-space:pre-wrap",
    ].join(";");
    empty.textContent =
      "还没有东西\n\n" +
      "① 打开导演台用下方「动作库」的 233 张自有卡摆姿势\n" +
      "② 或在节点外用识别工具把结果从 pose_in 传入\n" +
      "③ 摆好后勾「加入输出」，方案区就有一张";
    list.appendChild(empty);
    node.__idList.scrollTop = 0;
    return;
  }

  /* 一段：原图（2026-10-31 用户定）
   *
   * 原话：「节点下素材卡中原图里要一张原图和一张识别的骨骼图放在一起，
   *       且识别的骨骼图也可以打对号单选或者多选，而不是放在下边作为输出」
   *
   * 所以「输出」这一段整个取消：识别出来的骨骼图不再被搬去下边变成方案卡，
   * 而是就贴在原图旁边，勾上它 = 这张参与出图（和以前的 selected 是同一个字段）。
   * 组合卡（导演台里手摆的）也留在这一段里 —— 否则它们没有别的地方显示。
   * ⚠️ 别再拆出第二段：拆回去就等于把用户明确否掉的东西又加回来。 */
  /* ⚠️ 2026-10-31 第二轮修正（用户截图：「素材里展示的这些，不要再上边原图里重复展示」）：
     原图段只能收 **material**。之前这里传的是整份 `scenes`，于是 shot / pose / camera
     卡片在下边的素材段又渲染了一遍 —— 同一张卡出现两次（原图 10 张 / 素材 5 个，
     那 5 个就是重复的）。两段互补的规则现在才真正成立：material 只在上面，
     其余只在下面。 */
  const matCards = scenes.filter((s) => kindOf(s) === "material");
  list.appendChild(makeSection(node, "material", matCards));
  /* 第二段：素材（2026-10-31 用户要求）
   * 「下边再加一个素材，这里的素材是导演台里边右侧素材管理里的用户保存的素材」。
   * 与原图段**互补**：material 只在上、其余（姿势 / 镜头 / 组合）只在下，
   * 一张卡不会被渲染两次。数据仍是同一份 scenes，没有第二套存储。 */
  const assetCards = scenes.filter((s) => kindOf(s) !== "material");
  list.appendChild(makeSection(node, "asset", assetCards));
  list.scrollTop = keepTop;
}

/* ── 一段（素材区 / 方案区）──
 * 两段共用一套壳子：可折叠的标题 + 里面的网格。
 * 折叠状态记在 node.__idOpen 上（不序列化，刷页面回到默认：素材折叠、方案展开）。 */
function makeSection(node, kind, items) {
  /* 2026-10-31：只剩一段，默认**展开**。
     原来默认是「素材折叠、方案展开」—— 因为素材只是原料、方案才是成品；
     现在原图区就是出图的地方（骨骼图在那儿勾），折叠起来等于什么都看不见。 */
  /* 2026-10-31 第二轮：节点面板现在是**两段** —— 上「原图」、下「素材」。
     用户原话：「第一列为原图，包含原图和骨骼图，这个不变，下边再加一个素材，
     这里的素材是导演台里边右侧素材管理里的用户保存的素材」。
     所以素材段的内容 = 导演台「素材管理」页里那些卡（姿势 / 镜头 / 组合），
     和原图段互补：material 在原图段，其余全在素材段，一张卡只出现在一处。 */
  if (!node.__idOpen) node.__idOpen = { material: true, asset: true };
  /* 老会话里 __idOpen 可能只有 { material } —— 不补这一行，素材段会当成折叠态，
     用户会以为「加了段但没东西」。默认展开。 */
  if (node.__idOpen.asset === undefined) node.__idOpen.asset = true;
  const isMat = kind === "material";
  const isAsset = kind === "asset";
  const wrap = document.createElement("div");
  wrap.className = "id-sec id-sec-" + kind;      // 测试与样式抓手
  if (items.length) wrap.style.marginBottom = "8px";

  const hd = document.createElement("div");
  hd.style.cssText = [
    "display:flex", "align-items:center", "gap:5px",
    "font-size:10px", "line-height:1.4", "padding:1px 2px 4px",
    "cursor:pointer", "user-select:none",
    "color:var(--descrip-text,#888)",
  ].join(";");
  const caret = document.createElement("span");
  caret.textContent = node.__idOpen[kind] ? "▾" : "▸";
  caret.style.cssText = "font-size:9px;opacity:.75";
  const tt = document.createElement("span");
  /* 2026-10-30 用户要求：标题缩成一个词 —— 「原图」。
     2026-10-31：只剩这一段了（「输出」段取消），所以数字改成
     「N 张 · 勾 M 张出图」，一眼能看出会出几张。 */
  tt.textContent = isAsset ? "素材" : "原图";
  tt.style.cssText = "font-weight:700";
  const cnt = document.createElement("span");
  cnt.style.cssText = "margin-left:auto;opacity:.9";
  const nSel = items.filter((s) => s.selected && s.data && kindOf(s) !== "camera").length;
  cnt.textContent = items.length + (isAsset ? " 个 · 勾 " : " 张 · 勾 ") + nSel + " 张出图";
  hd.append(caret, tt, cnt);
  hd.title = isAsset
    ? "素材区：在导演台里「添加」进来的姿势 / 镜头 / 组合。组合卡勾上才出图，"
      + "姿势和镜头只是原料。点一下折叠 / 展开。"
    : "原图区：原图 + 识别出来的骨骼图并排放。骨骼图左上角 ✓ 勾上的才出图"
      + "（可单选也可多选）。点一下折叠 / 展开。";
  hd.addEventListener("pointerdown", (e) => e.stopPropagation());
  hd.addEventListener("click", (e) => {
    e.stopPropagation();
    node.__idOpen[kind] = !node.__idOpen[kind];
    renderCards(node);
    applyPanelLayout(node);
  });
  wrap.appendChild(hd);

  if (node.__idOpen[kind]) {
    const g = document.createElement("div");
    g.style.cssText = (isMat || isAsset)
      ? "display:flex;flex-wrap:wrap;gap:5px"
      /* 输出段：列宽 = 卡片尺寸变量 --id-shot（右下角手柄拖出来的）；外面套 min(100%,…)
         兜住「节点比卡片设定值还窄」的情况 —— 只缩不溢出，绝不横向戳出节点。
         justify-content:start：卡片贴左排，不做 1fr 拉伸（拉伸会让设定尺寸失真）。 */
      : "display:grid;"
        + "grid-template-columns:repeat(auto-fill,min(100%,var(--id-shot," + CARD_DEF.shot + "px)));"
        + "justify-content:start;gap:6px";
    if (!items.length) {
      const e = document.createElement("div");
      e.style.cssText = "font-size:10px;line-height:1.6;padding:3px 2px;white-space:pre-wrap;"
        + "color:var(--descrip-text,#888)";
      e.textContent = isAsset
        ? "还没有素材 · 在导演台里摆好姿势 / 选好机位，点画布右上角「添加」"
        : "还没有姿势 · 从 pose_in 传入外部识别结果，或打开导演台摆姿势";
      g.appendChild(e);
    } else {
      items.forEach((s, i) => {
        const k = kindOf(s);
        g.appendChild(k === "material" ? makeMaterialCard(node, s)
          : k === "shot" ? makeShotCard(node, s, i)
            : makeAssetCard(node, s));
      });
    }
    wrap.appendChild(g);
  }
  return wrap;
}

/* 姿势 / 镜头素材卡（S7 新增）：和原图素材一样是 56px 小方块 —— 它们都「不输出」，
 * 长得像原料才不会让人以为勾上就能出图。
 *
 * 左上角那一个字是**类型标记**：姿 / 镜。没有它，两种卡都是灰色缩略图，分不清。
 * ⚠ 2026-10-30 用户要求：**点卡片直接进导演台这个行为取消掉**
 *   （原话「点击这里的图片，然后直接进入到导演台的这个功能取消掉」）。
 *   现在点卡片什么都不发生，只留右上角 ✕ 删除；要载入先开「打开导演台」，
 *   在浮层左栏点那一行。别再挂 click → openAndLoad。 */
const ASSET_MARK = { pose: "姿", camera: "镜" };
function makeAssetCard(node, s) {
  const k = kindOf(s);
  const el = document.createElement("div");
  el.setAttribute("data-card", s.id);
  el.setAttribute("data-kind", k);
  el.style.cssText = [
    /* 尺寸跟卡片区右下角手柄走（--id-mat），默认 56px 见方 */
    "position:relative", "box-sizing:border-box",
    "width:var(--id-mat," + CARD_DEF.mat + "px)",
    "height:var(--id-mat," + CARD_DEF.mat + "px)",
    "flex:0 0 auto", "border-radius:4px", "overflow:hidden", "cursor:default",
    "background:#111218",
    "border:1px solid " + (node.__idActive === s.id
      ? "rgba(255,168,64,0.9)" : "rgba(127,127,140,0.3)"),
  ].join(";");
  const meta = k === "camera" ? cameraSummary(s) : poseSummary(s);
  el.title = (s.name || "")
    + "\n" + (k === "camera" ? "镜头素材：只有机位，没有人" : "姿势素材：只有姿势，没有机位")
    + (meta ? "\n" + meta : "")
    + "\n\n右上角 ✕：删除"
    + "\n要用这张：点「打开导演台」→ 在浮层左栏点它";

  const thumb = s.pose || s.photo;
  if (thumb) {
    const im = document.createElement("img");
    im.src = thumb;
    im.loading = "lazy";
    im.draggable = false;
    im.style.cssText = "width:100%;height:100%;object-fit:cover;display:block";
    im.addEventListener("error", () => { im.style.display = "none"; });
    el.appendChild(im);
  } else {
    el.appendChild(placeholder(k === "camera" ? "无机位" : "无姿势"));
  }

  const mk = document.createElement("span");
  mk.textContent = ASSET_MARK[k] || "?";
  mk.style.cssText = "position:absolute;left:1px;top:1px;z-index:3;padding:0 2px;"
    + "border-radius:3px;font-size:8px;line-height:11px;font-weight:700;"
    + "background:" + (k === "camera" ? "#b07cff" : "#43c6b8") + ";color:#0b0c11";
  el.appendChild(mk);

  const del = miniBtn("✕", "删除这张" + (k === "camera" ? "镜头" : "姿势") + "素材",
    () => dropScene(node, s.id));
  del.style.cssText += ";position:absolute;right:1px;top:1px;z-index:4;padding:0;"
    + "background:rgba(0,0,0,.62);color:#fff;width:13px;height:13px;line-height:13px;"
    + "text-align:center;opacity:1";
  el.appendChild(del);

  /* 2026-10-30 用户要求：点卡片不再直接进导演台（见本函数顶部注释）。
     这里**故意不挂 click** —— 别再加回来。 */

  return el;
}

/** 卡片 / 抽屉里那行参数摘要。**只读已有的值，缺就是缺** —— 不补 0、不猜。 */
function poseSummary(s) {
  const n = ((s.data && s.data.people) || []).length;
  return n ? "姿势：" + n + " 人" : "";
}
function cameraSummary(s) {
  const c = (s.data && s.data.camera) || null;
  if (!c) return "";
  const f = (v, u) => (v == null || v === "" ? "—" : Math.round(v * 10) / 10 + u);
  return "机位：az " + f(c.az, "°") + " · el " + f(c.el, "°")
    + " · fov " + f(c.fov, "°") + " · 距 " + f(c.dist, "m");
}

/* 原图卡：**一张原图 + 一张识别出的骨骼图，并排**（2026-10-31 用户定）
 *
 * 原话：「原图里要一张原图和一张识别的骨骼图放在一起，且识别的骨骼图也可以打对号
 *       单选或者 多选，而不是放在下边作为输出」
 *
 * 于是这张卡从「56px 小方块」变成「两格并排」：
 *         ┌──────┬──────┐
 *         │ 原图 │ 骨骼 │   ← 骨骼那格左上角有个 ✓
 *         └──────┴──────┘
 * ✓ 勾上 = 这张的识别结果参与出图（写 scenes[].selected，和组合卡同一字段）。
 * 可以勾一张，也可以勾多张 —— 勾几张就出几张（nodes.py 的 _as_shots 认数组）。
 *
 * ⚠️ 为什么不再有「↑ 收进方案」：那个按钮的作用就是把骨骼图搬去下边变成方案卡。
 *    现在骨骼图就在原地、原地勾选就出图，再留个 ↑ 等于同一件事两条路。
 * ⚠️ 点卡片仍然**不进导演台**（2026-10-30 用户要求），这里故意不挂 click；
 *    要接着改 → 点「打开导演台」，在浮层左栏点那一行。
 * ⚠️ ✓ 必须挂在自己的 click 上并 stopPropagation：整卡 click 会去载入场景，
 *    不拦住的话「勾选」会顺手把导演台状态也换掉。
 */
/* 叠加卡（2026-10-31）—— 素材库里的主流形态。
 *
 * 一张图 = 真人照片 + 骨骼线 + 关节节点。用户原话：
 * 「素材库里显示的是这种真人并且带有骨骼线和节点的图，这样更直观」。
 * 比原来「原图｜骨骼图」并排两格省一半横向宽度 —— 233 张摆进去时差别很大。
 *
 * 交互和两格卡保持一致：点整张 = 勾上/撤下（勾上才会出图）；
 * 勾中时描 2px 蓝边，右上角红色「!」= 识别不可靠（原因写 tooltip）。
 *
 * ⚠️ 只有 s.ov 存在才走这里。老工作流里的卡片没有 ov，继续用原来的两格渲染，
 *    不能因为升级把别人的场景弄坏。
 */
function makeOverlayCard(node, s, mat) {
  const hasSkel = !!(s.pose && s.det && s.det.count);
  const sel = !!s.selected && !!s.data;
  const q = s.qual || null;
  const qBad = !!(q && q.level === "bad");
  const qWhy = (q && q.reasons && q.reasons.length) ? q.reasons.join("；") : "";
  const size = "calc(var(--id-mat," + mat + "px) * 1.5)";

  const el = document.createElement("div");
  el.setAttribute("data-card", s.id);
  el.style.cssText = [
    "position:relative", "box-sizing:border-box",
    /* 3:4 竖版（宽 1.5 格、高 2 格）—— 和真人图同比例，object-fit:cover 不会把人裁歪 */
    "width:" + size,
    "height:calc(var(--id-mat," + mat + "px) * 2)",
    "flex:0 0 auto", "border-radius:4px", "overflow:hidden",
    "background:#111218", "cursor:pointer",
    /* 选中用内描边而不是外框：外框会被 flex 布局挤掉，内描边永远压在图上 */
    "box-shadow:inset 0 0 0 " + (sel ? "2px #4a9eff" : "1px rgba(127,127,140,0.3)"),
  ].join(";");

  el.title = (s.name || "")
    + "\n真人 + 骨骼线叠加图（识别的关节就长在人身上）"
    + "\n点一下勾选 = 这张参与出图（可多选）"
    + "\n点「打开导演台」→ 在浮层左栏点它，切到这张出图（人偶姿势不变）"
    + (s.det && s.det.count ? "\n\n已识别 " + s.det.count + " 人" + (sel ? "（已勾选）" : "") : "")
    + (qBad ? "\n\n⚠ 识别不可靠：" + (qWhy || "关节数据不自洽") + "\n建议：打开导演台手动调一下" : "");

  const im = document.createElement("img");
  im.src = s.ov;
  im.loading = "lazy";
  im.draggable = false;
  im.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;"
    + "opacity:" + (sel ? "1" : ".86");
  im.addEventListener("error", () => {
    im.style.display = "none";
    el.style.background = "#1b1c22";
  });
  el.appendChild(im);

  if (hasSkel && s.data) {
    const ck = document.createElement("span");
    ck.textContent = sel ? "✓" : "";
    ck.style.cssText = [
      "position:absolute", "left:5px", "top:5px", "z-index:4",
      "width:calc(var(--id-mat," + mat + "px) * 0.3)",
      "height:calc(var(--id-mat," + mat + "px) * 0.3)",
      "min-width:14px", "min-height:14px", "box-sizing:border-box",
      /* 圆形而不是方块：真人照背景是浅灰，方块压在上面像打了块马赛克 */
      "border-radius:50%", "text-align:center",
      "font-size:10px", "line-height:1", "padding-top:2px", "font-weight:700",
      "border:1.5px solid " + (sel ? "#fff" : "rgba(255,255,255,.85)"),
      "background:" + (sel ? "#4a9eff" : "rgba(20,20,26,.32)"),
      "color:#fff",
      "box-shadow:0 0 0 1px rgba(0,0,0,.25)",
      "pointer-events:none",
    ].join(";");
    el.appendChild(ck);
  } else if (!hasSkel) {
    const nb = document.createElement("span");
    nb.textContent = "待识别";
    nb.style.cssText = [
      "position:absolute", "left:3px", "bottom:3px", "z-index:4",
      "font-size:9px", "padding:1px 3px", "border-radius:3px",
      "background:rgba(0,0,0,.55)", "color:#c9c9d4", "pointer-events:none",
    ].join(";");
    el.appendChild(nb);
  }

  if (qBad) {
    const bang = document.createElement("span");
    bang.textContent = "!";
    bang.style.cssText = [
      "position:absolute", "right:3px", "top:3px", "z-index:5",
      "width:calc(var(--id-mat," + mat + "px) * 0.28)",
      "height:calc(var(--id-mat," + mat + "px) * 0.28)",
      "min-width:12px", "min-height:12px", "box-sizing:border-box",
      "border-radius:3px", "background:#e5484d", "color:#fff",
      "font-size:9px", "line-height:1", "padding-top:1px", "font-weight:700",
      "text-align:center", "pointer-events:none",
    ].join(";");
    el.appendChild(bang);
  }

  el.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!s.data) return;
    setShotSelected(node, s.id, !sel);
    node.__idActive = s.id;
    syncCardToOpenDirector(node, s.id);
  });
  return el;
}

function makeMaterialCard(node, s) {
  const mat = CARD_DEF.mat;
  /* 有叠加图（真人 + 骨骼线 + 关节点）就走单格大卡。
   * 用户 2026-10-31：「素材库里显示的是真人并且带有骨骼线和节点的图，这样更直观」。
   * 一张图看懂两件事（长什么样 + 骨架在哪），比左右并排两格省一半横向空间 ——
   * 233 张摆进去时这个差别很关键。 */
  if (s.ov) return makeOverlayCard(node, s, mat);
  const el = document.createElement("div");
  el.setAttribute("data-card", s.id);
  el.style.cssText = [
    /* 宽度 = 两格 + 中间 2px 缝；尺寸跟卡片区右下角手柄走（--id-mat） */
    "position:relative", "box-sizing:border-box",
    "width:calc(var(--id-mat," + mat + "px) * 2 + 2px)",
    "height:var(--id-mat," + mat + "px)",
    "flex:0 0 auto", "display:flex", "gap:2px",
    "border-radius:4px", "overflow:hidden", "cursor:default",
  ].join(";");
  const hasSkel = !!(s.pose && s.det && s.det.count);
  const sel = !!s.selected && !!s.data;
  /* 识别质量（2026-10-31）：level 只有 ok / warn / bad 三档。
     老卡片没有 qual 字段 = 不知道，按"不说"处理，绝不假装 ok。 */
  const q = s.qual || null;
  const qBad = !!(q && q.level === "bad");
  const qWhy = q && q.reasons && q.reasons.length ? q.reasons.join("；") : "";
  el.title = (s.name || "")
    + "\n左：原图　右：识别出的骨骼图"
    + "\n骨骼图左上角 ✓：勾上就出图（可多选）"
    + "\n点「打开导演台」→ 在浮层左栏点它，切到这张出图（人偶姿势不变）"
    + (s.detError ? "\n\n⚠ 识别失败：" + s.detError
      : s.det && s.det.count ? "\n\n已识别 " + s.det.count + " 人" + (sel ? "（已勾选，会出图）" : "")
        : s.photo ? "\n\n还没识别" : "")
    /* 原因写进 tooltip 是**必须**的：只标红不说为什么，用户只能反复试。
       （用户 2026-10-31：「明确标红 + 提示原因」） */
    + (qBad ? "\n\n⚠ 识别不可靠：" + (qWhy || "关节数据不自洽") + "\n建议：打开导演台手动调一下，或换一张更清晰的图" : "");

  /* 左格：原图 */
  const L = document.createElement("div");
  L.style.cssText = "position:relative;width:var(--id-mat," + mat + "px);height:100%;"
    + "background:#111218;overflow:hidden";
  if (s.photo) {
    const im = document.createElement("img");
    im.src = s.photo;
    im.loading = "lazy";
    im.draggable = false;
    im.style.cssText = "width:100%;height:100%;object-fit:cover;display:block";
    im.addEventListener("error", () => { im.style.display = "none"; });
    L.appendChild(im);
  } else {
    L.appendChild(placeholder("无图"));
  }
  L.addEventListener("click", (e) => {
    if (!overlay.open || overlay.node !== node) return;
    e.stopPropagation();
    node.__idActive = s.id;
    syncCardToOpenDirector(node, s.id);
  });
  el.appendChild(L);

  /* 右格：骨骼图 + ✓ */
  const R = document.createElement("div");
  R.style.cssText = "position:relative;width:var(--id-mat," + mat + "px);height:100%;"
    + "background:#000;overflow:hidden;"
    + "border-left:1px solid rgba(127,127,140,0.3)"
    /* 不可靠 → 整格描红边。比一个小红点显眼，又不挡骨架本身。 */
    + (qBad ? ";box-shadow:inset 0 0 0 1px #e5484d" : "");
  if (hasSkel) {
    const im = document.createElement("img");
    im.src = s.pose;
    im.loading = "lazy";
    im.draggable = false;
    im.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;"
      + "opacity:" + (sel ? "1" : ".72");
    im.addEventListener("error", () => { im.style.display = "none"; });
    R.appendChild(im);
  } else {
    R.appendChild(placeholder(s.detError ? "识别失败" : "待识别"));
  }

  /* 不可靠角标：右上角一个红色「!」。左上角被 ✓ 占了，别打架。 */
  if (qBad) {
    const bang = document.createElement("span");
    bang.textContent = "!";
    bang.style.cssText = [
      "position:absolute", "right:2px", "top:2px", "z-index:5",
      "width:calc(var(--id-mat," + mat + "px) * 0.25)", "height:calc(var(--id-mat," + mat + "px) * 0.25)",
      "min-width:11px", "min-height:11px", "box-sizing:border-box",
      "border-radius:3px", "background:#e5484d", "color:#fff",
      "font-size:9px", "line-height:1", "padding-top:1px", "font-weight:700",
      "text-align:center", "pointer-events:none",
    ].join(";");
    R.appendChild(bang);
  }

  if (hasSkel && s.data) {
    /* ✓ 是「这一格能出图」的唯一标记。尺寸按格子走（--id-mat 的 1/4，
       夹在 11~15px）—— 写死 15px 在最小尺寸下会占掉格子四分之一，像按钮不像勾选框。 */
    const ck = document.createElement("span");
    ck.textContent = "✓";
    ck.style.cssText = [
      "position:absolute", "left:2px", "top:2px",
      "width:calc(var(--id-mat," + mat + "px) * 0.25)", "height:calc(var(--id-mat," + mat + "px) * 0.25)",
      "min-width:11px", "min-height:11px", "box-sizing:border-box",
      "border-radius:3px", "z-index:4", "text-align:center", "cursor:pointer",
      "font-size:8px", "line-height:1", "padding-top:1px", "font-weight:700",
      "border:1px solid " + (sel ? "#4a9eff" : "rgba(255,255,255,.5)"),
      "background:" + (sel ? "#4a9eff" : "rgba(0,0,0,.45)"),
      "color:" + (sel ? "#fff" : "transparent"),
      "pointer-events:none",   // 点击交给整格处理（见下），小方块只当指示器
    ].join(";");
    R.appendChild(ck);

    /* 点**骨骼这一格**就切换勾选（不用非得点那个小方块）。
       用户原话是「识别的骨骼图也可以打对号」—— 打勾的落点就该是这张骨骼图本身。
       ⚠️ 必须 stopPropagation：整卡不挂 click，但父级卡片区有拖拽/选择逻辑，
          不拦住会连带把节点选中一起触发。 */
    R.title = sel ? "已参与出图 —— 点一下撤下" : "点一下：这张的骨骼图参与出图";
    R.style.cursor = "pointer";
    R.addEventListener("pointerdown", (e) => e.stopPropagation());
    R.addEventListener("click", (e) => {
      e.stopPropagation();
      setShotSelected(node, s.id, !sel);
    });
  }
  el.appendChild(R);
  return el;
}

/* 方案卡：竖版 3:4，骨骼图撑满。
 * 骨骼图就是出图产物本身（所见即所得），人偶只是编辑时的可视化，不进这里。
 * ⚠ 横版卡加宽没用 —— 骨架是竖的，横向空间全变黑边，只有给高度才看得清。 */
function makeShotCard(node, s, i) {
  const el = document.createElement("div");
  el.setAttribute("data-card", s.id);
  const active = node.__idActive === s.id;
  el.style.cssText = [
    "position:relative", "box-sizing:border-box", "border-radius:5px",
    "overflow:hidden", "background:var(--comfy-input-bg,#fff)",
    "display:flex", "flex-direction:column", "min-width:0",
    /* 2026-10-31：卡片区只剩一段，改成了 flex-wrap（原图卡要两格并排）。
       原来这张卡是靠 grid 的列宽定尺寸的，进了 flex 容器没有 width 就会被内容
       撑成一条（实测占满整行）。这里补上显式宽度 + 不许伸缩。 */
    "width:var(--id-shot," + CARD_DEF.shot + "px)", "flex:0 0 auto",
    "cursor:pointer", "opacity:" + (s.selected ? "1" : ".62"),
    "outline:" + (s.selected
      ? "2px solid #4a9eff"
      : active ? "1px solid rgba(255,168,64,0.9)" : "1px solid rgba(127,127,140,0.3)"),
  ].join(";");
  const par = s.parent ? getScenes(node).find((x) => x.id === s.parent) : null;
  const o = originOf(s);
  el.title = (s.name || "")
    + "\n单击：勾选 / 取消（勾上的才出图）"
    + "\n点「打开导演台」→ 在浮层左栏点它，切到这张出图（人偶姿势不变）"
    + (o ? "\n\n来源：" + ORIGIN_META[o].t
      + (par ? "（从「" + (par.name || "父卡") + "」改来的）" : "") : "")
    + (s.detError ? "\n\n⚠ 识别失败：" + s.detError : "");

  const box = document.createElement("div");
  box.style.cssText = [
    "position:relative", "width:100%", "aspect-ratio:3 / 4",
    "background:#000", "overflow:hidden", "flex:0 0 auto",
    "display:flex", "align-items:center", "justify-content:center",
  ].join(";");
  if (s.pose) {
    const im = document.createElement("img");
    im.src = s.pose;
    im.draggable = false;
    im.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;background:#000";
    im.addEventListener("error", () => { im.style.display = "none"; });
    box.appendChild(im);
  } else {
    box.appendChild(placeholder("待生成"));
  }
  const bd = originBadge(s);
  if (bd) box.appendChild(bd);
  el.appendChild(box);

  /* 勾选框（左上） */
  const chk = document.createElement("span");
  chk.textContent = "✓";
  chk.style.cssText = [
    "position:absolute", "left:4px", "top:4px", "width:15px", "height:15px",
    "border-radius:4px", "z-index:3", "text-align:center",
    "font-size:10px", "line-height:14px",
    "border:1.5px solid rgba(255,255,255,.55)",
    "background:" + (s.selected ? "#4a9eff" : "rgba(0,0,0,.5)"),
    "color:" + (s.selected ? "#fff" : "transparent"),
  ].join(";");
  el.appendChild(chk);

  /* ✕ 删除（右上） */
  const del = miniBtn("✕", "删除这张方案卡");
  del.style.cssText += ";position:absolute;right:2px;top:2px;z-index:5;"
    + "background:rgba(0,0,0,.62);color:#fff;width:15px;height:15px;line-height:15px;opacity:1";
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    dropScene(node, s.id);
  });
  el.appendChild(del);

  /* 底栏：#序号 名字 ↑ ↓ */
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:2px;flex:0 0 auto;padding:2px 4px;font-size:10px";
  const no = document.createElement("span");
  no.textContent = "#" + (i + 1);
  no.style.cssText = "font-weight:700;color:#4a90d9;flex:0 0 auto";
  const nm = document.createElement("span");
  nm.textContent = s.name || "";
  nm.title = s.name || "";
  nm.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;"
    + "white-space:nowrap;color:var(--descrip-text,#888)";
  bar.append(no, nm,
    miniBtn("↑", "上移", () => moveCard(node, s.id, -1)),
    miniBtn("↓", "下移", () => moveCard(node, s.id, 1)));
  el.appendChild(bar);

  /* 单击 = 勾选 / 取消（选片台）。
     ⚠️ 2026-11-01 用户要求：**点素材不要直接跳导演台**（原话「不要点击素材就直接跳转到
     导演台」）。原来这里还挂着 dblclick → openAndLoad，本意是「选片」和「改片」两条路，
     实际用起来就是：想勾两张连点两下，第二下被浏览器判成双击，人直接被踹进浮层。
     现在**不挂任何打开动作** —— 进导演台只有一条路：点「打开导演台」，
     在浮层左栏点那一行（和姿势/镜头素材卡、原图卡的约定完全一致，见 makeAssetCard）。
     别再给这张卡加 dblclick。 */
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    const list = getScenes(node);
    const it = list.find((x) => x.id === s.id);
    if (!it) return;
    it.selected = !it.selected;
    node.__idActive = s.id;
    setScenes(node, list);
    writeActivePose(node);
    syncCardToOpenDirector(node, s.id);
  });

  return el;
}

/* 素材卡右上角「↑」：拿识别结果直接生成一张方案卡。
 * 不打开浮层也能干活 —— 批量导 10 张时，先把要用的几张收进来。 */
function collectFromMaterial(node, s) {
  if (!s.data) {
    setHint(node, "这张还没有姿态数据，收不进方案 —— 打开导演台手摆一个，或从 pose_in 传入");
    return;
  }
  /* 封面要「人偶 + 骨骼节点」，不是黑底骨架（2026-10-30 用户第二次提同一条）。
   *
   *  ⚠️ 这里**不能**用 bakeDoll：那条路假定「编辑器里显示的就是这张卡」，
   *     而「↑ 收进方案」时用户很可能压根没载入过这张素材 —— 直接渲会渲出
   *     上一张卡的姿势。bakeDollFor 会按 s.data 临时摆姿再渲，和当前状态无关。
   *
   *  顺带把 data.dollPng 写上（it.data 与 s.data 是同一个对象引用）：
   *  否则这类卡的第 4 个输出（人偶图）会退化回骨架图。 */
  let cover = s.pose || "";
  try {
    const t = window.__BUCHI?.bakeDollFor?.(s.data);
    if (t) cover = t;
  } catch (e) { console.warn("[图像导演台] 收进方案时渲封面失败，保留骨架图：", e); }

  const list = getScenes(node);
  const idx = list.filter((x) => kindOf(x) === "shot").length + 1;
  const it = {
    id: newId(),
    name: (s.name || "方案") + " · 方案",
    kind: "shot", origin: "detect",
    parent: s.id,                           // 从哪张素材识别来的（谱系用）
    lib: "",
    photo: s.photo || "", photoFrom: s.photo ? "shot" : "",
    src: "",                                // 方案卡不再重跑识别（会覆盖手改）
    pose: cover, data: s.data,
    selected: true,
  };
  if (s.name && !s.name.endsWith("· 方案")) it.name = s.name + " · 方案" + idx;
  list.push(it);
  const mat = list.find((x) => x.id === s.id);
  if (mat) mat.collected = true;
  node.__idActive = it.id;
  setScenes(node, list);
  writeActivePose(node);
  setHint(node, "已收进方案：" + it.name + "（关掉浮层后勾选就能出图）");
}

function placeholder(txt) {
  const i = document.createElement("i");
  i.textContent = txt;
  i.style.cssText = "font-style:normal;font-size:10px;color:#666c7a";
  return i;
}

function miniBtn(label, title, onClick) {
  const b = document.createElement("span");
  b.textContent = label;
  b.title = title || "";
  b.style.cssText = [
    "cursor:pointer", "user-select:none", "padding:0 4px",
    "border-radius:3px", "font-size:10px", "line-height:15px",
    "opacity:.78", "color:var(--input-text,#333)",
  ].join(";");
  b.addEventListener("pointerdown", (e) => e.stopPropagation());
  if (typeof onClick === "function") {
    b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  }
  return b;
}

function moveCard(node, id, dir) {
  const list = getScenes(node);
  const i = list.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  const t = list[i]; list[i] = list[j]; list[j] = t;
  setScenes(node, list);
}

/** 状态行文字 + 全选框的「全选 / 半选」状态。
 *  只统计**方案**：素材是原料，不参与输出，算进去只会让人以为要出 10 张。 */
function syncStatus(node) {
  /* 2026-10-31：统计对象从「方案」扩到「所有能出图的卡」—— 原图卡带上骨骼图后
     也能勾选了，只数 shot 会让用户勾了三张原图、状态行还写「还没有方案」。 */
  const can = getScenes(node).filter((s) => s.data && kindOf(s) !== "camera");
  const sel = can.filter((s) => s.selected).length;
  /* 不可靠的张数也要说（2026-10-31）。放在状态行末尾，用「!」隔开 ——
     不打断主信息，但用户一眼能看到「这里面有几张别信」。 */
  const bad = can.filter((s) => s.qual && s.qual.level === "bad").length;
  if (node.__idStatus && node.__idStatus.setText) {
    node.__idStatus.setText(can.length
      ? "可出图 " + can.length + " 张 · 勾选 " + sel + " 张 → 输出 " + sel + " 张"
        + (bad ? "　! " + bad + " 张识别不可靠" : "")
      : "还没有素材 · 从 pose_in 传入姿势，或打开导演台摆姿势");
  }
  const cb = node.__idAllCb;
  if (cb) {
    cb.checked = can.length > 0 && sel === can.length;
    cb.indeterminate = sel > 0 && sel < can.length;
    cb.disabled = can.length === 0;
  }
}

/** 把当前该出图的方案写成节点输出（不用打开浮层也能出图）。
 *
 *  规则：**勾中的方案**优先；一张都没勾时退回「最后点的那张」——
 *  这样老工作流（从来不用勾选）的行为和以前一模一样。
 *
 *  只有一张 → 写单个对象（老格式，向后兼容）；
 *  多张     → 写数组，nodes.py 的 _as_shots 认得，一次画 N 张拼成 batch。 */
/** 勾 / 取消勾一张「能出图的卡」。
 *
 * 2026-10-29：画布右上角「加入输出」勾选框，打勾就是选中，选中的出现在节点外面。
 * 2026-10-31：**原图卡也能勾了** —— 用户要「识别的骨骼图也可以打对号单选或者多选」。
 *   所以这里不再限定 kind === "shot"：只要有 data（= 有可编辑的姿势数据）且
 *   不是镜头素材（镜头里没有人），就允许勾。勾上的会直接进 pose_json 出图。
 *
 * 改的是 selected 一个字段 —— 节点卡片、浮层画布、素材管理三处读的都是它，
 * 不存在第二套状态，所以必须走 setScenes + writeActivePose 让节点立刻跟上。
 */
function setShotSelected(node, id, on) {
  const list = getScenes(node);
  const it = list.find((x) => String(x.id) === String(id));
  if (!it || !it.data || kindOf(it) === "camera") return false;
  it.selected = !!on;
  node.__idActive = it.id;
  setScenes(node, list);
  writeActivePose(node);
  return true;
}

function writeActivePose(node) {
  const scenes = getScenes(node);
  /* 2026-10-31：**原图卡也算一份出图**（用户：识别的骨骼图打勾就出图）。
   * 以前这里只认 kind === "shot"，于是「原图卡勾上」会静默不生效 ——
   * 用户点了 ✓ 却不出图，看起来像勾选框坏了。判定条件改成
   * 「勾着 + 有 data + 不是镜头素材（镜头里没有人）」。
   * 顺序按卡片顺序，不重排：勾选顺序就是出图顺序，用户能预期。 */
  const picked = scenes.filter((s) => s.selected && s.data && kindOf(s) !== "camera");
  let shots = picked;
  if (!shots.length) {
    /* 退回「最后点的那张」—— 但**只认有 data 的**（原图 / 组合）。
       姿势素材是原料，点它只是"载入编辑"，不该让它偷偷出图。
       一张都没勾时 pose_json 留空，后端会走 image_in 识别兜底。 */
    const a = scenes.find((s) => s.id === node.__idActive
      && s.data && kindOf(s) !== "camera" && kindOf(s) !== "pose");
    if (a) shots = [a];
  }
  if (!shots.length) return;

  const payload = shots.length === 1 ? shots[0].data : shots.map((s) => s.data);
  setVal(node, "pose_json", JSON.stringify(payload));
  setVal(node, "scene_name", shots[0].name || "");
  const f = shots[0].data.frame || {};
  if (f.w) setVal(node, "frame_w", f.w);
  if (f.h) setVal(node, "frame_h", f.h);
  node.title = "图像导演台 · " + (shots.length > 1
    ? shots.length + " 个方案"
    : (shots[0].name || ""));
}

/* ═══════════════════ 4. 读取上游图片 ═══════════════════
 *
 * 情况 A（需求记录 2-A）：批量图片节点接在 image_in 上，
 * 打开导演台时把它的图变成左边的场景素材。
 *
 * 不直接读 IMAGE 张量（前端拿不到），而是从上游节点的控件里找图片地址：
 *   · LoadImage 这类：image 控件里是文件名 → /view?filename=…&type=input
 *   · 本机自研的「图片批量加载」：卡片里存的是磁盘绝对路径 → 借它的缩略图接口
 *   · 别的节点：只要控件里出现像图片地址的字符串，一并收
 */

/** 顺着某个输入口找到上游节点。没连线、线是断的、图还没就绪都返回 null。 */
function linkSource(node, inputName) {
  const inp = (node.inputs || []).find((i) => i.name === inputName);
  if (!inp || inp.link == null) return null;
  try {
    const A = APP();
    const links = A && A.graph && A.graph.links;
    const l = links && (typeof links.get === "function" ? links.get(inp.link) : links[inp.link]);
    return (l && A.graph.getNodeById(l.origin_id)) || null;
  } catch (e) { return null; }
}

/** 把一个节点所有控件里「像图片地址」的字符串捞进 out。
 *
 *  ⚠️ 这是**猜**：不知道上游节点是什么、控件叫什么，只能按值的形状认。
 *  能用，但脆 —— 上游换个节点或改个字段名就失效。所以它现在只当兜底：
 *  真正可靠的通路是 pose_in（见 poseFromUpstream）。 */
function scanNodeImageURLs(src, out) {
  const push = (p) => {
    if (typeof p !== "string") return;
    const s = p.trim();
    if (!s || s.length > 4000) return;
    if (/^data:image\//.test(s) || /^https?:\/\//.test(s) || /^\/view\?/.test(s)) { out.push(s); return; }
    if (/^[a-zA-Z]:[\\/]/.test(s) || (s.startsWith("/") && /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(s))) {
      // 磁盘绝对路径 —— 借「图片批量加载」的缩略图接口
      try {
        const b64 = btoa(unescape(encodeURIComponent(s)))
          .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        out.push("/txt_buchi/thumb?p=" + encodeURIComponent(b64) + "&s=320");
      } catch (e) { /* 忽略 */ }
      return;
    }
    if (/\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(s)) {
      out.push("/view?filename=" + encodeURIComponent(s.split(/[\\/]/).pop()) + "&type=input");
    }
  };

  const scan = (v, depth) => {
    if (v == null || depth > 4) return;
    if (typeof v === "string") {
      const s = v.trim();
      if (s.startsWith("[") || s.startsWith("{")) {
        try { scan(JSON.parse(s), depth + 1); return; } catch (e) { /* 当普通字符串 */ }
      }
      push(s);
      return;
    }
    if (Array.isArray(v)) { v.forEach((x) => scan(x, depth + 1)); return; }
    if (typeof v === "object") {
      /* 一个对象里**只认第一个能产出图片地址的键**，认到了就收手。
         「图片批量加载」的卡片（cards_json）同时带 path（绝对路径）
         和 name（文件名）—— 两种写法指向**同一张图**：path 会转成
         缩略图接口地址、name 会转成 /view 地址，是两个不同的字符串，
         外面那层 `new Set` 去不掉 → 每张图被读两遍、建两张一样的卡片
         （用户 2026-10-11 报的「获取图片获取两遍，重复了」）。
         键的顺序就是优先级：path 排最前，绝对路径信息最全，优先用它；
         只有 path 这类键取不到图片时，才继续往后找 name / image … */
      for (const k of ["path", "file", "filename", "image", "images", "name", "src", "url"]) {
        if (v[k] == null) continue;
        const before = out.length;
        scan(v[k], depth + 1);
        if (out.length > before) return;
      }
    }
  };

  for (const w of (src.widgets || [])) {
    if (["scenes_json", "pose_json", "card_size", "card_index"].includes(w.name)) continue;
    scan(w.value, 0);
  }
}

function upstreamImageURLs(node, inputName) {
  const out = [];
  const src = linkSource(node, inputName || "image_in");
  if (!src) return out;
  scanNodeImageURLs(src, out);
  return [...new Set(out)].slice(0, 60);
}

function pullUpstream(node, quiet) {
  const urls = upstreamImageURLs(node);
  if (!urls.length) {
    if (!quiet) {
      setHint(node, "没读到图片。检查：① 有节点连到左边的 image_in 口；② 上游跑过一次，图已经在它的卡片里。");
    }
    return 0;
  }
  const list = getScenes(node);
  /* 只看素材区有没有 —— 方案区有东西不影响再导一批图。
     （以前是整表判空，收了一张方案之后就再也导不进图了。） */
  const mats = list.filter((s) => kindOf(s) === "material");
  if (mats.length) {
    if (!quiet) setHint(node, "素材区已经有 " + mats.length + " 张了，没覆盖。要重读先点「清空场景」。");
    return 0;
  }
  const now = Date.now().toString(36);
  const add = urls.map((u, i) => ({
    id: "s" + now + i,
    /* 新导入的一律是「素材」—— 只当原料，不参与输出。
       要用哪张，得先「收进方案」（素材卡右上角 ↑，或浮层里的按钮）。 */
    kind: "material", origin: "photo",
    name: "素材 " + (i + 1),
    /* photo 是「显示用的那张图」（识别完会换成缩略图）；src 是**原图地址**，
       一直不变。重新识别要用它 —— 拿缩略图（220px 宽）去跑识别，
       关键点会比原图糊一大截。 */
    photo: u, src: u, photoFrom: "upstream",
    pose: "", data: null, selected: false,
    det: null, detError: "",
  }));
  /* 刚导进来时把素材区展开一次，让用户看见图确实进来了（之后可以折叠） */
  if (!node.__idOpen) node.__idOpen = { material: false, shot: true };
  node.__idOpen.material = true;
  /* 追加而不是覆盖 —— 方案区可能已经收好方案了，不能被一次导图冲掉。
     也不设 __idActive：素材不是"当前方案"，它只是原料。 */
  setScenes(node, list.concat(add));
  setHint(node, "已读入 " + add.length + " 张原图 → 素材区，正在识别姿态…");
  detectAll(node);
  return add.length;
}

/** 「重新识别」。
 *
 *  规则（2026-10-17 改）：只看**素材区**里带原图地址的卡。
 *   · 有「还没识别 / 识别失败」的 → 只重试这些
 *   · 全都识别成功过 → 把素材整体重跑一遍
 *
 *  收进方案的卡不参与 —— 它没有 src，而且可能被手改过，重跑会盖掉改动。
 *  （原来靠 `selected` 划范围，但 selected 现在是"是否出图"，两件事得分开。）
 *
 *  ⚠️ 为什么强制重跑不用给 detectAll 加参数：
 *  这里先把选中卡的 det / detError / pose 清掉，detectAll 的默认筛选
 *  （「没识别过 + 没失败」）自然就覆盖到它们了 —— 一条代码路径，两种行为。 */
function retryDetect(node) {
  if (node.__idBusy) { setHint(node, "正在识别中，等这一轮跑完。"); return; }
  const list = getScenes(node);
  /* 能重跑识别的只有「带原图地址」的卡 —— 也就是素材区的原图。
     收进方案之后的卡**故意不保留 src**：它可能已经被手改过，
     重跑识别会把用户的改动盖掉。
     （原来靠 `selected` 判断范围 —— 但 selected 现在是"是否出图"，
       两件事混在一起会互相干扰，所以改成看 src。） */
  const srcs = list.filter((s) => srcOf(s));
  if (!srcs.length) {
    setHint(node, "没有可重跑的原图。先点「读取上游图片」导一批进来。");
    return;
  }
  /* 先按「选中」划范围：在卡片上点过（或勾了全选）且带原图的卡 → 只重跑这些。
     没选中任何卡 → 退回旧行为：先重试「还没识别 / 识别失败」的，全成功过就整体重跑。
     （selected 现在是「是否参与出图」字段，这里复用它当「重识别选片」——
       用户点选 = 想对这张动手，和出图勾选同源，见 2026-11-04 需求。） */
  const picked = srcs.filter((s) => s.selected);
  let tar;
  if (picked.length) {
    tar = picked;
    setHint(node, "重跑选中的 " + tar.length + " 张…");
  } else {
    tar = srcs.filter((s) => !s.det || s.detError);
    const allAgain = !tar.length;
    if (allAgain) tar = srcs.slice();
    setHint(node, (allAgain ? "素材全部重跑 " : "重试 ") + tar.length + " 张…");
  }
  tar.forEach((s) => { s.det = null; s.detError = ""; s.pose = ""; });
  setScenes(node, list);
  detectAll(node);
}

/* ═══════════════════ 4a. pose_in：接上游的姿态数据 ═══════════════════
 *
 * 上面那套「读取上游图片」是**猜**上游的图片地址（`scanNodeImageURLs`）——
 * 能用，但上游换个节点、改个字段名就失效，失败时也只有一句「没读到图片」。
 *
 * pose_in 是硬通路：把上游节点的『姿态数据』口直接连到导演台上，
 * 值是 ComfyUI 自己按线传的，不存在猜错的可能。
 *
 * 这里读的是上游节点身上那个存姿态 JSON 的控件 —— 按名字 `pose_json` 找。
 * 顺带一个好处：控件里的值跟着工作流一起存，所以**重开工作流、不用重跑**
 * 也能在导演台里看到上次的结果。
 *
 * 注意它**不是必经之路**：照片直接接 image_in 时，导演台后端会自己识别
 * （见 nodes.py 的 `_detect_from_image`），一条额外的线都不用连。
 */

/** 上游识别好的姿态 JSON。没有连线 / 还没跑过 / 跑完没人，都返回 ""。 */
function poseFromUpstream(node) {
  const src = linkSource(node, "pose_in");
  if (!src) return "";
  const raw = getVal(src, "pose_json", "");
  return typeof raw === "string" ? raw : "";
}

/** 把上游识别好的姿态种成一张场景卡片，可直接编辑。
 *
 *  没种成时返回**为什么**（给用户看的一句话），种成了返回一句成功说明。
 *  连着线但上游没跑过，必须说清楚 —— 这正是老通路最让人迷惑的地方。 */
async function seedFromUpstream(node) {
  const src = linkSource(node, "pose_in");
  if (!src) return "";
  if (getScenes(node).some((s) => s.fromPoseIn)) return "";   // 种过了，别重复

  const raw = poseFromUpstream(node);
  if (!raw) {
    return "连了 pose_in，但上游还没跑过 —— 点一下「运行」让它跑一次，再打开导演台。";
  }

  let det = null;
  try { det = JSON.parse(raw); } catch (e) {
    return "上游通过 pose_in 传来的姿态数据读不出来（不是合法 JSON）。";
  }
  /* 上游批量出了 N 个方案时，pose_json 是个数组 —— 这里只种第一张，
     其它几张要编辑就在上游节点上勾单张、或者分节点。 */
  if (Array.isArray(det)) det = det[0] || null;
  const people = (det && det.people) || [];
  if (!people.length) {
    return "上游识别跑过了，但那张照片没检出人（卡通 / 插画检不到是正常的），所以没建卡片。";
  }

  const S = await skel();
  /* pickMainPerson 可能返回 null（检测器说有人、但关键点全在阈值以下）。
     这时卡片照样建 —— data 拿过去摆姿势，只是「姿态」那格缩略图先空着。 */
  const main = S.pickMainPerson(people);

  /* 原图尽力找：从识别节点自己的上游取（照片是从哪来的）。
     2026-11-20 WP1 起导演台已无 image_in 口，不再退回自身取图。
     取不到就留空 —— 卡片依然能用，只是左边那格是空的。 */
  const imgs = [...new Set(upstreamImageURLs(src, "image"))];

  const card = {
    id: newId(),
    name: "上游姿态",
    photo: imgs[0] || "", src: imgs[0] || "", photoFrom: "upstream",
    pose: main ? S.skeletonDataURL(main, 220, 300, { scale: 0.5, bg: "#000" }, det.w, det.h) : "",
    data: photoSceneData(det, "上游姿态"),
    selected: false,
    det: { count: main ? people.length : 0, w: det.w, h: det.h },
    detError: "",
    fromPoseIn: true,      // 来源标记：避免重复种，也让「重新识别」的筛选绕开它
  };

  const list = getScenes(node);
  list.push(card);
  setScenes(node, list);                       // 内部会重画卡片区 + 同步状态行
  if (!node.__idActive) node.__idActive = card.id;
  return "已从 pose_in 读入上游识别结果（" + people.length + " 人），点那张卡片就切到它出图。照片卡只出 2D 骨架，不会改人偶姿势 —— 要在人偶上摆姿势请点姿势卡。";
}

/* ═══════════════════ 4b. 照片 → 姿态识别 ═══════════════════
 *
 * 需求记录 §三：第二列那张「场景姿态骨骼图」要**从原图自动识别**出来，
 * 不靠用户手摆。识别在后端跑（`sam3d_backend.py`，SAM 3D Body，
 * ComfyUI 0.42+ 核心内置；权重要自己放到 models/detection/）。
 *
 * 前端只干三件事：
 *   1. 把图**取过来**（fetch 上游地址 → base64 送给后端）
 *   2. 顺手做一张缩略图存成 dataURL 当「原图」列 —— 以后就算上游节点
 *      被删掉、工作流重开，左边的原图也不会变成裂图
 *   3. 把后端还回来的关键点画成「姿态」列，用的是 `skeleton.mjs`
 *      —— 跟最终出图同一套颜色、同一套连线，不是另画一张示意图
 *
 * ⚠️ 为什么**一张图一个请求**，不打包成一批
 *   后端推理要占 GPU（首次还要把 2.8GB 权重搬进显存，实测十几秒），
 *   已经用线程池兜住不会卡界面。但一批发过去的话，用户只能盯着
 *   「正在识别…」干等，中间哪张失败也说不清。一张一请求：
 *   进度条自然推进、单张失败不牵连别的、还能立刻看到前几张的结果。
 */

let _skel = null;
/** 懒加载骨架绘制模块。零依赖（不碰 three.js），所以卡片区引用它是安全的。 */
async function skel() {
  if (!_skel) _skel = await import(new URL("skeleton.mjs", UI_BASE).href);
  return _skel;
}

/** 识别质量评分（2026-10-31 新增）。
 *  为什么要它：以前识别出什么都当成功，卡片上一个字不提，用户点到一张
 *  髋画在手上的数据，人偶自然摆不出那个姿势，却以为是"算法不行"。
 *  现在每次识别都算一遍，**不可靠就明说**（用户拍板：「明确标红 + 提示原因」）。
 *  模块加载失败（老版本缓存）时返回 null —— 宁可没有评分，也不能挡住识别。 */
let _qual = null;
async function qual() {
  if (_qual === false) return null;
  if (!_qual) {
    try { _qual = await import(new URL("pose_quality.mjs", UI_BASE).href); }
    catch (e) { _qual = false; console.warn("[图像导演台] 质量评分模块没加载上：", e); return null; }
  }
  return _qual;
}

function readAsBase64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result || "");
      const i = s.indexOf(",");
      if (i < 0) rej(new Error("图片数据读不出来"));
      else res(s.slice(i + 1));
    };
    fr.onerror = () => rej(new Error("图片数据读不出来"));
    fr.readAsDataURL(blob);
  });
}

function loadImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("图片取不到，上游节点可能还没跑过"));
    im.src = url;
  });
}

/** 等比缩到 maxSide 之内，压成 jpeg。原图列 / 姿态列都只有一两百像素宽，
 *  存原图 dataURL 会把 scenes_json 撑爆，所以缩略图必须小。 */
function thumbFrom(img, maxSide) {
  const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
  const k = Math.min(1, maxSide / Math.max(1, sw, sh));
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(sw * k));
  cv.height = Math.max(1, Math.round(sh * k));
  try {
    const c = cv.getContext("2d");
    c.fillStyle = "#111218";
    c.fillRect(0, 0, cv.width, cv.height);
    c.drawImage(img, 0, 0, cv.width, cv.height);
  } catch (e) { /* 画不上就留底色 */ }
  return cv.toDataURL("image/jpeg", 0.78);
}

/** 一张照片里可能有好几个人。挑一个当「这张图的姿态」：
 *  规则只在 `web/ui/skeleton.mjs` 的 `pickMainPerson` 里有一份 ——
 *  缩略图和浮层「载入编辑」必须挑到同一个人，不能各挑各的。 */




/** 识别结果 → 一条「照片场景」的 data。
 *
 *  kind 是新增的判别字段：
 *    "photo" —— 识别出来的 2D 骨架。**可以直接出图**（后端 render_openpose
 *               吃的就是这个形状）。2026-11-30 起照片卡**只用于直接出图**：
 *               不再被拟合成三维人偶（那条拟合链已删），点它只切当前出图场景。
 *    "doll"  / 缺省 —— 三维人偶数据（原来的形态，可编辑）。
 *  两种形状后端都认，所以「识别完直接出图」和「编辑完再出图」都不用手工转换。
 */
function photoSceneData(det, name) {
  return {
    kind: "photo",
    version: 1,
    generator: "Image Director-Buchi · sam3d_body",
    scene: name || "",
    /* 原图内参（S1，2026-10-30）：识别这张时到底用的什么 fov / 焦距。
       后端回传 `camera`，这里原样带下去 —— 载入到浮层后会存进 S.photoCam，
       以后「照原图焦段重拍」要靠它。没有就 null，**不补默认值**。 */
    photoCam: det.camera || null,
    /* frame 故意留空：不能让一张照片把用户的出图画幅改掉。
       后端画的时候会按「装得下」等比缩放，形状不会歪。 */
    w: det.w, h: det.h,
    people: (det.people || []).map((p) => {
      const o = {
        name: p.name, score: p.score, box: p.box,
        body: p.body, hands: p.hands, source: "photo",
      };
      /* ⚠️ 这里是在**重建**人物对象，漏写的字段会被静默丢掉。
         2026-10-30 换 SAM 3D Body 时新增的 3D 关节必须显式透传，
         否则浮层里永远走 2D 拟合，白拿 3D 数据（本项目踩过同类坑：
         Smart-Buchi 的 parse_cards 丢过新字段）。 */
      if (p.j3d) o.j3d = p.j3d;
      if (p.j3dHands) o.j3dHands = p.j3dHands;
      if (p.j3dHip) o.j3dHip = p.j3dHip;
      /* 第二批工作包 3（独立技术终审有条件批准、用户正式授权）：
         后端估计结果会给每个人加 handsMP / handsRT / handArb，分别供逐指分析、
         手部观测求解、导出侧别仲裁读取。这里是在重建人物对象，不显式写就会
         静默丢掉，真人照片链路的手部结果永远进不了浮层。只加透传，不改数值。 */
      if (p.handsMP !== undefined) o.handsMP = p.handsMP;
      if (p.handsRT !== undefined) o.handsRT = p.handsRT;
      if (p.handArb !== undefined) o.handArb = p.handArb;
      return o;
    }),
  };
}

const DETECT_URL = "/buchi_director/detect_pose";

/** 这张卡片该拿哪个地址去识别。优先用原图地址（src）——
 *  photo 一旦识别成功就被换成缩略图了，再拿它跑识别只会越跑越糊。 */
function srcOf(card) {
  return String((card && (card.src || card.photo)) || "");
}

/** 识别一张。失败就抛，调用方把消息写进卡片（不让整批断掉）。 */
async function detectOne(node, card) {
  /* 先把源地址留一份。下面会把 card.photo 换成缩略图 dataURL（原图落袋），
     之后这个地址就没了 —— 但后端想知道「识别的是哪张」，日志里写地址比写
     「场景 1」有用得多。 */
  const srcUrl = srcOf(card);

  const r = await fetch(srcUrl, { credentials: "same-origin" });
  if (!r.ok) throw new Error("取原图失败（HTTP " + r.status + "）");
  const blob = await r.blob();
  if (!blob || !blob.size) throw new Error("原图是空的");

  const b64 = await readAsBase64(blob);

  // 先把原图缩略图落袋：之后上游没了也不影响左边那一列
  try {
    const u = URL.createObjectURL(blob);
    const im = await loadImage(u);
    card.photo = thumbFrom(im, 260);
    card.photoFrom = "upstream";
    URL.revokeObjectURL(u);
  } catch (e) { /* 缩略图失败不影响识别 */ }

  const res = await fetch(DETECT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image: b64, name: card.name, src: srcUrl,
      /* 原图垂直视角（度）。0 = 不知道，后端会退回核心的对角焦距默认值。
         这是**整节点一个值**：同一批图通常来自同一台机器/同一个焦段，
         逐卡设置反而更容易忘改。见 nodes.py 的 fov_y 控件说明。 */
      fov: Number(getVal(node, "fov_y", 0)) || 0,
    }),
  });
  let j = null;
  try { j = await res.json(); } catch (e) { j = null; }
  if (!j) throw new Error("后端没返回 JSON（HTTP " + res.status + "）—— 插件是不是没重启？");
  if (!j.ok) throw new Error(j.error || "识别失败");

  const det = j.pose || {};
  const people = det.people || [];
  const S = await skel();
  /* 先给整份检测打个分（2026-10-31）。放在挑人之前，因为评分要用「人最全的那个」，
     和下面 pickMainPerson 的规则一致；两边都从这里取，结论不会打架。 */
  let qualRes = null;
  try {
    const Q = await qual();
    if (Q) qualRes = Q.scoreDetection(det);
  } catch (e) { qualRes = null; }
  /* 「检测器说有人」和「真的量出了骨架」是两件事。
     关键点全在阈值以下时会挑不出人（pickMainPerson 返回 null）——
     这时候按「没检出人」报，别画一张全黑缩略图还说识别成功。 */
  const main = people.length ? S.pickMainPerson(people) : null;
  card.det = { count: main ? people.length : 0, w: det.w, h: det.h };
  card.detError = "";
  /* 评分随卡片落盘：以后重新打开工作流，卡片上那个红色角标还在，
     不用再识别一遍才知道这张不可靠。 */
  card.qual = qualRes
    ? { level: qualRes.level, reasons: qualRes.reasons || [], metrics: qualRes.metrics || {} }
    : null;

  if (!main) {
    card.pose = "";
    return { count: 0 };
  }
  const cv = cropKp(main, det.w, det.h);
  /* 画布长宽比跟着裁切框走（原来写死 220×300 竖版）。
     2026-10-31 实测：碰到「坐在吧台前」这种**横着**的大框，contain 会把骨架
     缩成中间一条横带，扔进 68px 的方格里只剩几个像素，等于没显示。
     长边固定 300、短边按框算，骨架就正好撑满画布，再缩放就只受格子大小影响。
     ⚠️ 短边兜个 64：极扁的框（趴在地上的人）算出来会是几像素，画不出东西。 */
  const LONG = 300;
  const cvW = cv.w >= cv.h ? LONG : Math.round(LONG * cv.w / cv.h);
  const cvH = cv.w >= cv.h ? Math.round(LONG * cv.h / cv.w) : LONG;
  card.pose = S.skeletonDataURL(cv.kp, Math.max(64, cvW), Math.max(64, cvH),
    { scale: 1.15, bg: "#141821" }, cv.w, cv.h);
  /* 只有当这张卡还没有可编辑数据时才写入 —— 用户手工摆过、保存过的
     那张不能被一次重新识别覆盖掉。 */
  if (!card.data || card.data.kind === "photo") {
    card.data = photoSceneData(det, card.name);
  }
  return { count: people.length };
}

/** 按人框把关键点裁出来，返回 { kp, w, h }（坐标已平移到裁切框左上角）。
 *
 *  为什么要裁（2026-10-31）：原图卡现在是「原图 + 骨骼图并排」，骨骼那格只有
 *  56~90px 宽。整幅照片 contain 进去，一张 16:9 的横图里人只占中间一条，
 *  缩略图上的骨架细得像灰、根本认不出姿势 —— 那就等于没显示。
 *  按检测框裁（四周留 12% 余量，不裁掉手脚和手）之后，人在格子里撑满，
 *  56px 也看得出是站是坐。
 *
 *  ⚠️ 余量别省：检测框偶尔会把伸出去的手/脚切掉一点点，裁死会让骨架贴边。
 *  ⚠️ 越界要夹回画内：框可能部分在图外（半身、贴边站），不夹的话
 *     contain 的 k 会算成负比例、整张画布变空白。 */
function cropKp(p, imgW, imgH) {
  const W = Math.max(1, imgW || 1), H = Math.max(1, imgH || 1);
  const b = (p && p.box) || null;
  if (!b || !b.length || b[2] <= 0 || b[3] <= 0) return { kp: p, w: W, h: H };
  const pad = 0.12;
  const bw = b[2] * (1 + pad * 2), bh = b[3] * (1 + pad * 2);
  const x0 = Math.max(0, Math.min(W - 1, b[0] - bw / 2));
  const y0 = Math.max(0, Math.min(H - 1, b[1] - bh / 2));
  const cw = Math.max(1, Math.min(W - x0, bw));
  const ch = Math.max(1, Math.min(H - y0, bh));
  const shift = (arr) => (arr || []).map((q) =>
    (q && q[2] > 0 ? [q[0] - x0, q[1] - y0, q[2]] : [0, 0, 0]));
  const hands = {};
  for (const side of ["l", "r"]) {
    if (p.hands && p.hands[side]) hands[side] = shift(p.hands[side]);
  }
  return { kp: { body: shift(p.body), hands }, w: cw, h: ch };
}

/** 把「还没识别过」的卡片逐张识别。可重入安全（用 __idBusy 挡）。
 *
 *  ⚠️ 为什么每张都要重新 `getScenes`，而不是循环一个数组：
 *  `getScenes()` 每调一次就 `JSON.parse` 一份**新的**对象出来。
 *  识别是异步的（中间有 await），如果抱着开头那一次解析出来的数组改，
 *  改的全是副本 —— 写回去的时候早就不是同一批对象了，识别结果原地蒸发。
 *  所以每张都「重新读 → 按 id 找到那张 → 就地改 → 写回」。
 */
async function detectAll(node) {
  if (node.__idBusy) return 0;
  node.__idBusy = true;
  let done = 0, failed = 0, people = 0, empty = 0;
  try {
    const ids = getScenes(node)
      .filter((s) => srcOf(s) && !s.det && !s.detError)
      .map((s) => s.id);
    if (!ids.length) return 0;

    for (let i = 0; i < ids.length; i++) {
      const live = getScenes(node);
      const card = live.find((s) => s.id === ids[i]);
      if (!card) { done++; continue; }          // 用户中途把它删了，跳过
      setHint(node, "正在识别姿态 … " + (i + 1) + " / " + ids.length + "（" + card.name + "）");
      try {
        const r = await detectOne(node, card);
        if (r.count > 0) people += r.count; else empty++;
      } catch (e) {
        failed++;
        card.detError = e && e.message ? e.message : String(e);
        console.warn("[图像导演台] 识别失败", card.name, e);
      }
      done++;
      setScenes(node, live);                       // 每张都刷一次，用户能看着进度出结果
      await new Promise((r) => setTimeout(r, 0));  // 让出主线程，界面不假死
    }

    const msg = [
      "识别完成：成功 " + (done - failed) + " 张",
      people ? "共 " + people + " 个人" : "",
      empty ? empty + " 张没检出人" : "",
      failed ? failed + " 张失败" : "",
    ].filter(Boolean).join(" · ");
    setHint(node, msg + (failed ? "（鼠标停在卡片上有原因）"
      : empty ? "。卡通 / 插画检不到人是正常的 —— 检测模型只在真人照片上训过" : ""));
  } finally {
    node.__idBusy = false;
  }
  return done;
}


/* ═══════════════════ 5. 全屏浮层（Shadow DOM） ═══════════════════
 *
 * 为什么用 Shadow DOM 而不是直接塞进页面：
 *   web/ui/styles.css 里有 `html,body{height:100%}`、`*{box-sizing}` 这些规则，
 *   直接注进去会把 ComfyUI 整个界面的背景和布局搅乱。
 *   影子边界一挡，两边互不干扰，UI 代码也几乎不用改。
 */

const overlay = { el: null, root: null, open: false, node: null, loading: null, ready: false };

async function buildOverlay() {
  if (overlay.el) return;

  const host = document.createElement("div");
  host.id = "buchi-overlay";
  host.style.cssText = "position:fixed;top:0;right:0;bottom:0;width:50vw;min-width:560px;z-index:999999;background:#14151a;border-left:1px solid #2b2f3d;box-shadow:-8px 0 28px rgba(0,0,0,.45);display:none;";
  document.body.appendChild(host);

  const root = host.attachShadow({ mode: "open" });
  overlay.el = host;
  overlay.root = root;

  /* 底部动作库 / 分类行：鼠标停在上面滚，列表横向移动。
     （横向条用 Shift+滚轮 是浏览器默认行为，但用户要的是「直接滚就横移」，
       所以自己接一层。）
     必须挂 shadowRoot，不能挂 document —— 跨影子边界的事件 e.target 会被
     重定向成宿主元素，closest() 就永远匹配不到了。 */
  root.addEventListener("wheel", (e) => {
    const t = e.target;
    const appEl = root.querySelector("#app");
    if (appEl && appEl.classList.contains("lib-exp") && t && t.closest && t.closest(".preset-row")) return;
    const row = t && t.closest ? t.closest(".preset-row, .cat-row") : null;
    if (!row) return;
    if (row.scrollWidth <= row.clientWidth + 1) return;   // 本来就装得下，别抢事件
    e.preventDefault();
    row.scrollLeft += (e.deltaY || 0) + (e.deltaX || 0);
  }, { passive: false });

  const grab = async (rel) => (await fetch(new URL(rel, UI_BASE).href)).text();

  const st = document.createElement("style");
  st.textContent = (await grab("styles.css")) + `
    /* 统一极简深色主题微调 */
    #buchi-mount, #app { background: #181a21 !important; color: #e5e7eb !important; }
    #buchi-mount .topbar { background: #1e2028 !important; border-bottom: 1px solid #2b2f3d !important; }
    #buchi-mount button, #buchi-mount .tbtn { border-radius: 7px !important; transition: all .15s !important; }
    #buchi-mount input, #buchi-mount select, #buchi-mount textarea {
      background: #15171e !important; border: 1px solid transparent !important; border-radius: 7px !important; color: #f1f5f9 !important;
    }
    #buchi-mount input:focus, #buchi-mount select:focus, #buchi-mount textarea:focus { border-color: #6366f1 !important; outline: none !important; }
    #buchi-mount ::-webkit-scrollbar { width: 5px; height: 5px; }
    #buchi-mount ::-webkit-scrollbar-thumb { background: #383c4d; border-radius: 4px; }
    #buchi-mount ::-webkit-scrollbar-track { background: transparent; }
  `;
  root.appendChild(st);

  const html = await grab("index.html");
  const doc = new DOMParser().parseFromString(html, "text/html");
  const appEl = doc.querySelector("#app");
  const wrap = document.createElement("div");
  wrap.id = "buchi-mount";
  wrap.appendChild(appEl);
  root.appendChild(wrap);

  // 顶栏右侧补一个「关闭导演台」（关掉只是收起界面，数据都留在节点上）
  const bar = (appEl.querySelector(".topbar") || appEl);
  const close = document.createElement("button");
  close.className = "tbtn";
  close.textContent = "关闭导演台";
  close.title = "收起浮层。场景卡片和已摆好的姿势都还在节点上，随时再打开";
  close.style.cssText = "border-color:rgba(232,97,90,.55);color:#ffb4ae";
  close.addEventListener("click", () => closeDirector());
  bar.appendChild(close);
}

/** 确保浮层里的编辑器已经 import 过一次（模块只会加载一次），
 *  并且**真的能用了**（三维人偶下载完、人物建好）。
 *
 *  ⚠️ 为什么要等 `__BUCHI_READY__`：
 *  `await import("app.mjs")` 在模块体跑完就返回了，而它的 boot() 还在等
 *  GLTF 下载。不等的话，宿主紧接着调 loadSceneById，就会撞进
 *  「doll 还是 null、chars 还是空」的窗口里 —— 场景载不进、还抛异常。
 */
async function ensureEditor() {
  if (overlay.ready) return;
  if (overlay.loading) return overlay.loading;
  overlay.loading = (async () => {
    await buildOverlay();
    window.__BUCHI_ROOT__ = overlay.root;      // app.mjs 用它当挂载根
    window.__BUCHI_IS_ACTIVE__ = () => overlay.open;
    await import(new URL("app.mjs", UI_BASE).href);
    const rdy = window.__BUCHI_READY__;
    if (rdy && typeof rdy.then === "function") {
      // 万一加载卡住（网络坏、文件缺），也不能让浮层永远转圈
      await Promise.race([
        rdy,
        new Promise((r) => setTimeout(() => r(false), 25000)),
      ]);
    }
    overlay.ready = true;
  })();
  return overlay.loading;
}

function syncOpenBtns() {
  try {
    const nodes = APP()?.graph?._nodes || [];
    for (const n of nodes) {
      if (n && n.__idOpenBtn) {
        const isThisOpen = !!(overlay.open && overlay.node === n);
        n.__idOpenBtn.textContent = isThisOpen ? "关闭导演台" : "打开导演台";
      }
    }
  } catch (e) { /* 忽略 */ }
}

function syncCardToOpenDirector(node, id) {
  if (!overlay.open || overlay.node !== node) return;
  try {
    if (window.__BUCHI && typeof window.__BUCHI.loadSceneById === "function") {
      window.__BUCHI.loadSceneById(id);
    }
  } catch (e) { /* 忽略 */ }
}

function syncFrameToDirector(node) {
  if (!overlay.open || overlay.node !== node) return;
  const fw = Number(getVal(node, "frame_w", 0));
  const fh = Number(getVal(node, "frame_h", 0));
  if (fw >= 64 && fh >= 64) {
    try { window.__BUCHI?.setFrame?.(fw, fh); } catch (e) { /* 忽略 */ }
  }
}

function hookFrameWidgets(node) {
  if (node.__idFrameHooked) return;
  node.__idFrameHooked = true;
  for (const name of ["frame_w", "frame_h"]) {
    const w = (node.widgets || []).find((x) => x.name === name);
    if (!w) continue;
    const prev = w.callback;
    w.callback = function (...args) {
      let ret;
      if (typeof prev === "function") ret = prev.apply(this, args);
      syncFrameToDirector(node);
      return ret;
    };
  }
}

async function checkModelStatusHint(node) {
  if (node.__idStatusChecked) return;
  node.__idStatusChecked = true;
  try {
    const r = await fetch("/buchi_director/status");
    if (!r.ok) return;
    const st = await r.json();
    const miss = (st.helpers && st.helpers.missing_required) || [];
    if (miss.includes("yolox_l.onnx")) {
      const cur = node.__idStatus?.textContent || "";
      if (!cur || cur.includes("还没有素材")) {
        setHint(node, "提示：缺 yolox_l.onnx，多人检测自动退回单人模式（不影响手摆人偶）。");
      }
    }
  } catch (e) { /* 忽略 */ }
}

function toggleDirector(node) {
  if (overlay.open && overlay.node === node) {
    closeDirector();
  } else {
    openDirector(node);
  }
}

async function openDirector(node) {
  overlay.node = node;
  installBridge(node);

  /* 2026-11-20 第97轮 WP1：职责拆分。
     点开导演台不再读取/识别任何上传图片——原来的 pullUpstream / detectAll
     自动读图识别链已删除。节点内只编辑自有 233 卡姿势库。
     唯一保留的外部姿势入口是 pose_in（节点外识别好的姿态 JSON）：
     仅在场景列表空着、且 pose_in 连了线时，把它种成一张可编辑卡片。 */
  if (!getScenes(node).length && linkSource(node, "pose_in")) {
    let why = "";
    try { why = await seedFromUpstream(node); } catch (e) { why = ""; }
    if (!getScenes(node).length) {
      setHint(node, why || "pose_in 连上了，但上游的姿态数据取不到。");
    }
  }

  await ensureEditor();
  overlay.el.style.display = "block";
  overlay.open = true;
  syncOpenBtns();
  syncFrameToDirector(node);
  checkModelStatusHint(node);
  // 浮层从 display:none 变可见时尺寸变化会触发 app.mjs 的 ResizeObserver，
  // 这里再补一次刷新，保证一打开就是对的
  try { window.__BUCHI?.refreshScenes?.(); } catch (e) { /* 忽略 */ }
  setTimeout(() => { try { window.dispatchEvent(new Event("resize")); } catch (e) { /* 忽略 */ } }, 30);
}

function closeDirector() {
  if (!overlay.el) return;
  overlay.el.style.display = "none";
  overlay.open = false;
  syncOpenBtns();
}

/* 「打开导演台 + 直接载入某张卡」。
 * ⚠️ 2026-11-01 起**没有任何界面入口**：用户要求点素材不要直接跳导演台，
 *    节点卡片上那唯一的 dblclick 已经拆掉（见 makeShotCard）。
 *    保留函数是为了将来若要做「显式的载入按钮」能直接用；
 *    现在真正生效的载入路径是：打开导演台 → 浮层左栏点那一行（loadScene）。 */
async function openAndLoad(node, id) {
  await openDirector(node);
  await ensureEditor();
  const api = window.__BUCHI;
  if (api && typeof api.loadSceneById === "function") api.loadSceneById(id);
}

/** 浮层 ↔ 节点 的数据桥（每次打开都重挂一次，指向当前节点）。 */
function installBridge(node) {
  window.__BUCHI_ROOT__ = overlay.root;
  window.__BUCHI_IS_ACTIVE__ = () => overlay.open;

  /* 「发送到 ComfyUI」：把当前编辑的姿态写成节点的输出，然后收起浮层。 */
  window.__BUCHI_SEND__ = (data) => {
    if (!data) return;
    setVal(node, "pose_json", JSON.stringify(data));
    setVal(node, "scene_name", data.scene || "");
    const f = data.frame || {};
    if (f.w) setVal(node, "frame_w", f.w);
    if (f.h) setVal(node, "frame_h", f.h);
    node.title = "图像导演台" + (data.scene ? " · " + data.scene : "");
    try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
    closeDirector();
    // 2026-10-31：输出口只剩两个（姿态数据 / 数量已删），文案跟着改，
    // 否则用户会去找一个已经不存在的口。
    setHint(node, "已把姿态发给工作流：「姿态骨架图」+「人偶图」两个输出口都跟着更新。");
  };

  /* 浮层要读写场景卡片时走这里。 */
  window.__BUCHI_API__ = {
    scenes: () => getScenes(node),
    activeId: () => node.__idActive || null,
    /* 删一张卡（浮层左栏的 ✕ 走这里）。返回被删的那张，找不到返回 null。
       和卡片右上 ✕ 是同一条实现（dropScene）—— 包括清子卡 parent、改 active。 */
    removeScene: (id) => dropScene(node, id),
    /* 换掉一张卡的**缩略图**（2026-10-30：卡片缩略图改「人偶 + 骨骼节点」）。
     *
     *  为什么需要这条：新存的卡在 saveScene 里已经带上人偶图了，但**老卡**的
     *  pose 还是黑底骨架。用户不可能为了换个缩略图把每张卡重存一遍，所以载入
     *  老卡时（见浮层 upgradeThumbLater）渲一次、从这里写回来。
     *
     *  只动 pose（缩略图）和 data.dollPng（第 4 个输出要读的文件名）两个字段；
     *  姿势数据、机位、谱系、勾选状态一概不碰 —— 换封面不能改内容。 */
    setSceneThumb: (id, pose, dollPng) => {
      const list = getScenes(node);
      const it = list.find((x) => String(x.id) === String(id));
      if (!it || !pose) return false;
      it.pose = pose;
      if (dollPng && it.data) it.data.dollPng = dollPng;
      setScenes(node, list);
      return true;
    },
    /* 改一张卡的名字（S7 抽屉里的「重命名」走这里）。
       只改 name，不动 id / parent / data —— 素材之间的关系一股都不能断。 */
    renameScene: (id, name) => {
      const list = getScenes(node);
      const it = list.find((x) => String(x.id) === String(id));
      if (!it) return false;
      const nm = String(name == null ? "" : name).trim();
      if (!nm || nm === it.name) return false;
      it.name = nm;
      it.ts = Date.now();
      setScenes(node, list);
      return true;
    },
    /* 勾 / 取消勾一张方案卡。
     *
     *   2026-10-29：浮层画布右上角新加了一个「加入输出」勾选框，用户要的是
     *   「打上对勾就是选中，选中的会显示在节点外面的方案-参与输出里」。
     *   节点外面方案卡左上角那个 ✓ 也是同一个字段 —— 两边改的是 selected，
     *   不存在两套状态，所以这里必须走 setScenes + writeActivePose，
     *   让勾完立刻反映到节点输出（关掉浮层就能出图）。
     */
    setShotSelected: (id, on) => setShotSelected(node, id, on),
    /* 2026-11-20 WP1：重识别已废弃——节点不再提供图片识别能力。
       保留这个桥接键只为兼容旧浮层调用，恒返回 false、不触发任何识别。 */
    reDetect: () => false,
    /* 收起浮层（导演台里的「关闭」按钮走这里，不再靠 DOM 猜按钮在哪）。 */
    close: () => closeDirector(),
    /* 保存一张素材卡（2026-10-17 两个键 → 2026-10-30 S7 扩成四类）。
     *
     *   saveScene(card, { replaceId, mode, kind })
     *     mode = "update"  「更新这张」—— 命中**同类 shot** 卡就原地覆盖
     *     mode = "version" 「另存为新素材」—— **永远新建**，并把 replaceId 记成 parent
     *     kind = "pose" | "camera" | "shot"，缺省看基准卡 / card.kind，再缺省 shot
     *
     *   ⚠️ 只有 shot 能被**自动**覆盖（勾「加入输出」时的原地更新）。
     *   material / pose / camera 是原料，静默覆盖它们等于用户丢掉唯一一份识别结果。
     *   但用户**明确点了**「更新这张」时可以（`explicit: true`）——
     *   那是有意的编辑，不是悄悄发生的事。项目书 7.6 禁止的是前者。
     *   ⚠️ 类型不符一律新建：拿姿势去"更新"一张组合卡，会留下一张
     *   「新姿势 + 旧机位」的混合卡，谁也说不清它是什么。
     */
    saveScene: (card, opts) => {
      let replaceId = "", mode = "update", wantKind = "", explicit = false, forceNew = false;
      if (typeof opts === "string") replaceId = opts;
      else if (opts && typeof opts === "object") {
        replaceId = opts.replaceId || "";
        mode = opts.mode === "version" ? "version" : "update";
        wantKind = KINDS.includes(opts.kind) ? opts.kind : "";
        explicit = !!opts.explicit;
        /* 2026-10-31 用户：「点一下添加一个，而不是替换原来的」。
           forceNew 连「当前激活卡」那条兜底也不走 —— 否则导演台里刚载入过一张卡
           （node.__idActive 还指着它）时，点添加就会把它覆盖掉。 */
        forceNew = !!opts.forceNew;
      }

      const list = getScenes(node);
      const wantK = wantKind || (KINDS.includes(card.kind) ? card.kind : "");
      /* 「基准卡」= 这次改动的出发点，三条同时满足才允许原地覆盖。 */
      const pickBase = (id) => {
        if (!id) return null;
        const t = list.find((s) => String(s.id) === String(id)) || null;
        if (!t) return null;
        const k = kindOf(t);
        if (wantK && k !== wantK) return null;
        if (k !== "shot" && !explicit) return null;
        return t;
      };
      let base = pickBase(replaceId);
      if (!base && !replaceId && !forceNew) base = pickBase(node.__idActive);
      const kind = wantK || (base ? kindOf(base) : "shot");
      /* 人偶图（第 4 个输出）：只有**方案卡**出图，所以只给 shot 渲。
       *
       *  为什么挂在这里而不是编辑器那边：所有方案卡都从这一个口进 ——
       *  「更新这张」「存为新版本」从浮层按钮来，「加入输出」勾一下也从这里过。
       *  挂两处会渲两遍（一次 50~80ms），而且很容易漏掉画布勾选那条路。
       *
       *  失败绝不能挡住保存：渲不出来就是没有 dollPng，
       *  run() 那边会退回骨架图（见 nodes.py 的 _load_doll）。 */
      if (kind === "shot" && card && card.data) {
        try {
          /* 返回的是「人偶 + 骨骼节点」的小图（2026-10-30 用户：
             「这里显示要显示人偶图（人偶里带骨骼节点的）」）——
             卡片缩略图从此不是黑底彩线，而是看得见体积的人偶。
             返回空（渲不出来 / 还没人偶）就保留原来的骨架图，不报错。 */
          const dollThumb = window.__BUCHI?.bakeDoll?.(card.data);
          if (dollThumb) card.pose = dollThumb;
        } catch (e) { console.warn("[图像导演台] 人偶图渲染失败，这张照常保存：", e); }
      }
      /* 从素材改来的（浮层里选中的是素材）—— 素材 id 当 parent */
      const matId = (card.materialId
        && list.some((s) => s.id === card.materialId && kindOf(s) === "material"))
        ? card.materialId : "";

      let target = null, created = false;

      if (mode === "update" && base) {
        target = base;
        target.name = card.name || target.name;
        target.pose = card.pose;
        target.data = card.data;
        /* 覆盖掉一张「识别」版 = 它已经不是识别版了，改判「手改」。
           其余来源（预设 / 自建 / 导入）保持原样 —— 那张卡还是那张卡。 */
        if (target.origin === "detect") target.origin = "edit";
        else if (!target.origin && card.origin) target.origin = card.origin;
        if (matId && !target.parent) target.parent = matId;
        // 原图是上游来的就别覆盖它 —— 那才是"原图"，用户要的是原图配姿态
        if (target.photoFrom !== "upstream" || !target.photo) {
          target.photo = card.photo;
          target.photoFrom = "shot";
        }
        target.ts = Date.now();            // 「更新时间」列（S7 抽屉里显示）
      } else {
        const KNAME = { pose: "姿势", camera: "镜头", shot: "方案", material: "素材" };
        const n = list.filter((x) => kindOf(x) === kind).length + 1;
        let nm = card.name || (KNAME[kind] + " " + n);
        /* 存为新版本：按「整条谱系里已有的最大版本号 +1」编号。
           ⚠ 不能只看直接父卡：v2 再存一版，如果只数"v2 的子卡"会又得到一个 v2。
           ⚠ 也不能用"子卡个数"—— 父卡下面可能挂着没编过号的卡（识别后手改那张），
             个数会跳号，出现 v3 之后又是 v2。所以沿 parent 往上找到谱系根，
             再取整棵树里 v\d+ 的最大值。 */
        if (mode === "version" && base) {
          const byId = new Map(list.map((x) => [x.id, x]));
          const path = new Set([base.id]);
          let cur = base, guard = 0;
          while (cur && cur.parent && guard++ < 64) {
            const p = byId.get(cur.parent);
            if (!p) break;
            path.add(p.id);
            cur = p;
          }
          const inTree = (x) => {
            if (path.has(x.id)) return true;
            let y = x, g = 0;
            while (y && y.parent && g++ < 64) {
              if (path.has(y.parent)) return true;
              y = byId.get(y.parent);
            }
            return false;
          };
          let mx = 1;
          list.forEach((x) => {
            if (!inTree(x)) return;
            const m = / v(\d+)$/.exec(x.name || "");
            if (m) mx = Math.max(mx, +m[1]);
          });
          const stem = (card.name || base.name || "方案").replace(/ v\d+$/, "");
          nm = stem + " v" + (mx + 1);
        }
        /* 三类素材的字段是**互斥的**（S7 验收要求）：
         *   pose   —— 只要姿势：data 里**不放 camera**
         *   camera —— 只要机位：data 里**不放 people**
         *   shot   —— 两者快照都放（组合是自包含的，改原素材不影响它）
         * 裁剪在浮层侧做（buildSceneCard 已按 kind 裁），这里只负责别再合回去。 */
        target = {
          id: newId(),
          name: nm,
          kind,
          origin: card.origin || (mode === "version" ? "edit" : "preset"),
          parent: matId || (mode === "version" && base ? base.id : "") || card.parent || "",
          lib: card.lib || "",
          photo: card.photo, photoFrom: "shot",
          src: "",                          // 成品卡不重跑识别（会盖掉手改）
          pose: card.pose, data: card.data,
          ts: Date.now(),
          /* 只有组合参与出图。pose / camera / material 是原料，
             给它们 selected 会让「数量」和出图路数对不上。 */
          selected: kind === "shot",
        };
        list.push(target);
        created = true;
        // 这张是从哪个素材来的，给素材打个「已收」的蓝点
        if (matId) {
          const m = list.find((x) => x.id === matId);
          if (m) m.collected = true;
        }
      }
      node.__idActive = target.id;
      setScenes(node, list);
      writeActivePose(node);
      const kn = { pose: "姿势", camera: "镜头", shot: "组合", material: "素材" }[kindOf(target)];
      setHint(node, created
        ? (mode === "version" && base
          ? "「" + target.name + "」另存为新素材 —— 原来那张「" + (base.name || "") + "」还在，两张可以对比。"
          : "「" + target.name + "」已存进" + kn + "素材区"
            + (kindOf(target) === "shot"
              ? " —— 关掉浮层，勾上它就能出图。"
              : " —— 它自己不出图，要拼成组合才出。"))
        : "「" + target.name + "」已更新，节点输出跟着变了。");
      return target.id;
    },
  };
}

/* ═══════════════════ 6. 注册扩展 ═══════════════════ */

const EXT = {
  name: "Buchi.ImageDirector",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_TYPE) return;

    chain(nodeType.prototype, "onNodeCreated", function () {
      const node = this;
      try {
        ["scenes_json", "pose_json", "scene_name", "active_index", "card_size"].forEach((n) => hideWidget(node, n));
        applyWidgetLabels(node);
        buildPanel(node);
        hookFrameWidgets(node);
        /* 新建的节点是 LiteGraph 的默认尺寸 270×120 —— 太窄：四个按键会
           折成两行、卡片只能放一列。给个舒服点的默认宽度（430 刚好一行放下）。
           **只在新建时给**：老工作流里存了尺寸的节点不动（走 onConfigure）。 */
        if (Math.round(node.size?.[0] || 0) <= 280) {
          node.setSize([430, Math.max(Math.round(node.size?.[1] || 0), 160)]);
        }
      } catch (e) {
        console.warn("[图像导演台] 建立界面失败", e);
      }
    });

    // 打开已有工作流时：控件已经有值了，面板也得建起来并显示出来
    chain(nodeType.prototype, "onConfigure", function () {
      const node = this;
      try {
        ["scenes_json", "pose_json", "scene_name", "active_index", "card_size"].forEach((n) => hideWidget(node, n));
        applyWidgetLabels(node);
        /* 老工作流迁移：早期版本 frame_w / frame_h 的默认值是 0（画幅功能
           还没做），存进工作流后不会自己变好 —— 节点上一直显示 0，用户
           2026-10-11 就是被这个问住的（「这里的宽高值得的是什么」+ 一片 0）。
           看到 0 / 非法 / 越界就修回和 nodes.py 一致的默认（832×1216）。 */
        for (const [n, dflt] of [["frame_w", 832], ["frame_h", 1216]]) {
          const w = (node.widgets || []).find((x) => x.name === n);
          if (!w) continue;
          const v = Number(w.value);
          if (!Number.isFinite(v) || v < 64 || v > 4096) {
            w.value = dflt;
            try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
          }
        }
        if (!node.__idBuilt) buildPanel(node);
        hookFrameWidgets(node);
        setTimeout(() => {
          applyCardSize(node);   // 工作流里存的卡片尺寸（隐藏控件）要灌回 CSS 变量
          renderCards(node);
          syncStatus(node);
          applyPanelLayout(node);
          scheduleFit(node);   // 只「往大撑」，工作流里存的尺寸不会被动
          /* 打开工作流就把骨架封面补成人偶封面（老卡）。
             放在这里而不是渲染循环里：一次就够，用户不动手也能看到新封面。 */
          try { upgradeSkellyThumbs(node); } catch (e) { /* 忽略 */ }
        }, 0);
      } catch (e) { /* 忽略 */ }
    });

    /* 节点被拉大放小：**只**重量表头（宽度变了按键会重新折行），
       再把这个数申报给前端；**绝不 node.setSize** —— 一 setSize 就把
       用户刚拖出来的尺寸弹回去，节点就「拉不动」了。
       面板本身是 height:100% + 卡片区 flex:1，自己会跟着格子变大变小。 */
    chain(nodeType.prototype, "onResize", function () {
      const node = this;
      if (!node.__idRoot) return;
      try {
        if (measureHeader(node)) {
          applyPanelLayout(node);
          node.setDirtyCanvas?.(true, true);
        }
      } catch (e) { /* 忽略 */ }
    });

    // 水印：只有这个节点被选中时才显示，点节点以外任何地方立刻消失
    chain(nodeType.prototype, "onSelected", function () {
      if (this.__idWm) this.__idWm.style.visibility = "";
    });
    chain(nodeType.prototype, "onDeselected", function () {
      if (this.__idWm) this.__idWm.style.visibility = "hidden";
    });

    chain(nodeType.prototype, "onRemoved", function () {
      // 浮层是挂在 body 上的，节点删了要收掉，否则会留一层盖住整个界面
      try { if (overlay.node === this) closeDirector(); } catch (e) { /* 忽略 */ }
    });
  },

  setup() {
    // 画布上已经存在的节点补做初始化（每隔 500ms 扫一次，最多 8 秒）
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      let hit = 0;
      try {
        const A = APP();
        const nodes = (A && A.graph && A.graph._nodes) || [];
        for (const n of nodes) {
          if (!n) continue;
          if (n.type === NODE_TYPE && !n.__idBuilt) { buildPanel(n); hit++; }
        }
      } catch (e) { /* 图还没就绪 */ }
      if (hit > 0 || tries > 16) clearInterval(t);
    }, 500);
  },
};

(function registerExtension() {
  const a = resolveApp();
  if (a) {
    a.registerExtension(EXT);
    console.log("[图像导演台] 扩展已注册");
    return;
  }
  let tries = 0;
  const wait = setInterval(() => {
    tries++;
    const b = resolveApp();
    if (b) {
      clearInterval(wait);
      b.registerExtension(EXT);
      console.log("[图像导演台] 扩展延迟注册成功（等了 " + (tries * 200) + "ms）");
      return;
    }
    if (tries >= 50) {
      clearInterval(wait);
      console.warn("[图像导演台] 10 秒内没等到 app 对象，扩展注册失败");
    }
  }, 200);
})();

console.log("[图像导演台] 前端已加载 —— 节点「不吃谢谢😊-图像导演台」");

/* 调试 / 自动化入口（2026-10-31）
 * 为什么要暴露：按钮是 DOM widget，在某些 ComfyUI 版本里只画在 canvas 上，
 * `document.querySelector` 根本找不到，自动化测试点不动。有了这个口，
 * 截图脚本可以直接 open(节点) 打开浮层，不用模拟鼠标坐标。
 * 只挂两个只读方法，不改变任何运行时行为。 */
try {
  window.__buchiDirector = {
    open: (node) => openDirector(node),
    /* resolveApp() 返回的就是 ComfyUI 的 app 实例本身（见它第 61 行），
       所以是 .graph，不是 .app.graph —— 写错会直接抛 TypeError。 */
    node: (id) => {
      const a = resolveApp();
      const g = a && a.graph;
      return (g && g._nodes.find((n) => String(n.id) === String(id))) || null;
    },
    cards: (node) => getScenes(node),
    /* 勾选 / 撤选（等价于点卡片上的 ✓）。自动化测试靠它验证「勾上会不会真的出图」。 */
    select: (node, id, on) => setShotSelected(node, id, on),
    /* 当前会出图的那份姿态数据（节点第 3 个输出实际读的东西）。 */
    poseJson: (node) => String(getVal(node, "pose_json", "") || ""),
  };
} catch (e) { /* 暴露失败不影响主流程 */ }

