// txt_buchi_text.js —— 节点1「不吃谢谢😊-文本批量处理」前端界面
//
// 界面结构（自上而下）：
//   ┌ 处理后文本 ┬ 运行后端 ┬ 停止 ┬ 清空全部 ┐
//   ├ 拆分TXT ┴ 逐条导出 ┴ 合并导出 ┴ ＋ ┴ － ┤
//   │ 拆分方式 [智能▾]  分隔符[__]  ☑自动去重        │
//   │ 匹配方式 [▾]  配对节点 [▾]                      │
//   │ 状态行：共 N 条 · 已选 M 条              ☐全选  │
//   │ 提示词卡片列表（可滚动）                        │
//   │ 水印                                            │
//   └─────────────────────────────────────────────────┘
//
// ＋ / －（本轮新增，在按键行最右边）：
//   ＋ = 在最前面插一张空白卡片（想手敲几条提示词时用）；
//   － = 删掉最后一张卡片。
//   「清空全部」点了就清，不弹确认框。
//
// 「处理后文本」走接口1「文本处理」，按上游自动分流：上游是图片节点就逐张反推，
//   上游是 A(文本批量处理)+Skill总监 就逐条优化 —— 接口1 没接线时按键灰着点不动；
// 「拆分TXT」走接口2「文本批量加载」（内容空着时后端会退回用接口1）—— 同样没接线就灰着；
// 两者的结果都是**追加到卡片最后**，不替换已有卡片。
//
// 交互：单击卡片 = 选中（Ctrl + 单击 = 多选，Shift + 单击 = 连选）；↑ ↓ = 挪位；✕ = 删除；
//       双击卡片 = 就地展开大框改这一条（点框外 / Esc 收起）；
//       点过卡片后 Ctrl+C = 复制这几条、Ctrl+V = 粘回来（粘到别处是纯文本）。
(function () {
    "use strict";

    let app = window.comfyAPI?.app?.app || window.app || null;
    const NODE_TYPE = "TXTBuchiTextBatch";
    // V43：app 晚到不再直接 return，等它出现再注册（同 image.js）

    function C() {
        const c = window.TxtBuchiCommon;
        if (!c) throw new Error("batch-Buchi 公共模块未加载");
        return c;
    }

    const SPLIT_MODES = [
        ["smart", "智能"],
        ["blank", "按空行"],
        ["line", "每行一条"],
        ["number", "按编号"],
        ["period", "按句号"],
        ["comma_cn", "按顿号"],
        ["semicolon", "按分号"],
        ["custom", "自定义分隔符"],
    ];

    function hideNative(node) {
        const c = C();
        ["cards_json", "card_index", "action", "split_mode", "custom_sep", "dedup",
            "card_size", "batch_pair", "pair_node_id", "pair_plan",
            "allow_front"].forEach((n) => {
            c.hideWidgetVisually(node, c.findWidget(node, n));
        });
    }

    // 老工作流兼容：输入口改过三次名，工作流里存的还是旧名 ——
    //   ① 最早是英文名 text_from_image / text_from_txt；
    //   ② 为了在节点上显示中文，键名改成了「图片反推提示词」/「TXT文本」；
    //   ③ 2026-10-10 用户要求把「TXT文本」改成「文本批量加载」；
    //   ④ 2026-11-11 用户要求把接口1「图片反推提示词」改成「文本处理」
    //      （这个口既接反推节点、也接 Skill总监 等文本加工节点，旧名误导）。
    // 名字对不上后端定义，文本就**送不进去**，所以加载时把旧名就地改成新名
    // （连线是按序号存的，改名不影响连接本身）。
    // ⚠ 后端 Python 改键名后必须**重启 ComfyUI** 才会生效；只刷前端页面时，
    //   旧节点仍显示旧名，所以下面的 GATE / 静音清单同时认新旧两种名字。
    const INPUT_RENAME = {
        text_from_image: "反推",
        "图片反推提示词": "反推",
        "文本处理": "反推",
        text_from_txt: "文本批量加载",
        "TXT文本": "文本批量加载",
    };

    // 「运行后端」静音前段时，只沿这些输入口往上找（2026-10-12）。
    // 不能用 upstreamNodes 全输入深搜 —— 那会把 CLIP 加载器也静音掉，
    // 提交时 clip 引用被清掉、节点拿不到 CLIP，编码退化成空条件，
    // 每条卡片都出一张一模一样的糊图。这里只圈"反推链 / 文本加载链"。
    // （老名字也带上：migrateInputNames 之前的旧工作流万一没跑到。）
    // 2026-10-18：清单搬到公共层了（C.FRONT_INPUT_NAMES）—— 图片节点那条
    // 「运行后端」流水线也要用同一份，两头各写一遍迟早会不一致。
    // 具体静音算法也在公共层：C.frontMuteFor()。

    /**
     * 后端改键名后必须重启 ComfyUI 才生效。若用户只刷了前端、后端还在跑旧版
     * （输入口仍叫「图片反推提示词」），这时把它改成新名，提交过去的键名后端
     * 不认 —— 文本会静默送不进去。所以先探一下后端定义：只有确认后端已是新版
     * （或探测不到定义）才迁移接口1。接口2 的老名字任何版本都能安全迁移。
     */
    function backendUsesNewInputName() {
        try {
            const defs = app && app.nodeDefs;
            const def = defs ? defs[NODE_TYPE] : null;
            const ins = def && def.input
                ? Object.assign({}, def.input.required || {}, def.input.optional || {}) : null;
            if (!ins || !Object.keys(ins).length) return true;   // 拿不到定义：按新版乐观处理
            if (Object.prototype.hasOwnProperty.call(ins, "图片反推提示词")
                || Object.prototype.hasOwnProperty.call(ins, "文本处理")) return false;
            return true;
        } catch (e) {
            return true;
        }
    }

    function migrateInputNames(node) {
        const newBackend = backendUsesNewInputName();
        try {
            (node.inputs || []).forEach((inp) => {
                const nn = INPUT_RENAME[inp && inp.name];
                if (!nn) return;
                if (nn === "反推" && !newBackend) return;
                inp.name = nn;
            });
        } catch (e) { /* 忽略 */ }
    }

    // ------------------------------------------------------------------
    // 输入口接通检测：没接线的口，对应按钮变灰点不动
    // （用户 2026-10-10 定：「处理后文本」要接口1接着；「拆分TXT」要接口2接着）
    // ------------------------------------------------------------------
    // 不这么做的话，口没接也照样能点，点完"没反应"，用户会以为插件坏了。
    const GATE_BACK = "反推";                // 接口1 现名：「处理后文本」需要的入口
    const GATE_BACK_OLD = "图片反推提示词";  // 接口1 旧名（后端没重启时兼容）
    const GATE_BACK_NAMES = [GATE_BACK, "文本处理", GATE_BACK_OLD, "text_from_image"];
    const GATE_SPLIT = "文本批量加载";       // 拆分TXT 需要的入口

    /**
     * 这个输入口接上东西了吗（litegraph：插槽的 link 不为空就是接上了）。
     * name 可以传数组：接口1 改过名，新旧名字都算同一个口（后端没重启时兼容）。
     */
    function inputConnected(node, name) {
        const want = new Set((Array.isArray(name) ? name : [name]).map(String));
        try {
            const ins = (node && node.inputs) || [];
            for (let i = 0; i < ins.length; i++) {
                const inp = ins[i];
                if (!inp || !want.has(String(inp.name))) continue;
                if (inp.link != null) return true;               // 有连线
                // 个别版本断开后 link 没清干净 —— 再跟图里的连线表核一下
                try {
                    const g = node.graph;
                    if (g && g.links && g.links[inp.link] != null) return true;
                } catch (e) { /* 忽略 */ }
                if (typeof node.isInputConnected === "function") {
                    try { if (node.isInputConnected(i)) return true; } catch (e) { /* 忽略 */ }
                }
                // 别在这里 return false：传数组时可能还有别的同名口接着线
            }
        } catch (e) { /* 忽略 */ }
        return false;
    }

    /** 把一个按钮切成「能点 / 灰掉」，灰掉时把原因写进悬停提示。 */
    function gateBtn(btn, on, offTitle) {
        if (!btn) return;
        try {
            if (!on) {
                // 第一次灰掉时把它原本的说明存起来，之后要原样还回去
                if (!btn.__tbGateTitle) btn.__tbGateTitle = btn.title || "";
                btn.title = offTitle;
            } else if (btn.__tbGateTitle) {
                btn.title = btn.__tbGateTitle;          // 每次都还，标题不会被改花
            }
            btn.disabled = false;
            btn.style.opacity = on ? "" : "0.55";
            btn.style.cursor = "pointer";
        } catch (e) { /* 忽略 */ }
    }

    /**
     * 按输入口的接通情况刷新那两个按钮能不能点。
     * 连线一变（onConnectionsChange）、工作流加载完（loadedGraphNode / onConfigure）、
     * 面板刚建好时都要调一次。
     */
    function syncGates(node) {
        const b = node && node.__tbBtns;
        if (!b) return;
        // 正在跑任务时所有按键本来就锁住 —— 这里的"能不能点"要跟着一起算，
        // 否则跑任务途中任何一次刷新都会把这两个按键又点亮。
        const busy = !!node.__tbBusy;
        const busyHint = "正在跑任务：等它跑完，或点「停止」中断";
        gateBtn(b.bBack, !busy && inputConnected(node, GATE_BACK_NAMES),
            busy ? busyHint
                : "接口1「" + GATE_BACK + "」没接线：把反推节点或 Skill总监 的文字输出接上来，"
                    + "才能点「处理后文本」");
        gateBtn(b.bSplit, !busy && inputConnected(node, GATE_SPLIT),
            busy ? busyHint
                : "接口2「" + GATE_SPLIT + "」没接线：把「文本批量加载」接上来，"
                    + "才能点「拆分TXT」");
    }

    /** 点击前的最后一道保险：万一按钮状态没跟上（连线刚变），
     *  这里再核一次，没接就说明原因、不执行。 */
    function needInput(node, name, fn) {
        return function () {
            if (!inputConnected(node, name)) {
                syncGates(node);
                const shown = Array.isArray(name) ? name[0] : name;
                C().toast(node, "接口「" + shown + "」没接线，先把上游接上来再用这个按钮。", "warn");
                return;
            }
            fn();
        };
    }

    function setStatus(node, text) {
        const el = node.__tbStatus;
        if (!el) return;
        if (typeof el.setText === "function") el.setText(text);   // 状态行右边还有「全选」框，不能整个覆盖
        else el.textContent = text || "";
    }

    function refreshStatus(node) {
        const c = C();
        // 配对计划没写过就补一份（勾选 / 卡片刚变过时由 onChange 强制重算）
        try { c.applyPairPlan(node, c.NODE_IMAGE_BATCH, false); } catch (e) { /* 忽略 */ }
        const cards = c.getCards(node);
        const sel = cards.filter((x) => x.selected).length;
        const img = cards.filter((x) => x.source === "image").length;
        let s = "共 " + cards.length + " 条 · 已选 " + sel + " 条"
            + (img ? " · 其中图片反推 " + img + " 条" : "");
        // 配对状态：让用户一眼看出"会跑几个"、有没有只开了一边
        const info = c.pairInfo(node, c.NODE_IMAGE_BATCH);
        if (info.other || info.mineOn) {
            const parts = [];
            const pt = c.pairStatusText(info, (n) => n + " 条文本", (n) => n + " 张图").trim();
            if (pt) parts.push(pt);
            if (parts.length) s += "　｜　" + parts.join("　");
        }
        setStatus(node, s);
        c.syncSelectAll(node);                      // 全选框跟着勾选情况走
        // 顺手核一下两个按钮能不能点（连线有可能刚变过）
        syncGates(node);
        // 勾选/卡片/配对一有变化，勾选框旁边那句提示也要跟着更新
        try { node.__tbPairSync?.(); } catch (e) { /* 忽略 */ }
        // 供配对联动在"对面"刷新本节点的状态行（对面节点改不了我们的闭包变量）
        node.__tbRefreshStatus = () => refreshStatus(node);
        // 供连线变化 / 加载工作流时（在别的闭包里）重刷按钮状态
        node.__tbSyncGates = () => syncGates(node);
    }

    function refresh(node) {
        const c = C();
        if (node.__tbList && node.__tbOpts) c.renderCards(node, node.__tbList, node.__tbOpts);
        refreshStatus(node);
        c.updateNodeHeight(node, node.__tbPanel);
    }

    /** 卡片集合被程序改动后（反推 / 拆分 / 手动增删 / 清空）都要重算配对计划 ——
     *  否则新卡片只是躺在卡片框里，出图时永远轮不到它们。 */
    function syncPlan(node) {
        try { C().applyPairPlan(node, C().NODE_IMAGE_BATCH, true); } catch (e) { /* 忽略 */ }
    }

    function setBusy(node, busy) {
        node.__tbBusy = !!busy;
        const b = node.__tbBtns || {};
        ["bBack", "bSplit", "bExpEach", "bExpMerge", "bRunSel", "bClear",
            "bAdd", "bDel", "bAddImage"].forEach((k) => {
            if (b[k]) { b[k].disabled = !!busy; b[k].style.opacity = busy ? "0.45" : "1"; }
        });
        if (b.bStop) b.bStop.style.opacity = busy ? "1" : "0.6";
        // 松绑之后要把"没接线"的那两个重新灰回去（否则会被这里顺手点亮）
        syncGates(node);
    }

    // ------------------------------------------------------------------
    // 设置行（拆分方式 / 自定义分隔符 / 自动去重）
    // ------------------------------------------------------------------
    function makeSettingsRow(node) {
        const c = C();
        const wrap = document.createElement("div");
        wrap.style.cssText = [
            "display:flex", "align-items:center", "gap:5px", "flex-wrap:wrap",
            "margin:0 0 5px", "font-size:10px", "color:var(--descrip-text,#888)",
        ].join(";");

        const lab1 = document.createElement("span");
        lab1.textContent = "拆分方式";

        const sel = document.createElement("select");
        sel.style.cssText = [
            "font-size:10px", "padding:1px 3px", "border-radius:4px",
            "border:1px solid rgba(127,127,140,0.45)",
            "background:var(--comfy-input-bg,#fff)", "color:var(--input-text,#222)",
            "max-width:98px",
        ].join(";");
        SPLIT_MODES.forEach(([v, t]) => {
            const o = document.createElement("option");
            o.value = v;
            o.textContent = t;
            sel.appendChild(o);
        });
        sel.value = c.getVal(node, "split_mode", "smart") || "smart";
        sel.addEventListener("change", () => c.setVal(node, "split_mode", sel.value));

        const sep = document.createElement("input");
        sep.type = "text";
        sep.value = c.getVal(node, "custom_sep", "|") || "|";
        sep.title = "仅「自定义分隔符」模式使用，比如 --- 或 ||| 或英文逗号";
        sep.style.cssText = [
            "width:54px", "font-size:10px", "padding:1px 4px", "border-radius:4px",
            "border:1px solid rgba(127,127,140,0.45)",
            "background:var(--comfy-input-bg,#fff)", "color:var(--input-text,#222)",
        ].join(";");
        sep.addEventListener("change", () => c.setVal(node, "custom_sep", sep.value));
        sep.addEventListener("input", () => c.setVal(node, "custom_sep", sep.value));

        const dedupWrap = document.createElement("label");
        dedupWrap.style.cssText = "display:flex;align-items:center;gap:3px;cursor:pointer;user-select:none";
        const dedup = document.createElement("input");
        dedup.type = "checkbox";
        dedup.checked = c.getVal(node, "dedup", true) !== false;
        dedup.addEventListener("change", () => c.setVal(node, "dedup", !!dedup.checked));
        const dedupTxt = document.createElement("span");
        dedupTxt.textContent = "自动去重";
        dedupWrap.append(dedup, dedupTxt);

        function syncSepVisible() {
            sep.style.display = sel.value === "custom" ? "" : "none";
        }
        sel.addEventListener("change", syncSepVisible);
        syncSepVisible();

        wrap.append(lab1, sel, sep, dedupWrap);
        node.__tbSplitSel = sel;
        node.__tbDedup = dedup;
        node.__tbSep = sep;
        return wrap;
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
            node.size[0] = Math.max(node.size?.[0] || 0, 350);
        }
        node.__tbOtherType = c.NODE_IMAGE_BATCH;     // 「全选」等公共控件靠它重算配对计划

        const root = c.makePanelRoot(node);

        // 按键分两排（用户 2026-10-18 调过位置）：
        //   上排：处理后文本（走接口1） -> 运行后端 -> **停止** -> **清空全部**
        //   下排：拆分TXT（走接口2） -> 逐条导出 -> 合并导出 -> ＋ -> －
        // 「清空全部」原来在下排最右，现在**紧挨着「停止」**：两个都是"打断当前状态"的按钮，
        // 放在一起好找；颜色上故意分开 —— 停止=红（中断任务）、清空=橙（删数据）。
        // 「处理后文本」「拆分TXT」要看对应的输入口接没接线：
        // 没接就灰掉点不动（见 syncGates / needInput）。
        const row1 = c.makeBtnRow(4);
        const bBack = c.makeBtn("处理后文本", "", needInput(node, GATE_BACK_NAMES, () => onBackfill(node)));
        bBack.title = "走「接口1 / 文本处理」—— 按上游自动分流：\n"
            + "· 上游是「图片批量加载」+ 反推节点 → 逐张反推，结果逐条收成卡片\n"
            + "· 上游是「文本批量处理」+ Skill总监 → 逐条优化，结果逐条收成卡片\n"
            + "只有点这个按钮才执行上游加工链；卡片框里已有卡片后，\n"
            + "顶部「运行」/「运行前端」/「运行后端」都不会再跑 Skill总监";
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

        const bRunSel = c.makeBtn("运行后端", "", async () => {
            const total = Math.max(1, Math.min(999, parseInt(runTimesInp.value, 10) || 1));
            node.__tbStop = false;
            for (let r = 0; r < total; r++) {
                if (node.__tbStop) break;
                await onGenerate(node);
                if (node.__tbStop) break;
            }
        });
        bRunSel.title = "把卡片往下游送、跑一遍：\n"
            + "· 有勾选就只跑勾选的（勾几条跑几条）\n"
            + "· 严格按勾选：只跑打勾的；一条没勾就不跑（只有 1 条时例外，默认选中）\n"
            + "· 一张跑完再跑下一张（不会一批同时占显存 / 内存）\n"
            + "· 两边都选好「匹配方式」时，按配对一对一（图i ↔ 文i）\n"
            + "（在卡片上单击选中、Ctrl + 单击多选，或用文本框右上角的「全选」）";
        const bStop = c.makeBtn("停止", "color:#c0392b;border-color:#c0392b;font-weight:700", () => onStop(node));
        // 「清空」用橙色：和「停止」的红拉开，一眼能分清"中断"还是"删光"
        const bClear = c.makeBtn("清空", "color:#d97706;border-color:#d97706;font-weight:700", () => onClear(node));
        bClear.title = "清空所有卡片（点了就清，不弹窗）";
        row1.append(bBack, bRunSel, runTimesInp, bStop, bClear);

        const row2 = c.makeBtnRow(4);
        const bSplit = c.makeBtn("拆分TXT", "", needInput(node, GATE_SPLIT, () => onSplit(node)));
        bSplit.title = "走「接口2」：把收到的文本按「拆分方式」拆开，结果追加到卡片最后";
        const bExpEach = c.makeBtn("逐条导出", "", () => onExport(node, "each"));
        const bExpMerge = c.makeBtn("合并导出", "", () => onExport(node, "merge"));
        // ＋ / － 做成窄窄的小方块，钉在这一行最右边
        const SQ = ";flex:0 0 auto;width:30px;min-width:30px;max-width:30px;"
            + "padding:2px 0;font-size:14px;font-weight:700;line-height:1.15;"
            + "color:#4a90d9;border-color:rgba(74,144,217,0.65)";
        const bAdd = c.makeBtn("+", SQ, () => onAddCard(node));
        bAdd.title = "在最前面加一张空白卡片（单击卡片就能打字）";
        const bDel = c.makeBtn("-", SQ, () => onDelLast(node));
        bDel.title = "删掉最后一张卡片";
        // 清空全部已经挪到上排（停止右边），这里只剩 拆分 / 导出 / ＋ / －
        row2.append(bSplit, bExpEach, bExpMerge, bAdd, bDel);

        const settings = makeSettingsRow(node);
        const status = c.makeStatusLine("共 0 条 · 已选 0 条",
            { withSelectAll: true, node: node });    // 2026-11-23 用户要求加回「全选」按钮（严格按勾选）
        // 去掉「共 N 条 · 已选 N 条」文字行，把「全选」挪到 settings 行最右侧
        if (status.lastElementChild && status.children.length > 1) {
            const selAllEl = status.lastElementChild;
            selAllEl.style.marginLeft = "auto";
            settings.appendChild(selAllEl);
        }
        status.style.display = "none";
        // 「配对」行（2026-10-13 改）：原来这里是「匹配方式 + 配对节点」两个下拉，
        // 现在改成**看连线**——把本节点的「配对批量图片」口接到各「图片批量加载」的
        // 「配对批量文本」口，连上就是一组。所以这一行只剩：只读的组清单 + 自动编号。
        const pairRow = c.makeGroupRow(node, { onChange: () => refresh(node) });

        const opts = {
            kind: "text",
            emptyHint: "还没有提示词\n\n"
                + "· 点「处理后文本」— 走接口1「文本处理」，按上游自动分流：\n"
                + "   接反推工作流 → 逐张反推；接 Skill总监 → 逐条优化\n"
                + "   成品一条一张收进卡片（接口1 接上了才能点）\n"
                + "· 点「拆分TXT」— 走接口2，把收到的文本拆成卡片"
                + "（接口2 接上了才能点）\n"
                + "· 卡片收齐后用「运行后端」批量出图，此时不会再跑上游加工\n"
                + "· 单击卡片选中，双击卡片展开大框改字",
            onChange: () => {
                // 勾选 / 卡片增删变了 -> 配对计划强制重算
                try { c.applyPairPlan(node, c.NODE_IMAGE_BATCH, true); } catch (e) { /* 忽略 */ }
                refreshStatus(node);
            },
        };
        const listEl = c.buildCardPanel(node, opts);

        root.append(row1, row2, settings, pairRow, status, listEl);
        c.buildWatermark(node, root);

        node.__tbStatus = status;
        node.__tbList = listEl;
        node.__tbOpts = opts;
        node.__tbBtns = {
            bBack, bSplit, bExpEach, bExpMerge, bRunSel, bClear, bStop, bAdd, bDel,
        };
        node.__tbAddImageBtn = null;
        node.__tbSyncGates = () => syncGates(node);
        syncGates(node);                 // 刚建出来：没接线的按钮先灰着

        c.mountPanel(node, root, () => {
            c.renderCards(node, listEl, opts);
            node.__tbPairSync?.();
            node.__tbGroupSync?.();     // 「配对」那一行：跟着连线变化重算
            refreshStatus(node);
            setBusy(node, false);
        });
    }

    // ------------------------------------------------------------------
    // 找上游的「图片批量加载」节点（反推要按它的卡片逐张驱动）
    // ------------------------------------------------------------------
    function findUpstreamImageNode(node) {
        const c = C();
        // 用户在「配对图片节点」里指定过就优先用那个（反推要按它的卡片逐张驱动）
        const paired = c.getPairNode(node);
        if (paired && String(paired.type || paired.comfyClass || "") === c.NODE_IMAGE_BATCH) {
            return paired;
        }
        try {
            const ups = c.upstreamNodes(node);
            return ups.find((n) => String(n.type || "") === c.NODE_IMAGE_BATCH)
                || ups.find((n) => String(n.comfyClass || "") === c.NODE_IMAGE_BATCH)
                || null;
        } catch (e) {
            return null;
        }
    }

    // ------------------------------------------------------------------
    // 2026-11-11 新增：接口1 上游是「文本批量处理」(A) 时，逐条把 A 的提示词
    // 交给 Skill总监 加工，再把成品一条一张收进 B 的卡片框。
    //
    // 为什么逐条：pair_sync.join_text 会把多条文本用空行拼成一段，一次把
    // 10 条塞给 LLM 会塌成 1 条长文本，再拆回来段数极易乱。每轮只让 A
    // 输出第 i 条（action=out_one），最稳，也和「逐张反推」的循环同构。
    // ------------------------------------------------------------------

    /** 沿接口1 往上找另一个「文本批量处理」节点（文本链路的供词源头 A）。 */
    function findUpstreamTextNode(node) {
        const c = C();
        try {
            const ups = c.upstreamOfInputs(node, GATE_BACK_NAMES) || [];
            return ups.find((n) => n && String(n.id) !== String(node.id)
                && String(n.type || n.comfyClass || "") === c.NODE_TEXT_BATCH) || null;
        } catch (e) {
            return null;
        }
    }

    async function optimizeFromTextNode(node, srcNode) {
        const c = C();
        const srcCards = c.getCards(srcNode);
        if (!srcCards.length) {
            c.toast(node, "上游「文本批量处理」的卡片框是空的，先往 A 里写提示词。", "warn");
            return;
        }

        // 反复点这个按钮时，先扔掉上次由本按钮生成的卡片（source=skill），
        // 免得越点越攒一摞；用户手写的 / 反推来的卡片一律保留。
        const before = c.getCards(node);
        const keep = before.filter((x) => String(x.source) !== "skill");
        if (keep.length !== before.length) c.setCards(node, keep);

        const savedAction = c.getVal(srcNode, "action", "out");
        const savedIndex = c.getVal(srcNode, "card_index", 0);

        setBusy(node, true);
        c.consumeStop();
        const collected = [];
        let failed = 0;
        try {
            for (let i = 0; i < srcCards.length; i++) {
                if (c.isStopped()) break;
                // out_one 会把 batch_pair 压成 False：每轮 A 只吐第 i 条，
                // 不会一次把整串塞给 Skill总监（后端 3.0 分支）。
                c.setVal(srcNode, "action", "out_one");
                c.setVal(srcNode, "card_index", i);
                c.setVal(node, "action", "collect_image");
                setStatus(node, "正在处理 " + (i + 1) + "/" + srcCards.length
                    + " （" + (srcCards[i].name || ("第 " + (i + 1) + " 条")) + "）…");
                const res = await c.submit(node, [String(node.id)], null);
                const pid = res?.prompt_id;
                if (!pid) {
                    c.toast(node, "第 " + (i + 1) + " 条提交失败："
                        + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                    failed++;
                    break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (c.isStopped()) break;
                    c.toast(node, "第 " + (i + 1) + " 条等待超时。", "warn");
                    failed++;
                    break;
                }
                if (rec?.status?.status_str === "error") {
                    c.toast(node, "第 " + (i + 1) + " 条处理出错，已停下。\n详见 ComfyUI 控制台。", "err");
                    failed++;
                    break;
                }
                // collect_image 分支把接口1 的成品写进收集缓存；clear=1 取完即清，
                // 下一轮不会串进上一轮的文本。
                const data = await c.getJSON("/txt_buchi/collect?node=" + encodeURIComponent(node.id) + "&clear=1");
                const text = String(data?.text || "").trim();
                collected.push({
                    id: c.newId(),
                    name: srcCards[i].name || "",
                    text: text,
                    source: "skill",
                    path: "",
                    selected: false,
                    __empty: !text,
                });
            }
        } catch (e) {
            c.toast(node, "处理中断：" + (e?.message || e), "err");
        } finally {
            c.setVal(node, "action", "out");
            c.setVal(srcNode, "action", savedAction);
            c.setVal(srcNode, "card_index", savedIndex);
            setBusy(node, false);
        }

        const got = collected.filter((x) => !x.__empty);
        const empty = collected.length - got.length;
        got.forEach((x) => { delete x.__empty; });

        if (!got.length) {
            c.toast(node, "跑完了，但没收到任何处理后的文本。\n"
                + "检查接口1「文本处理」有没有接到 Skill总监 的文字输出。", "warn");
            refreshStatus(node);
            return;
        }

        const cards = c.getCards(node);
        got.forEach((x) => cards.push(x));
        c.setCards(node, cards);
        syncPlan(node);
        refresh(node);

        c.toast(node, "处理后文本完成：" + got.length + " 条已收进卡片"
            + (empty ? "（" + empty + " 条没拿到内容）" : "")
            + (failed ? "（中途出错，只收了前 " + got.length + " 条）" : "")
            + "\n接下来点「运行后端」批量出图，此时不会再跑 Skill总监", "ok");
        if (c.consumeStop()) c.toast(node, "（已停止，只处理了 " + got.length + " 条）", "warn");
    }

    function mergeInto(cards, incoming, keyOf, appendUnknown) {
        const map = new Map();
        cards.forEach((x) => map.set(keyOf(x), x));
        incoming.forEach((nc) => {
            const k = keyOf(nc);
            const old = map.get(k);
            if (old) {
                old.text = nc.text || old.text;
                if (nc.name) old.name = nc.name;
                if (nc.path) old.path = nc.path;
                old.source = nc.source || old.source;
            } else if (appendUnknown) {
                cards.push(nc);
            }
        });
        return cards;
    }

    // ------------------------------------------------------------------
    // 处理后文本（2026-11-11 起按上游自动分流）
    //   · 上游是「文本批量处理」A（一般经 Skill总监）→ 逐条优化收集
    //   · 上游是「图片批量加载」+ 反推节点          → 原来的逐张反推
    //   · 都没有                                    → 降级：跑一次收一条
    // ------------------------------------------------------------------
    async function onBackfill(node) {
        const c = C();
        if (node.__tbBusy) return;

        const textNode = findUpstreamTextNode(node);
        if (textNode) return await optimizeFromTextNode(node, textNode);

        const imgNode = findUpstreamImageNode(node);
        const imgCards = imgNode ? c.getCards(imgNode) : [];

        if (!imgNode || !imgCards.length) {
            // 2026-11-24 用户要求：不再弹确认框。接口1（文本处理）已经连着上游
            // （如 Skill总监 → 文本批量加载），点「处理后文本」就直接跑一次前段、
            // 把收到的文本收成卡片。旧逻辑强制要有「另一张文本批量处理 A」或图片
            // 批量加载才肯干，否则弹窗，用户嫌绕 —— 现在直连直收。
            return await backfillOnce(node);
        }

        // 反推是"一次一张"驱动的：先把图片节点的「匹配方式」临时关掉，
        // 否则它一次吐出一整串，反推链路会整串跑一遍，卡片就乱套了。跑完原样还原。
        const savedMode = c.pairMode(imgNode);
        const wasPaired = c.isPaired(savedMode);
        if (wasPaired) c.setVal(imgNode, "batch_pair", false);

        setBusy(node, true);
        c.consumeStop();
        const collected = [];
        let failed = 0;
        const hasSelected = imgCards.some((x) => x.selected);
        const targetIndices = [];
        for (let i = 0; i < imgCards.length; i++) {
            if (!hasSelected || imgCards[i].selected) targetIndices.push(i);
        }
        try {
            for (let step = 0; step < targetIndices.length; step++) {
                const i = targetIndices[step];
                if (c.isStopped()) break;
                c.setVal(imgNode, "card_index", i);
                c.setVal(node, "action", "collect_image");
                setStatus(node, "正在反推 " + (step + 1) + "/" + targetIndices.length
                    + " （" + (imgCards[i].name || ("第 " + (i + 1) + " 张")) + "）…");
                const res = await c.submit(node, [String(node.id)], null);
                const pid = res?.prompt_id;
                if (!pid) {
                    c.toast(node, "第 " + (i + 1) + " 张提交失败："
                        + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                    failed++;
                    break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (c.isStopped()) break;
                    c.toast(node, "第 " + (i + 1) + " 张等待超时。", "warn");
                    failed++;
                    break;
                }
                if (rec?.status?.status_str === "error") {
                    c.toast(node, "第 " + (i + 1) + " 张反推出错，已停下。\n详见 ComfyUI 控制台。", "err");
                    failed++;
                    break;
                }

                const data = await c.getJSON("/txt_buchi/collect?node=" + encodeURIComponent(node.id) + "&clear=1");
                const text = String(data?.text || "").trim();
                collected.push({
                    id: c.newId(),
                    name: imgCards[i].name || "",
                    text: text,
                    source: "image",
                    path: imgCards[i].path || "",
                    selected: false,
                    __empty: !text,
                });
            }
        } catch (e) {
            c.toast(node, "反推中断：" + (e?.message || e), "err");
        } finally {
            c.setVal(node, "action", "out");
            if (wasPaired) {
                c.setPairMode(imgNode, savedMode);              // 还原匹配方式
                try { imgNode.__tbPairSync?.(); } catch (e2) { /* 忽略 */ }
            }
            setBusy(node, false);
        }

        const got = collected.filter((x) => !x.__empty);
        const empty = collected.length - got.length;
        got.forEach((x) => { delete x.__empty; });

        if (!got.length) {
            c.toast(node, "处理跑完了，但没有收到任何提示词。\n检查一下接口1「文本处理」有没有连到反推节点 / Skill总监 的文字输出。", "warn");
            refreshStatus(node);
            return;
        }

        // 结果一律追加到卡片最后；只有"同一张图"（同名）才原地更新，避免重复反推堆一堆一样的卡片
        const cards = c.getCards(node);
        mergeInto(cards, got, (x) => (x.name ? "n:" + x.name : "id:" + x.id), true);
        c.setCards(node, cards);
        syncPlan(node);                             // 卡片变了 -> 配对计划跟着重算
        refresh(node);

        c.toast(node, "处理后文本完成：收到 " + got.length + " 条"
            + (empty ? "（" + empty + " 张没反推出内容）" : "")
            + "，已追加到卡片最后", "ok");
        if (c.consumeStop()) c.toast(node, "（已停止，只反推了 " + got.length + " 条）", "warn");
    }

    async function backfillOnce(node) {
        const c = C();
        setBusy(node, true);
        try {
            c.setVal(node, "action", "collect_image");
            setStatus(node, "正在跑一次前段工作流…");
            const res = await c.submit(node, [String(node.id)], null);
            const pid = res?.prompt_id;
            if (!pid) {
                c.toast(node, "提交失败：" + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                return;
            }
            const rec = await c.waitFor(pid, 900000);
            if (!rec) { c.toast(node, "等待超时或已停止。", "warn"); return; }
            if (rec?.status?.status_str === "error") {
                c.toast(node, "前段工作流出错。详见 ComfyUI 控制台。", "err");
                return;
            }
            const data = await c.getJSON("/txt_buchi/collect?node=" + encodeURIComponent(node.id) + "&clear=1");
            const text = String(data?.text || "").trim();
            if (!text) {
                c.toast(node, "没有收到提示词。检查接口1「文本处理」有没有连对。", "warn");
                return;
            }
            const cards = c.getCards(node);
            cards.push({
                id: c.newId(), name: "", text: text, source: "text",
                path: "", selected: false,
            });
            c.setCards(node, cards);
            syncPlan(node);
            refresh(node);
            c.toast(node, "已收到 1 条提示词。", "ok");
        } catch (e) {
            c.toast(node, "处理失败：" + (e?.message || e), "err");
        } finally {
            c.setVal(node, "action", "out");
            setBusy(node, false);
        }
    }

    // ------------------------------------------------------------------
    // 拆分 TXT
    // ------------------------------------------------------------------
    async function onSplit(node) {
        const c = C();
        if (node.__tbBusy) return;

        setBusy(node, true);
        try {
            c.setVal(node, "action", "split_txt");
            setStatus(node, "正在读取接口2 的文本并拆分…");
            const res = await c.submit(node, [String(node.id)], null);
            const pid = res?.prompt_id;
            if (!pid) {
                c.toast(node, "提交失败：" + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                return;
            }
            const rec = await c.waitFor(pid, 900000);
            if (!rec) { c.toast(node, "等待超时或已停止。", "warn"); return; }

            const data = await c.getJSON("/txt_buchi/collect?node=" + encodeURIComponent(node.id) + "&clear=1");
            const lines = data?.lines || [];
            const st = data?.stats || {};

            if (!lines.length) {
                if (st.empty_both) {
                    c.toast(node, "两个接口都没收到文本。\n把「文本批量加载」的输出接到「接口1」或「接口2」上都行。",
                        "warn");
                } else {
                    c.toast(node, "从「" + (st.source || "接口2") + "」读到文本了，但没拆出条目"
                        + "（共 " + (st.raw || 0) + " 段，去重后 0 条）。\n"
                        + "可以关掉「自动去重」，或换一种「拆分方式」再试。", "warn");
                }
                return;
            }

            // 结果一律**追加到卡片最后**，不动已有卡片（用户明确要求：不替换）。
            // 文本来自「文本批量加载」时，每条会带上自己的文件名（图1.txt），
            // 于是就能和「图片批量加载」按名字配对。
            // Skill总监 的拆分输出每段开头带时长标签（如「[2s] 」）：
            // 挪进卡片名（卡头显示 #3 - 2s），提示词正文保持干净可直接投喂生视频。
            const DUR_RE = /^\s*\[(\d+(?:\.\d+)?)s\]\s*/i;
            const CODE_LANG_RE = /^(?:`{3,}\s*)?(?:text|txt|prompt|markdown|md|json|yaml|plain)?\s*$/i;
            const names = data?.names || [];
            const old = c.getCards(node);
            const fresh = lines.map((t, i) => {
                let name = String(names[i] || "").trim();
                let body = String(t || "").trim();
                const m = body.match(DUR_RE);
                if (m) {
                    body = body.slice(m[0].length).trim();
                    name = (name ? name + " · " : "") + m[1] + "s";
                }
                // 自动提取首行短标题/序号名到「名字」框，清理首尾独立 ``` 围栏、# / * / 编号与 ```text 标识
                const rows = body.split(/\r?\n/);
                while (rows.length && /^`{3,}\s*(?:text|txt|prompt|markdown|md|json|yaml|plain)?\s*$/i.test(rows[0].trim())) {
                    rows.shift();
                    while (rows.length && !rows[0].trim()) rows.shift();
                }
                while (rows.length && /^`{3,}\s*$/.test(rows[rows.length - 1].trim())) {
                    rows.pop();
                    while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
                }
                body = rows.join("\n").trim();
                if (rows.length >= 2) {
                    const first = rows[0].trim();
                    const isShortTitle = first.length >= 1 && first.length <= 42
                        && !/[，。；,;!?！？]/.test(first)
                        && !/^[A-Za-z0-9\s,'"-]{24,}$/.test(first);
                    if (isShortTitle) {
                        if (!name) {
                            const cleaned = first
                                .replace(/^[#*\s\-•]+/, "")
                                .replace(/^\d+\s*[.、:：\-\)]\s*/, "")
                                .replace(/[*#\s]+$/, "")
                                .trim();
                            name = cleaned || first;
                        }
                        let rest = rows.slice(1);
                        while (rest.length && !rest[0].trim()) rest.shift();
                        if (rest.length >= 2 && CODE_LANG_RE.test(rest[0].trim())) {
                            rest.shift();
                            while (rest.length && !rest[0].trim()) rest.shift();
                        }
                        while (rest.length && /^`{3,}\s*$/.test(rest[rest.length - 1].trim())) {
                            rest.pop();
                        }
                        if (rest.length) body = rest.join("\n").trim();
                    }
                }
                return {
                    id: c.newId(), name, text: body, source: "text",
                    path: "", selected: false, pair: "",
                };
            });
            c.setCards(node, old.concat(fresh));
            syncPlan(node);
            refresh(node);

            const namedN = fresh.filter((x) => x.name).length;
            c.toast(node, "已追加 " + lines.length + " 条到卡片最后"
                + (namedN ? "（其中 " + namedN + " 条带上了文件名，可按名字配对）" : "")
                + (st.dropped ? "（批内去重 " + st.dropped + " 条）" : "")
                + (st.fallback ? "（接口2 空着，用了接口1 的文本）" : "")
                + "，现在共 " + (old.length + fresh.length) + " 条", "ok");
        } catch (e) {
            c.toast(node, "拆分失败：" + (e?.message || e), "err");
        } finally {
            c.setVal(node, "action", "out");
            setBusy(node, false);
        }
    }

    // ------------------------------------------------------------------
    // 导出
    // ------------------------------------------------------------------
    async function onExport(node, mode) {
        const c = C();
        if (node.__tbBusy) return;

        const cards = c.getCards(node).filter((x) => String(x.text || "").trim());
        if (!cards.length) {
            c.toast(node, "卡片里没有可导出的提示词。", "warn");
            return;
        }

        setBusy(node, true);
        try {
            const pick = await c.postJSON("/txt_buchi/pick", {
                mode: "dir", title: mode === "merge" ? "选择导出目录（合并成一个 txt）" : "选择导出目录（每张卡片一个 txt）",
            });
            if (!pick.ok) {
                if (!pick.canceled) c.toast(node, pick.error || "没有选择目录", "warn");
                return;
            }

            setStatus(node, "正在导出…");
            const r = await c.postJSON("/txt_buchi/export", {
                dir: pick.paths[0],
                mode: mode,
                cards: cards.map((x) => ({ name: x.name, text: x.text, source: x.source })),
            });
            if (!r.ok) {
                c.toast(node, "导出失败：" + (r.error || "未知原因"), "err");
                return;
            }
            const sample = (r.files || []).slice(0, 3).join("、");
            c.toast(node, (mode === "merge" ? "合并导出完成：1 个文件\n" : "逐条导出完成：" + r.count + " 个文件\n")
                + sample + (r.files && r.files.length > 3 ? " 等" : "")
                + "\n位置：" + r.dir, "ok");
        } catch (e) {
            c.toast(node, "导出失败：" + (e?.message || e), "err");
        } finally {
            setBusy(node, false);
            refreshStatus(node);
        }
    }

    // ------------------------------------------------------------------
    // 运行后端（只跑后段）
    // ------------------------------------------------------------------
    /**
     * 找出"下游要跑到的终点"（提交时作为 partial_execution_targets）。
     * 优先官方输出节点（SaveImage / PreviewImage 这类 output_node）；
     * 找不到就把下游所有节点都交给后端去挑（后端只会把其中 OUTPUT_NODE 的当终点）；
     * 再没有就退回自己 —— 至少能逐条输出，绝不退化成"全量执行"被无关节点拖垮。
     */
    function downstreamOutputIds(node) {
        // 真正的算法搬到 common 的 C.runTargets 了（2026-10-13）——
        // 它会在**关掉「自动流转」的「图片批量加载」节点上停住**：
        // 那个节点就是终点，不再往它后面走（用户：「关闭就是只到这个节点」）。
        // 起点自己不参与判断，所以在图片节点上点「执行后端」永远能往下走。
        return C().runTargets(node);
    }

    /**
     * 「运行后端」（2026-10-13 用户定稿）。
     *
     * 它和"在 206 下游那个图片节点（如 207）上点「运行前端」"**等价** ——
     * 所以直接复用图片节点那条流水线 `c.runPipeline(work, node)`：
     *   work = 本节点**下游最近**的那个「图片批量加载」（206）。
     * 节奏（逐张 / 逐段 + 自动流转）完全由 206 决定，本节点只负责"供词"：
     *
     *   · 206=逐张（无论自动流转）：每条文本 → 206 前段 + 后段整条走完 → 再下一条
     *   · 206=逐段+自动流转开：逐条收进 206，收齐后一张一张往后段送
     *   · 206=逐段+自动流转关：逐条收进 206 就停；206 里**有图**时再点一次才推后段
     *
     * 下游没有「图片批量加载」时（文本直接接普通采样节点那种工作流），
     * 退回老口径：静音上游、逐条往下游末端提交（见 onGenerateDirect）。
     */
    async function onGenerate(node) {
        const c = C();
        if (node.__tbBusy) return;
        // ★ 多方组（1文本 + K素材图 -> 一次生成 -> 收图）：600 的「运行后端」
        //   和 599/603/597 的运行键走同一套多方配对，出图数完全一致。
        try {
            const group = c.multiGroupFor(node);
            if (group && typeof c.runMultiGroup === "function"
                && await c.runMultiGroup(node, group)) return;
            const miss = c.multiGroupMissingNos ? c.multiGroupMissingNos(node) : [];
            if (miss.length && typeof c.hintPairNos === "function") c.hintPairNos(node, miss);
        } catch (e) { /* 认不出来就走原来的逻辑 */ }
        let work = null;
        try { work = c.nearestDownstreamImageBatch(node); } catch (e) { work = null; }
        if (!work || typeof c.runPipeline !== "function") return onGenerateDirect(node);

        const cards = c.getCards(node);
        if (!cards.length) {
            c.toast(node, "卡片框是空的。先点「处理后文本」或「拆分TXT」。", "warn");
            return;
        }
        try { c.ensurePairPorts(node); c.syncPairFields(node); } catch (e) { /* 忽略 */ }
        try {
            await c.runPipeline(work, node);
        } finally {
            // 流水线跑在图片节点那套界面上，收尾要把它自己的按钮 / 灰态收回来
            setBusy(node, false);
            refreshStatus(node);
            syncGates(node);
        }
    }

    async function onGenerateDirect(node) {
        const c = C();
        if (node.__tbBusy) return;

        const cards = c.getCards(node);
        if (!cards.length) {
            c.toast(node, "卡片框是空的。先点「处理后文本」或「拆分TXT」。", "warn");
            return;
        }

        // 先把「连线 -> 字段」同步一遍（配对关系现在完全由连线决定），
        // 保证后端拿到的 pair_node_id / batch_pair 和界面看到的一致。
        try { c.ensurePairPorts(node); c.syncPairFields(node); } catch (e) { /* 忽略 */ }
        // 没配对时**不再弹提醒条**：状态行本身已经写了「未配对：把本节点的
        // 「配对批量图片」口接到…」（用户 2026-10-13 要求：别随便加莫名其妙的提醒）。
        // 不配对照样能跑：只会把卡片逐张送下游。
        const info = c.pairInfo(node, c.NODE_IMAGE_BATCH);

        // ------------------------------------------------------------------
        // 逐张跑：每张卡片一次独立任务，**一张跑完全流程再跑下一张**。
        //
        // ⚠ 2026-10-12 用户要求（关键）：点「多选 / 全选」出图时，绝不能把 N 条
        //   一次性交给引擎。一次性交 N 条时引擎会把 N 份中间结果全留在缓存里，
        //   显存 / 内存会跟着张数线性涨（100 张能吃掉几十 GB 内存）。
        //   ⇒ 所以配对模式（两边都选了「匹配方式」）也走这条逐张路径。
        //     以前它走的是"只提交一次、引擎按序号自动跑 N 次"（旧 generatePaired），
        //     已按用户要求删除。
        //   有配对节点时，顺带把对方的卡片序号每轮同步推进（图i ↔ 文i）。
        // ------------------------------------------------------------------
        // 顺序一律走 pairCards（勾选优先 + 按配对键排序）—— 和后端同口径，
        // 这样「按名字 / 随机」配出来的顺序，两边才对得上。
        const mineUse = c.pairCards(cards);
        const idxs = mineUse.map((x) => cards.indexOf(x)).filter((i) => i >= 0);
        if (!idxs.length) {
            c.toast(node, "没有选中任何卡片。\n单击卡片 = 单选；按住 Ctrl 再点 = 多选。", "warn");
            return;
        }

        // 对方（图片节点）按同一套口径取序号。
        // 「不配对」时对方有没有卡片**不该拦着本节点跑** —— 只是"有就顺带同步序号"。
        const other = info.other;
        let oCards = [];
        let otherIdxs = [];
        if (other) {
            oCards = c.getCards(other);
            const oUse = c.pairCards(oCards);
            otherIdxs = oUse.map((x) => oCards.indexOf(x)).filter((i) => i >= 0);
            if (!otherIdxs.length && info.mineOn) {
                c.toast(node, "配对的「图片批量加载」节点卡片框是空的，先给它加图。", "warn");
                return;
            }
        }

        let n = otherIdxs.length ? Math.min(idxs.length, otherIdxs.length) : idxs.length;
        // 这一组里**图片最少的那个节点**决定跑几轮 —— 少的那边不能缺图。
        // （多图组合生图：每轮都要同时交出第 k 张，缺一张那一轮就废了。）
        for (const p of c.pairPeers(node)) {
            const cnt = c.pairCards(c.getCards(p)).length;
            if (cnt > 0) n = Math.min(n, cnt);
        }
        const warns = other
            ? c.pairNameWarnings(idxs.slice(0, n).map((i) => cards[i]),
                otherIdxs.slice(0, n).map((i) => oCards[i]), n)
            : [];

        // 只跑后段：静音上游，但**不能静音配对的图片节点**（生图链路靠它供图）。
        // 只沿接口1/接口2 这两根 STRING 线往上静音（见 C.FRONT_INPUT_NAMES）：
        // CLIP 加载器是后段编码要用的，绝不静音（2026-10-12 修：以前用
        // upstreamNodes 全输入深搜，把 CLIP 加载器也静音了，导致空条件出糊图）。
        // 2026-10-18：改用 C.frontMuteFor —— 它在此基础上再减掉"出图链路自己
        // 要用的节点"（同一个 CLIP/模型同时接给 Skill总监 时不会被误静音）。
        // 2026-11-11「按运行起点放行」：本节点是上游 A（下游还有 B）时，
        // 它的「运行后端」属于临近运行，临时放行 B 的接口1 上游链让 Skill总监
        // 再跑一次。放在所有提前 return 之后、try 之前，finally 一定能还原。
        // 必须定义在 mute 之前（下面的静音判断要读它）。
        const nearNodes = c.nearFrontNodes ? (c.nearFrontNodes(node, node) || []) : [];

        // 放行时同样别静音供词上游：被静音的节点会从提交快照里摘掉，
        // 接口1 等于没连线，allow_front 就白设了。接口2 由后端 lazy 兜底。
        const mute = nearNodes.length
            ? []
            : c.frontMuteFor(node, node).filter((x) => x !== other);
        const targets = downstreamOutputIds(node);  // 下游的输出节点

        c.consumeStop();
        setBusy(node, true);
        let done = 0, failed = 0;
        try {
            for (let k = 0; k < n; k++) {
                if (c.isStopped()) break;
                c.setVal(node, "action", "out_one");   // 逐张：本次只输出 card_index 这一条
                c.setVal(node, "card_index", idxs[k]);
                if (otherIdxs.length) c.setVal(other, "card_index", otherIdxs[k]);
                // 这一组的**每个**图片节点：这一轮都走第 k 张 ——
                // 多图组合（图1的人物 + 图2的衣服 + 图3的鞋子）靠它对齐。
                for (const p of c.pairPeers(node)) {
                    if (k < c.getCards(p).length) c.setVal(p, "card_index", k);
                }
                setStatus(node, "运行后端：" + (k + 1) + "/" + n
                    + " （文字 #" + (idxs[k] + 1)
                    + (otherIdxs.length ? " ↔ 图 #" + (otherIdxs[k] + 1) : "") + "）");

                const res = await c.submit(node, targets, mute);
                const pid = res?.prompt_id;
                if (!pid) {
                    c.toast(node, "第 " + (k + 1) + " 条提交失败："
                        + (res?.error?.message || res?.error || "后端没有接受这个任务"), "err");
                    failed++;
                    break;
                }
                const rec = await c.waitFor(pid, 900000);
                if (!rec) {
                    if (c.isStopped()) break;
                    c.toast(node, "第 " + (k + 1) + " 条等待超时。", "warn");
                    failed++;
                    break;
                }
                if (rec?.status?.status_str === "error") {
                    c.toast(node, "第 " + (k + 1) + " 条执行出错，已停下。\n详见 ComfyUI 控制台。", "err");
                    failed++;
                    break;
                }
                done++;
            }
        } catch (e) {
            c.toast(node, "生图中断：" + (e?.message || e), "err");
        } finally {
            c.setVal(node, "action", "out");   // 还原：逐张循环临时把它改成了 out_one
            if (c.clearNearFront) c.clearNearFront(nearNodes);  // 还原放行标记
            setBusy(node, false);
            refreshStatus(node);
            const tail = [];
            if (other && idxs.length !== otherIdxs.length) {
                tail.push("配对数量不一样：文字 " + idxs.length + " / 图 " + otherIdxs.length
                    + "，已按少的来（" + n + "）");
            }
            if (warns.length) tail.push(...warns);
            const extra = tail.length ? "\n" + tail.join("\n") : "";
            if (c.consumeStop()) {
                c.toast(node, "已停止。已完成 " + done + " 条。" + extra, "warn");
            } else if (failed === 0 && done > 0) {
                c.toast(node, "完成：" + done + " 条。" + extra, tail.length ? "warn" : "ok");
            }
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

    /** ＋：在最后面加一张空白卡片（手动敲提示词用）。 */
    function onAddCard(node) {
        const c = C();
        const cards = c.getCards(node);
        cards.push({
            id: c.newId(), name: "", text: "", source: "text",
            path: "", selected: false,
        });
        c.setCards(node, cards);
        syncPlan(node);
        refresh(node);
        try { if (node.__tbList) node.__tbList.scrollTop = node.__tbList.scrollHeight; } catch (e) { /* 忽略 */ }
    }

    /** －：删掉最后一张卡片。 */
    function onDelLast(node) {
        const c = C();
        const cards = c.getCards(node);
        if (!cards.length) {
            c.toast(node, "已经没有卡片了。", "info");
            return;
        }
        const gone = cards[cards.length - 1];
        cards.pop();
        if (gone && gone.id === node.__tbZoomId) node.__tbZoomId = null;   // 正展开着它就先收起
        c.setCards(node, cards);
        syncPlan(node);
        refresh(node);
    }

    /**
     * 清空全部：**点了就清**（用户 2026-10-09 要求）——
     * 不弹确认框、也不弹"已清空全部 N 条"提示。清完状态栏的"共 N 条"自己会变成 0。
     */
    async function onClear(node) {
        const c = C();
        if (!c.getCards(node).length) return;       // 本来就是空的：当没点，静默返回
        node.__tbZoomId = null;
        c.setCards(node, []);
        // 卡片清光了 -> 配对计划也得跟着清，免得后端白跑一趟才回退（同图片节点）。
        syncPlan(node);
        refresh(node);
    }

    // ------------------------------------------------------------------
    // 卡片复制 / 粘贴（Ctrl+C / Ctrl+V）
    // ------------------------------------------------------------------
    // 用户 2026-10-18 要求：「点击节点中的卡片，然后 ctrl+c 可以执行复制粘贴」。
    // 约定（跟图片节点同一套判定，免得两边抢键盘）：
    //   · 最后一下鼠标落在**卡片框里** → Ctrl+C 复制卡片（勾选优先，其次最近点过那张）；
    //     落在画布 / 节点边框上 → **不抢**，原样交给 ComfyUI 复制节点。
    //   · 剪贴板里同时写纯文本 —— 粘到记事本 / 聊天窗口就是几行提示词。
    //   · 粘回来时插在「最后一张选中的卡」后面（一条都没选就接在末尾），新卡自动选中。
    //   · 从别处复制的纯文字粘进卡片框 = 新建一条卡片。
    //   · 粘节点（含 nodes/links 的 JSON）和图片地址（图片节点复制的）一律放行。
    let TEXT_CLIP = null;                 // { plain, cards: [{name,text,source}] }
    let CLIP_BOUND = false;
    let CLIP_LAST_HIT = "canvas";         // "panel" | "canvas"

    function isTextInput(el) {
        try {
            const t = String(el?.tagName || "").toUpperCase();
            if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") return true;
            if (el?.isContentEditable) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    }

    /** 事件发生在这个面板里 → 返回对应的文本节点（图片节点的面板返回 null，不归我们管）。 */
    function nodeUnderEvent(e) {
        try {
            const panel = e.target && e.target.closest ? e.target.closest(".tb-panel") : null;
            if (!panel) return null;
            const ns = (app.graph && app.graph._nodes) || [];
            for (const n of ns) {
                if (n && n.__tbPanel === panel
                    && String(n.type || n.comfyClass || "") === NODE_TYPE) return n;
            }
        } catch (err) { /* 忽略 */ }
        return null;
    }

    /** 抄哪几条：勾选优先，其次"最近点过的那张"；都没有就不抢键盘。 */
    function copyTargetCards(node) {
        const cards = C().getCards(node) || [];
        const sel = cards.filter((x) => x.selected);
        if (sel.length) return sel;
        const last = cards.find((x) => x.id === node.__tbLastCardId);
        return last ? [last] : [];
    }

    function copyTextCards(node, cards) {
        const plain = cards.map((x) => String(x.text || "")).join("\n");
        TEXT_CLIP = {
            plain: plain,
            cards: cards.map((x) => ({
                name: String(x.name || ""),
                text: String(x.text || ""),
                source: String(x.source || "text"),
            })),
        };
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(plain).catch(() => { /* 没授权就算了，粘回来仍可用 */ });
            }
        } catch (e) { /* 忽略 */ }
        C().toast(node, "已复制 " + cards.length + " 条提示词"
            + "（在卡片框里 Ctrl+V 粘回来；粘到别处就是纯文本）", "ok");
    }

    function pasteTextCards(node, plain) {
        const c = C();
        const cards = c.getCards(node);
        const norm = (s) => String(s == null ? "" : s).replace(/\r\n/g, "\n").replace(/\s+$/, "");
        const txt = String(plain == null ? "" : plain);

        let incoming = null;
        if (TEXT_CLIP && norm(txt) === norm(TEXT_CLIP.plain)) {
            incoming = TEXT_CLIP.cards.map((x) => ({ name: x.name, text: x.text, source: x.source }));
        } else if (txt.trim()) {
            incoming = [{ name: "", text: txt, source: "text" }];
        }
        if (!incoming || !incoming.length) return false;

        // 插在哪：最后一张选中的卡后面；一条都没选就接在末尾
        let at = cards.length;
        for (let i = cards.length - 1; i >= 0; i--) {
            if (cards[i] && cards[i].selected) { at = i + 1; break; }
        }
        const fresh = incoming.map((x) => ({
            id: c.newId(),
            name: x.name || "",
            text: String(x.text || ""),
            source: x.source || "text",
            path: "",
            selected: true,          // 粘上来就是选中的：马上能挪位 / 再复制
        }));
        cards.forEach((x) => { x.selected = false; });
        cards.splice(at, 0, ...fresh);
        c.setCards(node, cards);
        syncPlan(node);              // 卡片集合变了 → 配对计划重算，否则新卡轮不到出图
        refresh(node);
        try {
            const el = node.__tbList?.querySelector('[data-card="' + fresh[0].id + '"]');
            if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
        } catch (e) { /* 忽略 */ }
        return true;
    }

    function ensureClipHooks() {
        if (CLIP_BOUND) return;
        CLIP_BOUND = true;

        // 记"最后一下按在哪儿"：卡片框 / 画布。判定跟图片节点同款，两边互不干扰。
        document.addEventListener("pointerdown", (e) => {
            try {
                const panel = e.target && e.target.closest ? e.target.closest(".tb-panel") : null;
                CLIP_LAST_HIT = panel ? "panel" : "canvas";
            } catch (err) { CLIP_LAST_HIT = "canvas"; }
        }, true);

        document.addEventListener("keydown", (e) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            if (String(e.key || "").toLowerCase() !== "c") return;
            if (isTextInput(e.target)) return;               // 展开大框里打字时的复制留给浏览器
            if (CLIP_LAST_HIT !== "panel") return;           // 点画布 / 节点边框 → 让 ComfyUI 复制节点
            const node = nodeUnderEvent(e);
            if (!node) return;
            const cards = copyTargetCards(node);
            if (!cards.length) return;
            e.preventDefault();
            e.stopPropagation();
            copyTextCards(node, cards);
        }, true);

        document.addEventListener("paste", (e) => {
            if (isTextInput(e.target)) return;               // 输入框里的粘贴留给浏览器
            if (e.defaultPrevented) return;                  // 图片节点已经收过了
            if (CLIP_LAST_HIT !== "panel") return;
            const cd = e.clipboardData;
            if (!cd) return;
            if (cd.files && cd.files.length) return;         // 贴图交给图片节点的粘贴
            let txt = "";
            try { txt = String(cd.getData("text/plain") || ""); } catch (err) { txt = ""; }
            if (!txt) return;
            // 粘节点：ComfyUI 把节点 JSON 塞进 text/plain，里面可能带本插件地址 → 放行
            if (/"nodes"\s*:/.test(txt) && /"links"\s*:/.test(txt)) return;
            // 图片节点复制的是"一行一个 /view?… 地址" → 放行给它自己处理
            if (/^https?:\/\/\S*\/view\?/m.test(txt)) return;
            const node = nodeUnderEvent(e);
            if (!node) return;
            e.preventDefault();
            e.stopPropagation();
            pasteTextCards(node, txt);
        });
    }

    // ------------------------------------------------------------------
    // 注册（V43：app 晚到时等待重试，不再整份 return）
    // ------------------------------------------------------------------
    function installExtension() {
        if (!app) return false;
        app.registerExtension({
        name: "TxtBuchi.TextBatch",

        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            const c = window.TxtBuchiCommon;
            if (!c) {
                console.error("[batch-Buchi 文本] 公共模块未加载，本节点界面不可用。");
                return;
            }
            // 节点被删时自动拆掉别人指向它的配对（幂等）
            c.installGraphHooks?.(app);
            ensureClipHooks();                 // Ctrl+C / Ctrl+V 复制粘贴卡片（全局只绑一次）
            c.installSizeMenu?.(nodeType);     // 右键「恢复自动高度」（手动尺寸的回头路）

            c.chainCallback(nodeType.prototype, "onNodeCreated", function () {
                const node = this;
                try {
                    hideNative(node);
                    c.ensurePairPorts(node);   // 新加的口（配对输出）—— 老节点按需补上
                    buildPanel(node);
                } catch (e) {
                    console.warn("[batch-Buchi 文本] 建立界面失败", e);
                }
            });

            // 水印：只有这个节点被选中时才显示，点节点以外任何地方就消失
            c.chainWatermarkHooks(nodeType);
            // 别让别的插件（Easy-Use 的全局钩子）在本节点上自动画那张图片预览
            c.chainNoCanvasPreview(nodeType);

            c.chainCallback(nodeType.prototype, "onConfigure", function () {
                const node = this;
                try {
                    hideNative(node);
                    migrateInputNames(node);        // 旧工作流的旧输入名 -> 新名
                    c.ensurePairPorts(node);        // 新加的口（配对输出）—— 老节点按需补上
                    if (!node.__tbBuilt) buildPanel(node);
                    // 把存下来的设置同步回界面控件
                    setTimeout(() => {
                        try {
                            if (node.__tbSplitSel) node.__tbSplitSel.value = c.getVal(node, "split_mode", "smart");
                            if (node.__tbSep) node.__tbSep.value = c.getVal(node, "custom_sep", "|");
                            if (node.__tbDedup) node.__tbDedup.checked = c.getVal(node, "dedup", true) !== false;
                            if (node.__tbSep && node.__tbSplitSel) {
                                node.__tbSep.style.display = node.__tbSplitSel.value === "custom" ? "" : "none";
                            }
                        } catch (e) { /* 忽略 */ }
                        // 连线都接好了再核一遍按钮能不能点
                        syncGates(node);
                        refresh(node);
                    }, 0);
                } catch (e) { /* 忽略 */ }
            });

            // 连线接上/拔掉 -> 立刻刷新那两个按钮的状态 + 重算配对组。
            // 配置工作流时连线可能是"先接节点、后补 link"，所以再补一次延迟核对。
            c.chainCallback(nodeType.prototype, "onConnectionsChange", function () {
                const node = this;
                try { syncGates(node); } catch (e) { /* 忽略 */ }
                try { c.syncPairFields(node); } catch (e) { /* 忽略 */ }
                try { node.__tbGroupSync?.(); } catch (e) { /* 忽略 */ }
                try {
                    setTimeout(() => {
                        try { syncGates(node); } catch (e) { /* 忽略 */ }
                        try { node.__tbGroupSync?.(); } catch (e) { /* 忽略 */ }
                    }, 0);
                } catch (e) { /* 忽略 */ }
            });

            c.chainCallback(nodeType.prototype, "onResize", function () {
                const node = this;
                try { c.updateNodeHeight(node, node.__tbPanel); } catch (e) { /* 忽略 */ }
            });

            c.chainCallback(nodeType.prototype, "onRemoved", function () {
                c.stopOnRemoved(this);
            });
        },

        // 工作流加载完（连线都恢复了）再把本节点的按钮状态核一遍 ——
        // onConfigure 那会儿连线可能还没接上，光靠它会误判成"没接线"。
        loadedGraphNode(node) {
            if (!node) return;
            try {
                if (String(node.type || node.comfyClass || "") !== NODE_TYPE) return;
                migrateInputNames(node);   // 老工作流接口1 旧名 -> 「文本处理」
                syncGates(node);
            } catch (e) { /* 忽略 */ }
        },
    });
        console.log("[batch-Buchi] 文本批量处理 前端扩展已加载(V2 · app晚到重试)");
        return true;
    }
    if (!installExtension()) {
        let waited = 0;
        const timer = setInterval(() => {
            app = window.comfyAPI?.app?.app || window.app || app;
            if (installExtension()) clearInterval(timer);
            else if (++waited >= 200) {
                clearInterval(timer);
                console.error("[batch-Buchi 文本] 等了 20 秒仍找不到 app 实例，前端扩展未启用。");
            }
        }, 100);
    }
})();
