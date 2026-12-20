// views/detail.js —— 模型 / LoRA 详情（封面 + 作者介绍 + 详细信息）
// 两种挂载方式共用同一套渲染：
//   renderItemDetail(host, opts)  嵌入容器（右侧对比栏 / 任意 DOM），单列纵向铺满
//   openItemDetail(opts)          居中大弹窗，双列（左图右信息）
// 数据源：GET /buchi_mgr/{loras|models}/detail?rel=...
// 只读；编辑仍走各视图自己的保存接口。
import { el, div, btn, toast } from "../ui-kit.js";

const SRC_TEXT = {
  sidecar: "本地 C 站元数据",
  modelspec: "文件头元数据",
  auto: "自动推断",
};

const CSS = `
.buchi-dt-mask{position:fixed;inset:0;z-index:2300;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:16px;}
.buchi-dt-box{width:min(980px,94vw);height:min(700px,90vh);display:flex;flex-direction:column;background:#14171e;border:1px solid #2c313d;border-radius:14px;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.7);color:#e5e7eb;font-size:13px;}
.buchi-dt-head{display:flex;align-items:flex-start;gap:10px;padding:13px 16px;border-bottom:1px solid #232833;background:#171b23;flex:0 0 auto;}
.buchi-dt-title{flex:1 1 auto;min-width:0;}
.buchi-dt-title b{display:block;font-size:14.5px;font-weight:650;line-height:1.35;word-break:break-word;user-select:text;}
.buchi-dt-title span{display:block;font-size:11.5px;color:#8b93a7;margin-top:3px;word-break:break-all;user-select:text;}
.buchi-dt-x{flex:0 0 auto;width:28px;height:28px;border-radius:8px;border:1px solid #2c313d;background:#1c212b;color:#cbd5e1;font-size:15px;line-height:1;cursor:pointer;padding:0;}
.buchi-dt-body{flex:1 1 auto;display:flex;min-height:0;}
.buchi-dt-left{flex:0 0 40%;max-width:420px;min-width:240px;background:#0b0d12;border-right:1px solid #232833;padding:12px;display:flex;flex-direction:column;gap:10px;min-height:0;}
.buchi-dt-imgwrap{flex:1 1 auto;display:flex;align-items:center;justify-content:center;overflow:hidden;border-radius:10px;background:linear-gradient(135deg,#181c26,#0e1116);min-height:0;}
.buchi-dt-imgwrap img{max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in;display:block;}
.buchi-dt-ph{color:#5c6478;font-size:12.5px;text-align:center;padding:18px;line-height:1.6;}
.buchi-dt-right{flex:1 1 auto;min-width:0;overflow:auto;padding:14px 16px 18px;display:flex;flex-direction:column;gap:14px;}
.buchi-dt-badges{display:flex;flex-wrap:wrap;gap:6px;}
.buchi-dt-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:#1e242f;border:1px solid #2c313d;color:#9aa3b5;white-space:nowrap;}
.buchi-dt-badge.a{background:rgba(90,160,255,.13);border-color:rgba(90,160,255,.4);color:#8ab4ff;}
.buchi-dt-badge.g{background:rgba(80,200,140,.13);border-color:rgba(80,200,140,.38);color:#6fd39b;}
.buchi-dt-badge.r{background:rgba(255,110,110,.13);border-color:rgba(255,110,110,.38);color:#ff8f8f;}
.buchi-dt-sum{font-size:15px;line-height:1.65;color:#dfe4ee;user-select:text;white-space:pre-wrap;word-break:break-word;}
.buchi-dt-sum-wrap{position:relative;border-radius:8px;padding:6px 8px;margin:-4px -8px;border:1px solid transparent;transition:background .15s,border-color .15s;cursor:text;}
.buchi-dt-sum-wrap:hover{background:rgba(255,255,255,.04);border-color:rgba(129,140,248,.35);}
.buchi-dt-sum-wrap .buchi-dt-sum-hint{display:inline-block;margin-left:8px;font-size:12px;color:#7d8698;opacity:.75;user-select:none;}
.buchi-dt-sum-wrap:hover .buchi-dt-sum-hint{color:#9fc2ff;opacity:1;}
.buchi-dt-sum-empty{color:#6f788c;font-style:italic;}
.buchi-dt-sum-editor{display:flex;flex-direction:column;gap:8px;background:#10131b;border:1px solid rgba(129,140,248,.55);border-radius:8px;padding:8px;}
.buchi-dt-sum-editor textarea{width:100%;box-sizing:border-box;min-height:68px;max-height:220px;resize:vertical;background:#0b0e14;color:#eef2ff;border:1px solid #2c3446;border-radius:6px;padding:8px 10px;font-family:inherit;font-size:inherit;line-height:1.6;outline:none;}
.buchi-dt-sum-editor textarea:focus{border-color:#818cf8;}
.buchi-dt-sum-actions{display:flex;align-items:center;gap:8px;justify-content:flex-end;}
.buchi-dt-sum-actions .tip{flex:1 1 auto;font-size:12px;color:#7d8698;}
.buchi-dt-note-card{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(251,191,36,0.06);border:1px solid rgba(251,191,36,0.45);}
.buchi-dt-note-title{display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:700;color:#fbbf24;}
.buchi-dt-note-status{font-size:11.5px;font-weight:400;color:#94a3b8;}
.buchi-dt-note-card textarea{width:100%;box-sizing:border-box;min-height:64px;max-height:200px;resize:vertical;background:#0b0e14;color:#f1f5f9;border:1px solid rgba(251,191,36,0.28);border-radius:7px;padding:8px 10px;font-family:inherit;font-size:13.5px;line-height:1.55;outline:none;transition:border-color .15s;}
.buchi-dt-note-card textarea:focus{border-color:#fbbf24;}
.buchi-dt-float-win .buchi-dt-note-title{font-size:15px;}
.buchi-dt-float-win .buchi-dt-note-card textarea{font-size:15px;min-height:72px;}
.buchi-dt-sec{display:flex;flex-direction:column;gap:7px;}
.buchi-dt-sec>h4{margin:0;font-size:12px;font-weight:600;color:#8b93a7;letter-spacing:.3px;display:flex;align-items:center;gap:6px;}
.buchi-dt-sec>h4 .src{font-weight:400;color:#5f6779;font-size:11px;}
.buchi-dt-text{font-size:12.8px;line-height:1.7;color:#cfd6e4;white-space:pre-wrap;word-break:break-word;user-select:text;max-height:220px;overflow:auto;padding-right:4px;}
.buchi-dt-trig{display:flex;flex-wrap:wrap;gap:6px;}
.buchi-dt-trig button{font-family:inherit;font-size:12px;padding:3px 9px;border-radius:7px;border:1px solid #313848;background:#1a1f29;color:#c7d2e2;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.buchi-dt-trig button:hover{border-color:#4a5670;color:#fff;}
.buchi-dt-trig button.m{background:rgba(90,160,255,.12);border-color:rgba(90,160,255,.4);color:#9fc2ff;}
.buchi-dt-kv{display:flex;gap:10px;font-size:12.3px;line-height:1.6;padding:3px 0;border-bottom:1px dashed rgba(255,255,255,.05);}
.buchi-dt-kv>span{flex:0 0 92px;color:#7d8698;user-select:text;}
.buchi-dt-kv>b{flex:1 1 auto;font-weight:400;color:#dbe2ee;word-break:break-all;user-select:text;}
.buchi-dt-kv>b.mono{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;}
.buchi-dt-foot{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid #232833;background:#171b23;flex-wrap:wrap;}
.buchi-dt-foot .sp{flex:1 1 auto;}
.buchi-dt-zoom{position:fixed;inset:0;z-index:2400;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;cursor:zoom-out;}
.buchi-dt-zoom img{max-width:96vw;max-height:94vh;object-fit:contain;}

/* 嵌入侧栏：纵向铺满（图在上，信息在下），不留外框(外框由 slot 提供) */
.buchi-dt-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:#e5e7eb;font-size:13px;background:#14171e;}
.buchi-dt-panel .buchi-dt-head{padding:9px 11px;gap:8px;}
.buchi-dt-panel .buchi-dt-title b{font-size:13.5px;-webkit-line-clamp:2;display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;}
.buchi-dt-panel .buchi-dt-title span{font-size:10.5px;margin-top:2px;}
.buchi-dt-panel .buchi-dt-x{width:24px;height:24px;font-size:13px;}
.buchi-dt-panel .buchi-dt-body{flex-direction:column;overflow:hidden;}
.buchi-dt-panel .buchi-dt-left{flex:0 0 40%;max-width:none;min-width:0;height:40%;border-right:none;border-bottom:1px solid #232833;padding:8px;}
.buchi-dt-panel .buchi-dt-imgwrap{border-radius:8px;}
.buchi-dt-panel .buchi-dt-right{flex:1 1 auto;padding:10px 12px 14px;gap:11px;overflow:auto;}
.buchi-dt-panel .buchi-dt-sum{font-size:12.8px;line-height:1.6;}
.buchi-dt-panel .buchi-dt-text{max-height:180px;font-size:12.3px;}
.buchi-dt-panel .buchi-dt-kv>span{flex:0 0 76px;font-size:11.5px;}
.buchi-dt-panel .buchi-dt-kv>b{font-size:11.8px;}
.buchi-dt-panel .buchi-dt-foot{padding:7px 10px;gap:6px;}
.buchi-dt-panel .buchi-dt-foot .buchi-bf-btn{height:24px;font-size:11.5px;padding:0 9px;}

/* 右侧悬浮单窗 / 最多双窗平铺对比（紧贴左半边主面板右侧，2 窗正好占满整个右半边） */
.buchi-dt-float-host{position:fixed;z-index:1205;display:flex;gap:10px;pointer-events:none;box-sizing:border-box;padding-right:10px;}
.buchi-dt-float-win{pointer-events:auto;flex:0 0 calc((100% - 10px) / 2);width:calc((100% - 10px) / 2);max-width:calc((100% - 10px) / 2);height:100%;min-width:0;display:flex;flex-direction:column;background:#13161f;border:1px solid rgba(255,255,255,0.14);border-radius:12px;box-shadow:0 12px 36px rgba(0,0,0,0.6);overflow:hidden;animation:buchiDtSlideIn 160ms cubic-bezier(.16,1,.3,1);}
.buchi-dt-float-win.a{border-color:rgba(129,140,248,0.45);}
.buchi-dt-float-win.b{border-color:rgba(52,211,153,0.45);}
.buchi-dt-float-win .buchi-dt-panel{background:#13161f;font-size:16.5px;}
.buchi-dt-float-win .buchi-dt-head{padding:13px 16px;background:#171b26;border-bottom:1px solid rgba(255,255,255,0.08);}
.buchi-dt-float-win .buchi-dt-title b{font-size:18.5px;font-weight:700;line-height:1.35;}
.buchi-dt-float-win .buchi-dt-title span{font-size:13.5px;margin-top:4px;}
.buchi-dt-float-win .buchi-dt-x{width:30px;height:30px;font-size:16px;}
.buchi-dt-float-win .buchi-dt-left{flex:0 0 42%;height:42%;padding:12px;background:#0d1017;}
.buchi-dt-float-win .buchi-dt-right{padding:14px 18px 20px;gap:15px;}
.buchi-dt-float-win .buchi-dt-badge{font-size:14.5px;padding:3px 11px;}
.buchi-dt-float-win .buchi-dt-sec>h4{font-size:16.5px;}
.buchi-dt-float-win .buchi-dt-sec>h4 .src{font-size:13px;}
.buchi-dt-float-win .buchi-dt-sum{font-size:17.5px;line-height:1.65;}
.buchi-dt-float-win .buchi-dt-sum-editor textarea{font-size:16.5px;}
.buchi-dt-float-win .buchi-dt-text{font-size:16.5px;line-height:1.7;max-height:280px;}
.buchi-dt-float-win .buchi-dt-trig button{font-size:15px;padding:5px 12px;}
.buchi-dt-float-win .buchi-dt-kv{font-size:16px;padding:6px 0;}
.buchi-dt-float-win .buchi-dt-kv>span{flex:0 0 116px;font-size:15.5px;}
.buchi-dt-float-win .buchi-dt-kv>b{font-size:16px;}
.buchi-dt-float-win .buchi-dt-kv>b.mono{font-size:14.5px;}
.buchi-dt-float-win .buchi-dt-foot{padding:10px 14px;gap:8px;}
.buchi-dt-float-win .buchi-dt-foot .buchi-bf-btn{height:34px;font-size:15px;padding:0 14px;}
@keyframes buchiDtSlideIn{from{opacity:0;transform:translateX(-8px);}to{opacity:1;transform:translateX(0);}}
`;

