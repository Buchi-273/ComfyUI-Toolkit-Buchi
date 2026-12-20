/* ═══════════════════════════════════════════════════════════════════════
 * 库管理（2026-11-03 用户要求）
 * ─────────────────────────────────────────────────────────────────────
 * 用户原话：「素材管理旁边，帮我增加一个库管理，在这个库管理里，用户可以把当前的
 * 动作替换到动作库中的某一个动作，或者替换镜头库中的某一个镜头。另外支持复原到原本
 * 动作库或者镜头的样子，还可以进行动作库或者镜头库的删除，增加编辑、改名，重新分类
 * 还有修改分类的名字等。」
 *
 * 三条设计约束（都已落实）：
 *  ① **绝不写回 gallery_poses.mjs / data.mjs**。前者由 build_gallery_233.mjs 自动
 *     生成，后者是手写数据表，重跑识别会整段冲掉。改名字 / 改分类 / 删除标记 /
 *     自建卡全存 data/library.json；动作内容覆盖仍走 gallery_overrides.json。
 *  ② **删除是软删**（用户 2026-11-03 拍板）：打标记 + 进「回收站」，随时能还原。
 *  ③ 元数据是**就地写进真实数组**（PRESETS / GALLERY_POSES / CAM_PRESETS / CATS），
 *     底部库和这里共用同一份对象，改完不用通知谁，两边一起变。
 *
 * 卡片 id 的约定（和后端、和 app.mjs 的 galIdOf 必须一致）：
 *   手写预设  p<下标>        图库卡  <gp.id> 或 i<下标>
 *   镜头预设  c<下标>        自建卡  u<毫秒时间戳>
 */
import { PRESETS, CATS, CAM_PRESETS, CAM_CATS } from "./data.mjs";
import { GALLERY_POSES } from "./gallery_poses.mjs";
import { REAL_THUMB, REAL_BIG, PRESET_THUMB, PRESET_BIG } from "./real_thumbs.mjs";

const REAL_BASE = new URL("./real_thumbs/", import.meta.url).href;
const REAL_BIG_BASE = new URL("./real_big/", import.meta.url).href;
const API = "/buchi_director/library";

/* 自建卡从下标多少开始：必须在**追加之前**记下，否则原装卡会被当成自建卡 */
const P0 = PRESETS.length;
const C0 = CAM_PRESETS.length;

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 图库卡 id（和 app.mjs 的 galIdOf 完全一致，两边必须对得上） */
export const libId = (gp, i) => ((gp && gp.id) ? String(gp.id) : "i" + i);

/* ── 原厂快照（2026-11-03 补） ──
 *
 * 踩过的坑：库管理是**就地改真实数组**的（改完底部库立刻跟着变，不用通知谁）。
 * 但「还原原厂」如果只是从 library.json 里删掉那条元数据，原地改过的名字 / 分类 /
 * 内容会**留在内存对象上** —— 文件里干净了，界面还是改后的样子，刷新才回原厂。
 * 所以导入这一份模块时先把原始值抄一份：
 *   · 图库卡（233 张）：只抄 n / g —— 动作内容归 gallery_overrides.json 管，
 *     那边有 GAL_ORIG 负责还原，这里重复抄一份反而会把覆盖值与原值搅在一起；
 *   · 手写预设 / 镜头（34 条）：整套抄 —— 它们的「替换」内容就存在 library.json 的 data 段。
 */
const ORIG = new Map();
function snapOrig() {
  for (const [arr, kind] of [[PRESETS, "action"], [CAM_PRESETS, "camera"]]) {
    arr.forEach((o, i) => {
      const id = o.id || (kind === "camera" ? "c" + i : "p" + i);
      ORIG.set(id, { full: JSON.stringify(o) });
    });
  }
  GALLERY_POSES.forEach((o, i) => {
    ORIG.set(libId(o, i), { n: o.n, g: o.g });
  });
}
snapOrig();

/** 把一张卡退回导入时的样子（只退元数据层，不碰图库的动作覆盖） */
function restoreOrig(f) {
  const o = ORIG.get(f.id);
  if (!o) return;
  if (o.n !== undefined) {
    f.obj.n = o.n;
    f.obj.g = o.g;
    delete f.obj.__origN;
    return;
  }
  const base = JSON.parse(o.full);
  for (const k of Object.keys(f.obj)) if (!(k in base)) delete f.obj[k];
  Object.assign(f.obj, base);
  delete f.obj.__origN;
}

/* ── 元数据文档（和后端 data/library.json 同构） ── */
const BLANK = () => ({
  version: 1, updated: "", cards: {},
  cats: { action: {}, camera: {} },
  extra: { action: [], camera: [] },
  custom: { action: [], camera: [] },
});
let DOC = BLANK();

function normalize(j) {
  const d = BLANK();
  if (!j || typeof j !== "object") return d;
  d.updated = j.updated || "";
  if (j.cards && typeof j.cards === "object") d.cards = j.cards;
  for (const seg of ["cats", "extra", "custom"]) {
    const src = j[seg];
    if (!src || typeof src !== "object") continue;
    for (const k of ["action", "camera"]) {
      const v = src[k];
      if (!v) continue;
      if (seg === "cats" && typeof v === "object") d[seg][k] = v;
      if (seg !== "cats" && Array.isArray(v)) d[seg][k] = v;
    }
  }
  return d;
}

