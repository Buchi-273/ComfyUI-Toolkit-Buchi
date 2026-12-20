// txt_buchi_image.js —— 节点3「不吃谢谢😊-图片批量加载」前端界面
//
// 界面结构（自上而下）：
//   ┌ 运行前端 ┬ 执行后端 ┬ 清空 ┐
//   ├ 添加图片文件 ┴ 图片例库 ┴──── 停止（跨两格，红框） ┤
//   │ 逐段/逐张 · 自动流转 · 应用全部节点 │ 随机 [细分项▾] 张数 │ 图 __ │
//   │ 状态行：共 N 张 · 已选 M 张        ☐全选        │
//   │ 图片卡片网格（可滚动）                          │
//   │ 水印                                            │
//   └─────────────────────────────────────────────────┘
//
// 交互：单击卡片 = 单选；Ctrl + 单击 = 多选；Shift + 单击 = 连选；
//       ↑ ↓ = 往前/往后挪一位（序号自动重排）；卡片右上角 ✕ = 删除；
//       **双击卡片 = 把这张图铺满整个屏幕看**（滚轮缩放 / 拖动 / ←→ 翻页 / 点图外或 Esc 关闭）。
//
// 收图的三条路（都能用，互不冲突）：
//   ① 本地文件：把图片 / 文件夹从资源管理器拖进来，或者点「添加图片文件」
//   ② 剪贴板  ：截图、浏览器里「复制图像」、ComfyUI 里复制图片之后，在节点里 Ctrl+V
//   ③ ComfyUI 内部：把资产面板 / 图片预览里的图**直接拖过来**，或复制后 Ctrl+V
//      （内部这两种走的不是文件，而是 /view 或 /assets/xx/content 地址，
//        所以先在浏览器里抓下来，再走和①完全一样的上传通道。）
(function () {
    "use strict";

    // 2026-11-20：兼容两种入口。老前端挂在 window.comfyAPI 上，个别构建/加载顺序下
    //   只在 window.app 上有实例；原来只认 comfyAPI，取不到就整份扩展 return ——
    //   表现出来就是「节点只剩原生 widgets、按钮和卡片全没了」。两个都试。
    let app = window.comfyAPI?.app?.app || window.app || null;
    const NODE_TYPE = "TXTBuchiImageBatch";
    // ★ V43：旧版取不到 app 就直接 return —— 加载顺序慢一拍时整份扩展永远不注册，
    //   节点退化成后端定义的原生 widgets（用户反复遇到的截图）。改成等到 app 出现再注册。
    if (!app) console.warn("[batch-Buchi 图片] app 实例晚到，等待注册…");

    function C() {
        const c = window.TxtBuchiCommon;
        if (!c) throw new Error("batch-Buchi 公共模块未加载");
        return c;
    }

    // 2026-11-11：整条「运行前端 / 运行后端」流水线进行中的计数。
    // 背景：后端 /txt_buchi/collect?clear=1 是「取一次就清空」，而
    //   execution_success 事件会触发 autoPullAllNodes() 对**所有**节点静默拉一次。
    //   流水线自己也会 pullCollected(work)。两者抢同一个缓存时，晚的那个拿到 0 张，
    //   于是弹「前端跑完了，但没有收到图片」——其实图已经被对方收进卡片框了。
    //   竞态时好时坏，表现就是用户报的「每隔一次出现一次」。
    // 流水线期间一律把自动收图挂起，收图只由流水线里显式的 pullCollected 负责。
    let PIPELINE_ACTIVE = 0;

    // ------------------------------------------------------------------
    // 小工具
    // ------------------------------------------------------------------
    function basename(p) {
        return String(p || "").replace(/\\/g, "/").split("/").pop() || "";
    }

    function normPath(p) {
        return String(p || "").replace(/\\/g, "/").toLowerCase();
    }

    function isImageName(n) {
        return /\.(png|jpe?g|webp|bmp|gif|tiff?|avif|jfif)$/i.test(String(n || ""));
    }

    /** 时间戳（做"粘贴图片_20261008_233000.png"这种名字，避免同一秒撞名）。 */
    function stamp() {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate())
            + "_" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    }

    /** 焦点是不是在输入框里（在输入框里粘贴 = 用户想打字，绝不能抢）。 */
    function isTextInput(el) {
        try {
            const t = String(el?.tagName || "").toUpperCase();
            if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") return true;
            if (el?.isContentEditable) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    }

    // ------------------------------------------------------------------
    // 「站内图片地址」的识别（ComfyUI 资产 / 图片预览 / 剪贴板）
    // ------------------------------------------------------------------
    const ASSET_MIME = "application/x-comfy-asset-info";

    /** 走 ComfyUI 自己的 api 客户端拼地址（它会按版本补 /api 前缀）。 */
    function apiURL(route) {
        try {
            const f = C().api && C().api.apiURL;
            if (typeof f === "function") return f(route);
        } catch (e) { /* 忽略 */ }
        return route;
    }

    /** 同源校验：只认当前站点自己的地址，别的站点一概不抓。 */
    function sameOrigin(u) {
        const s = String(u || "");
        if (!/^https?:\/\//i.test(s)) return true;              // 相对地址 -> 同源
        try {
            const lo = (typeof location !== "undefined" && location && location.origin) || "";
            return !!lo && s.slice(0, lo.length).toLowerCase() === lo.toLowerCase();
        } catch (e) { return false; }
    }

    /** 看着像"ComfyUI 里的图片"吗（/view?…、/assets/xx/content、图片后缀）。 */
    function isComfyImageURL(u) {
        const s = String(u || "").trim();
        if (!s || /^(data|blob|file|chrome|about):/i.test(s)) return false;
        if (!sameOrigin(s)) return false;
        if (/\/view\?/i.test(s)) return true;
        if (/\/assets\/[^/?#]+\/content/i.test(s)) return true;
        // 2026-10-12：本插件自己的图片地址（跨节点拖拽 / Ctrl+C 复制的卡片图上带的就是它）。
        // 必须认，否则 urlsFromText() 最后这层 filter 会把它当"不像图片的地址"丢掉，
        // 跨节点拖拽 / 粘贴就全被过滤光了。
        if (/\/txt_buchi\/(?:full|thumb)\?/i.test(s)) return true;
        return /\.(png|jpe?g|webp|bmp|gif|tiff?|avif|jfif)([?#]|$)/i.test(s);
    }

    /** 从一段文本里抠出所有"像图片的站内地址"（HTML / uri-list / 纯文本都能吃）。 */
    function urlsFromText(text) {
        const s = String(text || "");
        const cand = [];
        const push = (u) => {
            u = String(u || "").trim().replace(/^["'<]+|["'>]+$/g, "");
            if (!u) return;
            // 统一去掉 preview：图片预览的 src 带这个参数、指向的是缩略图，
            // 不去掉的话"复制资产图片"进来的是小图。
            try { u = C().fullResURL(u); } catch (e) { /* 忽略 */ }
            if (cand.indexOf(u) < 0) cand.push(u);
        };
        try {
            // <img src="…"> / <a href="…">
            s.replace(/(?:src|href)\s*=\s*["']([^"']+)["']/gi, (m, u) => { push(u); return m; });
            // 一条扫描式正则：从左往右扫，先认"完整网址"，再认"站内相对地址"。
            // 用一个正则（而不是两条）很关键：否则 http://a/b 里的 "//a/b" 会被
            // 相对地址那条再匹配一次，同一个文件被当成两个地址抓两遍。
            s.replace(/(https?:\/\/[^\s"'<>]+|\/[^\s"'<>]*)/g, (m, abs, rel) => {
                push(abs || rel);
                return m;
            });
        } catch (e) { /* 忽略 */ }
        return cand.filter(isComfyImageURL);
    }

    /**
     * 从拖拽的数据里挑出「ComfyUI 内部资产」的图片地址。
     * 三种情况都覆盖：
     *   ① 新版资产面板：application/x-comfy-asset-info（带 filename/type/subfolder）+ text/uri-list
     *   ② 老版 / 只有 asset-info：自己按 filename+type 拼一个 /view 地址
     *   ③ 直接拖图片预览（<img>）：从 text/html / text/plain 里抠地址
     */
    function assetDropTargets(dt) {
        const urls = [];
        const names = [];
        const add = (u, n) => {
            u = C().fullResURL(String(u || "").trim());    // 去掉 preview：要原图不要缩略图
            if (!u) return;
            const i = urls.indexOf(u);
            if (i >= 0) { if (n && !names[i]) names[i] = String(n); return; }
            urls.push(u);
            names.push(String(n || ""));
        };

        let info = null;
        try {
            const raw = dt && dt.getData ? dt.getData(ASSET_MIME) : "";
            if (raw) info = JSON.parse(raw);
        } catch (e) { info = null; }

        // ① 资产面板自己给的地址最权威（新版资产可能根本不落在 input/output/temp 里）
        let uri = "";
        try { uri = (dt && dt.getData) ? (dt.getData("text/uri-list") || "") : ""; } catch (e) { uri = ""; }
        urlsFromText(uri).forEach((u) => add(u, (info && info.filename) || C().queryParam(u, "filename")));

        // ② 只有 asset-info（没有 uri-list）-> 自己拼 /view 地址
        if (!urls.length && info) {
            if (info.filename) {
                const q = ["filename=" + encodeURIComponent(info.filename)];
                if (info.subfolder) q.push("subfolder=" + encodeURIComponent(info.subfolder));
                if (info.type) q.push("type=" + encodeURIComponent(info.type));
                add(apiURL("/view?" + q.join("&")), info.filename);
            } else if (info.preview_url) {
                add(info.preview_url, info.display_name || "");
            }
        }

        // ③ 拖的是图片预览里的 <img>
        ["text/html", "text/plain"].forEach((t) => {
            let v = "";
            try { v = (dt && dt.getData) ? (dt.getData(t) || "") : ""; } catch (e) { v = ""; }
            urlsFromText(v).forEach((u) => add(u, ""));
        });

        return { urls, names };
    }

    /** 剪贴板里的图片（截图 / 复制图像 / 复制图片）。同步返回，用于抢在浏览器默认行为之前。 */
    function clipboardImageFiles(cd) {
        const files = [];
        try {
            Array.from(cd?.items || []).forEach((it) => {
                if (it.kind !== "file") return;
                if (it.type && !/^image\//i.test(it.type)) return;
                const f = it.getAsFile ? it.getAsFile() : null;
                if (f) files.push(f);
            });
        } catch (e) { /* 忽略 */ }
        if (!files.length) {
            try {
                Array.from(cd?.files || []).forEach((f) => {
                    if (isImageName(f.name) || /^image\//i.test(f.type || "")) files.push(f);
                });
            } catch (e) { /* 忽略 */ }
        }
        return files;
    }

    /** 剪贴板里带的图片地址（复制资产卡片时可能是地址而不是图片）。 */
    function clipboardURLs(cd) {
        let text = "";
        try {
            text = cd.getData("text/uri-list") || cd.getData("text/html") || cd.getData("text/plain") || "";
        } catch (e) { text = ""; }
        return urlsFromText(text);
    }

    function hideNative(node) {
        const c = C();
        ["cards_json", "card_index", "collect", "card_size", "batch_pair", "pair_node_id",
            "pair_plan", "save_local", "auto_collect", "action", "forward_mode",
            "auto_flow", "pair_no", "配对批量文本", "pair_in"].forEach((n) => {
            c.hideWidgetVisually(node, c.findWidget(node, n));
        });
    }

    /**
     * 彻底拆掉已建的自定义面板：既要移 DOM，也要把 addDOMWidget 挂进
     * node.widgets 的 "tbpanel" widget 摘掉 —— 只 remove DOM 的话旧 widget
     * 还在，重建再 addDOMWidget 就会叠出两套界面（2026-11-20 用户报的正是这个）。
     */
    function destroyPanel(node) {
        const c = C();
        try {
            const ws = node.widgets || [];
            for (let i = ws.length - 1; i >= 0; i--) {
                const nm = ws[i] && ws[i].name;
                if (nm === "tbpanel" || nm === "tbpanel_err") {
                    try { ws[i].element?.remove?.(); } catch (e) { /* 忽略 */ }
                    ws.splice(i, 1);
                }
            }
        } catch (e) { /* 忽略 */ }
        try { node.__tbPanel?.remove?.(); } catch (e) { /* 忽略 */ }
        node.__tbPanel = null;
        node.__tbBuilt = false;
    }

    /**
     * 面板是不是**真的**建好了（2026-11-20）。
     * 只看 __tbBuilt 不够：建一半抛错、或 root 挂上去但内容是空的（表现为
     * 节点下面一大块空白、上面全是原生 widgets），都算没建。
     */
    function panelOk(node) {
        try {
            if (!node || !node.__tbBuilt || !node.__tbPanel) return false;
            if (node.__tbPanel.childElementCount === 0) return false;   // 空壳
            return true;
        } catch (e) { return false; }
    }

    /**
     * 界面建失败时，把报错原文**画进节点里**（2026-11-20）。
     * 目的：用户不用开 F12，截个图就能把真因发出来；否则"只有原生 widgets"
     * 这个表象背后可能是任意一步抛错，靠猜没法修。
     */
    function buildErrorPanel(node, err) {
        try {
            const msg = (err && (err.stack || err.message)) ? String(err.stack || err.message) : String(err);
            const d = document.createElement("div");
            d.style.cssText = [
                "box-sizing:border-box", "padding:8px", "font-size:11px", "line-height:1.5",
                "color:#c0392b", "background:rgba(192,57,43,0.08)",
                "border:1px solid #c0392b", "border-radius:8px",
                "white-space:pre-wrap", "word-break:break-all", "max-height:220px", "overflow:auto",
            ].join(";");
            d.textContent = "【batch-Buchi 界面未建立，报错如下】\n" + msg;
            node.addDOMWidget("tbpanel_err", "div", d, { serialize: false });
            node.__tbPanel = d;
        } catch (e) { /* 忽略 */ }
    }

    function setStatus(node, text) {
        const el = node.__tbStatus;
        if (!el) return;
        if (typeof el.setText === "function") el.setText(text);   // 状态行右边还有「全选」框，不能整个覆盖
        else el.textContent = text || "";
    }

    function refreshStatus(node) {
        const c = C();
        // 只有本插件建过界面的「图片批量加载」才有状态行。文本节点的「运行后端」
        // 会复用这条流水线，最后也会走到这里 —— 没有状态行就直接跳过，
        // 免得拿图片节点那套配对口径去动文本节点。
        if (!node || !node.__tbStatus) return;
        // 配对计划没写过就补一份（勾选 / 卡片刚变过时由 onChange 强制重算）
        try { c.applyPairPlan(node, c.NODE_TEXT_BATCH, false); } catch (e) { /* 忽略 */ }
        const cards = c.getCards(node);
        const sel = cards.filter((x) => x.selected).length;
        let s = "共 " + cards.length + " 张 · 已选 " + sel + " 张";
        // 卡片被删/清空后，card_index 可能指到不存在的张数上 —— 归零，
        // 免得后端每次都打"要输出第 N 张，但卡片只有 M 张"（不是错，只是吓人）
        try {
            const ci = Number(c.getVal(node, "card_index", 0)) || 0;
            if (cards.length && ci >= cards.length) c.setVal(node, "card_index", 0);
        } catch (e) { /* 忽略 */ }
        // 配对状态：让用户一眼看出"会跑几个"、有没有只开了一边
        const info = c.pairInfo(node, c.NODE_TEXT_BATCH);
        if (info.other || info.mineOn) {
            const parts = [];
            // 注意顺序：pairStatusText 的第二个参数是「本节点」的计数、第三个是「对方」的。
            // 本节点是图片 -> 自己的数字是「张图」，对面（文本批量处理）的数字是「条文本」。
            const pt = c.pairStatusText(info, (n) => n + " 张图", (n) => n + " 条文本").trim();
            if (pt) parts.push(pt);
            if (parts.length) s += "　｜　" + parts.join("　");
        }
        setStatus(node, s);
        c.syncSelectAll(node);                      // 全选框跟着勾选情况走
        // 勾选/卡片/配对一有变化，勾选框旁边那句提示也要跟着更新
        try { node.__tbPairSync?.(); } catch (e) { /* 忽略 */ }
        // 供配对联动在"对面"刷新本节点的状态行（对面节点改不了我们的闭包变量）
        node.__tbRefreshStatus = () => refreshStatus(node);
        // 程序性删卡（比如"图片文件读不到"时自动删掉坏卡片）的收尾钩子 ——
        // 走的路径跟手动点卡片上的 ✕ 完全一样：重算配对计划 + 重绘 + 刷状态。
        node.__tbAfterCardChange = () => { syncPlan(node); refresh(node); };
    }

    function refresh(node) {
        const c = C();
        if (node.__tbList && node.__tbOpts) {
            c.renderCards(node, node.__tbList, node.__tbOpts);
        }
        refreshStatus(node);
        c.fitCardsRows(node);                       // 卡片数量变了 -> 行数自适应（手工调过的节点不动）
        c.updateNodeHeight(node, node.__tbPanel);
    }

    /** 卡片集合被程序改动后（收图 / 加图 / 清空）都要重算配对计划 ——
     *  否则新卡片只是躺在卡片框里，出图时永远轮不到它们。 */
    function syncPlan(node) {
        try { C().applyPairPlan(node, C().NODE_TEXT_BATCH, true); } catch (e) { /* 忽略 */ }
    }

    function setBusy(node, busy) {
        node.__tbBusy = !!busy;
        const b = node.__tbBtns || {};
        // 2026-11-20 V47：运行中保留「图片例库」可点（用户边跑边去例库勾选下一批）。
        //   安全前提：批量循环在开始时就把卡片快照进 parties/plan，运行中加入的图
        //   是 append 到末尾、不改已有下标 —— 不会打断当前批次，只在下次运行生效。
        //   所以这里故意不把 bLib 放进禁用列表（原来它在，导致运行中打不开弹窗）。
        ["bFront", "bSel", "bClear", "bAddImgFile"].forEach((k) => {
            if (b[k]) {
                b[k].disabled = !!busy;
                b[k].style.opacity = busy ? "0.45" : "1";
            }
        });
        if (b.bLib) { b.bLib.disabled = false; b.bLib.style.opacity = "1"; }
        if (b.bStop) {
            b.bStop.style.opacity = busy ? "1" : "0.6";
        }
    }

    /**
     * 刷新「配对」相关的两处界面（图片节点上 makeGroupRow 被调了两次）：
     *   · node.__tbGroupSync     —— 下面那行只读文案（已配对才显示）
     *   · node.__tbPairBitsSync  —— 并排摆在「传递方式」行里的「图 __ / 预览」
     * 连线上有任何变化、节点重新挂载时，两处都要跟着重算。
     */
    function syncGroupRows(node) {
        try { node.__tbGroupSync?.(); } catch (e) { /* 忽略 */ }
        try { node.__tbPairBitsSync?.(); } catch (e) { /* 忽略 */ }
    }

    // ------------------------------------------------------------------
    // 「传递方式」两档（2026-10-13 改，取代原来的「自动传递」勾选框）
    // ------------------------------------------------------------------
    //   逐张处理：一张图跑完「本节点前段 + 后段」再跑下一张 —— 缓存里同时只留
    //             一份中间结果，一次几十张也不会把显存 / 内存吃光。
    //   逐段处理（默认）：所有图先跑完前段（收进卡片框），再统一跑一遍后段 ——
    //             后段能一次看到全部图。
    //
    // 这两个值只写**本节点**的 forward_mode；要一次改工作流里所有图片节点，
    // 得点旁边的「应用全部」按键（不点 = 只影响这一个节点）。
    // ------------------------------------------------------------------
    const MODE_PER_IMAGE = "逐张处理";
    const MODE_PER_SEGMENT = "逐段处理";
    const MODE_TIP_PER_IMAGE = "逐张处理：一张图跑完「前段 + 后段」再跑下一张。\n"
        + "缓存里同时只留一份中间结果，一次几十张也不容易把显存 / 内存吃光。\n"
        + "代价是前段、后段要来回切，后段每次只看到一张图。";
    const MODE_TIP_PER_SEGMENT = "逐段处理（默认）：所有图先跑完前段（收进卡片框），\n"
        + "再统一跑一遍后段 —— 后段能一次看到全部图。";

    /**
     * 本节点当前的传递方式（认不出就当默认的「逐段处理」）。
     *
     * 老工作流在这一格里存的是原来「自动传递」的布尔值，口径要和后端
     * （node_image_batch.run 里那段归一）**完全一致**，否则界面高亮和实际跑的
     * 会是两回事：
     *   true  -> 逐张处理（勾上「自动传递」= 一张跑完前后两段再跑下一张）
     *   false -> 逐段处理
     */
    function getMode(node) {
        const c = C();
        const raw = c.getVal(node, "forward_mode", MODE_PER_SEGMENT);
        if (raw === true) return MODE_PER_IMAGE;
        if (raw === false || raw == null) return MODE_PER_SEGMENT;
        return String(raw).indexOf("逐张") >= 0 ? MODE_PER_IMAGE : MODE_PER_SEGMENT;
    }

    /** 只改本节点（「应用全部」走 applyModeToAll）。 */
    function setMode(node, mode) {
        const c = C();
        const val = (mode === MODE_PER_IMAGE) ? MODE_PER_IMAGE : MODE_PER_SEGMENT;
        try { c.setVal(node, "forward_mode", val); } catch (e) { /* 忽略 */ }
        paintMode(node);
    }

    /** 「自动流转」开着没（老节点没这个字段 = 开）。 */
    function getFlow(node) {
        return C().autoFlowOn(node);
    }

    /**
     * 重画「逐张 / 逐段」切换按钮（2026-11-15 两档合并成一个按钮后改写）。
     *   按钮文字 = 当前档；逐张蓝底白字、逐段灰底描边，一眼分得出。
     *   顺带把「自动流转」勾同步过来。
     */
    function paintMode(node) {
        try {
            if (node.__tbFlowBox) node.__tbFlowBox.checked = getFlow(node);
        } catch (e) { /* 忽略 */ }
        const b = node.__tbModeBtn;
        if (!b) return;
        const cur = getMode(node);
        const perImage = (cur === MODE_PER_IMAGE);
        b.textContent = cur;
        b.style.background = perImage ? "#3f7fdd" : "transparent";
        b.style.borderColor = perImage ? "#3f7fdd" : "rgba(127,127,140,0.45)";
        b.style.color = perImage ? "#fff" : "var(--input-text,#222)";
        b.style.fontWeight = "700";
        b.style.opacity = "1";
        b.title = (perImage ? MODE_TIP_PER_IMAGE : MODE_TIP_PER_SEGMENT)
            + "\n\n点击切换到「" + (perImage ? MODE_PER_SEGMENT : MODE_PER_IMAGE) + "」";
    }

    /**
     * 「应用全部节点」：把本节点这一行的设置（传递方式两档 + 自动流转开关）
     * 广播给**本工作流里所有**「图片批量加载」节点（含自己）。
     * 不点这个键，改这一行只影响本节点。
     */
    function applyModeToAll(node) {
        const c = C();
        const mode = getMode(node);
        const flow = getFlow(node);
        let n = 1;
        try {
            c.nodesOfType(c.NODE_IMAGE_BATCH).forEach((m) => {
                if (m === node) return;
                try {
                    c.setVal(m, "forward_mode", mode);
                    c.setVal(m, c.AUTO_FLOW, flow);
                } catch (e) { /* 忽略 */ }
                paintMode(m);                 // 别的节点的按钮/勾也跟着变，一眼看得出改没改到
                n++;
            });
        } catch (e) { /* 忽略 */ }
        c.toast(node, "已把「" + mode + "」+ 自动流转" + (flow ? "开" : "关")
            + " 应用到全部 " + n + " 个图片节点", "ok");
    }

    // ------------------------------------------------------------------
    // 建立面板
    // ------------------------------------------------------------------
    function buildPanel(node) {
        const c = C();
        if (node.__tbBuilt) return;
        node.__tbBuilt = true;

        // 最小宽度兜底：只在**新建**节点时抬（保证下面按钮排得下）；
        // 加载旧档（configuringGraph 期间）一律尊重工作流里存的宽度 ——
        // 用户 2026-10-12 定：手动调过的宽高以手动为准，不自动改。
        if (!app?.configuringGraph) {
            // 默认宽度刚好放下 1 行 4 列卡片（4×170 + 间距 + 滚动条/边距 ≈ 760）
            node.size[0] = Math.max(node.size?.[0] || 0, 760);
        }
        node.__tbOtherType = c.NODE_TEXT_BATCH;      // 「全选」等公共控件靠它重算配对计划

        const root = c.makePanelRoot(node);

        const row1 = c.makeBtnRow(4);
        const runTimesInp = document.createElement("input");
        runTimesInp.type = "number";
        runTimesInp.min = "1";
        runTimesInp.max = "999";
        runTimesInp.value = "1";
        runTimesInp.title = "连续运行次数（1~999）：点击后滚轮上下滑动增减，或直接键盘输入";
        runTimesInp.style.cssText = "width:42px;flex:0 0 auto;font-size:11px;padding:2px 4px;border-radius:4px;border:1px solid rgba(127,127,140,0.45);outline:none;background:var(--comfy-input-bg,rgba(0,0,0,0.2));color:var(--input-text,#eee);text-align:center";
        ["pointerdown", "click", "keydown"].forEach((ev) => runTimesInp.addEventListener(ev, (e) => e.stopPropagation()));
        runTimesInp.addEventListener("wheel", (e) => {
            if (document.activeElement !== runTimesInp) return;
            e.preventDefault();
            e.stopPropagation();
            const cur = parseInt(runTimesInp.value, 10) || 1;
            const next = Math.max(1, Math.min(999, cur + (e.deltaY < 0 ? 1 : -1)));
            runTimesInp.value = String(next);
        }, { passive: false });

        const getRepeat = () => Math.max(1, Math.min(999, parseInt(runTimesInp.value, 10) || 1));
        const runRepeat = async (fn, label) => {
            const total = getRepeat();
            node.__tbStop = false;
            for (let r = 0; r < total; r++) {
                if (node.__tbStop) break;
                if (total > 1) setStatus(node, `${label}（第 ${r + 1}/${total} 次）…`);
                await fn(node);
                if (node.__tbStop) break;
            }
        };

        const bFront = c.makeBtn("运行前端", "", () => runRepeat(onRunFront, "运行前端"));
        bFront.title = "只跑本节点前面的工作流，把产出的图收进下面的卡片框。\n"
            + "· 上游勾了几条提示词就出几张，**一张跑完再跑下一张**（不会一批同时占显存 / 内存）";
        const bSel = c.makeBtn("运行后端", "", () => runRepeat(onRunBack, "运行后端"));
        bSel.title = "把卡片往下游送、跑一遍：\n"
            + "· 有勾选就只跑勾选的（勾几张跑几张）\n"
            + "· 严格按勾选：只跑打勾的；一张没勾就不跑（只有 1 张时例外，默认选中）\n"
            + "· 一张跑完再跑下一张（不会一批同时占显存 / 内存）\n"
            + "（在卡片上单击选中、Ctrl + 单击多选，或用卡片框右上角的「全选」）";
        const bClear = c.makeBtn("清空", "", () => onClear(node));
        bClear.title = "清空所有图片卡片（点了就清，不弹窗）";
        row1.append(bFront, bSel, runTimesInp, bClear);

        const row2 = c.makeBtnRow(4);
        // 「添加图片」+「添加文件」合并成一个（用户 2026-11-15）：点开菜单里两项都在
        //   ——「选择图片文件（可多选）」和「选择整个文件夹（含子文件夹）」。
        const bAddImgFile = c.makeBtn("添加图片文件", "", () => onAddFileMenu(node, bAddImgFile));
        bAddImgFile.title = "添加本地图片：\n"
            + "· 选择图片文件（可多选）\n"
            + "· 选择整个文件夹（含子文件夹）";
        // 「图片例库」（2026-11-18 实装）：打开缩略图浏览窗口。
        //   库根目录在窗口里用「选择库目录」指定并记住；一级子文件夹 = 小分类，
        //   对应右边那行的「细分项」下拉。不勾分类就从全库抽，选了就只从该类抽。
        const bLib = c.makeBtn("图片例库", "", () => openLibDialog(node));
        bLib.title = "打开图片例库：浏览缩略图、勾图加入卡片。\n"
            + "· 库根目录在窗口里用「选择库目录」指定（会记住）\n"
            + "· 根目录下的一级子文件夹自动成为「分类」\n"
            + "· 右边「随机 / 分类 / 张数」控制从库里抽几张\n"
            + "· 运行中也能打开：现在勾的图不影响正在跑的批次，下次运行生效";
        const bStop = c.makeBtn("停止", "flex:2 1 132px;color:#c0392b;border-color:#c0392b;font-weight:700",
            () => onStop(node));
        bStop.title = "中断正在跑的任务";
        row2.append(bAddImgFile, bLib, bStop);

        const status = c.makeStatusLine("共 0 张 · 已选 0 张", {
            withSelectAll: true, node: node,    // 2026-11-23 用户要求加回「全选」按钮（严格按勾选）
            // 「保存」在「全选」旁边（用户 2026-10-13）；
            // 2026-10-14 用户要求：**默认不勾**（默认走【预览】，不落正式文件）。
            save: {
                get: () => c.getVal(node, "save_local", false) === true,
                set: (v) => {
                    try { c.setVal(node, "save_local", !!v); } catch (err) { /* 忽略 */ }
                    try { refresh(node); } catch (err) { /* 忽略 */ }
                },
            },
        });

        // 节奏切换自己一行（2026-10-13 建行；2026-11-15 用户要求去掉「传递方式」四字、
        //   并把逐张 / 逐段两档合成一个点击切换按钮）：
        //   [逐段处理⇄逐张处理] [自动流转] │ 图 __ │  [应用全部节点]   （预览在全选旁边）
        //   切换按钮只写本节点；「应用全部」才广播给工作流里所有图片节点。
        //
        //   用户 2026-10-13 第2版定的布局：
        //     · 切换按钮**做小**（只跟文字一样宽，不再撑满一行）；
        //     · 新增「自动流转」（前面跑到本节点时要不要继续往下走）；
        //     · 「图 __」从下面那行**搬上来并排摆**，配色青绿；「预览」搬到全选旁边（2026-10-13）；
        //     · 「应用全部」改名「应用全部节点」。
        //   改这一行只影响本节点；点「应用全部节点」才广播给工作流里所有图片节点。
        const modeRow = document.createElement("div");
        modeRow.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;"
            + "gap:5px;margin-bottom:4px;font-size:10px";
        {
            // 「传递方式」四个字标签已去掉（用户 2026-11-15）：整行直接从切换按钮开始。
            // ⚠ makeBtn 的默认 css 里有 `flex:1 1 64px`（会撑开），而它内部是
            //   cssText 直接拼接、末尾没留分号 —— 所以这里传入的 css 必须以 `;` 开头
            //   才能生效，同时再直接赋一遍样式兜底（两条腿走路，别指望拼接）。
            const smallBtn = (label, onClick, pad) => {
                const b = c.makeBtn(label, ";" + (pad || "flex:0 0 auto;min-width:0;"
                    + "padding:2px 6px;font-size:10px;line-height:1.35"), onClick);
                b.style.flex = "0 0 auto";
                b.style.minWidth = "0";
                b.style.padding = pad ? undefined : "2px 6px";
                b.style.fontSize = "10px";
                b.style.lineHeight = "1.35";
                b.style.cursor = "pointer";
                return b;
            };

            // 两档合并成一个切换按钮（用户 2026-11-15）：
            //   按钮文字 = 当前档；点一下切到另一档，再点切回来。
            //   默认「逐段处理」→ 点一下「逐张处理」→ 再点回「逐段处理」。
            const bMode = smallBtn(MODE_PER_SEGMENT, () => {
                const next = (getMode(node) === MODE_PER_IMAGE)
                    ? MODE_PER_SEGMENT : MODE_PER_IMAGE;
                setMode(node, next);
            });
            bMode.style.minWidth = "62px";      // 两档都是四个字，别让按钮宽度跳来跳去
            bMode.style.textAlign = "center";
            modeRow.appendChild(bMode);
            node.__tbModeBtn = bMode;           // paintMode 靠它重画文字 / 配色

            // 「自动流转」：勾上 = 前面点「运行后端」跑到本节点时不停，继续往下游走；
            //              不勾 = 到本节点为止（想继续就手动点本节点的「执行后端」）。
            const flowLab = document.createElement("label");
            // 醒目：琥珀色胶囊 + 彩色勾选框（用户 2026-10-13：颜色醒目一些）
            flowLab.style.cssText = "display:flex;align-items:center;gap:4px;cursor:pointer;"
                + "user-select:none;white-space:nowrap;flex:0 0 auto;"
                + "background:#8a5a00;color:#ffd77a;border:1px solid #ffa62b;"
                + "border-radius:9px;padding:1px 8px 1px 6px;font-weight:700";
            flowLab.title = "自动流转：\n"
                + "· 勾上 = 在这一行前面的节点上点「运行后端」，跑到本节点时**不停**，"
                + "继续往下游走（后段按左边的逐张 / 逐段档跑）。\n"
                + "· 不勾 = 到本节点为止，不再往下走；想往下走就手动点本节点的「执行后端」。";
            const flowCb = document.createElement("input");
            flowCb.type = "checkbox";
            flowCb.style.cssText = "margin:0;cursor:pointer;accent-color:#ffa62b;width:13px;height:13px";
            flowCb.checked = getFlow(node);
            const flowSpan = document.createElement("span");
            flowSpan.textContent = "自动流转";
            flowLab.append(flowCb, flowSpan);
            flowLab.addEventListener("pointerdown", (e) => e.stopPropagation());
            flowLab.addEventListener("click", (e) => e.stopPropagation());
            flowCb.addEventListener("change", (e) => {
                e.stopPropagation();
                try { c.setVal(node, c.AUTO_FLOW, !!flowCb.checked); } catch (err) { /* 忽略 */ }
                refreshStatus(node);
            });
            node.__tbFlowBox = flowCb;
            modeRow.appendChild(flowLab);

            // 「应用全部节点」紧挨着「自动流转」（用户 2026-10-13），不再甩到最右边
            const bAll = smallBtn("应用全部节点", () => applyModeToAll(node));
            bAll.style.padding = "2px 8px";
            bAll.title = "把本节点这一行的设置（逐张 / 逐段 + 自动流转），应用到**本工作流里所有**\n"
                + "「图片批量加载」节点。不点这个键的话，改这一行只影响本节点。";
            modeRow.appendChild(bAll);

            const sp = document.createElement("span");
            sp.style.cssText = "flex:1 1 auto;min-width:0";
            modeRow.appendChild(sp);

            // 【2026-11-18】图片例库控制组，填原来右侧那块空白：
            //   [随机] [细分项▾] 张数 [__]
            //   · 「随机」= 立刻从库里抽「张数」张加进卡片
            //   · 细分项不选 = 全库随机；选了 = 只从该一级子文件夹随机
            const libBits = document.createElement("div");
            libBits.style.cssText = "display:flex;align-items:center;gap:4px;flex:0 0 auto;"
                + "font-size:10px;color:var(--descrip-text,#888)";
            const bLibRandom = c.makeBtn("随机",
                ";flex:0 0 auto;min-width:0;padding:2px 7px;font-size:10px;line-height:1.35",
                () => libRandom(node));
            bLibRandom.style.flex = "0 0 auto";
            bLibRandom.style.minWidth = "0";
            bLibRandom.style.padding = "2px 7px";
            bLibRandom.style.fontSize = "10px";
            bLibRandom.title = "从图片例库随机抽「张数」张加入卡片。\n"
                + "· 分类=全库：从整个库随机\n"
                + "· 选了分类：只从该小分类（库目录下的一级子文件夹）随机\n"
                + "（库目录在「图片例库」窗口里用「选择库目录」设置）";
            // 2026-11-20 V43：原生 <select> 藏起来只当「状态仓库」，界面换成
            //   「一级目录列表 + 鼠标悬停右侧展开二级目录」的级联菜单。
            //   select 本身继续被 syncLibCtrls / refreshLibCats 读写，改动面最小。
            const libCat = document.createElement("select");
            libCat.style.cssText = "display:none";
            const libAll = document.createElement("option");
            libAll.value = ""; libAll.textContent = "全库";
            libCat.appendChild(libAll);
            libCat.addEventListener("change", (e) => {
                e.stopPropagation();
                libState(node).cat = libCat.value;
                try { syncLibCtrls(node); } catch (err) { /* 忽略 */ }
                libSave(node);
            });
            const libCatBtn = c.makeBtn("全库",
                ";flex:0 0 auto;min-width:72px;max-width:148px;padding:2px 7px;font-size:10px;line-height:1.35",
                () => showCatMenu(node, libCatBtn));
            libCatBtn.title = "随机范围：\n· 全库 = 整个例库\n"
                + "· 点一级目录 = 只从这个一级目录（含它下面所有二级）随机\n"
                + "· 鼠标停在一级目录上，右侧展开它的二级目录，点二级 = 只从这个二级随机";
            ["pointerdown", "click"].forEach((t) =>
                libCatBtn.addEventListener(t, (e) => e.stopPropagation()));
            const libCntLab = document.createElement("span");
            libCntLab.textContent = "张数";
            const libCnt = document.createElement("input");
            libCnt.type = "number"; libCnt.min = "1"; libCnt.max = "999";
            libCnt.value = String(libState(node).count);
            libCnt.style.cssText = "width:42px;font-size:10px;padding:1px 3px;border-radius:4px;"
                + "border:1px solid rgba(127,127,140,.45);background:var(--comfy-input-bg,#fff);"
                + "color:var(--input-text,#222)";
            libCnt.title = "随机抽取的张数（1~999）";
            ["pointerdown", "click"].forEach((t) =>
                libCnt.addEventListener(t, (e) => e.stopPropagation()));
            libCnt.addEventListener("change", (e) => {
                e.stopPropagation();
                const ls = libState(node);
                ls.count = Math.max(1, Math.min(999, Number(libCnt.value) || 1));
                libCnt.value = String(ls.count);
                libSave(node);
            });
            /* 「刷新」（2026-11-20 用户要求）：本地文件夹里改了一级/二级目录名、
               加了/删了图片或目录之后，点这个让节点重新读盘，不用重开工作流。 */
            const bLibRefresh = c.makeBtn("刷新",
                ";flex:0 0 auto;min-width:0;padding:2px 6px;font-size:10px;line-height:1.35",
                async () => {
                    if (bLibRefresh.dataset.busy === "1") return;
                    bLibRefresh.dataset.busy = "1";
                    const oldTxt = bLibRefresh.textContent;
                    bLibRefresh.textContent = "…";
                    try {
                        const n = await libRefreshAll(node);
                        const tops = new Set();
                        let subs = new Set();
                        (node.__tbLibAll || []).forEach((f) => {
                            if (f.cat) tops.add(libTopOf(f.cat));
                            if ((f.sub || []).length) subs.add(f.cat + "|" + f.sub.join("/"));
                        });
                        c.toast(node, n
                            ? ("例库已刷新：" + n + " 张 · " + tops.size + " 个大分类 · " + subs.size + " 个子分类")
                            : "例库没读到图片，检查「图片例库」里的库目录是否还在",
                            n ? "ok" : "err");
                    } catch (e) {
                        c.toast(node, "刷新失败：" + (e?.message || e), "err");
                    } finally {
                        bLibRefresh.dataset.busy = "";
                        bLibRefresh.textContent = oldTxt;
                        try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
                    }
                });
            bLibRefresh.title = "重新扫描库目录：\n"
                + "· 本地加了 / 删了图片\n"
                + "· 改了一级、二级目录名\n"
                + "· 新增 / 删除目录\n"
                + "点完再点「随机」旁边的目录按钮就是最新结构（不用重开工作流）";
            libBits.append(bLibRandom, libCatBtn, libCntLab, libCnt, bLibRefresh);
            modeRow.appendChild(libBits);
            node.__tbLibCatSel = libCat;
            node.__tbLibCatBtn = libCatBtn;
            node.__tbLibCount = libCnt;

            // 「图 __」：并排摆在「传递方式」行里，配色青绿。
            //（「保存」已经搬到卡片框右上角、挨着「全选」—— 2026-10-13）
            const pairBits = c.makeGroupRow(node, {
                withPairNo: true,
                noText: true,          // 只要图 __，不要那句只读文案
                accent: true,
                onChange: () => refresh(node),
            });
            modeRow.appendChild(pairBits);

            node.__tbApplyAllBtn = bAll;        // 保留引用（当前无人读，留作以后扩展）
            // 顺手把存的值归一成合法的一档：老工作流在这一格里存的是
            // 「自动传递」的布尔值（true / false），不归一的话界面高亮对不上
            // （虽然后端会把任何值 str() 成字符串、不至于报错，但状态是糊的）。
            setMode(node, getMode(node));
        }

        // 「配对状态」行（2026-10-13 第2版）：只剩一行**只读文案**——
        // 配对成功时显示「已配对 · 图1 ← 「文本批量处理 #201」」，
        // **没配对就整行收掉**（用户要求：别再摆「未配对：把…接到…」的提醒）。
        // 「图 __ / 预览」已经搬到上面「传递方式」那一行并排摆（见 modeRow）。
        const pairRow = c.makeGroupRow(node, { onChange: () => refresh(node) });

        const opts = {
            kind: "image",
            emptyHint: "还没有图片\n\n"
                + "· 点「运行前端」收集上游产出的图\n"
                + "· 点「添加图片文件」选本地图\n"
                + "· 把图片或文件夹直接拖进来\n"
                + "· 复制图片 / 截图后，在这里按 Ctrl+V 粘贴\n"
                + "· ComfyUI 资产面板里的图也能直接拖过来\n"
                + "（收到图之后，双击卡片就能铺满屏幕看）",
            onChange: () => {
                // 勾选 / 卡片增删变了 -> 配对计划强制重算（随机的顺序也要跟着定下来）
                try { c.applyPairPlan(node, c.NODE_TEXT_BATCH, true); } catch (e) { /* 忽略 */ }
                refreshStatus(node);
            },
            dropHint: (dt) => handleDrop(node, dt),
        };

        const listEl = c.buildCardPanel(node, opts);

        root.append(row1, row2, modeRow, pairRow, status, listEl);
        c.buildWatermark(node, root);

        // 整个面板都接受拖拽（卡片区被占满时也能往面板上丢）
        // stopPropagation：卡片区已经处理过的不要再收一次，也别让画布把手给接了。
        root.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); });
        root.addEventListener("drop", (e) => {
            e.preventDefault();
            e.stopPropagation();
            try { handleDrop(node, e.dataTransfer); } catch (err) { /* 忽略 */ }
        });

        // Ctrl+V 粘贴：面板拿得到焦点才能收到 paste，所以给它一个 tabIndex
        try { root.tabIndex = 0; } catch (e) { /* 忽略 */ }
        root.addEventListener("paste", (e) => {
            if (isTextInput(e.target)) return;              // 在输入框里粘贴 = 用户在打字，不抢
            const cd = e.clipboardData;
            const ok = clipboardImageFiles(cd).length || clipboardURLs(cd).length;
            if (!ok) return;
            e.preventDefault();
            e.stopPropagation();
            void pasteInto(node, e);
        });

        node.__tbStatus = status;
        node.__tbList = listEl;
        node.__tbOpts = opts;
        node.__tbBtns = { bFront, bSel, bClear, bAddImgFile, bLib, bStop };

        c.mountPanel(node, root, () => {
            c.renderCards(node, listEl, opts);
            node.__tbPairSync?.();
            syncGroupRows(node);     // 「配对」那一行：跟着连线变化重算
            paintMode(node);            // 逐张 / 逐段切换按钮：按本节点存的值重画文字和配色
            void refreshLibCats(node);  // 例库「细分项」下拉：设过库目录就扫一级子文件夹
            refreshStatus(node);
            setBusy(node, false);
        });
    }

    // ------------------------------------------------------------------
    // 弹层小菜单
    // ------------------------------------------------------------------
    // 弹层菜单统一用 common 里的那一份（图片卡片的右键菜单也用它，
    // 实现只留一处，免得两边样式 / 关闭逻辑慢慢跑偏）。
    function showMenu(anchorEl, items) {
        C().showMenu(anchorEl, items);
    }

    // ------------------------------------------------------------------
    // 加图
    // ------------------------------------------------------------------
    function addImagePaths(node, paths, names) {
        const c = C();
        const cards = c.getCards(node);
        const has = new Set(cards.map((x) => normPath(x.path)));
        let add = 0, skip = 0;
        (paths || []).forEach((p, i) => {
            const k = normPath(p);
            if (!p || has.has(k)) { skip++; return; }
            has.add(k);
            cards.push({
                id: c.newId(),
                name: (names && names[i]) || basename(p),
                text: "",
                source: "image",
                path: p,
                selected: false,
            });
            add++;
        });
        c.setCards(node, cards);
        if (add) syncPlan(node);        // 卡片变了 -> 配对计划跟着重算
        refresh(node);
        if (add) {
            c.toast(node, "已添加 " + add + " 张" + (skip ? "，跳过重复 " + skip + " 张" : ""), "ok");
        } else if (skip) {
            c.toast(node, "这些图片已经在卡片里了（" + skip + " 张重复）", "info");
        }
    }

    async function onAddImages(node) {
        const c = C();
        if (node.__tbBusy) return;
        try {
            const r = await c.postJSON("/txt_buchi/pick", {
                mode: "files",
                title: "选择图片（可多选）",
                filetypes: [["图片文件", "*.png *.jpg *.jpeg *.webp *.bmp *.gif *.tif *.tiff *.avif"]],
            });
            if (!r.ok) {
                if (!r.canceled) c.toast(node, r.error || "没有选中图片", "warn");
                return;
            }
            addImagePaths(node, r.paths);
        } catch (e) {
            c.toast(node, "选择图片失败：" + (e?.message || e), "err");
        }
    }

    async function onAddFolder(node) {
        const c = C();
        if (node.__tbBusy) return;
        try {
            const r = await c.postJSON("/txt_buchi/pick", { mode: "dir", title: "选择图片文件夹" });
            if (!r.ok) {
                if (!r.canceled) c.toast(node, r.error || "没有选中文件夹", "warn");
                return;
            }
            setStatus(node, "正在扫描文件夹…");
            const s = await c.postJSON("/txt_buchi/scan", {
                folder: r.paths[0], kind: "image", recursive: true,
            });
            const files = (s?.files || []).map((f) => f.path);
            if (!files.length) {
                c.toast(node, "这个文件夹里没有找到图片", "warn");
                refreshStatus(node);
                return;
            }
            addImagePaths(node, files);
        } catch (e) {
            c.toast(node, "读取文件夹失败：" + (e?.message || e), "err");
            refreshStatus(node);
        }
    }

    function onAddFileMenu(node, anchorEl) {
        showMenu(anchorEl, [
            { label: "📄 选择图片文件（可多选）", run: () => onAddImages(node) },
            { label: "📁 选择整个文件夹（含子文件夹）", run: () => onAddFolder(node) },
        ]);
    }

    // ------------------------------------------------------------------
    // 图片例库（2026-11-18）
    //   形态参考顾海那个节点的「分类下拉 + 缩略图网格 + 状态记忆」：
    //     · 库根目录 = 用户第一次用「选择库目录」指定的文件夹，存 node.properties
    //     · 库根目录下的一级子文件夹 = 「小分类」，自动填进下拉（细分项）
    //     · 不选分类 = 从整个库随机；选了分类 = 只从该子文件夹随机
    //     · 「随机」按「张数」抽图加进卡片；「图片例库」按钮打开浏览窗口手动勾图
    //   只走插件已有接口 /txt_buchi/pick | /scan | /thumb，不改 Python、不用重启后端。
    // ------------------------------------------------------------------
    function libState(node) {
        const p = node.properties || (node.properties = {});
        const s = p.__tbLib || (p.__tbLib = { dir: "", cat: "", count: 1 });
        let n = Number(s.count);
        if (!Number.isFinite(n) || n < 1) n = 1;
        s.count = Math.min(999, Math.round(n));
        return s;
    }
    function libSave(node) {
        try { node.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
    }
    function libSlash(p) { return String(p || "").replace(/\\/g, "/"); }
    function libJoin(dir, cat) {
        const d = libSlash(dir).replace(/\/+$/, "");
        return cat ? d + "/" + String(cat).replace(/^\/+|\/+$/g, "") : d;
    }
    /* 图库里 <cat>/thumbs/ 是 <cat>/img/ 的缩略图副本（同名不同扩展），例库只认大图，跳过它。 */
    function libNoThumb(p) {
        return !/\/thumbs[\/\\]/i.test(libSlash(p));
    }
    function libDedupeFiles(arr) {
        const seen = new Set(), out = [];
        for (const f of arr) {
            const k = libSlash(f.path).toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k); out.push(f);
        }
        return out;
    }
    /* 已知的结构化图库分类（GHIL：costume/hair/pose/portrait/自定义，大图在各自 img/ 下）。 */
    const LIB_KNOWN_CATS = ["costume", "hair", "pose", "portrait", "自定义"];
    /* 一级目录别名（2026-11-20）：用户可能把一级目录改成中文名，或者自己新建分类。
       中文名归一回内部 key，这样界面上的中文名、排序、索引查找都不受影响；
       不认识的目录名就原样当分类，新增的分类也能自动出现。 */
    const LIB_CAT_ALIAS = {
        "服装": "costume", "衣服": "costume", "costume": "costume",
        "发型": "hair", "头发": "hair", "hair": "hair",
        "人像": "portrait", "portrait": "portrait",
        "姿势": "pose", "pose": "pose",
        "自定义": "自定义",
    };
    async function libScan(node, cat) {
        const st = libState(node);
        if (!st.dir) return [];
        // withSize:false —— 浏览/随机只要文件名，不逐张开图读宽高（8738 张能省十几秒）
        const r = await C().postJSON("/txt_buchi/scan", {
            folder: libJoin(st.dir, cat || ""), kind: "image", recursive: true,
            withSize: false, limit: 30000,
        });
        const files = (r && r.ok && Array.isArray(r.files)) ? r.files : [];
        return files.filter((f) => libNoThumb(f.path));
    }
    /**
     * 全库扫描（2026-11-19 提速重写）：
     *   旧做法按 5 个分类各发一次 scan、每次递归 walk + 逐张 PIL 读尺寸，
     *   8738 张要十几秒。现在**一次 scan 整库**（withSize:false），
     *   只丢文件路径，再把内层重复解压出来的 GHIL/GHIL 过滤掉。
     * 普通用户图库（没有 GHIL 结构）同样走这一条，行为不变。
     */
    async function libScanAll(node) {
        const st = libState(node);
        if (!st.dir) return [];
        const rootName = libSlash(st.dir).replace(/\/+$/, "").split("/").pop() || "";
        try {
            const r = await C().postJSON("/txt_buchi/scan", {
                folder: st.dir, kind: "image", recursive: true,
                withSize: false, limit: 30000,
            });
            const files = (r && r.ok && Array.isArray(r.files)) ? r.files : [];
            if (files.length) {
                const out = files.filter((f) => {
                    if (!libNoThumb(f.path)) return false;
                    // 只跳过"根目录自己重名"的那层重复解压（GHIL/GHIL/...），
                    // 普通图库里同名子文件夹不受影响。
                    if (rootName) {
                        const rel = libRelOf(st.dir, f.path);
                        if (rel.toLowerCase().startsWith(rootName.toLowerCase() + "/")) return false;
                    }
                    return true;
                });
                if (out.length) return libDedupeFiles(out);
            }
        } catch (e) { /* 退回分类分扫 */ }
        // 兜底：老后端不认 withSize/limit，或整库扫不出时按已知分类分扫
        const hits = [];
        for (const cat of LIB_KNOWN_CATS) {
            try {
                const r2 = await C().postJSON("/txt_buchi/scan", {
                    folder: libJoin(st.dir, cat), kind: "image", recursive: true,
                    withSize: false,
                });
                if (r2 && r2.ok && Array.isArray(r2.files)) {
                    for (const f of r2.files) if (libNoThumb(f.path)) hits.push(f);
                }
            } catch (e) { /* 没有这个分类就跳过 */ }
        }
        if (hits.length) return libDedupeFiles(hits);
        return libScan(node, "");   // 普通库：整库递归（受后端 5000 上限）
    }
    /**
     * 读结构化图库（孤海 GHIL）的**子分类索引** data/*.json。
     * 孤海原节点里那些「春装 / 夏装 / 站姿 / 短发 / 正脸参考」都是这些 json 的字段，
     * 跟目录无关 —— 只扫目录永远看不到它们（2026-11-20 用户提问）。
     * 返回 {"costume": {"SPR-0001": ["春装"]}, "pose": {...}}；读一次缓存在节点上。
     */
    async function libLoadIndex(node) {
        const st = libState(node);
        if (!st.dir) return {};
        if (node.__tbLibIdx && node.__tbLibIdxDir === st.dir) return node.__tbLibIdx;
        let maps = {};
        try {
            const r = await C().postJSON("/txt_buchi/libindex", { folder: st.dir });
            if (r && r.ok && r.maps) maps = r.maps;
        } catch (e) { /* 老后端没这条路由：退回纯目录分类，不报错 */ }
        node.__tbLibIdx = maps;
        node.__tbLibIdxDir = st.dir;
        return maps;
    }
    /** 一条磁盘文件 -> {cat, sub}。
     *  2026-11-20 改成**目录优先**：用户在本地文件夹里改子目录名、增删子目录时，
     *  节点要跟着变。json 索引只在文件还平铺在 img/ 下（没有子目录）时兜底用，
     *  否则目录改名后界面还显示旧分类名（index 不会跟着改）。 */
    function libTagsOf(idx, dir, path, name) {
        const cat = libCatOf(dir, path);
        const base = String(name || "").replace(/\.[^.]+$/, "");
        // 目录层级优先（用户改文件夹名会跟着变），json 索引往后追加更细的层级：
        // 正脸参考目录 + portrait-zh.json 的 hair_zh => 正脸参考/短发（三级）
        const dirSub = libSubOf(dir, path) || [];
        const idxSub = (idx && idx[cat] && idx[cat][base]) || [];
        const sub = [];
        dirSub.concat(idxSub).forEach((s) => {
            if (s && sub.indexOf(s) < 0) sub.push(s);
        });
        return { cat: cat, sub: sub };
    }
    /**
     * 2026-11-20 V43：工作流里存的常是「图库搬家前」的旧路径（GHIL 原位置）。
     * 以前只有点开「图片例库」才会自动跟到新位置；节点上的「随机 / 分类」
     * 直接用旧路径扫盘 -> 0 张 -> 下拉只有「全库」。
     * 所以把纠偏提成公共入口：**任何**读库 / 抽图之前都先走一次。
     */
    async function libEnsureDir(node) {
        const st = libState(node);
        await libLoadDefaultDirs();
        if (st.dir && !libIsLegacyDir(st.dir)) return !!st.dir;
        const auto = await libFindDefaultDir();
        if (auto && auto !== st.dir) {
            st.dir = auto;
            node.__tbLibAll = null; node.__tbLibAllDir = "";
            node.__tbLibIdx = null; node.__tbLibIdxDir = "";
            libSave(node);
        }
        return !!st.dir;
    }
    /** 全库扫一遍并给每张图算好 {cat, sub}，结果缓存到节点上（弹窗 / 节点下拉共用）。
     *  只为刷新一个下拉再扫一遍盘太贵（8738 张 + 6.6G），所以扫完一定存缓存。 */
    async function libLoadAllTagged(node) {
        const st = libState(node);
        if (!await libEnsureDir(node)) return [];
        if (node.__tbLibAll && node.__tbLibAllDir === st.dir) return node.__tbLibAll;
        const files = await libScanAll(node);
        let idx = {};
        try { idx = await libLoadIndex(node); } catch (e) { /* 没索引就纯目录分类 */ }
        const all = files.map((f) => {
            const tg = libTagsOf(idx, st.dir, f.path, f.name);
            return {
                path: f.path, name: f.name, w: f.w, h: f.h, size: f.size,
                cat: tg.cat, sub: tg.sub, rel: libRelOf(st.dir, f.path),
            };
        });
        node.__tbLibAll = all;
        node.__tbLibAllDir = st.dir;
        return all;
    }
    /** 全库递归扫一遍，从相对路径的第一段推出「大分类」。 */
    async function libCats(node) {
        const files = await libLoadAllTagged(node);
        const out = new Set();
        files.forEach((f) => {
            const cat = f.cat || "";
            if (cat) out.add(cat);
        });
        return Array.from(out).sort((a, b) => a.localeCompare(b, "zh-CN"));
    }
    /**
     * 节点上的「刷新」：清缓存 -> 重扫库目录 -> 重算分类 -> 刷新下拉。
     * 用户在本地文件夹里加图/删图、改一级二级目录名、加删目录之后点它，
     * 节点里的分类和张数就跟着变（不需要关掉工作流再打开）。
     */
    async function libRefreshAll(node) {
        const st = libState(node);
        node.__tbLibAll = null;
        node.__tbLibAllDir = "";
        node.__tbLibIdx = null;
        node.__tbLibIdxDir = "";
        if (!st.dir) {
            const auto = await libFindDefaultDir();
            if (auto) { st.dir = auto; libSave(node); }
        }
        let files = [];
        try { files = await libScanAll(node); } catch (e) { files = []; }
        // 存的目录没了（被改名/移动）-> 自动换到内置可用目录
        if (!files.length) {
            const auto = await libFindDefaultDir();
            if (auto && auto !== st.dir) {
                st.dir = auto; libSave(node);
                try { files = await libScanAll(node); } catch (e) { files = []; }
            }
        }
        if (files.length) {
            const idx = await libLoadIndex(node);
            node.__tbLibAll = files.map((f) => {
                const tg = libTagsOf(idx, st.dir, f.path, f.name);
                return {
                    path: f.path, name: f.name, w: f.w, h: f.h, size: f.size,
                    cat: tg.cat, sub: tg.sub, rel: libRelOf(st.dir, f.path),
                };
            });
            node.__tbLibAllDir = st.dir;
        }
        await refreshLibCats(node);
        return files.length;
    }
    function libPickN(arr, n) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a.slice(0, Math.max(0, Math.min(n, a.length)));
    }
    function libCatSel(node) { return node.__tbLibCatSel || null; }
    function libCountBox(node) { return node.__tbLibCount || null; }
    function syncLibCtrls(node) {
        const st = libState(node);
        const sel = libCatSel(node), box = libCountBox(node);
        if (sel) {
            // 下拉里同时有一级大分类和缩进的二级；当前选的是二级就回显二级，二级没了回退到它的一级
            const opts = Array.from(sel.options || []).map((o) => o.value);
            const want = String(st.cat || "");
            sel.value = opts.indexOf(want) >= 0 ? want
                : (opts.indexOf(libTopOf(want)) >= 0 ? libTopOf(want) : "");
            const btn = node.__tbLibCatBtn;
            if (btn) {
                const shown = sel.value || "";
                btn.textContent = libCatLabel(shown) || "全库";
                btn.title = "随机范围：" + libCatPath(shown) + "\n"
                    + (shown ? "（点开换一级目录；停在目录上看右边展开的二级目录）"
                             : "（点开选一级目录；停在目录上看右边展开的二级目录）");
            }
        }
        if (box && box.value !== String(st.count)) box.value = String(st.count);
    }

    /**
     * 2026-11-20 V43：节点上「随机」旁边那颗按钮的级联菜单。
     *   左列 = 一级目录（每个都带张数），鼠标停上去 → 右侧展开它的二级目录；
     *   点一级 = cat 设成该一级（含下面所有二级），点二级 = cat 设成 一级|二级。
     * 菜单里的选项直接读隐藏 <select>（refreshLibCats 已经算好分类和张数），
     * 所以筛选口径和「随机」「图片例库」三处完全一致，不用另算一遍。
     */
    function showCatMenu(node, anchor) {
        const c = C(), sel = libCatSel(node);
        if (!sel) return;
        const opts = Array.from(sel.options || []).map((o) => ({
            value: String(o.value || ""),
            label: String(o.textContent || ""),
            title: String(o.title || ""),
        }));
        const wrap = document.createElement("div");
        wrap.setAttribute("data-tb-catmenu", "1");
        wrap.style.cssText = "position:fixed;z-index:100001;display:flex;gap:0;align-items:flex-start;"
            + "background:#2b2f36;color:#eee;border-radius:6px;padding:4px;"
            + "box-shadow:0 6px 20px rgba(0,0,0,.4);font-size:12px;line-height:1.6";

        const left = document.createElement("div");
        left.style.cssText = "min-width:130px;max-height:330px;overflow:auto";
        const right = document.createElement("div");
        right.style.cssText = "min-width:130px;max-width:230px;max-height:330px;overflow:auto;"
            + "border-left:1px solid rgba(255,255,255,.14);padding-left:4px;display:none";
        wrap.append(left, right);

        const current = String(sel.value || "");
        const mkRow = (text, tip, chosen, onPick, withArrow) => {
            const row = document.createElement("div");
            row.textContent = text;
            row.title = tip || text;
            row.style.cssText = "padding:5px 8px;border-radius:4px;white-space:nowrap;cursor:pointer;"
                + (chosen ? "background:rgba(90,150,240,.28);color:#fff" : "");
            if (withArrow) row.style.cssText += ";display:flex;justify-content:space-between;gap:10px";
            if (withArrow) {
                const ar = document.createElement("span");
                ar.textContent = "▸"; ar.style.opacity = ".7";
                row.appendChild(ar);
            }
            row.addEventListener("pointerdown", (e) => e.stopPropagation());
            row.addEventListener("click", (e) => {
                e.stopPropagation();
                close();
                try { onPick(); } catch (err) { /* 忽略 */ }
            });
            return row;
        };
        const pick = (v) => {
            sel.value = v;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
        };

        // 「全库」永远排第一
        left.appendChild(mkRow("全库", "从整个例库随机", current === "", () => pick(""), false));

        // 一级目录：一行一个，鼠标停留即在右侧列出它的二级
        const tops = opts.filter((o) => o.value && o.value.indexOf("|") < 0 && o.value.indexOf("/") <= 0);
        tops.forEach((top) => {
            const subs = opts.filter((o) => o.value.indexOf(top.value + "|") === 0
                || (o.value.indexOf(top.value + "/") === 0));
            const row = mkRow(top.label.replace(/^　*/, ""), top.title,
                current === top.value, () => pick(top.value), subs.length > 0);
            row.addEventListener("mouseenter", () => {
                Array.from(left.children).forEach((x) => {
                    if (x !== row && x.dataset && x.dataset.tbTop) x.style.background = "transparent";
                });
                if (row.dataset) row.dataset.tbTop = "1";
                row.style.background = "rgba(255,255,255,.12)";
                right.innerHTML = "";
                if (!subs.length) { right.style.display = "none"; return; }
                right.style.display = "block";
                right.appendChild(mkRow("全部 · " + libCatLabel(top.value),
                    "只从「" + libCatPath(top.value) + "」整个一级目录随机（含它下面所有二级）",
                    current === top.value, () => pick(top.value), false));
                subs.forEach((s) => {
                    right.appendChild(mkRow(s.label.replace(/^　*└\s*/, ""), s.title,
                        current === s.value, () => pick(s.value), false));
                });
            });
            left.appendChild(row);
        });

        document.body.appendChild(wrap);
        let r = { left: 40, bottom: 40, top: 0, right: 40 };
        try { r = anchor.getBoundingClientRect(); } catch (e) { /* 忽略 */ }
        const bw = wrap.offsetWidth || 270, bh = wrap.offsetHeight || 40;
        const vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
        let x = r.left, y = (r.bottom || 40) + 4;
        if (x + bw > vw - 8) x = Math.max(0, (r.right || x) - bw);
        if (y + bh > vh - 8) y = Math.max(0, (r.top || 0) - bh - 4);
        wrap.style.left = Math.round(x) + "px";
        wrap.style.top = Math.round(y) + "px";

        function close() {
            try { wrap.remove(); } catch (e) { /* 忽略 */ }
            document.removeEventListener("pointerdown", onDoc, true);
            document.removeEventListener("keydown", onKey, true);
        }
        function onDoc(e) { if (!wrap.contains(e.target) && e.target !== anchor) close(); }
        function onKey(e) { if (e.key === "Escape") close(); }
        setTimeout(() => {
            document.addEventListener("pointerdown", onDoc, true);
            document.addEventListener("keydown", onKey, true);
        }, 0);
    }
    /** 重新扫描库目录，刷新红框里的「细分项」下拉（保留当前选择）。
     *  2026-11-19 用户要求：大分类各出现一次，「自定义」放最后。
     *  2026-11-20 用户要求：下拉里除了大分类，还要展开二级目录（缩进挂在各自大分类下面）。 */
    async function refreshLibCats(node) {
        const sel = libCatSel(node);
        if (!sel) return;
        let files = [];
        try { files = await libLoadAllTagged(node); } catch (e) { /* 忽略 */ }
        const st = libState(node);

        /* 一次遍历同时统计：一级顺序/张数、一级下的二级及张数 */
        const tops = [];
        const subMap = new Map();       // 一级 -> [二级名...]
        const topN = new Map();         // 一级 -> 张数
        const subN = new Map();         // "一级|二级" -> 张数
        files.forEach((f) => {
            const t = libTopOf(f.cat || "");
            if (!t) return;
            if (tops.indexOf(t) < 0) { tops.push(t); subMap.set(t, []); }
            topN.set(t, (topN.get(t) || 0) + 1);
            const s0 = (f.sub || [])[0];
            if (s0) {
                const arr = subMap.get(t);
                if (arr.indexOf(s0) < 0) arr.push(s0);
                const k = t + "|" + s0;
                subN.set(k, (subN.get(k) || 0) + 1);
            }
        });

        // 一级排序：固定顺序 -> 新增大类 -> 「自定义」永远最后
        const ordered = LIB_TOP_ORDER.filter((k) => k !== "自定义" && tops.indexOf(k) >= 0)
            .concat(tops.filter((k) => k !== "自定义" && LIB_TOP_ORDER.indexOf(k) < 0));
        if (tops.indexOf("自定义") >= 0) ordered.push("自定义");

        sel.innerHTML = "";
        const oAll = document.createElement("option");
        oAll.value = ""; oAll.textContent = "全库";
        sel.appendChild(oAll);

        ordered.forEach((k) => {
            const o = document.createElement("option");
            o.value = k;
            o.textContent = libCatLabel(k);
            o.title = libCatLabel(k) + "：全部 " + (topN.get(k) || 0) + " 张";
            sel.appendChild(o);
            // 二级目录：缩进挂在所属大分类下面，选中就只筛这一小类
            const subs = (subMap.get(k) || []).slice()
                .sort((a, b) => a.localeCompare(b, "zh-CN"));
            subs.forEach((s) => {
                const key = k + "|" + s;
                const os = document.createElement("option");
                os.value = key;
                os.textContent = "　└ " + s;
                os.title = libCatLabel(k) + " / " + s + "：" + (subN.get(key) || 0) + " 张";
                sel.appendChild(os);
            });
        });

        /* 选择回填 + 失效兜底：
           当前选的二级还在就保持；二级没了退回它的大分类；大分类也没了就清空。 */
        if (st.cat && st.cat.indexOf("|") < 0 && st.cat.indexOf("/") > 0) {
            // 旧格式「自定义/服装」-> 新格式「自定义|服装」
            const j = st.cat.indexOf("/");
            st.cat = st.cat.slice(0, j) + "|" + st.cat.slice(j + 1);
            libSave(node);
        }
        if (st.cat) {
            const vals = Array.from(sel.options || []).map((o) => o.value);
            if (vals.indexOf(st.cat) < 0) {
                const top = libTopOf(st.cat);
                st.cat = vals.indexOf(top) >= 0 ? top : "";
                libSave(node);
            }
        }
        syncLibCtrls(node);
    }
    async function libRandom(node) {
        const c = C(), st = libState(node);
        // V43：直接点「随机」也可能撞上旧路径（还没等到下拉刷新那次迁移）
        try { await libEnsureDir(node); } catch (e) { /* 探测失败就按原路径走 */ }
        if (!st.dir) {
            c.toast(node, "还没设置例库目录：点「图片例库」→「选择库目录」", "warn");
            return;
        }
        try {
            // 窗口开过就用它扫好的缓存，别为抽 1 张再扫一遍盘
            const cached = (node.__tbLibAll && node.__tbLibAllDir === st.dir) ? node.__tbLibAll : null;
            let pool;
            if (cached) {
                // catInGroup 已支持子分类前缀匹配：选「服装|春装」只抽春装，
                // 选一级「服装」抽这一类全部，选空抽全库。
                pool = cached.filter((f) => catInGroup(f, st.cat)).map((f) => f.path);
            } else if (st.cat) {
                // 没缓存：扫一级目录，再按子分类标签筛（索引 40ms，可接受）
                const top = libTopOf(st.cat);
                const idx = await libLoadIndex(node);
                const files = await libScan(node, top);
                pool = files.filter((f) => {
                    const tg = libTagsOf(idx, st.dir, f.path, f.name);
                    return catInGroup(tg, st.cat);
                }).map((f) => f.path);
            } else {
                pool = (await libScanAll(node)).map((f) => f.path);
            }
            if (!pool.length) { c.toast(node, "这个分类里没有图片", "warn"); return; }
            const got = libPickN(pool, st.count);
            addImagePaths(node, got);
            c.toast(node, "已从「" + libCatLabel(st.cat) + "」随机加入 " + got.length + " 张", "ok");
        } catch (e) {
            c.toast(node, "例库随机失败：" + (e?.message || e), "err");
        }
    }
    async function libPickDir(node) {
        const c = C();
        try {
            const r = await c.postJSON("/txt_buchi/pick", {
                mode: "dir", title: "选择图片例库根目录（一级子文件夹 = 小分类）",
            });
            if (!r.ok) {
                if (!r.canceled) c.toast(node, r.error || "没选中目录", "warn");
                return false;
            }
            const dir = (r.paths || [])[0];
            if (!dir) return false;
            const st = libState(node);
            st.dir = dir; st.cat = "";
            node.__tbLibAll = null;                 // 换库了，旧的扫描缓存作废
            node.__tbLibAllDir = "";
            node.__tbLibIdx = null;                 // 子分类索引也作废
            node.__tbLibIdxDir = "";
            libSave(node);
            await refreshLibCats(node);
            return true;
        } catch (e) {
            c.toast(node, "选择目录失败：" + (e?.message || e), "err");
            return false;
        }
    }

    // ------------------------------------------------------------------
    // 「图片例库」浏览窗口（2026-11-18 重写：形态对齐孤海的服装节点）
    //   左侧「分类」栏（库根目录下的一级子文件夹，带张数）
    //   顶部「搜索」（空格 / 逗号 / 顿号等任意符号分隔多关键词，命中文件名或分类）
    //   中间缩略图网格：单击勾选、Shift 连选、双击看大图（←/→ 翻、空格勾选）
    //   底部：全选 / 反选 / 清空 + 张数 + 随机抽 N 张 + 加入选中 / 加入全部
    //
    // 性能：**整个库只扫一次**缓存在内存里，切分类 / 搜索 / 排序全在前端过滤，
    //       不再每切一次分类就重扫一遍磁盘（原来那样在 6.6G 库上会卡住）。
    //       网格按 LIB_PAGE 张一批渲染，滚到底自动续（几千张也不会一次性塞进 DOM）。
    // ------------------------------------------------------------------
    const LIB_PAGE = 200;
    const LIB_SIZES = {
        s: { min: 96, edge: 110, h: 76 },
        m: { min: 138, edge: 160, h: 104 },
        l: { min: 200, edge: 240, h: 152 },
    };
    /** 相对库根目录的路径（不在库里的返回空）。 */
    function libRelOf(root, p) {
        const r = libSlash(root).replace(/\/+$/, "").toLowerCase();
        const q = libSlash(p);
        if (!r || !q.toLowerCase().startsWith(r + "/")) return "";
        return q.slice(r.length + 1);
    }
    /**
     * 分类 key 约定（2026-11-20 改成「一级 + 子分类」）：
     *   ""              全库
     *   "costume"       整个一级分类
     *   "costume|春装"  一级 + 子分类（子分类可多级，用 "/" 分隔）
     * 每个文件对象上：f.cat = 一级 key，f.sub = 子分类层级数组。
     *
     * 为什么不再把「自定义/服装」这种塞进 cat：
     *   孤海 GHIL 的子分类根本不在目录里，而在 data/*.json 的字段里
     *   （春装/夏装/站姿/短发…），必须单独一个 sub 维度才装得下。
     */
    function libCatOf(root, p) {
        const rel = libRelOf(root, p);
        const i = rel.indexOf("/");
        if (i <= 0) return "";
        const first = rel.slice(0, i);
        // 一级目录被改成中文名（或本来就是中文）时归一回内部 key，界面显示不变
        return LIB_CAT_ALIAS[first] || first;
    }
    /** 目录式图库的子分类：去掉一级分类和文件名之后剩下的那几层目录。
     *  结构化图库的固定布局是 <分类>/img/<子分类>/<图>，这里的 img 只是个装图容器、
     *  不是分类，必须剔掉 —— 否则界面上会多一层没意义的「img」（2026-11-20 实测发现）。 */
    function libSubOf(root, p) {
        const rel = libRelOf(root, p);
        const i = rel.indexOf("/");
        if (i <= 0) return [];
        const rest = rel.slice(i + 1);
        const j = rest.lastIndexOf("/");
        if (j <= 0) return [];
        return rest.slice(0, j).split("/").filter(Boolean)
            .filter((seg) => !/^(img|images?)$/i.test(seg));   // 剔掉 img / image / images
    }
    /** 一级分类 key -> 中文显示名（只影响显示）。 */
    const LIB_CAT_NAMES = {
        "costume": "服装", "hair": "发型", "portrait": "人像", "pose": "姿势", "自定义": "自定义",
    };
    function libCatLabel(key) {
        if (!key) return "全库";
        const i = key.indexOf("|");
        if (i > 0) {                                  // 带子分类：只显示最后一段
            const segs = key.slice(i + 1).split("/").filter(Boolean);
            return segs.length ? segs[segs.length - 1] : key.slice(i + 1);
        }
        const j = key.indexOf("/");                   // 旧格式「自定义/服装」兼容
        if (j > 0) return key.slice(j + 1);
        return LIB_CAT_NAMES[key] || key;
    }

    /** 完整可读路径：服装 / 春装；自定义 / 服装 / 汉服 / 单人 */
    function libCatPath(key) {
        if (!key) return "全库";
        const top = libCatLabel(libTopOf(key));
        const i = key.indexOf("|");
        if (i < 0) return top;
        const rest = key.slice(i + 1).split("/").filter(Boolean).join(" / ");
        return rest ? top + " / " + rest : top;
    }

    const LIB_TOP_ORDER = ["costume", "hair", "portrait", "pose", "自定义"];
    function libTopOf(cat) {
        if (!cat) return "";
        let s = cat;
        const i = s.indexOf("|");
        if (i > 0) s = s.slice(0, i);
        const j = s.indexOf("/");                     // 旧格式兼容
        return j > 0 ? s.slice(0, j) : s;
    }
    /** 这一条文件记录是否落在 cat 这个选择范围内（支持子分类前缀匹配）。 */
    function catInGroup(f, cat) {
        if (!cat) return true;                        // 全库
        const top = libTopOf(cat);
        const own = libTopOf(f.cat || "");
        if (own !== top && (f.cat || "") !== top) return false;
        const i = cat.indexOf("|");
        if (i < 0) {
            const j = cat.indexOf("/");               // 旧格式「自定义/服装」：按第一层子分类比
            if (j > 0) return (f.sub || [])[0] === cat.slice(j + 1);
            return true;                              // 一级：含它全部子分类
        }
        const want = cat.slice(i + 1);
        const got = (f.sub || []).join("/");
        return got === want || got.indexOf(want + "/") === 0;
    }

    let LIB_DLG = null;
    function closeLibDialog() {
        const w = LIB_DLG;
        LIB_DLG = null;
        if (w) {
            // 分步 try：任何一步抛错都不能挡住 w.remove()，否则弹窗残留、
            // 又因 LIB_DLG 已清空而再也关不掉（2026-11-19 用户报「关闭点不动」）。
            try { if (w.__tbEsc) document.removeEventListener("keydown", w.__tbEsc); } catch (e) { /* 忽略 */ }
            try { w.__tbCloseViewer?.(); } catch (e) { /* 忽略 */ }
            try { w.remove(); } catch (e) { /* 忽略 */ }
        }
        // 兜底：清掉任何残留弹层（重复打开 / 异常路径留下的）
        try { document.querySelectorAll("[data-tb-libdlg]").forEach((x) => x.remove()); } catch (e) { /* 忽略 */ }
    }

    /**
     * 默认库目录由后端自动探测（GET /txt_buchi/default_lib_dirs）：
     * 环境变量 BUCHI_GALLERY_DIR → ComfyUI/models/image。
     * 2026-11-30 起不再写死任何个人电脑路径；换机后可用
     * 「图片例库 → 选择库目录」手动指定（设置会记住）。
     */
    let LIB_DEFAULT_DIRS = [];
    let LIB_LEGACY_DIRS = [];
    let _libDirsLoaded = false;
    async function libLoadDefaultDirs() {
        if (_libDirsLoaded) return LIB_DEFAULT_DIRS;
        try {
            const r = await C().getJSON("/txt_buchi/default_lib_dirs");
            if (r && r.ok) {
                LIB_DEFAULT_DIRS = Array.isArray(r.dirs) ? r.dirs : [];
                LIB_LEGACY_DIRS = Array.isArray(r.legacy) ? r.legacy : [];
                _libDirsLoaded = true;
            }
        } catch (e) { /* 后端是旧版本、没有这个接口 → 保持空，走手动选择 */ }
        return LIB_DEFAULT_DIRS;
    }
    /** 路径归一化（统一斜杠、忽略大小写和结尾斜杠），用来判断"是不是同一个目录"。 */
    function libNormDir(p) {
        return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    }
    /** 存的库目录是不是显式声明的"旧位置"（搬过家）：是的话打开时自动跟到新位置。 */
    function libIsLegacyDir(dir) {
        const d = libNormDir(dir);
        if (!d) return false;
        if (LIB_DEFAULT_DIRS.some((x) => libNormDir(x) === d)) return false;
        return LIB_LEGACY_DIRS.some((x) => libNormDir(x) === d);
    }
    async function libProbeDir(dir) {
        try {
            for (const sub of ["costume", "hair", "pose", ""]) {
                const folder = sub ? libJoin(dir, sub) : dir;
                const r = await C().postJSON("/txt_buchi/scan", { folder: folder, kind: "image", recursive: true, withSize: false });
                if (r && r.ok && Number(r.count) > 0) return true;
            }
        } catch (e) { /* 目录不存在就换下一个 */ }
        return false;
    }
    async function libFindDefaultDir() {
        await libLoadDefaultDirs();
        for (const d of LIB_DEFAULT_DIRS) {
            if (await libProbeDir(d)) return d;
        }
        return "";
    }

    /** 「图片例库」按钮：打开浏览器窗口（分类 / 搜索 / 勾选 / 看大图 / 换目录）。 */
    async function openLibDialog(node) {
        const c = C(), st = libState(node);
        closeLibDialog();
        await libLoadDefaultDirs();
        // 没设过库目录 -> 试一下后端自动探测到的位置（找不到仍显示引导页）
        if (!st.dir) {
            const auto = await libFindDefaultDir();
            if (auto) { st.dir = auto; libSave(node); }
        } else if (libIsLegacyDir(st.dir) || !(await libProbeDir(st.dir))) {
            /* 换机 / 图库搬家：原目录已失效 → 自动跟随到后端探测到的目录。
               没有可用候选时保留原路径，由用户点「选择库目录」手动指定。 */
            try {
                const auto = await libFindDefaultDir();
                if (auto) {
                    st.dir = auto;
                    node.__tbLibAll = null;          // 换了目录，旧扫描缓存作废
                    node.__tbLibAllDir = "";
                    node.__tbLibIdx = null;
                    libSave(node);
                }
            } catch (e) { /* 探测失败就按原路径走 */ }
        }
        // 窗口级状态（和节点共用一份 __tbLib，关掉再开还记得）
        if (typeof st.q !== "string") st.q = "";
        if (!st.sort) st.sort = "name-asc";
        if (!LIB_SIZES[st.size || ""]) st.size = "m";
        if (typeof st.cat !== "string") st.cat = "";
        // 旧格式「自定义/服装」-> 新格式「自定义|服装」（分类 key 2026-11-20 改版）
        if (st.cat.indexOf("/") > 0 && st.cat.indexOf("|") < 0) {
            const j = st.cat.indexOf("/");
            st.cat = st.cat.slice(0, j) + "|" + st.cat.slice(j + 1);
        }
        if (typeof st.libTop !== "string") st.libTop = libTopOf(st.cat || "");

        let all = [];                    // 全库：{path,name,w,h,cat,rel}
        let cur = [];                    // 当前分类 + 搜索后的结果
        let shown = 0;                   // 已经渲染了多少张
        let scanning = false;
        let lastClick = -1;              // Shift 连选的锚点（cur 里的下标）
        const sel = new Map();           // path -> {name,no}，Map 保序，no 就是勾选序号
        const cells = [];                // 已渲染的卡片（重画勾选态用）

        // ------------------------------------------------------ 外壳
        const wrap = document.createElement("div");
        wrap.setAttribute("data-tb-libdlg", "1");     // 方便定位 / 自动化测试
        wrap.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.72);"
            + "display:flex;align-items:center;justify-content:center;padding:24px";
        const panel = document.createElement("div");
        panel.style.cssText = "position:relative;width:min(1240px,95vw);height:min(820px,92vh);"
            + "display:flex;flex-direction:column;background:#1e1f22;border:1px solid #4a4d55;"
            + "border-radius:10px;color:#eee;font-size:12px;overflow:hidden;"
            + "box-shadow:0 12px 48px rgba(0,0,0,.65)";
        wrap.appendChild(panel);

        const mkBtn = (label, css, fn, title) => {
            const b = document.createElement("button");
            b.textContent = label;
            b.title = title || label;
            b.style.cssText = "cursor:pointer;padding:3px 9px;border-radius:5px;border:1px solid #5d626b;"
                + "background:#33363c;color:#e8e8e8;font-size:11px;white-space:nowrap;"
                + (css || "");
            b.onclick = (e) => { e.stopPropagation(); fn(); };
            return b;
        };

        // ------------------------------------------------------ 顶栏
        const bar = document.createElement("div");
        bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;"
            + "padding:9px 12px;border-bottom:1px solid #3a3d44;background:#25262a";
        const title = document.createElement("b");
        title.textContent = "图片例库";
        title.style.cssText = "font-size:13px;letter-spacing:.5px";
        const dirLab = document.createElement("span");
        dirLab.style.cssText = "color:#8f95a0;font-size:11px;max-width:380px;overflow:hidden;"
            + "text-overflow:ellipsis;white-space:nowrap";
        const setDirLabel = () => {
            dirLab.textContent = st.dir || "（未设置库目录）";
            dirLab.title = st.dir || "";
        };
        setDirLabel();
        const bDir = mkBtn("选择库目录", "", async () => {
            if (await libPickDir(node)) {
                setDirLabel();
                await rescan();
                void refreshLibCats(node);
            }
        }, "指定图片例库的根文件夹；根目录下的每个一级子文件夹 = 一个分类");

        // 搜索框（多关键词：空格 / 逗号 / 顿号都当分隔符）
        const searchWrap = document.createElement("div");
        searchWrap.style.cssText = "display:flex;align-items:center;gap:4px;flex:0 1 300px;min-width:150px;"
            + "margin-left:auto;border:1px solid #5d626b;border-radius:6px;background:#1a1b1e;padding:1px 4px";
        const mag = document.createElement("span");
        mag.textContent = "🔍";
        mag.style.cssText = "font-size:11px;opacity:.7";
        const searchIn = document.createElement("input");
        searchIn.type = "text";
        searchIn.value = st.q || "";
        searchIn.placeholder = "搜索文件名 / 分类（多个关键词用空格隔开）";
        searchIn.style.cssText = "flex:1 1 auto;min-width:0;background:transparent;border:0;outline:0;"
            + "color:#eee;font-size:11px;padding:3px 2px";
        const searchClr = document.createElement("span");
        searchClr.textContent = "✕";
        searchClr.title = "清空搜索";
        searchClr.style.cssText = "cursor:pointer;font-size:11px;color:#9aa;padding:0 2px;display:"
            + (st.q ? "block" : "none");
        const onSearch = () => {
            st.q = searchIn.value.trim();
            searchClr.style.display = st.q ? "block" : "none";
            libSave(node);
            applyFilter();
        };
        searchIn.addEventListener("input", onSearch);
        searchIn.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Escape" && st.q) { searchIn.value = ""; onSearch(); }
        });
        searchClr.addEventListener("click", () => { searchIn.value = ""; onSearch(); searchIn.focus(); });
        ["pointerdown", "click"].forEach((t) => searchWrap.addEventListener(t, (e) => e.stopPropagation()));
        searchWrap.append(mag, searchIn, searchClr);

        const bClose = mkBtn("关闭", "background:#7a3030;border-color:#b05252", closeLibDialog, "关闭窗口（Esc）");
        bar.append(title, dirLab, bDir, searchWrap, bClose);
        panel.appendChild(bar);

        // ------------------------------------------------------ 顶部：大分类页签（2026-11-19 用户要求）
        //   需求：大分类固定在顶部，点某个大分类，左侧才显示它下面的小分类。
        const tabsWrap = document.createElement("div");
        tabsWrap.style.cssText = "display:flex;align-items:center;gap:6px;overflow-x:auto;"
            + "padding:7px 12px;border-bottom:1px solid #3a3d44;background:#202124";
        panel.appendChild(tabsWrap);

        // ------------------------------------------------------ 中间：左小分类 + 右网格
        const body = document.createElement("div");
        body.style.cssText = "flex:1 1 auto;display:flex;min-height:0";
        panel.appendChild(body);

        // 左侧：当前大分类下的小分类
        const side = document.createElement("div");
        side.style.cssText = "width:200px;flex:0 0 200px;border-right:1px solid #3a3d44;"
            + "overflow-y:auto;padding:8px 6px;background:#232428";
        const sideHead = document.createElement("div");
        sideHead.style.cssText = "display:flex;align-items:center;gap:6px;padding:2px 6px 6px;"
            + "color:#9aa0aa;font-size:10px;letter-spacing:.5px";
        const sideHeadTxt = document.createElement("span");
        sideHeadTxt.textContent = "小分类";
        const bRefresh = mkBtn("刷新", ";padding:1px 6px;font-size:10px;margin-left:auto", async () => {
            // 连索引缓存一起清：目录改名 / data/*.json 改了都要重新读
            node.__tbLibIdx = null;
            node.__tbLibIdxDir = "";
            node.__tbLibAll = null;
            node.__tbLibAllDir = "";
            await rescan();
            void refreshLibCats(node);
        }, "重新扫描库目录（加了图 / 删了图 / 改了目录名 / 加删目录都点这个，或重开窗口也会自动重扫）");
        sideHead.append(sideHeadTxt, bRefresh);
        const sideList = document.createElement("div");
        side.append(sideHead, sideList);
        body.appendChild(side);

        // 右侧：工具栏 + 网格
        const main = document.createElement("div");
        main.style.cssText = "flex:1 1 auto;display:flex;flex-direction:column;min-width:0;min-height:0";
        body.appendChild(main);

        const tool = document.createElement("div");
        tool.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:6px;"
            + "padding:6px 10px;border-bottom:1px solid #33363c;color:#9aa0aa;font-size:10px";
        const statTxt = document.createElement("span");
        statTxt.textContent = "共 0 张";
        const sortSel = document.createElement("select");
        sortSel.style.cssText = "font-size:10px;padding:1px 4px;border-radius:4px;border:1px solid #5d626b;"
            + "background:#292b2f;color:#ddd;cursor:pointer";
        [["name-asc", "名称 ↑"], ["name-desc", "名称 ↓"], ["size-desc", "尺寸大→小"]].forEach(([v, t]) => {
            const o = document.createElement("option");
            o.value = v; o.textContent = t;
            sortSel.appendChild(o);
        });
        sortSel.value = st.sort;
        sortSel.title = "排序方式";
        const sizeSel = document.createElement("select");
        sizeSel.style.cssText = sortSel.style.cssText;
        [["s", "小图"], ["m", "中图"], ["l", "大图"]].forEach(([v, t]) => {
            const o = document.createElement("option");
            o.value = v; o.textContent = t;
            sizeSel.appendChild(o);
        });
        sizeSel.value = st.size;
        sizeSel.title = "缩略图大小";
        const bAll = mkBtn("全选", ";padding:1px 7px;font-size:10px", () => selectRange(cur), "勾选当前筛选结果里的全部");
        const bInv = mkBtn("反选", ";padding:1px 7px;font-size:10px", () => {
            cur.forEach((f) => { if (sel.has(f.path)) selDelete(f.path); else selAdd(f); });
            paintAll();
        }, "当前筛选结果里，勾的取消、没勾的勾上");
        const bNone = mkBtn("清空勾选", ";padding:1px 7px;font-size:10px", () => {
            sel.clear(); paintAll();
        }, "把所有勾选都取消");
        const toolSp = document.createElement("span");
        toolSp.style.cssText = "flex:1 1 auto";
        tool.append(statTxt, toolSp, sortSel, sizeSel, bAll, bInv, bNone);
        main.appendChild(tool);

        const scroll = document.createElement("div");
        scroll.style.cssText = "flex:1 1 auto;overflow-y:auto;min-height:0;padding:10px";
        const grid = document.createElement("div");
        grid.style.cssText = "display:grid;gap:8px;align-content:start;"
            + "grid-template-columns:repeat(auto-fill,minmax(" + LIB_SIZES[st.size].min + "px,1fr))";
        const moreRow = document.createElement("div");
        moreRow.style.cssText = "grid-column:1/-1;display:flex;justify-content:center;padding:6px 0";
        scroll.append(grid);
        main.appendChild(scroll);

        // ------------------------------------------------------ 底栏
        const foot = document.createElement("div");
        foot.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;"
            + "padding:8px 12px;border-top:1px solid #3a3d44;background:#25262a";
        const selTxt = document.createElement("span");
        selTxt.style.cssText = "color:#9aa0aa;font-size:11px;flex:1 1 220px;min-width:0;"
            + "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        selTxt.textContent = "已选 0 张";
        const cntLab = document.createElement("span");
        cntLab.textContent = "张数";
        cntLab.style.cssText = "color:#9aa0aa;font-size:11px";
        const num = document.createElement("input");
        num.type = "number"; num.min = "1"; num.max = "999"; num.value = String(st.count);
        num.style.cssText = "width:56px;padding:2px 4px;border-radius:5px;border:1px solid #5d626b;"
            + "background:#1a1b1e;color:#eee;font-size:11px";
        num.title = "「随机抽 N 张」抽几张（1~999）";
        const bRand = mkBtn("随机抽 N 张", "background:#2a6d4f;border-color:#3c9e73", () => {
            if (!cur.length) { c.toast(node, "当前筛选结果里没有图片", "warn"); return; }
            const got = libPickN(cur.map((f) => f.path), st.count);
            addImagePaths(node, got);
            c.toast(node, "已从「" + libCatLabel(st.cat) + "」随机加入 " + got.length + " 张", "ok");
        }, "从**当前筛选结果**里随机抽「张数」张加进卡片（搜索 / 分类都算数）");
        const bAdd = mkBtn("加入选中", "background:#2f5f9e;border-color:#4c86d0", () => {
            if (!sel.size) { c.toast(node, "还没勾选图片", "warn"); return; }
            const paths = Array.from(sel.keys());
            addImagePaths(node, paths);
            c.toast(node, "已加入 " + paths.length + " 张到卡片", "ok");
        }, "把勾选的图按勾选顺序加进节点卡片");
        const bAddAll = mkBtn("加入全部", "", () => {
            if (!cur.length) { c.toast(node, "当前分类里没有图片", "warn"); return; }
            const paths = cur.map((f) => f.path);
            addImagePaths(node, paths);
            c.toast(node, "已加入 " + paths.length + " 张到卡片", "ok");
        }, "把当前筛选结果（分类 + 搜索）里的图全部加进卡片");
        const bClose2 = mkBtn("关闭", "background:#7a3030;border-color:#b05252", closeLibDialog);
        foot.append(selTxt, cntLab, num, bRand, bAdd, bAddAll, bClose2);
        panel.appendChild(foot);

        // ------------------------------------------------------ 大图预览层
        const viewer = document.createElement("div");
        viewer.style.cssText = "position:absolute;inset:0;z-index:5;display:none;"
            + "flex-direction:column;background:rgba(8,8,10,.96)";
        const vBar = document.createElement("div");
        vBar.style.cssText = "display:flex;align-items:center;gap:8px;padding:8px 12px;"
            + "border-bottom:1px solid #33363c";
        const vName = document.createElement("span");
        vName.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;"
            + "white-space:nowrap;font-size:11px;color:#cfd3da";
        const vPrev = mkBtn("◀ 上一张", ";padding:2px 8px", () => vStep(-1));
        const vNext = mkBtn("下一张 ▶", ";padding:2px 8px", () => vStep(1));
        const vPick = mkBtn("勾选", ";padding:2px 8px;background:#2f5f9e;border-color:#4c86d0", () => {
            if (!vCur) return;
            const had = sel.has(vCur.path);
            if (had) selDelete(vCur.path); else selAdd(vCur);
            paintViewer();
            paintAll();
        });
        const vClose = mkBtn("✕", ";padding:2px 9px;background:#7a3030;border-color:#b05252", () => closeViewer());
        vBar.append(vName, vPrev, vNext, vPick, vClose);
        const vImgWrap = document.createElement("div");
        vImgWrap.style.cssText = "flex:1 1 auto;min-height:0;display:flex;align-items:center;"
            + "justify-content:center;padding:10px;overflow:hidden";
        const vImg = document.createElement("img");
        vImg.style.cssText = "max-width:100%;max-height:100%;object-fit:contain;"
            + "box-shadow:0 6px 30px rgba(0,0,0,.7)";
        vImgWrap.appendChild(vImg);
        const vTip = document.createElement("div");
        vTip.style.cssText = "padding:6px 12px 10px;text-align:center;color:#8b8f98;font-size:10px";
        vTip.textContent = "← / → 翻图　空格 勾选　Esc / 双击 关闭";
        viewer.append(vBar, vImgWrap, vTip);
        panel.appendChild(viewer);

        let vCur = null;
        function paintViewer() {
            if (!vCur) return;
            const vTag = [libCatLabel(vCur.cat)].concat(vCur.sub || []).filter(Boolean).join(" / ");
            vName.textContent = vCur.name + (vTag ? "  ·  " + vTag : "")
                + "　(" + ((cur.indexOf(vCur) + 1) || "?") + "/" + cur.length + ")";
            vImg.src = c.fullURL(vCur.path);
            vImg.title = vCur.path;
            vPick.textContent = sel.has(vCur.path) ? "✓ 已勾选" : "勾选";
            vPick.style.background = sel.has(vCur.path) ? "#2a6d4f" : "#2f5f9e";
            vPick.style.borderColor = sel.has(vCur.path) ? "#3c9e73" : "#4c86d0";
        }
        function openViewer(f) {
            if (!f) return;
            vCur = f;
            viewer.style.display = "flex";
            paintViewer();
        }
        function closeViewer() {
            viewer.style.display = "none";
            vCur = null;
            vImg.removeAttribute("src");
        }
        function vStep(d) {
            if (!cur.length) return;
            let i = cur.indexOf(vCur);
            if (i < 0) i = 0;
            i = (i + d + cur.length) % cur.length;
            vCur = cur[i];
            paintViewer();
        }
        vImg.addEventListener("dblclick", () => closeViewer());
        viewer.addEventListener("click", (e) => { if (e.target === viewer) closeViewer(); });
        wrap.__tbCloseViewer = closeViewer;

        // ------------------------------------------------------ 勾选
        function renumber() {
            let no = 0;
            sel.forEach((v) => { no += 1; v.no = no; });
        }
        function selAdd(f) {
            if (sel.has(f.path)) return;
            sel.set(f.path, { name: f.name, no: sel.size + 1 });
        }
        function selDelete(path) {
            sel.delete(path);
            renumber();
        }
        function selectRange(list) {
            list.forEach(selAdd);
            paintAll();
        }
        function toggle(f, shiftKey) {
            if (shiftKey) {
                const j = cur.indexOf(f);
                if (lastClick >= 0 && j >= 0) {
                    const a = Math.min(lastClick, j), b = Math.max(lastClick, j);
                    for (let i = a; i <= b; i++) selAdd(cur[i]);
                    lastClick = j;
                    paintAll();
                    return;
                }
            }
            if (sel.has(f.path)) selDelete(f.path); else selAdd(f);
            lastClick = cur.indexOf(f);
            paintAll();
            if (viewer.style.display === "flex" && vCur === f) paintViewer();
        }

        // ------------------------------------------------------ 卡片
        function makeCell(f) {
            const S = LIB_SIZES[st.size] || LIB_SIZES.m;
            const el = document.createElement("div");
            el.style.cssText = "position:relative;cursor:pointer;border-radius:6px;overflow:hidden;"
                + "background:#2a2b2f;border:2px solid transparent;"
                + "transition:border-color .12s,transform .1s";
            const img = document.createElement("img");
            img.src = c.thumbURL(f.path, S.edge, f.name);
            img.loading = "lazy";
            img.decoding = "async";
            /* 和节点里的卡片保持一致：contain 看全整张，不再裁掉一截（2026-11-18） */
            img.style.cssText = "width:100%;height:" + S.h + "px;object-fit:contain;display:block;"
                + "background:rgba(255,255,255,0.04)";
            img.onerror = () => {
                img.style.display = "none";
                el.style.cssText += ";background:#3a2f2f;min-height:" + S.h + "px";
                el.title = "读不出这张图：" + f.path;
            };
            const nm = document.createElement("div");
            nm.textContent = f.name;
            nm.title = f.rel || f.name;
            nm.style.cssText = "position:absolute;left:0;right:0;bottom:0;padding:10px 5px 3px;"
                + "font-size:10px;color:#ddd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"
                + "background:linear-gradient(transparent,rgba(0,0,0,.82))";
            const badge = document.createElement("div");
            badge.style.cssText = "position:absolute;top:4px;left:4px;min-width:16px;height:16px;"
                + "line-height:16px;text-align:center;border-radius:9px;background:#4c86d0;color:#fff;"
                + "font-size:10px;font-weight:700;padding:0 3px;display:none;"
                + "box-shadow:0 0 0 1px rgba(0,0,0,.5)";
            const catTag = document.createElement("div");
            // 全库视图下角标显示"最末一层子分类"更实用（春装 / 站姿 / 汉服…）
            catTag.textContent = (f.sub && f.sub.length)
                ? f.sub[f.sub.length - 1] : libCatLabel(f.cat);
            catTag.style.cssText = "position:absolute;top:4px;right:4px;max-width:60%;overflow:hidden;"
                + "text-overflow:ellipsis;white-space:nowrap;font-size:9px;color:#cfd3da;"
                + "background:rgba(0,0,0,.62);border-radius:3px;padding:1px 4px;display:"
                + (st.cat ? "none" : (f.cat ? "block" : "none"));
            el.append(img, nm, badge, catTag);
            el._f = f;
            el._badge = badge;
            el.addEventListener("click", (e) => {
                e.stopPropagation();
                toggle(f, e.shiftKey);
            });
            el.addEventListener("dblclick", (e) => {
                e.stopPropagation();
                openViewer(f);
            });
            el.addEventListener("mouseenter", () => { el.style.transform = "translateY(-1px)"; });
            el.addEventListener("mouseleave", () => { el.style.transform = "none"; });
            return el;
        }
        function paintCell(el) {
            const s = sel.get(el._f.path);
            el.style.borderColor = s ? "#4c86d0" : "transparent";
            el._badge.style.display = s ? "block" : "none";
            el._badge.textContent = s ? String(s.no) : "";
        }
        function paintAll() {
            cells.forEach((el) => { if (el.parentNode) paintCell(el); });
            renderStatus();
        }

        // ------------------------------------------------------ 分类栏
        function keywords() {
            return String(st.q || "").toLowerCase()
                .split(/[\s,，、;；|\\/]+/).filter(Boolean);
        }
        function matchQ(f, kws) {
            if (!kws.length) return true;
            // 子分类也算命中：搜「汉服」「春装」「站姿」能直接搜到
            const hay = (f.name + " " + f.cat + " " + libCatLabel(f.cat) + " "
                + (f.sub || []).join(" ") + " " + f.rel).toLowerCase();
            return kws.every((k) => hay.includes(k));
        }
        function renderCats() {
            const kws = keywords();
            const topMap = new Map();       // 一级 key -> 张数
            const subMap = new Map();       // "costume|春装" / "自定义|服装/汉服" -> 张数
            let total = 0;
            all.forEach((f) => {
                if (!matchQ(f, kws)) return;
                total += 1;
                const top = libTopOf(f.cat);
                if (!top) return;
                topMap.set(top, (topMap.get(top) || 0) + 1);
                // 子分类逐层累加：有「服装/汉服/单人」时，「服装」「服装/汉服」也各算一份
                const subs = f.sub || [];
                for (let i = 1; i <= subs.length; i++) {
                    const k = top + "|" + subs.slice(0, i).join("/");
                    subMap.set(k, (subMap.get(k) || 0) + 1);
                }
            });
            // 当前选中的大分类（没选 = 全库）
            let curTop = st.libTop || libTopOf(st.cat || "");
            if (st.cat && !topMap.has(libTopOf(st.cat))) {
                st.cat = ""; curTop = "";
                syncLibCtrls(node);
            }
            if (!curTop && st.cat) curTop = libTopOf(st.cat);

            /* ---------- 顶部大分类页签 ---------- */
            tabsWrap.innerHTML = "";
            /* 顺序：已知大类按 LIB_TOP_ORDER，新增大类接在后面，
               「自定义」永远压到最后一个（用户 2026-11-20 的要求）。 */
            const topList = LIB_TOP_ORDER.filter((k) => k !== "自定义" && topMap.has(k));
            Array.from(topMap.keys()).forEach((k) => {
                if (k !== "自定义" && LIB_TOP_ORDER.indexOf(k) < 0) topList.push(k);
            });
            if (topMap.has("自定义")) topList.push("自定义");
            const tab = (key, label, n, icon) => {
                const on = (curTop || "") === key;
                const t = document.createElement("div");
                t.style.cssText = "flex:0 0 auto;cursor:pointer;white-space:nowrap;"
                    + "padding:4px 12px;border-radius:6px;font-size:12px;line-height:1.5;"
                    + (on ? "background:#2f5f9e;color:#fff;font-weight:500"
                        : "background:#2e3138;color:#c3c8d0");
                if (!on) {
                    t.addEventListener("mouseenter", () => { t.style.background = "#383c44"; });
                    t.addEventListener("mouseleave", () => { t.style.background = "#2e3138"; });
                }
                t.textContent = (icon || "") + label;
                const cnt = document.createElement("span");
                cnt.textContent = " " + n;
                cnt.style.cssText = "font-size:10px;opacity:.7";
                t.appendChild(cnt);
                t.title = label + "：" + n + " 张";
                t.addEventListener("click", () => {
                    // 点大分类 = 选该一级（自定义含它全部二级）
                    st.libTop = key;
                    st.cat = key;
                    libSave(node);
                    syncLibCtrls(node);
                    applyFilter();
                });
                tabsWrap.appendChild(t);
            };
            tab("", "全库", total, "");
            topList.forEach((k) => tab(k, libCatLabel(k), topMap.get(k), ""));

            /* ---------- 左侧小分类（当前大分类下的子分类，按层级缩进展开） ---------- */
            sideList.innerHTML = "";
            const row = (key, label, n, icon, depth) => {
                const r = document.createElement("div");
                const on = (st.cat || "") === key;
                const lv = depth || 0;
                r.style.cssText = "display:flex;align-items:center;gap:5px;"
                    + "padding:5px 8px 5px " + (8 + lv * 12) + "px;"
                    + "border-radius:5px;cursor:pointer;font-size:11px;line-height:1.5;"
                    + (on ? "background:#2f5f9e;color:#fff" : "color:" + (lv ? "#b6bcc6" : "#c3c8d0"));
                if (!on) {
                    r.addEventListener("mouseenter", () => { r.style.background = "#2c2e33"; });
                    r.addEventListener("mouseleave", () => { r.style.background = "transparent"; });
                }
                const t = document.createElement("span");
                t.textContent = (icon || "") + label;
                t.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;"
                    + "text-overflow:ellipsis;white-space:nowrap";
                const cnt = document.createElement("span");
                cnt.textContent = String(n);
                cnt.style.cssText = "flex:0 0 auto;font-size:10px;opacity:.75";
                r.append(t, cnt);
                r.title = label + "：" + n + " 张";
                r.addEventListener("click", () => {
                    st.cat = key;
                    st.libTop = libTopOf(key) || "";
                    libSave(node);
                    syncLibCtrls(node);
                    applyFilter();
                });
                sideList.appendChild(r);
            };

            if (!curTop) {
                sideHeadTxt.textContent = "小分类";
                const d = document.createElement("div");
                d.textContent = all.length
                    ? "点上方大分类，这里显示它的小分类"
                    : (scanning ? "读取中…" : "（这个库目录下没有图片）");
                d.style.cssText = "padding:8px;color:#8b8f98;font-size:10px;line-height:1.7";
                sideList.appendChild(d);
                return;
            }

            sideHeadTxt.textContent = libCatLabel(curTop) + " · 小分类";
            // 只取当前大分类名下的（subMap 里混着所有一级的子分类）
            const subKeys = Array.from(subMap.keys()).filter((k) => libTopOf(k) === curTop);
            row(curTop, "全部" + libCatLabel(curTop), topMap.get(curTop) || 0, "", 0);
            // 树式渲染：先列第一层，再缩进列下一层，父项紧跟着自己的子项
            const walk = (prefix, depth) => {
                const kids = new Set();
                subKeys.forEach((k) => {
                    const segs = k.slice(k.indexOf("|") + 1).split("/");
                    if (segs.length <= depth) return;
                    if (segs.slice(0, depth).join("/") !== prefix) return;
                    kids.add(segs[depth]);
                });
                Array.from(kids).sort((a, b) => a.localeCompare(b, "zh-CN")).forEach((seg) => {
                    const subPath = prefix ? prefix + "/" + seg : seg;
                    const kk = curTop + "|" + subPath;
                    row(kk, seg, subMap.get(kk) || 0, depth ? "└ " : "", depth + 1);
                    walk(subPath, depth + 1);
                });
            };
            walk("", 0);
            if (!subKeys.length) {
                const d = document.createElement("div");
                d.textContent = "（该分类没有子分类）";
                d.style.cssText = "padding:6px 8px;color:#6f747d;font-size:10px";
                sideList.appendChild(d);
            }
        }

        // ------------------------------------------------------ 网格
        function renderStatus() {
            const catTxt = st.cat ? "分类：" + libCatPath(st.cat) + " · " : (st.dir ? "全库 · " : "");
            statTxt.textContent = (scanning ? "读取中…" : catTxt + "共 " + cur.length + " 张")
                + " · 已选 " + sel.size + " 张";
            if (sel.size) {
                const names = Array.from(sel.values()).slice(0, 3).map((v) => v.name).join("、");
                selTxt.textContent = "已选 " + sel.size + " 张：" + names + (sel.size > 3 ? " …" : "");
            } else {
                selTxt.textContent = "已选 0 张（单击勾选，Shift 连选，双击看大图）";
            }
            bAdd.style.opacity = sel.size ? "1" : ".55";
            bNone.style.opacity = sel.size ? "1" : ".55";
        }
        function appendPage() {
            moreRow.remove();
            const S = LIB_SIZES[st.size] || LIB_SIZES.m;
            grid.style.gridTemplateColumns = "repeat(auto-fill,minmax(" + S.min + "px,1fr))";
            const end = Math.min(cur.length, shown + LIB_PAGE);
            for (let i = shown; i < end; i++) {
                const el = makeCell(cur[i]);
                cells.push(el);
                grid.appendChild(el);
                paintCell(el);
            }
            shown = end;
            if (shown < cur.length) {
                const b = mkBtn("显示更多（已显示 " + shown + " / " + cur.length + "）",
                    ";padding:3px 14px", () => {
                        appendPage();
                        renderStatus();
                    });
                moreRow.innerHTML = "";
                moreRow.appendChild(b);
                grid.appendChild(moreRow);
            }
            renderStatus();
        }
        function emptyBox(html, withBtn) {
            const d = document.createElement("div");
            d.style.cssText = "grid-column:1/-1;align-self:center;justify-self:center;"
                + "text-align:center;color:#8b8f98;font-size:12px;line-height:2;padding:40px 16px";
            const ic = document.createElement("div");
            ic.textContent = withBtn ? "🗂" : "🔍";
            ic.style.cssText = "font-size:38px;line-height:1.2;opacity:.5;margin-bottom:6px";
            const tx = document.createElement("div");
            tx.innerHTML = html;
            d.append(ic, tx);
            if (withBtn) {
                const b = mkBtn("选择库目录", "margin-top:12px;padding:5px 16px;background:#2f5f9e;"
                    + "border-color:#4c86d0", async () => {
                    if (await libPickDir(node)) {
                        setDirLabel();
                        await rescan();
                        void refreshLibCats(node);
                    }
                });
                d.appendChild(b);
            }
            return d;
        }
        function applyFilter() {
            const kws = keywords();
            const cat = st.cat || "";
            cur = all.filter((f) => catInGroup(f, cat) && matchQ(f, kws));
            if (st.sort === "name-asc" || st.sort === "name-desc") {
                const k = st.sort === "name-asc" ? 1 : -1;
                cur.sort((a, b) => k * a.name.localeCompare(b.name, "zh-CN"));
            } else if (st.sort === "size-desc") {
                // 浏览时不读像素宽高（太慢），按文件字节数排，接近"体积大→小"
                const area = (x) => (x.w && x.h) ? x.w * x.h : (x.size || 0);
                cur.sort((a, b) => area(b) - area(a));
            }
            cells.length = 0;
            grid.innerHTML = "";
            shown = 0;
            lastClick = -1;
            renderCats();
            if (!st.dir) {
                grid.appendChild(emptyBox("还没设库目录<br>点下面按钮指定图片库的根文件夹<br>"
                    + "根目录下的每个一级子文件夹会自动变成「分类」", true));
                statTxt.textContent = "共 0 张";
                renderStatus();
                return;
            }
            if (!cur.length) {
                grid.appendChild(emptyBox(scanning ? "读取中…"
                    : (kws.length ? "没有匹配「" + (st.q || "") + "」的图片"
                        : "这个分类里没有图片"), false));
            } else {
                appendPage();
            }
            renderStatus();
        }

        // ------------------------------------------------------ 扫描
        async function rescan() {
            if (!st.dir) { all = []; applyFilter(); return; }
            scanning = true;
            renderCats();
            renderStatus();
            try {
                let files = await libScanAll(node);
                // 存的目录失效（被改名/移动）时，自动换到内置的可用目录，别让用户对着空库发呆
                if (!files.length) {
                    const auto = await libFindDefaultDir();
                    if (auto && auto !== st.dir) {
                        st.dir = auto; libSave(node);
                        try { setDirLabel(); } catch (e) { /* 忽略 */ }
                        files = await libScanAll(node);
                    }
                }
                // 子分类标签：孤海库来自 data/*.json 的字段（春装/站姿/短发…），
                // 普通库来自目录层级 —— 见 libTagsOf。
                const idx = await libLoadIndex(node);
                all = files.map((f) => {
                    const tg = libTagsOf(idx, st.dir, f.path, f.name);
                    return {
                        path: f.path, name: f.name, w: f.w, h: f.h, size: f.size,
                        cat: tg.cat, sub: tg.sub, rel: libRelOf(st.dir, f.path),
                    };
                });
                node.__tbLibAll = all;              // 缓存给「细分项」下拉 / 节点上的「随机」复用
                node.__tbLibAllDir = st.dir;
            } catch (e) {
                all = [];
                c.toast(node, "读取例库失败：" + (e?.message || e), "err");
            }
            scanning = false;
            applyFilter();
        }

        // ------------------------------------------------------ 交互绑定
        sortSel.addEventListener("change", () => {
            st.sort = sortSel.value; libSave(node); applyFilter();
        });
        sizeSel.addEventListener("change", () => {
            st.size = sizeSel.value; libSave(node); applyFilter();
        });
        num.addEventListener("change", () => {
            st.count = Math.max(1, Math.min(999, Number(num.value) || 1));
            num.value = String(st.count);
            libSave(node);
            syncLibCtrls(node);
        });
        [sortSel, sizeSel, num].forEach((el) => {
            ["pointerdown", "click"].forEach((t) => el.addEventListener(t, (e) => e.stopPropagation()));
            el.addEventListener("keydown", (e) => e.stopPropagation());
        });
        // 滚到底自动续一批
        scroll.addEventListener("scroll", () => {
            if (shown >= cur.length) return;
            if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 240) {
                appendPage();
            }
        });
        wrap.addEventListener("click", (e) => { if (e.target === wrap) closeLibDialog(); });
        ["pointerdown", "wheel", "contextmenu"].forEach((t) =>
            wrap.addEventListener(t, (e) => e.stopPropagation()));

        const onKey = (e) => {
            if (viewer.style.display === "flex") {
                if (e.key === "Escape") { closeViewer(); e.stopPropagation(); return; }
                if (e.key === "ArrowLeft") { vStep(-1); e.preventDefault(); return; }
                if (e.key === "ArrowRight") { vStep(1); e.preventDefault(); return; }
                if (e.key === " ") {
                    if (vCur) { toggle(vCur, false); }
                    e.preventDefault(); return;
                }
                return;
            }
            if (e.key === "Escape") { closeLibDialog(); return; }
            if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "a") {
                if (e.target === searchIn || e.target === num) return;   // 输入框里让浏览器自己全选
                e.preventDefault();
                selectRange(cur);
            }
        };
        wrap.__tbEsc = onKey;
        document.addEventListener("keydown", onKey);
        document.body.appendChild(wrap);
        LIB_DLG = wrap;

        applyFilter();          // 先把壳画出来（未设库目录时直接给引导）
        void rescan();
        void refreshLibCats(node);
        try { searchIn.focus(); } catch (e) { /* 忽略 */ }
    }

    // ------------------------------------------------------------------
    // 拖拽
    // ------------------------------------------------------------------
    async function walkEntry(entry, out) {
        if (!entry) return;
        if (entry.isFile) {
            const f = await new Promise((res) => entry.file(res, () => res(null)));
            if (f) out.push(f);
            return;
        }
        if (entry.isDirectory) {
            const reader = entry.createReader();
            // readEntries 一次最多返回 100 项，要反复读到空为止
            for (;;) {
                const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
                if (!batch || !batch.length) break;
                for (const e of batch) await walkEntry(e, out);
            }
        }
    }

    async function collectDropFiles(dt) {
        const out = [];
        const items = Array.from(dt?.items || []);
        for (const it of items) {
            if (it.kind !== "file") continue;
            const entry = it.webkitGetAsEntry?.();
            if (entry) {
                await walkEntry(entry, out);
            }
        }
        if (!out.length) {
            out.push(...Array.from(dt?.files || []));
        }
        return out;
    }

    async function uploadFiles(node, files) {
        const c = C();
        const fd = new FormData();
        files.forEach((f) => fd.append("file", f, f.name));
        const resp = await c.api.fetchApi("/txt_buchi/upload", { method: "POST", body: fd });
        return await resp.json();
    }

    /** 把"站内图片地址"抓下来 -> 走上传通道 -> 进卡片。返回成功张数。 */
    async function importByURLs(node, urls, names) {
        const c = C();
        const files = await c.fetchImageFiles(urls, names);
        if (!files.length) return 0;
        const r = await uploadFiles(node, files);
        const paths = (r && r.paths) || [];
        if (!paths.length) {
            c.toast(node, "导入失败：" + (((r && r.errors) || [])[0] || "这些图片读不出来"), "err");
            return 0;
        }
        addImagePaths(node, paths);
        return paths.length;
    }

    /** 读「从另一个 Buchi 节点拖来的卡片」（dataTransfer 里带的是本地路径，见 C.fillCardDragData）。 */
    function readCardDrag(dt) {
        try {
            const raw = dt && dt.getData ? dt.getData("application/x-txt-buchi-cards") : "";
            if (!raw) return [];
            const obj = JSON.parse(raw);
            const items = (obj && obj.items) || [];
            return items.filter((x) => x && x.path);
        } catch (e) { return []; }
    }

    async function handleDrop(node, dt) {
        const c = C();
        if (node.__tbBusy) return;

        // ⓪ 从**另一个 Buchi 图片节点**拖过来的卡片（2026-10-12）：
        //    dataTransfer 里带的就是本地路径 -> 直接加。不过网、不重复保存、原图无损。
        //    （提示与去重由 addImagePaths 自己负责，这里不再重复）
        const dragged = readCardDrag(dt);
        if (dragged.length) {
            addImagePaths(node, dragged.map((x) => x.path), dragged.map((x) => x.name));
            return;
        }

        let files = [];
        try {
            files = await collectDropFiles(dt);
        } catch (e) {
            files = Array.from(dt?.files || []);
        }

        const images = files.filter((f) => isImageName(f.name));
        const others = files.length - images.length;

        // 没有真实文件 -> 试试「ComfyUI 内部资产」（资产面板 / 图片预览拖过来的）
        if (!images.length) {
            const hit = assetDropTargets(dt);
            // 其中"本插件自己的图片地址"（/txt_buchi/full|thumb?p=…）-> 直接解成本地路径加，
            // 不用下载；剩下的（真正的资产 / 预览地址）才走网络导入。
            const ownPaths = [], ownNames = [], remoteUrls = [], remoteNames = [];
            hit.urls.forEach((u, i) => {
                const p = c.ownPathFromURL(u);
                if (p) { ownPaths.push(p); ownNames.push(hit.names[i] || ""); }
                else { remoteUrls.push(u); remoteNames.push(hit.names[i] || ""); }
            });

            if (ownPaths.length) {
                addImagePaths(node, ownPaths, ownNames);   // 提示/去重由它负责
            }
            if (remoteUrls.length) {
                setStatus(node, "正在导入资产图片…");
                try {
                    const n = await importByURLs(node, remoteUrls, remoteNames);
                    if (n) c.toast(node, "已从 ComfyUI 资产导入 " + n + " 张", "ok");
                    else c.toast(node, "这几张资产图片没能读进来（可能已经被删掉了）。", "warn");
                } catch (e) {
                    c.toast(node, "导入资产图片失败：" + (e?.message || e), "err");
                } finally {
                    refreshStatus(node);
                }
            }
            if (ownPaths.length || remoteUrls.length) return;

            if (others) {
                c.toast(node, "这里只收图片。刚才拖进来的 " + others + " 个文件不是图片，已忽略。", "warn");
            }
            return;
        }

        setStatus(node, "正在导入 " + images.length + " 张图片…");
        try {
            const r = await uploadFiles(node, images);
            const paths = r?.paths || [];
            if (!paths.length) {
                c.toast(node, "导入失败：" + ((r?.errors || [])[0] || "没有可用的图片"), "err");
                refreshStatus(node);
                return;
            }
            addImagePaths(node, paths);
            if (others) c.toast(node, others + " 个非图片文件已忽略", "warn");
        } catch (e) {
            c.toast(node, "导入图片失败：" + (e?.message || e), "err");
            refreshStatus(node);
        }
    }

    // ------------------------------------------------------------------
    // Ctrl+V 粘贴
    // ------------------------------------------------------------------
    async function pasteInto(node, e) {
        const c = C();
        if (!node || node.__tbBusy) return false;
        const cd = e && e.clipboardData;
        if (!cd) return false;

        // ⓪ 剪贴板里是**本插件自己复制的卡片地址**（可能多张，见 C.copyCards）：
        //    解成本地路径直接加 —— N 张一次性全贴进来，也不用走网络。
        //    放在最前面是因为浏览器剪贴板一次只能带**一张**图片二进制，
        //    多张的场景只能靠 text/plain 里的那串地址（形如 /txt_buchi/full?p=…）。
        const ownPaths = [], ownNames = [];
        let clipURLs = [];
        try { clipURLs = clipboardURLs(cd); } catch (err) { clipURLs = []; }
        clipURLs.forEach((u) => {
            const p = c.ownPathFromURL(u);
            if (p && ownPaths.indexOf(p) < 0) { ownPaths.push(p); ownNames.push(""); }
        });
        if (ownPaths.length) {
            addImagePaths(node, ownPaths, ownNames);   // 提示/去重由它负责
            return true;
        }

        // ① 剪贴板里就是图片（截图 / 浏览器「复制图像」/ ComfyUI 里复制图片）
        const files = clipboardImageFiles(cd);
        if (files.length) {
            files.forEach((f, i) => {
                if (isImageName(f.name)) return;
                const m = /^image\/(png|jpe?g|webp|bmp|gif|avif|tiff?)/i.exec(f.type || "");
                const ext = (m ? m[1].toLowerCase() : "png").replace("jpeg", "jpg");
                const nm = "粘贴图片_" + stamp() + (files.length > 1 ? "-" + (i + 1) : "") + "." + ext;
                try { Object.defineProperty(f, "name", { value: nm, configurable: true }); }
                catch (err) { /* 改不了名就让后端兜底取个名 */ }
            });
            setStatus(node, "正在保存粘贴的图片…");
            try {
                const r = await uploadFiles(node, files);
                const paths = (r && r.paths) || [];
                if (!paths.length) {
                    c.toast(node, "粘贴失败：" + (((r && r.errors) || [])[0] || "剪贴板里的图片没能保存"), "err");
                } else {
                    addImagePaths(node, paths);
                    c.toast(node, "已粘贴 " + paths.length + " 张图片", "ok");
                }
            } catch (err) {
                c.toast(node, "粘贴失败：" + (err?.message || err), "err");
            } finally {
                refreshStatus(node);
            }
            return true;
        }

        // ② 剪贴板里没有图片二进制，但带着地址（复制 ComfyUI 资产卡片时可能这样）
        const urls = clipboardURLs(cd);
        if (urls.length) {
            setStatus(node, "正在导入剪贴板里的图片地址…");
            try {
                const n = await importByURLs(node, urls, urls.map((u) => C().queryParam(u, "filename")));
                if (n) c.toast(node, "已从剪贴板导入 " + n + " 张", "ok");
                else c.toast(node, "剪贴板里的地址没能读到图片。", "warn");
            } catch (err) {
                c.toast(node, "导入失败：" + (err?.message || err), "err");
            } finally {
                refreshStatus(node);
            }
            return true;
        }
        return false;
    }

    // ------------------------------------------------------------------
    // 全局粘贴兜底：画布上只选中了本节点时，直接 Ctrl+V 也收
    // ------------------------------------------------------------------
    const LIVE_NODES = new Set();
    let PASTE_BOUND = false;

    function selectedNodes() {
        try {
            const canvas = app.canvas || {};
            const sel = canvas.selected_nodes || canvas.selection || null;
            if (!sel) return [];
            if (Array.isArray(sel)) return sel;
            // Set / Map（新版前端）——不用 instanceof，避免跨执行环境判断失败
            if (typeof sel.size === "number" && typeof sel.forEach === "function") {
                const out = [];
                sel.forEach((v) => out.push(v));
                return out;
            }
            return Object.values(sel);
        } catch (e) { return []; }
    }

    /** 这次粘贴该归哪个图片节点管？找不到就返回 null（不抢）。 */
    function ownerOfPaste(e) {
        try {
            const panel = e.target && e.target.closest ? e.target.closest(".tb-panel") : null;
            if (panel) {
                for (const n of LIVE_NODES) if (n.__tbPanel === panel) return n;
            }
        } catch (err) { /* 忽略 */ }
        try {
            const sel = selectedNodes().filter(Boolean);
            if (sel.length === 1 && sel[0].type === NODE_TYPE) return sel[0];
        } catch (err) { /* 忽略 */ }
        return null;
    }

    function ensureGlobalPaste() {
        if (PASTE_BOUND) return;
        PASTE_BOUND = true;
        document.addEventListener("paste", (e) => {
            if (isTextInput(e.target)) return;               // 输入框里的粘贴留给浏览器
            if (e.defaultPrevented) return;                  // 面板自己已经收过了
            const cd = e.clipboardData;
            if (!cd) return;
            // 只在"剪贴板里真有图片"时才接管：
            // 画布的 Ctrl+V 是用来粘贴节点的（走 litegraph 自己的剪贴板），
            // 剪贴板里没有图片时我们绝不插手，免得起冲突。
            // 2026-10-12：本插件自己复制的卡片可能只写了地址（ClipboardItem 被浏览器拒了
            // 的降级情况），那也是"要贴进本节点"的，一起放行。
            // 2026-10-18：复制**节点**时 ComfyUI 会把节点 JSON 塞进 text/plain，
            // 里面可能带着本插件的 /view?… 地址 —— 不挡一下就会被当成"要贴图进卡片框"，
            // 结果粘贴节点也一起失灵。看到 nodes/links 结构一律放行。
            try {
                const txt = cd.getData ? String(cd.getData("text/plain") || "") : "";
                if (txt && /"nodes"\s*:/.test(txt) && /"links"\s*:/.test(txt)) return;
            } catch (err) { /* 忽略 */ }
            const hasImg = clipboardImageFiles(cd).length > 0;
            const hasOwn = !hasImg && clipboardURLs(cd).some((u) => C().ownPathFromURL(u));
            if (!hasImg && !hasOwn) return;
            const node = ownerOfPaste(e);
            if (!node || node.__tbBusy) return;
            e.preventDefault();
            e.stopPropagation();
            void pasteInto(node, e);
        });
    }

    // ------------------------------------------------------------------
    // 全局 Ctrl+C：把选中的卡片图复制进剪贴板（2026-10-12 加）
    // 复制后在**另一个图片节点**里 Ctrl+V 就能贴（多张一次贴完），也能贴到别的应用。
    // ------------------------------------------------------------------
    /** 这次复制抄哪几张？勾选优先，其次"最近点过的那张"。都没有就不抢键盘。 */
    function copyTargetCards(node) {
        const c = C();
        const cards = (c.getCards(node) || []).filter((x) => x && x.path);
        const sel = cards.filter((x) => x.selected);
        if (sel.length) return sel;
        const last = cards.find((x) => x.id === node.__tbLastCardId);
        if (last) return [last];
        return [];
    }

    let COPY_BOUND = false;
    // 最近一次鼠标按下落在哪：卡片框里（"panel"）还是画布上（"canvas"）。
    //
    // ⚠ 2026-10-18 用户报「这个节点不能用 Ctrl+C 复制粘贴」：
    //   以前 `ownerOfPaste` 只要看到"选中了这个节点"就返回它（跟鼠标在哪无关），
    //   而 `copyTargetCards` 又有"没勾选就用最后点过的那张"兜底 —— 于是只要卡片框
    //   里点过任意一张卡，之后按 Ctrl+C 一律被本监听 preventDefault + stopPropagation
    //   吃掉，ComfyUI 画布的「复制节点」一次都收不到。
    //   修法：看"用户最后一次按下鼠标是在卡片框里还是在画布上"，只在前者才接管；
    //   后者原样放行，节点的 Ctrl+C / Ctrl+V 恢复正常。
    let LAST_HIT = "canvas";
    function ensureGlobalCopy() {
        if (COPY_BOUND) return;
        COPY_BOUND = true;
        document.addEventListener("pointerdown", (e) => {
            try {
                const panel = e.target && e.target.closest ? e.target.closest(".tb-panel") : null;
                LAST_HIT = panel ? "panel" : "canvas";
            } catch (err) { LAST_HIT = "canvas"; }
        }, true);
        document.addEventListener("keydown", (e) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            if (String(e.key || "").toLowerCase() !== "c") return;
            if (isTextInput(e.target)) return;               // 在输入框里复制 = 用户在抄字，不抢
            if (LAST_HIT !== "panel") return;                 // 最后点的是画布/节点 → 让给 ComfyUI 复制节点
            const node = ownerOfPaste(e);
            if (!node || node.__tbBusy) return;
            const cards = copyTargetCards(node);
            if (!cards.length) return;
            e.preventDefault();
            e.stopPropagation();
            void C().copyCards(node, cards);
        }, true);
    }


    /**
     * 按"来源提示词序号"把新卡插回它在提示词里的原位。
     *
     * ⚠ 只在**「删掉的那张重新生成」**时用（调用点见 pullCollected）：
     *   用户 2026-10-15 定 —— 新跑出来的图一律追加到末尾，只有"以前收到过、
     *   现在不在框里"的才插回原位。别的地方不要再调它。
     *
     * orderMap = { 文本卡片 id -> 它在文本节点卡片列表里的下标 }。
     * 查不到序号的卡（手动「添加图片文件」进来的、老工作流里没标记的）一律"当最小的"：
     * 新卡永远不会插到它们前面 —— 也就是它们待在原位，补回来的图在它们之后
     * 按提示词顺序排。
     */
    function insertByPno(cards, card, orderMap) {
        const o = orderMap.get(String(card.pno));
        if (o === undefined) { cards.push(card); return; }
        let at = cards.length;
        for (let i = 0; i < cards.length; i++) {
            const oi = orderMap.get(String((cards[i] && cards[i].pno) || ""));
            if (oi !== undefined && oi > o) { at = i; break; }
        }
        cards.splice(at, 0, card);
    }


    // ------------------------------------------------------------------
    // 把后端收集到的图合并进卡片框（「运行前端」按钮 和 「跑完自动拉取」共用）
    // ------------------------------------------------------------------
    /**
     * 拉一次本节点的收集结果，去重后合并进卡片框。
     * 去重优先按**内容指纹 fp**（同一张图不管文件名变没变都算重复），
     * 老卡片没有 fp 就退回按文件路径比。
     * 返回 {add, dup}；没收到东西时 add=0。
     */
    /**
     * 把后端收集缓存里的新图拉回这个节点的卡片框。
     *
     * opts.quiet = true：**只更新卡片数据、不重画界面**。批量循环里每轮都要拉
     * （用户 2026-10-14："10 段提示词全部生成完之前，我无法在 206 看到已经生成的
     * 图片"），但 1000 张卡片每轮重画一次会把浏览器拖死 —— 交给调用方按时间节流重画。
     *
     * opts.pno + opts.orderMap（2026-10-14 增量补缺）：
     *   这一轮是拿**哪张文本卡片**跑出来的（pno = 文本卡片 id），以及它在文本节点
     *   卡片列表里的位置。新收的卡会带上 pno，并**插回它在提示词里的原位**
     *   （用户 2026-10-14：删掉两张再点「运行前端」，补回来的要回到原来那两位）。
     */
    async function pullCollected(node, opts) {
        const c = C();
        const data = await c.getJSON("/txt_buchi/collect?node="
            + encodeURIComponent(node.id) + "&clear=1");
        const newCards = (data && data.cards) || [];
        if (!newCards.length) return { add: 0, dup: 0, got: 0 };

        const stampPno = (opts && opts.pno) ? String(opts.pno) : "";
        const orderMap = (opts && opts.orderMap) || null;
        const cards = c.getCards(node);
        // ★★「插回原位」还是「追加末尾」—— 用户 2026-10-15 定的口径（原话）：
        //   · 这条提示词的图**以前收到过**、现在不在框里（框里别的图还在）
        //     -> 是"把删掉的那张重新生成"  -> **插回它原来的位置**；
        //   · **从没收到过**，或者**框里已经清空**（前一轮已经完事、现在重新开始一轮）
        //     -> **一律追加到末尾**。
        //   以前这里是"只要有 pno 就按提示词序号插回去"，于是"新跑一条序号靠前的
        //   提示词"会把新图插到最前面（用户 2026-10-15 连报两次"第二张图跑到前边"）。
        //   ⚠ "以前收到过"这件事只记在内存里：**刷新页面（F5）会忘**，那时退化成
        //     "全部追加末尾"（不会出错，只是不再插回原位）。
        const boxEmpty = !cards.length;
        const seen = node.__tbSeenPno || (node.__tbSeenPno = new Set());
        if (!node.__tbSeenInit) {                      // 首次：拿框里现有的图当基线
            cards.forEach((x) => { const k = String((x && x.pno) || ""); if (k) seen.add(k); });
            node.__tbSeenInit = true;
        }
        const keyOf = (x) => (x.fp ? ("fp:" + x.fp) : ("p:" + normPath(x.path)));
        // ★ 2026-11-30 强制重生成：终点节点允许同指纹再收一张（原样追加），
        //   否则固定 seed 重跑出的同像素图会被下面的 has.has(k) 挡掉，界面上像没反应。
        const forceRepush = node.__tbForceRepush === true;
        const has = forceRepush ? new Set() : new Set(cards.map(keyOf));
        let add = 0;
        const added = [];                 // 本次真正新加进来的卡片（「运行前端」接着跑后段要用）
        newCards.forEach((nc) => {
            const k = nc.fp ? ("fp:" + nc.fp) : ("p:" + normPath(nc.path));
            if (has.has(k)) return;
            has.add(k);
            const card = {
                id: nc.id || c.newId(),
                name: nc.name || basename(nc.path),
                text: "",
                source: "image",
                path: nc.path,
                selected: false,
                fp: nc.fp || "",          // 存下指纹，下次自动收图才认得出"这张已经有了"
                // 来源提示词（2026-10-14）：这张图是第几条提示词跑出来的。
                // 增量补缺就靠它：卡片框里缺哪个 pno，就只补那几条。
                pno: String(nc.pno || stampPno || ""),
                // 来源原图：后端收图时算好的"这张是拿哪张原图跑出来的"。
                // 必须原样带进卡片 —— 全屏对比就靠它精确找原图（不按序号猜）。
                src_id: nc.src_id || "",
                src_name: nc.src_name || "",
                src_node: nc.src_node || "",
                src_mats: nc.src_mats || "",
                elapsed: (nc.elapsed != null && nc.elapsed !== "") ? nc.elapsed : ((opts && opts.elapsed != null) ? opts.elapsed : ""),
            };
            // 新生成的图一律顺着追加到末尾，不再按旧提示词序号插回中间
            const pk = String(card.pno || "");
            cards.push(card);
            if (pk) seen.add(pk);          // 记下"这条提示词的图收到过了"
            added.push(card);
            add++;
        });
        if (add) {
            c.setCards(node, cards);
            // 卡片集合变了 -> 配对计划必须跟着重算。否则新收的图只是躺在卡片框里，
            // 下次运行仍旧按**老计划**取卡，永远轮不到它们（收了等于白收）。
            syncPlan(node);
            if (!(opts && opts.quiet)) refresh(node);
        }
        return { add, dup: newCards.length - add, got: newCards.length, added };
    }

    /**
     * 跑完自动拉取：ComfyUI 每次执行成功都会通知一次，这里把"本次上游产出的新图"
     * 收进卡片框 —— 也就是「点一次运行，刚生成的图就自己进来」。
     * 按钮正在自己跑的时候跳过（它会自己拉，别抢）。
     */
    async function autoPullAllNodes() {
        // 流水线跑着的时候别抢收集缓存（见文件头 PIPELINE_ACTIVE 注释）。
        // 每一级跑完的图由 runBackHops / runPipelineBody 里显式的 pullCollected 拉。
        if (PIPELINE_ACTIVE > 0) return;
        for (const node of Array.from(LIVE_NODES)) {
            if (node.__tbBusy) continue;
            try {
                // **静默收图**（用户 2026-10-09 要求）：跑工作流时不再弹
                // "自动收下 N 张新图"。图照收，卡片框和状态栏的"共 N 张"会自己变。
                await pullCollected(node);
            } catch (e) { /* 网络抽风就算了，不影响工作流 */ }
        }
    }

    let AUTO_PULL_BOUND = false;
    function ensureAutoPull() {
        if (AUTO_PULL_BOUND) return;
        const api = C().api;
        if (!api || !api.addEventListener) return;
        AUTO_PULL_BOUND = true;
        api.addEventListener("execution_success", () => {
            if (document.hidden) return;
            void autoPullAllNodes();
        });
        // 实时收图（2026-11-24）：后端图一进收集缓存就推 tb_collect，
        // 这里立即把那一张拉进卡片框，不用等整条流程跑完才一起显示。
        // 消息带 node（节点 unique_id = node.id），只拉对应的那个节点。
        // 流水线进行中跳过（PIPELINE_ACTIVE），且后台标签页（document.hidden）不抢拉缓存。
        api.addEventListener("tb_collect", (e) => {
            if (document.hidden) return;
            if (PIPELINE_ACTIVE > 0) return;
            const d = (e && e.detail) || {};
            const nid = String(d.node == null ? "" : d.node);
            if (!nid) return;
            for (const node of Array.from(LIVE_NODES)) {
                if (String(node.id) !== nid) continue;
                if (node.__tbBusy) continue;
                void pullCollected(node);
                break;
            }
        });
    }

    // ------------------------------------------------------------------
    // 运行前端（只跑前段，把产出的图收进来）
    // ------------------------------------------------------------------
    /**
     * 找"给我供提示词的那个「文本批量处理」节点"：
     *   ① 配对表里明确配好的；② 图里唯一的那一个；③ 我的上游里唯一的那一个。
     * 三种都定不下来就返回 null —— 那就维持老行为、什么都不动。
     * （宁可不出批量，也绝不能改错别人的节点。）
     */
    function pickTextBatchNode(node) {
        const c = C();
        try {
            const cur = c.getPairNode(node);
            if (cur && String(cur.type || cur.comfyClass || "") === c.NODE_TEXT_BATCH) return cur;
            const all = c.nodesOfType(c.NODE_TEXT_BATCH);
            if (all.length === 1) return all[0];
            const ups = new Set((c.upstreamNodesNoTextFront ? c.upstreamNodesNoTextFront(node) : c.upstreamNodes(node)).map((x) => String(x.id)));
            const mine = all.filter((n) => ups.has(String(n.id)));
            if (mine.length === 1) return mine[0];
            if (!mine.length) return null;
            // 多候选（画布上有 ≥2 个文本批量节点，又没接「配对批量文本」线）：
            // 不再返回 null 让上游退化成「只提交一次 → 只出 1 张」，而是选**离收图
            // 节点最近的那个**（沿输入口 BFS，第一层遇到的文本批量节点）——
            // 它才是这次实际供词的来源。同层出现多个时优先选「当前有勾选卡片」的，
            // 否则取 id 最小者。
            // 2026-11-11 用户场景：#325 喂 Skill导演 → #333 直供 KSampler，收图节点
            // #322 的上游里两个都在，但 #333 离得更近，应选中它。
            const self = String(node.id);
            const seen = new Set();
            const parents = (n) => {
                const out = [];
                for (const inp of (n.inputs || [])) {
                    if (inp.link == null) continue;
                    const lk = c.getLink(inp.link);
                    if (!lk || lk.origin_id == null) continue;
                    const id = String(lk.origin_id);
                    if (id === self || seen.has(id)) continue;
                    seen.add(id);
                    out.push(id);
                }
                return out;
            };
            const g = (c.app && c.app.graph) || (typeof app !== "undefined" ? app.graph : null);
            if (!g) return mine[0];
            let layer = parents(node).sort();
            while (layer.length) {
                const hits = [];
                const next = [];
                for (const id of layer) {
                    const n = g.getNodeById(id);
                    if (!n) continue;
                    if (String(n.type || n.comfyClass || "") === c.NODE_TEXT_BATCH
                        && String(n.id) !== self && !c.nodeOff(n)) {
                        hits.push(n);
                    } else {
                        next.push.apply(next, parents(n));
                    }
                }
                if (hits.length) {
                    const withSel = hits.filter((n) => (c.getCards(n) || []).some((x) => x.selected));
                    const pick = (withSel.length ? withSel : hits)
                        .sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
                    return pick;
                }
                layer = Array.from(new Set(next)).sort();
            }
            // 图还没建好 / 读不到连线：退回有勾选卡的，再退回第一个，绝不返回 null
            const withSel = mine.filter((n) => (c.getCards(n) || []).some((x) => x.selected));
            return (withSel.length ? withSel : mine)[0];
        } catch (e) {
            return null;
        }
    }

    /** 这个节点是不是「图片批量加载」。 */
    function isImageBatchNode(n) {
        try {
            return String((n && (n.type || n.comfyClass)) || "") === C().NODE_IMAGE_BATCH;
        } catch (e) { return false; }
    }

    /**
     * 2026-11-11：跑「后段」之前，把**终点收图节点**的服务端去重底账
     * 对齐到它当前卡片框里那批指纹。
     *
     * 背景：后端 node_image_batch._SEEN_FPS 是「本进程收过的图一律记着，
     * 重启 ComfyUI 才清空」。前端只有「运行前端」在链首 work 上调过一次
     * /txt_buchi/seen/reset；「执行后端」「一跳一级」送到下游节点时从没调过。
     * 于是同一批图（放大链是固定 seed，像素完全一样）只要以前收过一次，
     * 哪怕下游卡片框已经清空了，这轮也全被判成"重复"跳过 —— 收集缓存
     * 一张不写、界面上就是「跑完了，图没进下游节点」。
     *
     * 口径和「运行前端」一致：只认**当前卡片框**，框里没有的就允许重新收。
     */
    async function alignSeenForTargets(targets) {
        const c = C();
        for (const id of (targets || [])) {
            let n = null;
            try { n = app.graph.getNodeById(String(id)); } catch (e) { /* 忽略 */ }
            if (!n || !isImageBatchNode(n)) continue;
            try {
                // ★ 2026-11-30 强制重生成：终点节点清掉后端去重底账（fps 传空 =
                //   本进程"从没收过"），让同像素的新图也能进来。
                const fps = n.__tbForceRepush
                    ? []
                    : (c.getCards(n) || []).map((x) => String((x && x.fp) || "")).filter(Boolean);
                await c.postJSON("/txt_buchi/seen/reset",
                    { node: String(n.id), fps: fps });
            } catch (e) { /* 老后端没有这个接口就算了，不能因此跑不动 */ }
        }
    }

    /**
     * 这一次点按钮，"图收到哪儿 / 谁来收"（下称 work）。
     *
     * ⚠ 注意：这里只决定**收图节点**，**不决定节奏** —— 节奏读"被点的那个节点"
     * 自己那一排（见 runPipelineBody 里的 styleNode）。
     *
     * 用户 2026-10-13 定：**整个工作流一套设置** —— 一条链上**最靠前**的那个
     * 「图片批量加载」（离文本 / 生图最近的那个）负责"决策 + 收图"。
     *
     * 为什么是"链首"而不是"离我最近的那个"？看三级串联
     *   `TXT → 图1 → 图2 → 图3`：
     *   · 取"最近"的话，点 图3 会以 **图2** 为界，图1 就变成"路过"——
     *     而图1 的卡片框一旦被自动收图填上，后端就只会吐它的第 1 张，
     *     图2 收 N 轮收到的全是同一张。
     *   · 取"链首"（图1）才对：图1 收齐 → 逐张经过图2（透传）→ 图3。
     * 一条链上只有一个"自己上游再没有图片节点"的，就是它；画布上有多条互不相干
     * 的链时定不下唯一链首，退回"离我最近的那个"，不瞎猜。
     */
    function flowOwner(node) {
        const c = C();
        const getUps = (n) => (typeof c.upstreamNodesNoTextFront === "function"
            ? c.upstreamNodesNoTextFront(n) : c.upstreamNodes(n)) || [];
        try {
            const ups = getUps(node)
                .filter((n) => String(n.type || n.comfyClass || "") === c.NODE_IMAGE_BATCH
                    && !c.nodeOff(n));
            if (ups.length) {
                const heads = ups.filter((n) => !getUps(n)
                    .some((m) => String(m.type || m.comfyClass || "") === c.NODE_IMAGE_BATCH));
                if (heads.length === 1) return heads[0];
            }
            const near = c.nearestUpstreamImageBatch(node);
            if (near && near !== node) return near;
        } catch (e) { /* 图还没建好：就用自己 */ }
        return node;
    }

    /**
     * 这次要跑到的终点。
     *
     * 就是 work 的下游输出节点（runTargets），**再补上被点的那个节点本身** ——
     * work 到 node 之间可能隔着 SaveImage / PreviewImage 这类 output 节点，
     * runTargets 会停在它身上；不把 node 加进去，点 207 时 207 就不执行、
     * 那边一张成品也收不到。
     */
    function forwardTargets(work, node) {
        const c = C();
        const out = downstreamOutputIds(work);
        // 只有 node 真的在 work 下游时才补 —— 文本节点的「运行后端」也会调这里，
        // 那种情况下 node 是 work 的**上游**，补进去纯属添乱。
        if (work !== node && node) {
            let isDown = false;
            try {
                isDown = (c.downstreamNodes(work) || [])
                    .some((x) => String(x.id) === String(node.id));
            } catch (e) { isDown = false; }
            if (isDown && out.indexOf(String(node.id)) < 0) out.push(String(node.id));
        }
        return out;
    }

    /** 本节点卡片框的"指纹"：用来判断这批图是不是已经推过一轮后段了。 */
    function cardsSig(node) {
        try {
            return (C().getCards(node) || []).map((x) => String(x && x.id)).join(",");
        } catch (e) { return ""; }
    }

    /**
     * work 里是不是躺着"还没推过后段"的图。
     *
     * 「逐段 + 自动流转关」下同一个按钮两次点击含义不同：第一次收、第二次推。
     * 判定用 **206 里有没有图**（用户 2026-10-13 定）——但要排掉"刚推完还在框里"
     * 的那批，否则推完再点会因为"还有图"又推一遍，永远轮不到重新收图。
     */
    function hasUnpushedCards(work) {
        try {
            const cards = C().getCards(work) || [];
            return cards.some((x) => x && !x.pushed);     // 没打"已推送"标的 = 有新的
        } catch (e) { return false; }
    }

    /**
     * 后段"不能静音"的节点集合 —— 从终点往上走，**走到 work 就停**。
     *
     * 为什么不直接取"终点 + 终点的全部祖先"？因为终点是 work 的**后代**，往上找
     * 必然路过 work、再路过 work 的整条上游 —— 于是"该静音的前段"全被判成
     * "要保留"，静音清单直接变成空的：后段每一张都会把前段（含 K 采样器）
     * 再跑一遍。用户 2026-10-13 报的"只选了两组却跑了三组"就是这么来的
     * （前段 2 次 + 后段第一轮因为输入变了没命中缓存，又多跑 1 次）。
     *
     * 正确语义：**work 再往上一律不要**；只保留 "work 与终点之间" 那段链路自己
     * 要用到的节点（比如它自己的 VAE / 模型加载器）。判断方法就是从终点往上走，
     * 遇到 work 就不继续了。
     */
    function backKeep(work, list) {
        const c = C();
        const selfId = String(work.id);
        const keep = new Set();
        const stack = [];
        for (const id of (list || [])) {
            const s = String(id);
            if (keep.has(s)) continue;
            keep.add(s);
            stack.push(s);
        }
        while (stack.length) {
            const id = stack.pop();
            if (id === selfId) continue;          // 走到 work 就停：上游不进 keep
            const n = app.graph.getNodeById(id);
            if (!n) continue;
            for (const inp of (n.inputs || [])) {
                if (inp.link == null) continue;
                if (c.isTextFrontPort && c.isTextFrontPort(n, inp)) continue;
                const lk = c.getLink(inp.link);
                if (!lk || lk.origin_id == null) continue;
                const oid = String(lk.origin_id);
                if (oid === selfId || keep.has(oid)) continue;
                keep.add(oid);
                stack.push(oid);
            }
        }
        return keep;
    }

    /**
     * work 下游、"在到终点的路上"的**其它**「图片批量加载」——它们只是"路过"，
     * 后段推送时必须临时切成**透传**（这一轮收到什么就吐什么）。
     *
     * 场景：`TXT → 图1 → 图2 → 图3`。图1 收齐后往后送时，图2 只是过路：
     * 不切透传的话，它一旦被自动收图填上卡片框，后端就改成吐
     * `cards[card_index]`（默认第 1 张）——从第 2 张起，图3 收到的永远是第 1 张。
     *
     * 注意：**被点的那个节点也照样切**。用户 2026-10-13 定"点哪个节点的按钮都一样"，
     * 所以 图2 / 图3 都只是"按钮长在哪儿"，不是分界点；分界点是 work（链首）。
     * 只有 work 自己例外 —— 它是这一段的主角，按卡片出图。
     */
    function passThroughNodes(work, targets) {
        const c = C();
        const out = [];
        const tset = new Set((targets || []).map((x) => String(x)));
        try {
            const keep = backKeep(work, targets);
            const selfId = String(work.id);
            for (const n of (c.downstreamNodes(work) || [])) {
                const id = String(n.id);
                if (id === selfId) continue;
                if (tset.has(id)) continue;      // 终点是"这一跳的收图点"，不是过路的
                if (String(n.type || n.comfyClass || "") !== c.NODE_IMAGE_BATCH) continue;
                if (!keep.has(id)) continue;
                out.push(n);
            }
        } catch (e) { /* 忽略 */ }
        return out;
    }

    // ⚠ 2026-10-14 起**不再需要** pathImageNodes()（"沿途节点一律切透传"那套）。
    //   它当初是为了"逐张档一次提交跑完整条链"服务的：沿途的「图片批量加载」
    //   必须切成 action="pass"（收图 + 原样吐），否则卡片框一非空就吐
    //   cards[card_index] 的老图。现在逐张档改成**逐级提交**（一跳一级，
    //   复用 runBackHops / passThroughNodes），沿途节点在每一跳里由
    //   passThroughNodes 负责切透传，终点则正常收图 —— 一次提交里已经没有
    //   "沿途多级"这回事了，所以这个函数删掉。

    /**
     * 「逐段处理」的后段 —— **逐级**（用户 2026-10-13 定稿）。
     *
     * `TXT → 生图 → 图1 → 一次放大 → 图2 → 二次放大 → 图3`：
     *   图1 收齐 N 张 → 一次放大 → **全部进 图2** → 图2 才把 N 张给到二次放大 → 全部进 图3。
     * **不是一次冲到底** —— 旧写法一跳就把整条链跑完，用户看到的就是"两步放大一起走"。
     *
     * 每一跳：
     *   · 终点 = 当前节点**下游最近**的那个「图片批量加载」；
     *     已经是最后一级了 → 终点 = runTargets(当前节点)，把剩下这段跑完；
     *   · 跳内仍然**逐张**（action=out_one + card_index=k）；
     *   · 静音 = 当前节点的上游里"这一跳用不到"的部分（backKeep）；
     *   · 一跳结束先把终点的收集结果拉回它的卡片框，下一跳才有得送。
     *
     * 「自动流转开」才会进来；「关」的话根本不会跑后段（收齐就停，
     *   要往下送用图片节点自己的「执行后端」，一跳一级）。
     */
    async function runBackHops(work, node, maxHops) {
        const c = C();
        let ok = true;
        let hops = 0;
        let cur = work;
        while (hops < (maxHops || 32)) {
            const src = cur;
            if (!src) break;
            const cards = c.getCards(src);
            if (!cards.length) break;
            // ★ 只送"这一轮新进来的那几张"：拿这一轮开始时的底账（beforeIds）比对，
            //   框里以前攒下的老图一律不送（用户 2026-10-13：全送会把旧图再放大一遍）。
            //   没有底账（极少见：跨了页面刷新）才退回"全送"。
            // ★ 自动流转选图规则：
            //   · 本节点有手动勾选的图片时 → 流转「本次新收到的图 (!pushed)」+「手动勾选的图 (selected)」；
            //   · 没有手动勾选时 → 只流转「本次新收到的图 (!pushed)」，绝不把未勾选的老图重复放大。
            let idxs = cards.map((x, i) => i).filter((i) => {
                const card = cards[i];
                return card && (!card.pushed || !!card.selected);
            });
            if (!idxs.length) break;                 // 这一轮没有可流转的图
            const next = c.nearestDownstreamImageBatch(src);
            const targets = next ? [String(next.id)] : downstreamOutputIds(src);
            const done = await runBackSegment(src, node, targets, idxs);
            if (!done) { ok = false; break; }
            hops++;
            if (!next) break;                        // 最后一级，跑完了
            // ★ 这一跳的终点是下一级收图点：它的「自动流转」要是关着，
            //   图到它这里就停（它收齐），不再往下一级走 —— 用户 2026-10-13：
            //   "自动流转是否打开决定图片到这个节点以后是否可以自动往下走"。
            // ★ 2026-11-11：不管下一级「自动流转」开不开，都要先把这一跳的图
            //   拉进它自己的卡片框。原来这句写在 autoFlowOn 判断**之后** ——
            //   下一级闸门一关就直接 break，图留在收集缓存里没人取，界面上
            //   就是「上游跑完了，下游节点还是空的」。
            try { await pullCollected(next); } catch (e) { /* 忽略 */ }
            if (!c.autoFlowOn(next)) break;
            if (!c.getCards(next).length) break;     // 下一级没收到图，没法再送
            cur = next;
        }
        return ok;
    }

    /**
     * 2026-11-19：链首若是「手动图源」（卡片框已有图、上游没接 IMAGE 的节点），
     * 它本身就是一段流水线的起点 —— 在它下游点「运行前端」应等价于在它自己
     * 点「执行后端」（把卡片里的图往下推），而不是回溯到它去"收图"。
     * 判据：图片批量节点 + 卡片框非空 + 「输入图片」口没连线。
     */
    function isManualSourceHead(node) {
        const c = C();
        try {
            if (!isImageBatchNode(node) || c.nodeOff(node)) return false;
            const cards = c.getCards(node) || [];
            if (!cards.length) return false;                       // 卡片框空 -> 不是图源
            const key = c.IMAGE_IN || "输入图片";
            const inp = (node.inputs || []).find((x) => x && x.name === key && x.link != null);
            if (inp) return false;                                 // 输入图片口接了上游 -> 是收图节点
            return true;
        } catch (e) { return false; }
    }

    /**
     * 从 node 往上游找：**第一个闸门节点**（离得近的优先）。
     *
     * 闸门 = 「自动流转 = 关」的图片节点，或「手动图源链首」（卡片已有图、
     * 输入图片口没连线的图片节点）。闸门就是一段流水线的**起点** ——
     * 在它下游任意节点上点「运行前端」，就只把它这一级往下游推一跳
     * （它的图 → 它的下一级收图点），**它之前的东西一律不跑**。
     * （用户 2026-10-13 定稿；2026-11-19 补手动图源链首，让"下游运行前端"
     *   与"链首执行后端"对称等价。）
     */
    function closedGateUpstream(node) {
        const c = C();
        try {
            const seen = new Set([String(node.id)]);
            let layer = [node];
            for (let g = 0; layer.length && g < 32; g++) {
                const nxt = [];
                for (const cur of layer) {
                    // 文本批量节点是整体边界：不穿透它的任何输入口（否则会顺着反推链摸到手动图源）
                    if (String(cur.type || cur.comfyClass || "") === c.NODE_TEXT_BATCH) continue;
                    for (const inp of (cur.inputs || [])) {
                        if (inp.link == null) continue;
                        if (c.isTextFrontPort && c.isTextFrontPort(cur, inp)) continue;
                        const lk = c.getLink(inp.link);
                        if (!lk || lk.origin_id == null) continue;
                        const id = String(lk.origin_id);
                        if (seen.has(id)) continue;
                        seen.add(id);
                        const p = app.graph.getNodeById(id);
                        if (!p) continue;
                        if (String(p.type || p.comfyClass || "") === c.NODE_IMAGE_BATCH
                            && !c.nodeOff(p) && (!c.autoFlowOn(p) || isManualSourceHead(p))) return p;
                        nxt.push(p);
                    }
                }
                layer = nxt;
            }
        } catch (e) { /* 忽略 */ }
        return null;
    }

    /**
     * 这个节点的卡片框里，是不是还有"没往下推过"的一批。
     * （推成功一次就记下当时的卡片指纹；之后框里加了新卡 → 指纹对不上 → 就是"有新的"。）
     */
    function hasUnpushedCards(work) {
        try {
            const cards = C().getCards(work) || [];
            return cards.some((x) => x && !x.pushed);     // 没打"已推送"标的 = 有新的
        } catch (e) { return false; }
    }

    // ==================================================================
    // 多方组统一运行（2026-11-20 用户规则）
    //
    // 1 文本 + K 个"素材图"节点 -> 一次生成 -> 收图节点。这类链上点任意
    // 批量节点的运行键（600 运行后端 / 599、603 执行后端 / 597 运行前端）
    // 效果必须一样：按 C.multiGroupFor 认组、C.pairRounds 定轮次，
    // 每轮各方按序取第 k 张，一张跑完整条链再跑下一张。
    //
    // 轮数 / 每轮取哪张只由 C.pairRounds 一处决定（规则与单测都在那儿）；
    // 这里只负责"把这个决定写进各节点的 card_index、提交、等结果、收图"。
    // 多素材结构但「图N」没填时的友好提示（每次按下只提示一次，避免刷屏）。
    // 只提示、不拦截、不改任何出图行为。
    // ★ 2026-11-20 V43：原来这两处直接写 window.TxtBuchiCommon.*（模块顶层），
    //   ComfyUI 并行加载扩展 JS，common.js 慢一拍时这里是 undefined → 抛错 →
    //   整个 image.js 提前终止、app.registerExtension 根本没执行 → 节点只剩
    //   原生 widgets（用户截图那个现象，且没有红色报错面板）。改成先存本地闭包，
    //   在扩展真正 setup 时再挂到公共模块上（见 registerShared()）。
    function hintPairNos(node, miss) {
        const c = C();
        const names = (miss || []).map((n) => "#" + n.id).join("、");
        c.toast(node, "这组有多个素材图节点（" + names + "），但「图N」都还是 0。\n"
            + "按数字定组：给它们底部分别填 1、2、3…，0 = 不参与。\n"
            + "填好后四个运行按钮效果一致（按序配对出图）。", "warn");
    }

    // ==================================================================
    // 挂到公共模块（跨文件共享）：text.js 的「运行后端」也用同一个入口。
    async function runMultiGroup(node, group) {
        const c = C();
        const busyNodes = group.nodes.filter(Boolean);
        if (busyNodes.some((n) => n.__tbBusy)) return true;
        const text = group.text;
        const mats = group.mats;
        const sink = group.sink;

        // 每一方的卡片按同一口径排序（勾选优先 + 配对键），和显示一致。
        const parties = [];
        // ★ cards 与 orig 必须来自**同一次** getCards：getCards 每次 JSON.parse
        //   都造新对象，分开取会导致下面 orig.indexOf(card) 失配。
        if (text) { const oc = c.getCards(text); parties.push({ node: text, cards: c.pairCards(oc), orig: oc }); }
        for (const m of mats) { const oc = c.getCards(m); parties.push({ node: m, cards: c.pairCards(oc), orig: oc }); }
        const plan = c.pairRounds(parties.map((p) => p.cards));
        if (!plan.n) {
            c.toast(node, "这一组的卡片还没齐：文本和各图片节点都要有卡片才能配对出图。", "warn");
            return true;                       // 已接管（只是没卡可跑），别再走旧逻辑
        }

        // 提交前先记下各节点要还原的字段。
        const saved = [];
        const keep = (n) => {
            if (!n || saved.some((s) => s.node === n)) return;
            saved.push({
                node: n,
                action: c.getVal(n, "action", "out"),
                collect: c.getVal(n, "collect", false),
                auto_collect: c.getVal(n, "auto_collect", true),
                card_index: c.getVal(n, "card_index", 0),
            });
        };
        busyNodes.forEach(keep);

        for (const n of busyNodes) setBusy(n, true);
        c.consumeStop();
        let done = 0, failed = 0;
        try {
            // 收图节点：清掉服务端收集缓存，进收集模式，只收不吐。
            try {
                const fps = c.getCards(sink).map((x) => String((x && x.fp) || "")).filter(Boolean);
                await c.postJSON("/txt_buchi/seen/reset", { node: String(sink.id), fps: fps });
                await c.postJSON("/txt_buchi/cards/clear", { node: String(sink.id) });
            } catch (e) { /* 老后端没这些接口就算了 */ }
            c.setVal(sink, "collect", true);
            c.setVal(sink, "auto_collect", true);
            c.setVal(sink, "action", "out");

            // 素材图节点必须退出收集模式（collect=true 只收不吐，10-16 铁律）。
            for (const m of mats) {
                c.setVal(m, "collect", false);
                c.setVal(m, "auto_collect", false);
                c.setVal(m, "action", "out_one");   // 逐张：每轮只吐 card_index 这一张
            }
            if (text) c.setVal(text, "action", "out_one");

            for (let k = 0; k < plan.n; k++) {
                if (c.isStopped()) break;
                // 各方按 seq[k] 取自己这一轮的下标。
                // ★ 2026-11-20 修复「勾选第2张却出第1张」：plan.seq 的下标是
                //   **勾选/排序后** cards 里的位置，但后端 out_one 是按
                //   **原始 cards_json** 取 cards[card_index] 那一张。
                //   只勾第 2 张时勾选列表里它是 idx=0，直接写 0 后端就吐第 1 张。
                //   必须像单节点路径那样用对象引用 map 回原始下标（见 3766 行）。
                parties.forEach((p, i) => {
                    const idx = plan.seq[k][i];
                    const card = p.cards[idx];
                    if (card == null) return;
                    const realIdx = (p.orig || []).indexOf(card);
                    c.setVal(p.node, "card_index", realIdx >= 0 ? realIdx : idx);
                });
                const parts = parties.map((p, i) => {
                    const idx = plan.seq[k][i];
                    const card = p.cards[idx];
                    return (p.node === text ? "文" : "图") + "#" + ((card && card.index != null)
                        ? (Number(card.index) + 1) : (idx + 1));
                });
                setStatus(node, "多方配对：" + (k + 1) + "/" + plan.n + " （" + parts.join(" + ") + "）");

                const res = await c.submit(sink, [String(sink.id)], []);
                const pid = res && res.prompt_id;
                if (!pid) {
                    c.toast(node, "第 " + (k + 1) + " 轮提交失败："
                        + ((res && res.error && res.error.message) || "后端没接受任务"), "err");
                    failed++; break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (!c.isStopped()) c.toast(node, "第 " + (k + 1) + " 轮等待超时。", "warn");
                    failed++; break;
                }
                if (rec && rec.status && rec.status.status_str === "error") {
                    c.toast(node, "第 " + (k + 1) + " 轮执行出错，已停下。详见控制台。", "err");
                    failed++; break;
                }
                // 每轮一到就把新图收进收图节点，立刻显示。
                try { await pullCollected(sink); } catch (e) { /* 最后统一再拉 */ }
                done++;
            }
            try { await pullCollected(sink); } catch (e) { /* 忽略 */ }
        } catch (e) {
            c.toast(node, "多方运行失败：" + ((e && e.message) || e), "err");
            failed++;
        } finally {
            // 还原所有字段（collect 残留会毁掉下一次普通运行，必须还）。
            for (const s of saved) {
                try {
                    c.setVal(s.node, "action", s.action);
                    c.setVal(s.node, "collect", s.collect === true);
                    c.setVal(s.node, "auto_collect", s.auto_collect !== false);
                    c.setVal(s.node, "card_index", s.card_index);
                } catch (e) { /* 忽略 */ }
            }
            for (const n of busyNodes) { setBusy(n, false); refreshStatus(n); }
            if (c.consumeStop()) c.toast(node, "已停止。完成 " + done + " 轮。", "warn");
            else if (!failed && done > 0) c.toast(node, "完成：" + done + " 张。", "ok");
        }
        return true;                           // 已接管
    }

    /**
     * 2026-11-20 V43：把本文件跨节点共享的两个入口挂到公共模块上。
     * 必须在扩展 setup()（common.js 保证已加载）里调用；不能在模块顶层写，
     * 否则并行加载时 common 还没挂好就抛错、整份扩展注册不上。
     * text.js 的「运行后端」要用 runMultiGroup，这里晚挂不影响（点击时早已 setup 完）。
     */
    function registerShared() {
        const c = window.TxtBuchiCommon;
        if (!c) return false;
        try {
            c.hintPairNos = hintPairNos;
            c.runMultiGroup = runMultiGroup;
            return true;
        } catch (e) { return false; }
    }

    /**
     * 2026-11-20 V48：把「第 k 轮」换算成某个配对节点**真实卡片下标**。
     *
     * 原来这两处（运行前端 3735 行、执行后端 4186 行）直接写 `card_index = k`，
     * 等于**绕过了勾选**：k 是「这一轮排到第几条」的序号，却被当成原始 cards_json
     * 的下标用。于是出现——服装只勾了 1 张（汉服），文本排了 4 条 → 第 2/3/4 轮
     * 依次取原始第 2/3/4 张（PTY / SXY-0148 / SXY-0139，都是没勾的），
     * 出图当然"不是我用选的那件生成的"（用户 2026-11-20 报的现象）。
     *
     * 现在统一口径：先在**勾选后**的列表（pairCards：勾选优先 + 配对排序）里取第 k 张，
     * 不够就循环复用（勾 1 张 × 跑 4 轮 = 4 轮都用这一张），再用对象引用反查它在
     * 原始数组里的位置 —— 因为后端 `out_one` 是按原始 cards_json 取 cards[card_index]。
     */
    function peerCardIndex(p, k) {
        const c = C();
        const orig = c.getCards(p);            // 只能用同一次结果做 indexOf，getCards 每次都新建对象
        if (!orig.length) return 0;
        const sel = c.pairCards(orig);
        if (!sel.length) return (k >= 0 && k < orig.length) ? k : 0;
        const m = sel.length;
        const card = sel[((k % m) + m) % m];
        const i = orig.indexOf(card);
        return i >= 0 ? i : 0;
    }

    /** 「运行前端」：跑到**被点的这个节点**为止。 */
    async function onRunFront(node) {
        const c = C();
        if (node.__tbBusy) return;
        // ★ 多方组（1文本 + K素材图 -> 一次生成 -> 收图）：四个按钮统一走这里。
        try {
            const group = c.multiGroupFor(node);
            if (group && await runMultiGroup(node, group)) return;
            // 多素材结构但图N没填 -> 提醒（只提示，不改行为）
            const miss = c.multiGroupMissingNos ? c.multiGroupMissingNos(node) : [];
            if (miss.length) hintPairNos(node, miss);
        } catch (e) { /* 认不出来就走原来的逻辑 */ }
        // ★ 上游有"闸门关"的图片节点 → 以它为起点，只推一跳：
        //   它的图 → 它的下一级收图点。它之前的东西（生图前段）一律不跑。
        //   （用户 2026-10-13："207 的闸门关着时，不管 208 阀门开还是关，
        //     点 218 的运行前端，只运行 207 里图片进入放大后，收入到 208"。）
        const gate = closedGateUpstream(node);
        if (gate && gate !== node) {
            if (gate.__tbBusy) return;
            // ★★ 2026-11-30 用户定：下游节点的「运行前端」= 上游闸门的「执行后端」——
            //   同一个作用，每次点击都强制重推一跳，不再因为"已经是最新的一批"拒绝执行。
            //   下游已经有图时再点，也要允许重新生成一张。
            //   做法：无条件清掉起点卡片的「已推送」标记，runBackHops 才会重新送这批。
            //   注：固定 seed 时重跑出的图内容一样，按内容指纹去重后仍是那一张；
            //       改了 seed / 提示词后重跑，新图会正常收进来（这才是"重新生成一张"）。
            try {
                const all = c.getCards(gate) || [];
                let changed = false;
                for (const x of all) { if (x && x.pushed) { x.pushed = false; changed = true; } }
                if (changed) c.setCards(gate, all);
            } catch (e) { /* 忽略 */ }
            // ★ 2026-11-30：强制重生成模式（一次性）。终点节点打标记：
            //   ① alignSeenForTargets 把它的后端去重底账清空（否则同像素图被判重复）；
            //   ② pullCollected 允许同指纹再收一张（否则界面上还是只有老那张）。
            //   finally 里清掉，只影响这一次点击，不动其它流程。
            try { node.__tbForceRepush = true; } catch (e) { /* 忽略 */ }
            PIPELINE_ACTIVE++;                 // 挂起全局自动收图（闸门分支也一样）
            setBusy(gate, true);
            if (gate !== node) setBusy(node, true);
            let okB = true;
            try {
                okB = await runBackHops(gate, node, 1);   // 只推一跳
                let shown = null;
                if (gate !== node) { try { shown = await pullCollected(node); } catch (e) { /* 忽略 */ } }
                const n = c.getCards(gate).length;
                if (c.consumeStop()) c.toast(node, "已停止。", "warn");
                else if (!okB) c.toast(node, "没送完，上面的提示里写了原因。", "warn");
                else c.toast(node, "已把「" + gate.id + "」的 " + n
                    + " 张往下送了一级"
                    + (shown && shown.add ? "，「" + node.id + "」收到 " + shown.add + " 张" : ""), "ok");
            } catch (e) {
                c.toast(node, "运行失败：" + (e?.message || e), "err");
            } finally {
                PIPELINE_ACTIVE = Math.max(0, PIPELINE_ACTIVE - 1);
                try { node.__tbForceRepush = false; } catch (e) { /* 忽略 */ }
                try { c.setVal(gate, "collect", false); } catch (err) { /* 忽略 */ }
                setBusy(gate, false); refreshStatus(gate);
                if (gate !== node) { setBusy(node, false); refreshStatus(node); }
            }
            return;
        }
        const work = flowOwner(node);          // 真正收图 + 提供节奏的那个节点
        if (work.__tbBusy) return;
        await runPipeline(work, node);
    }

    /**
     * 一条"前段 + 后段"的流水线。**「运行前端」和文本节点的「运行后端」共用它。**
     *
     * 用户 2026-10-13 定的口径（两个按钮等价）：
     *   · 点的是**收图节点本身**（206）→ 只跑到 206：一张一张收进来就停，
     *     不管逐张/逐段、不管自动流转开不开，后端一律不跑。
     *   · 点的是 206 **下游**的节点（207）/ 文本节点的「运行后端」→ 要看 206 的设置：
     *       - 逐张（无论自动流转）：每一轮都把"前段 + 后段"连着走完（一条走完再下一条）
     *       - 逐段 + 自动流转开：先逐条收进 206，收齐后逐张送后段
     *       - 逐段 + 自动流转关：逐条收进 206 就停；206 里**有图**时再点一次才推后段
     *         （这次不重收，且前端不跑）
     *
     * @param {object} work 真正收图 / 提供节奏的「图片批量加载」节点。
     * @param {object} node 用户实际点的那个节点（图片节点或文本节点）。
     */
    /**
     * 忙碌闸门 + **防漏**外壳。
     *
     * 关键：忙标志必须在 finally 里放开。2026-10-13 排查"运行后端点了没反应"时发现，
     * 只要准备阶段抛一次异常，`__tbBusy` 就会永远卡在 true —— 之后每次点都是
     * 静默 return，按钮看起来就"坏了"（只能刷新页面）。
     */
    async function runPipeline(work, node) {
        const c = C();
        if (!work) return;
        if (work.__tbBusy || (node && node !== work && node.__tbBusy)) return;
        // 2026-11-11「按运行起点放行 Skill总监」：只在临近节点的运行里
        // 临时置 allow_front（上游 A 的运行后端 / 链首图片节点的运行前端）。
        // B 自己的运行后端、更下游节点（如 322）的运行前端都不置，靠后端
        // lazy 整条跳过上游加工链，避免 Skill总监 被重复调用。
        const nearNodes = c.nearFrontNodes ? (c.nearFrontNodes(work, node) || []) : [];
        PIPELINE_ACTIVE++;                 // ★ 流水线期间挂起全局自动收图
        setBusy(work, true);
        if (work !== node) setBusy(node, true);
        try {
            if (typeof window.__H3_RUN_PER_MODEL__ === "function") {
                await window.__H3_RUN_PER_MODEL__(async () => {
                    if (c.isStopped()) return;
                    await runPipelineBody(work, node);
                });
            } else {
                await runPipelineBody(work, node);
            }
        } catch (e) {
            try { c.toast(node || work, "运行失败：" + (e?.message || e), "err"); } catch (e2) { /* 忽略 */ }
        } finally {
            if (c.clearNearFront) c.clearNearFront(nearNodes);  // 还原放行标记
            PIPELINE_ACTIVE = Math.max(0, PIPELINE_ACTIVE - 1);
            try { c.setVal(work, "collect", false); } catch (e) { /* 忽略 */ }
            setBusy(work, false);
            refreshStatus(work);
            if (work !== node) {
                setBusy(node, false);
                refreshStatus(node);
            }
        }
    }

    /**
     * 「运行前端」提交快照兜底（2026-11-10 修「点了运行前端，图收不进卡片框」）。
     *
     * 三件在旧版里会出岔子的事，全部只在**这次提交的 prompt 快照**上补，
     * 画布上的控件值和连线一个都不动：
     *   ① `collect` 是隐藏控件，某些前端版本 graphToPrompt() 会把它整个漏掉
     *      -> 后端收不到收集模式，IS_CHANGED 也看不到变化 -> 节点被 ComfyUI
     *      执行缓存跳过，收集缓存里一张图都没有，前端只会弹"没收到图片"。
     *   ② 上面的 C.submit 会"清理引用"（摘掉指向不在快照里 / 被静音节点的线），
     *      有可能把本节点的「输入图片」一起摘了 -> image_in=None，后端无从收图。
     *   ③ cards_json 尾部加 1~8 个空格：JSON 解析照旧，但输入哈希每次都不同，
     *      保证本节点这次真跑一遍（不然上游出图了、本节点却被缓存复用）。
     */
    function frontFix(node, ins, out) {
        const c = C();
        ins.collect = true;
        ins.auto_collect = true;
        ins.action = "out";                 // 别是 pass / out_one，收集模式只认 collect
        const bump = ((node.__tbFrontBump = (node.__tbFrontBump || 0) + 1) % 8) + 1;
        const cj = (typeof ins.cards_json === "string" && ins.cards_json.trim())
            ? ins.cards_json.trim() : "[]";
        ins.cards_json = cj + " ".repeat(bump);

        const key = c.IMAGE_IN || "输入图片";
        const cur = ins[key];
        const linked = Array.isArray(cur) && cur.length === 2
            && !!(out[String(cur[0])] || out[cur[0]]);
        if (!linked) {
            let inp = null;
            try {
                inp = (node.inputs || []).find((x) => x && x.name === key && x.link != null);
            } catch (e) { /* 忽略 */ }
            let lk = null;
            try { lk = inp ? c.getLink(inp.link) : null; } catch (e) { /* 忽略 */ }
            const sid = (lk && lk.origin_id != null) ? String(lk.origin_id) : "";
            if (sid && (out[sid] || out[lk.origin_id])) {
                ins[key] = [sid, Number(lk.origin_slot || 0)];
            }
        }
        const now = ins[key];
        node.__tbFrontFixInfo = {
            imageLink: (Array.isArray(now) && now.length === 2) ? String(now[0]) : "",
        };
    }

    async function runPipelineBody(work, node) {
        const c = C();
        // 2026-11-11：开跑前记住卡片数。收图判定不能只看「这次拉到几张」——
        // 全局自动收图可能已经把缓存取空、并把图加进了同一个卡片框。
        let cardsBefore = 0;
        try { cardsBefore = c.getCards(work).length; } catch (e) { /* 忽略 */ }

        // ------------------------------------------------------------------
        // 按文本卡片出图，把产出的图收进 work 的卡片框。
        //
        // ⚠ 2026-10-12 用户要求（逐张执行）：点「多选 / 全选」出图时，
        //   **必须一张跑完全流程再跑下一张**，绝不能把 N 条一次性交给引擎
        //   （一次交 N 条 → 引擎把 N 份中间结果全留在缓存里 → 显存 / 内存一起爆）。
        // 做法：让给 work 供词的那个「文本批量处理」节点每轮只输出**第 card_index 条**
        //   （action = "out_one"），跑一次上游只出 1 张图；N 轮收齐再统一拉。
        // ------------------------------------------------------------------
        const tNode = pickTextBatchNode(work);
        try { c.ensurePairPorts(work); c.syncPairFields(work); } catch (e) { /* 忽略 */ }
        const savedAction = tNode ? c.getVal(tNode, "action", "out") : null;
        const savedIndex = tNode ? c.getVal(tNode, "card_index", 0) : null;
        const savedWorkIndex = c.getVal(work, "card_index", 0);

        // 要逐张跑的文本序号（严格按勾选 —— 和「运行后端」同口径）
        let idxs = [];
        if (tNode) {
            const tCards = c.getCards(tNode);
            idxs = c.pairCards(tCards).map((x) => tCards.indexOf(x)).filter((i) => i >= 0);
        }

        // ==================================================================
        // ★★ 增量补缺（2026-10-14 用户要求）
        //
        //   用户原话：「第一次点击运行前端，他出了10张图，然后我把206节点删除了
        //   两张图，我再点击运行前端，则应该只出我删掉的那两张图，而不是所有。」
        //
        //   做法：每张自动收进来的图都记住**它是哪条提示词跑出来的**（卡片上的
        //   `pno` = 文本卡片 id）。点「运行前端」时先看卡片框里已经有哪些 pno，
        //   **缺的那几条才跑** —— 有缺的时候这就是全部行为。
        //
        //   2026-10-30 用户改口（原话「我这里点击运行后端是想再生成一张图片，
        //   为啥啊不让我生成那」）：**一条都不缺时不许拦**。以前这时候直接弹
        //   "没有要补的" 然后 return，用户想给同一条提示词再要一张变体就完全没门。
        //   现在的规矩：
        //     · 有缺 -> 只补缺的（10-14 的规矩不变）
        //     · 一条都不缺 -> 用户就是**想再来一轮**，按勾选/全选原样全跑
        //       （同一句提示词会多出一张新图，这正是用户要的“再生成一张”）
        //     · 卡片框里一条带 pno 的图都没有（老工作流 / 手动添加 / 刚点过「清空」）
        //       -> 当作全新一轮，照旧全部跑一遍
        //
        //   ⚠ 顺带：跑之前要把后端那层"本进程收过的指纹"对齐到当前卡片框
        //     （`/txt_buchi/seen/reset`）—— 否则删掉的那张就算重跑出**一模一样**
        //     的图，也会被当"重复"跳过、补不回来。
        // ==================================================================
        const tCardsAll = tNode ? c.getCards(tNode) : [];
        const pnoOf = (i) => String((tCardsAll[i] || {}).id || "");
        const pnoOrder = new Map();                  // 文本卡片 id -> 在提示词里的下标
        tCardsAll.forEach((x, i) => { if (x && x.id) pnoOrder.set(String(x.id), i); });
        const workCards0 = c.getCards(work);
        const havePno = new Set();
        for (const x of workCards0) {
            const k = String((x && x.pno) || "");
            if (k) havePno.add(k);
        }
        const incremental = !!(tNode && havePno.size);
        if (incremental) {
            // 判定统一走 C.pickRunIdxs（规则与单测都在那儿）：
            //   有缺 -> 只补缺的；一条都不缺 -> 原样全跑（"再来一轮"）。
            idxs = c.pickRunIdxs(idxs, pnoOf, havePno);
        }

        // ★ 后段"只送新增"靠卡片上的 pushed 标记（随存档走，刷新不丢）：
        //   刚收进来的新卡没有标记 -> 会被送；以前送过的老图有标记 -> 跳过。

        // ★ 一条一条：整条流水线期间，给 work 供词的那个文本节点必须**只吐一条**。
        //
        //   后端里 `action = "out_one"` 会把 batch_pair 压成 False，落到
        //   "只输出 cards[card_index] 这一条"。**不压**的话（配对开着 + action=out
        //   或 out_all），它会把**全部卡片当一串**吐出去 —— 而文本节点的出口是
        //   `OUTPUT_IS_LIST`，引擎会按这串的长度把下游（K 采样器）**在同一个任务里
        //   连跑 N 次**，中间结果全留在缓存里：1000 张就是灾难。
        //   （用户 2026-10-13："不管我怎么点，必须是一张跑完跑下一张"。）
        //
        //   放在分支**之前**：兜底分支（定不下文本节点/卡片为空）也要压。
        if (tNode) {
            try {
                c.setVal(tNode, "action", "out_one");
                c.setVal(tNode, "card_index", idxs.length ? idxs[0] : 0);
            } catch (e) { /* 忽略 */ }
        }

        // ------------------------------------------------------------------
        // 「传递方式」两档（2026-10-13 定稿，2026-10-14 统一实现）：
        //   两档的**前段完全一样** —— 逐轮跑一条词，每条只收 1 张进 work（链首）。
        //   差别只在"什么时候往后段送"：
        //   · 逐张处理：**每收 1 张就立刻**逐级往下送（图1 走完整条链 → 才跑图2）。
        //   · 逐段处理（默认）：先把 N 张**全收进 work**，再统一从 work
        //             **一张一张**逐级往后段送（见 runBackSegment）。
        //
        //   ★「自动流转」= **每一级自己的闸门**，两档都生效：
        //     勾上（默认）= 图到这一级后继续往下一级走；
        //     不勾       = 图到这一级就停（收齐），不再往下走。
        //
        //   ★ 为什么逐张档也拆成"逐级提交"（2026-10-14 用户要求）：
        //     原来逐张档是"一次提交跑完整条链"，前端只能在**整条链跑完**才拿到图 ——
        //     用户："生图跑完就该在 206 显示，206→207 的放大跑完就该在 207 显示，
        //     而不是最后整个工作流全部跑完以后才显示。"
        //     ComfyUI 执行期间 event loop 被同步节点占着，提交中途根本拉不到图；
        //     只有"每一级一次提交"才能做到**每一级跑完立刻刷新它自己的卡片框**。
        // ------------------------------------------------------------------
        const selfVisit = (work === node);          // 点的就是收图节点本身
        // ★ 节奏（逐张 / 逐段 + 自动流转）读**被点的那个节点**自己那一排
        //   （用户 2026-10-13：不点「应用全部节点」时，每个节点按自己那一排跑）。
        //   文本节点自己没有这一排 ⇒ 借 work 的（也就是它下游那个图片节点的）。
        //   注意这跟"图收到哪儿"是两件事：收图节点永远是 work（链首）。
        const styleNode = isImageBatchNode(node) ? node : work;
        const perImage = (getMode(styleNode) === MODE_PER_IMAGE);
        const flowOn = getFlow(styleNode);
        // 前段的提交终点**永远是 work**（链首）：前段只管"把这一条词生出来、收进 work"。
        // 往下走是后段的事 —— 逐张档每轮走一次、逐段档收齐后统一走（都是 runBackHops，
        // 一跳一级，每一级跑完立刻把图拉回它的卡片框）。
        const targets = [String(work.id)];
        // 跑完前段要不要自动接着跑后段：
        // ★「自动流转」是**每一级自己的闸门** —— 图片流到这个节点，要不要继续往下，
        //   由**这个节点**自己的自动流转决定（用户 2026-10-13）。
        //   所以后段跑不跑，看 work（图片收进的那个节点）自己的闸门；
        //   往后每一级同理（见 runBackHops 里的逐级检查）。
        //   逐张 / 逐段（节奏）才是听被点的那个节点。
        const runBackAfter = (!selfVisit && !perImage && C().autoFlowOn(work));
        const tag = perImage ? "运行前端（逐张）" : "运行前端（逐段·前段）";

        // ==================================================================
        // ★★ 供词上游一律静音（2026-10-18 用户要求，直白的原话：
        //    「我点击运行后端，skill总监节点不生效啊，skill总监和文本批量加载
        //      这俩只允许在我点击拆分TXT的时候生效。」）
        //
        //   这条流水线是**按卡片出图**的：提示词已经在文本节点的卡片框里，
        //   接口1 / 接口2 那两条链（处理后文本、文本批量加载、Skill总监 / LLM）
        //   这一轮一点用都没有。可只要线还连着，引擎就会把它们当依赖重跑一遍
        //   —— 表现就是"点运行后端，Skill总监又跑了一次、文本又读了一遍"。
        //
        //   以前这里传的是 `null`（不静音），所以只有"兜底分支"和"点拆分TXT"
        //   会放它们跑；主路径漏了。现在改成：只要有卡片可跑（idxs 非空），
        //   就把这些节点静音。卡片为空时才不静音 —— 那种情况文本本来就
        //   只能从接口里拿。
        //
        //   ⚠ 静音清单由 C.frontMuteFor 算：它会**减掉出图链路自己必须留着
        //     的节点**（同一个 CLIP / 模型同时接给了 Skill总监 时，不会因为
        //     静音把 CLIP 一起摘掉 —— 那会退化成空条件、出一糊图）。
        // ==================================================================
        // 2026-11-11：临近节点放行时**不能静音**供词上游 —— 静音会把 Skill总监
        // 从提交快照里摘掉（C.submit 会清掉指向被静音节点的输入），那样
        // allow_front 再怎么置 True，接口1 也等于没连线，Skill总监 依然不跑。
        // 接口2（文本批量加载）由后端 lazy 兜底，不静音也不会被拖着跑。
        const near = c.isNearFront ? c.isNearFront(work, node) : false;
        const frontMute = (tNode && idxs.length && !near)
            ? (c.frontMuteFor(tNode, work) || [])
            : [];

        c.consumeStop();
        try {
            // ★ 增量补缺：先把后端"本进程收过的指纹"对齐到**当前卡片框**。
            //   不对齐的话，刚被删掉的那几张的指纹还留在后端，重跑出一样的图会被
            //   当"重复"跳过 —— 表现就是"删了两张，再点运行前端，这两张补不回来"。
            //   （拿不到接口就算了：老后端没重启时不该因此跑不动。）
            try {
                const fps = c.getCards(work).map((x) => String((x && x.fp) || "")).filter(Boolean);
                await c.postJSON("/txt_buchi/seen/reset",
                    { node: String(work.id), fps: fps });
            } catch (e) { /* 忽略 */ }

            // ★ 每次点「运行前端 / 运行后端」都**重新收图**（用户 2026-10-13：
            //    "第二次点运行后端就重新运行文生图工作流"—— 不要"第二次只推后段"）。
            //    要把已收的图往下送，用图片节点自己的「执行后端」（一跳一级）。
            // 从这里开始要重新收图：新收的卡没有 pushed 标记，后段自然只送它们。

            // ★ 两档都"重新收图"：链首进收集模式（前段只收、不往下吐）。
            //   逐张档也走这一条 —— 它的"往下走"改由 runBackHops 一级一级提交，
            //   不再靠"前段一次跑到底"（那样前端要等整条链跑完才看得到图）。
            //   兜底分支不受影响：那里不做清空（它还要靠卡片框里的图出图）。
            //   这是清**服务端的收集缓存**（`collect_take` 取过一次就空了，这里再
            //   兜一道），前端卡片框不动 —— 增量补缺靠卡片框里的 pno 判断。
            await c.postJSON("/txt_buchi/cards/clear", { node: String(work.id) });
            c.setVal(work, "collect", true);

            // ---------------- 逐张：每轮只让文本节点输出 1 条 ----------------
            if (tNode && idxs.length) {
                c.setVal(tNode, "action", "out_one");   // 逐轮：本次只输出 card_index 这一条
                let done = 0, failed = 0, backDone = false;
                // 逐张档每轮各自拉一次图（见循环末尾），所以最终的"收到几张"
                // 要把每轮的成果累加起来 —— 不然最后那次拉回来是空的，
                // 提示会变成"收到 0 张"，看着像没收到。
                let addTotal = 0, dupTotal = 0, gotTotal = 0;
                // 卡片框重画的节流时刻（逐段档每轮收图要靠它限流，见下）
                let lastPaint = 0;
                for (let k = 0; k < idxs.length; k++) {
                    if (c.isStopped()) break;
                    c.setVal(tNode, "card_index", idxs[k]);
                    // 同一组的图片节点（含本节点）：这一轮都走第 k 张 ——
                    // 多图组合（图1的人物 + 图2的衣服 + 图3的鞋子）靠这个对齐。
                    for (const p of c.pairPeers(tNode)) {
                        // V48：按「勾选后的第 k 张」换算真实下标，别再拿 k 硬当下标
                        c.setVal(p, "card_index", peerCardIndex(p, k));
                    }
                    // work 前段处于**收集模式**（collect=true）：后端走不到"按卡片输出"
                    // 那一段，所以这里只要推进它的 card_index（多图配对靠它对齐），
                    // 不用动它的 action —— 它这一轮只负责"把图收进来"。
                    try { c.setVal(work, "card_index", k); } catch (e) { /* 忽略 */ }
                    setStatus(node, tag + "：" + (k + 1) + "/" + idxs.length
                        + " （提示词 #" + (idxs[k] + 1) + "）");

                    const _tStart = Date.now();
                    const res = await c.submit(work, targets, frontMute, frontFix);
                    const pid = res?.prompt_id;
                    if (!pid) {
                        c.toast(node, "第 " + (k + 1) + " 张提交失败："
                            + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                        failed++;
                        break;
                    }
                    const rec = await c.waitFor(pid, 900000);
                    const _elapsedSec = Math.max(1, Math.round((Date.now() - _tStart) / 1000));
                    if (!rec) {
                        if (!c.isStopped()) c.toast(node, "第 " + (k + 1) + " 张等待超时。", "warn");
                        failed++;
                        break;
                    }
                    if (rec?.status?.status_str === "error") {
                        c.toast(node, "第 " + (k + 1) + " 张出错了，已停下。\n"
                            + "详见 ComfyUI 控制台（浏览器按 F12 也能看到）。", "err");
                        failed++;
                        break;
                    }
                    done++;
                    if (perImage) {
                        // ★★ 逐张档：这一张一到手就**立刻显示**，并**立刻**往下走一级一级。
                        //   ① 先把这一张拉回 work 的卡片框 —— 生图刚跑完，206 立刻就显示；
                        //   ② 再 runBackHops 逐级提交：它每一跳的终点跑完，内部会
                        //      pullCollected(下一级) 把图落进下一级的框 ——
                        //      于是"206→207 的放大跑完"就在 207 显示、"207→218 跑完"
                        //      就在 218 显示，而不是整条链跑完才一起冒出来。
                        //   （用户 2026-10-14 原话就是要求这个显示时机。）
                        try {
                            const rr = await pullCollected(work, {
                                pno: pnoOf(idxs[k]), orderMap: pnoOrder, elapsed: _elapsedSec,
                            });
                            addTotal += rr.add; dupTotal += rr.dup; gotTotal += rr.got;
                        } catch (e) { /* 忽略：最后还会再拉一次 */ }
                        // 闸门（自动流转）关着 → 这一张就停在 work，不往下走。
                        // 点的就是链首自己（206）→ 只收图，不往下走
                        // （和逐段档一个口径：点收图节点自己 = 只管收）。
                        if (!selfVisit && c.autoFlowOn(work) && !c.isStopped()) {
                            const okHops = await runBackHops(work, node);
                            if (okHops) backDone = true; else failed++;
                        }
                    } else {
                        // ★★ 逐段档：**每轮也把刚生出来的那张拉回卡片框** ——
                        //   用户 2026-10-14："我选择的逐段处理自动流转……10 段提示词全部
                        //   生成完之前，我无法在 206 看到已经生成的图片。"
                        //   逐段档的"往下送"仍然是**收齐 10 张之后再统一送**（这是它和
                        //   逐张档唯一的差别），但**收进来的图没必要憋着不显示**。
                        //   数据每次都拉（quiet = 不动界面），界面按 ~500ms 节流重画：
                        //   1000 张卡片每轮重画一次会把浏览器拖死。
                        try {
                            const rr = await pullCollected(work, {
                                quiet: true, pno: pnoOf(idxs[k]), orderMap: pnoOrder, elapsed: _elapsedSec,
                            });
                            addTotal += rr.add; dupTotal += rr.dup; gotTotal += rr.got;
                            const now = Date.now();
                            if (rr.add && now - lastPaint > 500) {
                                lastPaint = now;
                                refresh(work);
                            }
                        } catch (e) { /* 忽略：最后还会再拉一次 */ }
                    }
                }

                // 收图：每轮产出的图都累积在后端缓存里，这里一次拉回来。
                // 「逐段处理」时这一步还兼着"把前段成果落进卡片框"的活 ——
                // 后段那次提交要按卡片框里的**全部图**出图，所以必须先拉回来。
                // （逐张档每轮都拉过了，这里通常拿到 0 张；数量按累计值算。）
                // 这里如果还能拉到东西（某轮拉取中途抛过异常），序号只能按最后一轮算 ——
                // 不标序号的话那张卡下轮会被当"缺的"重跑一遍，标记一下更划算。
                const r = await pullCollected(work, idxs.length
                    ? { pno: pnoOf(idxs[idxs.length - 1]), orderMap: pnoOrder }
                    : null);
                const addAll = r.add + addTotal;
                const dupAll = r.dup + dupTotal;
                const gotAll = (r.got || 0) + gotTotal;
                // 逐段档的界面是 500ms 节流重画的：收尾补一次，保证最后几张也画出来。
                if (!perImage && done > 0) {
                    try { refresh(work); } catch (e) { /* 忽略 */ }
                }
                // ⚠ 这里必须看**累计**（gotAll），不能只看收尾那一次（r.got）：
                //   逐段档**每轮**都会 pullCollected 一次，把后端缓存拉空；收尾那次
                //   拉到的通常是 0 张 ⇒ 用 r.got 判断会让"自动流转开"永远不成立
                //   —— 表现就是"我选了自动流转，可图片到了 206 就不往下走了"
                //   （2026-10-14 给逐段档加"每轮也拉回卡片框"时引入的，2026-10-15 修）。
                if (runBackAfter && gotAll && done > 0 && !c.isStopped()) {
                    backDone = await runBackHops(work, node);   // 自动流转开：逐级送到底
                    if (!backDone) failed++;
                }
                // work 不是被点的那个节点时（点 207、活是 206 干的），
                // 把 work 下游产出的成品也收进被点的节点，用户才看得到结果。
                let shown = null;
                if (work !== node) {
                    try { shown = await pullCollected(node); } catch (e) { /* 忽略 */ }
                }
                const nodeAddAll = (shown && shown.add) || 0;
                // 2026-11-11 兜底：万一自动收图还是抢先取空了缓存，图其实已经被它
                // 收进卡片框 —— 卡片数确实涨了就算收到，别再误报「没收到图片」。
                let gained = 0;
                try { gained = Math.max(0, c.getCards(work).length - cardsBefore); }
                catch (e) { /* 忽略 */ }
                const gotEffective = gotAll || gained;
                const addEffective = addAll || gained;
                if (c.consumeStop()) {
                    c.toast(node, "已停止。前段完成 " + done + " 张"
                        + (addEffective ? "，收到 " + addEffective + " 张" : "") + "。", "warn");
                } else if (!gotEffective) {
                    c.toast(node, "前端跑完了，但没有收到图片。\n请把"
                        + (work === node ? "本节点" : "「" + work.id + "」")
                        + "左侧的「输入图片」口连到前面产出图片的节点上。"
                    + ((work.__tbFrontFixInfo && !work.__tbFrontFixInfo.imageLink)
                        ? "\n⚠ 本次提交里这个口确实没有连线（节点 #" + work.id + "）。" : ""), "warn");
                } else {
                    let msg = (work === node)
                        ? ("收到 " + addEffective + " 张图片")
                        : ("「" + work.id + "」收到 " + addEffective + " 张");
                    // 增量补缺：说清楚"这一轮只跑了缺的那几条"，免得用户以为漏跑了。
                    if (incremental) msg = "只补缺的 " + idxs.length + " 条：" + msg;
                    if (nodeAddAll) msg += "，成品进「" + node.id + "」" + nodeAddAll + " 张";
                    // 逐段 + 自动流转关：收齐就停，明确告诉用户"再点一次就往下送"
                    const holdOn = (!selfVisit && !perImage && !flowOn);
                    c.toast(node, msg
                        + (dupAll ? "（" + dupAll + " 张重复已跳过）" : "")
                        + (backDone ? "，后段已跑完" : "")
                        + (holdOn ? "。自动流转关着：再点一次就逐张往下送" : "")
                        + (failed ? "（有 " + failed + " 张失败）" : ""),
                        failed ? "warn" : "ok");
                }
                return;
            }

            // ---------------- 兜底：定不下文本节点 -> 一次提交 ----------------
            // 没有"可逐轮循环的东西"（找不到供词的文本节点）：逐张档、以及自动流转开
            // 又点在下游时，就一次把整条链跑一遍；否则只跑到 work（收图而不往下传）。
            // ⚠ 这里**不传静音**（第三个参数仍是 null）：能走到这里就说明
            //   卡片框里没有可用的词，文本只能从接口 1 / 接口 2 读进来 ——
            //   静音供词上游等于把词源掐了。这是"按卡片出图"之外唯一的例外。
            const fallbackAll = perImage || (runBackAfter && !selfVisit);
            setStatus(node, "正在跑运行前端工作流…");
            const _fbStart = Date.now();
            const res = await c.submit(work, fallbackAll ? forwardTargets(work, node) : [String(work.id)], null, frontFix);
            const pid = res?.prompt_id;
            if (!pid) {
                c.toast(node, "提交执行失败：" + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                return;
            }

            const rec = await c.waitFor(pid, 900000);
            const _fbElapsed = Math.max(1, Math.round((Date.now() - _fbStart) / 1000));
            if (!rec) {
                c.toast(node, c.isStopped() ? "已停止。" : "等待执行超时（15 分钟）。", "warn");
                c.consumeStop();
                return;
            }
            if (rec?.status?.status_str === "error") {
                c.toast(node, "前端工作流出错了，没有收到图片。\n详见 ComfyUI 控制台（浏览器按 F12 也能看到）。", "err");
                return;
            }

            const r = await pullCollected(work, { elapsed: _fbElapsed });
            if (work !== node) { try { await pullCollected(node, { elapsed: _fbElapsed }); } catch (e) { /* 忽略 */ } }
            let gained = 0;
            try { gained = Math.max(0, c.getCards(work).length - cardsBefore); }
            catch (e) { /* 忽略 */ }
            if (!r.got && !gained) {
                c.toast(node, "前端跑完了，但没有收到图片。\n请把"
                    + (work === node ? "本节点" : "「" + work.id + "」")
                    + "左侧的「输入图片」口连到前面产出图片的节点上。"
                    + ((work.__tbFrontFixInfo && !work.__tbFrontFixInfo.imageLink)
                        ? "\n⚠ 本次提交里这个口确实没有连线（节点 #" + work.id + "）。" : ""), "warn");
                return;
            }
            c.toast(node, "收到 " + (r.add || gained) + " 张图片"
                + (r.dup ? "（" + r.dup + " 张重复已跳过）" : ""), "ok");
        } catch (e) {
            c.toast(node, "运行前端失败：" + (e?.message || e), "err");
        } finally {
            if (tNode) {
                c.setVal(tNode, "action", savedAction || "out");      // 还原动作口径
                c.setVal(tNode, "card_index", savedIndex == null ? 0 : savedIndex);  // 逐轮循环改过它
            }
            // 后段那几轮把 work 的 action / card_index 临时改成了"单张输出"口径；
            // 这里还原动作、并按连线重新推导 batch_pair（syncPairFields）。
            try { c.setVal(work, "action", "out"); c.syncPairFields(work); } catch (e) { /* 忽略 */ }
            try { c.setVal(work, "card_index", savedWorkIndex == null ? 0 : savedWorkIndex); }
            catch (e) { /* 忽略 */ }
            // 逐张档临时切过"透传"的那些节点，逐个还原成原来的 action
            // （放在最后：work 也在里面，用它记下的原值覆盖上面那句兜底）。
            c.setVal(work, "collect", false);
            setBusy(work, false);
            refreshStatus(work);
            if (work !== node) {
                setBusy(node, false);
                refreshStatus(node);
            }
        }
    }

    // ------------------------------------------------------------------
    // 执行后端（只跑后段）：不配对时逐张跑；选好匹配方式时只提交一次、按配对跑完
    // ------------------------------------------------------------------
    /**
     * 找出"下游要跑到的终点"（提交时作为 partial_execution_targets）。
     * 优先官方输出节点（SaveImage / PreviewImage 这类 output_node）；
     * 找不到就把下游所有节点都交给后端去挑（后端只会把其中 OUTPUT_NODE 的当终点）；
     * 再没有就退回自己 —— 至少能逐张输出，绝不退化成"全量执行"被无关节点拖垮。
     */
    function downstreamOutputIds(node) {
        // 真正的算法搬到 common 的 C.runTargets 了（2026-10-13）——
        // 它会在**关掉「自动流转」的「图片批量加载」节点上停住**：
        // 那个节点就是终点，不再往它后面走（用户：「关闭就是只到这个节点」）。
        // 起点自己不参与判断，所以在图片节点上点「执行后端」永远能往下走。
        return C().runTargets(node);
    }

    /**
     * 「逐段处理」的第二段（2026-10-13 重做）。
     *
     * 前段已经按轮跑完、N 张图也都收进 work 的卡片框了（调用方负责先 pullCollected），
     * 这里**一张一张**把它们往下游送 —— 用户 2026-10-13 定的口径：
     *   「前段把 N 张全收到本节点 → 然后从本节点一张一张往后段送」。
     *
     * 每一轮：
     *   · work 的 action 切到 "out_one"、card_index = k —— 这次只输出第 k 张
     *     （后端见 out_one 会把 batch_pair 压成 False，所以不会一次全串下去）；
     *   · 提交终点 = work 的下游（downstreamOutputIds / C.runTargets）；
     *   · **把 work 的上游里"下游用不到"的部分静音** —— 否则
     *     partial_execution_targets 会把上游一起拉起来，N 轮等于把前段白跑 N 遍。
     *     下游自己要用的依赖（它自己的 VAE / 模型加载器之类）必须留着，
     *     不然提交会因为"引用了不存在的节点"被拒。
     *
     * work 后面没有真正的下游时**直接返回**：早先这里会照着 runTargets 给出的
     * ["自己"] 白跑一整遍（用户 2026-10-13 报的现象："明显多跑了一遍，很慢"）。
     *
     * @returns {Promise<boolean>} 后段是否跑成功。
     */
    async function runBackSegment(work, node, targets, idxs) {
        const c = C();
        const self = String(work.id);
        const list = (targets || downstreamOutputIds(work)).map((x) => String(x));
        if (!list.length || list.every((id) => id === self)) return true;

        const cards = c.getCards(work);
        if (!cards.length) return true;
        // 只送调用方点名的这几张（这一轮新进来的）；没点名才送全部
        const use = (idxs && idxs.length)
            ? idxs.filter((i) => i >= 0 && i < cards.length)
            : cards.map((x, i) => i);
        if (!use.length) return true;
        const n = use.length;

        // 2026-11-11：把终点收图节点的去重底账对齐到它当前的卡片框。
        // 只在开跑前调一次（循环里再调会把上一张刚记下的指纹抹掉）。
        try { await alignSeenForTargets(list); } catch (e) { /* 忽略 */ }

        // ★ 2026-11-30 强制重生成：后端还有一层 known_fps 来自终点节点自己的
        //   cards_json —— 不清的话同像素图照样被跳过。这里临时抹掉终点卡片的 fp，
        //   跑完整段在 finally 原样还原（卡片内容、顺序都不动）。
        const fpRestore = [];
        try {
            for (const id of list) {
                const t = app.graph.getNodeById(String(id));
                if (!t || !isImageBatchNode(t) || !t.__tbForceRepush) continue;
                const cs = c.getCards(t) || [];
                const saved = cs.map((x) => x && x.fp);
                let dirty = false;
                for (const x of cs) { if (x && x.fp) { x.fp = ""; dirty = true; } }
                if (dirty) { c.setCards(t, cs); fpRestore.push([t, cs, saved]); }
            }
        } catch (e) { /* 忽略 */ }

        // 静音清单：work 的上游里，"这次要跑的终点用不着"的那些。
        // 用 backKeep（走到 work 就停）—— 否则静音清单会算空，后段会把前段
        // （含 K 采样器）整个重跑一遍。
        let mute = [];
        try {
            const keep = backKeep(work, list);
            const isLoader = (x) => /Loader$/i.test(String((x && (x.type || x.comfyClass)) || ""));
            mute = (c.upstreamNodes(work) || []).filter((x) => !keep.has(String(x.id)) && !isLoader(x));
        } catch (e) { mute = []; }

        const savedAction = c.getVal(work, "action", "out");
        const savedIndex = c.getVal(work, "card_index", 0);
        const savedAuto = c.getVal(work, "auto_collect", true);
        const savedCollect = c.getVal(work, "collect", false);
        // 沿途"只是路过"的图片节点：临时切成透传（这一轮收到什么就吐什么）
        const savedPass = [];
        for (const n of passThroughNodes(work, list)) {
            try {
                savedPass.push([n, c.getVal(n, "action", "out")]);
                c.setVal(n, "action", "pass");
            } catch (e) { /* 忽略 */ }
        }
        // 后段循环里 work 必须**退出收集模式**（收着图就跑不到"按卡片输出"那条路），
        // 也不收图 —— 一收卡片框就越跑越多、序号还会漂。
        c.setVal(work, "collect", false);
        c.setVal(work, "auto_collect", false);
        c.setVal(work, "action", "out_one");

        let done = 0, failed = 0;
        try {
            for (let k = 0; k < n; k++) {
                if (c.isStopped()) break;
                c.setVal(work, "card_index", use[k]);
                setStatus(node, "运行前端（逐段·后段）：正把第 " + (k + 1) + "/" + n
                    + " 张往下游送…");
                const res = await c.submit(work, list, mute);
                const pid = res?.prompt_id;
                if (!pid) {
                    c.toast(work, "后段第 " + (k + 1) + " 张提交失败："
                        + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                    failed++;
                    break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (!c.isStopped()) c.toast(work, "后段第 " + (k + 1) + " 张等待超时。", "warn");
                    failed++;
                    break;
                }
                if (rec?.status?.status_str === "error") {
                    c.toast(work, "后段第 " + (k + 1) + " 张出错了，已停下。\n"
                        + "详见 ComfyUI 控制台（浏览器按 F12 也能看到）。", "err");
                    failed++;
                    break;
                }
                done++;
            }
        } catch (e) {
            c.toast(work, "后段中断：" + (e?.message || e), "err");
            failed++;
        } finally {
            // 还原强制重生成时临时抹掉的 fp（先还原，再让调用方 pullCollected）
            for (const [t, cs, saved] of fpRestore) {
                try {
                    cs.forEach((x, i) => { if (x) x.fp = saved[i]; });
                    c.setCards(t, cs);
                } catch (e) { /* 忽略 */ }
            }
            for (const [n, a] of savedPass) {
                try { c.setVal(n, "action", a || "out"); } catch (e) { /* 忽略 */ }
            }
            c.setVal(work, "collect", savedCollect === true);
            c.setVal(work, "auto_collect", savedAuto !== false);
            c.setVal(work, "action", savedAction || "out");
            c.setVal(work, "card_index", savedIndex == null ? 0 : savedIndex);
        }
        // 记下"这批图已经推过了"：下次在同一批图上再点，就不会又推一遍
        // （「逐段 + 自动流转关」靠它区分"第一次收 / 第二次推 / 第三次重新收"）。
        if (failed === 0 && done === n) {
            // ★ 给送出去的卡打上「已推送」标记（存在卡片上，随工作流存档走 ——
            //   刷新页面也不会丢，"已经是最新的一批就不跑"靠它）
            try {
                for (const i of use) { if (cards[i]) cards[i].pushed = true; }
                c.setCards(work, cards);
            } catch (e) { /* 忽略 */ }
        }
        return failed === 0 && done > 0;
    }

    async function onRunBack(node) {
        const c = C();
        if (node.__tbBusy) return;
        // ★ 多方组：599 人物图 / 603 服装图这种"素材节点"的执行后端，
        //   也走统一的多方配对（否则 599 只按自己 1 张卡跑，四个按钮就不一致）。
        try {
            const group = c.multiGroupFor(node);
            if (group && await runMultiGroup(node, group)) return;
            const miss = c.multiGroupMissingNos ? c.multiGroupMissingNos(node) : [];
            if (miss.length) hintPairNos(node, miss);
        } catch (e) { /* 认不出来就走原来的逻辑 */ }

        const cards = c.getCards(node);
        if (!cards.length) {
            c.toast(node, "卡片框是空的。先点「运行前端」收图，或「添加图片文件」。", "warn");
            return;
        }

        // 先把「连线 -> 字段」同步一遍：配对关系现在完全由连线决定，
        // 保证后端拿到的 pair_node_id / batch_pair 和界面看到的一致。
        try { c.ensurePairPorts(node); c.syncPairFields(node); } catch (e) { /* 忽略 */ }

        // 没配对时**不再弹提醒条**：状态行本身已经写了「未配对：把…接到…」
        // （用户 2026-10-13 要求：别随便加莫名其妙的提醒）。不配对照样能跑。
        const info = c.pairInfo(node, c.NODE_TEXT_BATCH);

        // ------------------------------------------------------------------
        // 逐张跑：只跑打勾的；一张没勾就不跑（只有 1 张时例外，默认选中）。
        //
        // ⚠ 2026-10-12 用户要求（关键）：**必须一张跑完全流程再跑下一张**，
        //   绝不能把 N 张一次性交给引擎 —— 一次交 N 张时引擎会把 N 份中间结果
        //   全留在缓存里，显存 / 内存会跟着张数线性涨。
        //   ⇒ 所以配对模式也走这条逐张路径（原来它走"只提交一次、引擎按序号
        //     自动跑 N 次"的 runPairedOnce，已按用户要求删除）。
        //   配对的文本节点若也在这次执行里，每轮同步推进它的 card_index（图i ↔ 文i）。
        // ------------------------------------------------------------------
        const other = info.other;
        const idxs = c.pairCards(cards).map((x) => cards.indexOf(x)).filter((i) => i >= 0);
        if (!idxs.length) {
            c.toast(node, "没有可执行的图片。", "warn");
            return;
        }
        // 配对的文本节点：按同一套口径取序号（有就同步，没有就算了）
        let otherIdxs = [];
        if (other) {
            const oCards = c.getCards(other);
            otherIdxs = c.pairCards(oCards).map((x) => oCards.indexOf(x)).filter((i) => i >= 0);
        }
        const n = otherIdxs.length ? Math.min(idxs.length, otherIdxs.length) : idxs.length;

        // 「执行后端」也是**一跳一级**：送到下游最近的那个「图片批量加载」为止；
        // 它就是最后一级了才把剩下这段跑完（用户 2026-10-13：一级收齐再送下一级）。
        const next = c.nearestDownstreamImageBatch(node);
        const targets = next ? [String(next.id)] : downstreamOutputIds(node);
        const nextCardsBefore = (next && isImageBatchNode(next))
            ? (c.getCards(next) || []).length : 0;
        // ★ 2026-11-30 用户定：执行后端 == 下游运行前端，都要能"再点击就再生成一张"。
        //   终点打一次性强制标记：清后端去重底账 + 允许同指纹再收一张；finally 清掉。
        try { if (next && isImageBatchNode(next)) next.__tbForceRepush = true; } catch (e) { /* 忽略 */ }
        // 2026-11-11：终点收图节点的去重底账先对齐到它现在的卡片框，
        // 否则上一轮收过的同一批图这轮全被后端判成"重复"，一张都不落盘。
        try { await alignSeenForTargets(targets); } catch (e) { /* 忽略 */ }
        // 静音上游生成链：用 backKeep（走到本节点就停）—— 既不会误伤"下游自己要用的
        // 加载器"，也不会像旧写法那样把"配对的那个文本节点"留在外面白跑一遍。
        let mute = [];
        try {
            const keep = backKeep(node, targets);
            const isLoader = (x) => /Loader$/i.test(String((x && (x.type || x.comfyClass)) || ""));
            mute = c.upstreamNodes(node).filter((x) => !keep.has(String(x.id)) && !isLoader(x));
        } catch (e) { mute = []; }

        // 逐张跑的时候**不收图**：每提交一张就跑一次本节点，这时上游那条链也在跑，
        // 收下去会让卡片框越跑越多、后面几张的序号还会跟着漂。跑完还原。
        const savedAuto = c.getVal(node, "auto_collect", true);
        c.setVal(node, "auto_collect", false);

        // ★ 光关 auto_collect 不够 —— 还必须退出「收集模式」。
        //   后端见 collect=true 会**只走"把上游的图收下来"那一段**、
        //   根本走不到"按卡片输出"（node_image_batch.py:551）；
        //   而这条路上游被静音（mute），收集模式收不到任何图 ->
        //   每张都 0.5 秒空转、一张都送不出去，最后还照样弹"完成：N 张"。
        //   （用户 2026-10-16 报的正是这个："点执行后端，转一圈说完成了，
        //     下游 207 一张图都没有"。/history 里 206 的 collect 全程 True。）
        //   runBackSegment 一直有这句（见上面的后段循环），这里原来漏了。跑完还原。
        const savedCollect = c.getVal(node, "collect", false);
        c.setVal(node, "collect", false);

        // 这条路也要切透传：多级串联时（TXT → 图1 → 图2 → 图3），
        // 从 图1 点「执行后端」往下推，图2 只是路过 —— 不切 pass 它会把第 1 张
        // 重复吐给 图3（自动收图一旦填满它的卡片框就会这样）。
        const savedPass = [];
        for (const n of passThroughNodes(node, targets)) {
            try {
                savedPass.push([n, c.getVal(n, "action", "out")]);
                c.setVal(n, "action", "pass");
            } catch (e) { /* 忽略 */ }
        }

        c.consumeStop();
        setBusy(node, true);
        let done = 0, failed = 0;
        c.setVal(node, "action", "out_one");   // 逐张：本次只输出 card_index 这一张
        try {
            for (let k = 0; k < n; k++) {
                if (c.isStopped()) break;
                c.setVal(node, "card_index", idxs[k]);
                if (otherIdxs.length) c.setVal(other, "card_index", otherIdxs[k]);
                // 同一组里的**其它**图片节点：这一轮也走第 k 张 ——
                // 多图组合（图1的人物 + 图2的衣服 + 图3的鞋子）就是靠这个对齐的。
                if (other) {
                    for (const p of c.pairPeers(other)) {
                        if (p === node) continue;
                        // V48：同上，勾选后的第 k 张 → 真实下标
                        c.setVal(p, "card_index", peerCardIndex(p, k));
                    }
                }
                setStatus(node, "运行后端：" + (k + 1) + "/" + n
                    + " （卡片 #" + (idxs[k] + 1)
                    + (otherIdxs.length ? " ↔ 文字 #" + (otherIdxs[k] + 1) : "") + "）");

                const res = await c.submit(node, targets, mute);
                const pid = res?.prompt_id;
                if (!pid) {
                    c.toast(node, "第 " + (k + 1) + " 张提交失败："
                        + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                    failed++;
                    break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (c.isStopped()) break;
                    c.toast(node, "第 " + (k + 1) + " 张等待超时。", "warn");
                    failed++;
                    break;
                }
                if (rec?.status?.status_str === "error") {
                    c.toast(node, "第 " + (k + 1) + " 张执行出错，已停下。\n详见 ComfyUI 控制台。", "err");
                    failed++;
                    break;
                }
                done++;
            }
        } catch (e) {
            c.toast(node, "执行中断：" + (e?.message || e), "err");
        } finally {
            for (const [p, a] of savedPass) {
                try { c.setVal(p, "action", a || "out"); } catch (e) { /* 忽略 */ }
            }
            c.setVal(node, "auto_collect", savedAuto !== false);
            c.setVal(node, "collect", savedCollect === true);   // 还原：爬出"收集模式"
            c.setVal(node, "action", "out");   // 还原：逐张循环临时把它改成了 out_one
            setBusy(node, false);
            refreshStatus(node);
            if (c.consumeStop()) {
                c.toast(node, "已停止。已完成 " + done + " 张。", "warn");
            } else if (failed === 0 && done > 0) {
                // ★ 2026-11-11：先把这一跳终点收到的图**显式拉回**它的卡片框。
                //   原来只靠 execution_success 的全局 autoPullAllNodes —— 那个事件
                //   可能晚到，也可能被流水线闸门挂起，结果是「跑完了但下游是空的」。
                //   这里用「卡片数有没有涨」判送达（缓存可能已被自动收图取走）。
                let delivered = true;
                if (next && isImageBatchNode(next)) {
                    try { await pullCollected(next); } catch (e) { /* 忽略 */ }
                    // 全局自动收图可能和这里并发，给它几拍把卡片写回的时间。
                    for (let t = 0; t < 3; t++) {
                        try { delivered = (c.getCards(next) || []).length > nextCardsBefore; }
                        catch (e) { delivered = true; }
                        if (delivered) break;
                        await c.sleep(250);
                    }
                }
                if (delivered) {
                    // 手动点「执行后端」推完了，也算"这批推过" —— 免得接着点
                    // 文本节点的「运行后端」时又把这批整批推一遍。
                    try {
                        const all = c.getCards(node) || [];
                        for (const x of all) { if (x && x.selected) x.pushed = true; }
                        c.setCards(node, all);
                    } catch (e) { /* 忽略 */ }
                    c.toast(node, "完成：" + done + " 张。", "ok");
                } else {
                    // 没送到就**不打**「已推送」标记：接着点下游「运行前端」能重推。
                    c.toast(node, "完成：" + done + " 张，但「" + next.id
                        + "」没收到图（没标记为已推送，可以直接重跑这一跳）。", "warn");
                }
            }
            // ★ 2026-11-30：强制重生成标记在 pullCollected 之后才清（上面要用到它放行同指纹）。
            try { if (next && isImageBatchNode(next)) next.__tbForceRepush = false; } catch (e) { /* 忽略 */ }
        }
    }

    async function onStop(node) {
        const c = C();
        if (!node.__tbBusy) {
            c.toast(node, "当前没有在跑的任务。", "info");
            return;
        }
        c.requestStop();
        setStatus(node, "正在中断…");
        await c.interruptAndClear();
        c.toast(node, "已请求停止。", "warn");
    }

    /**
     * 清空：**点了就清**（用户 2026-10-09 要求）——
     * 不弹确认框、也不弹"已清空"提示。清完状态栏的"共 N 张"自己会变成 0，这就是反馈。
     * 和「文本批量处理」的「清空全部」保持同一手感。
     */
    async function onClear(node) {
        const c = C();
        if (!c.getCards(node).length) return;       // 本来就是空的：当没点，静默返回
        c.setCards(node, []);
        // 卡片清光了 -> 配对计划也得跟着清（syncPlan 算出来是空就写空）。
        // 留着旧计划的话，后端每次都会打印"配对计划里的卡片一张都对不上了"，
        // 白跑一趟才回退。
        syncPlan(node);
        refresh(node);
    }

    // ------------------------------------------------------------------
    // 注册（V43：包一层，app 晚到时等它出现再调，绝不再整份 return）
    // ------------------------------------------------------------------
    function installExtension() {
        if (!app) return false;
        app.registerExtension({
        name: "TxtBuchi.ImageBatch",

        /**
         * 启动兜底（2026-11-20）：如果某个节点错过了 onNodeCreated / onConfigure
         * （扩展加载顺序、节点先建后注册、前端重绘等），它会永远停在"只剩原生
         * widgets、没有按钮和卡片"的样子。这里在 setup 后扫几遍图，把没建界面的
         * 节点补上；已经建好的会被 buildPanel 的 __tbBuilt 直接跳过，不会叠加。
         */
        async setup() {
            // ★ V43：扩展 setup 时 common.js 已加载，先把本文件的两个共享入口挂上去。
            //   万一它比本文件晚到，重试几次兜住；本文件自己的运行按钮用本地函数，
            //   不依赖这次挂载，所以即使晚挂也不会像以前那样整份扩展注册失败。
            registerShared();
            let sharedTries = 8;
            const retryShared = () => {
                if (registerShared()) return;
                if (--sharedTries > 0) setTimeout(retryShared, 500);
            };
            if (!window.TxtBuchiCommon) retryShared();

            const c = window.TxtBuchiCommon;
            if (!c) return;
            const sweep = (tag) => {
                let nodes = [];
                try { nodes = app?.graph?._nodes || app?.graph?.nodes || []; } catch (e) { return; }
                let fixed = 0;
                for (const n of nodes) {
                    try {
                        if (String(n?.type || n?.comfyClass || "") !== NODE_TYPE) continue;
                        if (panelOk(n)) continue;                   // 已建好，不碰
                        destroyPanel(n);
                        try { hideNative(n); } catch (e2) { /* 忽略 */ }
                        try { c.ensurePairPorts(n); } catch (e2) { /* 忽略 */ }
                        buildPanel(n);
                        LIVE_NODES.add(n);
                        fixed++;
                    } catch (e) {
                        try { destroyPanel(n); buildErrorPanel(n, e); } catch (e2) { /* 忽略 */ }
                        console.error("[batch-Buchi 图片] 启动补建界面失败 #" + (n?.id ?? "?"), e);
                    }
                }
                if (fixed) console.log("[batch-Buchi 图片] 启动补建界面(" + tag + ")：补了 " + fixed + " 个节点");
            };
            try { sweep("setup"); } catch (e) { /* 忽略 */ }
            setTimeout(() => { try { sweep("+400ms"); } catch (e) { /* 忽略 */ } }, 400);
            setTimeout(() => { try { sweep("+1500ms"); } catch (e) { /* 忽略 */ } }, 1500);
        },

        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            const c = window.TxtBuchiCommon;
            if (!c) {
                console.error("[batch-Buchi 图片] 公共模块未加载，本节点界面不可用。");
                return;
            }
            // 节点被删时自动拆掉别人指向它的配对（幂等）
            c.installGraphHooks?.(app);
            // 文本节点的「运行后端」要调用这条流水线（2026-10-13：两个按钮等价）
            c.runPipeline = runPipeline;
            c.installSizeMenu?.(nodeType);     // 右键「恢复自动高度」（手动尺寸的回头路）

            c.chainCallback(nodeType.prototype, "onNodeCreated", function () {
                const node = this;
                // 分步 try：任何一步抛错都不能挡住 buildPanel，更不能让 __tbBuilt
                // 停在 true 却没界面（2026-11-20 用户报「节点界面全没了，只剩原生 widgets」）。
                try { hideNative(node); } catch (e) { console.warn("[batch-Buchi 图片] hideNative失败", e); }
                try { c.ensurePairPorts(node); } catch (e) { /* 忽略 */ }
                try {
                    buildPanel(node);
                } catch (e) {
                    destroyPanel(node);                     // 建一半失败 -> 彻底拆净，允许下次重建
                    buildErrorPanel(node, e);               // 把真因画进节点，用户截图即可
                    console.error("[batch-Buchi 图片] 建立界面失败 #" + (node.id ?? "?"), e);
                }
                LIVE_NODES.add(node);
                try { ensureGlobalPaste(); } catch (e) { /* 忽略 */ }
                try { ensureGlobalCopy(); } catch (e) { /* 忽略 */ }
                try { ensureAutoPull(); } catch (e) { /* 忽略 */ }
            });

            // 水印：只有这个节点被选中时才显示，点节点以外任何地方就消失
            c.chainWatermarkHooks(nodeType);
            // 别让别的插件（Easy-Use 的全局钩子）在本节点上自动画那张图片预览
            c.chainNoCanvasPreview(nodeType);

            c.chainCallback(nodeType.prototype, "onConfigure", function () {
                const node = this;
                // 清理上次中断运行可能残留在工作流 JSON 里的临时 action（如 "pass"），避免关了自动流转仍透传
                try {
                    const act = c.getVal(node, "action", "out");
                    if (act === "pass" || act === "out_one") c.setVal(node, "action", "out");
                } catch (e) { /* 忽略 */ }
                try { hideNative(node); } catch (e) { /* 忽略 */ }
                try { c.ensurePairPorts(node); } catch (e) { /* 忽略 */ }
                // ★ 2026-11-20：只在"确实没建/上次建失败回滚"时才建。
                //   不能用 isConnected 判定 —— 新建节点 onNodeCreated 建好面板时还没挂进
                //   画布 DOM，isConnected=false 会让 onConfigure 误判、destroy 后重建 → 叠两套。
                //   __tbBuilt=true 且 __tbPanel 在 = 已建好（无论是否已挂载到 document）。
                if (!panelOk(node)) {
                    destroyPanel(node);                    // 清掉可能的半成品再建
                    try {
                        buildPanel(node);
                    } catch (e) {
                        destroyPanel(node);
                        buildErrorPanel(node, e);
                        console.error("[batch-Buchi 图片] 读档重建界面失败 #" + (node.id ?? "?"), e);
                    }
                }
                LIVE_NODES.add(node);
                try { ensureGlobalPaste(); } catch (e) { /* 忽略 */ }
                try { ensureGlobalCopy(); } catch (e) { /* 忽略 */ }
                try { ensureAutoPull(); } catch (e) { /* 忽略 */ }
                setTimeout(() => { try { refresh(node); } catch (e) { /* 忽略 */ } }, 0);
            });

            // 连线接上/拔掉 -> 立刻重算配对关系（后端要的 pair_node_id / batch_pair 跟着变）。
            // 读档时连线可能是"先建节点、后补 link"，所以再补一次延迟核对。
            c.chainCallback(nodeType.prototype, "onConnectionsChange", function () {
                const node = this;
                try {
                    c.syncPairFields(node);
                    // ★ 2026-11-19：刚接上 / 拔掉配对线时**立刻重算配对计划**。
                    //   不重算的话后端还照旧计划（可能是空的、也可能是上一次的）
                    //   取卡片 —— "1 条文本 × 3 张图"接完线跑出来仍旧只有 1 张。
                    try { c.applyPairPlan(node, c.NODE_TEXT_BATCH, true); } catch (e) { /* 忽略 */ }
                    syncGroupRows(node);
                    refreshStatus(node);
                } catch (e) { /* 忽略 */ }
                try {
                    setTimeout(() => {
                        try { c.syncPairFields(node); } catch (e) { /* 忽略 */ }
                        try { c.applyPairPlan(node, c.NODE_TEXT_BATCH, true); } catch (e) { /* 忽略 */ }
                        try { syncGroupRows(node); } catch (e) { /* 忽略 */ }
                        try { refreshStatus(node); } catch (e) { /* 忽略 */ }
                    }, 0);
                } catch (e) { /* 忽略 */ }
            });

            c.chainCallback(nodeType.prototype, "onResize", function () {
                const node = this;
                try { c.updateNodeHeight(node, node.__tbPanel); } catch (e) { /* 忽略 */ }
            });

            c.chainCallback(nodeType.prototype, "onRemoved", function () {
                try { LIVE_NODES.delete(this); } catch (e) { /* 忽略 */ }
                c.stopOnRemoved(this);
            });
        },

        // 工作流加载完（连线都恢复了）再核一遍配对关系 ——
        // onConfigure 那会儿连线可能还没接上，光靠它会误判成"没配对"。
        loadedGraphNode(node) {
            if (!node) return;
            try {
                if (String(node.type || node.comfyClass || "") !== NODE_TYPE) return;
                const c = window.TxtBuchiCommon;
                if (!c) return;
                // 2026-11-20：读档时再兜一次 —— 有些情况下 onConfigure 早于本扩展
                //   完成挂钩，节点就一直没界面。这里补建，已建好的会直接跳过。
                if (!panelOk(node)) {
                    try { destroyPanel(node); } catch (e) { /* 忽略 */ }
                    try { hideNative(node); } catch (e) { /* 忽略 */ }
                    try { buildPanel(node); } catch (e) {
                        try { destroyPanel(node); buildErrorPanel(node, e); } catch (e2) { /* 忽略 */ }
                        console.error("[batch-Buchi 图片] 读档补建界面失败 #" + (node.id ?? "?"), e);
                    }
                    LIVE_NODES.add(node);
                }
                c.ensurePairPorts(node);
                c.syncPairFields(node);
                // 2026-11-20：读档后节点宽度可能比建面板时宽 —— 把 DOM widget 宿主
                // 一起撑到节点宽度，否则面板/卡片会挤在左边（右边一大片空白）。
                if (node.__tbPanel) c.panelSync(node, node.__tbPanel);
                syncGroupRows(node);
                refreshStatus(node);
            } catch (e) { /* 忽略 */ }
        },
    });
        console.log("[batch-Buchi] 图片批量加载 前端扩展已加载(V49 · 配对轮次按勾选换算真实下标，不再拿轮次序号当卡片下标)");
        return true;
    }

    if (installExtension()) {
        // app 已在位，正常路径
    } else {
        // app 晚到：每 100ms 试一次，最多 20 秒
        let waited = 0;
        const timer = setInterval(() => {
            app = window.comfyAPI?.app?.app || window.app || app;
            if (installExtension()) clearInterval(timer);
            else if (++waited >= 200) {
                clearInterval(timer);
                console.error("[batch-Buchi 图片] 等了 20 秒仍找不到 app 实例，前端扩展未启用。");
            }
        }, 100);
    }
})();
