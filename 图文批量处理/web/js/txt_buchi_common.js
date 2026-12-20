// txt_buchi_common.js —— batch-Buchi 三个节点共用的前端工具
//
// 内容：
//   1) 通用的后端接口调用 / 提示条 / 控件隐藏
//   2) 卡片列表组件（文字卡片与图片卡片共用一套交互：单击选中、Ctrl 多选、↑↓ 排序、✕ 删除）
//   2.5) 全屏看图：双击图片卡片 -> 铺满整个屏幕（滚轮缩放 / 拖动 / ←→ 翻页 / 点外关闭）
//   3) 执行引擎：runTo() 只跑前段、runAfter() 只跑后段（含"临时静音上游"与"提交快照后立刻还原"）
//   4) 水印（文案来自后端，前端只负责显示；并且只有「这个节点被选中」时才显示）
//   5) 图片卡片行数自适应（2026-10-11）：卡片区高度按占用行数自动收放，1/2/4 行三档、
//      上限 4 行；用户手工拖过节点高度就以人工为准（C.fitCardsRows / mountPanel 的 setSize 钩子）
//
// 只操作本插件自己的节点，不改 ComfyUI 核心，不改其它插件。
(function () {
    "use strict";

    // V43：兼容 window.app 入口（个别构建下 comfyAPI 晚到），避免公共模块拿不到 app
    const app = window.comfyAPI?.app?.app || window.app || null;
    const api = window.comfyAPI?.api?.api;

    const C = {};

    // 卡片区滚动条常显（2026-11-19：节点封顶高度后，多出来的卡片靠滚动条看）。
    // ::-webkit-scrollbar 是伪元素，没法写进行内 style，只能注入一次 <style>。
    try {
        if (!document.getElementById("tb-cards-scrollbar-style")) {
            const _st = document.createElement("style");
            _st.id = "tb-cards-scrollbar-style";
            _st.textContent = ".tb-cards{scrollbar-width:thin;scrollbar-color:#383c4d transparent}"
                + ".tb-cards::-webkit-scrollbar{width:5px;height:5px}"
                + ".tb-cards::-webkit-scrollbar-thumb{background:#383c4d;border-radius:4px}"
                + ".tb-cards:hover::-webkit-scrollbar-thumb{background:#525870}"
                + ".tb-cards::-webkit-scrollbar-track{background:transparent}"
                + ".tb-cards > div{content-visibility:auto;contain-intrinsic-size:auto 130px}"
                + ".tb-cards textarea:focus,.tb-cards input:focus{border-color:#6366f1 !important;outline:none !important}";
            (document.head || document.documentElement).appendChild(_st);
        }
    } catch (e) { /* 忽略 */ }

    // ==================================================================
    // 0. 常量
    // ==================================================================
    C.NODE_TEXT_BATCH = "TXTBuchiTextBatch";   // 节点1 文本批量处理
    C.NODE_TEXT_LOAD = "TXTBuchiTextLoad";     // 节点2 文本批量加载
    C.NODE_IMAGE_BATCH = "TXTBuchiImageBatch"; // 节点3 图片批量加载

    // ---- 「连线即配对」（2026-10-13 用户定的新方案）--------------------------
    //   文本批量处理.配对（输出口） --连一根线--> 图片批量加载.配对（输入口）
    //   连上 = 这一对配成一组；不连 = 不配对。
    //   一个文本节点的输出口可以接**多个**图片节点 —— 那它就是这组的「文本总控」：
    //   第 i 条提示词配每个图片节点的第 i 张（引擎按各自列表下标自动对齐）。
    //
    //   取代了原来的「匹配方式 + 配对节点」两个下拉：那两个控件已从界面移除，
    //   底层的 batch_pair / pair_node_id / pair_plan 全部由连线**自动推导**后写回，
    //   所以后端一个字都不用改（详见 syncPairFields）。
    C.PAIR_TYPE = "TB_PAIR";      // 配对口的专用类型（两端必须一致）
    // 端口名（2026-10-13 用户要求改中文：界面上直接看得懂谁接谁）
    //   · 文本节点的配对**输出口** -> 「配对批量图片」（它要把图片配出去）
    //   · 图片节点的配对**输入口** -> 「配对批量文本」（它接的是文本）
    //   · 图片节点的图片输入口     -> 「输入图片」
    // 端口名就是接口名（ComfyUI 提交时拿它当 key），所以后端 INPUT_TYPES 里
    // 的键名必须和这里**一字不差**；老工作流存的是旧名（pair_in / 配对 / image_in），
    // 由 migratePortNames() 在打开工作流时就地改名 —— 只改名字，连线不动。
    C.PAIR_IN = "配对批量文本";        // 图片节点上的配对输入口名
    C.PAIR_OUT_NAME = "配对批量图片";  // 文本节点上的配对输出口名
    C.IMAGE_IN = "输入图片";          // 图片节点上的图片输入口名
    C.PAIR_IN_OLD = "pair_in";        // 旧名，只用来迁移
    C.PAIR_OUT_NAME_OLD = "配对";
    C.IMAGE_IN_OLD = "image_in";

    // 「自动流转」（2026-10-13 用户要求新增的开关，图片节点上那个小勾）
    //   开 = 前面点「运行后端」跑到本节点时**不停**，继续往下游走；
    //   关 = 到本节点为止（除非手动点本节点的「执行后端」）。
    // 实现方式：算"这次跑到哪儿"时（C.runTargets），遇到关了自动流转的图片节点
    // 就把它当终点、不再往它后面走。
    C.AUTO_FLOW = "auto_flow";
    C.PAIR_NO = "pair_no";        // 图片节点的「图N」编号字段
    C.PAIR_NO_MAX = 100;          // 用户 2026-11-20 定：最大可填 100（1..16 仍对齐 media_1..16）

    C.app = app;
    C.api = api;

    // ==================================================================
    // 1. 基础工具
    // ==================================================================
    C.sleep = function (ms) {
        return new Promise((r) => setTimeout(r, ms));
    };

    C.findWidget = function (node, name) {
        return (node?.widgets || []).find((w) => w.name === name) || null;
    };

    C.getVal = function (node, name, dflt) {
        const w = C.findWidget(node, name);
        return w ? w.value : dflt;
    };

    C.setVal = function (node, name, v) {
        const w = C.findWidget(node, name);
        if (!w) return false;
        if (w.value !== v) {
            w.value = v;
            try { w.callback?.(v, app.canvas, node, null, null); } catch (e) { /* 忽略 */ }
        }
        return true;
    };

    // 把原生控件彻底藏起来（只留值，不占界面）。这是 Smart-Buchi 已验证过的做法。
    C.hideWidgetVisually = function (node, w) {
        if (!w) return;
        w.type = "tbHidden";
        w.computeSize = () => [0, -4];
        w.computeLayoutSize = () => ({ minHeight: 0, minWidth: 0 });
        w.hidden = true;
        try {
            if (w.element) w.element.style.display = "none";
            if (w.inputEl) w.inputEl.style.display = "none";
        } catch (e) { /* 忽略 */ }
    };

    C.chainCallback = function (object, property, callback) {
        if (!object) return;
        const orig = object[property];
        object[property] = function () {
            let r;
            if (typeof orig === "function") r = orig.apply(this, arguments);
            try { callback.apply(this, arguments); } catch (e) {
                console.warn("[batch-Buchi] 回调异常", e);
            }
            return r;
        };
    };

    C.domWidth = function (node) {
        return Math.max(220, Math.round((node?.size?.[0] ?? 320)) - 24);
    };

    // ------------------------------------------------------------------
    // 后端接口
    // ------------------------------------------------------------------
    C.postJSON = async function (url, body) {
        const resp = await api.fetchApi(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        });
        const text = await resp.text();
        try {
            return JSON.parse(text);
        } catch (e) {
            if (resp.status === 404 || resp.status === 405) {
                throw new Error("插件接口没加载（HTTP " + resp.status + "）。"
                    + "请【完全关闭并重启 ComfyUI 服务端】（只刷新浏览器无效），再重开这个工作流。");
            }
            throw new Error("接口返回了无法识别的内容（HTTP " + resp.status + "）。");
        }
    };

    C.getJSON = async function (url) {
        const resp = await api.fetchApi(url, { cache: "no-store" });
        return await resp.json();
    };

    // 缩略图地址（路径用 base64url 编码，避免中文与特殊字符出问题）
    //
    // 第三个参数 ver 是**内容版本号**（卡片的 md5 指纹，card.fp）。带上它，
    // 图的内容一变 URL 就变，浏览器不可能再拿缓存里的旧缩略图。
    // 2026-10-12 加：用户遇到"那张透明的空图改好了、重启后还是白的"——就是
    // 因为缩略图 URL 只由路径+边长决定，内容变了 URL 没变，被浏览器缓存顶住了。
    // 服务端也配了 no-store（见 server_routes._jpg），这里再加一道更硬的保险。
    C.thumbURL = function (path, size, ver, q) {
        const b64 = btoa(unescape(encodeURIComponent(String(path || ""))))
            .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        let u = "/txt_buchi/thumb?p=" + encodeURIComponent(b64) + "&s=" + (size || 200);
        if (q) u += "&q=" + Math.round(q);
        if (ver) u += "&v=" + encodeURIComponent(String(ver));
        return u;
    };

    /* 2026-10-31：卡片图糊的根因 —— 缩略图边长写死 200，而卡片能被拖到
     * 480×460，再乘上高分屏的 devicePixelRatio(1.5/2)，实际要 720px 才够 1:1。
     * 200 的图拉到 480 全是插值出来的，所以看着一片糊。
     * 这里按「卡片设定尺寸 × DPR」算实际需要的边长，并量化到几档 ——
     * 档位固定才不会因为手柄拖了 1px 就换一次图、把浏览器缓存打爆。 */
    const THUMB_STEPS = [200, 288, 400, 576, 768, 1024];
    C.thumbEdgeFor = function (node) {
        let w = CARD_W_DEF, h = CARD_H_DEF;
        try {
            const sz = C.getCardSize(node);
            w = sz.w; h = sz.h;
        } catch (e) { /* 读不到就用默认 */ }
        const dpr = Math.min(3, Math.max(1, Number(window.devicePixelRatio) || 1));
        /* 卡片是 object-fit:cover，长边决定清晰度；+8% 余量抵住非整数 DPR 的取整误差 */
        const need = Math.max(w, h) * dpr * 1.08;
        for (const s of THUMB_STEPS) if (s >= need) return s;
        return THUMB_STEPS[THUMB_STEPS.length - 1];
    };

    /* 手柄松手 / 尺寸写回之后调用：按新档位重取卡片图。
     * 拖动过程**不调** —— 每帧换 src 会让几十上百张图同时重新请求，直接卡死。 */
    C.refreshCardThumbs = function (node) {
        const listEl = node && (node.__tbListEl || node.__tbList);
        if (!listEl) return;
        const edge = C.thumbEdgeFor(node);
        const cards = C.getCards(node) || [];
        const byId = {};
        for (const c of cards) byId[c.id] = c;
        for (const img of Array.from(listEl.querySelectorAll("img.tb-thumb-img"))) {
            const wrapEl = img.closest("[data-imgwrap]");
            const id = wrapEl && wrapEl.getAttribute("data-imgwrap");
            const card = id ? byId[id] : null;
            if (!card || !card.path) continue;
            if (Number(img.dataset.edge) === edge) continue;   // 档位没变，不动
            img.dataset.edge = String(edge);
            img.src = C.thumbURL(card.path, edge, card.fp);
        }
    };

    /**
     * 原图地址（全屏看图用）。
     * thumb 接口的边长上限是 1024，放大到全屏看还是糊；这里直接取原文件字节。
     * 老版本后端没有这个路由 -> 浏览器报错 -> 调用方自己退回 thumbURL(…, 1024)。
     */
    C.fullURL = function (path) {
        const b64 = btoa(unescape(encodeURIComponent(String(path || ""))))
            .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        return "/txt_buchi/full?p=" + encodeURIComponent(b64);
    };

    /**
     * 本插件自己的图片地址（/txt_buchi/full|thumb?p=<路径的 base64url>）-> 本地路径。
     * 跨节点拖拽 / Ctrl+C 复制粘贴时拿到的往往就是这种地址；解出路径就能直接当本地文件用，
     * 不必绕一圈去下载（同机场景，快而且无损）。不是本插件的地址 -> 返回 ""。
     * 编码口径与 thumbURL / fullURL 对称：btoa(unescape(encodeURIComponent(path)))，base64url 变体。
     */
    C.ownPathFromURL = function (u) {
        const s = String(u || "").trim();
        const m = s.match(/\/txt_buchi\/(?:full|thumb)\?[^#]*?\bp=([^&#]+)/i);
        if (!m) return "";
        try {
            let b64 = decodeURIComponent(m[1]).replace(/-/g, "+").replace(/_/g, "/");
            while (b64.length % 4) b64 += "=";
            return decodeURIComponent(escape(atob(b64)));
        } catch (e) { return ""; }
    };

    /** 卡片图的绝对地址（拖到别的节点 / 别的应用时用；同源，能被 fetch）。 */
    C.cardAbsURL = function (path) {
        try {
            const lo = (typeof location !== "undefined" && location && location.origin) || "";
            return lo + C.fullURL(path);
        } catch (e) { return C.fullURL(path); }
    };

    // ------------------------------------------------------------------
    // 站内图片地址（ComfyUI 资产 / 图片预览 拖过来、复制过来时用）
    // 这一组刻意不用 URL 对象：老浏览器、测试沙箱里都能跑。
    // ------------------------------------------------------------------
    /** 取地址里的 query 参数（?filename=a.png&type=output 这种）。 */
    C.queryParam = function (u, key) {
        const m = String(u || "").match(new RegExp("[?&]" + key + "=([^&#]*)", "i"));
        if (!m) return "";
        try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
    };

    /**
     * 去掉 ComfyUI 预览专用的 preview 参数。
     * 图片节点显示的是缩略图（/view?...&preview=xxx.png），
     * 我们要的是**原图**，带上 preview 会把缩略图导进来。
     */
    C.fullResURL = function (u) {
        const s = String(u || "");
        const i = s.indexOf("?");
        if (i < 0) return s;
        const head = s.slice(0, i);
        const parts = s.slice(i + 1).split("&")
            .filter((kv) => kv && !/^preview=/i.test(kv));
        return parts.length ? head + "?" + parts.join("&") : head;
    };

    /** 从图片地址里猜个好听的文件名（优先 ?filename=，其次看后缀）。 */
    C.imageNameFromURL = function (u, i) {
        const q = C.queryParam(u, "filename");
        if (q) return q;
        const base = String(u || "").split("?")[0].split("#")[0].split("/").pop() || "";
        if (/\.(png|jpe?g|webp|bmp|gif|tiff?|avif|jfif)$/i.test(base)) return base;
        return "资产图_" + Date.now().toString(36) + (i ? "-" + (i + 1) : "") + ".png";
    };

    /**
     * 把一批"站内图片地址"抓下来转成 File 对象。
     * 用途：把 ComfyUI 资产面板 / 图片预览里的图，或者剪贴板里带的图片地址，
     *       走"和本地拖拽完全一样"的上传通道收进来（后端只认文件，不认网址）。
     * 抓不到的一律跳过，绝不抛错。
     */
    C.fetchImageFiles = async function (urls, names) {
        const out = [];
        const list = Array.isArray(urls) ? urls : [urls];
        for (let i = 0; i < list.length; i++) {
            const u = String(list[i] || "");
            if (!u) continue;
            try {
                const resp = await fetch(u, { credentials: "same-origin", cache: "no-store" });
                if (!resp || !resp.ok) continue;
                const blob = await resp.blob();
                if (!blob || !blob.size) continue;
                const nm = String((names && names[i]) || "") || C.imageNameFromURL(u, i);
                out.push(new File([blob], nm, { type: blob.type || "image/png" }));
            } catch (e) { /* 这一张抓不到就算了 */ }
        }
        return out;
    };

    // ------------------------------------------------------------------
    // 提示条（贴在节点上方，2.6 秒后自动消失）
    // ------------------------------------------------------------------
    C.toast = function (node, msg, kind) {
        try {
            if (!node.__tbToast) {
                const el = document.createElement("div");
                el.style.cssText = [
                    "position:fixed", "z-index:99999", "max-width:360px",
                    "padding:6px 10px", "border-radius:6px", "font-size:12px",
                    "line-height:1.5", "pointer-events:none", "white-space:pre-wrap",
                    "box-shadow:0 4px 14px rgba(0,0,0,0.25)", "transition:opacity .2s",
                ].join(";");
                document.body.appendChild(el);
                node.__tbToast = el;
            }
            const el = node.__tbToast;
            const palette = {
                info: ["#1f2937", "#f3f4f6"],
                ok: ["#065f46", "#d1fae5"],
                warn: ["#92400e", "#fef3c7"],
                err: ["#991b1b", "#fee2e2"],
            };
            const [bg, fg] = palette[kind] || palette.info;
            el.style.background = bg;
            el.style.color = fg;
            el.textContent = msg;
            el.style.opacity = "1";

            const pos = C.nodeTopLeft(node);
            el.style.left = pos.x + "px";
            el.style.top = Math.max(8, pos.y - 34) + "px";

            clearTimeout(node.__tbToastTimer);
            node.__tbToastTimer = setTimeout(() => {
                try { el.style.opacity = "0"; } catch (e) { /* 忽略 */ }
            }, 2600);
        } catch (e) { /* 提示失败不影响主流程 */ }
    };

    C.nodeTopLeft = function (node) {
        try {
            const c = app.canvas;
            const ds = c?.ds;
            const sc = ds?.scale ?? 1;
            const off = ds?.offset ?? [0, 0];
            const rect = c.canvas.getBoundingClientRect();
            const x = rect.left + (node.pos[0] + off[0]) * sc;
            const y = rect.top + (node.pos[1] + off[1]) * sc;
            return { x: Math.max(8, x), y: Math.max(8, y) };
        } catch (e) {
            return { x: 40, y: 40 };
        }
    };

    // ------------------------------------------------------------------
    // 弹层小菜单（右键菜单 / 「添加文件」下拉共用这一份）
    // ------------------------------------------------------------------
    /**
     * 在 anchor 旁边弹一个小菜单；也可以直接给屏幕坐标（右键就传鼠标位置）。
     *
     * items : [{label, run, disabled}] —— run 是点下去要做的事；
     *         或者 {sep: true} 插一条分隔线。
     * at    : 可选 {x, y}，给了就用它定位（右键菜单用鼠标位置更准）。
     *
     * 点菜单项 / 点菜单外面 / 按 Esc 都会关掉。菜单挂在 body 上，
     * 所以不会被节点面板的 overflow 裁掉。
     */
    C.showMenu = function (anchor, items, at) {
        const box = document.createElement("div");
        box.setAttribute("data-tb-menu", "1");
        box.style.cssText = [
            "position:fixed", "z-index:100000", "min-width:190px",
            "background:#2b2f36", "color:#eee", "border-radius:6px",
            "box-shadow:0 6px 20px rgba(0,0,0,0.4)", "padding:4px",
            "font-size:12px", "line-height:1.6",
        ].join(";");

        (items || []).forEach((it) => {
            if (!it) return;
            if (it.sep) {                                  // 分隔线
                const hr = document.createElement("div");
                hr.style.cssText = "height:1px;margin:4px 6px;background:rgba(255,255,255,0.15)";
                box.appendChild(hr);
                return;
            }
            const row = document.createElement("div");
            row.textContent = it.label;
            row.style.cssText = "padding:5px 9px;border-radius:4px;white-space:nowrap"
                + (it.disabled ? ";opacity:.4;cursor:default" : ";cursor:pointer");
            if (!it.disabled) {
                row.addEventListener("mouseenter", () => { row.style.background = "rgba(255,255,255,0.12)"; });
                row.addEventListener("mouseleave", () => { row.style.background = "transparent"; });
                row.addEventListener("click", (e) => {
                    e.stopPropagation();
                    close();
                    try { it.run(); } catch (err) { /* 忽略 */ }
                });
            }
            box.appendChild(row);
        });

        document.body.appendChild(box);

        let x = 0;
        let y = 0;
        let upTo = null;                       // 下方放不下时往上弹的基准线
        if (at && isFinite(at.x) && (at.x || at.y)) {
            x = at.x;
            y = at.y;
            upTo = at.y;
        } else {
            const r = (anchor && anchor.getBoundingClientRect)
                ? anchor.getBoundingClientRect()
                : { left: 40, top: 0, bottom: 40 };
            x = r.left;
            y = (r.bottom || 40) + 4;
            upTo = (r.top || 0) - 4;
        }
        const bw = box.offsetWidth || 190;
        const bh = box.offsetHeight || 10;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        if (y + bh > vh - 8 && upTo != null) y = upTo - bh;    // 下面放不下 -> 往上弹
        box.style.left = Math.round(Math.max(0, Math.min(x, vw - bw - 8))) + "px";
        box.style.top = Math.round(Math.max(0, Math.min(y, vh - bh - 8))) + "px";

        function close() {
            try { box.remove(); } catch (e) { /* 忽略 */ }
            document.removeEventListener("pointerdown", onDoc, true);
            document.removeEventListener("keydown", onKey, true);
        }
        function onDoc(e) {
            if (!box.contains(e.target) && e.target !== anchor) close();
        }
        function onKey(e) {
            if (e.key === "Escape") close();
        }
        setTimeout(() => {
            document.addEventListener("pointerdown", onDoc, true);
            document.addEventListener("keydown", onKey, true);
        }, 0);
        return { close };
    };

    // ==================================================================
    // 2. 卡片数据
    // ==================================================================
    C.getCards = function (node) {
        const raw = C.getVal(node, "cards_json", "[]");
        try {
            const arr = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
            if (!Array.isArray(arr)) return [];
            return arr.filter((x) => x && typeof x === "object").map((x, i) => ({
                id: x.id || ("c" + i + "_" + Math.random().toString(36).slice(2, 8)),
                index: i + 1,
                name: String(x.name || ""),
                text: String(x.text || ""),
                source: String(x.source || "text"),
                path: String(x.path || ""),
                selected: !!x.selected,
                pair: String(x.pair || ""),      // 配对键：成对的两张卡片写同一个编号
                fp: String(x.fp || ""),          // 内容指纹：图片卡片才有，自动收图用它判重
                // 来源提示词（图片卡片才有，2026-10-14）：这张图是**哪条提示词**跑出来的
                // （存文本卡片的 id）。「运行前端」的增量补缺靠它判"缺哪几条"。
                pno: String(x.pno || ""),
                // "这张已经推给下游过了"（2026-10-15 补）：这个标记**必须**跟着卡片走 ——
                // 以前漏在白名单外，写下去就被丢、读回来永远 undefined，
                // 于是"后段只送没推送过的卡"永远失效：每一跳都把该级卡片框里的
                // 全部图再送一遍，中间级越攒越多（用户报的"206/207/218 数量不一致"）。
                pushed: !!x.pushed,
                // 来源原图（图片卡片才有）：收图时记下"这张新图是拿哪张原图跑出来的"。
                // 全屏对比就按这个找原图，不再按序号猜（见 openImageViewer）。
                src_id: String(x.src_id || ""),
                src_name: String(x.src_name || ""),
                src_node: String(x.src_node || ""),
                src_mats: String(x.src_mats || ""),
            }));
        } catch (e) {
            console.warn("[batch-Buchi] 卡片数据损坏，已按空处理", e);
            return [];
        }
    };

    C.setCards = function (node, cards) {
        const clean = (cards || []).map((c, i) => ({
            id: c.id,
            index: i + 1,
            name: String(c.name || ""),
            text: String(c.text || ""),
            source: String(c.source || "text"),
            path: String(c.path || ""),
            selected: !!c.selected,
            pair: String(c.pair || ""),          // 配对键：跟卡片一起存，后端靠它对齐顺序
            fp: String(c.fp || ""),              // 内容指纹：跟卡片一起存，自动收图靠它判重
            pno: String(c.pno || ""),            // 来源提示词 id（跟卡片一起存，增量补缺靠它）
            pushed: !!c.pushed,                  // "已经推给下游过了"（跟卡片一起存，后段只送新增靠它）
            src_id: String(c.src_id || ""),      // 来源原图卡片 id（跟卡片一起存，对比时用）
            src_name: String(c.src_name || ""),  // 来源原图名字（显示用）
            src_node: String(c.src_node || ""),  // 来源节点 id
            src_mats: String(c.src_mats || ""),  // 本次运行各素材节点用的卡片（JSON）
        }));
        const json = JSON.stringify(clean);
        const w = C.findWidget(node, "cards_json");
        if (w && w.value !== json) {
            w.value = json;
            try { w.callback?.(json); } catch (e) { /* 忽略 */ }
        }
        node.__tbCards = clean;
        return clean;
    };

    C.newId = function () {
        return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    };

    // ==================================================================
    // 3. 卡片列表组件
    // ==================================================================
    // 交互约定（2026-10-08 改版）：
    //   [文字卡片]
    //     单击正文        = 就地改这一条的字（直接出光标）
    //     双击正文        = 就地展开成大编辑框（跨整行、更高），点框外/Esc 收起
    //     单击卡头(序号栏)= 选中这一张
    //     Ctrl/Cmd + 单击 = 多选（点哪都算，正文也行）
    //     Shift + 单击    = 从上一张连选到这里
    //   [图片卡片]
    //     双击            = 铺满屏幕看图（滚轮缩放 / ←→ 翻页 / 鼠标滑动对比原图）
    //     单击            = 选中（展开时点图片外任意处 = 收起）
    //   [通用]
    //     ↑ / ↓           = 往前 / 往后挪一位，序号自动重排
    //     ✕               = 删除这一张
    //     卡片右下角手柄  = 拖动统一放大/缩小**所有**卡片（双击恢复默认）
    //
    // 尺寸说明：所有卡片共用一组尺寸（存在隐藏控件 card_size 里，跟着工作流保存）。
    // 卡片宽度写进 CSS 变量 --tb-card-w / --tb-card-h，拖动时只改变量、不重绘，
    // 松手才落盘 —— 这样拖拽过程最顺滑，也不会把节点高度算乱。
    const CARD_W_DEF = 170;
    const CARD_H_DEF = 132;
    const CARD_W_MIN = 110;
    const CARD_W_MAX = 480;
    const CARD_H_MIN = 80;
    const CARD_H_MAX = 460;

    function _clamp(v, lo, hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /** 读卡片尺寸（所有卡片统一），坏值一律回退默认。 */
    C.getCardSize = function (node) {
        const raw = String(C.getVal(node, "card_size", "") || "");
        const m = raw.match(/(\d+)\s*[x×*]\s*(\d+)/i);
        let w = CARD_W_DEF;
        let h = CARD_H_DEF;
        if (m) {
            w = parseInt(m[1], 10) || w;
            h = parseInt(m[2], 10) || h;
        }
        return { w: _clamp(w, CARD_W_MIN, CARD_W_MAX), h: _clamp(h, CARD_H_MIN, CARD_H_MAX) };
    };

    /** 把尺寸灌进卡片区的 CSS 变量（只动样式，不落盘）。 */
    C.applyCardSize = function (listEl, w, h) {
        if (!listEl) return;
        listEl.style.setProperty("--tb-card-w", Math.round(w) + "px");
        listEl.style.setProperty("--tb-card-h", Math.round(h) + "px");
    };

    /** 写卡片尺寸（落盘到隐藏控件，跟着工作流保存）。 */
    C.setCardSize = function (node, w, h) {
        w = _clamp(Math.round(w), CARD_W_MIN, CARD_W_MAX);
        h = _clamp(Math.round(h), CARD_H_MIN, CARD_H_MAX);
        C.setVal(node, "card_size", w + "x" + h);
        C.applyCardSize(node.__tbListEl, w, h);
        /* 卡片宽度变了 -> 每张卡的高度也得跟着它的比例重算（高度是 px，不吃 CSS 变量） */
        if (C.applyCardHeights) {
            try { C.applyCardHeights(node); } catch (e) { /* 忽略 */ }
        }
        return { w: w, h: h };
    };

    C.CARD_SIZE_DEFAULT = { w: CARD_W_DEF, h: CARD_H_DEF };

    /**
     * 按图片比例自动定卡片高度（2026-11-18 用户要求"图片要整张看全"）。
     *
     * 为什么不是简单把 cover 改成 contain 就完事：
     *   卡片框是统一尺寸（格子才整齐），而参考图多是 3:4、9:16 的竖图，
     *   contain 到 170×132 的横盒子里只剩一条窄缝，看得全但看不清。
     *   所以**框的高度跟着图走**：h = w / 图片宽高比。
     *
     * 用**中位数**而不是第一张：一个节点里混了竖图横图时，取中间的，
     * 保证大多数卡片刚好铺满、少数只留一点底色，不会被某一张怪比例的图带偏。
     *
     * 用户手动拖过手柄（__tbCardHManual）就不再自动改 —— 人工优先。
     * 双击手柄恢复默认时把标记清掉，自动适配重新接管。
     */
    const CARD_H_FIT_MAX = 460;          // 自动适配的高度上限（9:16 竖图在 170 宽下正好 483，留 460 封顶只差几像素、几乎看不出边；再瘦长的图才留底色）
    const CARD_AREA_CAP = 560;           // 卡片区高度硬上限（2026-11-19）：约 2 张竖图高。超出的行靠滚动条看，节点不再被撑到占满整屏
    C.autoFitCardHeight = function (node, key, aspect) {
        if (!node || !(aspect > 0.05) || aspect > 20) return;
        const map = node.__tbAspect || (node.__tbAspect = {});
        if (Math.abs((map[key] || 0) - aspect) < 1e-4) return;   // 这张算过且没变 -> 不重复折腾
        map[key] = aspect;
        if (node.__tbCardHManual) return;            // 用户手动定过大小，别抢方向盘
        /* 只统计**当前这个节点现有卡片**的比例（键是图片路径，换图/换节点都不会串），
           2026-11-18 的坑：以前用卡片 id 当键，ComfyUI 复用 node 实例时旧 id 留在表里，
           中位数被幽灵数据带偏，算出来的高度不是这批图的。 */
        const cards = C.getCards(node) || [];
        const arr = cards.map((c) => map[c.path])
            .filter((v) => v > 0.05 && v < 20)
            .sort((a, b) => a - b);
        if (!arr.length) return;
        if (arr.length < Math.ceil(cards.length / 2)) return;   // 图还没加载出一半，先别定高度
        const med = arr[Math.floor(arr.length / 2)];
        const sz = C.getCardSize(node);
        const h = _clamp(Math.round(sz.w / med), CARD_H_MIN, CARD_H_FIT_MAX);
        if (Math.abs(h - sz.h) < 3) return;          // 差几像素不值得重排
        C.setCardSize(node, sz.w, h);
        /* 卡片变高了就该给更清晰的图（档位没变时 refreshCardThumbs 自己会跳过） */
        try { C.refreshCardThumbs(node); } catch (e) { /* 忽略 */ }
        if (C.queueCardHeights) C.queueCardHeights(node);
        else if (C.fitCardsRows) C.fitCardsRows(node);
    };

    /**
     * 每张卡片按**自己**的宽高比定高度（2026-11-18，配合 contain 看全整张图）。
     *
     * 做法：给图片那层设 `aspect-ratio = 宽/高`，卡片高度改成 auto ——
     * 浏览器自己按列宽算出高度，正好跟图片比例一致，contain 于是刚好铺满、不裁不空。
     * 为什么不用 JS 算 px：卡片高度还包含底部那条名字栏，手算经常差十几像素，
     * 横图就会出现"上下各留一圈底色"；交给 aspect-ratio 一次就对。
     *
     * 上限还是 card_size.h（由 autoFitCardHeight / 拖手柄给出）：
     * 9:16 的长图到顶后留一点底色，但绝不会把节点撑成一根柱子。
     * 一个节点里混着竖图和横图时各算各的 —— 竖图顶格、横图自己变矮，都刚好铺满。
     */
    C.applyCardHeights = function (node) {
        const listEl = node && (node.__tbListEl || node.__tbList);
        if (!listEl) return;
        const sz = C.getCardSize(node);
        const map = node.__tbAspect || {};
        const byId = {};
        (C.getCards(node) || []).forEach((c) => { byId[c.id] = c; });
        for (const el of Array.from(listEl.querySelectorAll("[data-card]"))) {
            const wrap = el.querySelector("[data-imgwrap]");
            if (!wrap) continue;
            const card = byId[el.getAttribute("data-card")];
            /* 比例优先取内存里的表（重绘后 <img> 还没 load 也知道该多高，
               不会先缩回默认高度再"跳"一下）；表里没有才看 dataset。 */
            let a = card && card.path ? map[card.path] : NaN;
            if (!(a > 0.05)) {
                const img = el.querySelector("img.tb-thumb-img");
                a = img ? parseFloat(img.dataset.aspect || "") : NaN;
            }
            /* 图片还没 load、dataset 也没比例时，用后端已缓存的原图尺寸兜底（见 queueCardSizes），
               这样卡片在图片加载前就有正确高度，不会出现"先矮后高 -> grid 行高算错 -> 下一行压上来"。 */
            if (!(a > 0.05)) {
                const cached = card && card.path ? C.cardSizeOf(card.path) : null;
                if (cached && cached[0] > 0 && cached[1] > 0) a = cached[0] / cached[1];
            }
            if (!(a > 0.05) || a > 20) continue;         // 还完全不知道比例 -> 先按默认高度
            /* 高度**算成像素**写死在卡片本身（不是 auto）：
               auto 要靠图片异步 load 撑高，三张图 load 时间错开时，grid 会先按矮的那张
               算行高，先把下一行摆上来，等高图 load 完就把上一行盖住了
               （2026-11-18 用户截图"第 3 张压在 1、2 张上"，2026-11-19 复现）。
               写死像素后行高一次算对，跟图片何时 load 无关。clientWidth 是布局像素、
               不吃画布缩放，用它算最稳。 */
            const w = wrap.clientWidth || sz.w;
            const h = _clamp(Math.round(w / a), CARD_H_MIN, sz.h);
            if (wrap.style.aspectRatio) wrap.style.aspectRatio = "";
            if (wrap.style.flex !== "0 0 auto") wrap.style.flex = "0 0 auto";
            if (wrap.style.height !== h + "px") wrap.style.height = h + "px";
            const bar = el.querySelector("[data-tb-bar]");
            const barH = bar ? (bar.offsetHeight || 20) : 20;
            const totalH = Math.round(h + barH) + "px";
            if (el.style.height !== totalH) el.style.height = totalH;
        }
    };

    /**
     * 把「按比例定高 + 节点高度自适应」合并到下一帧做一次。
     * 一百张图一起加载时，每张都同步跑一遍 DOM 遍历会明显卡顿 —— 攒一帧只算一次。
     */
    C.queueCardHeights = function (node) {
        if (!node || node.__tbFitQueued) return;
        node.__tbFitQueued = true;
        const run = () => {
            node.__tbFitQueued = false;
            try {
                C.applyCardHeights(node);
                if (C.fitCardsRows) C.fitCardsRows(node);
            } catch (e) { /* 忽略 */ }
        };
        if (window.requestAnimationFrame) requestAnimationFrame(run); else setTimeout(run, 16);
    };

    /**
     * 卡片名字旁边那个「608×1728」（2026-11-18）。
     *
     * 尺寸**必须问后端**：卡片里加载的是缩略图（长边 200~1024），
     * <img>.naturalWidth 拿到的是缩略图尺寸 —— 直接显示会变成「101×288」，
     * 跟用户磁盘上的图对不上。后端走 image_size()，PIL 只读文件头，几毫秒一张。
     *
     * 结果缓存在 C._imgSize（整个会话共用，同一张图不重复问），
     * 按批 60 张发一次请求，一百张卡片也就两三个请求。
     */
    const _imgSize = {};                       // path -> [w, h]
    C._imgSize = _imgSize;
    C.cardSizeOf = function (path) {
        return (path && _imgSize[path]) || null;
    };

    function _paintSizeLabels(node) {
        const listEl = node && (node.__tbListEl || node.__tbList);
        if (!listEl) return;
        const byId = {};
        (C.getCards(node) || []).forEach((c) => { byId[c.id] = c; });
        for (const el of Array.from(listEl.querySelectorAll("[data-card]"))) {
            const card = byId[el.getAttribute("data-card")];
            const sz = card && C.cardSizeOf(card.path);
            if (!sz) continue;
            const dim = el.querySelector("[data-dim]");
            if (!dim) continue;
            const txt = sz[0] + "×" + sz[1];
            if (dim.textContent !== txt) {
                dim.textContent = txt;
                dim.title = "原图尺寸 " + txt + " 像素";
            }
        }
    }

    C.queueCardSizes = function (node) {
        if (!node) return;
        if (node.__tbSizeTimer) clearTimeout(node.__tbSizeTimer);
        node.__tbSizeTimer = setTimeout(async () => {
            node.__tbSizeTimer = null;
            try {
                const cards = C.getCards(node) || [];
                const need = [];
                for (const c of cards) {
                    if (c.path && !_imgSize[c.path] && !need.includes(c.path)) need.push(c.path);
                }
                _paintSizeLabels(node);
                if (!need.length) return;
                /* 用**现有的** /txt_buchi/scan（传 paths 就是"只查这几张"，返回里带 w/h）。
                   不新开接口：老后端也有这条，用户不用为了看尺寸重启 ComfyUI。 */
                for (let i = 0; i < need.length; i += 60) {
                    const chunk = need.slice(i, i + 60);
                    const r = await C.postJSON("/txt_buchi/scan", { paths: chunk, kind: "image", recursive: false });
                    (r && r.files || []).forEach((f) => {
                        if (f && f.path && f.w > 0 && f.h > 0) _imgSize[f.path] = [f.w, f.h];
                    });
                    _paintSizeLabels(node);
                    /* 尺寸缓存到位 -> 立刻按真实比例把卡片高度定死（图片还没 load 也照算），
                       避免异步 load 造成"先矮后高 -> 下一行压上来"的重叠。
                       applyCardHeights 幂等，重复调用无副作用。 */
                    C.applyCardHeights(node);
                }
            } catch (e) { /* 老后端没这条路由：不显示尺寸，卡片其余功能不受影响 */ }
        }, 160);
    };

    C.buildCardPanel = function (node, opts) {
        const kind = opts.kind || "text";          // "text" | "image"
        const onChange = opts.onChange || function () {};
        const listEl = document.createElement("div");
        // 卡片区排版：
        //   · 列宽 = 卡片尺寸变量 --tb-card-w（用户拖出来的），外面套一层 min(100%, …)，
        //     兜住"节点比卡片设定值还窄"的情况 —— 只缩不溢出，绝不横向戳出节点。
        //   · justify-content:start：卡片贴左排，不用 1fr 拉伸（拉伸会让设定尺寸失真）。
        //   · 节点拉宽 -> 每行自动多放几张；收窄 -> 自动折回。这一层仍然"跟随节点尺寸"。
        listEl.style.cssText = [
            "box-sizing:border-box",
            "display:grid",
            kind === "text"
                ? "grid-template-columns:1fr"
                : "grid-template-columns:repeat(auto-fill,minmax(min(100%,145px),1fr))",
            "justify-content:start",
            "gap:6px",
            "align-content:start", "align-items:start",
            "min-width:0",
            "padding:6px", "border-radius:6px",
            // 同样必须**不透明**（见 C.platformNodeBg 的注释）：
            // 卡片框占的是面板里最大一块，透光的话别的节点画的图会直接糊在卡片上。
            "background:" + C.panelBg(node, "rgba(127,127,140,0.07)"),
            "border:1px solid rgba(127,127,140,0.22)",
            "overflow-y:auto", "overflow-x:hidden",
        ].join(";");
        listEl.className = "tb-cards";
        // 尺寸变量先灌一遍默认值，后面每次渲染 / 拖动都复用同一对变量
        const _sz0 = C.getCardSize(node);
        C.applyCardSize(listEl, _sz0.w, _sz0.h);
        // 高度单独设（不埋进 cssText）：运行时它会被 C.fitFill() 反复改写，
        // 用 style.height 这种"可读可写"的形式，量当前值时才拿得到真数。
        listEl.style.height = (kind === "image" ? "176px" : "164px");
        // 登记为"面板里唯一可伸缩的区域"：节点拉高它就变高；节点拉到最矮它保底 min 值。
        // 具体高度由 C.fitFill() 在每次尺寸变化时算出来（见文件末尾"面板尺寸同步"节）。
        node.__tbFillEl = listEl;
        node.__tbFillMin = kind === "image" ? 132 : 120;
        node.__tbCardsKind = kind;               // 行数自适应只对图片卡片生效（见 C.fitCardsRows）

        // 鼠标点击选中该节点后，在节点任意区域拨动滚轮时，上下滚动卡片列表（同时兼容经典画布与 Nodes 2.0）
        const bindSelectedWheel = () => {
            const host = node.__tbPanel || listEl;
            if (!host || host.__tbSelWheelBound) return;
            host.__tbSelWheelBound = true;

            const onDocDown = (e) => {
                node.__tbWheelActive = host.contains(e.target);
            };
            const onWinWheel = (e) => {
                if (e.ctrlKey || e.metaKey) return;
                if (!host.isConnected) {
                    window.removeEventListener("pointerdown", onDocDown, true);
                    window.removeEventListener("wheel", onWinWheel, true);
                    return;
                }
                if (!host.contains(e.target)) return;
                const selected = !!(
                    node.__tbWheelActive ||
                    node.is_selected ||
                    app?.canvas?.selected_nodes?.[node.id] ||
                    host.closest?.(".selected, .lg-node-selected, [data-selected='true']")
                );
                if (!selected) return;
                const sc = node.__tbFillEl || listEl;
                if (!sc || sc.scrollHeight <= sc.clientHeight) return;
                e.stopImmediatePropagation();
                e.stopPropagation();
                e.preventDefault();
                sc.scrollTop += e.deltaY;
            };
            window.addEventListener("pointerdown", onDocDown, true);
            window.addEventListener("wheel", onWinWheel, { capture: true, passive: false });
        };
        bindSelectedWheel();
        setTimeout(bindSelectedWheel, 0);

        // 空白区拖拽提示（图片节点用）
        // stopPropagation 很关键：卡片区外面还套着节点面板、再外面是画布，
        // 不挡住的话同一份文件会被"卡片区 + 面板"各收一次（导入两份），
        // 还可能连带触发画布自己的"拖图建 LoadImage 节点"。
        if (kind === "image" && opts.dropHint) {
            listEl.addEventListener("dragover", (e) => {
                e.preventDefault();
                e.stopPropagation();
                listEl.style.borderColor = "rgba(80,160,255,0.9)";
            });
            listEl.addEventListener("dragleave", (e) => {
                e.stopPropagation();
                listEl.style.borderColor = "rgba(127,127,140,0.22)";
            });
            listEl.addEventListener("drop", (e) => {
                e.preventDefault();
                e.stopPropagation();
                listEl.style.borderColor = "rgba(127,127,140,0.22)";
                try { opts.dropHint(e.dataTransfer); } catch (err) { /* 忽略 */ }
            });
        }

        // 事件委托：一次绑定，永久有效（避免每次重绘都绑一遍）
        let lastClickedId = null;
        let rz = null;                                    // 正在拖缩放手柄时的状态

        // ---------------- 展开态（就地放大，不弹窗） ----------------
        const doRender = () => {
            const r = C.renderCards(node, listEl, opts);
            // 图片卡片：卡片数量/宽度变了 -> 按占用行数自动收放卡片区高度
            //（用户手工调整过节点高度的，以人工为准，不再自动改 —— 见 C.fitCardsRows）
            if (kind === "image") C.fitCardsRows(node);
            return r;
        };
        node.__tbRender = doRender;

        node.__tbCloseZoom = function () {
            if (!node.__tbZoomId) return;
            C.flushEditing(node, listEl);                 // 正在改字的先存下来
            node.__tbZoomId = null;
            doRender();
        };

        const openZoom = (id) => {
            if (!id || node.__tbZoomId === id) return;
            C.flushEditing(node, listEl);
            node.__tbZoomId = id;
            doRender();
            try { listEl.querySelector('[data-zoomed="1"]')?.scrollIntoView({ block: "nearest" }); }
            catch (e) { /* 忽略 */ }
        };

        // Esc / ←→ ：只在展开态下接管（文字展开态里方向键要留给光标，所以只对图片生效）
        C.bindZoomKeys(node);

        // 点"展开区域外面"就收起 —— 列表内交给下面的 click，列表外（含画布）这里兜住
        const onDocDown = (e) => {
            if (!node.__tbZoomId) return;
            if (listEl.contains(e.target)) return;
            node.__tbCloseZoom();
        };
        document.addEventListener("pointerdown", onDocDown, true);
        node.__tbDocHandlers = (node.__tbDocHandlers || []).concat(onDocDown);

        // ---------------- 右下角手柄：拖动统一缩放所有卡片 ----------------
        function onRzMove(e) {
            if (!rz) return;
            const dx = e.clientX - rz.x0;
            const dy = e.clientY - rz.y0;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) rz.moved = true;
            rz.w = _clamp(rz.w0 + dx, CARD_W_MIN, CARD_W_MAX);
            rz.h = _clamp(rz.h0 + dy, CARD_H_MIN, CARD_H_MAX);
            // 拖动过程只改 CSS 变量：不重绘、不落盘，最顺滑，也不会把节点高度算乱
            C.applyCardSize(rz.listEl, rz.w, rz.h);
        }

        function onRzUp() {
            document.removeEventListener("pointermove", onRzMove, true);
            document.removeEventListener("pointerup", onRzUp, true);
            document.removeEventListener("pointercancel", onRzUp, true);
            if (!rz) return;
            const cur = rz;
            rz = null;
            if (cur.moved) {                              // 只有真拖动过才落盘（纯点击不算）
                C.setCardSize(cur.node, cur.w, cur.h);
                /* 拖过手柄 = 人工定尺寸：以后别再按图片比例自动改高度（2026-11-18） */
                if (Math.abs(cur.h - cur.h0) > 2) {
                    cur.node.__tbCardHManual = true;
                    try {
                        cur.node.properties = cur.node.properties || {};
                        cur.node.properties.tbCardHManual = true;
                    } catch (e) { /* 忽略 */ }
                }
                C.updateNodeHeight(cur.node, cur.node.__tbPanel);
                /* 卡片变大了就该给更大的图 —— 松手才换，拖动过程里让浏览器先拉伸着顶一下 */
                C.refreshCardThumbs(cur.node);
            }
        }

        listEl.addEventListener("pointerdown", (e) => {
            if (!e.target.closest("[data-act='resize']")) return;
            e.preventDefault();
            e.stopPropagation();
            const sz = C.getCardSize(node);
            rz = { node, listEl, x0: e.clientX, y0: e.clientY,
                   w0: sz.w, h0: sz.h, w: sz.w, h: sz.h, moved: false };
            document.addEventListener("pointermove", onRzMove, true);
            document.addEventListener("pointerup", onRzUp, true);
            document.addEventListener("pointercancel", onRzUp, true);
        });

        // ---------------- 单击 ----------------
        listEl.addEventListener("click", (e) => {
            const cardEl = e.target.closest("[data-card]");
            const multi = e.ctrlKey || e.metaKey;

            // 点展开区外 -> 先收起（结构要重绘，所以打个标记，最后统一重绘）
            let needRedraw = false;
            if (node.__tbZoomId && !e.target.closest("[data-zoomed]")) {
                C.flushEditing(node, listEl);
                node.__tbZoomId = null;
                needRedraw = true;
            }

            if (!cardEl) {
                if (needRedraw) doRender();
                return;
            }
            // 展开中的那张卡片内部：不参与选中（图在里面拖动/缩放，文字在里面打字）。
            // 例外：左上角勾选框 —— 展开着也照样能勾（不然用户得先收起才能选它）。
            if (e.target.closest("[data-zoomed]") && !e.target.closest("[data-act='check']")) return;

            const id = cardEl.getAttribute("data-card");
            const cards = C.getCards(node);
            const selBefore = cards.map((c) => !!c.selected);   // 联动要靠"变化前"的状态

            // 删除
            if (e.target.closest("[data-act='del']")) {
                e.stopPropagation();
                const left = cards.filter((c) => c.id !== id);
                C.setCards(node, left);
                C.renderCards(node, listEl, opts);
                onChange(left);
                return;
            }
            // 上移 / 下移
            const mv = e.target.closest("[data-act='up'], [data-act='down']");
            if (mv) {
                e.stopPropagation();
                const dir = mv.getAttribute("data-act") === "up" ? -1 : 1;
                const i = cards.findIndex((c) => c.id === id);
                const j = i + dir;
                if (i >= 0 && j >= 0 && j < cards.length) {
                    const t = cards[i];
                    cards[i] = cards[j];
                    cards[j] = t;
                    C.setCards(node, cards);
                    C.renderCards(node, listEl, opts);
                    onChange(cards);
                }
                return;
            }

            // 卡片上除按钮外的任何位置（卡头 / 正文 / 空白）= 选中。
            // 改字请双击卡片（用户指定：单击选中、双击修改 —— 想选中时不会误进编辑）。
            //
            // Shift 连选的起点存**节点上**（node.__tbAnchorId），不再只放这个闭包里：
            //   ① 节点被重绘 / 重新挂载时不丢；② 两个节点各算各的，不会串。
            const anchorId = node.__tbAnchorId || lastClickedId;
            const r = C.pickSelection(cards, id, {
                // 左上角勾选框：只切换这一张，其它已经勾上的原样不动
                //（用户 2026-10-30 要求：「素材卡左上角有一个空框，点上就是选中」）。
                // 和"点卡片本体"不是一个语义：那个是单选，别合并。
                check: !!e.target.closest("[data-act='check']"),
                multi: multi,
                shift: e.shiftKey,
            }, anchorId);
            cards.forEach((c, i) => { c.selected = !!r.sel[i]; });
            node.__tbAnchorId = r.anchor;
            lastClickedId = r.anchor;
            C.setCards(node, cards);
            node.__tbLastCardId = id;   // Ctrl+C 复制用：记住最近点过的那张

            // 勾选联动：开着批量配对时，把这次的勾选变化也同步到配对节点（双向）。
            // 只在两边都开了「批量配对输出」时才生效，普通勾选完全不受影响。
            // ⚠ 不弹提醒：个别卡在对面配不上就不联动而已（linkPairSelection 的返回值
            //   里有 unmatched 计数，想看细节可以打日志）。
            //   （用户 2026-10-13：这条提醒去掉 —— 联动本来就是"能配上就配上"，弹条反而吵。）
            try {
                C.linkPairSelection(node, selBefore);
            } catch (err) {
                console.warn("[batch-Buchi] 勾选联动出错", err);
            }

            if (needRedraw) doRender();
            else C.updateCardSelection(listEl, cards);
            onChange(cards);
        });

        // ---------------- 右键：另存图片（2026-10-11） ----------------
        // 只对图片卡片接管：浏览器原生右键一次只能存鼠标指的那一张、而且存的是缩略图；
        // 这里换成"另存选中的 N 张 / 这一张 / 全部 + 复制路径"（见 C.saveImages）。
        // 卡片区空白处右键不拦，还给画布。
        if (kind === "image") {
            listEl.addEventListener("contextmenu", (e) => {
                const cardEl = e.target.closest("[data-card]");
                if (!cardEl) return;
                e.preventDefault();
                e.stopPropagation();
                const id = cardEl.getAttribute("data-card");
                const card = C.getCards(node).find((c) => c.id === id);
                if (card) _imageCardMenu(node, card, e);
            });
        }

        // ---------------- 双击 ----------------
        listEl.addEventListener("dblclick", (e) => {
            // 双击缩放手柄 = 卡片大小恢复默认
            if (e.target.closest("[data-act='resize']")) {
                e.stopPropagation();
                e.preventDefault();
                /* 恢复默认 = 交回给"按图片比例自动适配"（清掉人工标记，2026-11-18） */
                node.__tbCardHManual = false;
                node.__tbAspect = {};
                try {
                    if (node.properties) delete node.properties.tbCardHManual;
                } catch (err) { /* 忽略 */ }
                C.setCardSize(node, C.CARD_SIZE_DEFAULT.w, C.CARD_SIZE_DEFAULT.h);
                C.updateNodeHeight(node, node.__tbPanel);
                C.refreshCardThumbs(node);          // 缩回默认就把图也换回小档，省内存
                C.toast(node, "卡片大小已恢复默认（" + C.CARD_SIZE_DEFAULT.w + " × " + C.CARD_SIZE_DEFAULT.h + "）", "ok");
                return;
            }

            const cardEl = e.target.closest("[data-card]");
            if (!cardEl) return;
            const id = cardEl.getAttribute("data-card");

            // 已经展开着这张（只有文字卡片会进这里）：再双击就是"收起"
            if (node.__tbZoomId === id) {
                if (e.target.closest("[data-act]")) return;        // ↑↓✕ 上的双击不当收起
                if (e.target.closest("[data-body]")) {
                    return;                                        // 双击正文 = 选词，不收起
                }
                // 双击标题栏 / 信息条 = 收起（跟"点外面"一个效果）
                e.stopPropagation();
                C.flushEditing(node, listEl);
                node.__tbZoomId = null;
                doRender();
                return;
            }

            if (kind === "image") {
                // 图片：双击 = 铺到**屏幕上**放大看。
                // 原来是在节点里就地展开，节点就那么大，长图 / 细节根本看不清（用户反馈）。
                if (e.target.closest("[data-act]")) return;
                e.stopPropagation();
                e.preventDefault();
                C.openImageViewer(node, id);
                return;
            }

            // 文字卡片：双击卡片任意位置 = 就地展开成大编辑框改字
            if (e.target.closest("[data-act]")) return;
            e.stopPropagation();
            e.preventDefault();
            openZoom(id);
        });

        node.__tbListEl = listEl;
        node.__tbList = listEl;        // 两个节点 JS 习惯用 __tbList，统一指向同一个元素
        return listEl;
    };

    /** 把"正在编辑的那条"落回卡片（展开 / 收起 / 关节点前先调一次）。 */
    C.flushEditing = function (node, listEl) {
        if (!listEl) return;
        const ta = listEl.querySelector("textarea[data-tbedit]");
        if (!ta) return;
        const id = ta.getAttribute("data-body");
        const cards = C.getCards(node);
        const card = cards.find((c) => c.id === id);
        if (!card) return;
        const v = String(ta.value == null ? "" : ta.value);
        if (v !== card.text) { card.text = v; C.setCards(node, cards); }
    };

    /**
     * 文字卡片"展开大编辑框"态下的键盘：Esc 收起。
     * （展开态里方向键要留给光标，所以不绑方向键。
     *   图片卡片早就不搞就地展开了 —— 双击直接铺满屏幕，键盘由全屏看图自己管。）
     */
    C.bindZoomKeys = function (node) {
        if (node.__tbKeyHandler) {
            document.removeEventListener("keydown", node.__tbKeyHandler, true);
            node.__tbKeyHandler = null;
        }
        const handler = (e) => {
            if (!node.__tbZoomId) return;
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            C.flushEditing(node, node.__tbListEl);
            node.__tbZoomId = null;
            C.renderCards(node, node.__tbListEl, node.__tbOpts);
        };
        node.__tbKeyHandler = handler;
        document.addEventListener("keydown", handler, true);
    };

    /** 图片展开态里的"复位"入口（由卡片渲染时挂上）。 */
    C._zoomResetters = C._zoomResetters || new WeakMap();

    /**
     * 点完卡片之后，这一批卡片谁选中（纯函数 —— 逻辑集中在这里，方便钉测试）。
     *
     * 四种操作，语义**各不相同**（2026-10-30 定）：
     *   · 点左上角勾选框（check）  = 只切换这一张，其它原样不动 —— 连续多选不用按 Ctrl
     *   · Ctrl / Cmd + 点卡片（multi）= 切换这一张，其它原样不动
     *   · Shift + 点卡片（shift）  = 从"起点那张"到这张，**中间全部选上**，别的取消
     *   · 点卡片本体（都不按）     = 单选，清掉其它
     *
     * Shift 的起点（anchor）**不因 Shift 点击而改变** —— 所以连点第三次仍从最初那张算起。
     * 起点那张被删了（找不到）→ 退化成单选，并把这次点的这张当新起点。
     *
     * @param {Array<{id:string,selected?:boolean}>} cards 按显示顺序
     * @param {string} id      这次点的是哪张
     * @param {{check?:boolean,multi?:boolean,shift?:boolean}} mods
     * @param {string} anchor  Shift 连选的起点（上一张普通点过的）
     * @returns {{sel:boolean[], anchor:string}}
     */
    C.pickSelection = function (cards, id, mods, anchor) {
        const list = Array.isArray(cards) ? cards : [];
        const out = list.map((c) => !!(c && c.selected));
        const idx = list.findIndex((c) => c && String(c.id) === String(id));
        const m = mods || {};
        if (idx < 0) return { sel: out, anchor: anchor ? String(anchor) : "" };   // 不是卡片，原样返回

        if (m.shift && anchor) {
            const a = list.findIndex((c) => c && String(c.id) === String(anchor));
            if (a >= 0) {
                const lo = Math.min(a, idx), hi = Math.max(a, idx);
                if (m.check) {
                    for (let i = lo; i <= hi; i++) out[i] = true;
                } else {
                    for (let i = 0; i < out.length; i++) out[i] = i >= lo && i <= hi;
                }
                return { sel: out, anchor: String(anchor) };    // 起点不动
            }
        }
        if (m.check || m.multi) {
            out[idx] = !out[idx];
            return { sel: out, anchor: String(id) };
        }
        for (let i = 0; i < out.length; i++) out[i] = (i === idx);
        return { sel: out, anchor: String(id) };
    };

    C.updateCardSelection = function (listEl, cards) {
        const map = {};
        cards.forEach((c) => { map[c.id] = !!c.selected; });
        listEl.querySelectorAll("[data-card]").forEach((el) => {
            const id = el.getAttribute("data-card");
            const on = !!map[id];
            el.style.outline = on ? "2px solid #4a90d9" : "1px solid rgba(127,127,140,0.3)";
            el.style.background = on ? "rgba(74,144,217,0.14)" : "var(--comfy-input-bg,#fff)";
            const cap = el.querySelector("[data-numcap='1']");
            if (cap) {
                cap.style.background = on ? "#4a90d9" : "rgba(127,127,140,0.16)";
                cap.style.color = on ? "#fff" : "var(--descrip-text,#999)";
                cap.style.borderColor = on ? "#4a90d9" : "rgba(127,127,140,0.35)";
            } else {
                _paintCheck(el.querySelector("[data-act='check']"), on);   // 左上角那个框跟着走
            }
        });
    };

    /** 展开的卡片撑多高：跟着卡片区的实际高度走 —— 太小看不清，太大没意义。 */
    C.zoomHeight = function (listEl) {
        const avail = (listEl && listEl.clientHeight) || 200;
        return Math.round(_clamp(avail * 1.7, 240, 460));
    };

    C.renderCards = function (node, listEl, opts) {
        const kind = opts.kind || "text";
        const cards = C.getCards(node);
        node.__tbCards = cards;
        const keepTop = listEl.scrollTop || 0;              // 重绘别把用户的滚动位置弄丢
        listEl.innerHTML = "";

        // 展开的那张被删了就自动收起
        if (node.__tbZoomId && !cards.some((c) => c.id === node.__tbZoomId)) node.__tbZoomId = null;

        if (!cards.length) {
            const empty = document.createElement("div");
            empty.style.cssText = [
                "display:flex", "align-items:center", "justify-content:center",
                "width:100%", "height:100%", "min-height:80px",
                "font-size:11px", "color:var(--descrip-text,#888)",
                "text-align:center", "line-height:1.6", "white-space:pre-wrap",
                "pointer-events:none",
            ].join(";");
            empty.textContent = opts.emptyHint || "（还没有内容）";
            empty.style.gridColumn = "1 / -1";       // 网格布局下横跨整行
            empty.style.alignSelf = "center";
            listEl.appendChild(empty);
            listEl.scrollTop = 0;
            return cards;
        }

        if (kind === "text") {
            const hdr = document.createElement("div");
            hdr.style.cssText = [
                "display:flex", "align-items:center", "gap:6px",
                "padding:2px 6px", "font-size:10px", "font-weight:600",
                "color:var(--descrip-text,#888)", "user-select:none",
                "border-bottom:1px solid rgba(127,127,140,0.22)",
            ].join(";");
            hdr.innerHTML =
                '<span style="flex:0 0 48px;text-align:center">序号</span>' +
                '<span style="flex:0 0 76px">名字</span>' +
                '<span style="flex:1 1 0;min-width:0">提示词</span>' +
                '<span style="flex:0 0 26px;text-align:center">操作</span>';
            listEl.appendChild(hdr);
        }

        const zh = C.zoomHeight(listEl);
        cards.forEach((card, i) => {
            const zoomed = !!node.__tbZoomId && card.id === node.__tbZoomId;
            listEl.appendChild(kind === "image"
                ? C.makeImageCardEl(node, card, i)
                : C.makeTextCardEl(node, card, i, zoomed, zh));
        });
        if (kind === "image") {
            C.applyCardHeights(node);       // 比例已知的卡片立刻按自己的比例定高
            C.queueCardSizes(node);         // 名字旁边补「宽×高」（问后端，见 queueCardSizes）
        }
        C.updateCardSelection(listEl, cards);
        listEl.scrollTop = keepTop;

        // 文字卡片展开后自动把光标放进大编辑框（"双击就能改"的关键一步）
        if (kind === "text" && node.__tbZoomId) {
            const ta = listEl.querySelector("textarea[data-zoomedit]");
            if (ta) {
                try {
                    ta.focus();
                    ta.setSelectionRange(ta.value.length, ta.value.length);
                } catch (e) { /* 忽略 */ }
            }
        }
        return cards;
    };

    function _btn(label, act, extraCss) {
        const b = document.createElement("span");
        b.setAttribute("data-act", act);
        b.textContent = label;
        b.style.cssText = [
            "cursor:pointer", "user-select:none", "padding:0 4px",
            "border-radius:3px", "font-size:10px", "line-height:15px",
            "opacity:.75",
        ].join(";") + (extraCss || "");
        b.addEventListener("pointerdown", (e) => e.stopPropagation());
        return b;
    }

    /**
     * 卡片左上角的勾选框（2026-10-30 用户要求：
     * 「素材卡左上角有一个空框，点上就是选中」）。
     *
     * 语义和**点卡片本体**不一样，这点是重点，别混：
     *   · 点勾选框 = 只切换这一张，**不动**其它已经勾上的（多选不用一直按 Ctrl）；
     *   · 点卡片本体 = 单选（清掉其它）；
     *   · Ctrl / Cmd + 点卡片 = 切换这一张；
     *   · Shift + 点卡片 = 从上一张点过的，到这张，中间的**全部**选上。
     * 点击行为统一由卡片区的 click 委托处理（看 `[data-act='check']` 分支），这里只管长相。
     *
     * data-on-img = 压在图片上（未选中的框用半透明白边 + 暗底，免得在浅色照片里看不见）。
     */
    function _checkBox(on, onImg) {
        const b = document.createElement("span");
        b.setAttribute("data-act", "check");
        if (onImg) b.setAttribute("data-on-img", "1");
        b.title = "勾选这一张（再点一下取消）\nShift + 点另一张：把中间全部选上";
        b.style.cssText = [
            "position:relative", "z-index:6", "flex:0 0 auto",
            "width:22px", "height:22px", "box-sizing:border-box",
            "border-radius:4px", "border:1.5px solid rgba(127,127,140,0.85)",
            "cursor:pointer", "user-select:none",
            "display:inline-flex", "align-items:center", "justify-content:center",
            "font-size:15px", "font-weight:700", "line-height:1",
            "color:#fff", "background:transparent",
        ].join(";");
        _paintCheck(b, on);
        return b;
    }

    /** 勾选框的"选中 / 未选"长相（重绘后由 C.updateCardSelection 统一刷）。 */
    function _paintCheck(b, on) {
        if (!b) return;
        const dark = b.getAttribute("data-on-img") === "1";
        b.textContent = on ? "✓" : "";
        b.style.background = on ? "#4a90d9" : (dark ? "rgba(0,0,0,0.45)" : "transparent");
        b.style.borderColor = on ? "#4a90d9" : (dark ? "rgba(255,255,255,0.9)" : "rgba(127,127,140,0.75)");
    }

    /**
     * 卡片右下角的缩放手柄。
     * 拖动 = 所有卡片一起变大/变小（尺寸统一，所以拖哪张都一样）；
     * 双击 = 恢复默认大小。
     * 注意：**不要**在这里 stopPropagation —— 拖拽逻辑挂在卡片区的 pointerdown 委托上。
     */
    function _resizeHandle() {
        const h = document.createElement("div");
        h.setAttribute("data-act", "resize");
        h.title = "拖动：所有卡片一起放大 / 缩小\n双击：恢复默认大小";
        h.style.cssText = [
            "position:absolute", "right:1px", "bottom:1px",
            "width:11px", "height:11px", "z-index:4",
            "cursor:nwse-resize", "opacity:.75",
            "border-radius:0 0 4px 0",
            "background:repeating-linear-gradient(135deg,"
                + "rgba(127,127,140,0.85) 0 1.5px, transparent 1.5px 4px)",
        ].join(";");
        return h;
    }

    C.makeTextCardEl = function (node, card, i) {
        const el = document.createElement("div");
        el.setAttribute("data-card", card.id);
        el.style.cssText = [
            "position:relative",
            "box-sizing:border-box", "border-radius:5px", "padding:5px 6px",
            "display:flex", "flex-direction:row", "align-items:stretch", "gap:6px",
            "background:var(--comfy-input-bg,#fff)",
            "outline:1px solid rgba(127,127,140,0.3)",
            "font-size:11px", "line-height:1.45",
            "color:var(--input-text,#222)",
            "width:100%", "min-width:0",
        ].join(";");

        // 左侧：一体化双区胶囊 [ 1 | ▾ ]（点左边数字切换选中，点右边箭头调序）
        const left = document.createElement("div");
        left.setAttribute("data-head", card.id);
        left.style.cssText = "display:flex;align-items:center;justify-content:center;flex:0 0 48px;user-select:none";
        const cap = document.createElement("div");
        cap.setAttribute("data-numcap", "1");
        cap.style.cssText = [
            "display:inline-flex", "align-items:center", "width:46px", "height:26px",
            "border-radius:13px", "overflow:hidden", "box-sizing:border-box",
            "border:1px solid " + (card.selected ? "#4a90d9" : "rgba(127,127,140,0.35)"),
            "background:" + (card.selected ? "#4a90d9" : "rgba(127,127,140,0.16)"),
            "color:" + (card.selected ? "#fff" : "var(--descrip-text,#999)"),
        ].join(";");
        const no = document.createElement("div");
        no.setAttribute("data-act", "check");
        no.textContent = String(i + 1);
        no.title = "点击数字切换选中状态";
        no.style.cssText = "flex:1 1 auto;height:100%;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;cursor:pointer";

        const ordWrap = document.createElement("div");
        ordWrap.style.cssText = "position:relative;flex:0 0 18px;height:100%;display:flex;align-items:center;justify-content:center;border-left:1px solid rgba(255,255,255,0.22)";
        const arrow = document.createElement("span");
        arrow.textContent = "▾";
        arrow.style.cssText = "font-size:10px;opacity:.85;pointer-events:none;line-height:1";
        const ordSel = document.createElement("select");
        ordSel.title = "调整顺序：选几，这一行就搬到第几位";
        ordSel.style.cssText = "position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer";
        const totalCards = (node.__tbCards || C.getCards(node) || []).length || 1;
        for (let k = 1; k <= totalCards; k++) {
            const opt = document.createElement("option");
            opt.value = String(k);
            opt.textContent = String(k);
            opt.style.cssText = "background:#222;color:#eee";
            if (k === i + 1) opt.selected = true;
            ordSel.appendChild(opt);
        }
        ordSel.addEventListener("change", () => {
            const targetIdx = Math.max(0, Math.min(totalCards - 1, (parseInt(ordSel.value, 10) || (i + 1)) - 1));
            if (targetIdx === i) return;
            const cs = C.getCards(node);
            if (i < 0 || i >= cs.length) return;
            const [moved] = cs.splice(i, 1);
            cs.splice(targetIdx, 0, moved);
            C.setCards(node, cs);
            if (node.__tbList && node.__tbOpts) C.renderCards(node, node.__tbList, node.__tbOpts);
            if (node.__tbOpts && typeof node.__tbOpts.onChange === "function") node.__tbOpts.onChange();
        });
        ["pointerdown", "mousedown", "click", "dblclick"].forEach((ev) => ordSel.addEventListener(ev, (e) => e.stopPropagation()));
        ordWrap.append(arrow, ordSel);
        cap.append(no, ordWrap);
        left.appendChild(cap);
        el.appendChild(left);

        const stopInp = (inp) => {
            ["pointerdown", "click", "dblclick", "keydown"].forEach((ev) => {
                inp.addEventListener(ev, (e) => e.stopPropagation());
            });
        };

        // 框1：名字（与提示词框等高，支持自动换行）
        const nm = document.createElement("textarea");
        nm.setAttribute("data-cardname", card.id);
        nm.value = card.name || "";
        nm.placeholder = "名字";
        nm.spellcheck = false;
        nm.style.cssText = [
            "flex:0 0 76px", "min-width:0", "box-sizing:border-box", "align-self:stretch",
            "height:68px", "border:1px solid rgba(127,127,140,0.28)", "border-radius:4px", "outline:none",
            "background:rgba(127,127,140,0.06)", "padding:5px 4px", "resize:none", "overflow-y:auto",
            "font:inherit", "font-size:13px", "font-weight:700", "line-height:1.35", "text-align:center",
            "word-break:break-all", "color:var(--input-text,#222)",
        ].join(";");
        nm.addEventListener("input", () => {
            const cards = C.getCards(node);
            const c = cards.find((x) => x.id === card.id);
            if (!c) return;
            const v = String(nm.value == null ? "" : nm.value);
            if (v !== c.name) { c.name = v; C.setCards(node, cards); }
        });
        stopInp(nm);
        el.appendChild(nm);

        const taCss = [
            "flex:1 1 0", "min-width:0", "height:68px", "box-sizing:border-box",
            "border:1px solid rgba(127,127,140,0.28)", "border-radius:4px", "outline:none",
            "background:rgba(127,127,140,0.05)", "padding:5px 7px",
            "font:inherit", "font-size:13px", "line-height:1.5",
            "color:var(--input-text,#222)", "resize:vertical",
        ].join(";");

        // 框2：提示词（绑定 card.text）
        const taZh = document.createElement("textarea");
        taZh.setAttribute("data-body", card.id);
        taZh.setAttribute("data-tbedit", "1");
        taZh.value = card.text || "";
        taZh.placeholder = "输入提示词…";
        taZh.spellcheck = false;
        taZh.style.cssText = taCss;
        stopInp(taZh);

        taZh.addEventListener("input", () => {
            const cards = C.getCards(node);
            const c = cards.find((x) => x.id === card.id);
            if (!c) return;
            const v = String(taZh.value == null ? "" : taZh.value);
            if (v !== c.text) { c.text = v; C.setCards(node, cards); }
        });

        // 点击「大」弹出轻量悬浮编辑窗（无黑幕遮罩，不遮挡后方工作流，可拖动）
        const openZoomEditor = (sourceTa, langLabel, anchorEl) => {
            const old = document.getElementById("tb-text-zoom-modal");
            if (old) old.remove();

            const box = document.createElement("div");
            box.id = "tb-text-zoom-modal";
            const w = Math.min(780, Math.round(window.innerWidth * 0.85));
            const hEst = 500;
            let left = Math.round((window.innerWidth - w) / 2);
            let top = Math.round((window.innerHeight - hEst) / 2);
            if (anchorEl && anchorEl.getBoundingClientRect) {
                const rc = anchorEl.getBoundingClientRect();
                left = Math.max(12, Math.min(window.innerWidth - w - 12, Math.round(rc.right - w)));
                top = Math.max(12, Math.min(window.innerHeight - hEst - 12, Math.round(rc.top - 40)));
            }
            box.style.cssText = [
                "position:fixed", `left:${left}px`, `top:${top}px`, `width:${w}px`,
                "z-index:100050", "max-height:85vh",
                "background:var(--comfy-menu-bg,#1e1e24)", "color:var(--input-text,#eee)",
                "border:1px solid rgba(74,144,217,0.55)", "border-radius:10px",
                "box-shadow:0 10px 32px rgba(0,0,0,0.45)",
                "display:flex", "flex-direction:column", "overflow:hidden",
            ].join(";");

            const head = document.createElement("div");
            head.style.cssText = [
                "display:flex", "align-items:center", "justify-content:space-between",
                "padding:10px 14px", "border-bottom:1px solid rgba(127,127,150,0.22)",
                "font-size:14px", "font-weight:700", "user-select:none", "cursor:move",
            ].join(";");
            const titleEl = document.createElement("span");
            const cardName = (nm.value || "").trim();
            titleEl.textContent = "#" + (i + 1) + (cardName ? " " + cardName : "") + " · " + langLabel;
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.textContent = "✕";
            closeBtn.style.cssText = [
                "background:transparent", "border:none", "color:inherit",
                "font-size:15px", "cursor:pointer", "padding:1px 5px", "opacity:0.75",
            ].join(";");
            head.append(titleEl, closeBtn);

            // 标题栏支持拖动
            head.addEventListener("pointerdown", (e) => {
                if (e.target === closeBtn) return;
                e.preventDefault();
                const sx = e.clientX, sy = e.clientY;
                const sl = box.offsetLeft, st = box.offsetTop;
                const onMove = (ev) => {
                    box.style.left = Math.max(8, Math.min(window.innerWidth - 120, sl + ev.clientX - sx)) + "px";
                    box.style.top = Math.max(8, Math.min(window.innerHeight - 80, st + ev.clientY - sy)) + "px";
                };
                const onUp = () => {
                    window.removeEventListener("pointermove", onMove, true);
                    window.removeEventListener("pointerup", onUp, true);
                };
                window.addEventListener("pointermove", onMove, true);
                window.addEventListener("pointerup", onUp, true);
            });

            const bigTa = document.createElement("textarea");
            bigTa.value = sourceTa.value || "";
            bigTa.placeholder = sourceTa.placeholder || "";
            bigTa.spellcheck = false;
            bigTa.style.cssText = [
                "width:100%", "height:400px", "min-height:220px", "max-height:68vh", "box-sizing:border-box",
                "padding:14px 16px", "border:none", "outline:none", "resize:vertical",
                "background:rgba(0,0,0,0.18)", "color:var(--input-text,#eee)",
                "font:inherit", "font-size:17px", "line-height:1.75",
            ].join(";");

            const foot = document.createElement("div");
            foot.style.cssText = [
                "display:flex", "align-items:center", "justify-content:space-between",
                "padding:8px 14px", "border-top:1px solid rgba(127,127,150,0.22)",
                "font-size:12px", "color:var(--descrip-text,#999)",
            ].join(";");
            const countEl = document.createElement("span");
            const updateCount = () => { countEl.textContent = "共 " + bigTa.value.length + " 字 · Esc 或点外部关闭"; };
            updateCount();
            const okBtn = document.createElement("button");
            okBtn.type = "button";
            okBtn.textContent = "完成";
            okBtn.style.cssText = [
                "padding:5px 16px", "border-radius:5px", "cursor:pointer",
                "border:1px solid rgba(74,144,217,0.7)", "background:#4a90d9",
                "color:#fff", "font-size:13px", "font-weight:700",
            ].join(";");
            foot.append(countEl, okBtn);

            const close = () => {
                document.removeEventListener("keydown", onKey, true);
                document.removeEventListener("pointerdown", onOutside, true);
                box.remove();
            };
            const onKey = (e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                }
            };
            const onOutside = (e) => {
                if (!box.contains(e.target)) close();
            };

            bigTa.addEventListener("input", () => {
                sourceTa.value = bigTa.value;
                sourceTa.dispatchEvent(new Event("input", { bubbles: true }));
                updateCount();
            });
            ["pointerdown", "mousedown", "click", "wheel"].forEach((ev) => {
                box.addEventListener(ev, (e) => e.stopPropagation());
            });
            closeBtn.addEventListener("click", close);
            okBtn.addEventListener("click", close);
            document.addEventListener("keydown", onKey, true);
            setTimeout(() => document.addEventListener("pointerdown", onOutside, true), 0);

            box.append(head, bigTa, foot);
            document.body.appendChild(box);
            bigTa.focus();
        };

        el.appendChild(taZh);

        // 右侧：竖排两个按钮，上方 ✕ 删除，下方「大」点击弹出放大编辑
        const ops = document.createElement("div");
        ops.style.cssText = "display:flex;flex-direction:column;align-items:center;justify-content:space-between;align-self:stretch;padding:2px 0;gap:4px;flex:0 0 26px";
        ops.appendChild(_btn("✕", "del", "color:#c0392b;font-weight:700"));
        const zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.textContent = "大";
        zoomBtn.title = "放大弹出编辑提示词";
        zoomBtn.style.cssText = [
            "width:22px", "height:22px", "padding:0", "border-radius:4px",
            "border:1px solid rgba(74,144,217,0.45)", "background:rgba(74,144,217,0.14)",
            "color:#6cb2f5", "font-size:11px", "font-weight:700", "line-height:1",
            "cursor:pointer", "display:flex", "align-items:center", "justify-content:center",
        ].join(";");
        ["pointerdown", "mousedown"].forEach((ev) => zoomBtn.addEventListener(ev, (e) => e.stopPropagation()));
        zoomBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openZoomEditor(taZh, "提示词", zoomBtn);
        });
        ops.appendChild(zoomBtn);
        el.appendChild(ops);

        return el;
    };

    /**
     * 一份「缩放 / 平移」状态（对应**一张**图）。
     *
     * 2026-10-10 从"两张图共用一个变换串"改成"每张图各存一份"，原因是用户提了两条：
     *   · 左右分栏时两张图各在各的栏里 —— 要"鼠标在哪边就缩哪边"，缩左边不能动右边；
     *   · 叠合 / 只看新图时两张图叠在同一块区域 —— 必须同频，否则立刻错位。
     * 状态分开存，由看图器按当前形态决定"各管各的"还是"镜像同步"（见 applyPans）。
     *
     * 字段（显示尺寸 = 图片原始尺寸 × fit × k）：
     *   el     要变换的元素
     *   fit    装进框里的**自适应**比例（只算一次，见 fitToStage）
     *   k      用户缩放倍数（1 = 就是 fit 那个大小）
     *   tx/ty  用户拖动产生的平移（未缩放状态下的像素）
     */
    function _newPanState(el) {
        return { el: el, fit: 1, k: 1, tx: 0, ty: 0 };
    }

    /** 把一份状态写成 CSS transform（缩放锚点是元素自己的中心）。 */
    function _applyPanTransform(s) {
        s.el.style.transform = "translate(-50%,-50%) translate("
            + (Math.round(s.tx * 100) / 100) + "px,"
            + (Math.round(s.ty * 100) / 100) + "px) scale(" + s.k + ")";
    }

    /**
     * 文件读不到时把这张卡片**从节点里删掉**（用户 2026-10-10 要求：
     * "找不到就删掉这个卡片，不要这样显示"）。
     *
     * 为什么要删、而不是留个"读不到"的空壳：卡片框是**跨多次运行一直往后追加**的，
     * 文件被移动 / 改名 / 删除后留着的空壳既看不了、又占着序号，后面按序号配原图
     * 也跟着乱。删掉后走和手动点 ✕ 删除**完全同一条**路径（重绘 + 重算配对计划）。
     */
    C.dropCard = function (node, cardId) {
        const id = String(cardId || "");
        if (!node || !id) return false;
        try {
            const cards = C.getCards(node);
            const left = cards.filter((c) => String(c.id) !== id);
            if (left.length === cards.length) return false;     // 本来就没有这张
            C.setCards(node, left);
            // 交给节点自己收尾（图片节点会重算配对计划 + 重绘 + 刷新状态行）；
            // 万一节点没挂这个钩子，就退到最基本的重绘 / 刷状态。
            if (typeof node.__tbAfterCardChange === "function") {
                node.__tbAfterCardChange();
            } else {
                try { node.__tbRender?.(); } catch (e) { /* 忽略 */ }
                try { node.__tbRefreshStatus?.(); } catch (e) { /* 忽略 */ }
            }
            return true;
        } catch (e) {
            return false;
        }
    };

    // ------------------------------------------------------------------
    // 批量另存图片（图片卡片右键菜单，2026-10-11 新增）
    // ------------------------------------------------------------------
    // 用户反馈原话：「我明明是全选为什么右键保存的时候只能保存一张图？」
    // 根因：节点里那些图是 <img>，右键走的是**浏览器自己的菜单**——
    //   ① 它只认鼠标底下那一张；② 它存下来的是**缩略图**（/txt_buchi/thumb 的压缩图），不是原图。
    // 所以这里自己接管右键，走"选文件夹 -> 后端复制原图"的通道：
    //   · 一次能存你勾选的**全部**张（对应后端 /txt_buchi/save_images）；
    //   · 拷的是磁盘上的**原始文件**，文件名保持原样；
    //   · 目标文件夹已有同名文件时自动加 -1 -2，**绝不覆盖**（用户 2026-10-11 定）。
    /**
     * 把一批卡片对应的原图另存到用户选的文件夹。
     * 取消文件夹选择 / 没勾任何一张，都只给一句中文提示，不抛错。
     */
    C.saveImages = async function (node, cards) {
        const list = (cards || []).filter((x) => x && x.path);
        if (!list.length) {
            C.toast(node, "这些卡片没有可保存的图片（文件路径是空的）。", "warn");
            return;
        }
        try {
            const r = await C.postJSON("/txt_buchi/pick", {
                mode: "dir",
                title: "选择保存到哪个文件夹（共 " + list.length + " 张图）",
            });
            if (!r || !r.ok) {
                if (!(r && r.canceled)) C.toast(node, (r && r.error) || "没有选中文件夹。", "warn");
                return;
            }
            const dir = (r.paths || [])[0] || "";
            if (!dir) { C.toast(node, "没有选中文件夹。", "warn"); return; }

            const res = await C.postJSON("/txt_buchi/save_images", {
                dir: dir,
                items: list.map((x) => ({ path: x.path, name: x.name || "" })),
            });
            const n = (res && res.count) || 0;
            const errN = ((res && res.errors) || []).length;
            if (n > 0) {
                C.toast(node, "已另存 " + n + " 张到：\n" + dir
                    + (errN ? "\n（另有 " + errN + " 张没存成功）" : ""),
                    errN ? "warn" : "ok");
            } else {
                C.toast(node, (res && res.error)
                    || ("没能保存成功" + (errN ? "（" + errN + " 张失败）" : "。")), "err");
            }
        } catch (e) {
            C.toast(node, "保存失败：" + ((e && e.message) || e), "err");
        }
    };

    /**
     * 卡片开始拖动时，往 dataTransfer 里塞什么（2026-10-12 加）。
     *
     * 四条数据一起写，谁认哪条用哪条：
     *   ① application/x-txt-buchi-cards —— 本插件自己的图片节点认它。值里是**本地路径**，
     *      拖过去就是"路径直传"：不过网、不重复保存、原图无损；
     *   ② text/uri-list + text/html（<img src=…>）—— ComfyUI 资产面板等认图片地址的地方；
     *   ③ text/plain（一行一个绝对地址）—— 兜底：粘到浏览器地址栏 / 别的应用也能用。
     *
     * 拖的那张在勾选集合里 -> 拖整组勾选的；否则只拖这一张（和单选的手感一致）。
     */
    C.fillCardDragData = function (node, card, e) {
        const dt = e && e.dataTransfer;
        if (!dt || !card || !card.path) return;
        const all = (C.getCards(node) || []).filter((x) => x && x.path);
        const sel = all.filter((x) => x.selected);
        const list = (sel.length && sel.some((x) => x.id === card.id)) ? sel : [card];

        const payload = {
            v: 1,
            items: list.map((x) => ({ path: x.path, name: x.name || "", fp: x.fp || "" })),
        };
        const urls = list.map((x) => C.cardAbsURL(x.path));
        try { dt.setData("application/x-txt-buchi-cards", JSON.stringify(payload)); } catch (err) { /* 忽略 */ }
        try { dt.setData("text/uri-list", urls.join("\r\n")); } catch (err) { /* 忽略 */ }
        try { dt.setData("text/html", urls.map((u) => '<img src="' + u + '">').join("")); } catch (err) { /* 忽略 */ }
        try { dt.setData("text/plain", urls.join("\n")); } catch (err) { /* 忽略 */ }
        try { dt.effectAllowed = "copy"; } catch (err) { /* 忽略 */ }
    };

    /** 把图片字节转成 PNG（浏览器剪贴板只收 image/png；原图是 jpg/webp 时靠它转）。 */
    function _toPngBlob(path) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                try {
                    const cv = document.createElement("canvas");
                    cv.width = img.naturalWidth || img.width;
                    cv.height = img.naturalHeight || img.height;
                    cv.getContext("2d").drawImage(img, 0, 0);
                    cv.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob 失败"))), "image/png");
                } catch (err) { reject(err); }
            };
            img.onerror = () => reject(new Error("图片读不到"));
            img.src = C.fullURL(path);
        });
    }

    /**
     * 复制卡片图到剪贴板（2026-10-12 加；Ctrl+C 和右键菜单共用）。
     *
     * 剪贴板里同时塞两种格式：
     *   · image/png  —— **第一张**的真图字节。这样能贴到任何支持贴图的地方
     *                  （另一个图片节点的卡片框、画图软件、聊天窗口…）。
     *                  浏览器的剪贴板一次只认一张图，多张只能靠下面这条带。
     *   · text/plain —— 全部 N 张的**绝对地址，一行一个**。
     *                  本插件自己的图片节点 Ctrl+V 时优先认它 -> N 张一次性全贴进来。
     *
     * 写失败（浏览器老 / 没授权 / 非安全上下文）-> 退回只写文本地址，多张仍然能贴进本插件。
     */
    C.copyCards = async function (node, cards) {
        const list = (cards || []).filter((x) => x && x.path);
        if (!list.length) { C.toast(node, "这些卡片没有可复制的图片。", "warn"); return false; }

        const urls = list.map((x) => C.cardAbsURL(x.path));
        let ok = false;
        try {
            if (navigator.clipboard && navigator.clipboard.write
                && typeof ClipboardItem !== "undefined") {
                let blob = null;
                try {
                    const r = await fetch(C.fullURL(list[0].path), { cache: "no-store" });
                    const raw = await r.blob();
                    blob = /^image\/png$/i.test(raw.type || "") ? raw : await _toPngBlob(list[0].path);
                } catch (e) { blob = null; }
                const parts = { "text/plain": new Blob([urls.join("\n")], { type: "text/plain" }) };
                if (blob) parts["image/png"] = blob;
                await navigator.clipboard.write([new ClipboardItem(parts)]);
                ok = true;
            }
        } catch (e) { ok = false; }
        if (!ok) {
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(urls.join("\n"));
                    ok = true;
                }
            } catch (e) { /* 忽略 */ }
        }
        if (ok) {
            C.toast(node, "已复制 " + list.length + " 张图"
                + "。到另一个图片节点里按 Ctrl+V 就能贴进来。", "ok");
        } else {
            C.toast(node, "复制失败（浏览器不允许写剪贴板）。", "warn");
        }
        return ok;
    };

    /** 复制卡片的文件路径（这些图本来就在本地，复制路径比"另存"更快）。 */
    function _copyCardPath(node, card) {
        const p = String((card && card.path) || "");
        if (!p) { C.toast(node, "这张卡片没有文件路径。", "warn"); return; }
        const fallback = () => C.toast(node, "文件路径：\n" + p, "info");
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(p)
                    .then(() => C.toast(node, "已复制文件路径：\n" + p, "ok"), fallback);
                return;
            }
        } catch (e) { /* 落到下面的兜底提示 */ }
        fallback();
    }

    /**
     * 图片卡片的右键菜单。
     *
     * 2026-11-18 用户定版：菜单固定 5 条，不再按勾选动态增减 —— 位置固定，
     * 闭着眼也知道点第几行。每条的范围都在文字里写明，不再"勾选优先"：
     *   复制          -> 右键的这一张
     *   另存          -> 右键的这一张
     *   另存选中      -> 打了勾的那几张（一张没勾就置灰）
     *   另存全部      -> 节点里所有图（只有 1 张时置灰）
     *   复制路径      -> 右键的这一张的磁盘路径
     */
    function _imageCardMenu(node, card, ev) {
        const cards = C.getCards(node);
        const sel = cards.filter((c) => c.selected);
        const items = [
            { label: "📋 复制这张图", run: () => C.copyCards(node, [card]) },
            { label: "💾 另存这张图…", run: () => C.saveImages(node, [card]) },
            {
                label: sel.length ? "💾 另存选中的 " + sel.length + " 张图…" : "💾 另存选中（未勾选）",
                disabled: !sel.length,
                run: () => sel.length && C.saveImages(node, sel),
            },
            {
                label: cards.length > 1 ? "💾 另存全部 " + cards.length + " 张图…" : "💾 另存全部（仅 1 张）",
                disabled: cards.length < 2,
                run: () => cards.length > 1 && C.saveImages(node, cards),
            },
            { sep: true },
            { label: "📋 复制文件路径", run: () => _copyCardPath(node, card) },
        ];

        C.showMenu((ev && ev.target) || null, items,
            { x: (ev && ev.clientX) || 0, y: (ev && ev.clientY) || 0 });
    }

    /**
     * 图片卡片（网格里的一格）。
     * 这里只渲染**缩略图**；要看清晰的大图请双击 -> C.openImageViewer 铺满屏幕。
     * （原先是"在节点里就地展开"，节点就那么大，长图根本看不清 —— 用户反馈后改成全屏。）
     */
    C.makeImageCardEl = function (node, card, i) {
        const el = document.createElement("div");
        el.setAttribute("data-card", card.id);
        el.style.cssText = [
            "position:relative", "box-sizing:border-box", "border-radius:5px",
            "overflow:hidden", "background:var(--comfy-input-bg,#fff)",
            "outline:1px solid rgba(127,127,140,0.3)",
            "display:flex", "flex-direction:column", "min-width:0",
            "height:var(--tb-card-h," + CARD_H_DEF + "px)",
        ].join(";");

        const imgWrap = document.createElement("div");
        imgWrap.setAttribute("data-imgwrap", card.id);
        imgWrap.title = "双击：铺满屏幕放大看";
        imgWrap.style.cssText = [
            "position:relative", "width:100%", "flex:1 1 auto", "min-height:0",
            "background:rgba(127,127,140,0.12)", "overflow:hidden",
        ].join(";");

        /* 名字后面那个「608×1728」（2026-11-18 用户要求）：
           尺寸必须走**后端**读原图（见 C.cardSizeOf 的注释）—— 卡片里加载的是缩略图，
           <img>.naturalWidth 拿到的是缩略图尺寸，不是原图的。
           名字栏可能比数据晚到，所以先暂存，两边谁后到都能补上。 */
        let dimEl = null;
        let dimText = "";
        const _setDim = (w, h) => {
            if (!(w > 0) || !(h > 0)) return;
            dimText = w + "×" + h;
            if (dimEl) {
                dimEl.textContent = dimText;
                dimEl.title = "原图尺寸 " + dimText + " 像素";
            }
        };
        if (card.path) {
            const cached = C.cardSizeOf(card.path);
            if (cached) _setDim(cached[0], cached[1]);
            const img = document.createElement("img");
            img.className = "tb-thumb-img";
            /* 边长按卡片实际尺寸 × DPR 取（见 thumbEdgeFor 的说明），
               不再写死 200 —— 那样卡片一放大就糊成一片。 */
            const edge = C.thumbEdgeFor(node);
            img.dataset.edge = String(edge);
            img.src = C.thumbURL(card.path, edge, card.fp);
            img.loading = "lazy";
            // 2026-10-12：改成可拖 —— 能把这张图直接拖到**另一个图片批量加载节点**
            // 的卡片框里（也能拖到 ComfyUI 资产面板 / 浏览器）。拖的时候由 dragstart
            // 把"本地路径"写进 dataTransfer（见 C.fillCardDragData）。
            img.draggable = true;
            /* 2026-11-18 用户要求：卡片里要**看全整张图**，不能再被裁掉一截。
               所以是 contain（等比缩放塞满盒子、多出来的地方留底色），
               盒子高度则由 autoFitCardHeight 按图片比例自动调 —— 这样既看全了，
               又不会出现大片白边（盒子比例跟着图片走）。 */
            img.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;cursor:grab";
            // 读不到的处理（用户 2026-10-10 定）：先退一级到全图重试一次，
            // 还是读不到就把这张卡片**删掉** —— 不再显示"读不到"的空壳。
            let loadTries = 0;
            img.addEventListener("error", () => {
                if (loadTries === 0) {
                    loadTries = 1;
                    img.src = C.fullURL(card.path);         // 缩略图失败 -> 换原图再试
                    return;
                }
                C.dropCard(node, card.id);
            });
            imgWrap.appendChild(img);
            /* 图片一加载出来：①记下自己的宽高比 ②按比例把这张卡片的高度定好
               ③顺带让整个节点的高度估算跟着走（见 C.applyCardHeights / C.autoFitCardHeight）。
               complete 有值说明本地缓存命中、load 事件已经错过了，直接算一次。 */
            const _fitNow = () => {
                try {
                    if (!(img.naturalWidth > 0)) return;
                    const a = img.naturalWidth / img.naturalHeight;
                    img.dataset.aspect = String(a);
                    C.autoFitCardHeight(node, card.path, a);
                    C.queueCardHeights(node);        // 攒到下一帧统一算，别一张一张重排
                } catch (e) { /* 忽略 */ }
            };
            if (img.complete) _fitNow();
            img.addEventListener("load", _fitNow);
            // 拖动这张卡片 -> 把本地路径交给对面（另一个 Buchi 节点直接收，见 C.fillCardDragData）
            imgWrap.addEventListener("dragstart", (e) => {
                try { C.fillCardDragData(node, card, e); } catch (err) { /* 忽略 */ }
            });
        }

        // 左上角勾选框（2026-10-30）：imgWrap 之外的卡片根上，绝对定位到左上，
        // 不怕图片把它盖住（图片在 imgWrap 里，勾选框 z-index 6 压在上面）。
        const chk = _checkBox(!!card.selected, true);
        chk.style.position = "absolute";
        chk.style.top = "2px";
        chk.style.left = "2px";
        el.appendChild(chk);

        const _base = card.path ? String(card.path).split(/[\\/]/).pop() : "";
        const _elapsed = (card.elapsed != null && card.elapsed !== "")
            ? card.elapsed
            : (window.__buchiElapsedMap && (window.__buchiElapsedMap[card.name] ?? window.__buchiElapsedMap[_base]));

        const del = _btn("✕", "del");
        del.style.position = "absolute";
        del.style.top = "2px";
        del.style.right = "2px";        del.style.background = "rgba(0,0,0,0.55)";
        del.style.color = "#fff";
        del.style.width = "22px";
        del.style.height = "22px";
        del.style.lineHeight = "22px";
        del.style.fontSize = "14px";
        del.style.borderRadius = "4px";
        del.style.textAlign = "center";
        del.style.opacity = "1";
        del.style.zIndex = "5";
        del.title = "删除这张";
        imgWrap.appendChild(del);

        const bar = document.createElement("div");
        bar.setAttribute("data-tb-bar", "1");
        bar.style.cssText = [
            "display:flex", "align-items:center", "gap:4px",
            "flex:0 0 auto", "padding:2px 4px", "font-size:10px",
        ].join(";");

        const no = document.createElement("span");
        no.textContent = "#" + (i + 1);
        no.style.cssText = "font-weight:700;color:#4a90d9;flex:0 0 auto";

        bar.appendChild(no);

        // 生成耗时：紧跟序号后面，位于尺寸之前（例如 12s）
        if (_elapsed != null && _elapsed !== "" && !Number.isNaN(Number(_elapsed))) {
            const sec = Math.max(0, Math.round(Number(_elapsed)));
            const elpEl = document.createElement("span");
            elpEl.textContent = sec + "s";
            elpEl.title = "生成耗时 " + _elapsed + " 秒";
            elpEl.style.cssText = "font-weight:600;color:#fbbf24;flex:0 0 auto;white-space:nowrap;font-size:10px;";
            bar.appendChild(elpEl);
        }

        /* 尺寸标签：序号/耗时后面、↑↓ 前面 */
        dimEl = document.createElement("span");
        dimEl.setAttribute("data-dim", "1");
        dimEl.textContent = dimText;
        if (dimText) dimEl.title = "原图尺寸 " + dimText + " 像素";
        dimEl.style.cssText = [
            "flex:1 1 auto", "white-space:nowrap", "opacity:.82",
            "font-size:10px", "letter-spacing:.2px", "overflow:hidden",
            "text-overflow:ellipsis", "color:var(--descrip-text,#888)",
        ].join(";");

        bar.appendChild(dimEl);
        bar.appendChild(_btn("↑", "up"));
        bar.appendChild(_btn("↓", "down"));

        el.appendChild(imgWrap);
        el.appendChild(bar);
        el.appendChild(_resizeHandle());
        return el;
    };

    // ==================================================================
    // 3.5 全屏看图（双击图片卡片打开）
    // ==================================================================
    /**
     * 双击图片卡片 -> 铺满**整个屏幕**看图，不再受节点大小限制。
     * 支持：滚轮缩放 · **按住拖动**平移 · ← → 翻页 · 双击复位 ·
     *      点图片外面的任意空白 / 按 Esc / 点右上角 ✕ = 关闭。
     * 对比（跟"生图前的原图"，用户 2026-10-10 定的规则，默认按宽高比自动二选一）：
     *   · 两张图**宽高比一致** -> 叠在同一块区域，**鼠标左右滑动**即时切缝（同 rgthree 的手感）；
     *   · 宽高比**差得多**（叠一起必然错位）-> 左右分栏，各按各的比例完整显示。
     *   · 顶栏**右上角「布局」按键**（或按 M / C）两档循环：叠合滑动 ⇄ 左右分栏。
     *     **这是唯一的对比开关** —— 原先左边那个「滑动对比」按钮已按用户要求删掉
     *     （用户 2026-10-10 定稿："左边红框里的滑动对比可以去掉了，没用，右边有一个"）。
     *     「自动 / 只看新图」两档已按用户 2026-10-11 要求去掉，只剩滑动、左右两种。
     * 状态挂在 node.__tbViewer 上，节点被删时由 stopOnRemoved 收干净。
     */
    C.openImageViewer = function (node, startId) {
        C.closeImageViewer(node);                       // 已经开着就换一张重开
        const all = C.getCards(node).filter((c) => c.path);
        if (!all.length) { C.toast(node, "这张卡片里没有可看的图片。", "warn"); return null; }
        let idx = all.findIndex((c) => c.id === startId);
        if (idx < 0) idx = 0;

        // ------------------------------------------------------------------
        // 对比端：找"生图前用过的那个图片批量加载"，拿它**同序号**的卡片当原图。
        // 用户 2026-10-09 定：多个图片节点时取工作流前端最近的那个（一条典型的
        // 图生图流水线就是：批量加载出原图 -> 生图 -> 另一个节点把新图收回来）。
        // ------------------------------------------------------------------
        let srcNode = null;
        let srcTitle = "";
        try {
            srcNode = C.nearestUpstreamImageBatch(node);
            if (srcNode) srcTitle = srcNode.title || ("节点 #" + srcNode.id);
        } catch (e) { srcNode = null; }
        const srcCards = srcNode ? C.getCards(srcNode).filter((c) => c.path) : [];

        // ---- 2026-11-20 多栏对比的数据源 ----
        // 从"多方组"里拿上游素材图节点（人像 / 服装 / 姿势 …，按「图N」排序）。
        // 收图节点（本节点）里装的是新图，素材节点里装的是生图前喂进去的原图。
        // ★ 2026-11-20 用户反馈"三栏应该是 原图人像 / 衣服原图 / 生成图，现在第一栏就是衣服"：
        //   底图（人像）节点通常**不填「图N」**（它不参与配对，只是个固定的底图），
        //   而 multiGroupFor 只收「图N>0」的素材 -> 底图被静默丢掉，列就整体错位。
        //   所以看图器改走 includeUnnumbered：图N=0 的素材也入列，且排在最前面当「底图」。
        //   出图/配对那边（multiGroupFor 的默认行为）完全不动。
        let triMats = [];
        try {
            if (typeof C.multiGroupFor === "function") {
                const g = C.multiGroupFor(node, { includeUnnumbered: true });
                if (g && g.mats && g.mats.length) triMats = g.mats.slice();
            }
        } catch (e) { triMats = []; }
        /** 某个素材节点这一轮该显示哪张：多张按 st.idx 取，单张固定取第 0 张。 */
        const matCardFor = (matNode, k) => {
            const cs = matNode ? C.getCards(matNode).filter((x) => x && x.path) : [];
            if (!cs.length) return null;
            // 2026-12-09：优先按收图时记下的「本次运行各素材用的卡片」精确找，不再按序号猜
            try {
                const mine = all[k];
                if (mine && mine.src_mats) {
                    const mp = JSON.parse(mine.src_mats);
                    const cid = mp && mp[String(matNode.id)];
                    if (cid) {
                        const hit = cs.find((x) => x.id === cid);
                        if (hit) return hit;
                    }
                }
            } catch (e) { /* 记录损坏就退回老逻辑 */ }
            return cs.length > 1 ? cs[Math.min(k, cs.length - 1)] : cs[0];
        };
        /**
         * 素材节点所在画布分组的名字（"① ➡️ 人像" → "人像"）。
         * 2026-11-20：用户反馈多栏标题全是"图片批量加载"，分不清哪栏是人物/服装/姿势，
         * 所以节点标题是默认名时改用分组名兜底（分组名就是用户自己起的人像/服装/姿势/发型）。
         */
        const groupNameOf = (n) => {
            try {
                const gs = (C.app && C.app.graph && C.app.graph.groups) || [];
                if (!n.pos) return "";
                const px = n.pos[0] || 0, py = n.pos[1] || 0;
                for (const g of gs) {
                    const gp = g.pos || [0, 0], sz = g.size || [0, 0];
                    if (!sz[0] || !sz[1]) continue;
                    if (px >= gp[0] && px <= gp[0] + sz[0] && py >= gp[1] && py <= gp[1] + sz[1]) {
                        const t = String(g.title || "")
                            .replace(/^[\s\u2460-\u2473\u2190-\u21FF\uFE0F·\-—➡]+/g, "")
                            .trim();
                        if (t) return t;
                    }
                }
            } catch (e) { /* 分组拿不到就用节点标题 */ }
            return "";
        };

        const triMatLabel = (matNode, i) => {
            if (!matNode) return "底图" + (i + 1);
            const n = typeof C.pairNo === "function" ? C.pairNo(matNode) : 0;
            let t = String(matNode.title || "").replace(/^不吃谢谢😊[-－]?/, "").trim();
            // 标题是默认名（"图片批量加载" / 空 / 内部类名）时，退到画布分组名（人像 / 服装 / 姿势 …）
            if (!t || /^(TXTBuchi|图片批量加载|图片批次加载)/i.test(t)) {
                const g = groupNameOf(matNode);
                if (g) t = g;
            }
            // 图N>0 = 参与配对，按号排；图N=0 = 不参与配对的固定底图（人像），排最前
            if (n > 0) return ("图" + n + " ") + (t || ("素材" + (i + 1)));
            return "底图 " + (t || ("素材" + (i + 1)));
        };

        const ov = document.createElement("div");
        ov.setAttribute("data-tb-viewer", "1");
        ov.style.cssText = [
            "position:fixed", "inset:0", "z-index:99999",
            "background:rgba(8,8,10,0.94)",
            "display:flex", "flex-direction:column",
            "font-family:inherit", "user-select:none",
        ].join(";");

        // ---------------- 顶栏 ----------------
        const bar = document.createElement("div");
        bar.style.cssText = [
            "flex:0 0 auto", "display:flex", "align-items:center", "gap:10px",
            "padding:8px 12px", "color:#eaeaea", "font-size:14px",
            "background:rgba(0,0,0,0.35)",
        ].join(";");

        const name = document.createElement("span");
        name.style.cssText = "flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;"
            + "white-space:nowrap;font-weight:700;font-size:15px";

        const size = document.createElement("span");
        size.style.cssText = "flex:0 0 auto;opacity:.8;font-size:13.5px";

        const pos = document.createElement("span");
        pos.style.cssText = "flex:0 0 auto;opacity:.8;font-size:13.5px";

        const zoom = document.createElement("span");
        zoom.style.cssText = "flex:0 0 auto;opacity:.8;font-size:13.5px";

        const spacer = document.createElement("span");
        spacer.style.cssText = "flex:1 1 auto";

        const cmpInfo = document.createElement("span");
        cmpInfo.setAttribute("data-tb-cmpinfo", "1");
        cmpInfo.style.cssText = "flex:0 1 auto;max-width:240px;overflow:hidden;"
            + "text-overflow:ellipsis;white-space:nowrap;opacity:.75;font-size:13.5px";

        const tip = document.createElement("span");
        tip.textContent = "滚轮缩放 · 按住拖动 · ← → / 点两侧箭头翻页 · M 换布局 · Esc 关闭";
        tip.style.cssText = "flex:0 0 auto;opacity:.7;font-size:13px";

        const close = document.createElement("span");
        close.textContent = "✕";
        close.title = "关闭（Esc）";
        close.style.cssText = [
            "flex:0 0 auto", "cursor:pointer", "font-size:18px",
            "line-height:1", "padding:0 6px", "opacity:.9",
        ].join(";");

        // 右上角「布局」按键（用户 2026-10-10 定稿）：**唯一**的对比形态开关。
        //   叠合滑动 ⇄ 左右分栏 两档循环切换（快捷键 M / C，用户 2026-10-11 定：只留这两档）。
        // （原先顶栏左边那个独立的"对比开关"按钮，用户说没用，已删）。
        const modeBtn = document.createElement("span");
        modeBtn.setAttribute("data-tb-modebtn", "1");
        modeBtn.style.cssText = [
            "flex:0 0 auto", "cursor:pointer", "font-size:13.5px",
            "padding:3px 10px", "border-radius:5px", "white-space:nowrap",
            "border:1px solid rgba(255,255,255,0.35)", "opacity:.95",
        ].join(";");

        bar.append(name, size, pos, zoom, spacer, cmpInfo, tip, modeBtn, close);

        // ---------------- 舞台 ----------------
        // 2026-10-10 用户定的规则（两种形态自动切换）：
        //   · 原图和新图**宽高比一致** -> 两张图叠在同一块区域，**鼠标左右滑动**即时切缝
        //     （跟 rgthree 的图像对比一个手感，不用按住、不用点）；
        //   · 宽高比**差得多**（叠一起必然错位）-> 左右分栏，各按各的比例完整显示。
        // 到底走哪条，由 layout() 按两张图的真实宽高比自动判断。
        const stage = document.createElement("div");
        stage.style.cssText = [
            "flex:1 1 auto", "position:relative", "overflow:hidden",
            "cursor:grab", "touch-action:none",
        ].join(";");

        // 左栏（原图）/ 右栏（新图）。分栏时各占一半；叠合时**两栏都铺满** ——
        // 于是两张图落在同一个位置、互相重叠，原图按切缝裁掉右半边就露出新图。
        // 栏自己不收鼠标事件（pointer-events:none），事件直接落到图片 / 舞台上。
        const paneL = document.createElement("div");
        paneL.setAttribute("data-tb-pane", "L");
        paneL.style.cssText = "position:absolute;left:0;top:0;width:50%;height:100%;"
            + "overflow:hidden;display:none;pointer-events:none";
        const paneR = document.createElement("div");
        paneR.setAttribute("data-tb-pane", "R");
        paneR.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;"
            + "overflow:hidden;pointer-events:none";

        const IMG_BASE = [
            "position:absolute", "left:50%", "top:50%",
            // 兜底：万一还没算出"装得下"的像素框（图刚加载、栏还没量到尺寸），
            // 也让图自己缩进栏里 —— **绝不能按原始像素撑破栏**（用户 2026-10-10
            // 反馈的"左右分栏时右边那张明显比左边大一截"就是这种：那张没被适配过）。
            "max-width:100%", "max-height:100%", "display:block",
            "object-fit:contain",
            "transform:translate(-50%,-50%)", "transform-origin:center center",
        ].join(";");

        // 左栏 = **生图前的原图**（pointer-events:auto：点它不算"点图片外"，不会误关）
        const img2 = document.createElement("img");
        img2.setAttribute("data-tb-viewimg2", "1");
        img2.draggable = false;
        img2.style.cssText = IMG_BASE + ";pointer-events:auto";
        paneL.appendChild(img2);

        // 右栏 = 当前这张卡片（一般就是跑出来的新图）
        const img = document.createElement("img");
        img.setAttribute("data-tb-viewimg", "1");
        img.draggable = false;
        img.style.cssText = IMG_BASE;
        paneR.appendChild(img);

        stage.appendChild(paneL);
        stage.appendChild(paneR);

        // 两栏上方的小标签：「原图」/「新图」
        const TAG_CSS = [
            "position:absolute", "top:8px", "z-index:6",
            "padding:3px 10px", "border-radius:10px", "font-size:13.5px",
            "background:rgba(0,0,0,0.55)", "color:#eee",
            "pointer-events:none", "display:none", "white-space:nowrap",
        ].join(";");
        const tagL = document.createElement("div");
        tagL.setAttribute("data-tb-tag", "L");
        tagL.textContent = "原图";
        tagL.style.cssText = TAG_CSS + ";left:calc(25% - 20px)";
        const tagR = document.createElement("div");
        tagR.setAttribute("data-tb-tag", "R");
        tagR.textContent = "新图";
        tagR.style.cssText = TAG_CSS + ";left:calc(75% - 20px)";
        stage.appendChild(tagL);
        stage.appendChild(tagR);

        // ---- 2026-11-20 多栏并排：所有素材图 + 新图，张数随上游素材自动变 ----
        // 每栏独立的 pane + img，平时 display:none，只有 tri 档才显示。
        // 用独立的一套（不复用 paneL/paneR）是为了不碰已稳定的滑动/左右两档逻辑。
        // 预建 TRI_MAX 个栏位备用；实际显示几栏由 loadTri / layout 按素材数决定。
        const TRI_MAX = 16;                       // 最多 15 张素材 + 1 张新图
        const triPanes = [], triImgs = [], triTags = [], triTries = [];
        let triVis = [], triN = 0;                // 当前有图的栏位索引 / 栏数（视觉顺序）
        // 2026-11-23：多栏改成「新图固定右侧 1/3（跨整高），素材左侧 2/3」，
        // 素材 2~6 张一排、7 张以上两排，行内均分铺满；末行不足则居中。
        // 每个可见栏位存一份相对舞台的几何 {x,y,w,h}（0~1），
        // 「鼠标在哪栏缩哪栏」按这个几何算，不再假设只有一行。
        let triGeom = [], triRows = 1;
        for (let i = 0; i < TRI_MAX; i++) {
            triTries.push(0);
            const pn = document.createElement("div");
            pn.setAttribute("data-tb-tripane", String(i));
            pn.style.cssText = "position:absolute;top:0;height:100%;overflow:hidden;"
                + "pointer-events:none;display:none";
            const im = document.createElement("img");
            im.setAttribute("data-tb-triimg", String(i));
            im.draggable = false;
            im.style.cssText = IMG_BASE + ";pointer-events:auto";
            pn.appendChild(im);
            const tg = document.createElement("div");
            tg.setAttribute("data-tb-tritag", String(i));
            tg.style.cssText = TAG_CSS;
            tg.style.display = "none";
            stage.append(pn, tg);
            triPanes.push(pn); triImgs.push(im); triTags.push(tg);
        }

        // 分隔线（纯展示，不接收鼠标事件）：
        //   · 分栏模式 = 两栏中间那条静态细线（铺满整高）；
        //   · 叠合模式 = 跟着鼠标走的那条切缝线（只覆盖图片高度，跟 rgthree 一样）。
        const sep = document.createElement("div");
        sep.setAttribute("data-tb-sep", "1");
        sep.style.cssText = [
            "position:absolute", "top:0", "left:50%",
            "width:2px", "margin-left:-1px", "height:100%", "display:none", "z-index:5",
            "background:rgba(255,255,255,0.9)",
            "box-shadow:0 0 2px rgba(0,0,0,0.6)",
            "pointer-events:none",
        ].join(";");
        stage.appendChild(sep);

        // ---------------- 左右翻页箭头（2026-10-14 用户要求） ----------------
        // 贴在舞台左右边缘、垂直居中（原来只能按键盘 ← →，鼠标党没得点）。
        // 点一下和按 ← → 完全一样：上一张 / 下一张。
        //   ① 指针事件在箭头这一层就停掉 —— 不然会掉进 stage 的 pointerdown，
        //      变成"开始拖动"，松手时还会被当"点了图片外"把看图器关掉；
        //   ② 到头的那个变淡且不可点；只有一张图时两个都藏起来。
        const NAV_CSS = [
            "position:absolute", "top:50%", "transform:translateY(-50%)",
            "z-index:20", "width:38px", "height:66px",
            "display:flex", "align-items:center", "justify-content:center",
            "border-radius:10px", "cursor:pointer", "user-select:none",
            "color:#fff", "font-size:26px", "line-height:1",
            "background:rgba(0,0,0,0.42)",
            "border:1px solid rgba(255,255,255,0.3)",
            "text-shadow:0 1px 3px rgba(0,0,0,0.75)",
            "transition:background .12s, opacity .12s",
        ].join(";");
        const makeNav = (dir, glyph, title) => {
            const b = document.createElement("div");
            b.setAttribute("data-tb-nav", dir);
            b.textContent = glyph;
            b.title = title;
            b.style.cssText = NAV_CSS + (dir === "L" ? ";left:10px" : ";right:10px");
            // 只 stopPropagation，**不** preventDefault（后者会把后续的 click 一起吃掉）
            b.addEventListener("pointerdown", (e) => { e.stopPropagation(); });
            b.addEventListener("pointerup", (e) => e.stopPropagation());
            b.addEventListener("pointermove", (e) => e.stopPropagation());
            b.addEventListener("wheel", (e) => e.stopPropagation());
            b.addEventListener("mouseenter", () => { b.style.background = "rgba(0,0,0,0.68)"; });
            b.addEventListener("mouseleave", () => { b.style.background = "rgba(0,0,0,0.42)"; });
            b.addEventListener("click", (e) => { e.stopPropagation(); goCard(dir === "L" ? -1 : 1); });
            return b;
        };
        const navL = makeNav("L", "‹", "上一张（←）");
        const navR = makeNav("R", "›", "下一张（→）");
        stage.append(navL, navR);

        /** 上一张 / 下一张；d = -1 / +1。到头就不动。 */
        function goCard(d) {
            const j = st.idx + d;
            if (j < 0 || j >= all.length) return;
            st.idx = j;
            loadCurrent();
        }
        /** 箭头跟着"翻到第几张"刷新：到头的那边变淡、点不动。 */
        function syncNav() {
            const many = all.length > 1;
            navL.style.display = many ? "flex" : "none";
            navR.style.display = many ? "flex" : "none";
            const offL = st.idx <= 0, offR = st.idx >= all.length - 1;
            navL.style.opacity = offL ? "0.22" : "1";
            navL.style.pointerEvents = offL ? "none" : "auto";
            navR.style.opacity = offR ? "0.22" : "1";
            navR.style.pointerEvents = offR ? "none" : "auto";
        }

        ov.append(bar, stage);

        const st = {
            idx, ov, keyHandler: null, down: null, tries: 0, touched: false,
            mode: "off",            // 当前实际形态："off" 只看新图 / "slide" 叠合滑动 / "split" 左右分栏
            force: (triMats.length > 1) ? "auto" : "slide",
            ratio: 0,               // 叠合模式下切缝位置（0~1，相对图片宽度；0 = 只看新图）
            ratioPending: false,    // 换图后等尺寸算准，再按"鼠标在不在图上"定一次切缝
            lastPt: null,           // 最后一次指针位置（判断翻页时鼠标是否已经停在图上）
            cmpCard: null,          // 当前那张"生图前的原图"
        };
        node.__tbViewer = st;

        const cur = () => all[st.idx] || {};

        // ------------------------------------------------------------------
        // 缩放 / 平移：**每张图各存一份状态**（2026-10-10 用户要求）。
        //   · 左右分栏 —— 各在各的栏里，"鼠标在哪边就缩哪边"，两边互不打扰；
        //   · 叠合 / 只看新图 —— 两张图叠在同一块区域，必须同频，否则立刻错位，
        //     所以这时把右栏（主图）的状态**镜像**给左栏。
        // 显示尺寸 = 图片原始尺寸 × fit（装进框里的自适应比例）× k（用户缩放倍数）。
        // ------------------------------------------------------------------
        const panR = _newPanState(img);        // 右栏 / 当前这张新图
        const panL = _newPanState(img2);       // 左栏 / 生图前的原图
        const panT = triImgs.map((im) => _newPanState(im));  // 多栏：素材1 / 素材2 / 新图
        let dragging = null;                   // 正在按住拖动的那一份（null = 没在拖）

        /** 把状态写进各自的 transform；非分栏/多栏时先把主图的状态镜像给原图。 */
        function applyPans() {
            if (st.mode === "tri") {
                panT.forEach(_applyPanTransform);
            } else {
                if (st.mode !== "split") {
                    panL.fit = panR.fit;
                    panL.k = panR.k; panL.tx = panR.tx; panL.ty = panR.ty;
                }
                _applyPanTransform(panR);
                _applyPanTransform(panL);
            }
            refreshZoomText();
        }

        /** 顶栏百分比：多栏时分别报，其它情况报主图。 */
        function refreshZoomText() {
            const pc = (s) => Math.round((s.fit || 1) * s.k * 100) + "%";
            if (st.mode === "tri") {
                zoom.textContent = panT.filter((s, i) => triPanes[i].style.display !== "none")
                    .map(pc).join(" · ");
            } else {
                zoom.textContent = (st.mode === "split")
                    ? ("左 " + pc(panL) + " · 右 " + pc(panR)) : pc(panR);
            }
        }

        /** 缩放 / 平移全部归零（换图片、换形态时用；尺寸由 fitToStage 重算）。 */
        function resetPans() {
            [panR, panL].forEach((s) => { s.k = 1; s.tx = 0; s.ty = 0; });
            panT.forEach((s) => { s.k = 1; s.tx = 0; s.ty = 0; });
            applyPans();
        }

        /** 双击复位：分栏/多栏时只复位被双击的那一张，叠合 / 单图时两张一起回到"装得下"。 */
        function basePan(s) {
            if (st.mode === "split" || st.mode === "tri") {
                s.k = 1; s.tx = 0; s.ty = 0; applyPans(); return;
            }
            resetPans();
        }

        /** 多栏时鼠标落在哪个栏位（返回 triPanes 的下标）。
         *  2026-11-20 改成按网格几何判定（支持两行），落在空隙/舞台外就取最近的一栏。 */
        function triPaneAt(e) {
            const sr = rectOf(stage);
            if (!sr || !sr.width || !sr.height || !triVis.length) return triVis[0];
            const fx = (e.clientX - sr.left) / sr.width;
            const fy = (e.clientY - sr.top) / sr.height;
            for (let p = 0; p < triVis.length; p++) {
                const g = triGeom[p];
                if (!g) continue;
                if (fx >= g.x && fx <= g.x + g.w && fy >= g.y && fy <= g.y + g.h) return triVis[p];
            }
            let best = triVis[0], bd = Infinity;
            for (let p = 0; p < triVis.length; p++) {
                const g = triGeom[p];
                if (!g) continue;
                const d = Math.abs(fx - (g.x + g.w / 2)) + Math.abs(fy - (g.y + g.h / 2));
                if (d < bd) { bd = d; best = triVis[p]; }
            }
            return best;
        }

        /** 这次滚轮 / 拖动作用在哪张图上：多栏按栏 / 分栏看左右，其它都是主图（会镜像）。 */
        function panFor(e) {
            if (st.mode === "tri") {
                return panT[triPaneAt(e)] || panR;
            }
            if (st.mode === "split") {
                const sr = rectOf(stage);
                if (sr && sr.width && e.clientX < sr.left + sr.width / 2) return panL;
            }
            return panR;
        }

        /** 缩放锚点所在的框：分栏/多栏是鼠标那一栏，否则整块舞台。 */
        function panRectFor(e) {
            const sr = rectOf(stage);
            if (!sr || !sr.width) return { left: 0, top: 0, width: 1, height: 1 };
            if (st.mode === "tri") {
                const pane = triPaneAt(e);
                const pos = triVis.indexOf(pane);
                const g = triGeom[pos];
                if (!g) return sr;
                return {
                    left: sr.left + sr.width * g.x,
                    top: sr.top + sr.height * g.y,
                    width: sr.width * g.w,
                    height: sr.height * g.h,
                };
            }
            if (st.mode === "split") {
                const half = sr.width / 2, midX = sr.left + half;
                return (e.clientX < midX)
                    ? { left: sr.left, top: sr.top, width: half, height: sr.height }
                    : { left: midX, top: sr.top, width: half, height: sr.height };
            }
            return sr;
        }

        /**
         * 以鼠标为锚点缩放一份状态：鼠标底下的那个像素尽量不动。
         * t' = m - (m - t) * (k'/k)（m = 鼠标相对图片中心的偏移）。
         */
        function zoomAt(s, e, rect) {
            const mx = e.clientX - rect.left - rect.width / 2;
            const my = e.clientY - rect.top - rect.height / 2;
            const nk = Math.round(Math.max(0.2, Math.min(10,
                s.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15))) * 1000) / 1000;
            s.tx = Math.round((mx - (mx - s.tx) * (nk / s.k)) * 100) / 100;
            s.ty = Math.round((my - (my - s.ty) * (nk / s.k)) * 100) / 100;
            s.k = nk;
        }

        /** 拿元素的实际渲染矩形；拿不到时返回 null（别让整个看图挂掉）。 */
        function rectOf(el) {
            try { return el.getBoundingClientRect(); } catch (e) { return null; }
        }

        /**
         * 图片"真正画出来的那块矩形"（2026-11-18 修对比线不跟随）。
         *   img 的盒子是整块舞台，object-fit:contain 会在盒子内留黑边；
         *   原来按盒子算比例，鼠标走到画面右边缘时比例还不到 1，切缝永远差一截，
         *   看起来就是"鼠标到边了线还在中间"。这里按 naturalWidth/Height 反算
         *   contain 之后的实际显示框（含 transform 的缩放/平移，getBoundingClientRect 已包含）。
         */
        function picRect(el) {
            const r = rectOf(el);
            if (!r) return null;
            const nw = el.naturalWidth || 0, nh = el.naturalHeight || 0;
            if (!nw || !nh || !r.width || !r.height) return r;
            const s = Math.min(r.width / nw, r.height / nh);
            const w = nw * s, h = nh * s;
            return {
                left: r.left + (r.width - w) / 2,
                top: r.top + (r.height - h) / 2,
                right: r.left + (r.width + w) / 2,
                bottom: r.top + (r.height + h) / 2,
                width: w, height: h,
                el: r,
            };
        }

        /** 两张图的宽高比是否**基本一致**（一致才叠在一起滑动对比；差得多就左右分栏）。 */
        function sameAspect(a, b) {
            const aw = (a && a.naturalWidth) || 0, ah = (a && a.naturalHeight) || 0;
            const bw = (b && b.naturalWidth) || 0, bh = (b && b.naturalHeight) || 0;
            if (!aw || !ah || !bw || !bh) return false;   // 尺寸还不知道 -> 保守走分栏
            const ra = aw / ah, rb = bw / bh;
            return Math.abs(ra - rb) / Math.max(ra, rb) <= 0.02;   // 2% 以内算"一致"
        }

        /** 多栏这一轮会出现几栏：有卡片的素材 + 1 张新图。 */
        function triTotal() {
            let n = 0;
            for (let m = 0; m < triMats.length; m++) if (matCardFor(triMats[m], st.idx)) n++;
            return n + 1;
        }

        /**
         * 当前对比形态：off 单图 / slide 叠合 / auto 自动（2 张→左右分栏，3 张以上→多栏）。
         * 2026-11-20 用户要求：「左右」和「多栏」两个档合并成一个自动档 ——
         *   两张图（1 素材 + 新图）→ 左右分栏；
         *   三张及以上（多素材 + 新图）→ 多栏：新图右侧 1/3，素材左侧 2/3（2~6 张一排，7+ 两排）。
         *   内部仍是 split / tri 两套成熟代码，只是不再让用户手选。
         */
        function cmpMode() {
            if (st.force === "auto") {
                const total = triTotal();
                if (total >= 3 && triMats.length) return "tri";
                if (st.cmpCard) return "split";                 // 两张：沿用左右分栏
                if (triMats.length) return "tri";               // 没有单张对比原图时，两栏也走多栏兜底
                return "off";
            }
            if (!st.cmpCard) return "off";                      // 压根没有可对比的原图
            return "slide";
        }

        /** 把一张图 contain 进某个框需要多大比例（留 4% 边距，小图不放大）；算不了就返回 0。 */
        function fitFactor(el, pane) {
            const nw = el.naturalWidth || 0;
            const nh = el.naturalHeight || 0;
            const r = rectOf(pane) || rectOf(stage);
            if (!nw || !nh || !r || !r.width || !r.height) return 0;
            return Math.min((r.width * 0.96) / nw, (r.height * 0.96) / nh, 1);
        }

        /** 按比例给一张图设像素框（宽高照原始比例算，不变形）。 */
        function sizeImg(el, fit) {
            const nw = el.naturalWidth || 0;
            const nh = el.naturalHeight || 0;
            if (!nw || !nh || !fit) return false;
            el.style.width = Math.round(nw * fit) + "px";
            el.style.height = Math.round(nh * fit) + "px";
            return true;
        }

        /** 单张图 contain 进它所在的那一栏：设好像素框并返回这个比例（算不了返回 0）。 */
        function fitOne(el, pane) {
            const fit = fitFactor(el, pane);
            if (fit) sizeImg(el, fit);
            return fit;
        }

        /**
         * 左右分栏：两张图按**同一个显示高度**摆。
         *
         * 用户 2026-10-10 反馈"左右对比时左边图显示的小、右边图显示的大"——
         * 分栏时两栏一样大，若各按各的 contain，谁被"宽"卡住谁就小一号，看着一大一小。
         * 所以这里统一按**高度**对齐：取两张"各自装满时的高度"里小的那个，两边都摆成
         * 这个高度（宽度各按自己比例算）—— 于是两张看着一样大，又谁都不会溢出栏外。
         */
        function fitSplit() {
            const nhR = img.naturalHeight || 0;
            const nhL = img2.naturalHeight || 0;
            const hR = nhR ? nhR * fitFactor(img, paneR) : 0;      // 各自装满时的高度（0=还没加载好）
            const hL = nhL ? nhL * fitFactor(img2, paneL) : 0;
            const H = (hR && hL) ? Math.min(hR, hL) : (hR || hL);
            if (!H) { panR.fit = 1; panL.fit = 1; return; }        // 两张都还没尺寸 -> 等 load 再来
            panR.fit = nhR ? H / nhR : 1;
            panL.fit = nhL ? H / nhL : 1;
            if (nhR) sizeImg(img, panR.fit);
            if (nhL) sizeImg(img2, panL.fit);
        }

        /** 两张图的宽高比相对差；拿不到尺寸时返回 1（当成差很多，别拉）。 */
        function aspectGap() {
            const aw = img.naturalWidth || 0, ah = img.naturalHeight || 0;
            const bw = img2.naturalWidth || 0, bh = img2.naturalHeight || 0;
            if (!aw || !ah || !bw || !bh) return 1;
            const ra = aw / ah, rb = bw / bh;
            return Math.abs(ra - rb) / Math.max(ra, rb);
        }

        /**
         * 叠合模式：两张图**共用同一个像素框**（统一按主图算），保证严丝合缝。
         * 这里绝不能各算各的 —— 两张图分辨率不同时，各自的"不放大"上限不一样，
         * 会渲染成一大一小两张图（这正是用户看到的"有位移 / 大小不一致"）。
         *
         * 另外把两张都设成 `object-fit:fill`（填满这个框）：
         * 原图和新图比例常常只差零点几个百分点（本机实测 0.5581 vs 0.5532），
         * 若用 contain 各自适配同一个框，比例略有差异的那张会在**上下留几像素黑边**，
         * 底边就对不齐（用户 2026-10-10 反馈"三张图都是下边不齐"的根因，
         * 系统性出现）。填满后上下左右四条边完全重合；≤6% 的拉伸肉眼看不出来。
         * 比例差得大（用户强制叠合）就不硬拉，退回 contain 免得画面变形。
         */
        function fitBothSame() {
            const nw = img.naturalWidth || 0;
            const nh = img.naturalHeight || 0;
            const r = rectOf(paneR);
            if (!nw || !nh || !r || !r.width || !r.height) { panR.fit = 1; panL.fit = 1; return; }
            const fit = Math.min((r.width * 0.96) / nw, (r.height * 0.96) / nh, 1);
            panR.fit = fit;
            panL.fit = fit;
            const w = Math.round(nw * fit) + "px";
            const h = Math.round(nh * fit) + "px";
            img.style.width = w; img.style.height = h;
            img2.style.width = w; img2.style.height = h;
            const fill = aspectGap() <= 0.06;
            img.style.objectFit = fill ? "fill" : "contain";
            img2.style.objectFit = fill ? "fill" : "contain";
        }

        /** 多栏：每张各自 contain 进自己的格子（新图跨整列、素材可能两行，高度不再统一）。 */
        function fitTri() {
            triImgs.forEach((im, i) => {
                if (triPanes[i].style.display === "none") return;
                const fit = fitFactor(im, triPanes[i]);
                panT[i].fit = fit || 1;
                if (fit) sizeImg(im, fit);
            });
        }

        /** 按当前模式把图的尺寸算好（只改尺寸），再把变换 / 顶部百分比刷一遍。 */
        function fitToStage() {
            if (st.mode === "tri") {
                triImgs.forEach((im) => { im.style.objectFit = "contain"; });
                fitTri();
            } else if (st.mode === "split") {           // 左右分栏：两栏**等高**，看着一样大
                img.style.objectFit = "contain";
                img2.style.objectFit = "contain";
                fitSplit();
            } else if (st.mode === "slide") {           // 叠合：两张共用同一个框，严丝合缝
                fitBothSame();
            } else {                                    // 只看新图：原图收着，主图铺满舞台
                img.style.objectFit = "contain";
                img2.style.objectFit = "contain";
                panR.fit = fitOne(img, paneR) || 1;
                panL.fit = panR.fit;
            }
            applyPans();
        }

        /** 叠合模式：按 st.ratio 把原图裁到左边，并把切缝线摆到图片内的对应像素。 */
        const paintSep = () => {
            if (st.mode !== "slide") return;
            const pct = Math.round(st.ratio * 1000) / 10;
            const pr = picRect(img);            // 主图「真正画出来」的框（去掉黑边）
            const pr2 = picRect(img2);          // 原图那块（叠合时两侧 transform 同步）
            const sr = rectOf(stage);
            const lineX = (pr && pr.width) ? (pr.left + st.ratio * pr.width) : null;
            // 裁剪用**元素盒内的百分比**，绝不能用屏幕像素：
            //   clip-path 的 inset 写在元素**局部坐标**里，而 getBoundingClientRect 拿到的是
            //   **transform 之后**的屏幕坐标。滚轮放大到 1.3 倍时两者差 1.3 倍 ——
            //   线走到 20% 时算出来的 inset 会把原图**整张裁光**，于是看起来
            //   「线过去了、图一动不动」（用户 2026-11-18 反馈的正是这个）。
            //   百分比在等比缩放下不变，缩放 / 平移都跟得上线。
            const box = pr2 && pr2.el;
            if (box && box.width && lineX != null) {
                const r = Math.max(0, Math.min(1, (lineX - box.left) / box.width));
                img2.style.clipPath = "inset(0 " + ((1 - r) * 100).toFixed(3) + "% 0 0)";
            } else {
                img2.style.clipPath = "inset(0 " + (100 - pct) + "% 0 0)";
            }
            // 切缝贴到两头（完全只看新图 / 完全只看原图）时把线淡掉，
            // 免得一条白线像图片边框一样贴在边上（2026-10-30）。
            sep.style.opacity = (st.ratio <= 0.0005 || st.ratio >= 0.9995) ? "0" : "1";
            if (lineX != null && sr) {
                sep.style.left = Math.round(lineX - sr.left) + "px";
                sep.style.top = Math.round(pr.top - sr.top) + "px";
                sep.style.height = Math.round(pr.height) + "px";
            } else {
                sep.style.left = pct + "%";
                sep.style.top = "0";
                sep.style.height = "100%";
            }
        };

        /**
         * 翻页后切缝落在哪（2026-10-30 用户要求）：
         *   「点左右翻页，鼠标还没放到图片上时，要直接显示生成后的新图，不要各一半。」
         *   ⇒ 默认 ratio = 0（原图整张收起，只看新图）；
         *     只有鼠标**已经停在图片范围内**（翻页前就停在那）时，才按它的横坐标切。
         *   鼠标一动，pointermove 里就会接管，自然跟上。
         */
        /**
         * 指针落在**图片上**时返回对应的切缝比例；落在图片外返回 null（= 保持现值别动）。
         * （2026-10-31 用户要求：鼠标在图片外左右移动时，新图/原图的比例不要变。）
         */
        function ratioUnderPointer(p) {
            if (!p) return null;
            const r = picRect(img);          // 用「实际画面框」，鼠标到画面右边缘 = 1
            if (!r || !r.width || !r.height) return null;
            if (p.x < r.left || p.x > r.left + r.width) return null;
            if (p.y < r.top || p.y > r.top + r.height) return null;
            return Math.min(1, Math.max(0, (p.x - r.left) / r.width));
        }

        function syncRatioToPointer() {
            st.ratio = 0;
            const nr = ratioUnderPointer(st.lastPt);
            if (nr != null) st.ratio = nr;
        }

        /** 布局：tri 多栏 / slide 叠合 / split 左右 / off 单图。 */
        function layout() {
            st.mode = cmpMode();
            // 非多栏时把多栏整套藏掉
            triPanes.forEach((pn, i) => { if (st.mode !== "tri") { pn.style.display = "none"; triTags[i].style.display = "none"; } });
            if (st.mode === "tri") {
                paneL.style.display = "none"; paneR.style.display = "none";
                tagL.style.display = "none"; tagR.style.display = "none";
                sep.style.display = "none";
                img2.style.clipPath = "none";
                // 这一轮真正有图的栏位（素材有图的 + 新图），紧凑排布，不留空档
                triVis = [];
                for (let k = 0; k < triPanes.length; k++) {
                    if (triImgs[k].__tbCard || triImgs[k].getAttribute("src")) triVis.push(k);
                }
                triN = triVis.length;
                // 2026-11-23 用户要求：新图固定右侧占 1/3（跨整高）；其余素材放左侧 2/3，
                // 素材 2~6 张一排、7 张以上两排，行内均分铺满，末行不足居中。
                const NEW_W = 1 / 3, MAT_W = 2 / 3;
                const newPane = triVis[triVis.length - 1];   // 新图总是最后装进来的那一栏
                const matPanes = triVis.slice(0, -1);        // 前面的都是素材
                const M = matPanes.length;
                triRows = M <= 6 ? 1 : 2;
                const cols = triRows === 1 ? Math.max(1, M) : Math.ceil(M / 2);
                const cellW = MAT_W / cols;
                triGeom = [];
                triPanes.forEach((pn, i) => {
                    const pos = triVis.indexOf(i);
                    if (pos < 0) { pn.style.display = "none"; triTags[i].style.display = "none"; return; }
                    let x, y, w, h;
                    if (i === newPane) {
                        x = MAT_W; y = 0; w = NEW_W; h = 1;          // 新图：右侧整列
                    } else {
                        const mp = matPanes.indexOf(i);
                        const row = triRows === 1 ? 0 : Math.floor(mp / cols);
                        const colInRow = mp - row * cols;
                        const rowCount = Math.min(cols, M - row * cols);
                        const startX = (MAT_W - rowCount * cellW) / 2; // 末行居中
                        x = startX + colInRow * cellW;
                        y = row / triRows;
                        w = cellW;
                        h = 1 / triRows;
                    }
                    triGeom[pos] = { x: x, y: y, w: w, h: h };
                    pn.style.display = "block";
                    pn.style.left = (x * 100) + "%";
                    pn.style.top = (y * 100) + "%";
                    pn.style.width = (w * 100) + "%";
                    pn.style.height = (h * 100) + "%";
                    triTags[i].style.display = "block";
                    triTags[i].style.left = "calc(" + ((x + w / 2) * 100) + "% - 55px)";
                    triTags[i].style.top = "calc(" + (y * 100) + "% + 8px)";
                });
                syncCmpLabel();
                fitToStage();
                paintSep();
                tip.textContent = "滚轮缩放（鼠标在哪栏缩哪栏）· 按住拖动 · ← → 翻页 · M 换布局 · Esc 关闭";
                return;
            }
            // 从 tri 切回来时恢复两栏
            paneR.style.display = "block";
            if (st.mode === "off") {
                paneL.style.display = "none";
                paneL.style.left = "0"; paneL.style.width = "50%"; paneL.style.zIndex = "1";
                paneR.style.left = "0"; paneR.style.width = "100%"; paneR.style.zIndex = "1";
                tagL.style.display = "none"; tagR.style.display = "none";
                sep.style.display = "none";
                sep.style.opacity = "1";
                img2.style.clipPath = "none";
            } else if (st.mode === "slide") {
                // 两栏都铺满；左栏（原图）压在右栏（新图）上面，才能盖住左边
                paneL.style.display = "block";
                paneL.style.left = "0"; paneL.style.width = "100%"; paneL.style.zIndex = "2";
                paneR.style.left = "0"; paneR.style.width = "100%"; paneR.style.zIndex = "1";
                tagL.style.display = "block"; tagR.style.display = "block";
                sep.style.display = "block";
                tagL.style.left = "14px"; tagL.style.right = "auto";
                tagR.style.left = "auto"; tagR.style.right = "14px";
            } else {
                paneL.style.display = "block";
                paneL.style.left = "0"; paneL.style.width = "50%"; paneL.style.zIndex = "1";
                paneR.style.left = "50%"; paneR.style.width = "50%"; paneR.style.zIndex = "1";
                tagL.style.display = "block"; tagR.style.display = "block";
                sep.style.display = "block";
                sep.style.left = "50%"; sep.style.top = "0"; sep.style.height = "100%";
                sep.style.opacity = "1";
                tagL.style.left = "calc(25% - 20px)"; tagL.style.right = "auto";
                tagR.style.left = "calc(75% - 20px)"; tagR.style.right = "auto";
                img2.style.clipPath = "none";
            }
            fitToStage();
            paintSep();
            syncCmpLabel();
            tip.textContent = (st.mode === "slide")
                ? "移动鼠标比原图 · 滚轮缩放 · 按住拖动 · ← → 翻页 · M 换布局 · Esc 关闭"
                : (st.mode === "split"
                    ? "滚轮缩放（鼠标在哪边缩哪边）· 按住拖动 · ← → 翻页 · M 换布局 · Esc 关闭"
                    : "滚轮缩放 · 按住拖动 · ← → 翻页 · M 换布局 · Esc 关闭");
        }

        // 「布局」按键的文案 / 提示（2026-11-20 用户要求：左右 + 多栏合并成一档「自动」）
        //   自动档内部：2 张图 → 左右分栏；3 张以上 → 多栏并排（5 张以上折两行）。
        const FORCE_LABEL = {
            slide: "◧ 布局·滑动",
            auto: "▥ 布局·自动",
        };
        const FORCE_TITLE = {
            slide: "叠合滑动对比。点一下换「左右 / 多栏 自动」（M）",
            auto: "自动：2 张图左右分栏，3 张以上多栏并排（5 张以上折两行，栏数随上游素材变）。点一下换回「叠合滑动」（M）",
        };

        /** 多栏是否可用：有素材图节点（含不填「图N」的底图）。 */
        const triUsable = () => triMats.length > 0;

        /** 刷新右上角「布局」按键的文字 / 提示。 */
        function syncModeBtn() {
            const usable = !!st.cmpCard || triUsable();
            let label = FORCE_LABEL[st.force] || FORCE_LABEL.slide;
            let title = FORCE_TITLE[st.force] || FORCE_TITLE.slide;
            // 自动档把「最终排成了几栏/几列」写在按键上，免得用户不知道现在是哪一种
            if (st.force === "auto") {
                if (st.mode === "tri") {
                    const n = triTotal();
                    label = "▥ 布局·多栏 " + n + (triRows > 1 ? "（2 行）" : "");
                } else if (st.mode === "split") {
                    label = "◫ 布局·左右";
                }
            }
            modeBtn.textContent = label;
            modeBtn.title = title;
            modeBtn.style.opacity = usable ? "0.9" : "0.35";
            modeBtn.style.cursor = usable ? "pointer" : "default";
        }

        /** 刷新顶栏「对比源 / 正在跟谁比」的提示文字（布局里也会调 —— 图加载完模式可能变）。 */
        function syncCmpLabel() {
            if (st.mode === "tri") {
                cmpInfo.textContent = triMats.map((m, i) => triMatLabel(m, i)).join(" ｜ ") + " ｜ 新图";
                syncModeBtn();
                return;
            }
            const usable = !!st.cmpCard;
            const on = usable && st.mode !== "off";
            cmpInfo.textContent = usable
                ? (on ? ("◀ 原图 " + (st.cmpCard.name || "未命名") + " ｜ 新图 ▶")
                      : ("对比源：" + srcTitle))
                : "";
            syncModeBtn();
        }

        /** 形态变了 / 图换了 -> 重排一次（文字/提示由 syncCmpLabel 跟着刷）。 */
        function updateCmpUI() {
            layout();       // 叠合滑动 / 左右分栏 / 单图，交给布局函数
        }

        /** 右上角「布局」按键：滑动 ⇄ 自动（自动 = 2 张左右 / 3 张以上多栏），两档循环。 */
        const FORCE_CYCLE = ["slide", "auto"];
        function cycleForce() {
            if (!st.cmpCard && !triUsable()) {
                C.toast(node, "这条链路的上游没有别的「图片批量加载」，没有可对比的原图。", "info");
                return;
            }
            const at = FORCE_CYCLE.indexOf(st.force);
            st.force = FORCE_CYCLE[(at < 0 ? 0 : at + 1) % FORCE_CYCLE.length];
            st.ratio = 0.5;             // 切模式时切缝回到正中间
            resetPans();                // 缩放/拖动也归零，免得换形态后错位
            if (st.force === "auto") loadTri();   // 刚切进来：装多栏的图（两张时其实用不到，留着无害）
            updateCmpUI();
        }

        modeBtn.addEventListener("click", (e) => { e.stopPropagation(); cycleForce(); });
        modeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());

        let cmpTries = 0;

        function loadCurrent() {
            const c = cur();
            st.tries = 0;
            cmpTries = 0;
            st.touched = false;                          // 换了一张 -> 重新允许自适应
            // 2026-10-30 用户要求：翻页后**先完整显示生成后的新图**，不再停在各一半。
            // 尺寸这时还是上一张的，所以只先定个"只看新图"，等这张的尺寸到了
            // （onImgReady）再按"鼠标是否已经停在图上"精确落一次。
            st.ratio = 0;
            st.ratioPending = true;
            name.textContent = c.name || "（无文件名）";
            size.textContent = "读取中…";
            pos.textContent = (st.idx + 1) + " / " + all.length;
            try { syncNav(); } catch (e) { /* 忽略 */ }
            resetPans();
            refreshZoomText();
            // 先要原图；老版本后端没有 /txt_buchi/full -> onerror 里退回 1024 缩略图
            img.src = C.fullURL(c.path);

            // 对比端 = 生图前用的那张原图。
            // ① 优先按**收图时记下的来源卡片 id** 精确找（2026-10-10 用户定：彻底不靠
            //    序号猜 —— 卡片框是跨多次运行一直往后追加的，按序号配迟早配错）；
            // ② 老卡片没记来源时，才退回"同序号"（历史行为），行为对老工作流不变。
            const mineCard = cur();
            st.cmpCard = null;
            if (mineCard && mineCard.src_id) {
                st.cmpCard = srcCards.find((c) => c.id === mineCard.src_id) || null;
                if (!st.cmpCard) {
                    st.cmpCard = C.findSrcCardById(node, mineCard.src_node, mineCard.src_id);
                }
            }
            if (!st.cmpCard) st.cmpCard = srcCards[st.idx] || null;
            // 没有单一对比原图、也不是多栏时，档位归位到「滑动」，免得按钮停在没得比的档
            if (!st.cmpCard && !triMats.length) st.force = "slide";
            // 没有对比源时**不清** src：对比层本来就是藏起来的，留着上一张无害；
            // 清掉反而会让某些浏览器转头去加载当前页面。
            if (st.cmpCard) img2.src = C.fullURL(st.cmpCard.path);

            loadTri();
            updateCmpUI();
        }

        /** 多栏装载：所有素材图 + 新图（素材按这一轮的配对序号取卡片）。
         *  loadCurrent 与切到自动档时都调，保证从任意档切进来都有图。
         *  2026-11-20：自动档下只有真排成多栏（≥3 张）才需要装，两张走左右分栏不装。 */
        function loadTri() {
            if (!triMats.length) return;
            if (st.force === "auto" && cmpMode() !== "tri") return;
            triImgs.forEach((im) => {
                im.removeAttribute("src");
                im.__tbCard = null;
                im.style.visibility = "hidden";
            });
            triTags.forEach((tg) => { tg.textContent = ""; });
            triTries.forEach((_, i) => { triTries[i] = 0; });
            // 素材位：有多少素材就摆多少（上限 TRI_MAX-1，留最后一栏给新图）
            let used = 0;
            for (let m = 0; m < triMats.length && used < TRI_MAX - 1; m++) {
                const card = matCardFor(triMats[m], st.idx);
                if (!card) continue;
                triImgs[used].src = C.fullURL(card.path);
                triImgs[used].__tbCard = card;
                triTags[used].textContent = triMatLabel(triMats[m], m)
                    + " · " + (card.name || "?");
                used++;
            }
            // 新图紧跟在最后一个素材后面
            if (used < TRI_MAX) {
                const nc = cur();
                triImgs[used].src = C.fullURL(nc.path || "");
                triImgs[used].__tbCard = nc;
                triTags[used].textContent = "新图 · " + (nc.name || "?");
            }
        }

        // 图片的 naturalWidth/Height 是"该摆多大"的**唯一**依据 —— 尺寸第一次拿到时
        // **一定**要重排一次，否则图会按原始像素显示、把栏撑破（用户 2026-10-10 反馈的
        // "左右分栏时右边那张比左边大一截"就是这么来的：那张一直没被适配过）。
        // 之后的 load（例如退到缩略图）若尺寸没变、用户又缩放过，就不再打断他。
        const readySize = { R: "", L: "" };
        function onImgReady(el, key) {
            const nw = el.naturalWidth || 0;
            const nh = el.naturalHeight || 0;
            if (!nw || !nh) return;
            const sig = nw + "x" + nh;
            const first = readySize[key] !== sig;
            readySize[key] = sig;
            // 新图的尺寸算准了 -> 这时才能判断"鼠标是不是停在图上"，落一次切缝
            let force = false;
            if (key === "R" && st.ratioPending) { st.ratioPending = false; syncRatioToPointer(); force = true; }
            if (force || first || !st.touched) layout();
        }
        img.addEventListener("load", () => {
            const w = img.naturalWidth || 0;
            const h = img.naturalHeight || 0;
            size.textContent = (w && h) ? (w + " × " + h + " px") : "";
            onImgReady(img, "R");                        // 尺寸拿到 -> 重挑模式 + 算尺寸
        });
        img2.addEventListener("load", () => {
            // 原图加载好了：宽高比这时才拿得到 -> 重新挑模式（叠合滑动 / 左右分栏）并算尺寸
            onImgReady(img2, "L");
        });
        img.addEventListener("error", () => {
            const c = cur();
            if (st.tries === 0 && c.path) {              // 第一次失败 -> 退回缩略图
                st.tries = 1;
                img.src = C.thumbURL(c.path, 1024, c.fp);
                return;
            }
            // 全图 / 缩略图都读不到：这张卡片是坏的了 —— 删卡 + 关掉看图
            // （用户 2026-10-10 要求：找不到就删掉这个卡片，不要显示"读不到"）
            size.textContent = "读取失败";
            const badId = c.id;
            closeIt();
            if (badId) {
                C.dropCard(node, badId);
                C.toast(node, "这张图读不到了（文件可能被移动或删除），已从卡片里删掉。", "warn");
            }
        });
        img2.addEventListener("error", () => {
            // 原图取不到也一样退一级：全图路由读不到就退 1024 缩略图
            if (cmpTries === 0 && st.cmpCard && st.cmpCard.path) {
                cmpTries = 1;
                img2.src = C.thumbURL(st.cmpCard.path, 1024, st.cmpCard.fp);
            }
        });

        // 多栏图片：加载好 -> 显出来并重排（尺寸是摆位依据）；读不到 -> 退 1024 缩略图
        triImgs.forEach((im, i) => {
            im.addEventListener("load", () => {
                im.style.visibility = "visible";
                if (st.mode === "tri" && !st.touched) layout();
            });
            im.addEventListener("error", () => {
                const card = im.__tbCard;
                if (triTries[i] === 0 && card && card.path) {
                    triTries[i] = 1;
                    im.src = C.thumbURL(card.path, 1024, card.fp);
                } else {
                    triImgs[i].style.visibility = "hidden";
                }
            });
            im.addEventListener("dblclick", (e) => {
                e.stopPropagation();
                if (st.mode === "tri") basePan(panT[i]);
            });
        });

        const closeIt = () => C.closeImageViewer(node);
        close.addEventListener("click", (e) => { e.stopPropagation(); closeIt(); });
        close.addEventListener("pointerdown", (e) => e.stopPropagation());
        bar.addEventListener("pointerdown", (e) => e.stopPropagation());   // 顶栏不是"图片外"

        // 「单击图片外的任何位置 = 关掉」：点图片本体 / 拖过 都不算单击。
        // 同时这里开始"按住拖动"平移 —— 分栏时只拖**鼠标那一栏**里的图，另一张不动。
        stage.addEventListener("pointerdown", (e) => {
            if (e.button != null && e.button !== 0) return;     // 只认左键 / 触屏
            e.preventDefault();
            st.touched = true;
            st.down = {
                x: e.clientX, y: e.clientY, moved: false,
                onImg: (e.target === img) || (e.target === img2)
                    || triImgs.indexOf(e.target) >= 0,
            };
            const s = panFor(e);
            dragging = { s: s, x: e.clientX, y: e.clientY, tx: s.tx, ty: s.ty };
            stage.style.cursor = "grabbing";
            try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
        });
        stage.addEventListener("pointermove", (e) => {
            st.lastPt = { x: e.clientX, y: e.clientY };      // 记下来：翻页时判断鼠标在不在图上
            const d = st.down;
            if (d && (Math.abs(e.clientX - d.x) > 4 || Math.abs(e.clientY - d.y) > 4)) d.moved = true;
            // 按住拖动 = 平移（分栏时只动鼠标所在那一栏的图）
            if (dragging) {
                const s = dragging.s;
                s.tx = dragging.tx + (e.clientX - dragging.x);
                s.ty = dragging.ty + (e.clientY - dragging.y);
                applyPans();
                // 切缝的**比例**不动，但线要跟着图走 —— 否则拖完图，线还停在原来的屏幕位置
                paintSep();
                return;         // 拖动时不动切缝（否则一边拖一边缝乱跑）
            }
            // 叠合模式：鼠标在**图片上**左右滑动就即时切缝（不用按住、不用点，同 rgthree）。
            // 2026-10-31 用户要求：「鼠标在图片外左右移动的时候，保持当前新图/原图显示的
            //   比例不要变」⇒ 只有指针真的落在**图片矩形内**才动切缝；落在图片外的
            //   上下黑边 / 左右空白一律不动（原来会被 clamp 到 0 或 1，一移出去整张就跳掉）。
            if (st.mode !== "slide") return;
            const nr = ratioUnderPointer({ x: e.clientX, y: e.clientY });
            if (nr == null) return;                 // 不在图片上 -> 比例原样不动
            st.ratio = nr;
            paintSep();
        });
        const endDrag = () => {
            if (!dragging) return;
            dragging = null;
            stage.style.cursor = "grab";
        };
        stage.addEventListener("pointerup", () => {
            const d = st.down;
            st.down = null;
            endDrag();
            if (d && !d.moved && !d.onImg) closeIt();
        });
        stage.addEventListener("pointercancel", endDrag);

        // 滚轮缩放：分栏时**鼠标在哪边就缩哪边**（用户 2026-10-10 要求：缩左边别动右边、
        // 缩右边别动左边）；叠合 / 只看新图时两张同步，保证不错位。以鼠标位置为锚点。
        stage.addEventListener("wheel", (e) => {
            e.preventDefault();
            e.stopPropagation();
            st.touched = true;
            zoomAt(panFor(e), e, panRectFor(e));
            applyPans();
            // 缩放后图变大了：切缝按「鼠标此刻压在图片的哪个位置」重算，再重画一次 ——
            // 否则会出现「图放大了，线还停在原来的屏幕位置」的脱节（2026-11-18）。
            const nr = ratioUnderPointer({ x: e.clientX, y: e.clientY });
            if (st.mode === "slide" && nr != null) st.ratio = nr;
            paintSep();
        }, { passive: false });

        // 双击图片 = 回到"装得下"的比例（拉偏了想拉回来；分栏时只复位被双击那张）
        img.addEventListener("dblclick", (e) => { e.stopPropagation(); basePan(panR); paintSep(); });
        img2.addEventListener("dblclick", (e) => { e.stopPropagation(); basePan(panL); paintSep(); });

        const onKey = (e) => {
            // 看图期间把键盘从画布手里接管过来，否则按 Delete / 数字键会去操作后面那个节点。
            // 我们在 document 捕获阶段先拦一道（preventDefault 只对真正用到的键做，
            // 免得把 F12 / Ctrl+R 这类浏览器快捷键也吃掉）。
            try { e.stopPropagation(); } catch (err) { /* 忽略 */ }
            if (e.key === "Escape") { e.preventDefault(); closeIt(); return; }
            if (e.key === "c" || e.key === "C") { e.preventDefault(); cycleForce(); return; }
            if (e.key === "m" || e.key === "M") { e.preventDefault(); cycleForce(); return; }
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                const d = (e.key === "ArrowLeft") ? -1 : 1;
                const j = st.idx + d;
                if (j < 0 || j >= all.length) return;
                e.preventDefault();
                goCard(d);              // 和点两侧的箭头同一条路
            }
        };
        st.keyHandler = onKey;
        document.addEventListener("keydown", onKey, true);

        document.body.appendChild(ov);
        loadCurrent();
        return ov;
    };

    /** 关掉全屏看图（节点被删 / 换一张打开时也会调）。 */
    C.closeImageViewer = function (node) {
        const st = node && node.__tbViewer;
        if (!st) return;
        node.__tbViewer = null;
        try {
            if (st.keyHandler) document.removeEventListener("keydown", st.keyHandler, true);
        } catch (e) { /* 忽略 */ }
        try { if (typeof st.cleanup === "function") st.cleanup(); } catch (e) { /* 忽略 */ }
        try { if (st.ov && st.ov.remove) st.ov.remove(); } catch (e) { /* 忽略 */ }
    };

    // ==================================================================
    // 4. 图 / 上游遍历
    // ==================================================================
    C.getLink = function (id) {
        const g = app?.graph;
        if (!g || id == null) return null;
        const links = g.links;
        if (!links) return null;
        if (typeof links.get === "function") return links.get(id) || null;
        return links[id] || null;
    };

    C.upstreamNodes = function (node) {
        const seen = new Set();
        const out = [];
        const stack = [];
        for (const inp of (node.inputs || [])) {
            if (inp.link == null) continue;
            const lk = C.getLink(inp.link);
            if (lk) stack.push(lk.origin_id);
        }
        while (stack.length) {
            const id = stack.pop();
            if (seen.has(id)) continue;
            seen.add(id);
            const n = app.graph.getNodeById(id);
            if (!n) continue;
            out.push(n);
            for (const inp of (n.inputs || [])) {
                if (inp.link == null) continue;
                const lk = C.getLink(inp.link);
                if (lk) stack.push(lk.origin_id);
            }
        }
        return out;
    };

    /**
     * 只沿**指定输入口**往上游找（2026-10-12 新增）。
     *
     * 为什么需要它：「文本批量处理」点「运行后端」时要静音"前段"（反推链、
     * 文本加载链），但 upstreamNodes 是全输入深搜 —— 会把 CLIP 加载器也
     * 圈进去。静音 CLIP 加载器后，提交时它的引用被清掉，节点拿不到 clip，
     * _encode_all 退化成空条件，5 张卡全出一张糊图（2026-10-12 实测）。
     *
     * 这里只从给定的输入口（接口1/接口2 这类 STRING 口）往上走，
     * CLIP / 模型 / VAE 这些"后段生成本身就要用"的祖先一个都不会碰到。
     */
    C.upstreamOfInputs = function (node, names) {
        const want = new Set((names || []).map(String));
        if (!node || !want.size) return [];
        const seen = new Set();
        const out = [];
        const stack = [];
        for (const inp of (node.inputs || [])) {
            if (inp.link == null) continue;
            if (!want.has(String(inp.name))) continue;
            const lk = C.getLink(inp.link);
            if (lk) stack.push(lk.origin_id);
        }
        while (stack.length) {
            const id = stack.pop();
            if (seen.has(id)) continue;
            seen.add(id);
            const n = app.graph.getNodeById(id);
            if (!n) continue;
            out.push(n);
            for (const inp of (n.inputs || [])) {
                if (inp.link == null) continue;
                const lk = C.getLink(inp.link);
                if (lk) stack.push(lk.origin_id);
            }
        }
        return out;
    };

    /**
     * 「文本批量处理」的**供词口**（只允许在点「拆分TXT」时真正运行的那几个口）。
     *
     * 用户 2026-10-18 明确要求：
     *   「点「运行后端」时，Skill总监 和 文本批量加载 这俩不能生效 ——
     *     它们只允许在点「拆分TXT」的时候生效。」
     *
     * 所以凡是"按卡片出图"的提交，都要把它们以及它们整条上游静音。
     */
    // 2026-11-11：接口1 改名「文本处理」，新名必须一起加进来 —— 否则
    // 「运行前端 / 运行后端」按名字找供词口时会漏掉这条链，静音清单算不出来，
    // 点远处节点的「运行前端」就会把 Skill总监 连同整条前段拖着重跑一遍。
    // 旧名全部保留：老工作流 / 后端没重启时照样认得出。
    C.FRONT_INPUT_NAMES = [
        "反推", "文本处理", "图片反推提示词", "文本批量加载",
        "text_from_image", "text_from_txt", "TXT文本",
    ];

    /**
     * 这条「文本批量处理」的**供词上游**（接口1 / 接口2 那两条链上的所有节点）。
     * 只沿这两个口往上走 —— 不会碰到 CLIP / 模型 / VAE。
     */
    C.textSourceUpstream = function (textNode) {
        return C.upstreamOfInputs(textNode, C.FRONT_INPUT_NAMES);
    };

    /**
     * 算"这次提交要静音哪些供词节点"。
     *
     * 光有 textSourceUpstream 还不够：它沿着中间节点的**所有**输入继续往上，
     * 用户把同一个 CLIP / 模型加载器同时接给「Skill总监」和生图链时，那个
     * 加载器也会被圈进来 —— 静音它之后生图拿不到条件，出来的就是糊图
     * （2026-10-12 踩过同样的坑，见 upstreamOfInputs 的注释）。
     *
     * 所以这里再算一份"出图链路自己必须留着"的节点集合（keep）：
     * 从 anchor（一般是收图的「图片批量加载」）往上走，**走到文本节点时
     * 只沿非供词口继续**（clip / 模型那些口照走）。最后 mute = 供词上游 − keep。
     *
     * @param {object} textNode 「文本批量处理」节点（供词的源头）。
     * @param {object} [anchor] 出图侧的参照节点；不传就按文本节点自己算。
     * @returns {object[]} 需要临时静音的节点数组（可直接丢给 C.submit）。
     */
    C.frontMuteFor = function (textNode, anchor) {
        if (!textNode) return [];
        let src = [];
        try { src = C.textSourceUpstream(textNode) || []; } catch (e) { return []; }
        if (!src.length) return [];

        const want = new Set(C.FRONT_INPUT_NAMES);
        const textId = String(textNode.id);
        const root = anchor || textNode;
        const keep = new Set();
        const stack = [];

        // 起点：root 自己的输入。root 就是文本节点时，供词口本身不算"出图依赖"。
        for (const inp of (root.inputs || [])) {
            if (inp.link == null) continue;
            if (root === textNode && want.has(String(inp.name))) continue;
            const lk = C.getLink(inp.link);
            if (lk && lk.origin_id != null) stack.push(String(lk.origin_id));
        }
        while (stack.length) {
            const id = stack.pop();
            if (keep.has(id)) continue;
            keep.add(id);
            const n = app.graph.getNodeById(id);
            if (!n) continue;
            const isText = String(n.id) === textId;
            for (const inp of (n.inputs || [])) {
                if (inp.link == null) continue;
                // 走到供词节点：它的供词口这条链是"这一轮用不到的"，不跟着走
                if (isText && want.has(String(inp.name))) continue;
                const lk = C.getLink(inp.link);
                if (lk && lk.origin_id != null) stack.push(String(lk.origin_id));
            }
        }
        return src.filter((n) => n && !keep.has(String(n.id)));
    };

    // ==================================================================
    // 2026-11-11「按运行起点放行 Skill总监」
    // ==================================================================
    /**
     * 判断这次「运行前端 / 运行后端」是不是从 Skill总监 的**临近节点**发起的。
     * 是的话，把工作流里所有「文本批量处理」的内部字段 allow_front 临时置
     * True —— 后端 check_lazy_status 读到它就会要求接口1 求值，于是即使
     * 卡片框里已有成品，A → Skill总监 也会再跑一次。
     * 调用方**必须**在 finally 里用 C.clearNearFront() 还原。
     *
     * 只放行两种按钮：
     *   · 上游文本节点 A 的「运行后端」：被点的是文本批量处理，且它下游还有
     *     另一张文本批量处理（说明它是供词的 A，不是收成品的 B）。
     *   · 链首「图片批量加载」的「运行前端」：work 上游没有别的图片批量加载
     *     节点；更下游那一级（例如 322）上游已经有第一级，就不放行。
     *
     * 不放行：B 自己的「运行后端」、更下游节点的「运行前端」、ComfyUI 顶部
     * 「运行」（根本不经过本函数）。B 的「处理后文本」走 action=collect_image，
     * 后端本来就会放行，不需要这里操心。
     */
    C.isNearFront = function (work, node) {
        try {
            const nType = String((node && (node.type || node.comfyClass)) || "");
            if (nType === C.NODE_TEXT_BATCH) {
                const downs = C.downstreamNodes(node) || [];
                return downs.some((n) => n && String(n.id) !== String(node.id)
                    && String(n.type || n.comfyClass || "") === C.NODE_TEXT_BATCH);
            }
            if (nType === C.NODE_IMAGE_BATCH) {
                const ups = C.upstreamNodesNoTextFront(work) || [];
                return !ups.some((n) => n && String(n.id) !== String(work.id)
                    && String(n.type || n.comfyClass || "") === C.NODE_IMAGE_BATCH);
            }
        } catch (e) { /* 忽略 */ }
        return false;
    };

    C.nearFrontNodes = function (work, node) {
        if (!C.isNearFront(work, node)) return [];
        let all = [];
        try {
            all = C.nodesOfType(C.NODE_TEXT_BATCH) || [];
            all.forEach((n) => {
                try { C.setVal(n, "allow_front", true); } catch (e) { /* 忽略 */ }
            });
        } catch (e) { /* 忽略 */ }
        return all;
    };

    C.clearNearFront = function (nodes) {
        (nodes || []).forEach((n) => {
            try { C.setVal(n, "allow_front", false); } catch (e) { /* 忽略 */ }
        });
    };

    C.downstreamNodes = function (node) {
        const seen = new Set();
        const out = [];
        const queue = [node];
        while (queue.length) {
            const n = queue.shift();
            for (const o of (n.outputs || [])) {
                for (const lid of (o.links || [])) {
                    const lk = C.getLink(lid);
                    if (!lk) continue;
                    const t = app.graph.getNodeById(lk.target_id);
                    if (!t || seen.has(t.id)) continue;
                    seen.add(t.id);
                    out.push(t);
                    queue.push(t);
                }
            }
        }
        return out;
    };

    C.isOutputNode = function (node) {
        try {
            return !!(node?.constructor?.nodeData?.output_node);
        } catch (e) {
            return false;
        }
    };

    /** 本节点的「自动流转」是不是开着（没这个字段的老节点 = 开，保持老行为）。 */
    C.autoFlowOn = function (node) {
        return C.getVal(node, C.AUTO_FLOW, true) !== false;
    };

    /**
     * **只拿直接下游**（一跳）。
     *
     * 注意别拿 `C.downstreamNodes` 干这个 —— 那个是**广搜返回全部后代**，
     * 中途"停在哪一站"就表达不出来了（一停就得把整棵树剪掉）。
     */
    C.downstreamDirect = function (node) {
        const out = [];
        try {
            for (const o of (node.outputs || [])) {
                for (const lid of (o.links || [])) {
                    const lk = C.getLink(lid);
                    if (!lk) continue;
                    const t = app.graph.getNodeById(lk.target_id);
                    if (t) out.push(t);
                }
            }
        } catch (e) { /* 忽略 */ }
        return out;
    };

    /**
     * 算「这次提交要跑到哪儿」（提交时当作 partial_execution_targets）。
     *
     * 规则（2026-10-13 加了「自动流转」）：
     *   · 从本节点往下游一层层走；
     *   · 碰到**关掉自动流转的「图片批量加载」**就停在它身上 —— 它就是终点，
     *     不再往它后面走（用户：「关闭就是只到这个节点，不会再往下走」）；
     *   · 其余的输出节点（SaveImage / PreviewImage 这类）照样都算终点；
     *   · 一个终点都找不到就退回"下游所有节点"，再没有就退回自己
     *     —— 至少能逐张输出，绝不退化成全图执行被无关节点拖垮。
     *
     * 起点**自己**不参与判断：所以在图片节点上点「执行后端」永远能往下走
     * （这就是用户说的"除非手动执行后端"）。
     */
    C.runTargets = function (node) {
        try {
            const stops = [], outs = [], all = [], seen = new Set();
            const queue = C.downstreamDirect(node).slice();
            while (queue.length) {
                const n = queue.shift();
                const id = String(n.id);
                if (seen.has(id)) continue;
                seen.add(id);
                all.push(id);
                const type = String(n.type || n.comfyClass || "");
                if (type === C.NODE_IMAGE_BATCH && !C.autoFlowOn(n)) {
                    stops.push(id);       // 到此为止：它就是终点
                    continue;
                }
                if (C.isOutputNode(n)) outs.push(id);
                for (const m of C.downstreamDirect(n)) queue.push(m);
            }
            if (stops.length) return stops.concat(outs);
            if (outs.length) return outs;
            return all.length ? all : [String(node.id)];
        } catch (e) {
            return [String(node.id)];
        }
    };

    /**
     * 找**工作流前端最近的那一个**、用来生图的「图片批量加载」。
     * 用户 2026-10-09 定：画布上有好几个图片节点时，用它当全屏对比的"原图端"。
     *
     * 和上面的 upstreamNodes 不一样 —— 那是**深搜**（会窜到很远的一条支路上），
     * 这里是**广搜**：一层一层往外，第一个碰到的就是距离最近的那个。
     * 找到的必须真的连在本节点上游，另一条互不相干的链路不会被算进来。
     */
    // 文本批量处理的「前端采集口」（反推 / 文本批量加载 / clip）：
    // 下游图片节点（如一采 #1345）寻找上游流水线链首/闸门时，绝不能穿透这些口抓到反推链里的图片节点（如 #1346）。
    // ★ clip 也必须拦：文本总控的 clip 口接 CLIPLoader，广搜若从 clip 钻进去会绕一圈
    //   经「反推」口再穿到反推链里的图片节点，把文生图收图节点误判成"有原图可对比"。
    const TEXT_FRONT_PORTS = new Set([
        "反推", "文本处理", "图片反推提示词", "text_from_image",
        "文本批量加载", "TXT文本", "text_from_txt",
        "clip",
    ]);

    C.isTextFrontPort = function (node, inp) {
        if (!node || !inp) return false;
        const isTextBatch = String(node.type || node.comfyClass || "") === C.NODE_TEXT_BATCH;
        return isTextBatch && TEXT_FRONT_PORTS.has(String(inp.name || ""));
    };

    C.upstreamNodesNoTextFront = function (node) {
        const seen = new Set();
        const out = [];
        const stack = [];
        const pushParents = (n) => {
            // 文本批量节点是整体边界：不穿透它的任何输入口
            if (String(n.type || n.comfyClass || "") === C.NODE_TEXT_BATCH) return;
            for (const inp of (n.inputs || [])) {
                if (inp.link == null) continue;
                if (C.isTextFrontPort(n, inp)) continue;
                const lk = C.getLink(inp.link);
                if (lk) stack.push(lk.origin_id);
            }
        };
        pushParents(node);
        while (stack.length) {
            const id = stack.pop();
            if (seen.has(id)) continue;
            seen.add(id);
            const n = app.graph.getNodeById(id);
            if (!n) continue;
            out.push(n);
            pushParents(n);
        }
        return out;
    };

    C.nearestUpstreamImageBatch = function (node) {
        if (!node || !C.app || !C.app.graph) return null;
        const self = String(node.id);
        try {
            const seen = new Set();
            const parents = (n) => {
                const out = [];
                // 文本批量节点是整体边界：不穿透它的任何输入口
                if (String(n.type || n.comfyClass || "") === C.NODE_TEXT_BATCH) return out;
                for (const inp of (n.inputs || [])) {
                    if (inp.link == null) continue;
                    if (C.isTextFrontPort(n, inp)) continue;
                    // 原图只能从图像/Latent链路进来，绝不顺着提示词/条件/模型/CLIP端口往上找
                    const iName = String(inp.name || "").toLowerCase();
                    const iType = String(inp.type || "").toUpperCase();
                    if (iType === "CONDITIONING" || iType === "CLIP" || iType === "MODEL"
                        || iName === "positive" || iName === "negative" || iName === "conditioning" || iName === "clip") {
                        continue;
                    }
                    const lk = C.getLink(inp.link);
                    if (!lk || lk.origin_id == null) continue;
                    const id = String(lk.origin_id);
                    if (id === self || seen.has(id)) continue;
                    seen.add(id);
                    out.push(id);
                }
                return out;
            };
            // 同层多个候选时按 id 排个序：遍历顺序不稳定的话，对比源会来回跳。
            let layer = parents(node).sort();
            while (layer.length) {
                const next = [];
                for (const id of layer) {
                    const n = C.app.graph.getNodeById(id);
                    if (!n) continue;
                    if (n.type === C.NODE_IMAGE_BATCH && String(n.id) !== self
                        && !C.nodeOff(n)) return n;
                    next.push.apply(next, parents(n));
                }
                layer = Array.from(new Set(next)).sort();
            }
        } catch (e) { /* 图还没建好 / 连线读不到：就没有对比源，不影响看图 */ }
        return null;
    };

    /**
     * 这个节点是不是被"旁路 / 停用"了。
     *
     * ComfyUI 里 `mode`：0=正常，2=停用（NEVER），4=旁路（BYPASS）。
     * 旁路的节点**不会执行 run()**，所以它既收不了图、也不能当"整条流水线的锚点" ——
     * 拿它当提交目标，引擎那边等于无事可做（用户 2026-10-13 遇到的"运行后端点了没反应"
     * 就是选中了一个旁路的图片节点）。
     */
    C.nodeOff = function (node) {
        try {
            const m = Number(node && node.mode);
            return m === 2 || m === 4;
        } catch (e) { return false; }
    };

    /**
     * 找**下游最近的**那个「图片批量加载」（2026-10-13 新增）。
     *
     * 「文本批量处理」的「运行后端」要用它：文本节点自己是上游，真正收图/生图的
     * 是它下游那个图片节点（比如 206）。找到它，才能"和点 207 的运行前端等价"。
     * 和 nearestUpstreamImageBatch 一样是**广搜**，一层层往外，最近的先碰到；
     * 同层多个候选时**跳过旁路/停用的**（它们执行不了，选了也白选）。
     */
    C.nearestDownstreamImageBatch = function (node) {
        if (!node || !C.app || !C.app.graph) return null;
        const self = String(node.id);
        try {
            const seen = new Set();
            const kids = (n) => {
                const out = [];
                for (const o of (n.outputs || [])) {
                    for (const lid of (o.links || [])) {
                        const lk = C.getLink(lid);
                        if (!lk || lk.target_id == null) continue;
                        const id = String(lk.target_id);
                        if (id === self || seen.has(id)) continue;
                        seen.add(id);
                        out.push(id);
                    }
                }
                return out;
            };
            let layer = kids(node).sort();
            while (layer.length) {
                const next = [];
                const found = [];
                for (const id of layer) {
                    const n = C.app.graph.getNodeById(id);
                    if (!n) continue;
                    if (String(n.type || n.comfyClass || "") === C.NODE_IMAGE_BATCH
                        && String(n.id) !== self && !C.nodeOff(n)) {
                        found.push(n);
                        continue;
                    }
                    next.push.apply(next, kids(n));
                }
                if (found.length === 1) return found[0];
                if (found.length > 1) {
                    // 拓扑优先：当一采(#1345)与二采(#1328)距文本节点跳数相同时，
                    // 二采的上游包含一采，而一采的上游不包含二采 —— 选真正的上游链首，绝不按 ID 乱选！
                    const foundIds = new Set(found.map((x) => String(x.id)));
                    const head = found.find((cand) => {
                        const ups = C.upstreamNodesNoTextFront(cand) || [];
                        return !ups.some((u) => String(u.id) !== String(cand.id) && foundIds.has(String(u.id)));
                    });
                    return head || found[0];
                }
                layer = Array.from(new Set(next)).sort();
            }
        } catch (e) { /* 图还没建好：就当没有 */ }
        return null;
    };

    /**
     * 按**收图时记下的来源**找原图卡片（2026-10-10）。
     *
     * 优先级：
     *   1) srcNodeId 指定的那个节点里按 id 找 —— 收图时记下来的就是它；
     *   2) 所有上游「图片批量加载」节点里按 id 找 —— 万一来源节点和工作流前端
     *      最近的那个不是同一个（图里有多个图片节点），认 id 比认位置可靠。
     * 都找不到返回 null，调用方自己退回"同序号"。
     */
    C.findSrcCardById = function (node, srcNodeId, srcId) {
        const id = String(srcId || "");
        if (!id) return null;
        const hit = (n) => {
            if (!n) return null;
            try { return C.getCards(n).find((x) => x.id === id) || null; } catch (e) { return null; }
        };
        try {
            if (srcNodeId != null && String(srcNodeId) !== "") {
                const byNode = hit(C.app.graph.getNodeById(srcNodeId));
                if (byNode) return byNode;
            }
            const ups = C.upstreamNodesNoTextFront(node) || [];
            for (const n of ups) {
                if (n && n.type === C.NODE_IMAGE_BATCH) {
                    const c = hit(n);
                    if (c) return c;
                }
            }
        } catch (e) { /* 图还没建好：交给调用方退回序号 */ }
        return null;
    };

    // ------------------------------------------------------------------
    // 批量配对（图i配文i）
    // ------------------------------------------------------------------
    // 机制：两个节点各打开「批量配对输出」后，后端把它们的结果声明成
    // OUTPUT_IS_LIST，ComfyUI 引擎会按序号自动执行下游 N 次
    // （第 i 次拿每个列表的第 i 个元素）。前端这里只负责三件事：
    //   1) 让两边的"第 i 个"口径一致（C.pickCards）；
    //   2) 把配对关系双边写进 pair_node_id（后端要靠它算"按少的来"）；
    //   3) 数量/名字对不上时给用户看得懂的提示。

    /**
     * 2026-11-23 用户改规则：严格按勾选，取消「一张都没勾就是全部」。
     *   · 有勾选 -> 只算勾选的（保持原顺序）；
     *   · 全没勾 -> 只有 1 张卡时才默认选中（"单张图没选默认选上"），多张则一张都不跑。
     * 口径必须和后端 pair_sync.picked() **完全一致** ——
     * 前端算的"第 i 个"和后端输出的"第 i 个"必须指向同一张卡片，否则配对错位。
     */
    C.pickCards = function (cards) {
        const list = (cards || []).filter((x) => x && typeof x === "object");
        const sel = list.filter((x) => x.selected);
        if (sel.length) return sel;
        return list.length === 1 ? list : [];
    };

    // ------------------------------------------------------------------
    // 匹配方式 + 勾选联动 + 配对计划（2026-10-09 改版，2026-10-10 定稿 5 项）
    // ------------------------------------------------------------------
    // 原来是「批量配对输出」一个勾选框，现在是「匹配方式」下拉，5 项：
    //
    //   seq       依次匹配    —— 两边**各自按顺序**逐个对齐：图1配文1、图2配文2 …
    //                            （勾了卡就只算勾的、按列表顺序排；数量不一致按少的来）
    //   all       全部输出    —— 不需要配对对象：本节点把勾选的卡片**整串**吐出去，
    //                            下游按这张数各跑一遍。别的节点只有 1 条时会被自动复用
    //                            （"一个文本 × 三张图"就是这一档）。
    //   number    序号匹配    —— 按**卡片编号**（卡片上那个 #N）对齐：图 #3 只配文 #3。
    //                            某一边缺这个号就跳过、不硬凑 —— 和「依次」的区别就在这。
    //   name      名字匹配    —— 名字一样的才配（去掉扩展名、忽略大小写）
    //   random    随机匹配    —— 谁多就以谁为主，逐个去随机配另一边（可重复使用）
    //   none      不匹配      —— 老行为：只输出一条（相当于勾选框关着）
    //
    // 老工作流兼容（读的时候就地换算，见 pairMode）：
    //   · 老值 "index"（当时的「序号匹配」）规则就是"按顺序逐个"= 现在的「依次匹配」
    //     → 映射成 seq，出图顺序**一字不变**，只是下拉里的名字换了；
    //   · 已下线的 img_text 图+N文 / text_img N图+1文（用户原话「没啥用」）→ 也降到 seq。
    //
    // 两个东西配合着用：
    //   ①「配对计划」（隐藏字段 pair_plan）——前端把"这次按什么顺序输出卡片"算好
    //     双边写进去，后端照着取卡片。同一张卡片允许出现多次（后端的 order_by_plan
    //     本来就支持），所以顺序完全由前端说了算。
    //   ②「勾选联动」——上面几种都按"一对一"来，勾一边自动勾对面。

    C.PAIR_MODES = [
        ["seq", "依次匹配"],
        ["all", "全部输出"],
        ["number", "序号匹配"],
        ["name", "名字匹配"],
        ["random", "随机匹配"],
        ["none", "不匹配"],
    ];

    /** 没存过 / 存了不认识的值的兜底 —— 用户 2026-10-10 定：默认「依次匹配」。 */
    C.DEFAULT_PAIR_MODE = "seq";

    /** 老值 -> 现在叫什么（老工作流兼容，读的时候就地换算）。 */
    C.RETIRED_PAIR_MODES = {
        img_text: "seq",     // 已下线的「图+N文」笛卡尔积
        text_img: "seq",     // 已下线的「N图+1文」
        index: "seq",        // 老「序号匹配」的规则本就是"按顺序逐个"= 现在的「依次匹配」
    };

    /** 这个匹配方式是不是"要配对"（不是 none 就是要）。 */
    C.isPaired = function (m) {
        return String(m || C.DEFAULT_PAIR_MODE) !== "none";
    };

    /**
     * 读匹配方式（跟着工作流一起保存）。
     * - 存过 → 用它（老的 `index` / 已下线方式就地换算成新值）；
     * - 没存过（新节点 / 2026-10-10 之前的老工作流）：
     *     老工作流的「批量配对输出」勾选框开着 → 老「序号匹配」→ 现在的「依次匹配」；
     *     其余 → **默认「依次匹配」**（用户 2026-10-10 定）。
     *
     * ★ 这里只决定**下拉显示什么 / 按什么规则配对**，**不会**顺手打开 batch_pair：
     *   后端 batch_pair=true 而没配对对象时会"输出一整串"，那会把老工作流的出图张数改掉。
     *   真正开启配对只发生在"用户选了配对节点 / 手动换方式"那两处（见 makePairRow）。
     */
    C.pairMode = function (node) {
        try {
            let m = String((node && node.properties && node.properties.tb_pair_mode) || "");
            if (C.RETIRED_PAIR_MODES[m]) m = C.RETIRED_PAIR_MODES[m];
            if (C.PAIR_MODES.some((x) => x[0] === m)) return m;
        } catch (e) { /* 忽略 */ }
        if (C.getVal(node, "batch_pair", false) === true) return "seq";
        return C.DEFAULT_PAIR_MODE;
    };

    /**
     * 写匹配方式。**配对是双边关系** —— 顺手把对面节点的方式也改成一样的，
     * 并刷新它的下拉框；不然一边按名字、一边按序号，配对结果就没法预料了。
     *
     * 后端只认 `batch_pair` 这个布尔开关（决定"输出一条还是一串"），
     * 「匹配方式」的细节全在配对计划里 —— 所以这里顺手把它对齐。
     */
    C.setPairMode = function (node, m) {
        const v = C.PAIR_MODES.some((x) => x[0] === m) ? m : C.DEFAULT_PAIR_MODE;
        const apply = (n) => {
            try {
                if (!n.properties) n.properties = {};
                n.properties.tb_pair_mode = v;
            } catch (e) { /* 忽略 */ }
            C.setVal(n, "batch_pair", C.isPaired(v));
        };
        apply(node);
        const peer = C.getPairNode(node);
        if (peer) {
            apply(peer);
            try { peer.__tbPairSync?.(); } catch (e) { /* 对面面板还没建好 */ }
        }
        return v;
    };

    // ------------------------------------------------------------------
    // 配对计划
    // ------------------------------------------------------------------
    /** 读已经写下的配对计划长度（0 = 没计划）。 */
    function _planLen(json) {
        try {
            const d = JSON.parse(String(json || "") || "null");
            const ids = Array.isArray(d) ? d : (d && d.ids);
            return Array.isArray(ids) ? ids.length : 0;
        } catch (e) {
            return 0;
        }
    }

    /**
     * 算「配对计划」：本次运行两边各自按什么顺序输出。
     * 返回 {mode, mine:[卡片id...], theirs:[卡片id...]}；不配对 / 条件不满足时返回 null。
     *
     * 注意：id 允许重复（全组合模式下同一张卡片会出现多次），长度两边一定相同。
     */
    C.buildPairPlan = function (node, otherType) {
        const mode = C.pairMode(node);
        if (!C.isPaired(mode)) return null;
        // 「全部输出」不配对：计划留空，后端回退成"把勾选的卡片整串吐出去"。
        if (mode === "all") return null;
        const peer = C.getPairNode(node);
        if (!peer) return null;
        if (C.getVal(node, "batch_pair", false) !== true) return null;
        if (C.getVal(peer, "batch_pair", false) !== true) return null;

        const meIsImage = String(node.type || node.comfyClass || "") === C.NODE_IMAGE_BATCH;
        const pack = (n) => {
            const all = C.getCards(n);
            return { all: all, sel: all.filter((c) => c.selected) };
        };
        const meP = pack(node);
        const peP = pack(peer);
        const imgs = meIsImage ? meP : peP;
        const txts = meIsImage ? peP : meP;

        const pairs = [];                       // [[图id, 文id], ...]
        const I0 = imgs.sel.length ? imgs.sel : imgs.all;
        const T0 = txts.sel.length ? txts.sel : txts.all;

        if (mode === "seq") {
            // 依次匹配：两边**各自按顺序**逐个对齐（第 1 张配第 1 条），数量不一致按少的来。
            // ★ 2026-11-19：某一边只有 1 条时，1 就是"通配"——它要配另一边的每一条
            //   （"1 条文本 × 3 张参考图"就是这种）。以前这里一律 Math.min()，
            //   结果 1 条文本配 3 张图会被截成 1 对，用户跑完只出 1 张图。
            //   现在只在"有一边是 1"时扩到另一边，其余（2 对 3 等）仍旧按少的来。
            const nI = I0.length, nT = T0.length;
            let n = Math.min(nI, nT);
            if (nI === 1 && nT > 1) n = nT;
            else if (nT === 1 && nI > 1) n = nI;
            for (let i = 0; i < n; i++) {
                pairs.push([I0[i % nI].id, T0[i % nT].id]);
            }

        } else if (mode === "number") {
            // 序号匹配：按**卡片编号**（卡片上那个 #N，= 在各自全部卡片里的位置）对齐。
            // 只认编号：图 #3 只配文 #3；某一边缺这个号就跳过，**不硬凑、不顶替**。
            // 这是它和「依次匹配」的唯一区别 —— 依次是"排第几配排第几"。
            const tByNo = new Map();
            txts.all.forEach((t, i) => { tByNo.set(i + 1, t); });
            const inT0 = new Set(T0.map((t) => t.id));
            for (const g of I0) {
                const no = imgs.all.indexOf(g) + 1;
                if (no <= 0) continue;
                const t = tByNo.get(no);
                if (t && inT0.has(t.id)) pairs.push([g.id, t.id]);
            }

        } else if (mode === "name") {
            const used = new Set();
            for (const g of I0) {
                const k = C.nameKey(g.name);
                if (!k) continue;                       // 这张自己没名字，没法按名字配
                const t = T0.find((x) => !used.has(x.id) && C.nameKey(x.name) === k);
                if (!t) continue;
                used.add(t.id);
                pairs.push([g.id, t.id]);
            }

        } else if (mode === "random") {
            if (!I0.length || !T0.length) return null;
            const pick = (arr) => arr[Math.floor(Math.random() * arr.length)].id;
            // 谁多就以谁为主，逐个去随机配另一边（另一边的卡片可以被重复用）
            if (I0.length >= T0.length) {
                for (const g of I0) pairs.push([g.id, pick(T0)]);
            } else {
                for (const t of T0) pairs.push([pick(I0), t.id]);
            }
        }

        if (!pairs.length) return null;
        return {
            mode: mode,
            mine: meIsImage ? pairs.map((p) => p[0]) : pairs.map((p) => p[1]),
            theirs: meIsImage ? pairs.map((p) => p[1]) : pairs.map((p) => p[0]),
        };
    };

    /**
     * 把配对计划**双边**写进隐藏字段 pair_plan（后端照着它取卡片）。
     *
     * force=true  ：一定重算（勾选刚变过、匹配方式刚换过、卡片刚增删过）
     * force=false ：两边都写过就直接沿用 —— 「随机匹配」的计划一旦算好就得
     *               固定住，不能每次刷新状态都重摇（否则每次跑出来都不一样）。
     */
    C.applyPairPlan = function (node, otherType, force) {
        const peer = C.getPairNode(node);
        const write = (n, ids) => {
            if (!n) return;
            const json = (ids && ids.length) ? JSON.stringify({ ids: ids }) : "";
            if (String(C.getVal(n, "pair_plan", "") || "") === json) return;
            C.setVal(n, "pair_plan", json);
        };

        if (!force) {
            const meHas = _planLen(C.getVal(node, "pair_plan", "")) > 0;
            const peHas = peer ? (_planLen(C.getVal(peer, "pair_plan", "")) > 0) : true;
            if (meHas && peHas) return null;            // 两边都写好了，沿用
        }

        const plan = C.buildPairPlan(node, otherType);
        if (!plan) {
            write(node, []);
            if (peer) write(peer, []);
            return null;
        }
        write(node, plan.mine);
        if (peer) write(peer, plan.theirs);
        return plan;
    };

    /**
     * 按配对键排序 —— 口径必须和后端 pair_sync.order_by_pair() **完全一致**，
     * 否则前端显示的"第 i 对"和后端实际跑的不是同一对。
     * 有键的按键值升序在前，没键的按原序在后；全都无键时是恒等操作。
     */
    C.orderByPair = function (cards) {
        const list = (cards || []).map((c, i) => ({ c: c, i: i }));
        const val = (c) => String((c && c.pair) || "").trim();
        const pad = (s) => (s.length >= 12 ? s : "000000000000".slice(0, 12 - s.length) + s);
        list.sort((A, B) => {
            const a = val(A.c), b = val(B.c);
            if (!a && !b) return A.i - B.i;
            if (!a) return 1;                       // 无键的排后面
            if (!b) return -1;
            const na = parseInt(a, 10), nb = parseInt(b, 10);
            const ka = isNaN(na) ? a : pad(String(na));
            const kb = isNaN(nb) ? b : pad(String(nb));
            if (ka !== kb) return ka < kb ? -1 : 1;
            return A.i - B.i;
        });
        return list.map((x) => x.c);
    };

    /** 「勾选优先 + 按配对键排序」一次算完（配对相关的显示、校验都用它）。 */
    C.pairCards = function (cards) {
        return C.orderByPair(C.pickCards(cards));
    };

    /**
     * 「这一轮到底跑哪几条提示词」—— 增量补缺的判定（唯一实现，别处别再抄一遍）。
     *
     * 用户 2026-10-14 定：删掉的那几张要能补回来 → 框里已有的 pno 跳过，只跑缺的。
     * 用户 2026-10-30 改口：**一条都不缺时不许拦着**（"我点运行后端是想再生成一张图"）
     *   → 一个都不缺就原样全跑，同一句提示词会多出一张新图。
     *
     * @param {number[]} idxs      按勾选算出来的下标（全没勾：单张=那一张，多张=空）
     * @param {(i:number)=>string} pnoOf  下标 -> 该提示词卡片的 id
     * @param {Set<string>} havePno 卡片框里已有的 pno（空 = 全新一轮）
     * @returns {number[]} 真正要跑的下标
     */
    C.pickRunIdxs = function (idxs, pnoOf, havePno) {
        const all = (idxs || []).slice();
        if (!havePno || !havePno.size) return all;          // 刚清空 / 老工作流 -> 全新一轮
        const missing = all.filter((i) => !havePno.has(pnoOf(i)));
        return missing.length ? missing : all;              // 有缺只补缺；一个不缺 = 再来一轮
    };

    /**
     * 多方按序配对（用户 2026-11-20 规则，唯一实现，别处别再抄一遍）：
     *   1 个文本 + K 个图片节点，每一方的卡片已按序排好。
     *   · 数量为 1 的方 = 通配，每一轮都复用它的第 0 张；
     *   · 数量 > 1 的方按序取第 k 张；
     *   · 轮数 n = 数量大于 1 的各方里**最少**的那个；全是 1 -> n=1；任一方为 0 -> n=0。
     *
     *   覆盖用户列的全部情形（groups 顺序 = [文本, 图1, 图2, ...]）：
     *     情况1-A [1文,3图]    -> n=3，文恒0，图 0/1/2
     *     情况1-B [3文,1图]    -> n=3，文 0/1/2，图恒0
     *     情况1-C [3文,4图]    -> n=3，两边都 0/1/2（以少的为准）
     *     情况2-A [1文,1图,3图]-> n=3，前两方恒0，第三方 0/1/2
     *     情况2-B [3文,1图,1图]-> n=3，文 0/1/2，两图恒0
     *     情况2-C [3文,4图,5图]-> n=3，各方 0/1/2（以最少的为基数）
     *     1文3图                -> 同情况2，只是方数=4
     *
     * @param {Array<Array>} groups 每一方按顺序排好的数组（只用到 .length）
     * @returns {{n:number, seq:number[][]}} seq[k][i] = 第 k 轮第 i 方取的下标
     */
    C.pairRounds = function (groups) {
        const gs = (groups || []).map((g) => (g || []));
        if (!gs.length) return { n: 0, seq: [] };
        const lens = gs.map((g) => g.length);
        if (lens.some((x) => !x)) return { n: 0, seq: [] };   // 有空方 -> 配不出整轮
        const multi = lens.filter((x) => x > 1);
        const n = multi.length ? Math.min.apply(null, multi) : 1;
        const seq = [];
        for (let k = 0; k < n; k++) seq.push(lens.map((len) => (len > 1 ? k : 0)));
        return { n: n, seq: seq };
    };

    // ------------------------------------------------------------------
    // 多方组（1 文本 + K 个"素材图"节点 -> 一次生成 -> 收图节点）
    // 2026-11-20 用户规则：这类链上点任意批量节点的运行键，效果要一样。
    //
    // 客观判定（不靠猜、不靠配对线）：
    //   · 收图节点 = "输入图片"口接了生成链（VAEDecode 等）的图片批量节点；
    //     它装的是**产物**，不参与配对，只负责把生成的图收进卡片框。
    //   · 素材节点 = "输入图片"口**空着**的图片批量节点；卡片是手工加的素材，
    //     靠自己的卡片输出喂给下游拼接（图1人物 / 图2服装 ...）。
    //   · 文本节点 = 给这条链供词的那个文本批量节点。
    // 206→207→218 那种串联链里，207 的"输入图片"口接着 206 的输出，
    // 会被判成收图节点而不是素材 —— 所以这套判定不会误伤普通流水线。
    // ------------------------------------------------------------------
    /** 图片批量节点的"输入图片"口是否接着上游（接了=收图节点，空着=素材节点）。 */
    C.imgHasUpstream = function (node) {
        if (!node) return false;
        try {
            const inp = (node.inputs || []).find((i) => i && i.name === "输入图片");
            return !!(inp && inp.link != null);
        } catch (e) { return false; }
    };

    /**
     * 从被点节点找它所属的"多方组"。
     * @returns {null|{text:object|null, mats:object[], sink:object, nodes:object[]}}
     *   text=文本节点；mats=素材图片节点（参与配对，按 id 排）；
     *   sink=收图节点（不参与配对）；nodes=整组节点（text+mats+sink，去重）。
     *   只有"至少一个素材图节点"时才成组；否则返回 null（走原来的单节点逻辑）。
     */
    C.multiGroupFor = function (node, opts) {
        if (!node || !C.app || !C.app.graph) return null;
        const type = (n) => String((n && (n.type || n.comfyClass)) || "");
        try {
            // 1) 找收图节点：优先被点节点自己（它"输入图片"接了链）；
            //    否则从它往下广搜最近的一个收图节点。
            let sink = null;
            if (type(node) === C.NODE_IMAGE_BATCH && C.imgHasUpstream(node)) sink = node;
            if (!sink) {
                const downs = C.downstreamNodes(node) || [node];
                const cands = downs.filter((n) => type(n) === C.NODE_IMAGE_BATCH
                    && !C.nodeOff(n) && C.imgHasUpstream(n));
                if (cands.length) sink = cands[0];           // downstreamNodes 是广搜，最近的先到
            }
            if (!sink) return null;                          // 没有收图节点 -> 不是这类链

            // 2) 收图节点往上找全组：文本 + 素材图（"输入图片"空着的）。
            //    sink 自己的上游也一并纳入（它接的生成链上游那一段）。
            const pool = [sink].concat(C.upstreamNodesNoTextFront(sink) || []);
            const textSet = new Set(), matSet = new Set();
            for (const n of pool) {
                if (!n || C.nodeOff(n)) continue;
                const t = type(n);
                if (t === C.NODE_TEXT_BATCH) textSet.add(n);
                else if (t === C.NODE_IMAGE_BATCH && !C.imgHasUpstream(n)) matSet.add(n);
            }
            // ★★ 2026-11-20 改成「数字定组」（用户明确要求：不连线，0 不参与，1~9 都参与）：
            //    每个素材图片节点的「图N」(pair_no) 就是**参与开关 + 顺序号**：
            //      pair_no = 0 → 这个节点不参与多方配对；
            //      pair_no > 0 → 参与，数字越小排越前（图1=底图、图2=服装图 …）。
            //    不再用"共同下游汇合"这种结构去猜——数字是用户亲手填的明确意图。
            //    收图节点自己（sink）虽也在 pool 里，但它"输入图片"口接着链，
            //    上面的 matSet 已经把它排除；即使给它填了数字也不会被当素材。
            //   ★ opts.includeUnnumbered = 只给「看图器」用（2026-11-20 用户要求）：
            //     把「图N=0」的素材（典型是底图 / 人像，它不参与配对所以没填号）也算进来，
            //     并按 0 最小自动排在最前面当「底图」列。出图 / 配对路径不传这个参数，
            //     mats 仍然只认 图N>0，行为与以前完全一致。
            const wantsUnnumbered = !!(opts && opts.includeUnnumbered);
            const mats = Array.from(matSet)
                .filter((n) => wantsUnnumbered || C.pairNo(n) > 0)
                .sort((a, b) => C.pairNo(a) - C.pairNo(b)
                    || ((Number(a.id) || 0) - (Number(b.id) || 0)));
            // 2026-11-20 用户要求：1 文本配 1/2/3… 个图片节点都要能用。
            // 只要 ≥1 个填了数字的素材图就成组；pairRounds 本身支持任意方数（含单方）。
            // 普通串联流水线不会被误伤：那种链上节点的「输入图片」接了上游，
            // 已被判成收图节点、不进 matSet，所以 mats 仍为 0 -> 走原来逻辑。
            if (mats.length < 1) return null;   // 没有任何填了数字的素材图 = 不是多方组，走原来逻辑
            // 文本节点取离 sink 最近的一个（upstreamNodes 深搜顺序里靠前的）
            const texts = Array.from(textSet);
            const text = texts.length ? texts[0] : null;
            const nodes = [];
            const seen = new Set();
            for (const n of [text].concat(mats, [sink])) {
                if (n && !seen.has(String(n.id))) { seen.add(String(n.id)); nodes.push(n); }
            }
            return { text: text, mats: mats, sink: sink, nodes: nodes };
        } catch (e) { return null; }
    };

    /**
     * 只读提示用：结构上明明是多素材拼接链（有收图节点 + ≥2 个"输入图片"空着的素材节点），
     * 但素材的「图N」还没填（填了数字的不足 2 个）—— 这时 multiGroupFor 会返回 null、
     * 按钮退回老逻辑只出 1 张。返回缺数字的素材节点列表，让按钮弹一句提示，
     * 免得用户以为坏了。**不改任何配对 / 出图行为。**
     */
    C.multiGroupMissingNos = function (node) {
        if (!node || !C.app || !C.app.graph) return [];
        const type = (n) => String((n && (n.type || n.comfyClass)) || "");
        try {
            let sink = null;
            if (type(node) === C.NODE_IMAGE_BATCH && C.imgHasUpstream(node)) sink = node;
            if (!sink) {
                const downs = C.downstreamNodes(node) || [node];
                const cands = downs.filter((n) => type(n) === C.NODE_IMAGE_BATCH
                    && !C.nodeOff(n) && C.imgHasUpstream(n));
                if (cands.length) sink = cands[0];
            }
            if (!sink) return [];
            const pool = [sink].concat(C.upstreamNodesNoTextFront(sink) || []);
            const mats = [];
            for (const n of pool) {
                if (!n || C.nodeOff(n)) continue;
                if (type(n) === C.NODE_IMAGE_BATCH && !C.imgHasUpstream(n)) mats.push(n);
            }
            if (mats.length < 2) return [];                 // 不是多素材结构 -> 不提示
            const numbered = mats.filter((n) => C.pairNo(n) > 0);
            return numbered.length < 2 ? mats : [];        // 缺数字 -> 提示给这些素材填
        } catch (e) { return []; }
    };

    /** 给一张卡片找对面**该配的那一张**（找不到返回 null）。 */
    function _counterpart(m, mine, theirs, mode) {
        if (mode === "name") {
            const k = C.nameKey(m.name);
            if (!k) return null;                    // 这张自己没名字，没法按名字配
            const cands = theirs.filter((t) => C.nameKey(t.name) === k);
            return cands.find((t) => !t.selected) || cands[0] || null;
        }
        if (mode === "random") {
            const free = theirs.filter((t) => !t.selected);
            if (!free.length) return null;           // 都配完了
            return free[Math.floor(Math.random() * free.length)];
        }
        // 「依次」和「序号」在这一步都按**全量列表里的位置**去镜像对面同一张。
        // 这里只负责"该勾哪张"，**不决定输出顺序** —— 顺序由 buildPairPlan 说了算
        // （依次=按两边参与顺序，序号=按卡片编号 #N）。
        // 用列表位置而不是"勾选集合的位置"：对面勾选是一张张加上来的，
        // 用勾选集合会越配越漂（已勾的卡片位置会变）。
        const i = mine.findIndex((x) => x.id === m.id);
        return i >= 0 ? (theirs[i] || null) : null;
    }

    /**
     * 勾选联动：本节点勾选变化后，把配对节点那边的勾选也跟上（双向）。
     *
     * 只在「两边都开着『批量配对输出』且已选好配对节点」时才干活，
     * 其余情况直接返回 —— 普通的勾选（比如只想选中几张生图）不受影响。
     *
     * 规则（用户 2026-10-09 定）：
     *   · 新勾上的卡片 -> 去对面找对应的那张（按「配对方式」），勾上并写同一个配对键；
     *   · 取消勾选的卡片 -> 把对面配过的那张**也取消并清键**。这一步必须对称：
     *     只取消一边的话两边数量就不同了，「按少的来」会把配对截断、整体错位；
     *   · **保留对面已有的勾选**（只增删对应的那一张，不清空重来）；
     *   · 按名字配却找不到同名的那张 -> **不替你勾**，交给自己决定（只提示）。
     *
     * @param node      当前操作的节点
     * @param selBefore 本次勾选变化**之前**的选中快照（布尔数组，顺序同卡片列表）
     * @returns {null|{added:number, removed:number, unmatched:number}} 没联动时返回 null
     */
    C.linkPairSelection = function (node, selBefore) {
        const peer = C.getPairNode(node);
        if (!peer) return null;
        if (C.getVal(node, "batch_pair", false) !== true) return null;
        if (C.getVal(peer, "batch_pair", false) !== true) return null;

        const mode = C.pairMode(node);
        const mine = C.getCards(node);
        const theirs = C.getCards(peer);
        const before = Array.isArray(selBefore) ? selBefore : [];

        const added = [], removed = [];
        mine.forEach((c, i) => {
            const was = !!before[i];
            const now = !!c.selected;
            if (now && !was) added.push(c);
            else if (!now && was) removed.push(c);
        });
        if (!added.length && !removed.length) return null;

        let touchedPeer = false;

        // 1) 取消：对面同一个配对键的那张也取消（两边保持对称）
        removed.forEach((m) => {
            const key = String(m.pair || "").trim();
            if (key) {
                const t = theirs.find((x) => String(x.pair || "").trim() === key);
                if (t && t.selected) { t.selected = false; t.pair = ""; touchedPeer = true; }
            }
            m.pair = "";
        });

        // 2) 新增：给每张找对面该配的那张
        const nextKey = () => {
            let mx = 0;
            [].concat(mine, theirs).forEach((c) => {
                const n = parseInt(String((c && c.pair) || "").trim(), 10);
                if (!isNaN(n) && n > mx) mx = n;
            });
            return String(mx + 1);
        };

        let unmatched = 0;
        added.forEach((m) => {
            // 之前配过（键还在）：优先按老键把对面那张接回来，避免重新随机
            const oldKey = String(m.pair || "").trim();
            if (oldKey) {
                const t = theirs.find((x) => String(x.pair || "").trim() === oldKey);
                if (t) { t.selected = true; touchedPeer = true; return; }
            }
            const t = _counterpart(m, mine, theirs, mode);
            if (!t) { unmatched++; m.pair = ""; return; }
            t.selected = true;
            const k = nextKey();
            m.pair = k;
            t.pair = k;
            touchedPeer = true;
        });

        C.setCards(node, mine);
        if (touchedPeer) {
            C.setCards(peer, theirs);
            try {
                if (peer.__tbListEl) C.updateCardSelection(peer.__tbListEl, theirs);
                // 刷新对面的状态行 + 配对行提示（对面面板没建过就跳过）
                if (typeof peer.__tbRefreshStatus === "function") peer.__tbRefreshStatus();
                else peer.__tbPairSync?.();
                peer.setDirtyCanvas?.(true, true);
            } catch (e) { /* 对面面板还没建好，忽略 */ }
        }
        return { added: added.length, removed: removed.length, unmatched: unmatched };
    };

    /** 工作流里指定类型的全部节点（不传类型就是全部）。 */
    C.nodesOfType = function (type) {
        try {
            const all = (app?.graph?._nodes) || [];
            if (!type) return all.slice();
            return all.filter((n) => String((n && (n.type || n.comfyClass)) || "") === type);
        } catch (e) {
            return [];
        }
    };

    // ==================================================================
    // 「连线即配对」—— 2026-10-13 新增（用户定的新方案）
    //
    // 原来靠「匹配方式 + 配对节点」两个下拉决定谁配谁；现在改成**看连线**：
    //   文本批量处理.配对（输出口） --一或几根线--> 图片批量加载.配对（输入口）
    // 连上就是一组，不连就是不配对。一个文本节点可以接多个图片节点，
    // 那它就是这组的「文本总控」：第 i 条提示词配每个图片节点的第 i 张。
    //
    // 两个下拉已经从界面撤掉；后端需要的 batch_pair / pair_node_id / pair_plan
    // 全部由 syncPairFields() 从连线**推导后写回**，所以后端零改动。
    // ==================================================================

    /** 本节点配对的对方节点（**连线优先**，读不到连线才回退到 pair_node_id 字段）。 */
    C.getPairNode = function (node) {
        if (!node) return null;
        try {
            const peer = C.pairPeerByLink(node);
            if (peer) return peer;
        } catch (e) { /* 忽略 */ }
        const id = String(C.getVal(node, "pair_node_id", "") || "").trim();
        if (!id) return null;
        try {
            return app.graph.getNodeById(id) || null;
        } catch (e) {
            return null;
        }
    };

    /**
     * 沿连线找对端。
     * 图片节点：看「配对批量文本」输入口那一根线的来源节点。
     * 文本节点：看「配对批量图片」输出口接出去的第一个图片节点（要全量请用 pairPeers）。
     */
    C.pairPeerByLink = function (node) {
        if (!node) return null;
        const type = String(node.type || node.comfyClass || "");
        try {
            if (type === C.NODE_IMAGE_BATCH) {
                const inp = (node.inputs || []).find((i) => i && i.name === C.PAIR_IN);
                const lid = inp && inp.link != null ? inp.link : null;
                const l = lid != null ? app.graph.links[lid] : null;
                if (!l) return null;
                const src = app.graph.getNodeById(l.origin_id);
                if (src && String(src.type || src.comfyClass || "") === C.NODE_TEXT_BATCH) return src;
                return null;
            }
            const peers = C.pairPeers(node);
            return peers.length ? peers[0] : null;
        } catch (e) {
            return null;
        }
    };

    /**
     * 文本节点这一组里的**所有**图片节点，按「图N」排序
     * （没编号的按画布位置兜底：先上后下、再左到右）。
     *
     * 反向关系只有文本节点这一侧拿得到（一个输出口可以扇出到多根线）；
     * 图片节点那侧永远只有一根线进来，所以它只知道"我属于谁"。
     */
    C.pairPeers = function (node) {
        const out = [];
        if (!node) return out;
        try {
            const slot = (node.outputs || []).findIndex((o) => o && o.name === C.PAIR_OUT_NAME);
            if (slot < 0) return out;
            const links = (node.outputs[slot].links || []).slice();
            for (const lid of links) {
                const l = lid != null ? app.graph.links[lid] : null;
                if (!l) continue;
                const n = app.graph.getNodeById(l.target_id);
                if (n && !out.includes(n)) out.push(n);
            }
        } catch (e) { /* 忽略 */ }
        out.sort((a, b) => (C.pairNo(a) || 999) - (C.pairNo(b) || 999)
            || ((a.pos ? a.pos[1] : 0) - (b.pos ? b.pos[1] : 0))
            || ((a.pos ? a.pos[0] : 0) - (b.pos ? b.pos[0] : 0)));
        return out;
    };

    /**
     * 滚轮切「图N」：只在 0..9 之间循环（用户 2026-11-20 定）。
     * 手打数字仍可到 PAIR_NO_MAX；>9 的值一滚就先落回 9 这一档再走。
     * @param cur 当前值
     * @param dir >0 = 向下滚（加一），<=0 = 向上滚（减一）
     */
    C.wheelPairNo = function (cur, dir) {
        const v = Math.max(0, Math.min(9, Math.floor(Number(cur) || 0)));
        return dir > 0 ? (v + 1) % 10 : (v + 9) % 10;
    };

    /** 图片节点的「图N」编号；0 = 还没编号（不参与）。 */
    C.pairNo = function (node) {
        const v = Math.floor(Number(C.getVal(node, C.PAIR_NO, 0) || 0));
        return Number.isFinite(v) && v > 0 ? Math.min(v, C.PAIR_NO_MAX) : 0;
    };

    /** 写「图N」编号（自动夹在 0..16）。 */
    C.setPairNo = function (node, v) {
        const n = Math.max(0, Math.min(C.PAIR_NO_MAX, Math.floor(Number(v) || 0)));
        C.setVal(node, C.PAIR_NO, n);
        return n;
    };

    /**
     * 给这一组里**还没编号**的图片节点自动填「图N」。
     * 用户手填过的号一律不动（先占位），剩下按画布位置从上到下依次补。
     * 这样开箱即用，不用一个个手填；填过之后想改随时改。
     */
    C.autoNumberPeers = function (textNode) {
        try {
            const peers = C.pairPeers(textNode);
            if (!peers.length) return;
            if (peers.length === 1) {
                if (!C.pairNo(peers[0])) C.setPairNo(peers[0], 1);
                return;
            }
            const used = new Set();
            peers.forEach((n) => { const v = C.pairNo(n); if (v > 0) used.add(v); });
            const unset = peers.filter((n) => !C.pairNo(n))
                .sort((a, b) => ((a.pos ? a.pos[1] : 0) - (b.pos ? b.pos[1] : 0)));
            let next = 1;
            for (const n of unset) {
                while (used.has(next) && next <= C.PAIR_NO_MAX) next++;
                if (next > C.PAIR_NO_MAX) break;
                C.setPairNo(n, next);
                used.add(next);
                next++;
            }
        } catch (e) { /* 忽略 */ }
    };

    /**
     * 补口兼容：**老工作流里已经存在的节点不会自带新加的口**
     * （ComfyUI 按存档里的接口建节点）。这里在读档 / 建面板后补上，
     * 免得要用户把节点删掉重建。幂等，随便调。
     *
     * @returns 本次补了几个口（0 = 本来就齐全）
     */
    /**
     * 端口改名（2026-10-13 用户定的新名字）。
     *
     * 老工作流里存的是旧名（图片口 image_in、配对口 pair_in / 文本节点输出「配对」），
     * 而 ComfyUI 打开工作流时是**按存档里的端口名**把槽建出来的 —— 光改后端
     * INPUT_TYPES 里的键名，老节点上的槽还是旧名，提交时 key 对不上，连线会被丢掉。
     * 所以在这里**就地改名**：只动 name（显示名跟着变），连线按槽位存在、不受影响。
     * 幂等：名字已经是新的就什么都不做。
     *
     * @returns 改了几个端口
     */
    C.migratePortNames = function (node) {
        if (!node) return 0;
        let n = 0;
        const ren = (arr, from, to) => {
            (arr || []).forEach((p) => {
                if (!p || p.name !== from) return;
                p.name = to;
                if (!p.label) p.label = to;   // 有些版本画的是 label，一并对齐
                n++;
            });
        };
        try {
            const type = String(node.type || node.comfyClass || "");
            if (type === C.NODE_IMAGE_BATCH) {
                ren(node.inputs, C.IMAGE_IN_OLD, C.IMAGE_IN);
                ren(node.inputs, C.PAIR_IN_OLD, C.PAIR_IN);
            } else if (type === C.NODE_TEXT_BATCH) {
                ren(node.outputs, C.PAIR_OUT_NAME_OLD, C.PAIR_OUT_NAME);
            }
        } catch (e) { /* 忽略 */ }
        return n;
    };

    C.ensurePairPorts = function (node) {
        if (!node) return 0;
        const type = String(node.type || node.comfyClass || "");
        let added = 0;
        // 先改名、再补口：老工作流的槽先用新名，缺了才新建
        try { C.migratePortNames(node); } catch (e) { /* 忽略 */ }
        try {
            if (type === C.NODE_IMAGE_BATCH) {
                if (!(node.inputs || []).some((i) => i && i.name === C.PAIR_IN)) {
                    node.addInput(C.PAIR_IN, C.PAIR_TYPE);
                    added++;
                }
            } else if (type === C.NODE_TEXT_BATCH) {
                if (!(node.outputs || []).some((o) => o && o.name === C.PAIR_OUT_NAME)) {
                    node.addOutput(C.PAIR_OUT_NAME, C.PAIR_TYPE);
                    added++;
                }
            }
        } catch (e) { /* 忽略 */ }
        return added;
    };

    /**
     * 把「连线推导出来的配对关系」写回后端要用的字段 —— 后端因此一行都不用改：
     *   · pair_node_id : 后端靠它在本次 prompt 里找到对方节点的卡片数，算「按少的来」
     *   · batch_pair   : 后端靠它决定"输出一条还是一串"（连上了 = 一组 = 一串）
     *   · pair_no      : 图片节点的「图N」，纯标签，只给界面和对号入座用
     * 幂等。
     *
     * @returns 是否发生了改动
     */
    C.syncPairFields = function (node) {
        if (!node) return false;
        const type = String(node.type || node.comfyClass || "");
        let changed = false;
        try {
            if (type === C.NODE_IMAGE_BATCH) {
                const peer = C.pairPeerByLink(node);
                const pid = peer ? String(peer.id) : "";
                if (String(C.getVal(node, "pair_node_id", "") || "") !== pid) {
                    C.setVal(node, "pair_node_id", pid);
                    changed = true;
                }
                // 「全部输出」不需要配对对象，但 batch_pair 必须开着 —— 后端靠它
                // 决定"输出一张还是一整串"。
                const want = !!peer || C.pairMode(node) === "all";
                if (C.getVal(node, "batch_pair", false) !== want) {
                    C.setVal(node, "batch_pair", want);     // 连上了就是一组 -> 输出一串
                    changed = true;
                }
            } else if (type === C.NODE_TEXT_BATCH) {
                const peers = C.pairPeers(node);
                const pid = peers.length ? String(peers[0].id) : "";
                if (String(C.getVal(node, "pair_node_id", "") || "") !== pid) {
                    C.setVal(node, "pair_node_id", pid);
                    changed = true;
                }
                const want = peers.length > 0 || C.pairMode(node) === "all";
                if (C.getVal(node, "batch_pair", false) !== want) {
                    C.setVal(node, "batch_pair", want);
                    changed = true;
                }
                C.autoNumberPeers(node);
            }
            // 逐张循环会把 action 临时改成 "out_one"，跑完自己还原成 "out"。
            // 中途被打断（关页面 / 强停 / 存盘在跑动中）会把它留在 "out_one"，
            // 之后这个节点就**永远只吐第 1 张** —— 面板刷新时顺手纠回来。
            // 正在跑的时候 __tbBusy 是 true，绝不碰。
            if (!node.__tbBusy && String(C.getVal(node, "action", "out")) === "out_one") {
                C.setVal(node, "action", "out");
                changed = true;
            }
        } catch (e) { /* 忽略 */ }
        return changed;
    };

    /** 图片节点的「图N」徽标文案（0 → 「图?」）。 */
    C.pairNoLabel = function (node) {
        const v = C.pairNo(node);
        return v > 0 ? ("图" + v) : "图?";
    };

    /**
     * 把配对关系说成一句人话（状态栏用）。
     *
     * @param onlyPaired true = 没配对就返回空串（2026-10-13 用户要求：别再摆一句
     *   「未配对：把…接到…」的提醒，用户嫌烦；没配对就干脆什么都不显示）
     */
    C.pairGroupText = function (node, onlyPaired) {
        const type = String(node.type || node.comfyClass || "");
        try {
            if (type === C.NODE_IMAGE_BATCH) {
                const peer = C.pairPeerByLink(node);
                if (!peer) return onlyPaired ? "" : "未配对：把「文本批量处理」的「配对批量图片」口接到本节点的「配对批量文本」口";
                const t = peer.title || (peer.type + " #" + peer.id);
                return "已配对 · " + C.pairNoLabel(node) + " ← 「" + t + "」";
            }
            const peers = C.pairPeers(node);
            if (!peers.length) return onlyPaired ? "" : "未配对：把本节点的「配对批量图片」口接到各「图片批量加载」的「配对批量文本」口";
            const parts = peers.map((n) => C.pairNoLabel(n) + " #" + n.id);
            return "配对 " + peers.length + " 个图片节点：" + parts.join("  ");
        } catch (e) {
            return "";
        }
    };

    /**
     * 状态行下面那一行（取代原来的「匹配方式 + 配对节点」两个下拉）。
     *
     * @param node 当前节点
     * @param opts {
     *      withSaveLocal : 图片节点用 —— 显示「保存 / 预览」勾选
     *      withPairNo    : 图片节点用 —— 显示「图 [N]」编号框
     *      onChange      : 任何值变化后的回调
     * }
     */
    C.makeGroupRow = function (node, opts) {
        opts = opts || {};
        const noText = !!opts.noText;      // 只要「图N + 预览」这一小块（塞到别的行里用）
        const accent = !!opts.accent;      // 换个配色（和上面那排按钮区分开）
        const wrap = document.createElement("div");
        wrap.setAttribute("data-tb-group", "1");
        wrap.style.cssText = noText
            ? "display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:0 0 auto;"
              + "font-size:10px;color:#2f8f74"
            : "display:flex;align-items:center;gap:6px;flex-wrap:wrap;"
              + "margin:0 0 5px;font-size:10px;color:var(--descrip-text,#888)";

        const BOX_CSS = accent
            ? "font-size:10px;padding:1px 4px;border-radius:4px;"
              + "border:1px solid rgba(60,170,135,0.65);"
              + "background:rgba(60,170,135,0.12);color:#2f8f74"
            : "font-size:10px;padding:1px 4px;border-radius:4px;"
              + "border:1px solid rgba(127,127,140,0.45);"
              + "background:var(--comfy-input-bg,#fff);color:var(--input-text,#222)";

        // ① 只读文案：这一对/这一组现在是什么关系
        //    noText = true 时**不建**这一行（调用方要把它塞进"传递方式"那一行里并排摆）
        const lab = noText ? null : document.createElement("span");
        if (lab) {
            lab.style.cssText = "flex:1 1 100%;white-space:normal;line-height:1.5";
            wrap.appendChild(lab);
        }

        // ② 「图N」编号框（图片节点）
        let noInput = null;
        if (opts.withPairNo) {
            const l2 = document.createElement("label");
            l2.style.cssText = "display:flex;align-items:center;gap:3px;"
                + "user-select:none;white-space:nowrap;flex:0 0 auto";
            l2.title = "本节点在多方组里是「图几」——直接打数字，不需要连线。\n"
                + "· 0 = 不参与（默认）。\n"
                + "· 1~9 = 参与，数字越小越靠前（图1=底图、图2=服装 …）。\n"
                + "· 点一下框，滚鼠标滚轮在 0~9 里循环选。\n"
                + "· 也可以直接打数字，最大 100；输入即生效。\n"
                + "· Esc 回到改之前的值。\n"
                + "它对应下游的 media_N 和提示词里的 <imageN>，"
                + "靠它对齐就不会把图1和图2弄反。";
            const sp = document.createElement("span");
            sp.textContent = "图";
            // 2026-11-20 四次修：用户要「点一下，滚鼠标滚轮在 0~9 里选」。
            //   · 用 type=number：Chrome 不会把账号密码自动填充弹到这里（截图里那个遮挡框）；
            //   · 聚焦后滚轮 0~9 循环（preventDefault，别让画布跟着缩放）；
            //   · 直接打字仍可填到 100，输入即生效。
            //   小箭头会占宽，注入一段 CSS 把 number 的上下箭头藏掉。
            if (!document.getElementById("tb-pair-no-style")) {
                const st = document.createElement("style");
                st.id = "tb-pair-no-style";
                st.textContent = ".tb-pair-no{-moz-appearance:textfield;appearance:textfield}"
                    + ".tb-pair-no::-webkit-outer-spin-button,"
                    + ".tb-pair-no::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}";
                (document.head || document.documentElement).appendChild(st);
            }
            noInput = document.createElement("input");
            noInput.type = "number";
            noInput.className = "tb-pair-no";
            noInput.min = "0";
            noInput.max = String(C.PAIR_NO_MAX);
            noInput.step = "1";
            noInput.setAttribute("autocomplete", "off");
            noInput.setAttribute("spellcheck", "false");
            noInput.style.cssText = BOX_CSS
                + ";width:34px;margin:0;text-align:center;cursor:ns-resize;"
                + "font-variant-numeric:tabular-nums";
            noInput.addEventListener("focus", () => {
                noInput.__tbPrevNo = C.pairNo(node) || 0;   // Esc 用
            });
            noInput.addEventListener("input", (e) => {
                e.stopPropagation();
                const clean = noInput.value.replace(/[^\d]/g, "").slice(0, 3);
                if (clean !== noInput.value) noInput.value = clean;
                // 输入即生效：空框按 0 记；超 100 立刻把框里也收成 100。
                const n = C.setPairNo(node, noInput.value);
                if (noInput.value !== "" && String(n) !== noInput.value) {
                    noInput.value = String(n);
                }
            });
            noInput.addEventListener("wheel", (e) => {
                // 先点一下（聚焦）才接管滚轮，免得只是在节点上划过去就改数。
                if (document.activeElement !== noInput) return;
                e.preventDefault();
                e.stopPropagation();
                const next = C.wheelPairNo(C.pairNo(node), e.deltaY > 0 ? 1 : -1);
                C.setPairNo(node, next);
                noInput.value = String(next);
            }, { passive: false });
            noInput.addEventListener("change", (e) => {
                e.stopPropagation();
                const n = C.setPairNo(node, noInput.value);
                noInput.value = String(n);
                if (opts.onChange) opts.onChange();
            });
            noInput.addEventListener("blur", () => {
                if (noInput.value === "") noInput.value = "0";
            });
            noInput.addEventListener("keydown", (e) => {
                e.stopPropagation();   // 别让退格/Delete 被画布当成「删节点」
                if (e.key === "Enter") {
                    e.preventDefault();
                    noInput.blur();
                } else if (e.key === "Escape") {
                    C.setPairNo(node, noInput.__tbPrevNo ?? 0);
                    noInput.value = String(C.pairNo(node) || 0);
                    noInput.blur();
                }
            });
            noInput.addEventListener("dblclick", (e) => e.stopPropagation());
            l2.append(sp, noInput);
            l2.addEventListener("pointerdown", (e) => e.stopPropagation());
            l2.addEventListener("click", (e) => e.stopPropagation());
            wrap.appendChild(l2);
        }

        // ③ 「保存 / 预览」勾选（图片节点；用户 2026-10-09 定的口径：
        //    勾上显示「保存」，不打勾显示「预览」，文字跟着状态实时变）
        let saveCb = null;
        let saveSpan = null;
        let saveLab = null;
        function syncSaveLabel() {
            if (!saveCb) return;
            const on = !!saveCb.checked;
            saveSpan.textContent = on ? "保存" : "预览";
            const tip = on
                ? "已勾选【保存】：会写出正式文件（放在 ComfyUI 的 input 目录，电脑上能找到）。"
                : "未勾选【预览】：只在节点里预览，不产生正式文件"
                  + "（图放在临时目录，重启 ComfyUI 后就没有了）。";
            saveLab.setAttribute("title", tip);
            saveCb.title = tip;
            saveSpan.title = tip;
        }
        if (opts.withSaveLocal) {
            saveLab = document.createElement("label");
            saveLab.style.cssText = "display:flex;align-items:center;gap:3px;"
                + "user-select:none;white-space:nowrap;flex:0 0 auto"
                + (accent ? ";color:#2f8f74" : "");
            saveCb = document.createElement("input");
            saveCb.type = "checkbox";
            saveCb.style.cssText = "margin:0;cursor:pointer";
            saveSpan = document.createElement("span");
            saveLab.append(saveCb, saveSpan);
            saveLab.addEventListener("pointerdown", (e) => e.stopPropagation());
            saveLab.addEventListener("click", (e) => e.stopPropagation());
            saveCb.addEventListener("change", (e) => {
                e.stopPropagation();
                C.setVal(node, "save_local", !!saveCb.checked);
                syncSaveLabel();
                if (opts.onChange) opts.onChange();
            });
            wrap.appendChild(saveLab);
        }

        /** 重新读一遍状态并刷新界面（幂等，可在任何时机调）。 */
        function refreshGroup() {
            try {
                C.ensurePairPorts(node);
                C.syncPairFields(node);
            } catch (e) { /* 忽略 */ }
            // 只读文案：**没配对就不显示**（用户 2026-10-13 要求去掉"未配对…"那句提醒）。
            // 这一行没有别的东西时，整行一起收掉，不留空档。
            if (lab) {
                const txt = C.pairGroupText(node, true);
                lab.textContent = txt;
                lab.style.display = txt ? "" : "none";
                wrap.style.display = txt ? "" : "none";
            }
            if (noInput) {
                // 输入框正在被编辑时绝不覆写（否则打字打到一半会被后台刷新冲掉）。
                // 其余时刻跟着 pair_no 走：0 不参与，正数就是顺序号。
                if (document.activeElement !== noInput) {
                    noInput.value = String(C.pairNo(node) || 0);
                }
            }
            // 默认「预览」（不勾）：用户 2026-10-14 明确要求默认不保存。
            if (saveCb) saveCb.checked = C.getVal(node, "save_local", false) === true;
            syncSaveLabel();
        }

        // 挂同步钩子。图片节点上 makeGroupRow 会被调**两次**（一次是并排摆的
        // 「图N + 预览」，一次是下面那行只读文案），所以 noText 那个用另一个名字，
        // 免得后一次把前一次的钩子覆盖掉 —— 覆盖了「图N」就再也不跟着数据刷新了。
        if (noText) node.__tbPairBitsSync = refreshGroup;
        else node.__tbGroupSync = refreshGroup;
        refreshGroup();
        return wrap;
    };

    /**
     * 把一个节点的配对状态**彻底复位**（用户 2026-10-09 定：甩掉旧对象就连方式一起复位）。
     *
     * 顺序很关键：先把 `pair_node_id` 清空，再去复位「匹配方式」——
     * 因为 `setPairMode()` 会顺手把方式写给"当前配对的那个节点"，
     * 指针还在的话会把正要配上的那一方也一起清掉。
     */
    C.unpairNode = function (node) {
        if (!node) return;
        C.setVal(node, "pair_node_id", "");
        C.setVal(node, "pair_plan", "");
        C.setPairMode(node, "none");            // 顺带关掉 batch_pair
        try { node.__tbPairSync?.(); } catch (e) { /* 面板还没建 */ }
        try { node.__tbRefreshStatus?.(); } catch (e) { /* 同上 */ }
    };

    /** 拆掉「我」牵着的所有配对：我配的那个人 + 配我的那些人 + 我自己。 */
    C.unpairAll = function (node) {
        if (!node) return;
        const peer = C.getPairNode(node);
        if (peer) C.unpairNode(peer);
        for (const n of C.nodesOfType(null)) {
            if (n === node || !n) continue;
            if (String(C.getVal(n, "pair_node_id", "") || "") === String(node.id)) {
                C.unpairNode(n);
            }
        }
        C.unpairNode(node);
    };

    /**
     * 写配对关系 —— 必须**双边都写**。
     * 后端是靠本次提交的 prompt 去看对方节点的 cards_json 来算「按少的来」；
     * 只写一边的话另一边找不到人，数量就永远对不齐。
     *
     * 换对象时**先把旧关系拆干净**（用户 2026-10-09 定）：
     * 只写新对像、不清旧对象的话，旧对象还以为自己配着本节点，
     * 会按本节点的计划长度截断自己 → 三个节点互指、张数错位。
     * 拆的时候要跳过"正在配的这一方"，别把自己刚配好的关系又抹了。
     */
    C.setPair = function (node, other) {
        const oldMine = C.getPairNode(node);                        // 我原来配的
        const oldTheirs = other ? C.getPairNode(other) : null;      // 对方原来配的
        if (oldMine && oldMine !== other) C.unpairNode(oldMine);
        if (oldTheirs && oldTheirs !== node) C.unpairNode(oldTheirs);
        C.setVal(node, "pair_node_id", other ? String(other.id) : "");
        if (other) C.setVal(other, "pair_node_id", String(node.id));
    };

    /** 挑一个"最像"的配对对象：优先沿用已存的，其次图里唯一的那个。 */
    C.autoPairNode = function (node, otherType) {
        const cur = C.getPairNode(node);
        if (cur && String(cur.type || cur.comfyClass || "") === otherType) return cur;
        const all = C.nodesOfType(otherType);
        return all.length === 1 ? all[0] : null;
    };

    /** 一次算清配对状态（状态栏 / 按钮 / 校验共用同一份口径）。 */
    C.pairInfo = function (node, otherType) {
        const other = C.getPairNode(node);
        const ok = !!other && (!otherType
            || String(other.type || other.comfyClass || "") === otherType);
        // 用 pairCards（勾选优先 + 按配对键排序）—— 和后端同口径
        const mineCards = C.pairCards(C.getCards(node));
        const theirCards = ok ? C.pairCards(C.getCards(other)) : [];
        const mode = C.pairMode(node);
        const mineOn = C.isPaired(mode) && C.getVal(node, "batch_pair", false) === true;
        const otherOn = ok
            ? (C.isPaired(C.pairMode(other)) && C.getVal(other, "batch_pair", false) === true)
            : false;

        // "会跑几个"优先看**已经写下来的配对计划长度**（稳定，不会因为随机匹配
        // 每次重摇而跳数字）；还没算过计划时先用卡片数估一个。
        let pairs = ok ? Math.min(mineCards.length, theirCards.length) : mineCards.length;
        if (mineOn && otherOn) {
            const n = _planLen(C.getVal(node, "pair_plan", ""));
            if (n > 0) pairs = n;
        }
        return {
            other: ok ? other : null,
            mineCards,
            theirCards,
            mine: mineCards.length,
            theirs: theirCards.length,
            mineOn: mineOn,
            otherOn: otherOn,
            pairs: pairs,
            mode: mode,
        };
    };

    /** 匹配方式的中文名。 */
    C.pairModeLabel = function (m) {
        const hit = C.PAIR_MODES.find((x) => x[0] === (m || C.DEFAULT_PAIR_MODE));
        return hit ? hit[1] : "依次匹配";
    };

    /** 名字比较用：只取文件名、去掉后缀、忽略大小写（"图1.PNG" 与 "图1" 视为同名）。 */
    C.nameKey = function (s) {
        const t = String(s || "").trim();
        if (!t) return "";
        const base = t.split(/[\\/]/).pop() || "";
        return base.replace(/\.[A-Za-z0-9]{1,6}$/, "").toLowerCase();
    };

    /**
     * 名字校验：**序号优先，名字只提示不拦截**（用户 2026-10-09 定）。
     * 两侧都带名字、且对不上时才提醒；最多给 3 条，不刷屏。
     */
    C.pairNameWarnings = function (mineCards, theirCards, pairs) {
        const out = [];
        const n = Math.min(pairs || 0, mineCards.length, theirCards.length);
        for (let i = 0; i < n; i++) {
            const a = C.nameKey(mineCards[i] && mineCards[i].name);
            const b = C.nameKey(theirCards[i] && theirCards[i].name);
            if (a && b && a !== b) {
                out.push("第 " + (i + 1) + " 对名字对不上：「" + a + "」配的是「" + b
                    + "」（仍按序号配，名字只是提醒）");
                if (out.length >= 3) break;
            }
        }
        return out;
    };

    /**
     * 配对状态的一句话描述（状态栏用）。
     * fmtMine / fmtTheirs 用于把数字说成人话，比如 "3 条" / "3 张"。
     */
    C.pairStatusText = function (info, fmtMine, fmtTheirs) {
        if (info.mode === "all") return "";          // 全部输出不需要配对，别挂提示
        if (!info.other) {
            return info.mineOn ? "　⚠ 已选「匹配方式」但还没选要配对的节点" : "";
        }
        const nm = "「" + C.pairModeLabel(info.mode) + "」＋"
            + (info.other.title || (info.other.type + " #" + info.other.id));
        if (info.mineOn && info.otherOn) {
            // 用户 2026-10-09 定：不写"一次运行出 N 个"这几个字
            //（跑几张看卡片框和"共 N 张 · 已选 N 张"就够，这里只说明跟谁配、什么方式）。
            let s = "　→ " + nm;
            // 只有「依次 / 序号 / 名字」是严格一对一，数量差才值得提醒"按少的来"
            //（随机匹配是"谁多以谁为主"，输出条数天然是较多那一边，不用提示）
            if ((info.mode === "seq" || info.mode === "number" || info.mode === "name")
                && info.mine !== info.theirs) {
                // 某一边只有 1 条时不再"按少的来"，而是 1 条自动复用（见 buildPairPlan）
                s += (info.mine === 1 || info.theirs === 1)
                    ? "（" + fmtMine(info.mine) + " / " + fmtTheirs(info.theirs) + "，单条自动复用）"
                    : "（" + fmtMine(info.mine) + " / " + fmtTheirs(info.theirs) + "，按少的来）";
            }
            return s;
        }
        if (info.mineOn !== info.otherOn) {
            return "　⚠ " + nm + "：只开了一边，请两边都选好「匹配方式」";
        }
        return "　→ " + nm + "：按钮会自动同步序号";
    };

    /**
     * 造一行「配对」控件（匹配方式下拉 + 配对节点下拉 + 提示）。两个节点共用，保持手感一致。
     *   otherType  对方节点的类型（列下拉选项、判类型都用它）
     *   otherName  对方节点的中文名，比如「图片批量加载」
     *   onChange   值变化后的回调（刷新状态栏 / 画布）
     *   opts       { withSaveLocal: true } 时，行尾再挂一个开关：
     *              勾上显示【保存】（存正式文件），不打勾显示【预览】（只落临时目录）
     */
    /**
     * ⚠️ 已被取代（2026-10-13）：本函数不再被任何地方调用，保留只是为了不删掉
     * 它引用的那些工具（applyPairPlan / setPairMode / linkPairSelection 等还在用）。
     * 新方案见上面的「连线即配对」一节 + C.makeGroupRow。
     * 需要的那两块 UI（「保存 / 预览」勾选、「图N」编号）已经搬到 makeGroupRow 里了。
     */
    C.makePairRow = function (node, otherType, otherName, onChange, opts) {
        opts = opts || {};
        // 每次建面板都补挂一次"节点被删"的钩子（幂等，图被换掉也能跟上）
        try { C.installGraphHooks(C.app); } catch (e) { /* 忽略 */ }
        const wrap = document.createElement("div");
        wrap.setAttribute("data-tb-pair", "1");      // 给测试一个稳定的定位标记
        wrap.style.cssText = [
            "display:flex", "align-items:center", "gap:5px", "flex-wrap:wrap",
            "margin:0 0 5px", "font-size:10px", "color:var(--descrip-text,#888)",
        ].join(";");

        const SEL_CSS = [
            "font-size:10px", "padding:1px 3px", "border-radius:4px",
            "border:1px solid rgba(127,127,140,0.45)",
            "background:var(--comfy-input-bg,#fff)", "color:var(--input-text,#222)",
        ].join(";");

        // ① 匹配方式 —— 取代原来的「批量配对输出」勾选框
        const modeSel = document.createElement("select");
        modeSel.style.cssText = SEL_CSS + ";max-width:94px";
        C.PAIR_MODES.forEach(([v, t]) => {
            const o = document.createElement("option");
            o.value = v;
            o.textContent = t;
            modeSel.appendChild(o);
        });
        modeSel.value = C.pairMode(node);
        modeSel.title = "匹配方式（决定这次按什么顺序出图）：\n"
            + "· 依次匹配：两边按各自顺序逐个配（图1配文1、图2配文2…），数量不一致按少的来；"
            + "某一边只有 1 条时会自动复用到另一边每一条（1 条文本 × 3 张图 = 出 3 张）\n"
            + "· 全部输出：本节点勾选的卡片整串往下送，不需要配对对象"
            + "（其它节点只有 1 条时会自动复用）\n"
            + "· 序号匹配：按卡片编号 #N 对齐（图 #3 只配文 #3），某一边缺这个号就跳过\n"
            + "· 名字匹配：名字一样的图和文才配（去掉扩展名、忽略大小写）\n"
            + "· 随机匹配：谁多就以谁为主，逐个去随机配另一个\n"
            + "· 不匹配：老用法，本节点只输出一条";

        // ② 配对节点
        const sel = document.createElement("select");
        sel.style.cssText = SEL_CSS + ";max-width:150px";
        sel.title = "选一个「" + otherName + "」节点和本节点配对。";

        // ③ 保存 / 预览开关（只有图片节点要）
        //    用户 2026-10-09 定：**勾上显示「保存」，不打勾显示「预览」**，
        //    文字跟着勾选状态实时变，不再写死在标签上。
        let saveCb = null;
        let saveLab = null;
        let syncSaveLabel = null;
        if (opts.withSaveLocal) {
            saveLab = document.createElement("label");
            saveLab.setAttribute("data-tb-save", "1");   // 给测试一个稳定的定位标记
            saveLab.style.cssText = "display:flex;align-items:center;gap:3px;cursor:pointer;"
                + "user-select:none;white-space:nowrap";
            saveCb = document.createElement("input");
            saveCb.type = "checkbox";
            saveCb.style.cssText = "margin:0";
            saveCb.checked = C.getVal(node, "save_local", false) === true;
            const t2 = document.createElement("span");
            /** 标签文字 + 悬停说明都跟着勾选状态走。 */
            syncSaveLabel = function () {
                const on = !!saveCb.checked;
                t2.textContent = on ? "保存" : "预览";
                const tip = on
                    ? "已勾选【保存】：本节点收到的图会存成本地文件（放在 ComfyUI 的 input 目录，电脑上能找到）。"
                    : "未勾选【预览】：只在节点里预览，不产生正式文件（图放在临时目录，重启 ComfyUI 后就没有了）。";
                saveCb.title = tip;
                t2.title = tip;
            };
            saveLab.append(saveCb, t2);
            saveCb.addEventListener("change", () => {
                C.setVal(node, "save_local", !!saveCb.checked);
                syncSaveLabel();
                if (onChange) onChange();
            });
            syncSaveLabel();
        }

        const axis = document.createElement("span");
        axis.style.cssText = "opacity:.85;white-space:nowrap";

        function peerOf() {
            const v = String(sel.value || "");
            return v ? (C.nodesOfType(otherType).find((n) => String(n.id) === v) || null) : null;
        }

        function fillOptions() {
            const all = C.nodesOfType(otherType);
            const cur = String(C.getVal(node, "pair_node_id", "") || "");
            sel.innerHTML = "";
            const o0 = document.createElement("option");
            o0.value = "";
            o0.textContent = all.length ? ("（未选" + otherName + "）") : ("（图里没有" + otherName + "）");
            sel.appendChild(o0);
            all.forEach((n) => {
                const o = document.createElement("option");
                o.value = String(n.id);
                o.textContent = "＃" + n.id + (n.title ? (" " + n.title) : "");
                sel.appendChild(o);
            });
            sel.value = all.some((n) => String(n.id) === cur) ? cur : "";
        }

        /** 让"对面也选好"变成默认：用户只要在这边选一次，不用两个节点各点一遍。 */
        function enablePeer(peer) {
            if (!peer) return;
            if (C.isPaired(C.pairMode(peer)) && C.getVal(peer, "batch_pair", false) === true) return;
            C.setPairMode(peer, C.pairMode(node));      // 双边统一 + 打开 batch_pair
            try { peer.__tbPairSync?.(); } catch (e) { /* 对方还没建好面板 */ }
        }

        function syncAxis() {
            const info = C.pairInfo(node, otherType);
            const mode = C.pairMode(node);
            const isAll = mode === "all";
            // 「全部输出」不跟别的节点配对 —— 对象下拉置灰，免得用户以为还得选。
            try { sel.disabled = isAll; } catch (e) { /* 忽略 */ }
            const warns = (info.other && info.pairs > 0 && info.mode === "name")
                ? C.pairNameWarnings(info.mineCards, info.theirCards, info.pairs) : [];
            let t;
            if (isAll) {
                // 这一档的卖点就说清楚：勾几张就出几张，别人单条会自动复用
                t = "全部输出：勾选的 " + (info.mineCards || []).length
                    + " 条按顺序整串往下送（不用配对）";
            } else if (!C.isPaired(mode)) {
                t = "";
            } else if (!info.other) {
                // 默认方式就是「依次匹配」（要配对的），但还没选对象 —— 给一句温和的引导，
                // 让用户知道"现在还没在配对、选一下对象就能开始"（否则下拉写着"依次匹配"
                // 却没有配对效果，会很迷惑）。
                t = "（选一个" + otherName + "节点就开始按「"
                    + C.pairModeLabel(C.pairMode(node)) + "」出图）";
            } else if (info.mineOn && info.otherOn) {
                // 用户 2026-10-09 定：这行不再写"一次运行出 N 个"（跑几张看卡片框就够），
                // 只在下面对不上的时候挂个"⚠ 名字对不上"。
                t = "";
            } else if (info.mineOn !== info.otherOn) {
                t = "⚠ 对方没选，请两边都选好";
            } else {
                t = "";
            }
            // 名字对不上时给个一眼能看见的标记，详细的挂在悬停提示里
            // （只提示不拦截 —— 用户 2026-10-09 定）
            if (warns.length) t = (t ? t + " " : "") + "⚠ 名字对不上";
            axis.textContent = t;
            axis.title = warns.join("\n")
                || ("匹配方式：" + C.pairModeLabel(C.pairMode(node)) + "\n"
                    + "选好匹配方式后，勾卡片就会按这个方式配对（双向）。\n"
                    + "严格按勾选：只跑打勾的；一张没勾就不跑（只有 1 张卡时例外，默认选中）。");
            axis.style.color = warns.length ? "#d9822b" : "";
        }

        // 每次展开下拉都重扫一遍：用户可能刚加了 / 删了节点
        sel.addEventListener("mousedown", fillOptions);
        sel.addEventListener("focus", fillOptions);

        sel.addEventListener("change", () => {
            const peer = peerOf();
            C.setPair(node, peer);
            // 不管方式是不是「不配对」，对面下拉都要立刻显示"已经配上我了"；
            // 只在对面也配对时才刷新是不够的 —— 那样这边选完，对面还显示"（未选）"。
            if (peer) {
                try { peer.__tbPairSync?.(); } catch (e) { /* 对方面板还没建 */ }
                try { peer.__tbRefreshStatus?.(); } catch (e) { /* 同上 */ }
            }
            if (peer && C.isPaired(C.pairMode(node))) {
                // 方式是要配对的（默认就是「依次匹配」）→ 本节点也打开，两边必须对称，
                // 否则只有一边输出一串，"按少的来"会把配对截断。
                if (C.getVal(node, "batch_pair", false) !== true) {
                    C.setVal(node, "batch_pair", true);
                    try { node.__tbPairSync?.(); } catch (e) { /* 面板还没建 */ }
                }
                enablePeer(peer);
            } else if (!peer && C.getVal(node, "batch_pair", false) === true) {
                // 取消配对对象了：别把「批量输出」留在开着的状态 ——
                // 没有配对对象时它会把自己卡片框里的图**整串**输出，白跑一堆。
                C.setVal(node, "batch_pair", false);
                C.setVal(node, "pair_plan", "");
                try { node.__tbPairSync?.(); } catch (e) { /* 面板还没建 */ }
            }
            C.applyPairPlan(node, otherType, true);
            syncAxis();
            if (onChange) onChange();
        });

        modeSel.addEventListener("change", () => {
            const v = modeSel.value;
            C.setPairMode(node, v);              // 双边同步（对面下拉也会跟着变）
            modeSel.value = C.pairMode(node);
            let peer = peerOf();
            if (C.isPaired(v)) {
                // 还没手动选过：图里只有一个对方节点就自动配上（省一步，也避免"忘了选"）
                if (!peer) {
                    peer = C.autoPairNode(node, otherType);
                    if (peer) {
                        sel.value = String(peer.id);
                        C.setPair(node, peer);
                    }
                }
                enablePeer(peer);
            }
            C.applyPairPlan(node, otherType, true);
            syncAxis();
            if (onChange) onChange();
            if (C.isPaired(v) && C.getPairNode(node)) {
                C.toast(node, "匹配方式已改为「" + C.pairModeLabel(v) + "」。", "ok");
            }
        });

        // 对方那边改了方式，本节点也要跟着刷新（同一个图，能互相拿到引用）
        node.__tbPairSync = function () {
            modeSel.value = C.pairMode(node);
            if (saveCb) {
                saveCb.checked = C.getVal(node, "save_local", false) === true;
                if (syncSaveLabel) syncSaveLabel();      // 文字也要跟着回到「保存 / 预览」
            }
            fillOptions();
            syncAxis();
        };

        wrap.append(modeSel, sel);
        if (saveLab) wrap.appendChild(saveLab);
        wrap.appendChild(axis);
        fillOptions();
        syncAxis();
        return wrap;
    };

    // ------------------------------------------------------------------
    // 执行引擎
    // ------------------------------------------------------------------
    const NEVER = 4;      // LiteGraph.NEVER

    function _mute(nodes) {
        const saved = [];
        for (const n of nodes) {
            try {
                saved.push([n, n.mode]);
                n.mode = NEVER;
                n.setDirtyCanvas?.(true, true);
            } catch (e) { /* 忽略 */ }
        }
        return saved;
    }

    function _restore(saved) {
        for (const [n, m] of saved) {
            try {
                n.mode = m;
                n.setDirtyCanvas?.(true, true);
            } catch (e) { /* 忽略 */ }
        }
        try { app.canvas?.setDirty(true, true); } catch (e) { /* 忽略 */ }
    }

    /**
     * 提交一次执行。
     *   targets : 要执行到的节点 id 数组 -> 后端字段 partial_execution_targets
     *   mute    : 需要临时静音的节点数组（"只跑后段"时把上游生成链路静音）
     *
     * 关键点一：静音 -> 生成图快照 -> **立刻还原** -> 再提交快照。
     * 也就是说 ComfyUI 收到的是"静音版"快照，而界面上看到的图从头到尾都是原样。
     *
     * 关键点二：**直接 POST /prompt，不走 api.queuePrompt**。原因：
     *   1) 后端只认 snake_case 的 `partial_execution_targets`（server.py）。
     *      参数名一旦写错，就退化成"全量执行"——于是工作流里任何一个无关的坏节点，
     *      都能让我们的按钮集体失灵（实机日志里就是被 output 318 的链路拖垮的）。
     *   2) 直接发才能拿到后端原始的 error / node_errors，把失败原因原样讲给用户。
     */
    C.submit = async function (node, targets, mute, patch) {
        let saved = [];
        let out = null;
        let workflow = null;
        try {
            if (mute && mute.length) saved = _mute(mute);
            const snap = await app.graphToPrompt();
            out = snap.output;
            workflow = snap.workflow;
        } finally {
            _restore(saved);
        }

        // 清理引用：断开所有**指向被静音节点**的输入。
        //
        // 为什么两件事都要做？静音（mode=4）本身能不能让节点从快照里消失，
        // 取决于前端版本（旧版 graphToPrompt 会跳过 mode 2/4，新版不一定）。
        // 只要那根线还在，"被静音的上游"就会被引擎当成**依赖**重新跑一遍 ——
        // 用户 2026-10-13 报的"206 收完图、跑后段时前段（含 K 采样器）又跑了一遍"。
        // 所以这里**不依赖**静音是否生效：凡是 origin 在静音名单里、或者
        // 已经不在快照里的输入，一律摘掉 —— 前段就彻底跟这次提交无关了。
        const mutedIds = new Set((mute || []).map((x) => String(x && x.id)));
        if (out && typeof out === "object") {
            const ids = new Set(Object.keys(out));
            for (const id of ids) {
                const ins = out[id] && out[id].inputs;
                if (!ins || typeof ins !== "object") continue;
                for (const k of Object.keys(ins)) {
                    const v = ins[k];
                    if (Array.isArray(v) && v.length === 2
                        && typeof v[0] === "string"
                        && (!ids.has(v[0]) || mutedIds.has(v[0]))) {
                        delete ins[k];
                    }
                }
            }
        }

        // 「运行前端」专用兜底：只改**这次提交的快照**，绝不动画布上的控件/连线。
        // 放上面的"清理引用"之后，才能把被它摘掉的那根「输入图片」线补回来。
        if (typeof patch === "function" && node && out && typeof out === "object") {
            try {
                const ent = out[String(node.id)] || out[node.id];
                if (ent) {
                    if (!ent.inputs || typeof ent.inputs !== "object") ent.inputs = {};
                    patch(node, ent.inputs, out);
                }
            } catch (e) {
                console.warn("[batch-Buchi] 前端提交补丁失败", e);
            }
        }

        const body = {
            client_id: (api && api.clientId) || "",
            prompt: out,
            extra_data: { extra_pnginfo: { workflow: workflow } },
            front: false,
        };
        const ids = (targets || []).map((x) => String(x)).filter(Boolean);
        if (ids.length) body.partial_execution_targets = ids;

        const resp = await api.fetchApi("/prompt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });

        let data = null;
        try { data = await resp.json(); } catch (e) { /* 后端偶尔不回 JSON */ }

        if (!resp.ok || (data && data.error)) {
            const err = (data && data.error) || {};
            const lines = [err.message || ("提交被拒绝（HTTP " + resp.status + "）")];
            if (err.details) lines.push(String(err.details));
            const ne = (data && data.node_errors) || {};
            Object.keys(ne).forEach((k) => {
                const es = (ne[k] && ne[k].errors) || [];
                es.forEach((e) => {
                    lines.push("· 节点 " + k + "：" + (e.message || e.type || "校验失败"));
                });
            });
            const ex = new Error(lines.join("\n"));
            ex.txRaw = data;
            throw ex;
        }
        return data || {};
    };

    // 全局"停止"请求标志：任意节点的「停止」按钮都会置位，
    // 正在跑批的循环每一轮都会检查它，跑完自动清掉。
    let stopRequested = false;
    C.requestStop = function () { stopRequested = true; };
    C.consumeStop = function () { const v = stopRequested; stopRequested = false; return v; };
    C.isStopped = function () { return stopRequested; };

    /** 等一个 prompt 跑完。返回 history 记录或 null（超时 / 被停止）。 */
    C.waitFor = async function (promptId, timeoutMs) {
        const t0 = Date.now();
        const limit = timeoutMs || 600000;
        while (Date.now() - t0 < limit) {
            if (stopRequested) return null;
            try {
                const resp = await api.fetchApi("/history/" + promptId, { cache: "no-store" });
                const h = await resp.json();
                const rec = h ? h[promptId] : null;
                if (rec) return rec;
            } catch (e) { /* 网络抖动，继续等 */ }
            await C.sleep(350);
        }
        return null;
    };

    /** 中断当前执行并清空排队。 */
    C.interruptAndClear = async function () {
        try {
            await api.fetchApi("/interrupt", { method: "POST" });
        } catch (e) { /* 忽略 */ }
        try {
            await api.fetchApi("/queue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clear: true }),
            });
        } catch (e) { /* 忽略 */ }
    };

    // ==================================================================
    // 5. 水印
    // ==================================================================
    // 拉取失败时的兜底显示。注意 🔒 是文案自带的：后端 watermark.py 的
    // WATERMARK_TEXT 已经是 "🔒 插件更新关注抖音66953312173\nGitHub: https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi"，
    // 所以前端**不再另外拼一个 🔒**（以前拼了，页面上会显示成"🔒 🔒 …"）。
    C.watermarkText = "🔒 插件更新关注抖音66953312173\nGitHub: https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi";

    // ------------------------------------------------------------------
    // 水印可见性 —— 「只有点这个节点才显示」
    // ------------------------------------------------------------------
    // 用户 2026-10-08 定的规矩（以后所有插件统一按这个来）：
    //   点这个节点 → 面板最下方显示水印；
    //   点节点以外任何地方 → 水印消失。
    //
    // 两个实现要点：
    // ① 用 visibility 而不是 display。display:none 会让元素不占位，节点高度就会
    //    因为"点了别处"缩一下、点回来再长一下 —— 那看着很晃，也不好用。
    //    visibility:hidden 仍然占着那块地方，节点高度一动不动。
    // ② 判据就是"这个节点有没有被选中"。核心库在选中/取消选中时分别会调节点自己的
    //    onSelected / onDeselected（已在本机 comfyui_frontend_package 源码里核实：
    //    选中走 e.onSelected?.()，取消走 e.onDeselected?.()），挂这两个钩子就够了。
    C.nodeSelected = function (node) {
        try {
            const canvas = app?.canvas;
            if (!canvas) return false;
            // 新前端用 selected_nodes 字典，老前端用 selectedItems 集合，两个都看一眼
            if (canvas.selected_nodes && canvas.selected_nodes[node.id]) return true;
            if (canvas.selectedItems && typeof canvas.selectedItems.has === "function"
                && canvas.selectedItems.has(node)) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    };

    C.showWatermark = function (node, on) {
        node.__tbWmOn = !!on;
        const el = node.__tbWmEl;
        if (el && el.style) el.style.visibility = on ? "" : "hidden";
    };

    /** 按「现在有没有被选中」重新定一次水印的显隐 */
    C.syncWatermark = function (node) {
        C.showWatermark(node, C.nodeSelected(node));
    };

    /** 把「选中才显示」挂到节点原型上。每个节点类型注册时调一次即可。 */
    C.chainWatermarkHooks = function (nodeType) {
        if (!nodeType) return;
        C.chainCallback(nodeType.prototype, "onSelected", function () {
            C.showWatermark(this, true);
        });
        C.chainCallback(nodeType.prototype, "onDeselected", function () {
            C.showWatermark(this, false);
        });
    };

    // ==================================================================
    // 「别在节点上自动画图片预览」（2026-10-14）
    // ==================================================================
    /**
     * 把我们节点的「画布图片预览」按下去。
     *
     * 背景（用户 2026-10-14 报的"你为什么在节点下半部分加了这张图"）：
     *   为了图片能进「媒体资产 → 已生成 / 任务历史」，图片节点开始返回 `ui.images`。
     *   副作用：前端把它写进 `app.nodeOutputs[<id>]`，而 **ComfyUI-Easy-Use 有个全局
     *   钩子** `unsafeDrawBackground` 专门盯这张表 —— 一见节点有图输出就
     *   `showCanvasImagePreview()`，在**节点正中画一张大图**（还带 "1928 × 1088"
     *   尺寸字、右上角 ✕），把我们的卡片框和水印整个盖住。
     *   （Easy-Use：`composable/drawBackground.js` → `getNodeOutputs(node) =
     *     app.nodeOutputs[node.id]`；它的 `ImagePreviewWidget` 就是画图那支。）
     *   我们节点自己就有卡片框，不需要这套。
     *
     * ⚠ 清的是**浏览器内存里的** `app.nodeOutputs`，**不动服务端 `/history`** ——
     *   「媒体资产 / 任务历史」读的是 `/history`（`api.getJobDetail`），
     *   所以那两处照样有图。也**只清本插件的节点**，别人的节点一概不碰。
     */
    C.keepNodePreviewOff = function (node) {
        if (!node) return;
        // ① 让 Easy-Use 的判定（app.nodeOutputs[id]）落空
        try {
            const st = app && app.nodeOutputs;
            if (st && st[String(node.id)]) delete st[String(node.id)];
        } catch (e) { /* 忽略 */ }
        // ② 自带预览也一并收掉（有的前端会把它画在 node.imgs 上）
        try { if (node.imgs && node.imgs.length) node.imgs = undefined; } catch (e) { /* 忽略 */ }
        // ③ 已经挂上来的预览控件要摘掉 —— 只清数据的话它还在 node.widgets 里接着画
        try {
            const ws = node.widgets || [];
            for (let i = ws.length - 1; i >= 0; i--) {
                const nm = String((ws[i] && ws[i].name) || "");
                if (nm === "$$canvas-image-preview" || nm === "video-preview") {
                    try { if (typeof ws[i].onRemove === "function") ws[i].onRemove(); } catch (e) { /* 忽略 */ }
                    ws.splice(i, 1);
                }
            }
        } catch (e) { /* 忽略 */ }
    };

    /** 挂到节点类型上：执行完立刻清 + 每次绘制兜一道。每个节点类型注册时调一次。 */
    C.chainNoCanvasPreview = function (nodeType) {
        if (!nodeType) return;
        try {
            C.chainCallback(nodeType.prototype, "onDrawBackground", function () {
                if (this.__tbPanel) C.keepNodePreviewOff(this);
            });
        } catch (e) { /* 忽略 */ }
        if (C.__tbNoPreviewEventOn) return;
        C.__tbNoPreviewEventOn = true;
        // 执行完那一刻就清 —— 比"等下一帧"更早，Easy-Use 根本来不及看见新输出
        try {
            const a = (window.comfyAPI && window.comfyAPI.api && window.comfyAPI.api.api) || window.api;
            a?.addEventListener?.("executed", (ev) => {
                try {
                    const id = ev && ev.detail && ev.detail.node;
                    if (id == null) return;
                    const g = app && app.graph;
                    const n = (g && g.getNodeById && g.getNodeById(id))
                        || ((g && g._nodes) || []).find((x) => String(x.id) === String(id));
                    if (n && n.__tbPanel) C.keepNodePreviewOff(n);   // 只认本插件的节点
                } catch (e) { /* 忽略 */ }
            });
        } catch (e) { /* 忽略 */ }
    };

    C.buildWatermark = function (node, parent) {
        const el = document.createElement("div");
        el.className = "tb-wm";
        el.style.cssText = [
            "box-sizing:border-box", "margin-top:4px", "padding-top:4px",
            "border-top:1px dashed rgba(214,163,32,0.75)",
            "font-size:10px", "line-height:1.5", "text-align:center",
            "color:#e0b23c", "user-select:none", "letter-spacing:.3px",
        ].join(";");
        el.textContent = C.watermarkText;
        parent.appendChild(el);

        // V35：面板撑满后用 flex 分空间 —— 卡片/文本区吃 flex:1，
        // 其余行和水印不压缩，水印永远贴在面板最底边。
        try {
            const fill = node.__tbFillEl;
            const kids = parent.children ? Array.from(parent.children) : [];
            for (const k of kids) {
                if (k === el || k === fill || !k.style) continue;
                k.style.flex = "0 0 auto";
            }
            if (fill && fill.style) {
                fill.style.flex = "1 1 auto";
                fill.style.minHeight = Math.max(60, Math.round(node.__tbFillMin || 120)) + "px";
            } else {
                el.style.setProperty("margin-top", "auto");   // 无可伸缩区也要贴底
            }
            el.style.flex = "0 0 auto";
        } catch (e) { /* 忽略：不支持 flex 的旧环境走老的高度补偿 */ }

        // 记到节点上，供 onSelected / onDeselected 改显隐；
        // 建的时候先按"当前选中没有"定一次（面板重建后状态也不会丢）。
        node.__tbWmEl = el;
        C.syncWatermark(node);

        // 文案的唯一权威副本在后端，前端只显示 + 复算校验
        C.getJSON("/txt_buchi/watermark").then((d) => {
            if (!d || !d.text) return;
            el.textContent = d.text;          // 后端文案自带 🔒，前端不再拼
            const computed = C.djb2(d.text);
            const expect = String(d.expect_hash || "").toLowerCase();
            if (expect && ("0x" + computed.toString(16).padStart(8, "0")) !== expect) {
                el.textContent = "⚠ 水印校验失败：本插件文件被修改过";
                el.style.color = "#e74c3c";
                console.warn("[batch-Buchi] 水印校验失败", d);
            }
        }).catch(() => { /* 后端没起来就用兜底文案 */ });

        return el;
    };

    C.djb2 = function (text) {
        let h = 5381;
        const bytes = new TextEncoder().encode(String(text));
        for (let i = 0; i < bytes.length; i++) {
            h = ((((h << 5) + h) >>> 0) + bytes[i]) >>> 0;
        }
        return h >>> 0;
    };

    // ==================================================================
    // 6. 面板尺寸同步（"跟着节点变大变小"的全部逻辑都在这儿）
    // ==================================================================
    /**
     * 量出"节点上除面板以外"的高度：标题栏 + 上下接口 + 那些被藏起来的原生控件。
     * 做法：临时把面板 widget 的高度算成 0，再让节点自己算一次总高，差值就是它。
     * 只读不写，量完立刻把 computeSize 还原。
     */
    C._outsideHeight = function (node) {
        const w = C.findWidget(node, "tbpanel");
        let h = 0;
        if (w) {
            const old = w.computeSize;
            try {
                w.computeSize = () => [0, 0];
                h = node.computeSize ? Math.round(node.computeSize()[1]) : 0;
            } catch (e) {
                h = 0;
            } finally {
                w.computeSize = old;
            }
        }
        return h || 90;                  // 兜底：标题栏 + 上下两口
    };

    /** 面板当前的实际高度（取 offsetHeight / scrollHeight 的较大者，宁可多留不切内容）。 */
    C._panelHeight = function (root) {
        try {
            const a = root.offsetHeight || 0;
            const b = root.scrollHeight || 0;
            return Math.round(Math.max(a, b));
        } catch (e) {
            return 0;
        }
    };

    /**
     * 让"卡片区 / 预览区"（node.__tbFillEl）吃掉节点里剩下的高度。
     *
     * 用的是**增量补偿**而不是硬算：先看节点还剩多少空位（deficit = 节点高 - 面板外高 - 面板实际高），
     * 就把卡片区加/减多少。这样不管各版本前端给 DOM widget 留的边距是多少，
     * 都会在一两帧内收敛到"正好填满"，不会因为某个写死的常数不对而无限抖。
     *
     * 收窄/拉矮时保底 __tbFillMin，卡片不会缩到看不见。
     */
    C.fitFill = function (node, root) {
        const el = node.__tbFillEl;
        if (!el || !root) return;
        const nodeH = Math.round(node.size?.[1] ?? 0);
        if (!nodeH) return;
        const minH = Math.max(60, Math.round(node.__tbFillMin || 120));
        const panelH = C._panelHeight(root);
        if (!panelH) return;
        const cur = Math.round(parseFloat(el.style.height) || el.offsetHeight || 0) || minH;

        // V35：面板撑满容器 + flex 竖排时，卡片区高度由 flex-grow 决定，
        // 再写死 style.height 只会盖掉它、把水印顶回中间。交给 CSS。
        if (root.style?.display === "flex" && C._fillHostH(root) > 40) {
            node.__tbFillHost = true;
            return;
        }
        node.__tbFillHost = false;

        // 「铺满基准」：节点和面板正好贴合时的 (节点高, 卡片区高)。
        // 2026-11-10 修「拉大节点、卡片区还是一小条、下面一大片空白」：
        // 老算法靠 _outsideHeight() 量"面板外的高度"，新版前端量出来会把面板
        // 高度也算进去 => deficit 一直是 0 甚至负数，卡片区永远缩在最小高度。
        // 现在改成"按节点高度的增量一步到位"，完全不依赖那个测量值。
        if (!node.__tbFillAnchor) {
            node.__tbFillAnchor = { nodeH: nodeH, fillH: cur };
        }
        const a = node.__tbFillAnchor;
        const grew = nodeH > a.nodeH + 12;
        if (grew && !node.__tbManualSized) {
            // 立刻打上"手动尺寸"：行数自适应（fitCardsRows）看到这个标记就会让路，
            // 不会在下一帧把刚拉大的卡片区又压回 1 行。
            node.__tbManualSized = true;
            try {
                node.properties = node.properties || {};
                node.properties.tbManualSize = true;
            } catch (e) { /* 忽略 */ }
        }
        const manual = !!(node.__tbManualSized || node.properties?.tbManualSize || grew);
        if (manual) {
            // 用户拖高 300px -> 卡片区就加 300px；拖矮同理（保底 minH）。
            const target = Math.max(minH, Math.round(a.fillH + (nodeH - a.nodeH)));
            if (Math.abs(target - cur) >= 1) el.style.height = target + "px";
            return;
        }

        // 自动档：保留原来的增量补偿（行数自适应自己会改节点高度）。
        const outsideH = C._outsideHeight(node);
        const deficit = nodeH - (outsideH + panelH);
        let next = cur + deficit;
        if (next < minH) next = minH;
        if (Math.abs(next - cur) >= 1) {
            el.style.height = Math.round(next) + "px";
        }
    };

    /**
     * 图片卡片区的「行数自适应」（用户 2026-10-11 定稿）：
     *
     *   · 卡片里没有图                        -> 显示 1 行
     *   · 有图且只占了 1 行                    -> 显示 1 行
     *   · 有图且占到第 2 行（第 3 行没图）      -> 显示 2 行
     *   · 有图且占到第 3 行                    -> 显示 4 行
     *   · 有图且占到第 4 行（或更多）           -> 显示 4 行（上限）
     *
     * 也就是说：自动档最多显示 4 行，占 3 行起一律给足 4 行。
     * **用户手工调整过节点高度（拖过底边）的节点以人工为准**，本函数直接不干话。
     *
     * 判定"人工调整"：mountPanel 里包了一层 node.setSize —— 高度变化又不是本函数/
     * updateNodeHeight 自己干的（有 __tbAutoSet 记号），就当是用户拖的，此后永不再自动改。
     * 工作流加载时的 setSize 在 configuringGraph 期间发生，不算人工。
     * 注意：只认**本会话内**的实时拖拽 —— 加载旧档一律重新按行数自适应，否则老档里
     * 存的旧高度会被当成"手工调过"，这次的自动收放就永远修不到了。
     */
    /**
     * 量卡片区里每一行的实际高度（按视觉上的 y 分组，每组取最高的那张）。
     * 量不到（还没排版 / 高度是 0）就返回空数组，让调用方退回"统一高度"的老算法。
     *
     * 必须用 offsetTop / offsetHeight（**布局像素**），不能用 getBoundingClientRect：
     * 画布有缩放（100%、90%…），rect 返回的是缩放后的屏幕像素，
     * 拿来当卡片区的 style.height 会小一圈，卡片底部直接被切掉（2026-11-18 踩过）。
     */
    function _measureRowHeights(listEl) {
        try {
            const rows = new Map();
            listEl.querySelectorAll("[data-card]").forEach((c) => {
                const h = c.offsetHeight || 0;
                if (!(h > 20)) return;
                const k = Math.round(c.offsetTop);
                rows.set(k, Math.max(rows.get(k) || 0, h));
            });
            return Array.from(rows.entries()).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
        } catch (e) {
            return [];
        }
    }

    C.fitCardsRows = function (node) {
        const el = node.__tbFillEl;
        const root = node.__tbPanel;
        if (!el || !root || node.__tbAdjusting) return;
        if (node.__tbCardsKind !== "image") return;         // 只管图片卡片区
        if (node.__tbManualSized || node.properties?.tbManualSize) {
            node.__tbManualSized = true;
            return;                   // 用户手工调过或工作流已保存尺寸 -> 以人工为准
        }
        // 2026-11-10：有些前端拖边框不走 setSize 钩子、指针兜底又依赖 __tbAutoH
        // （可能还没算出来），"手动尺寸"标记就打不上。这里直接用铺满基准认出来：
        // 节点比基准高出一截 = 用户拉大了 -> 立刻按人工处理，绝不能把卡片区压回 1 行。
        const a0 = node.__tbFillAnchor;
        const nh0 = Math.round(node.size?.[1] ?? 0);
        if (a0 && nh0 > a0.nodeH + 12) {
            node.__tbManualSized = true;
            try {
                node.properties = node.properties || {};
                node.properties.tbManualSize = true;
            } catch (e) { /* 忽略 */ }
            return;
        }
        if (node.__tbZoomId) return;                        // 卡片就地展开时别动高度
        if (node.flags?.collapsed) return;                  // 节点折叠着别动，展开时自然恢复
        // 面板没排版好（量到 0）= 这会儿别算行数：宽度按 0 算会得出"每行 1 张"，
        // 反手就把节点撑成 4 行高。等它露出来 RO 会再来一次。
        if (!C._panelHeight(root)) return;
        const GAP = 6, PAD = 12;                            // 与 buildCardPanel 的 gap/padding 对齐

        /* 卡片宽度可能刚变过（节点拉宽/缩窄、拖手柄）—— 先按新宽度把每张卡的高度重算，
           再量行高，否则量到的是上一版高度（幂等，值没变时什么都不做）。 */
        C.applyCardHeights(node);

        const cards = C.getCards(node) || [];
        const n = cards.length;
        const _sz = C.getCardSize(node);
        const innerW = Math.max(0, (el.clientWidth || 0) - PAD);
        // 每行能放几张：列宽 = min(可用宽, 卡片设定宽)（与 grid 的 min(100%, --tb-card-w) 一致）
        const perRow = Math.max(1, Math.floor((innerW + GAP) / (_sz.w + GAP)));
        const occ = n ? Math.ceil(n / perRow) : 0;          // 实际占用的行数
        const shown = 1;                                    // 默认展示 1 行（4 列），多出走滚动条；手工调过则以人工为准

        /* 2026-11-18：卡片改成「按各自图片比例定高」后高度不再统一，
           所以行高要**实测**（每行取最高的那张），不能再用 行数 × 统一高度：
           混了横图竖图时那样算会把节点撑出一大片空白。 */
        let target;
        const rowH = _measureRowHeights(el);
        if (rowH.length) {
            const useH = rowH.slice(0, shown);
            target = Math.round(useH.reduce((s, h) => s + h, 0) + (useH.length - 1) * GAP + PAD);
        } else {
            target = Math.round(shown * _sz.h + (shown - 1) * GAP + PAD);
        }
        /* 2026-11-19：卡片区高度硬封顶。此前按"最多 4 行 × 竖图行高"能把节点撑到近千像素、
           一屏都放不下，而且卡片区被设成正好等于内容高 -> overflow-y:auto 永远不溢出 ->
           没滚动条。现在封顶 CARD_AREA_CAP，多出来的行走卡片区滚动条；卡片区本身已有
           overflow-y:auto，注入的 ::-webkit-scrollbar 样式让滑杆常显可见。 */
        if (target > CARD_AREA_CAP) target = CARD_AREA_CAP;

        // 2026-12-17：彻底禁止自动调用 node.setSize 改变节点高度，
        // 节点尺寸完全以工作流保存值 / 用户手动拖拽为准，卡片区通过 fitFill + 滚动条适配节点内部。
        try { C.fitFill(node, root); } catch (e) { /* 忽略 */ }
        try { C.panelSync(node, root); } catch (e) { /* 忽略 */ }
    };

    /** 新版 Vue 前端套在面板外的容器高度（<div class="dom-widget size-full">）。 */
    C._fillHostH = function (root) {
        const host = root?.parentElement;
        if (!host) return 0;
        let isFull = false;
        try {
            const cls = host.classList;
            isFull = !!(cls && (cls.contains("dom-widget") || cls.contains("size-full")));
        } catch (e) { /* 忽略 */ }
        if (!isFull && String(host.className || "").indexOf("dom-widget") < 0) return 0;
        return Math.max(host.clientHeight || 0, host.offsetHeight || 0) || 0;
    };

    /**
     * 面板在节点里最多能占多高。
     *
     * V35 真正的病根：Vue 节点模式下 LiteGraph **不会**按 widget 高度回头撑高节点
     *（布局里那句 setSize 带 `!vueNodesMode` 条件），而老 panelSync 拿「面板自身
     * 实际高度」回填 computeSize：容器高 -> 面板高 -> computeSize -> computedHeight
     * -> 容器更高，正反馈一路涨，节点却纹丝不动，面板就戳出节点底部一截。
     *
     * 改成只按「节点高度 - 面板起点」算，与面板内容完全无关，闭环被切断。
     */
    C._panelAvail = function (node) {
        const nodeH = Math.round(node.size?.[1] ?? 0);
        if (!nodeH) return 0;
        const w = C.findWidget(node, "tbpanel");
        let top = Math.round(Number(w?.y) || 0);
        if (!(top > 0)) top = 90;          // 布局前 w.y 还没赋值时的兜底（标题栏 + 上下边距）
        return Math.max(120, nodeH - top - 8);
    };

    C.panelSync = function (node, root) {
        // 宽度永远交给容器（100%），不写死像素 —— 写死会在某些前端版本里
        // 比 DOM widget 容器宽，面板就戳出节点外面去了。
        try {
            root.style.setProperty("width", "100%", "important");
            root.style.setProperty("max-width", "100%", "important");
            // 2026-11-20：读档时节点会被改宽（工作流里存的尺寸），但 DOM widget 的宿主
            // `.dom-widget` 有时还停在**建面板时**的 320px —— 面板就缩在左边、卡片挤成一列，
            // 右边一大片空节点。这里按当前节点宽度把宿主也同步一次（宽度仍由容器决定，
            // 只是把容器本身撑到节点宽度）。
            const host = root.closest?.(".dom-widget") || root.parentElement;
            if (host) {
                host.style.width = Math.max(220, Math.round(node.size?.[0] ?? 0) - 20) + "px";
            }
        } catch (e) { /* 忽略 */ }
        const avail = C._panelAvail(node);
        if (avail > 0) {
            // ① 硬保险：面板高度与宿主容器高度严格跟随节点剩余高度铺满，
            //    同时因为 w.computeSize / w.computeLayoutSize 锁死 200px，绝不反过来撑大节点
            try {
                const host = root.closest?.(".dom-widget") || root.parentElement;
                if (host) {
                    host.style.height = avail + "px";
                    host.style.maxHeight = avail + "px";
                }
                root.style.height = avail + "px";
                root.style.maxHeight = avail + "px";
                root.style.overflow = "hidden";
            } catch (e) { /* 忽略 */ }
        }
        // ② 彻底切断正反馈：不再用 avail / 内容高度去改写 w.computeSize，
        //    w.computeSize 与 w.computeLayoutSize 在 mountPanel 时已锁死为固定最小高度，
        //    防止 LiteGraph / Vue 节点在刷新或重排时把节点越撑越长。
    };

    /**
     * 去抖版「重排卡片区」—— 给 node.setSize 钩子用。
     *
     * 用户拖节点底边会连发几十次 setSize，攒到停手后再算一次，拖拽过程才不跳。
     * 顺序照 updateNodeHeight 的老规矩：**先让卡片区吃掉剩余高度，再量面板**；
     * 而 panelSync 把面板高度**缓存**进了 computeSize 的闭包里，所以量完必须再同步一次，
     * 否则 DOM widget 报的高度还是上一次的旧值（面板看着"没长高"）。
     * 只改**卡片区高度**和面板声明高度，**绝不**回头 setSize —— 用户想拖矮时不能弹回去。
     */
    C._scheduleFit = function (node) {
        try {
            if (node.__tbFitTimer) clearTimeout(node.__tbFitTimer);
            node.__tbFitTimer = setTimeout(() => {
                node.__tbFitTimer = null;
                const root = node.__tbPanel;
                if (!root) return;
                try { C.fitFill(node, root); } catch (e) { /* 忽略 */ }
                try { C.panelSync(node, root); } catch (e) { /* 忽略 */ }
            }, 80);
        } catch (e) { /* 忽略 */ }
    };

    /**
     * 让节点高度跟面板对齐：面板不被节点切掉，节点也不被面板撑破。
     *
     * 顺序很关键：**先让卡片区吃掉剩余高度，再量面板**，否则量到的是上一轮的旧高度，
     * 会和节点尺寸互相追着跑。
     */
    C.updateNodeHeight = function (node, root) {
        if (!root || node.__tbAdjusting) return;
        node.__tbAdjusting = true;
        try {
            C.panelSync(node, root);
            const w = C.findWidget(node, "tbpanel");
            if (!w) return;

            // 面板量到 0 高 = 它这会儿没排版 / 被前端临时藏起来了（拖动、缩放画布，
            // 或者节点暂时被移出可视区都会这样）。这时候算出来的 total 只有标题栏
            // 那么高，照着它 setSize 就是把节点**硬改小** —— 直接跳过，等它露出来再量。
            // （2026-10-30 用户报「手动拉大后拖一会儿画布又缩回去」）
            if (!C._panelHeight(root)) return;

            C.fitFill(node, root);                       // 卡片区自适应
            C.panelSync(node, root);                     // 面板声明高度立刻跟上，别让 DOM widget 按旧高度裁掉

            // V35：撑满模式下面板高度已经锁在节点内（panelSync 的 maxHeight +
            // computeSize 上限），节点高度是权威，不要再按 outsideH + panelH
            // 回头 setSize —— 那会把面板高度算两遍，节点一帧帧长胖。
            if (C._fillHostH(root) > 40) {
                node.__tbAutoH = Math.round(node.size?.[1] ?? 0);
                return;
            }

            const outsideH = C._outsideHeight(node);
            const panelH = Math.max(40, C._panelHeight(root));
            // 不加任何"魔法常数"：fitFill 已经把 panelH 顶到 nodeH - outsideH，
            // 所以这个 total 会稳定地等于当前高度，不会一帧一帧地长胖。
            const total = Math.max(outsideH + panelH, 80);

            // 手动拖过高度的节点：卡片区照常铺满（上面已经做了），但**节点高度绝不
            // 回头改**。用户 2026-10-11 定的规矩就是"手动调过就以人工为准"，而
            // fitCardsRows 早就守这条了、这里一直没守：
            // 拖高之后前端会重排一次 DOM widget，那一瞬间面板还是老的矮高度，
            // 这里算出的 total 就退回自动高度 —— 于是"拉大 → 拖会儿画布 → 又缩回去"。
            // 想交还给自动：右键节点 ->「恢复自动高度」。
            if (node.__tbManualSized || node.properties?.tbManualSize) {
                node.__tbManualSized = true;
                return;
            }

            // 2026-10-12（用户反复反馈"拉大了又被改回去"的真正原因）：
            // **不管这次要不要动尺寸，都必须把自动高度记下来**。
            // 原先 __tbAutoH 只在"需要纠正高度"的分支里写，于是那些天然就合适、
            // 从不需要纠正的节点，__tbAutoH 一直是 undefined —— setSize 钩子里
            // `this.__tbAutoH != null` 这道闸过不去，用户第一次拖高根本认不出来，
            // "手动尺寸"标记永远打不上，下一帧就被自动收放改回去了。
            node.__tbAutoH = total;
            const cur = Math.round(node.size?.[1] ?? 0);
            // 2026-12-17：不再反向调用 node.setSize 改大/改小节点，
            // 仅刷新铺满基准，保持节点尺寸严格等于工作流保存值或用户手动拖拽值。
            try {
                const fh = Math.round(parseFloat(node.__tbFillEl?.style.height) || 0);
                if (fh) node.__tbFillAnchor = { nodeH: cur, fillH: fh };
            } catch (e) { /* 忽略 */ }
        } catch (e) { /* 忽略 */ }
        finally { node.__tbAdjusting = false; }
    };

    // ==================================================================
    // 7. 面板外壳（统一的按键区 / 状态行 / 卡片区排版）
    // ==================================================================
    /**
     * 面板底色 = 画布上节点的 body 色（取运行时的主题值，别写死）。
     *
     * ⚠ 为什么必须**不透明**（2026-10-14 用户报的「206 面板里冒出一张大图」）：
     *   面板是盖在画布上的** HTML 层**（DOM widget）。底色只要带透明度，画布上
     *   **任何压在这块区域的东西都会透上来** —— 实测就是别的插件画在节点上的大图
     *   （ComfyUI-Easy-Use 的「画布图片预览」控件：图居中 + 底部 "1928 × 1088"
     *   尺寸字 + 右上角 ✕），连水印都被它冲得看不清。
     *   画布用什么色，我们就铺什么色 —— 观感和原来一模一样，但不再透光。
     */
    C.platformNodeBg = function (node) {
        try {
            const lg = window.LiteGraph;
            const c = (node && node.bgcolor) || (lg && lg.NODE_DEFAULT_BGCOLOR);
            if (typeof c === "string" && c.trim()) return c.trim();
        } catch (e) { /* 忽略 */ }
        return "#353535";
    };

    /** 把「淡色叠加」压在**实心**底色上：留住原来的淡蓝观感，又不再透光。 */
    C.panelBg = function (node, tint) {
        return "linear-gradient(" + tint + "," + tint + "), " + C.platformNodeBg(node);
    };

    C.makePanelRoot = function (node) {
        const root = document.createElement("div");
        root.className = "tb-panel";
        root.style.cssText = [
            "box-sizing:border-box", "padding:6px 8px",
            "background:" + C.panelBg(node, "rgba(90,140,220,0.06)"),
            "border:1px solid rgba(90,140,220,0.28)", "border-radius:8px",
            "font-size:11px", "line-height:1.5",
            "color:var(--input-text,#333)",
            // 2026-11-11 V35：新版前端给面板挂 h-full，写死 height:auto 会把它顶掉，
            // 面板缩到内容高、水印停半截。改成撑满 + flex 竖排：卡片区吃满剩余、
            // 水印沉底。高度上限由 C.panelSync 按节点尺寸锁死（见下方注释）。
            "height:100%", "display:flex", "flex-direction:column", "min-height:0",
            "word-break:break-word", "overflow-wrap:anywhere",
        ].join(";");
        root.style.setProperty("width", "100%", "important");
        root.style.setProperty("max-width", "100%", "important");
        return root;
    };

    C.mountPanel = function (node, root, onReady) {
        try {
            node.addDOMWidget("tbpanel", "div", root, {
                serialize: false,
                hideOnZoom: false,
                getMinHeight: () => 200,
            });
        } catch (e) {
            console.warn("[batch-Buchi] addDOMWidget 不可用，面板降级", e);
        }
        const w = C.findWidget(node, "tbpanel");
        if (w) {
            w.serialize = false;
            if (w.options) w.options.serialize = false;
            // 锁死固定最小尺寸，避免 LiteGraph/Vue 布局把节点自动撑长
            w.__tbFixed = true;
            w.computeSize = (width) => [Math.max(220, Math.round(width || 260)), 200];
            w.computeLayoutSize = () => ({ minHeight: 200, minWidth: 220 });
        }
        node.__tbPanel = root;

        // 离屏缩略图自动卸载（上限 48 张 LRU），防止节点塞入几百上千张图时内存暴涨与掉帧
        if (!root.__tbMemGuardAttached && typeof IntersectionObserver === "function") {
            root.__tbMemGuardAttached = true;
            const EMPTY_GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
            const MAX_ACTIVE = 48;
            const active = new Map();
            const observed = new WeakSet();
            const unload = (img) => {
                const cur = img.getAttribute("src") || "";
                if (cur && cur !== EMPTY_GIF && !cur.startsWith("data:") && !cur.startsWith("blob:")) {
                    img.dataset.tbOrigSrc = cur;
                }
                if (img.dataset.tbOrigSrc && img.getAttribute("src") !== EMPTY_GIF) {
                    img.setAttribute("src", EMPTY_GIF);
                }
                active.delete(img);
            };
            const enforce = () => {
                if (active.size <= MAX_ACTIVE) return;
                for (const [im, inView] of active) {
                    if (active.size <= MAX_ACTIVE) break;
                    if (!inView || !im.isConnected) unload(im);
                }
                for (const [im] of active) {
                    if (active.size <= MAX_ACTIVE) break;
                    unload(im);
                }
            };
            const io = new IntersectionObserver((entries) => {
                for (const ent of entries) {
                    const img = ent.target;
                    if (ent.isIntersecting) {
                        const saved = img.dataset.tbOrigSrc;
                        if (saved && img.getAttribute("src") === EMPTY_GIF) {
                            img.setAttribute("src", saved);
                        }
                        active.delete(img);
                        active.set(img, true);
                        enforce();
                    } else {
                        if (active.has(img)) active.set(img, false);
                        unload(img);
                    }
                }
            }, { root: null, rootMargin: "320px 0px", threshold: 0 });
            const scan = (el) => {
                if (!el || el.nodeType !== 1) return;
                if (el.tagName === "IMG" && el.classList.contains("tb-thumb-img")) {
                    if (!observed.has(el)) { observed.add(el); io.observe(el); }
                } else if (el.querySelectorAll) {
                    for (const im of el.querySelectorAll("img.tb-thumb-img")) {
                        if (!observed.has(im)) { observed.add(im); io.observe(im); }
                    }
                }
            };
            scan(root);
            const mo = new MutationObserver((muts) => {
                for (const m of muts) for (const n of m.addedNodes) scan(n);
            });
            mo.observe(root, { childList: true, subtree: true });
        }

        // 侦测"用户手工拖了节点高度"：包一层 setSize —— 高度变了又不是面板自动对齐干的
        // （__tbAutoSet 记号）、也不是工作流加载（configuringGraph），就当用户拖的，
        // 此后行数自适应对这个节点收工，一切以人工为准（用户 2026-10-11 定）。
        //
        // 2026-10-12 改动：标记同时写进 node.properties.tbManualSize（跟着工作流保存）。
        // 之前只记在本会话内存里，用户每次重开工作流都要重新被自动高度顶一次，
        // 反馈了三回"拉了又不算"就是这个原因。
        if (!node.__tbSetSizeHooked && typeof node.setSize === "function") {
            const _origSetSize = node.setSize;
            node.setSize = function (sz) {
                try {
                    // 折叠/展开节点也会改高度，别把它当成"用户手工调整"（否则折一次
                    // 这个节点就被永久锁定成手动尺寸了）。
                    const nowCollapsed = !!(this.flags && this.flags.collapsed);
                    if (this.__tbCollapsedState === undefined) this.__tbCollapsedState = nowCollapsed;
                    const collapseChanged = nowCollapsed !== this.__tbCollapsedState;
                    this.__tbCollapsedState = nowCollapsed;

                    // 2026-10-12（连修两回没打中的真正原因）：
                    // 前端拖边框时传进来的是 `rect.size` —— 也就是 `subarray(2,4)`，
                    // 一个 **Float32Array 视图**，不是普通数组。原先用 Array.isArray(sz)
                    // 判定，真实拖拽永远过不了这道闸，__tbManualSized 永远打不上，
                    // 所以用户每次拉大都会被行数自适应改回去（单测用普通数组传参才全过）。
                    // 改成"类数组"判定：普通数组 / TypedArray / Vector2 都能认。
                    const isSizeLike = !!sz && typeof sz.length === "number" && sz.length >= 2;
                    if (!this.__tbAutoSet && !collapseChanged && !nowCollapsed &&
                        !app?.configuringGraph &&
                        this.__tbAutoH != null && isSizeLike) {
                        const nh = Math.round(sz[1] ?? 0);
                        if (Math.abs(nh - Math.round(this.__tbAutoH)) > 2) {
                            this.__tbManualSized = true;
                            try {
                                this.properties = this.properties || {};
                                this.properties.tbManualSize = true;
                            } catch (e) { /* 忽略 */ }
                        }
                    }
                } catch (e) { /* 忽略 */ }

                // 高度变了就重排一次卡片区（去抖，拖拽期间不会一路乱跑）。
                // 为什么必须在这儿补：updateNodeHeight 只由 ResizeObserver(面板) 和
                // mountPanel 触发 —— **用户拖节点底边时面板本身不会变尺寸**，
                // 于是卡片区一直是老高度，节点下方留出的一块**裸画布**，
                // 别的节点画在那儿的图就直接显出来了（2026-10-14 用户报的
                // "206 面板里冒出一张大图"就是这个 + 面板底色透光，两个一起犯的）。
                // 这里只让**卡片区**跟着节点走，不动"行数自适应"（那个仍然只认自动尺寸）。
                if (!this.__tbAutoSet && !app?.configuringGraph && this.__tbPanel) {
                    C._scheduleFit(this);
                }
                return _origSetSize.apply(this, arguments);
            };
            node.__tbSetSizeHooked = true;
        }

        // 恢复"手动尺寸"标记（存在 properties 里，跟着工作流走）。
        // 注意：onNodeCreated 时 properties 尚未恢复，必须在 onConfigure 里也同步；
        // 且凡是从工作流加载恢复了有效 size 的节点，一律尊重保存尺寸，不再自动 setSize 撑大。
        try {
            if (node.properties && node.properties.tbManualSize) node.__tbManualSized = true;
            if (node.properties && node.properties.tbCardHManual) node.__tbCardHManual = true;
        } catch (e) { /* 忽略 */ }

        if (!node.__tbOnConfigureHooked) {
            const _origOnConfigure = node.onConfigure;
            node.onConfigure = function (info) {
                const savedSize = (info && info.size && info.size.length >= 2 && Number(info.size[0]) > 80 && Number(info.size[1]) > 80)
                    ? [Number(info.size[0]), Number(info.size[1])]
                    : null;
                if (savedSize) {
                    this.__tbManualSized = true;
                    this.__tbSavedSize = savedSize;
                }
                const ret = _origOnConfigure ? _origOnConfigure.apply(this, arguments) : undefined;
                try {
                    if (this.properties?.tbManualSize) this.__tbManualSized = true;
                    if (this.properties?.tbCardHManual) this.__tbCardHManual = true;
                    if (savedSize) {
                        const restore = () => {
                            if (!this.__tbSavedSize) return;
                            try {
                                this.__tbAutoSet = true;
                                this.size[0] = savedSize[0];
                                this.size[1] = savedSize[1];
                                if (this.__tbPanel) {
                                    C.fitFill(this, this.__tbPanel);
                                    C.panelSync(this, this.__tbPanel);
                                }
                                this.setDirtyCanvas?.(true, true);
                            } catch (_) {} finally {
                                this.__tbAutoSet = false;
                            }
                        };
                        restore();
                        requestAnimationFrame(restore);
                        setTimeout(() => {
                            restore();
                            this.__tbSavedSize = null;
                        }, 150);
                    }
                } catch (e) { /* 忽略 */ }
                return ret;
            };
            node.__tbOnConfigureHooked = true;
        }

        // 与 setSize 无关的兜底侦测（幂等，全局只挂一次）
        C.ensureSizeWatch();

        // 内容尺寸变化就重测高度；宽度变了也会走到这儿（每行卡片数会变，行数要重算）
        try {
            node.__tbRO = new ResizeObserver(() => {
                requestAnimationFrame(() => {
                    C.fitCardsRows(node);
                    C.updateNodeHeight(node, root);
                });
            });
            node.__tbRO.observe(root);
        } catch (e) { /* 老前端靠 onResize 兜底 */ }

        // 「点这个节点」也包括"点它面板上的地方"：所以这里先补一次选中，
        // 水印才会跟着出来（否则点面板里的按钮时水印不出现，看着像坏了）。
        // 用**捕获阶段**监听，是因为面板里的卡片/按钮自己也 stopPropagation 了，
        // 冒泡阶段根本收不到。这里只补选中，绝不能再 stopPropagation，
        // 否则卡片和按钮就被"拦死"点不动了。
        root.addEventListener("pointerdown", () => {
            try {
                const canvas = app?.canvas;
                if (canvas?.selectNode && !C.nodeSelected(node)) canvas.selectNode(node);
            } catch (e) { /* 忽略 */ }
        }, { capture: true });

        // 面板上的滚轮/指针事件不要传给画布（否则滚卡片会把画布缩放/拖走）
        ["wheel", "pointerdown", "pointerup", "mousedown", "contextmenu"].forEach((ev) => {
            root.addEventListener(ev, (e) => e.stopPropagation(), { passive: false });
        });

        if (onReady) setTimeout(onReady, 0);
        setTimeout(() => C.updateNodeHeight(node, root), 0);
    };

    /**
     * 兜底侦测「用户手工调整了节点高度」。
     *
     * 主路径是 mountPanel 里包的 node.setSize 钩子，但它依赖"前端拖边框一定会调
     * node.setSize"这个前提。2026-10-12 就踩过坑：前端传的是 Float32Array 视图，
     * 判定写错导致整条主路径静默失效，用户反馈了三回。
     *
     * 所以这里再加一道与调用路径无关的检查：**指针抬起时**，只要某个节点的实际高度
     * 和"自动高度"对不上（差 > 2px），就认定是人工拖的。
     *   · 面板自己对齐高度时会同步刷新 __tbAutoH，所以是"相等"，不会误判；
     *   · 工作流加载期间直接跳过；
     *   · 折叠状态跳过（折叠改高度不算人工）。
     * 全程 try/catch，前端换版本也不会把节点搞坏。
     */
    C.ensureSizeWatch = function () {
        if (C.__tbSizeWatchOn) return;
        C.__tbSizeWatchOn = true;
        const check = () => {
            try {
                if (app?.configuringGraph) return;
                const nodes = app?.graph?._nodes || app?.graph?.nodes || [];
                for (const n of nodes) {
                    if (!n || !n.__tbPanel) continue;           // 只管本插件的节点
                    if (n.flags?.collapsed) continue;
                    const nh = Math.round(n.size?.[1] ?? 0);
                    if (!nh) continue;
                    // 手动尺寸：既认"自动高度差"，也认"铺满基准差"——
                    // __tbAutoH 还没算出来的节点，靠后者照样能认出来。
                    const a = n.__tbFillAnchor;
                    const byAnchor = !!(a && nh > a.nodeH + 12);
                    const byAuto = n.__tbAutoH != null && Math.abs(nh - Math.round(n.__tbAutoH)) > 2;
                    if (!n.__tbManualSized && (byAnchor || byAuto)) {
                        n.__tbManualSized = true;
                        try {
                            n.properties = n.properties || {};
                            n.properties.tbManualSize = true;   // 跟着工作流保存
                        } catch (e) { /* 忽略 */ }
                    }
                    // 拖完底边把卡片区**重新铺满**节点（不管自动还是手动 —— 手动只是
                    // 停掉"行数自适应"，不代表可以在节点下方留一块空白）。
                    // 2026-10-14：留白的那块是**裸露的画布**，别的节点画在那儿的图会
                    // 直接显出来，看着就像"本节点面板里冒出一张图"。
                    // 这里只拉高卡片区（+同步面板高度），**绝不**回头节点 setSize ——
                    // 否则用户想拖矮一点都会被弹回去。
                    try { C.fitFill(n, n.__tbPanel); } catch (e) { /* 忽略 */ }
                    try { C.panelSync(n, n.__tbPanel); } catch (e) { /* 忽略 */ }
                }
            } catch (e) { /* 忽略 */ }
        };
        document.addEventListener("pointerup", check, true);
        document.addEventListener("mouseup", check, true);
    };

    /**
     * 右键节点 -> 「恢复自动高度」。
     *
     * 2026-10-12：手动尺寸现在会写进 node.properties 一直跟着工作流走，万一用户
     * 想把某个节点交还给自动（按行数 1/2/4 收放），得给条回头路，否则就是"锁死"。
     * 只在确实手动调过（properties.tbManualSize）时才显示这一项。
     *
     * 用的是前端标准的 getExtraMenuOptions(canvas, options)，菜单项是
     * { content, callback } 结构；全程 try/catch，前端换版本也不会把节点搞坏。
     */
    C.installSizeMenu = function (nodeType) {
        try {
            if (!nodeType || nodeType.__tbSizeMenuHooked) return;
            C.chainCallback(nodeType.prototype, "getExtraMenuOptions", function (canvas, options) {
                const node = this;
                try {
                    if (!Array.isArray(options)) return options;
                    if (!node || !node.properties || !node.properties.tbManualSize) return options;
                    options.push(null, {
                        content: "🔓 恢复自动高度（取消手动尺寸）",
                        callback: () => {
                            try {
                                node.__tbManualSized = false;
                                delete node.properties.tbManualSize;
                                C.fitCardsRows(node);
                                C.updateNodeHeight(node, node.__tbPanel);
                            } catch (e) { /* 忽略 */ }
                        },
                    });
                } catch (e) { /* 忽略 */ }
                return options;
            });
            nodeType.__tbSizeMenuHooked = true;
        } catch (e) { /* 忽略 */ }
    };

    C.stopOnRemoved = function (node) {
        try { clearTimeout(node.__tbToastTimer); node.__tbToast?.remove(); node.__tbToast = null; } catch (e) { /* 忽略 */ }
        try { node.__tbRO?.disconnect(); node.__tbRO = null; } catch (e) { /* 忽略 */ }
        // 全屏看图是挂在 body 上的，节点删了必须收掉，否则会留一层黑罩子
        try { C.closeImageViewer(node); } catch (e) { /* 忽略 */ }
        // 挂在 document 上的监听必须收回，否则节点删了还在响应键盘 / 点击
        try {
            if (node.__tbKeyHandler) document.removeEventListener("keydown", node.__tbKeyHandler, true);
            node.__tbKeyHandler = null;
        } catch (e) { /* 忽略 */ }
        try {
            (node.__tbDocHandlers || []).forEach((h) => document.removeEventListener("pointerdown", h, true));
            node.__tbDocHandlers = [];
        } catch (e) { /* 忽略 */ }
    };

    // ------------------------------------------------------------------
    // 按键工厂
    // ------------------------------------------------------------------
    C.makeBtn = function (label, css, onClick) {
        const b = document.createElement("button");
        b.textContent = label;
        b.style.cssText = [
            "box-sizing:border-box", "padding:3px 2px", "font-size:11px",
            "border-radius:5px", "cursor:pointer", "line-height:1.4",
            "border:1px solid rgba(127,127,140,0.45)",
            "background:var(--comfy-input-bg,#fff)",
            "color:var(--input-text,#222)",
            "white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis",
            // 自适应宽度：节点窄就少放几个、自动换行；节点拉宽就"往上挪"合并成一行
            "flex:1 1 64px", "min-width:58px",
        ].join(";") + (css || "");
        b.addEventListener("click", (e) => {
            e.stopPropagation();
            if (b.disabled) return;
            onClick(e);
        });
        b.addEventListener("pointerdown", (e) => e.stopPropagation());
        return b;
    };

    /**
     * 按键行。用 flex + wrap，不再用固定列数的 grid：
     * 节点拉宽 -> 同一行的按键变多、总行数变少（按键"往上挪"）；
     * 节点收窄 -> 自动折行，不会把按键挤扁或挤出节点。
     * cols 参数保留只为兼容旧调用，已不参与布局。
     */
    C.makeBtnRow = function (cols) {          // eslint-disable-line no-unused-vars
        const row = document.createElement("div");
        row.style.cssText = [
            "display:flex", "flex-wrap:wrap", "align-items:stretch",
            "gap:4px", "margin-bottom:4px",
        ].join(";");
        return row;
    };

    // ------------------------------------------------------------------
    // 「全选」勾选框 + 状态行
    // ------------------------------------------------------------------
    /**
     * 点「全选」：勾上 = 全部卡片都选上；取消 = 全部取消。
     * 和单击卡片一样，勾选一变就重算配对计划（配对要跟着刷新）。
     */
    C.toggleSelectAll = function (node, on) {
        const cards = C.getCards(node);
        if (!cards.length) return;
        cards.forEach((c) => { c.selected = !!on; });
        C.setCards(node, cards);
        const list = node.__tbListEl || node.__tbList;
        if (list) C.renderCards(node, list, node.__tbOpts);
        try { C.applyPairPlan(node, node.__tbOtherType, true); } catch (e) { /* 忽略 */ }
        try { node.__tbRefreshStatus?.(); } catch (e) { /* 忽略 */ }
        try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
    };

    /** 把「全选」框的状态和当前卡片对齐（全选=对号，选了一部分=半选）。 */
    C.syncSelectAll = function (node) {
        const cb = node && node.__tbAllCb;
        if (!cb) return;
        const cards = C.getCards(node);
        const n = cards.length;
        const sel = cards.filter((c) => c.selected).length;
        cb.checked = n > 0 && sel === n;
        cb.indeterminate = sel > 0 && sel < n;
        cb.disabled = n === 0;
    };

    /**
     * 状态行。左侧是状态文字，右侧可以挂一个「全选」勾选框
     * （用户 2026-10-09 定：卡片框的最右上方要有个一键全选）。
     *
     * 返回值上挂了 setText() —— 因为加了全选框之后，直接写 el.textContent
     * 会把整个状态行（连同勾选框）清掉。各节点请改用 setText 改文字。
     */
    C.makeStatusLine = function (text, opts) {
        opts = opts || {};
        const el = document.createElement("div");
        el.setAttribute("data-tb-status", "1");      // 给测试一个稳定的定位标记
        el.style.cssText = [
            "display:flex", "align-items:center", "gap:8px",
            "font-size:10px", "color:var(--descrip-text,#888)",
            "padding:2px 1px 4px", "min-height:17px",
        ].join(";");

        const txt = document.createElement("span");
        txt.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;"
            + "text-overflow:ellipsis;white-space:nowrap";
        txt.textContent = text || "";
        el.appendChild(txt);
        el.setText = function (s) { txt.textContent = s || ""; };

        // 「保存」勾选框（2026-10-13，挨着「全选」、同色同款）：
        //   勾上 = 图到这里**自动保存到本地**；不打勾 = 只在这里预览、不保存。
        //   读写都走调用方给的钩子（图片节点 = save_local）。
        if (opts.save) {
            const lab = document.createElement("label");
            lab.style.cssText = "display:flex;align-items:center;gap:3px;cursor:pointer;"
                + "user-select:none;white-space:nowrap;flex:0 0 auto";
            lab.title = "保存：勾上 = 图到这里会**自动保存到本地**（放在 ComfyUI 的 input 目录）。\n"
                + "不打勾 = 只在这里预览，不保存本地（存临时目录，重启 ComfyUI 就没了）。";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.style.cssText = "margin:0;cursor:pointer";
            try { cb.checked = !!opts.save.get(); } catch (e) { /* 忽略 */ }
            const sp = document.createElement("span");
            sp.textContent = "保存";
            lab.append(cb, sp);
            lab.addEventListener("pointerdown", (e) => e.stopPropagation());
            lab.addEventListener("click", (e) => e.stopPropagation());
            cb.addEventListener("change", (e) => {
                e.stopPropagation();
                try { opts.save.set(!!cb.checked); } catch (err) { /* 忽略 */ }
            });
            el.appendChild(lab);
        }

        if (opts.withSelectAll) {
            const lab = document.createElement("label");
            lab.style.cssText = "display:flex;align-items:center;gap:3px;cursor:pointer;"
                + "user-select:none;white-space:nowrap;flex:0 0 auto";
            lab.title = "全选：一次勾上全部卡片\n（取消勾就把勾选全部清掉）";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.style.cssText = "margin:0;cursor:pointer";
            const sp = document.createElement("span");
            sp.textContent = "全选";
            lab.append(cb, sp);
            // 点它不该被当成"点了节点别处"，也不要冒泡去改别的东西
            lab.addEventListener("pointerdown", (e) => e.stopPropagation());
            lab.addEventListener("click", (e) => e.stopPropagation());
            cb.addEventListener("change", (e) => {
                e.stopPropagation();
                C.toggleSelectAll(opts.node, !!cb.checked);
            });
            el.appendChild(lab);
            if (opts.node) opts.node.__tbAllCb = cb;
        }

        return el;
    };

    // ------------------------------------------------------------------
    // 节点被删时，自动把别人指向它的配对拆掉（用户 2026-10-09 定）
    // ------------------------------------------------------------------
    // 不拆的话会留下一个"指向已删节点"的 id：状态栏只提示"请选一个节点"，
    // 但 pair_plan / batch_pair 还留着，节点会照着旧计划输出一串 —— 张数对不上。
    //
    // ComfyUI 1.55 的 LGraph 有两套通知：`graph.events`（官方自己也在用）和
    // `graph.onNodeRemoved`。这里用事件系统，并且只在 **before-removed** 动手：
    // 那一刻被删的节点还在图里，认得出"删的是谁"，其它节点的指针也还在。
    // graph 对象可能被换掉（进出子图），所以用 WeakSet 记住挂过的图 —— 重复调用无害。
    const _hookedGraphs = (typeof WeakSet === "function") ? new WeakSet() : null;

    C.installGraphHooks = function (a) {
        const app = a || C.app;
        const g = app && app.graph;
        if (!g || !g.events || typeof g.events.addEventListener !== "function") return;
        if (_hookedGraphs) {
            if (_hookedGraphs.has(g)) return;
            _hookedGraphs.add(g);
        }
        g.events.addEventListener("node:before-removed", (e) => {
            const n = e && e.detail && e.detail.node;
            if (!n) return;
            try {
                C.unpairAll(n);
            } catch (err) {
                console.warn("[batch-Buchi] 拆掉已删节点的配对时出错", err);
            }
        });
    };

    window.TxtBuchiCommon = C;
    console.log("[batch-Buchi] 公共模块已加载");
})();