/** 拉元数据。没有后端（直接开原型页）就静默当空表。 */
export async function loadLibraryMeta() {
  try {
    const r = await fetch(API, { cache: "no-store" });
    if (!r.ok) return false;
    const j = await r.json();
    if (!j || !j.ok) return false;
    DOC = normalize(j);
    return true;
  } catch (e) {
    return false;
  }
}

async function post(body) {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ("HTTP " + r.status));
  DOC = normalize(j);
  return j;
}

/** 这张卡是不是被软删了（底部库 / 镜头库渲染时要跳过它） */
export function isLibDeleted(id) {
  const c = DOC.cards[id];
  return !!(c && c.del);
}

/** 按 id 找到真实对象。找不到返回 null（图库换版后老 id 对不上就当没这条）。 */
export function findCard(id) {
  /* 注意：每个分支都必须把 id / g 带回去 ——
     id 给 restoreOrig() 去 ORIG 里取原值，g 给详情页显示「在哪个分类」。 */
  let m = /^p(\d+)$/.exec(id);
  if (m) { const i = +m[1]; const o = PRESETS[i]; return o ? { id, kind: "preset", i, obj: o, nm: o.n, g: o.g || "" } : null; }
  m = /^c(\d+)$/.exec(id);
  if (m) { const i = +m[1]; const o = CAM_PRESETS[i]; return o ? { id, kind: "camera", i, obj: o, nm: o.n, g: o.g || "" } : null; }
  const gi = GALLERY_POSES.findIndex((g, k) => libId(g, k) === id);
  if (gi >= 0) {
    const o = GALLERY_POSES[gi];
    return { id, kind: "gallery", i: gi, obj: o, nm: o.n, g: o.g || "" };
  }
  for (const lib of ["action", "camera"]) {
    const j = (DOC.custom[lib] || []).findIndex((x) => x.id === id);
    if (j >= 0) {
      const o = DOC.custom[lib][j];
      return { id, kind: "user", lib, i: j, obj: o, nm: o.n, g: o.g || "" };
    }
  }
  return null;
}

/* ── 把元数据落到真实数组上（幂等，可以反复调） ── */
let customPushed = false;

/** @param addAction 把自建动作塞进 LIB_ALL（烘焙器索引空间）的回调
 *  @param addCam    同上，镜头自建卡（目前只需 push 进 CAM_PRESETS 就够） */
export function applyLibraryMeta(addAction, addCam) {
  /* ① 自建卡先补进数组 —— 必须在改名/分类之前，否则它们拿不到元数据。 */
  if (!customPushed) {
    customPushed = true;
    for (const it of DOC.custom.action || []) {
      if (!PRESETS.some((p) => p.id === it.id)) { PRESETS.push(it); if (addAction) addAction(it); }
    }
    for (const it of DOC.custom.camera || []) {
      if (!CAM_PRESETS.some((p) => p.id === it.id)) { CAM_PRESETS.push(it); if (addCam) addCam(it); }
    }
  }

  /* ② 先把所有卡退回原厂，再按元数据重新套一遍。
     这样「删掉一条元数据」就等于真的还原 —— 不做这一步，原地改过的值会赖着不走。
     注意 ORIG 是 Map：Object.keys(Map) 恒为 []，必须用 ORIG.keys()。 */
  for (const id of ORIG.keys()) {
    const f = findCard(id);
    if (f) restoreOrig(f);
  }

  /* ③ 卡片级：改名 / 改分类 / 删除标记 / 内容覆盖 */
  for (const [id, m] of Object.entries(DOC.cards)) {
    const f = findCard(id);
    if (!f || !m) continue;
    if (m.name) {
      /* 真人图缩略图是按**原名**做键的，改名后要留一手，否则卡片变回三维人偶，
         用户会以为"改个名字把图弄丢了"。 */
      if (!f.obj.__origN && f.obj.n && f.obj.n !== m.name) f.obj.__origN = f.obj.n;
      f.obj.n = m.name;
    } else if (f.obj.__origN) {
      f.obj.n = f.obj.__origN;
      delete f.obj.__origN;
    }
    if (m.g) f.obj.g = m.g;
    /* 原装预设（手写动作 / 镜头）的「替换」内容存在 data 段 —— 和元数据同生共死 */
    if (m.data && typeof m.data === "object") { Object.assign(f.obj, m.data); f.obj.__repl = true; }
    else delete f.obj.__repl;
    if (m.del) f.obj.__del = true; else delete f.obj.__del;
  }

  /* ④ 分类：改名（含链式）/ 隐藏（空串 = 用户删掉了这个分类） */
  renameCats(CATS, "action");
  renameCats(CAM_CATS, "camera");
}

function renameCats(arr, lib) {
  const map = DOC.cats[lib] || {};
  for (const [from, to] of Object.entries(map)) {
    if (to === "") {
      /* 隐藏：从分类条里拿掉。卡片不改 —— 它们照样带着这个 g，
         用户点「全部」还能看到，只是分类条上不再出现。 */
      let k;
      while ((k = arr.indexOf(from)) >= 0) arr.splice(k, 1);
      continue;
    }
    let k = arr.indexOf(from);
    if (k >= 0) arr[k] = to;
    else if (arr.indexOf(to) < 0 && !arr.includes("自定义")) arr.push(to);
    /* 卡片跟着改 */
    for (const c of allObjs(lib)) if (c.g === from) c.g = to;
  }
  /* 用户新建的分类补进去（排在「自定义」前面，那是兜底分类，永远最后） */
  for (const nm of DOC.extra[lib] || []) {
    if (arr.includes(nm)) continue;
    const z = arr.indexOf("自定义");
    if (z >= 0) arr.splice(z, 0, nm); else arr.push(nm);
  }
}