function ensureCss() {
  if (document.getElementById("buchi-dt-css")) return;
  const s = document.createElement("style");
  s.id = "buchi-dt-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

function kv(label, value, opts = {}) {
  const row = div("buchi-dt-kv");
  const k = el("span", "", label);
  const v = el("b", opts.mono ? "mono" : "", value || "—");
  row.append(k, v);
  if (opts.copy && value) {
    row.style.cursor = "pointer";
    row.title = "点击复制";
    row.addEventListener("click", () => {
      navigator.clipboard?.writeText(String(value)).catch(() => {});
      toast("已复制", "success");
    });
  }
  return row;
}

function linkBtn(label, href) {
  const b = btn("buchi-bf-btn sm", label);
  b.onclick = () => window.open(href, "_blank", "noopener");
  return b;
}

function secTitle(text, srcText) {
  const h = el("h4", "", text);
  if (srcText) {
    const s = el("span", "src", `· ${srcText}`);
    h.appendChild(s);
  }
  return h;
}

function buildCopyText(d) {
  const L = [];
  L.push(`【${d.kind === "lora" ? "LoRA" : "模型"}】${d.name}`);
  L.push(`路径：${d.fullPath}`);
  L.push(`大小：${d.sizeText}    修改：${d.mtime}`);
  if (d.baseModel) L.push(`底模：${d.baseModel}`);
  if (d.strength) L.push(`建议强度：${d.strength.min ?? "?"} ~ ${d.strength.max ?? "?"}`);
  if (d.trigger?.all?.length) L.push(`触发词：${d.trigger.all.join(", ")}`);
  if (d.summary) L.push(`简介：${d.summary}`);
  if (d.description) L.push(`详细介绍：\n${d.description}`);
  if (d.tags?.length) L.push(`标签：${d.tags.join(", ")}`);
  if (d.weightHint) L.push(`建议权重：${d.weightHint}`);
  if (d.usage) L.push(`使用说明：${d.usage}`);
  if (d.recommendedParams) L.push(`推荐参数：${d.recommendedParams}`);
  if (d.notes) L.push(`我的备注：${d.notes}`);
  if (d.civitai?.url) L.push(`C 站：${d.civitai.url}`);
  if (d.sha256) L.push(`SHA256：${d.sha256}`);
  return L.join("\n");
}

function zoom(src) {
  const z = div("buchi-dt-zoom");
  const im = document.createElement("img");
  im.src = src;
  z.appendChild(im);
  z.addEventListener("click", () => z.remove());
  document.body.appendChild(z);
}

/**
 * 把详情渲染进 host。
 * @param {HTMLElement} host
 * @param {{kind:string,id:string,fallback?:object,onEdit?:function,onRemove?:function,inPanel?:boolean,tag?:string}} opts
 * @returns {{root:HTMLElement,reload:function,destroy:function}}
 */
export function renderItemDetail(host, opts = {}) {
  ensureCss();
  const kind = opts.kind === "lora" ? "lora" : "model";
  const id = opts.id;
  const fallback = opts.fallback || {};
  const inPanel = opts.inPanel !== false;   // 默认按侧栏样式渲染

  const root = div(inPanel ? "buchi-dt-panel" : "buchi-dt-box");

  // ---- 头部 ----
  const head = div("buchi-dt-head");
  const titleBox = div("buchi-dt-title");
  const tt = el("b", "", fallback.stem || fallback.name || id);
  titleBox.append(tt);
  if (opts.tag) {
    const tag = el("span", "buchi-bf-insp-tag " + (opts.tag === "A" ? "a" : "b"), opts.tag === "A" ? "主位" : "对比");
    tag.style.cssText = `position:static;display:inline-block;margin-top:4px;font-size:10.5px;font-weight:600;letter-spacing:.3px;padding:1px 7px;border-radius:999px;`
      + (opts.tag === "A"
        ? "background:rgba(90,160,255,.9);color:#0b1220;"
        : "background:rgba(251,191,36,.92);color:#2a1d00;");
    titleBox.appendChild(tag);
  }
  const xBtn = el("button", "buchi-dt-x", "✕");
  xBtn.type = "button";
  xBtn.title = opts.onRemove ? "移出这一栏" : "关闭（Esc）";
  head.append(titleBox, xBtn);

  // ---- 主体 ----
  const body = div("buchi-dt-body");
  const left = div("buchi-dt-left");
  const imgWrap = div("buchi-dt-imgwrap");
  imgWrap.appendChild(div("buchi-dt-ph", "正在读取…"));
  left.appendChild(imgWrap);
  const right = div("buchi-dt-right");
  const loading = div("buchi-dt-sum", "正在读取详情…");
  right.appendChild(loading);
  body.append(left, right);

  // ---- 底部 ----
  const foot = div("buchi-dt-foot");
  const sp = div("sp");
  const copyBtn = btn("buchi-bf-btn sm", "复制全部");
  copyBtn.disabled = true;
  const enrichBtn = btn("buchi-bf-btn sm", "✨ Civitai/本地补全");
  enrichBtn.title = "按文件 Hash 拉取封面图、底模架构、触发词（绝不覆盖手写备注）";
  enrichBtn.onclick = async () => {
    enrichBtn.disabled = true;
    const oldTxt = enrichBtn.textContent;
    enrichBtn.textContent = "补全中…";
    try {
      const r = await fetch("/buchi_mgr/detail/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, rel: id }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || "补全失败");
      if (Array.isArray(d.updated) && d.updated.length) {
        toast(`补全成功（${d.source === "civitai" ? "Civitai" : "本地"}）：${d.updated.join("、")}`, "success");
        await load();
        opts.onSaved?.();
      } else {
        toast(d.hint ? `未找到可补全的新信息：${d.hint}` : "本地信息已完整，无需补全", "info");
      }
    } catch (e) {
      toast(`补全失败：${e.message || e}`, "error");
    } finally {
      enrichBtn.disabled = false;
      enrichBtn.textContent = oldTxt;
    }
  };
  const csBtn = btn("buchi-bf-btn sm", "打开 C 站");
  csBtn.style.display = "none";
  foot.append(copyBtn, enrichBtn, csBtn, sp);
  if (!inPanel) {
    const closeBtn2 = btn("buchi-bf-btn primary sm", "关闭");
    closeBtn2.onclick = () => opts.onClose?.();
    foot.appendChild(closeBtn2);
  }

  root.append(head, body, foot);
  host.appendChild(root);

  xBtn.onclick = () => {
    if (opts.onRemove) opts.onRemove(id);
    else opts.onClose?.();
  };
  if (opts.onEdit) {
    right.title = "双击信息区可进入编辑";
    right.addEventListener("dblclick", (e) => {
      if (e.target && e.target.closest && e.target.closest("input,textarea,button,a")) return;
      opts.onEdit(fallback);
    });
  }

  // 预先用列表已有数据同步渲染封面与标题，避免切换时出现空白闪烁
  if (fallback && fallback.hasCover) {
    const coverPath = kind === "lora"
      ? `/buchi_mgr/loras/cover?rel=${encodeURIComponent(id)}`
      : `/buchi_mgr/models/cover?rel=${encodeURIComponent(id)}`;
    const preIm = document.createElement("img");
    preIm.src = coverPath;
    preIm.alt = fallback.stem || id;
    imgWrap.innerHTML = "";
    imgWrap.appendChild(preIm);
  }

  let detail = null;

  async function load() {
    if (!right.children.length) {
      right.appendChild(div("buchi-dt-sum", "正在读取详情…"));
    }
    imgWrap.innerHTML = "";
    imgWrap.appendChild(div("buchi-dt-ph", "正在读取…"));
    const url = `/buchi_mgr/${kind === "lora" ? "loras" : "models"}/detail?rel=${encodeURIComponent(id)}`;
    try {
      const r = await fetch(url);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      detail = d;
    } catch (e) {
      right.innerHTML = "";
      const tip = div("buchi-dt-sum", `详情读取失败：${e.message || e}\n（列表数据仍可用，可点「✎ 编辑」）`);
      tip.style.color = "#ff9b9b";
      right.appendChild(tip);
      return;
    }

    // 头部
    tt.textContent = detail.name || id;
    // 顶部不再展示冗长本地路径
    if (detail.stem) tt.title = detail.fullPath || id;

    // 封面（支持双图并排：左 C站图 + 右 我的实测图）
    imgWrap.innerHTML = "";
    const ver = window.__BUCHI_COVER_VER__ || "";
    const withVer = (u) => (u && ver ? (u + (u.includes("?") ? "&" : "?") + "v=" + ver) : u);
    const makeCoverBox = (src, tagText, tagColor) => {
      const box = document.createElement("div");
      box.style.cssText = "position:relative;flex:1;min-width:0;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;";
      const im = document.createElement("img");
      im.src = withVer(src);
      im.alt = detail.stem;
      im.loading = "lazy";
      im.style.cssText = "max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;cursor:zoom-in;";
      im.addEventListener("click", () => zoom(im.src));
      box.appendChild(im);
      if (tagText) {
        const tg = document.createElement("span");
        tg.textContent = tagText;
        tg.style.cssText = `position:absolute;top:6px;left:6px;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;background:${tagColor};color:#fff;pointer-events:none;box-shadow:0 2px 6px rgba(0,0,0,0.45);`;
        box.appendChild(tg);
      }
      return box;
    };
    if (detail.hasCover && detail.coverUrl && detail.hasUserCover && detail.userCoverUrl) {
      const pair = document.createElement("div");
      pair.style.cssText = "width:100%;height:100%;display:flex;gap:8px;align-items:center;justify-content:center;padding:4px;box-sizing:border-box;";
      pair.appendChild(makeCoverBox(detail.coverUrl, "C站图", "rgba(37,99,235,0.85)"));
      pair.appendChild(makeCoverBox(detail.userCoverUrl, "我的实测", "rgba(16,185,129,0.88)"));
      imgWrap.appendChild(pair);
    } else if (detail.hasCover && detail.coverUrl) {
      const isUserOnly = detail.coverUrl.includes("slot=user");
      const box = makeCoverBox(detail.coverUrl, isUserOnly ? "我的实测" : "", "rgba(16,185,129,0.88)");
      box.querySelector("img").addEventListener("error", () => {
        imgWrap.innerHTML = "";
        imgWrap.appendChild(div("buchi-dt-ph", "封面加载失败（文件可能是 webp/损坏）"));
      });
      imgWrap.appendChild(box);
    } else {
      const p = div("buchi-dt-ph", "本地没有封面图\n把 <同名>.preview.png / .jpg 放在模型旁边即可显示");
      p.style.whiteSpace = "pre-line";
      imgWrap.appendChild(p);
    }

    // 右侧
    right.innerHTML = "";

    const badges = div("buchi-dt-badges");
    const addB = (t, cls) => badges.appendChild(el("span", "buchi-dt-badge" + (cls ? " " + cls : ""), t));
    if (detail.kind === "lora") addB("LoRA", "a");
    else addB("大模型", "a");
    if (detail.baseModel || detail.meta?.archHint) addB(detail.baseModel || detail.meta.archHint);
    if (detail.meta?.quant) addB(detail.meta.quant);
    addB(detail.sizeText);
    if (detail.notes) addB("已手写", "g");
    else if (detail.summary) addB("自动简介");
    if (detail.nsfw) addB("NSFW", "r");
    if (detail.strength) addB(`强度 ${detail.strength.min ?? "?"} ~ ${detail.strength.max ?? "?"}`);
    if (detail.civitai?.creator) addB("作者 " + detail.civitai.creator);
    right.appendChild(badges);

    // 显著备注卡片（单行紧凑，失焦自动保存并同步到不吃模型/LoRA管理节点）
    const noteCard = div("buchi-dt-note-card");
    noteCard.style.cssText = "display:flex;flex-direction:row;align-items:center;gap:8px;padding:7px 10px;";
    const kindLabel = detail.kind === "lora" ? "LoRA 备注" : "模型备注";
    const noteTitleTxt = el("span", "", `📝 ${kindLabel}`);
    noteTitleTxt.style.cssText = "font-size:13px;font-weight:700;color:#fbbf24;white-space:nowrap;flex-shrink:0;";
    const noteStatus = el("span", "buchi-dt-note-status", "");
    noteStatus.style.cssText = "font-size:11px;color:#94a3b8;white-space:nowrap;flex-shrink:0;";

    const ta = document.createElement("input");
    ta.type = "text";
    ta.style.cssText = "flex:1;min-width:0;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(251,191,36,0.32);background:#0b0e14;color:#f1f5f9;font-size:13px;outline:none;";
    let lastSaved = String(detail.notes || "").trim();
    ta.value = lastSaved;
    ta.placeholder = detail.summary
      ? `自动简介：${detail.summary}`
      : `输入${kindLabel}…`;

    const doSave = async () => {
      const val = ta.value.trim();
      if (val === lastSaved) return;
      noteStatus.textContent = "保存中…";
      try {
        const saveUrl = detail.kind === "lora" ? "/buchi_mgr/loras/meta" : "/buchi_mgr/models/meta";
        const res = await fetch(saveUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: detail.id || id, fields: { notes: val } }),
        });
        const data = await res.json();
        if (!data || !data.ok) throw new Error(data?.error || "保存失败");
        lastSaved = val;
        detail.notes = val;
        noteStatus.textContent = "✓ 已自动保存";
        toast(`已保存${kindLabel}并同步到节点`, "success");
        if (opts.onSaved) {
          try { opts.onSaved(detail, val); } catch {}
        }
      } catch (err) {
        noteStatus.textContent = "保存失败";
        toast(`保存失败：${err.message || err}`, "error");
      }
    };

    ta.addEventListener("blur", () => { doSave(); });
    ta.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        ta.blur();
      }
    });

    noteCard.append(noteTitleTxt, ta, noteStatus);
    right.appendChild(noteCard);

    // 详细介绍
    if (detail.description) {
      const sec = div("buchi-dt-sec");
      sec.appendChild(secTitle("详细介绍", SRC_TEXT[detail.descriptionSource] || ""));
      sec.appendChild(div("buchi-dt-text", detail.description));
      right.appendChild(sec);
    } else {
      const sec = div("buchi-dt-sec");
      sec.appendChild(secTitle("作者介绍", "本地无"));
      sec.appendChild(div("buchi-dt-text",
        "这个文件本地没有 C 站元数据，也还没写备注。\n可以点下面按钮去对应站点看作者原文，或点「编辑」自己写一段——写一次以后就一直显示。"));
      const row = div("");
      row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;";
      const s = detail.search || {};
      if (s.civitai) row.appendChild(linkBtn("C 站搜索", s.civitai));
      if (s.modelscope) row.appendChild(linkBtn("ModelScope", s.modelscope));
      if (s.bilibili) row.appendChild(linkBtn("B 站搜索", s.bilibili));
      if (row.childNodes.length) sec.appendChild(row);
      right.appendChild(sec);
    }

    // 触发词
    const trig = detail.trigger || {};
    const trigAll = trig.all || [];
    if (trigAll.length) {
      const sec = div("buchi-dt-sec");
      sec.appendChild(secTitle(`触发词（${trigAll.length}）`, "点击复制单个"));
      const wrap = div("buchi-dt-trig");
      const manualSet = new Set((trig.manual || []).map(x => x.toLowerCase()));
      for (const w of trigAll) {
        const b = el("button", manualSet.has(w.toLowerCase()) ? "m" : "", w);
        b.type = "button";
        b.title = manualSet.has(w.toLowerCase()) ? "手写触发词" : "来自 C 站 / 文件头";
        b.onclick = () => {
          navigator.clipboard?.writeText(w).catch(() => {});
          toast(`已复制：${w}`, "success");
        };
        wrap.appendChild(b);
      }
      sec.appendChild(wrap);
      right.appendChild(sec);
    }

    // 标签
    if (detail.tags?.length || detail.tagTop?.length) {
      const sec = div("buchi-dt-sec");
      sec.appendChild(secTitle("标签", detail.tags?.length ? "C 站标签" : "训练集高频词"));
      const wrap = div("buchi-dt-trig");
      for (const t of (detail.tags?.length ? detail.tags : detail.tagTop)) {
        const b = el("button", "", t);
        b.type = "button";
        b.onclick = () => {
          navigator.clipboard?.writeText(t).catch(() => {});
          toast(`已复制：${t}`, "success");
        };
        wrap.appendChild(b);
      }
      sec.appendChild(wrap);
      right.appendChild(sec);
    }

    // 我的备注 / 使用说明 / 推荐参数
    const mine = [
      ["我的备注", detail.notes],
      ["使用说明", detail.usage],
      ["推荐权重", detail.weightHint],
      ["推荐参数", detail.recommendedParams],
      ["自动简介", detail.autoNotes],
    ].filter(([, v]) => v);
    if (mine.length) {
      const sec = div("buchi-dt-sec");
      sec.appendChild(secTitle("我的资料", detail.autoSource || ""));
      for (const [k, v] of mine) {
        const row = div("buchi-dt-kv");
        row.append(el("span", "", k), el("b", "", v));
        sec.appendChild(row);
      }
      right.appendChild(sec);
    }

    // 详细信息
    const sec = div("buchi-dt-sec");
    sec.appendChild(secTitle("详细信息", "只读"));
    sec.appendChild(kv("文件名", detail.name, { copy: true }));
    sec.appendChild(kv("所在目录", detail.dir || "(根目录)"));
    sec.appendChild(kv("体积", detail.sizeText));
    sec.appendChild(kv("修改时间", detail.mtime));
    if (detail.baseModel) sec.appendChild(kv("底模 / 架构", detail.baseModel));
    if (detail.meta?.archHint) sec.appendChild(kv("结构推断", detail.meta.archHint));
    if (detail.meta?.quant) sec.appendChild(kv("量化精度", detail.meta.quant));
    if (detail.meta?.tensorCount) sec.appendChild(kv("张量数", String(detail.meta.tensorCount)));
    if (detail.meta?.architecture) sec.appendChild(kv("文件头架构", detail.meta.architecture));
    if (detail.meta?.ssBaseModel) sec.appendChild(kv("训练底模", detail.meta.ssBaseModel));
    if (detail.meta?.title) sec.appendChild(kv("标题", detail.meta.title));
    const author = detail.meta?.author || detail.civitai?.creator || "";
    if (author) sec.appendChild(kv("作者", author));
    if (detail.civitai?.modelId) sec.appendChild(kv("C 站模型 ID", String(detail.civitai.modelId)));
    if (detail.civitai?.createdAt) sec.appendChild(kv("C 站发布", detail.civitai.createdAt));
    sec.appendChild(kv("SHA256", detail.sha256 || "未计算（详情页不触发全量哈希）",
      { copy: !!detail.sha256, mono: true }));
    right.appendChild(sec);

    // 关联工作流（V2.0 Phase 2/6 资源关联反查）
    const relSec = div("buchi-dt-sec");
    relSec.appendChild(secTitle("关联工作流", "引用反查"));
    const relBody = div("");
    relBody.style.cssText = "font-size:12.5px;color:#9aa3b5;padding:4px 0;";
    relBody.textContent = "正在查询工作流引用…";
    relSec.appendChild(relBody);
    right.appendChild(relSec);
    const resKind = (kind === "lora" || kind === "loras") ? "lora" : "model";
    fetch(`/buchi_mgr/relations/by_resource?kind=${encodeURIComponent(resKind)}&name=${encodeURIComponent(detail.name || "")}`)
      .then(r => r.json())
      .then(d => {
        if (!d || !d.ok) {
          relBody.textContent = "关联查询失败：" + (d?.error || "未知错误");
          return;
        }
        const wfs = d.workflows || [];
        if (!wfs.length) {
          relBody.textContent = d.unknown
            ? `未发现直接引用（但有 ${d.parse_errors} 个工作流解析失败，状态未知）`
            : "暂未被本地工作流库中的工作流引用";
          return;
        }
        relBody.innerHTML = "";
        const tip = div("");
        tip.style.cssText = "margin-bottom:6px;color:#fbbf24;font-weight:600;";
        tip.textContent = `被 ${wfs.length} 个工作流引用（删除或移动前请注意）：`;
        relBody.appendChild(tip);
        wfs.forEach(w => {
          const row = div("");
          row.style.cssText = "padding:4px 8px;margin-bottom:4px;border-radius:6px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);color:#e2e8f0;word-break:break-all;";
          row.textContent = "📄 " + (w.rel || w.name);
          relBody.appendChild(row);
        });
      })
      .catch(() => { relBody.textContent = "关联查询暂不可用"; });

    // 底部按钮
    copyBtn.disabled = false;
    copyBtn.onclick = () => {
      navigator.clipboard?.writeText(buildCopyText(detail)).then(
        () => toast("已复制全部信息", "success"),
        () => toast("复制失败，请手动选中文本", "error"),
      );
    };
    if (detail.civitai?.url) {
      csBtn.style.display = "";
      csBtn.onclick = () => window.open(detail.civitai.url, "_blank", "noopener");
    }
    right.scrollTop = 0;
  }

  load();

  return {
    root,
    reload: load,
    destroy: () => { try { root.remove(); } catch {} },
  };
}