function allObjs(lib) {
  return lib === "camera" ? CAM_PRESETS : PRESETS.concat(GALLERY_POSES);
}

/* ═══════════════════════ 界面 ═══════════════════════ */

const L = {
  lib: "action",        // action | camera
  cat: "全部",
  q: "",
  onlyChg: false,       // 只看改过的
  onlyDel: false,       // 回收站
  sel: null,            // 选中的卡 id
  catEdit: null,        // 正在改名的分类
  catOpen: false,       // 分类管理展开
  /* 下面这些是「面板内确认/输入」的状态。
     ⚠️ 一律不用 window.prompt / confirm（2026-11-03 实测）：原生对话框会**卡住整个页面**，
     自动化点不进去、只能刷新；而且和这套深色界面完全不搭。改成面板里自己画。 */
  newOpen: false,       // 「＋ 新建卡」的输入行展开着
  newCatOpen: false,    // 「＋ 新建分类」的输入行展开着
  catNewFor: null,      // 选中条的"分类 ▾ 新建分类…"正在填名字
  catDelAsk: null,      // 分类删除的两步确认（第一次点=问，第二次点=删）
  resetAsk: null,       // 还原原厂的两步确认
  replAsk: null,        // 「用当前画布数据替换」的两步确认（2026-11-04）
};

/** 库里的全部卡（含已删的 —— 回收站要能看到） */
function cards() {
  const out = [];
  if (L.lib === "camera") {
    CAM_PRESETS.forEach((p, i) => {
      const user = !!p.id;
      out.push({
        id: p.id || "c" + i, kind: user ? "user" : "camera", i, obj: p,
        nm: p.n || "未命名", g: p.g || "",
      });
    });
    return out;
  }
  PRESETS.forEach((p, i) => {
    const user = !!p.id;
    out.push({
      id: p.id || "p" + i, kind: user ? "user" : "preset", i, obj: p,
      nm: p.n || "未命名", g: p.g || "",
    });
  });
  GALLERY_POSES.forEach((p, i) => out.push({
    id: libId(p, i), kind: "gallery", i, obj: p, nm: p.n || "未命名", g: p.g || "",
  }));
  return out;
}

const isDel = (x) => !!(DOC.cards[x.id] && DOC.cards[x.id].del);
const isChanged = (x) => {
  const m = DOC.cards[x.id];
  if (m && (m.name || m.g)) return true;
  if (x.kind === "user") return true;
  if (x.kind === "gallery" && x.obj.__ov) return true;
  return false;
};

/** 分类清单 = 内置分类 + 卡上实际出现的分类 + 用户新建的；被隐藏（改名表里映射到空串）的拿掉。
 *  只列内置那一份是不够的：自建卡可能挂在一个新分类上，那样分类条里就没有入口了。 */
function hiddenCats() {
  const set = new Set();
  for (const [k, v] of Object.entries(DOC.cats[L.lib] || {})) if (v === "") set.add(k);
  return set;
}
function catList() {
  const base = L.lib === "camera" ? CAM_CATS : CATS;
  const hide = hiddenCats();
  const out = ["全部"];
  const push = (c) => { if (c && !out.includes(c) && !hide.has(c)) out.push(c); };
  for (const c of base) push(c);
  for (const x of cards()) push(x.g);
  for (const c of DOC.extra[L.lib] || []) push(c);
  return out;
}

/** 详情页的大图：真人原图优先，镜头卡现画一张大的，自建卡给个说明。
 *  注意：这里**永远贴真人原图**，不看是否被替换过 ——
 *  2026-11-03 用户：「替换的是人偶动作，缩略图不要替换」。 */
function bigThumb(x) {
  const isCamCard = x.kind === "camera" || (x.kind === "user" && L.lib === "camera");
  if (isCamCard) {
    return `<canvas class="lm-bigcv" data-lmcv="${x.i}" width="360" height="252"></canvas>`;
  }
  const nm = x.obj.__origN || x.nm;
  const big = x.kind === "gallery" ? REAL_BIG[nm] : PRESET_BIG[nm];
  const img = x.kind === "gallery" ? REAL_THUMB[nm] : PRESET_THUMB[nm];
  if (big) return `<img class="lm-bigimg" src="${REAL_BIG_BASE}${big}" alt="">`;
  if (img) return `<img class="lm-bigimg" src="${REAL_BASE}${img}" alt="">`;
  return `<i class="lm-bignop">这张是自建卡<br>没有原图，姿势看画布</i>`;
}