/** 居中大弹窗（旧行为，双列布局） */
export function openItemDetail(opts = {}) {
  ensureCss();
  const mask = div("buchi-dt-mask");
  const box = div("buchi-dt-box");
  mask.appendChild(box);
  document.body.appendChild(mask);

  const onKey = (e) => { if (e.key === "Escape") dismiss(); };
  document.addEventListener("keydown", onKey);

  function dismiss() {
    document.removeEventListener("keydown", onKey);
    try { api && api.destroy(); } catch {}
    mask.remove();
  }

  const api = renderItemDetail(box, {
    ...opts,
    inPanel: false,
    onClose: () => dismiss(),
    // 弹窗里点「编辑」：先收起弹窗，避免两层遮罩叠在一起
    onEdit: opts.onEdit ? (item) => { dismiss(); opts.onEdit(item); } : null,
  });

  mask.addEventListener("click", (e) => { if (e.target === mask) dismiss(); });
  return { destroy: dismiss };
}

// ---------- 右侧悬浮单窗 / 双窗对比控制器 ----------
let _floatState = null;

function _calcFloatRect() {
  let left = 560;
  let top = 0;
  const root = document.querySelector(".buchi-bf-root");
  if (root && root.classList.contains("is-collapsed")) {
    return { left: 64, top: 0 };
  }
  if (root) {
    const r = root.getBoundingClientRect();
    if (r.right > 0) left = Math.round(r.right) + 8;
    if (r.top >= 0) top = Math.round(r.top);
  }
  return { left, top };
}