export function createLibAdmin(ctx) {
  const toast = ctx.toast || (() => {});
  const refresh = ctx.refresh || (() => {});

  function renderHTML() {
    const sel = L.sel ? findCard(L.sel) : null;
    const isCam = L.lib === "camera";
    const libName = isCam ? "镜头库" : "动作库";
    const allCards = cards();

    /* ── 分类管理（改名 / 删除 / 新建）—— 跟"当前是哪张卡"无关，全量列 ── */
    const catRows = catList().filter((c) => c !== "全部").map((c) => {
      const n = allCards.filter((x) => x.g === c && !isDel(x)).length;
      if (L.catEdit === c) {
        return `<div class="lm-catrow"><input class="lm-in" data-lmcatname value="${esc(c)}" maxlength="40">
          <button class="lm-b" data-lmcatok="${esc(c)}">确定</button>
          <button class="lm-b" data-lmcatcx="1">取消</button></div>`;
      }
      return `<div class="lm-catrow"><span class="lm-catn">${esc(c)}</span><span class="lm-catc">${n}</span>
        <button class="lm-b" data-lmcatren="${esc(c)}">改名</button>
        ${L.catDelAsk === c
          ? `<button class="lm-b danger" data-lmcatdel2="${esc(c)}" title="再点一次就真的删除">确定删？</button>`
          : `<button class="lm-b${n ? " off" : ""}" data-lmcatdel="${esc(c)}"
               title="${n ? "这个分类里还有 " + n + " 张卡，先改分类再删" : "删除这个空分类"}">删</button>`}</div>`;
    }).join("") + (L.newCatOpen
      ? `<div class="lm-catrow"><input class="lm-in" data-lmnewcatname maxlength="40" placeholder="新分类的名字">
           <button class="lm-b" data-lmnewcat2="1">建</button>
           <button class="lm-b" data-lmnewcat3="1">取消</button></div>`
      : `<div class="lm-catrow"><button class="lm-b" data-lmcatnew="1" style="width:100%">＋ 新建分类</button></div>`);

    const catBox = `<div class="lm-catbox">
        <button class="lm-fold" data-lmcatopen="1">${L.catOpen ? "▾" : "▸"} 分类管理（${catList().length - 1}）</button>
        ${L.catOpen ? `<div class="lm-catlist">${catRows || '<div class="lm-empty">还没有分类。</div>'}</div>` : ""}
      </div>`;

    /* ── 「额外再加一张」的入口：把画布当前这份另存成新卡 ── */
    const newRow = L.newOpen
      ? `<div class="lm-newrow">
           <input class="lm-in" data-lmnewname maxlength="60"
             placeholder="${isCam ? "新镜头的名字" : "新动作的名字"}"
             value="${esc(ctx.canvasName ? ctx.canvasName() : "")}">
           <button class="lm-b" data-lmnewok="1">存进${libName}</button>
           <button class="lm-b" data-lmnewcx="1">取消</button>
         </div>`
      : `<button class="lm-new" data-lmnew="1">${isCam ? "＋ 把当前机位加为新镜头" : "＋ 把当前动作加为新卡"}</button>`;

    /* 一张卡都没点过：引导去下面点，不在这儿再摆一整套库 */
    if (!sel) {
      return `<div class="lm-wrap">
        <div class="lm-hero-empty">
          <b>还没选素材</b>
          <p>先在下面「${libName}」里点一张卡，这里就会显示它的<em>名字</em>、<em>所在分类</em>和<em>放大图</em>，
             再决定要不要用画布上刚校准好的样子把它替换掉。</p>
        </div>
        ${newRow}
        ${catBox}
      </div>`;
    }

    const del = isDel(sel);
    const isUser = sel.kind === "user";

    const pathRow = `<div class="lm-path">${libName} <span>›</span> ${esc(sel.g || "未分类")}</div>`;

    /* 「未分类」要显式摆一项：没分类的卡（手写预设大多如此）如果只列有名分类，
       浏览器会默认显示第一项「站姿」，看着像这张卡属于站姿，是错的。 */
    const catOpts = `<option value=""${sel.g ? "" : " selected"}>未分类</option>`
      + catList().filter((c) => c !== "全部")
        .map((c) => `<option value="${esc(c)}"${c === sel.g ? " selected" : ""}>${esc(c)}</option>`)
        .join("");

    /* 名称 + 分类 **同一行、都直接改**（2026-11-04 用户任务书）：
       名称是输入框（回车 / 点到别处就存），分类是下拉（选中就换）。
       不再有「✎ 改名」按钮，也没有单独的编辑行 —— 少了两次点击。 */
    const nameRow = `<div class="lm-namerow">
        <input class="lm-in lm-namein" data-lmnamein value="${esc(sel.nm)}" maxlength="60"
               placeholder="素材名称" title="直接点这里改名字，回车或点到别处就保存">
        <select class="lm-sel lm-catsel" data-lmcat title="直接选，选中就换分类">${catOpts}<option value="__new">＋ 新建分类…</option></select>
      </div>`;

    /* 徽章：内容替换有两条通道 —— 图库卡走 gallery_overrides（__ov），
       手写预设 / 镜头卡走 library.json 的 data 段。两条都要认，否则
       替换完镜头卡界面一声不吭，用户以为没成功。 */
    const meta = DOC.cards[sel.id] || {};
    const isRepl = !!meta.data || (sel.kind === "gallery" && !!sel.obj.__ov);
    const tags = [
      isUser ? `<i class="lm-tag me">自建</i>` : "",
      isRepl ? `<i class="lm-tag chg">内容已替换</i>` : "",
      !isUser && (meta.name || meta.g) ? `<i class="lm-tag chg">已改名/已换分类</i>` : "",
      del ? `<i class="lm-tag del">已删除</i>` : "",
    ].join("");

    /* 替换确认文案按库区分（2026-11-04 用户任务书四）：两句话必须说清"换什么、不换什么"，
       否则用户从镜头库点下去，会以为动作也被一起换了。 */
    const replText = isCam
      ? "即将使用当前画布的镜头、机位及人偶位置替换该镜头素材。原有动作数据不会改变，原始参考图、缩略图、名称及分类不会改变。"
      : "即将使用当前画布的完整场景数据替换该动作素材，包括动作、人偶位置、镜头和机位。原始参考图、缩略图、名称及分类不会改变。";
    const replTip = isCam
      ? "只换镜头 / 机位 / 人偶位置，原有动作不动"
      : "整套换：动作 + 人偶位置 + 镜头 + 机位";

    return `<div class="lm-wrap">
      <div class="lm-hero">
        <div class="lm-hero-img">${bigThumb(sel)}</div>
      </div>

      <div class="lm-mainact" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px">
        <button class="lm-bigact" style="flex:1;min-width:120px;margin:0;padding:7px 10px" data-lmrepl="1" title="${esc(replTip)}">替换素材</button>
        ${isUser
          ? ""
          : (L.resetAsk === sel.id
            ? `<button class="lm-mini-b danger" style="padding:6px 10px" data-lmreset2="1">确认还原</button>`
            : `<button class="lm-mini-b" style="padding:6px 10px" data-lmreset="1" title="退回原厂">还原</button>`)}
        <button class="lm-mini-b${del ? "" : " danger"}" style="padding:6px 10px" data-lmdel1="1">${del ? "恢复" : "删除"}</button>
      </div>

      ${L.catNewFor === sel.id
        ? `<div class="lm-editrow"><input class="lm-in" data-lmnewcat maxlength="40" placeholder="新分类的名字">
             <button class="lm-b" data-lmnewcatok="1">确定</button>
             <button class="lm-b" data-lmnewcatcx="1">取消</button></div>`
        : ""}

      ${newRow}
      ${catBox}
    </div>`;
  }

  function bind(pane) {
    const $1 = (s) => pane.querySelector(s);
    const on = (s, fn) => { const el = $1(s); if (el) el.onclick = fn; };

    pane.querySelectorAll("[data-lmlib]").forEach((el) => {
      el.onclick = () => {
        L.lib = el.dataset.lmlib;
        L.cat = "全部"; L.sel = null; L.onlyDel = false;
        render();
      };
    });

    /* 搜索：每次输入都重建整块会丢焦点，所以只改状态 + 局部重绘网格 */
    const q = $1("[data-lmq]");
    if (q) {
      q.oninput = () => {
        L.q = q.value;
        const pos = q.selectionStart;
        render();
        const pe = paneEl();
        const nq = pe ? pe.querySelector("[data-lmq]") : null;
        if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) { /* 忽略 */ } }
      };
    }
    on("[data-lmchg]", () => { L.onlyChg = !L.onlyChg; render(); });
    on("[data-lmdel2]", () => { L.onlyDel = !L.onlyDel; L.cat = "全部"; L.sel = null; render(); });
    on("[data-lmcatopen]", () => {
      L.catOpen = !L.catOpen;
      render();
      /* 分类管理在网格下面，展开后先把它推进视野，否则用户点了没反应。 */
      if (L.catOpen) {
        const pe = paneEl();
        const box = pe && pe.querySelector(".lm-catbox");
        if (box) box.scrollIntoView({ block: "end" });
      }
    });
    /* 新建卡：先展开输入行，不再用 window.prompt（原生对话框会卡住整页） */
    on("[data-lmnew]", () => { L.newOpen = true; render(); focusInput("[data-lmnewname]"); });
    on("[data-lmnewok]", () => newCard());
    on("[data-lmnewcx]", () => { L.newOpen = false; render(); });

    pane.querySelectorAll("[data-lmcatf]").forEach((el) => {
      el.onclick = () => { L.cat = el.dataset.lmcatf; L.sel = null; render(); };
    });

    /* 卡片：单击选中，双击载入 */
    pane.querySelectorAll("[data-lmid]").forEach((el) => {
      const id = el.dataset.lmid;
      let t = 0;
      el.onclick = () => {
        clearTimeout(t);
        t = setTimeout(() => {
          L.sel = id; render();
          /* 选中后操作条在网格**下面**，面板一屏放不下时它就在屏幕外 ——
             滚进来，否则用户会以为"点了没反应"。 */
          const bar = paneEl() && paneEl().querySelector(".lm-selbar");
          if (bar) bar.scrollIntoView({ block: "nearest" });
        }, 180);
      };
      el.ondblclick = () => {
        clearTimeout(t);
        L.sel = id;
        loadIntoCanvas(id);
      };
    });

    /* 选中条：名称直接改、分类直接选（2026-11-04 用户任务书） */
    const nm = $1("[data-lmnamein]");
    if (nm) {
      nm.onchange = () => saveName();          // 值变了才触发（失焦或回车后）
      nm.onkeydown = (e) => {
        if (e.key === "Enter") { e.preventDefault(); nm.blur(); }
        if (e.key === "Escape") {
          const f = selCard();
          nm.value = f ? f.nm : "";
          nm.blur();
        }
      };
    }
    const cs = $1("[data-lmcat]");
    if (cs) cs.onchange = () => setCat(cs.value);
    on("[data-lmnewcatok]", () => newCatThenMove());
    on("[data-lmnewcatcx]", () => { L.catNewFor = null; render(); });

    /* 替换：直接执行，去掉二次确认（2026-11-04 用户要求） */
    on("[data-lmrepl]", () => replaceSel());
    /* 还原原厂：同样是两步确认，都在面板里点 */
    on("[data-lmreset]", () => { L.resetAsk = L.sel; L.replAsk = null; render(); });
    on("[data-lmreset2]", () => resetSel());
    on("[data-lmdel1]", () => toggleDel());

    /* 分类管理 */
    pane.querySelectorAll("[data-lmcatren]").forEach((el) => {
      el.onclick = () => { L.catEdit = el.dataset.lmcatren; render(); focusInput("[data-lmcatname]"); };
    });
    pane.querySelectorAll("[data-lmcatok]").forEach((el) => {
      el.onclick = () => renameCat(el.dataset.lmcatok);
    });
    on("[data-lmcatcx]", () => { L.catEdit = null; render(); });
    const cn = $1("[data-lmcatname]");
    if (cn) cn.onkeydown = (e) => { if (e.key === "Enter") renameCat(L.catEdit); if (e.key === "Escape") { L.catEdit = null; render(); } };
    /* 分类删除：第一次点变「确定删？」，第二次才真删 */
    pane.querySelectorAll("[data-lmcatdel]").forEach((el) => {
      el.onclick = () => { L.catDelAsk = el.dataset.lmcatdel; render(); };
    });
    pane.querySelectorAll("[data-lmcatdel2]").forEach((el) => {
      el.onclick = () => delCat(el.dataset.lmcatdel2);
    });
    on("[data-lmcatnew]", () => { L.newCatOpen = true; render(); focusInput("[data-lmnewcatname]"); });
    on("[data-lmnewcat2]", () => newCatOnly());
    on("[data-lmnewcat3]", () => { L.newCatOpen = false; render(); });

    /* 镜头卡的预览小图 */
    if (ctx.drawCam) {
      pane.querySelectorAll("[data-lmcv]").forEach((cv) => {
        const i = +cv.dataset.lmcv;
        ctx.drawCam(cv, i, CAM_PRESETS[i]);
      });
    }

    function focusInput(sel) {
      const el = $1(sel);
      if (el) { el.focus(); try { el.select(); } catch (e) { /* 忽略 */ } }
    }
  }

  /* ⚠️ 面板在 Shadow DOM 里，document.querySelector 找不到 —— 必须由 app 递进来，
     不能用全局选择器（踩过一次，表现为点了动作完全没反应）。 */
  function paneEl() { return (ctx.getPane && ctx.getPane()) || null; }

  function focusInputRoot(sel) {
    const pane = paneEl();
    const el = pane ? pane.querySelector(sel) : null;
    if (el) { el.focus(); try { el.select(); } catch (e) { /* 忽略 */ } }
  }

  /* 库管理页显示哪张卡 = 用户最后从底部库里点的那张（app 记在 S.libCur）。
     点别的卡、拖关节都不改变它 —— 拖关节正是为了"校准后替换它"。 */
  function syncCur() {
    const id = (ctx.currentLibId && ctx.currentLibId()) || "";
    if (!id) return;
    const f = findCard(id);
    if (!f) return;
    L.lib = (f.kind === "camera" || (f.kind === "user" && f.lib === "camera")) ? "camera" : "action";
    if (L.sel !== id) {
      L.sel = id;
      L.resetAsk = null;
      L.catNewFor = null;
    }
  }

  function render() {
    syncCur();
    const pane = paneEl();
    if (!pane) return;
    pane.innerHTML = renderHTML();
    bind(pane);
  }

  /* ── 操作 ── */

  function selCard() { return L.sel ? findCard(L.sel) : null; }

  async function saveName() {
    const f = selCard();
    const pe = paneEl();
    const inp = pe ? pe.querySelector("[data-lmnamein]") : null;
    if (!f || !inp) return;
    const v = inp.value.trim();
    if (!v) { inp.value = f.nm; return toast("名字不能为空", "warn", 2200); }
    if (v === f.nm) return;
    try {
      await post({ op: "card", id: L.sel, patch: { name: v } });
      applyLibraryMeta();
      refresh();
      toast("已改名为「" + v + "」", "ok", 2400);
    } catch (e) {
      inp.value = f.nm;
      toast("改名失败：" + (e.message || e), "err", 4200);
    }
  }

  /** 选中条的「分类 ▾ → ＋ 新建分类…」：先填名字，再一次性建分类 + 把这张卡移过去 */
  async function newCatThenMove() {
    const f = selCard();
    const pe = paneEl();
    const inp = pe ? pe.querySelector("[data-lmnewcat]") : null;
    const nm = inp ? inp.value.trim() : "";
    if (!f) return;
    if (!nm) return toast("分类名不能为空", "warn", 2200);
    try {
      await post({ op: "catNew", lib: L.lib, name: nm });
      await post({ op: "card", id: L.sel, patch: { g: nm } });
      applyLibraryMeta();
      L.catNewFor = null;
      refresh();
      toast("已移到新分类「" + nm + "」", "ok", 2600);
    } catch (e) {
      toast("新建分类失败：" + (e.message || e), "err", 4200);
    }
  }

  /** 分类管理里的「＋ 新建分类」：只建分类，不移动卡片 */
  async function newCatOnly() {
    const pe = paneEl();
    const inp = pe ? pe.querySelector("[data-lmnewcatname]") : null;
    const nm = inp ? inp.value.trim() : "";
    if (!nm) return toast("分类名不能为空", "warn", 2200);
    try {
      await post({ op: "catNew", lib: L.lib, name: nm });
      applyLibraryMeta();
      L.newCatOpen = false;
      refresh();
      toast("已新建分类：" + nm, "ok", 2400);
    } catch (e) {
      toast("新建分类失败：" + (e.message || e), "err", 4200);
    }
  }

  async function setCat(v) {
    const f = selCard();
    if (!f) return;
    if (v === "__new") {
      L.catNewFor = L.sel;
      render();
      focusInputRoot("[data-lmnewcat]");
      return;
    }
    try {
      await post({ op: "card", id: L.sel, patch: { g: v } });
      applyLibraryMeta();
      refresh();
      toast("已改分类：「" + (v || "未分类") + "」", "ok", 2200);
    } catch (e) {
      toast("改分类失败：" + (e.message || e), "err", 4200);
    }
  }

  async function toggleDel() {
    const f = selCard();
    if (!f) return;
    const del = !isDel({ id: L.sel });
    try {
      await post({ op: "card", id: L.sel, patch: { del } });
      applyLibraryMeta();
      refresh();
      toast(del ? "已删除（在「回收站」里可还原）" : "已从回收站还原", "ok", 2800);
    } catch (e) {
      toast("操作失败：" + (e.message || e), "err", 4200);
    }
  }

  async function resetSel() {
    const f = selCard();
    if (!f) return;
    L.resetAsk = null;
    if (f.kind === "user") return toast("自建卡没有原厂可言，直接删除即可", "warn", 3000);
    try {
      await post({ op: "reset", id: L.sel, gal: f.kind === "gallery" });
      /* 动作覆盖那份文件也要在内存里退回去 —— 后端只负责删文件里的条目 */
      if (f.kind === "gallery" && ctx.restoreOverride) ctx.restoreOverride(f.i);
      applyLibraryMeta();
      if (ctx.thumbDirty) ctx.thumbDirty(f);
      if (ctx.reloadIfLoaded) ctx.reloadIfLoaded(f);
      refresh();
      /* 名字要在 applyLibraryMeta 之后读 —— 那一步才把它退回原厂，
         f.nm 是 findCard 那一刻的字符串快照，还停在改名后的值上。 */
      toast("已还原原厂：「" + (f.obj.n || f.nm) + "」", "ok", 2800);
    } catch (e) {
      toast("还原失败：" + (e.message || e), "err", 4200);
    }
  }

  /** 原卡身上的「动作骨架」字段 —— 镜头库替换时必须原样带回去。
   *  骨架和人偶摆放是两个独立字段：这里只挑骨架，一根手指都不碰。 */
  function poseFieldsOf(f) {
    const src = (DOC.cards[f.id] && DOC.cards[f.id].data) || f.obj || {};
    const out = {};
    for (const k of ["p", "hand", "limbs", "height", "girth", "drop"]) {
      if (src[k] !== undefined) out[k] = JSON.parse(JSON.stringify(src[k]));
    }
    return out;
  }

  /* ══════════ 用当前画布数据替换此素材（2026-11-04 用户任务书）══════════
   *
   * 按**从哪个库进来**决定替换范围 —— 这是这版最关键的分叉：
   *   动作库：完整场景快照 = 动作骨架 + 人偶摆放 + 镜头 + 机位
   *   镜头库：镜头 + 机位 + 人偶摆放，**动作骨架原样保留**
   * 两条路都不碰：原始参考图、缩略图、名称、分类、卡 id。
   *
   * 数据安全（任务书 五）：先查完整性→缺就中止；后端写失败不动内存（天然回滚）；
   * 镜头库写完再把骨架读回来比一遍，变了就报错——宁可报警也不让动作被悄悄改掉。 */
  async function replaceSel() {
    const f = selCard();
    if (!f) return;
    L.replAsk = null;
    const isCam = L.lib === "camera";

    /* ① 完整性检查：缺必要数据就停，绝不静默写半份进去 */
    const raw = isCam
      ? (ctx.canvasCamScene ? ctx.canvasCamScene() : ctx.canvasCam())
      : ctx.canvasPose();
    if (!raw) { render(); return toast("画布上还没有人物，替换中止（什么都没改）", "warn", 3200); }
    if (isCam) {
      if (!Number.isFinite(raw.az) || !Number.isFinite(raw.dist) || !Number.isFinite(raw.fov)) {
        render();
        return toast("当前镜头数据不完整（缺角度 / 距离 / 视野），替换中止（什么都没改）", "err", 4400);
      }
    } else if (!raw.p || typeof raw.p !== "object" || !Object.keys(raw.p).length) {
      render();
      return toast("当前画布没有可用的动作骨架，替换中止（什么都没改）", "err", 4400);
    }

    /* ② 镜头库：把原卡的骨架字段原样补回 payload（不是"不写"，是"明确写回原值"，
       这样即使别的代码顺手清空了也不会跟着丢） */
    const keepPose = isCam ? poseFieldsOf(f) : {};
    const item = isCam ? { ...raw, ...keepPose } : raw;
    const poseBefore = isCam ? JSON.stringify(keepPose) : "";

    let ok = false, err = "";
    try {
      if (f.kind === "user") {
        /* 自建卡：内容就在库里，直接原地更新（id 不变） */
        await post({ op: "customAdd", lib: L.lib, item: { ...item, id: f.obj.id, n: f.obj.n, g: f.obj.g } });
      } else if (f.kind === "camera" || f.kind === "preset") {
        /* 原装预设没有"内容覆盖表"，内容存进 library.json 这张卡的 data 段，
           和元数据同生共死：还原原厂一次清干净。 */
        await post({ op: "setData", id: L.sel, item });
      } else {
        const r = await fetch("/buchi_director/gallery_override", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: L.sel, item: { ...item, src: "replace" } }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error((j && j.error) || ("HTTP " + r.status));
      }
      ok = true;
    } catch (e) {
      err = e.message || String(e);
    }
    if (!ok) {
      render();
      return toast("替换没存上：" + err + "（原数据未改动）", "err", 5200);
    }

    /* 内存同步：图库卡要重新合并一次覆盖，否则底部卡片还是旧的；预设卡走 data 段 */
    if (f.kind === "gallery" && ctx.applyOverride) ctx.applyOverride(f.i, { ...item, src: "replace" });
    applyLibraryMeta();

    /* ③ 镜头库替换后验证动作确实没变（任务书 五-4） */
    if (isCam && JSON.stringify(poseFieldsOf(f)) !== poseBefore) {
      toast("⚠ 动作数据在替换过程中被改动了，这次结果不可信 —— 请点「还原原厂」后重试", "err", 6500);
    }

    if (ctx.thumbDirty) ctx.thumbDirty(f);
    if (ctx.reloadIfLoaded) ctx.reloadIfLoaded(f);
    refresh();
    toast(isCam
      ? "已替换「" + (f.obj.n || f.nm) + "」的镜头、机位与人偶位置（动作未动）"
      : "已替换「" + (f.obj.n || f.nm) + "」的完整场景（动作 + 人偶位置 + 镜头 + 机位）", "ok", 3400);
  }

  async function renameCat(from) {
    const pe = paneEl();
    const inp = pe ? pe.querySelector("[data-lmcatname]") : null;
    const to = inp ? inp.value.trim() : "";
    if (!to) return toast("分类名不能为空", "warn", 2200);
    if (to === from) { L.catEdit = null; render(); return; }
    try {
      await post({ op: "catRename", lib: L.lib, from, to });
      applyLibraryMeta();
      if (L.cat === from) L.cat = to;
      L.catEdit = null;
      refresh();
      toast("分类已改名：" + from + " → " + to, "ok", 2600);
    } catch (e) {
      toast("改名失败：" + (e.message || e), "err", 4200);
    }
  }

  async function delCat(name) {
    L.catDelAsk = null;
    const n = cards().filter((x) => x.g === name && !isDel(x)).length;
    if (n) return toast("「" + name + "」里还有 " + n + " 张卡，先把它们改到别的分类再删", "warn", 3800);
    try {
      await post({ op: "catDel", lib: L.lib, name });
      applyLibraryMeta();
      if (L.cat === name) L.cat = "全部";
      refresh();
      toast("已删除分类：" + name, "ok", 2400);
    } catch (e) {
      toast("删除失败：" + (e.message || e), "err", 4200);
    }
  }

  async function newCard() {
    const isCam = L.lib === "camera";
    const item = isCam ? ctx.canvasCam() : ctx.canvasPose();
    if (!item) return toast("画布上还没有人物", "warn", 2600);
    const pe = paneEl();
    const inp = pe ? pe.querySelector("[data-lmnewname]") : null;
    const nm = inp ? inp.value.trim() : "";
    if (!nm) return toast("先给这张卡起个名字", "warn", 2400);
    try {
      const j = await post({ op: "customAdd", lib: L.lib, item: { ...item, n: nm.trim(), g: L.cat === "全部" ? "自定义" : L.cat } });
      const id = (j && j.id) || "";
      /* 新建的卡要立刻进数组，否则库里看不到它（启动时那一次 push 只跑一遍） */
      const it = (DOC.custom[L.lib] || []).find((x) => x.id === id);
      if (it) {
        if (L.lib === "camera") { CAM_PRESETS.push(it); }
        else { PRESETS.push(it); if (ctx.addActionIndex) ctx.addActionIndex(it); }
      }
      applyLibraryMeta();
      /* 先把"当前卡"改指到新建的这张，再 render —— 顺序反了会被 syncCur 拉回旧卡 */
      if (id && ctx.setLibCur) ctx.setLibCur(id);
      L.sel = id || null;
      L.onlyDel = false;
      L.newOpen = false;
      if (ctx.thumbDirty) ctx.thumbDirty({ kind: "user", i: PRESETS.length - 1 });
      refresh();
      toast("已存进" + (isCam ? "镜头库" : "动作库") + "：「" + nm + "」", "ok", 3000);
    } catch (e) {
      toast("存卡失败：" + (e.message || e), "err", 4200);
    }
  }

  function loadIntoCanvas(id) {
    const f = findCard(id);
    if (!f) return;
    if (ctx.loadCard) ctx.loadCard(f);
  }

  /* 供外面用：切到库管理时默认落在哪个库 */
  function open(lib) {
    if (lib && lib !== L.lib) { L.lib = lib; L.cat = "全部"; L.sel = null; }
    render();
  }

  return { render, bind, open, state: L, renderHTML };
}