function _positionFloatHost(host) {
  const { left, top } = _calcFloatRect();
  host.style.left = `${left}px`;
  host.style.top = `${top}px`;
  host.style.right = "0px";
  host.style.height = `calc(100vh - ${top}px - 10px)`;
}

export function closeFloatingInspector() {
  const host = document.getElementById("buchi-bf-right-item-drawer");
  if (host) host.remove();
  if (_floatState) {
    if (_floatState.onKey) document.removeEventListener("keydown", _floatState.onKey);
    if (_floatState.onResize) window.removeEventListener("resize", _floatState.onResize);
    for (const api of (_floatState.apis || [])) {
      try { api?.destroy?.(); } catch {}
    }
    _floatState = null;
  }
}

export function syncFloatingInspector({ kind, items, a, b, getId, onEdit, onSaved, onRemove, onEsc }) {
  ensureCss();
  const list = Array.isArray(items)
    ? items.filter(Boolean).slice(0, 2)
    : [a, b].filter(Boolean).slice(0, 2);
  if (!list.length) {
    closeFloatingInspector();
    return;
  }
  const idOf = getId || ((x) => x?.id || x?.rel || "");
  const keyNow = `${kind}|${list.map(idOf).join("|")}`;
  if (_floatState && _floatState.key === keyNow && document.getElementById("buchi-bf-right-item-drawer")) {
    _positionFloatHost(_floatState.host);
    for (const api of (_floatState.apis || [])) api?.reload?.();
    return;
  }

  let host = document.getElementById("buchi-bf-right-item-drawer");
  if (_floatState) {
    if (_floatState.onKey) document.removeEventListener("keydown", _floatState.onKey);
    if (_floatState.onResize) window.removeEventListener("resize", _floatState.onResize);
    _floatState = null;
  }
  if (!host) {
    host = document.createElement("div");
    host.id = "buchi-bf-right-item-drawer";
    host.className = "buchi-dt-float-host";
    _positionFloatHost(host);
    document.body.appendChild(host);
  } else {
    _positionFloatHost(host);
  }

  const onResize = () => _positionFloatHost(host);
  const onKey = (e) => {
    if (e.key === "Escape") {
      closeFloatingInspector();
      if (onEsc) onEsc();
    }
  };
  window.addEventListener("resize", onResize);
  document.addEventListener("keydown", onKey);

  const state = { key: keyNow, host, onResize, onKey, apis: [] };
  _floatState = state;

  const frag = document.createDocumentFragment();
  const TAGS = ["A", "B", "C"];
  list.forEach((item, idx) => {
    const tag = TAGS[idx] || String(idx + 1);
    const win = div(`buchi-dt-float-win ${tag.toLowerCase()}`);
    frag.appendChild(win);
    const api = renderItemDetail(win, {
      kind,
      id: idOf(item),
      fallback: item,
      inPanel: true,
      tag,
      onEdit: (x) => onEdit && onEdit(x || item),
      onSaved: (d, val) => onSaved && onSaved(d, val),
      onRemove: () => onRemove && onRemove(idx, tag),
    });
    state.apis.push(api);
  });
  host.replaceChildren(frag);
}
