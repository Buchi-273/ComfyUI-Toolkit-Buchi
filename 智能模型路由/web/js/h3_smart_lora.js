// h3_smart_lora.js —— H3 智能 LoRA 加载器 前端扩展 V25(减少槽位=真删除)
//
// 【V25 变化】(用户 2026-10-07 要求:减少槽位不能只是"减少",必须"删除")
//   起因:用户减少某个槽后,把该槽里的 lora 文件删了,节点就一直报错 ——
//   因为"减少"当时只是把末槽**藏起来**,数据还留在控件里,提交时照样带上这个
//   已经不存在于磁盘的 lora 名,ComfyUI 校验候选列表直接报 "value not in list"。
//   现在「− 减少lora」= **删掉末槽**:槽里的 lora/权重/触发词/说明一并清成默认值
//   (加回来是空槽)。另外打开老工作流时会自动把"超出槽数"的脏槽清干净
//   (onConfigure + tick 巡检双保险),已经坏掉的档不用重新拖节点。
//
// 【V23 变化】选择器从「两级」升级成「**按文件夹任意层级逐层下钻**」(用户 2026-10-04 要求)。
//   起因:后端原来只按**第一层**目录分桶,所以 Krea2_LoRA\Krea2-功能\滑块\ 里那二十多个
//   文件全平铺在一个列表里,越深层越乱。现在后端给一棵真正的目录树,这边:
//   · 顶部面包屑「全部 › Krea2_LoRA › Krea2-功能」,点哪一段回到哪一层;
//   · 每一层先列子文件夹(带 📁 和递归文件数),再列本层直属文件;
//   · 打开时直接落到当前值所在的那一层,不用自己再点进去;
//   · 「刷新清单」保留,并且会留在你原来待的那一层(那层被删了才往上退)。
//   兜底:万一 ComfyUI 没重启、后端返回的还是老结构,前端会现搭一棵一层树,不至于空掉。
//
// 【V22 变化】选择弹层标题栏右侧加「刷新清单」按钮(用户 2026-10-04 要求):
//   清单是**打开那一刻**从磁盘抓的快照,你在文件夹里挪动/改名/加删文件后它不会自己变
//   —— 新的文件搜不到、删掉的还在列表里。这个按钮强制重读磁盘并原地重绘当前层级。
//   刷新后**不关闭弹层**,原来停在分类列表就还在列表、停在某个分类里就还在那个分类。
//
// 【V21 变化】只解决两个体验问题,选择器当时是「先选分类 → 再选文件」两级:
//   · 点击弹层以外**任意位置**即关闭(改成全屏透明遮罩,不再依赖事件冒泡);
//   · 打开时强制重新拉清单(后端带 force 重扫磁盘)—— 你在 lora 文件夹里挪动/改名后即时同步。
//   (V20 曾把选择器改成「平铺 + 筛选框」,用户不要,已撤销。)
//
// 【V19 重构】和「智能路由节点」同构:把 10 槽 × 6 个数据控件全部隐藏,
//   用一块 DOM 面板自绘「开关 / 序号 / lora名(两级选择)/ 配置键(展开)」的手风琴结构。
//   数据控件**名字不变、序列化不变**,后端按名字取值 —— 旧工作流按 INPUT_TYPES
//   顺序恢复,完全不受影响。
//   为什么要这么改?用户 2026-10-04 要求:每行「开关 → 序号 → lora名 → 配置键(点展开)」,
//   展开后是「权重 + 触发词 + 说明」。原生控件只能顺序堆叠,插不进自定义展开按钮,
//   只有 DOM 面板能做到。
//
// 【V18 及之前的保留能力】
//   · 槽位数量可增减(1~10),减少 = **真删除**末槽(槽内 lora/权重/触发词/备注一并清空)
//     (V25 改:原来只隐藏、数据留着,一旦槽里那个 lora 文件被删掉,
//      残留的名字会让 ComfyUI 校验报 "value not in list",节点一直排队失败。)
//   · 多选开关:每个 LoRA 独立开关,可同时开多个(与路由节点的单选不同)
//   · 序号排序:改某行序号 → 整行移动到目标位,其余顺移,序号归位 1..N
//   · 选中 LoRA 自动从 lora_notes.json 回填触发词 + 说明;手工改字防抖写回文档
//   · 触发词实时注入导演台提示词框(V11 起)
//   · 水印:文案在后端,前端只显示 + 独立复算校验(V15 A/B)
//   · lora名下拉 = 两级选择器(先选分类文件夹,再选文件),与路由节点一致
//
// 只操作本插件自己的节点,不改 ComfyUI 核心与其他节点。
(function () {
    "use strict";

    const app = window.comfyAPI?.app?.app;
    const api = window.comfyAPI?.api?.api;
    if (!app) {
        console.error("[H3 智能LoRA] 找不到 window.comfyAPI,扩展未启用。");
        return;
    }

    const NODE_TYPE = "H3SmartLoRALoader";
    const MAX_LORA = 15;
    // 每个槽位 6 个数据控件(与后端 INPUT_TYPES 完全一致,顺序也一致 —— 不能动!)
    const DATA_BASES = ["order", "lora_name", "strength_model", "enable_lora", "manual_trigger", "manual_notes"];
    const TICK_MS = 500;
    const SAVE_DEBOUNCE_MS = 900;

    // ==================================================================
    // 基础工具
    // ==================================================================
    function findWidget(node, name) {
        return node.widgets?.find((w) => w.name === name);
    }
    function chain(o, p, cb) {
        if (!o) return;
        const orig = o[p];
        o[p] = function () {
            let r;
            if (typeof orig === "function") r = orig.apply(this, arguments);
            try { cb.apply(this, arguments); } catch (e) { console.warn("[H3 智能LoRA]", e); }
            return r;
        };
    }
    function domWidth(node) {
        return Math.max(200, (node.size?.[0] || 320) - 30);
    }
    // 读后端响应为 JSON;拿不到(405/404)给一句人能看懂的中文提示 —— 不再抛 JSON 天书。
    function readJsonResp(r) {
        return r.text().then((t) => {
            const body = String(t || "").trim();
            try { return JSON.parse(body); }
            catch (e) {
                const head = body.slice(0, 120);
                if (r.status === 404 || r.status === 405 || /^[45]\d\d:/.test(head)) {
                    throw new Error(
                        `接口不存在(HTTP ${r.status})。本插件新增了模板库接口 —— `
                        + `请【完全关闭并重启 ComfyUI 服务端】后再试(只刷新浏览器不够)。`
                    );
                }
                throw new Error(`服务端返回的不是 JSON(HTTP ${r.status}):${head}`);
            }
        });
    }
    function apiJson(url, body) {
        return api.fetchApi(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        }).then(readJsonResp);
    }
    function markDirty(node) {
        try { const g = node?.graph || app?.graph; if (g && typeof g.change === "function") g.change(); } catch (e) { /* 忽略 */ }
    }

    // ==================================================================
    // 水印(与路由节点同构:文案在后端,前端只显示 + 独立复算校验)
    // ==================================================================
    function djb2(str) {
        const bytes = new TextEncoder().encode(str);
        let h = 5381;
        for (let i = 0; i < bytes.length; i++) h = ((((h << 5) + h) >>> 0) + bytes[i]) >>> 0;
        return h;
    }
    function applyWatermark(node, p) {
        if (!p || !p.text) { node.__h3WmBad = true; node.__h3WmText = "⚠ 水印未下发(接口无响应)"; return; }
        const expect = parseInt(String(p.expect_hash || "").replace(/^0x/i, ""), 16);
        const actual = djb2(p.text);
        const ok = Number.isFinite(expect) ? (actual === expect) : !!p.ok;
        if (ok) { node.__h3WmBad = false; node.__h3WmText = "🔒 " + p.text; return; }
        node.__h3WmBad = true;
        node.__h3WmText = "⚠ 水印校验失败——此文件被修改过,请勿使用";
        if (!node.__h3WmLogged) {
            node.__h3WmLogged = true;
            console.error("%c[H3 智能LoRA] ⚠⚠⚠ 水印校验失败 ⚠⚠⚠",
                "color:#fff;background:#c00;font-weight:bold;font-size:14px;padding:2px 6px");
            console.error("[H3 智能LoRA] 后端下发文案:", JSON.stringify(p.text),
                "期望哈希", p.expect_hash, "实际哈希", "0x" + actual.toString(16));
        }
    }
    function fetchWatermark(node) {
        if (!api || node.__h3WmAsked) return;
        node.__h3WmAsked = true;
        apiJson("/h3_watermark", {}).then((d) => applyWatermark(node, d && d.watermark))
            .catch(() => applyWatermark(node, null))
            .finally(() => { try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ } });
    }
    // ---------- 水印可见性:「只有点这个节点才显示」----------
    // 用户 2026-10-08 定的规矩(以后所有插件统一按这个来):
    //   点这个节点 -> 面板最下方显示水印;点节点以外任何地方 -> 水印消失。
    // 用 visibility 而不是 display:display:none 会让元素不占位,节点高度就会
    // 因为"点了别处"缩一下、点回来再长一下,那看着很晃,也不好用。
    // visibility:hidden 仍然占着那块地方,节点高度一动不动。
    // 判据是"节点有没有被选中"。核心库选中/取消选中时分别会调节点自己的
    // onSelected / onDeselected(已在本机前端源码里核实),挂这两个钩子就够了。
    function nodeSelected(node) {
        try {
            const canvas = app?.canvas;
            if (!canvas) return false;
            if (canvas.selected_nodes && canvas.selected_nodes[node.id]) return true;
            if (canvas.selectedItems && typeof canvas.selectedItems.has === "function"
                && canvas.selectedItems.has(node)) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    }
    function showWatermark(node, on) {
        node.__h3WmOn = !!on;
        const el = node.__h3WmEl;
        if (el && el.style) el.style.visibility = on ? "" : "hidden";
    }
    function syncWatermark(node) { showWatermark(node, nodeSelected(node)); }

    /** 「点这个节点」也包括点它面板上的地方:先补一次选中,水印才会跟着出来。
     *  用捕获阶段 —— 面板里的控件自己 stopPropagation 了,冒泡阶段收不到。
     *  这里绝不能 stopPropagation,否则控件就点不动了。 */
    function bindPanelSelect(node, root) {
        if (!root || root.__h3SelBound) return;
        root.__h3SelBound = true;
        root.addEventListener("pointerdown", () => {
            try {
                const canvas = app?.canvas;
                if (canvas?.selectNode && !nodeSelected(node)) canvas.selectNode(node);
            } catch (e) { /* 忽略 */ }
        }, { capture: true });
    }

    function mkWatermark(node) {
        const el = document.createElement("div");
        el.className = "h3-watermark";
        el.textContent = node.__h3WmText || "水印加载中…";
        el.style.cssText = [
            "margin-top:6px", "padding-top:5px",
            "border-top:1px dashed rgba(240,180,41,0.35)",
            "text-align:center", "font-size:11px", "font-weight:700",
            "letter-spacing:0.3px", "user-select:none",
            "word-break:break-all", "overflow-wrap:anywhere",
            "color:" + (node.__h3WmBad ? "#ff5b5b" : "#f0b429"),
        ].join(";");
        // 记到节点上,供 onSelected / onDeselected 改显隐;
        // 面板每次重绘都会重建这个元素,所以这里必须按当前选中状态定一次。
        node.__h3WmEl = el;
        syncWatermark(node);
        return el;
    }

    // 面板顶部一行提示(取代浏览器 alert);3.2 秒后自动消失。不动面板 innerHTML,
    // 以免打字到一半被重绘抢走焦点。
    function flash(node, msg, bad) {
        if (!node) return;
        let t = node.__h3Toast;
        if (!t) {
            t = document.createElement("div");
            t.style.cssText = [
                "position:fixed", "left:50%", "transform:translateX(-50%)", "bottom:18px", "z-index:99998",
                "max-width:60vw", "padding:6px 12px", "border-radius:6px", "font-size:12px",
                "box-shadow:0 6px 18px rgba(0,0,0,0.4)", "pointer-events:none",
            ].join(";");
            document.body.appendChild(t);
            node.__h3Toast = t;
        }
        t.textContent = String(msg || "");
        t.style.background = bad ? "rgba(160,40,40,0.92)" : "rgba(60,120,70,0.92)";
        t.style.color = "#fff";
        t.style.display = "block";
        clearTimeout(node.__h3ToastTimer);
        node.__h3ToastTimer = setTimeout(() => { if (t) t.style.display = "none"; }, 3200);
    }

    // ==================================================================
    // 小型 DOM 控件
    // ==================================================================
    const INP_CSS = [
        "box-sizing:border-box", "width:100%", "font-size:11px", "font-family:inherit",
        "color:#e2e8f0", "background:#15171e",
        "border:1px solid transparent", "border-radius:6px", "padding:5px 8px", "outline:none",
    ].join(";");
    function stopKeys(el) {
        el.addEventListener("keydown", (e) => e.stopPropagation());
        el.addEventListener("keyup", (e) => e.stopPropagation());
    }
    function mkInput(node, value, onInput, onChange) {
        const el = document.createElement("input");
        el.type = "text";
        el.value = value == null ? "" : value;
        el.style.cssText = INP_CSS;
        el.addEventListener("input", () => onInput && onInput(el.value));
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        stopKeys(el);
        return el;
    }
    function mkTextarea(node, value, rows, onInput) {
        const el = document.createElement("textarea");
        el.value = value == null ? "" : value;
        el.rows = rows || 2;
        el.style.cssText = INP_CSS + ";resize:vertical;min-height:34px";
        el.addEventListener("input", () => onInput && onInput(el.value));
        stopKeys(el);
        return el;
    }
    function mkNumber(node, value, step, onInput, onChange) {
        const el = document.createElement("input");
        el.type = "number";
        el.step = step || "0.01";
        el.value = value == null ? "" : value;
        el.style.cssText = INP_CSS;
        el.addEventListener("input", () => onInput && onInput(el.value));
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        stopKeys(el);
        return el;
    }
    // 序号用「下拉选位次」,而不是数字输入框。原因:数字框必须失焦/回车才提交,
    // 且提交后序号会归位,用户会感觉"数字改不了、顺序没变化";
    // 下拉点一下选目标位次即生效,不用打字,也不会被面板重绘打断。
    function mkSelect(value, options, onChange) {
        const el = document.createElement("select");
        el.style.cssText = INP_CSS + ";cursor:pointer;color-scheme:light dark;padding:2px 1px";
        for (const o of options) {
            const op = document.createElement("option");
            op.value = String(o.val);
            op.textContent = String(o.label);
            // 下拉"弹出的选项文字"要纯黑底白,否则深色主题下会白字白底、看不清
            op.style.cssText = "color:#000;background:#fff";
            if (String(o.val) === String(value)) op.selected = true;
            el.appendChild(op);
        }
        el.addEventListener("change", () => onChange && onChange(el.value));
        stopKeys(el);
        return el;
    }
    function mkButton(label, primary, onClick) {
        const b = document.createElement("button");
        b.textContent = label;
        b.style.cssText = [
            "cursor:pointer", "padding:3px 6px", "font-size:11px", "font-family:inherit",
            "border-radius:5px", "white-space:nowrap", "color:inherit",
            "border:1px solid " + (primary ? "#534AB7" : "rgba(127,119,221,0.55)"),
            "background:" + (primary ? "#534AB7" : "transparent"),
            primary ? "color:#fff" : "",
        ].join(";");
        b.addEventListener("click", onClick);
        return b;
    }
    function mkLabelRow(text, el) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:flex-start;gap:6px;margin-bottom:4px";
        const lb = document.createElement("div");
        lb.textContent = text;
        lb.style.cssText = "flex:0 0 48px;font-size:10px;opacity:.75;padding-top:3px;user-select:none";
        const box = document.createElement("div");
        box.style.cssText = "flex:1 1 auto;min-width:0";
        box.appendChild(el);
        row.appendChild(lb); row.appendChild(box);
        return row;
    }

    // ==================================================================
    // lora 两级选择器(先选分类文件夹,再选文件) —— 与路由节点同构
    // 分类 = lora 目录下的一级子文件夹;每类后面的架构名由后端探测给出。
    //
    // V21 只加两件事(用户 2026-10-04):
    //   · 打开时**强制重新拉清单**(带 force 参数)—— 你在文件夹里挪动/改名后即时同步
    //     (原来清单被永久存在 node 上,节点不重建就永远不更新,这是"改了文件夹不更新"的真因);
    //   · 点击弹层以外**任意位置**即关闭(全屏透明遮罩,不依赖事件冒泡,最稳)。
    //
    // V23 变化(用户 2026-10-04):分类改成**任意层级逐层下钻**。
    //   原来只拆第一层目录,于是 Krea2_LoRA\Krea2-功能\滑块\ 里那二十多个文件
    //   全平铺在一个列表里,越深层越乱。现在后端给的是一棵真正的目录树
    //   (每层节点有 dirs/files/count),这边按面包屑 + 目录项逐层点进去。
    // ==================================================================
    const PICK_URL = { lora: "/h3_picks/loras" };
    // force=true 时忽略本地缓存,强制重新向服务端要最新清单(反映文件夹里的改动)
    // V23:整份响应存上去(不只是 groups),因为多级下钻要靠 root 这棵树。
    // 兼容旧后端:万一 ComfyUI 没重启、返回的还是没有 root 的老结构,
    // 这里用 groups 现搭一棵只有一层的树,不至于整个选择器空掉。
    function ensurePickData(node, kind, force) {
        const key = `__h3Pick_${kind}`;
        if (!force && node[key]) return Promise.resolve(node[key]);
        if (node[key + "_promise"]) return node[key + "_promise"];
        const p = apiJson(PICK_URL[kind], { force: force ? 1 : 0 }).then((d) => {
            node[key] = normPickResp(d);
            delete node[key + "_promise"];
            return node[key];
        }).catch(() => { node[key] = normPickResp(null); delete node[key + "_promise"]; return node[key]; });
        node[key + "_promise"] = p;
        return p;
    }
    // 把后端响应规整成 {root, groups, total}。root 是虚拟根(id 为空串)。
    function normPickResp(d) {
        const groups = (d && Array.isArray(d.groups)) ? d.groups : [];
        let root = (d && d.root) ? d.root : null;
        if (!root || !Array.isArray(root.dirs)) {
            // 老后端:只有一层 groups,现搭一棵一层树兜底
            root = {
                id: "", label: "全部", dirs: [], files: [], all: [], count: 0,
                family: "", family_display: "",
            };
            for (const g of groups) {
                if (g.id === "（根目录）") { root.files = root.files.concat(g.files || []); continue; }
                root.dirs.push(g);
            }
            root.all = groups.reduce((a, g) => a.concat(g.files || []), []);
            root.count = root.all.length;
        }
        return { root: root, groups: groups, total: (d && d.total) || root.count || 0 };
    }
    // 按 id 在树里找节点(找不到返回 null)。id 是完整相对路径,反斜杠拼。
    function pickFindNode(tree, id) {
        if (!tree || !tree.root) return null;
        if (!id) return tree.root;
        let node = tree.root;
        for (const seg of String(id).split("\\")) {
            if (!seg) continue;
            let nxt = null;
            for (const d of node.dirs || []) if (d.label === seg) { nxt = d; break; }
            if (!nxt) return null;
            node = nxt;
        }
        return node;
    }
    // 当前值落在哪个目录节点的 id 里(用于打开时自动定位 + 面包屑高亮)
    function pickDirOfFile(tree, fileName) {
        const n = String(fileName || "").replace(/\//g, "\\");
        if (!n) return "";
        const stack = [tree?.root].filter(Boolean);
        while (stack.length) {
            const nd = stack.pop();
            for (const f of nd.files || []) {
                if (f.name === n) return nd.id || "";
            }
            for (const d of nd.dirs || []) stack.push(d);
        }
        return "";
    }
    // 彻底关掉某节点的选择器(移除弹层 + 遮罩 + 键盘监听)
    function closePicker(node) {
        try { if (node.__h3Picker) node.__h3Picker.remove(); } catch (e) { /* 忽略 */ }
        try { if (node.__h3PickerMask) node.__h3PickerMask.remove(); } catch (e) { /* 忽略 */ }
        if (node.__h3PickerKey) {
            try { document.removeEventListener("keydown", node.__h3PickerKey, true); } catch (e) { /* 忽略 */ }
            node.__h3PickerKey = null;
        }
        node.__h3Picker = null;
        node.__h3PickerMask = null;
        node.__h3PickerOwner = null;
    }
    function _parseWeightHint(raw) {
        if (raw == null) return null;
        const s = String(raw).trim();
        if (!s) return null;
        const mRange = s.match(/(-?\d+(?:\.\d+)?)\s*[-~～至到]\s*(-?\d+(?:\.\d+)?)/);
        if (mRange) {
            const a = parseFloat(mRange[1]), b = parseFloat(mRange[2]);
            if (Number.isFinite(a) && Number.isFinite(b)) return Math.round(((a + b) / 2) * 100) / 100;
        }
        const mNum = s.match(/-?\d+(?:\.\d+)?/);
        if (mNum) {
            const v = parseFloat(mNum[0]);
            if (Number.isFinite(v)) return v;
        }
        return null;
    }
    function applyBatchLoras(node, list, dropMeta = null) {
        if (!Array.isArray(list) || !list.length) return;
        let count = getCount(node);
        const norm = (s) => String(s || "").replace(/\\/g, "/").toLowerCase();
        const existing = new Set();
        for (let i = 1; i <= count; i++) {
            const v = String(findWidget(node, `lora_name_${i}`)?.value || "");
            if (v && v !== "None") existing.add(norm(v));
        }
        let added = 0, skippedDup = 0, skippedFull = 0;
        for (const item of list) {
            if (!item || item === "None") continue;
            if (existing.has(norm(item))) { skippedDup++; continue; }
            let targetSlot = 0;
            for (let i = 1; i <= count; i++) {
                const v = String(findWidget(node, `lora_name_${i}`)?.value || "");
                if (!v || v === "None") { targetSlot = i; break; }
            }
            if (!targetSlot) {
                if (count >= MAX_LORA) { skippedFull++; continue; }
                count += 1;
                setCount(node, count);
                targetSlot = count;
            }
            const wName = findWidget(node, `lora_name_${targetSlot}`);
            if (wName) {
                wName.value = item;
                if (typeof wName.callback === "function") try { wName.callback(item); } catch {}
            }
            const wEn = findWidget(node, `enable_${targetSlot}`);
            if (wEn) wEn.value = false;
            if (dropMeta && typeof dropMeta === "object") {
                const wVal = _parseWeightHint(dropMeta.weight);
                if (wVal !== null) {
                    const wStr = findWidget(node, `strength_model_${targetSlot}`);
                    if (wStr) wStr.value = wVal;
                }
                const trig = String(dropMeta.trigger || "").trim();
                if (trig) {
                    const slotIdx = targetSlot;
                    fillWidget(node, slotIdx, "manual_trigger", trig);
                    setTimeout(() => {
                        const cur = String(findWidget(node, `manual_trigger_${slotIdx}`)?.value || "").trim();
                        if (!cur) {
                            fillWidget(node, slotIdx, "manual_trigger", trig);
                            renderPanel(node);
                        }
                    }, 220);
                }
            }
            existing.add(norm(item));
            added++;
        }
        renderPanel(node);
        updateHeight(node);
        const msg = [`已批量填入 ${added} 个 LoRA（默认未启用）`];
        if (skippedDup) msg.push(`跳过重复 ${skippedDup} 个`);
        if (skippedFull) msg.push(`超出上限 ${skippedFull} 个`);
        flash(node, msg.join("，"), skippedFull > 0);
    }

    function openPicker(node, kind, onPick, extraOpts) {
        const w = findWidget(node, node.__h3PickLora) || findWidget(node, "lora_name_1");
        const curVal = extraOpts?.initialMulti ? "" : String(w?.value || "");
        const rawItems = Array.isArray(w?.options?.values) ? w.options.values : [];
        const fetchNotes = async () => {
            try {
                const r = await fetch("/h3_lora_notes/reload", { method: "POST" });
                const j = await r.json();
                const map = {};
                const trig = {};
                for (const [k, v] of Object.entries(j.entries || {})) {
                    map[k] = typeof v === "string" ? v : (v?.notes || "");
                    const t = (v && typeof v === "object") ? String(v.trigger || "") : "";
                    const words = t.replace(/，/g, ",").split(",").map((x) => x.trim()).filter(Boolean);
                    if (words.length) trig[k] = words;
                }
                return { notesMap: map, triggersMap: trig };
            } catch { return { notesMap: {}, triggersMap: {} }; }
        };
        import("./h3_visual_picker.js").then(async ({ openVisualPicker }) => {
            const fetched = await fetchNotes();
            openVisualPicker({
                kind: "lora",
                title: "选择 LoRA",
                items: rawItems,
                notesMap: fetched.notesMap,
                triggersMap: fetched.triggersMap,
                currentValue: curVal,
                initialMulti: !!extraOpts?.initialMulti,
                onSelect: (nv) => { if (typeof onPick === "function") onPick(nv || "None"); },
                onMultiSelect: (list) => applyBatchLoras(node, list),
                onRefresh: async () => {
                    const nm = await fetchNotes();
                    let fresh = Array.isArray(w?.options?.values) ? w.options.values : rawItems;
                    try {
                        const r = await fetch("/h3_picker/list_files?kind=lora&force=1");
                        const d = await r.json();
                        if (d && d.ok && Array.isArray(d.items) && d.items.length) {
                            fresh = d.items;
                            if (w?.options) w.options.values = ["None", ...fresh];
                        }
                    } catch (_) {}
                    return { items: fresh, notesMap: nm.notesMap, triggersMap: nm.triggersMap };
                },
            });
        });
        return;
        // 已开着 → 关掉(再点一次「选择」= 收起)
        if (node.__h3Picker) { closePicker(node); return; }

        // let 而不是 const:点「刷新清单」要能就地换掉整份清单再重绘
        let tree = node[`__h3Pick_${kind}`] || normPickResp(null);
        // 当前停在哪个目录节点的 id(空串 = 根);刷新后要能回到同一层
        let curId = "";
        const cur = String(findWidget(node, node.__h3PickLora)?.value || "");
        // 打开时直接落到当前值所在的目录(比停在根更省一次点击);
        // 找不到(清单还没加载/值是手打的)就停在根。
        if (cur && cur !== "None") {
            const d = pickDirOfFile(tree, cur);
            if (d !== null) curId = d;
        }

        // === 全屏透明遮罩:点它(=点弹层以外的任何地方)立即关闭 ===
        const mask = document.createElement("div");
        mask.style.cssText = "position:fixed;inset:0;z-index:99998;background:transparent";
        mask.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            closePicker(node);
        });
        document.body.appendChild(mask);
        node.__h3PickerMask = mask;

        const box = document.createElement("div");
        box.style.cssText = [
            "position:fixed", "z-index:99999", "max-width:680px", "min-width:480px",
            "max-height:680px", "display:flex", "flex-direction:column", "overflow:hidden",
            "background:var(--comfy-menu-bg,#2b2b35)", "color:var(--input-text,#e6e6ee)",
            "border:1px solid rgba(127,119,221,0.75)", "border-radius:12px",
            "box-shadow:0 12px 32px rgba(0,0,0,0.55)", "padding:14px",
            "font-size:16px", "line-height:1.6",
        ].join(";");
        // 标题行:左边标题 + 右边「刷新清单」按钮(用户 2026-10-04 要求)
        // 为什么要手动刷:清单是**打开那一刻**从磁盘抓的快照。你在文件夹里挪动/改名/
        // 加删文件后,这个快照不会自己变 —— 新的文件搜不到、删掉的还在列表里。
        // 后端带 force 会丢掉 folder_paths 的弱缓存重扫一遍,所以这个按钮是真刷新。
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px;user-select:none;flex:0 0 auto";
        const headTitle = document.createElement("div");
        headTitle.textContent = "选择 LoRA（按文件夹逐层选）";
        headTitle.style.cssText = "font-weight:700;font-size:18px;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        head.appendChild(headTitle);
        const btnReload = document.createElement("button");
        btnReload.textContent = "刷新清单";
        btnReload.title = "重新读取硬盘上的 LoRA 文件清单(你在文件夹里挪动/改名/加删文件后点这个)";
        btnReload.style.cssText = [
            "cursor:pointer", "flex:0 0 auto", "padding:5px 12px", "font-size:14px", "font-family:inherit",
            "border-radius:6px", "white-space:nowrap", "color:inherit",
            "border:1px solid rgba(127,119,221,0.55)", "background:transparent",
        ].join(";");
        head.appendChild(btnReload);
        box.appendChild(head);

        // 面包屑行:「全部 › Krea2_LoRA › Krea2-功能」,点哪一段回到哪一层
        const crumb = document.createElement("div");
        crumb.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px;font-size:14px;flex:0 0 auto";
        box.appendChild(crumb);

        const listWrap = document.createElement("div");
        listWrap.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto";
        box.appendChild(listWrap);

        // ---------- 面包屑 ----------
        const renderCrumb = () => {
            crumb.innerHTML = "";
            const segs = curId ? String(curId).split("\\") : [];
            const mkCrumb = (label, targetId, isLast) => {
                const b = mkButton(label, false, () => { curId = targetId; renderCrumb(); renderNode(); });
                b.style.cssText += ";padding:4px 10px;font-size:14px;" + (isLast ? "font-weight:700;opacity:1" : "opacity:.72");
                crumb.appendChild(b);
            };
            mkCrumb("全部", "", segs.length === 0);
            segs.forEach((s, i) => {
                const sep = document.createElement("span");
                sep.textContent = "›";
                sep.style.cssText = "opacity:.45";
                crumb.appendChild(sep);
                mkCrumb(s, segs.slice(0, i + 1).join("\\"), i === segs.length - 1);
            });
        };
        // ---------- 某一层的清单:先子目录,再本层文件 ----------
        const renderNode = () => {
            renderCrumb();
            listWrap.innerHTML = "";
            const nd = pickFindNode(tree, curId);
            if (!nd) { curId = ""; return renderNode(); }
            const dirs = nd.dirs || [];
            const files = nd.files || [];
            // 先判"整个清单是不是空的"。这个必须排在"这一层是空的"前面 ——
            // 否则服务端没起来(total=0)时会显示"这一层是空的",让人误以为
            // 是自己文件夹没东西,其实是没连上后端。两句话意思完全不同。
            if (!tree.total) {
                const e = document.createElement("div");
                e.textContent = "没读到文件清单(检查 ComfyUI 服务端是否重启过)。";
                e.style.cssText = "opacity:.75";
                listWrap.appendChild(e);
                return;
            }
            if (!dirs.length && !files.length && !nd.count) {
                const e = document.createElement("div");
                e.textContent = "这一层是空的。";
                e.style.cssText = "opacity:.75;padding:4px 2px";
                listWrap.appendChild(e);
                return;
            }
            if (!curId) {
                const tip = document.createElement("div");
                tip.textContent = "先点文件夹一层层进去,再选文件。";
                tip.style.cssText = "opacity:.7;margin:1px 0 4px;user-select:none";
                listWrap.appendChild(tip);
            }
            // 子目录:文件夹图标 + 名称 + 里面一共几个文件(递归数)
            for (const d of dirs) {
                const b = mkButton("", false, () => { curId = d.id; renderCrumb(); renderNode(); });
                b.style.cssText += ";display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;text-align:left;margin-bottom:6px;padding:10px 14px;font-size:16px";
                const left = document.createElement("span");
                left.textContent = "📁 " + d.label;
                left.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                b.appendChild(left);
                const right = document.createElement("span");
                right.textContent = (d.family_display ? d.family_display + " ·" : "") + d.count;
                right.style.cssText = "opacity:.65;font-size:14px;flex:0 0 auto";
                b.appendChild(right);
                b.title = d.label + "\\(" + d.count + " 个文件)";
                listWrap.appendChild(b);
            }
            // 本层直属文件:选中态按完整路径比
            for (const f of files) {
                const b = mkButton("", f.name === cur, () => { onPick(f.name); closePicker(node); });
                b.title = f.name;
                b.style.cssText += ";display:flex;width:100%;text-align:left;margin-bottom:6px;padding:10px 14px;font-size:16px;align-items:baseline";
                const nm = document.createElement("span");
                nm.textContent = f.label;
                nm.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                b.appendChild(nm);
                listWrap.appendChild(b);
            }
            // 本层没文件但还有子目录时,给一句提示(不然用户以为这里选不了)
            if (!files.length && dirs.length) {
                const e = document.createElement("div");
                e.textContent = "这一层没有直接放文件,请继续点上面的文件夹。";
                e.style.cssText = "opacity:.7;padding:8px 2px;margin-top:4px;font-size:15px";
                listWrap.appendChild(e);
            }
            const noneBtn = mkButton("（不选 / 清空）", false, () => { onPick("None"); closePicker(node); });
            noneBtn.style.cssText += ";display:block;width:100%;margin-top:10px;padding:10px 14px;font-size:15px";
            listWrap.appendChild(noneBtn);
        };

        document.body.appendChild(box);
        // 定位:贴在刚才点的那个「选择」按钮下面
        try {
            const owner = node.__h3PickerOwner;
            const r = owner && owner.getBoundingClientRect ? owner.getBoundingClientRect() : null;
            if (r && r.width) {
                box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 690)) + "px";
                box.style.top = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 700)) + "px";
            } else { box.style.left = "60px"; box.style.top = "120px"; }
        } catch (e) { box.style.left = "60px"; box.style.top = "120px"; }

        node.__h3Picker = box;

        // Esc 也能关
        const onKey = (ev) => { if (ev.key === "Escape") closePicker(node); };
        document.addEventListener("keydown", onKey, true);
        node.__h3PickerKey = onKey;

        // 「刷新清单」:强制重读磁盘,原地重绘当前层(你原来待在哪一层就还在哪一层,
        // 那个目录被删了才退回上一层)。注意:刷新后**不关闭弹层**。
        btnReload.addEventListener("mousedown", (e) => { e.stopPropagation(); });
        btnReload.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (btnReload.disabled) return;
            btnReload.disabled = true;
            btnReload.textContent = "刷新中…";
            // 先把本地那份丢掉,ensurePickData(force) 才会真的重新问服务端要
            delete node[`__h3Pick_${kind}`];
            delete node[`__h3Pick_${kind}_promise`];
            ensurePickData(node, kind, true).then(() => {
                tree = node[`__h3Pick_${kind}`] || normPickResp(null);
                // 原来那一层还在就留在那层,不在了退回上一层(实在不行回根)
                let id = curId;
                while (id && !pickFindNode(tree, id)) id = id.split("\\").slice(0, -1).join("\\");
                curId = id;
                renderCrumb(); renderNode();
                btnReload.textContent = "刷新清单";
                btnReload.title = `已刷新:${(tree.groups || []).length} 个顶层分类 / ${tree.total || 0} 个文件`;
                // 面板上那行「分类 / 文件名」是按旧清单显示的,一起刷新
                try { renderPanel(node, true); } catch (e) { /* 忽略 */ }
            }).catch(() => {
                btnReload.textContent = "刷新失败,点重试";
                setTimeout(() => { btnReload.textContent = "刷新清单"; }, 2200);
            }).then(() => {
                btnReload.disabled = false;
            });
        });

        renderCrumb();
        renderNode();
    }
    // ==================================================================
    // 名字框 / 说明框之间的分栏宽度 —— 按节点独立管理，不影响其他节点
    // 自动模式：优先保证模型/LoRA名字全部展示（用不受画布缩放影响的逻辑像素实测）
    // 手动模式：以用户手工拖动滑块的位置为准，并持久化到 node.properties
    // ==================================================================
    const SPLIT_PROP_KEY = "__h3SplitManualW";
    function getSplit(node) {
        if (node.__h3Split) return node.__h3Split;
        const S = { mode: "auto", w: 0, autoW: 0, raf: 0 };
        const all = () => {
            const r = node.__h3PanelRoot;
            return r ? Array.from(r.querySelectorAll(".h3-name-box")) : [];
        };
        // 只给右侧分隔条 + 间距 + 说明框留极小保底空间(48px)，优先把宽度让给名字框全部显示
        const cap = () => {
            let m = 0;
            for (const el of all()) {
                const p = el.parentElement;
                if (p && p.clientWidth > m) m = p.clientWidth;
            }
            return m > 0 ? Math.max(60, m - 48) : 9999;
        };
        S.syncFromProps = () => {
            const saved = Number(node.properties?.[SPLIT_PROP_KEY]);
            if (Number.isFinite(saved) && saved >= 60) {
                S.mode = "manual";
                S.w = Math.round(saved);
            }
        };
        S.getW = () => (S.mode === "manual" ? Math.max(60, S.w) : S.autoW);
        S.apply = () => {
            const w = S.getW();
            if (!(w > 0)) return;
            const cssW = Math.min(w, cap()) + "px";
            for (const el of all()) {
                el.style.flex = "0 0 " + cssW;
                el.style.width = cssW;
                el.style.maxWidth = "none";
            }
        };
        // 实测本节点所有名字框自然文字宽度 → 取最大值 → 统一套用（保证同节点所有行对齐成一条直线）
        S.fit = () => {
            if (S.mode === "manual") { S.apply(); return; }
            const a = all();
            if (!a.length) return;
            for (const el of a) {
                el.style.flex = "0 0 auto";
                el.style.width = "auto";
                el.style.maxWidth = "none";
            }
            const c = cap();
            let m = 0;
            for (const el of a) {
                const w = Math.max(el.offsetWidth || 0, el.scrollWidth || 0);
                if (w > m) m = Math.ceil(w) + 2;
            }
            if (m > 0) {
                S.autoW = Math.min(m, c);
                S.apply();
            } else if (!S._retryTimer) {
                S._retryTimer = setTimeout(() => { S._retryTimer = 0; try { S.fit(); } catch (e) { /* 忽略 */ } }, 180);
            }
        };
        S.scheduleFit = () => {
            if (S.raf) return;
            S.raf = requestAnimationFrame(() => { S.raf = 0; try { S.fit(); } catch (e) { /* 忽略 */ } });
        };
        S.setManual = (w) => {
            S.mode = "manual";
            S.w = Math.max(60, Math.min(Math.round(w), cap()));
            try {
                node.properties = node.properties || {};
                node.properties[SPLIT_PROP_KEY] = S.w;
            } catch (e) { /* 忽略 */ }
            S.apply();
        };
        S.reset = () => {
            S.mode = "auto";
            S.w = 0;
            S.autoW = 0;
            try {
                if (node.properties && SPLIT_PROP_KEY in node.properties) delete node.properties[SPLIT_PROP_KEY];
            } catch (e) { /* 忽略 */ }
            S.fit();
        };
        S.syncFromProps();
        node.__h3Split = S;
        return S;
    }

    // 两框中间的可拖动分隔条:左右拖调节当前节点名字框/说明框宽窄
    function mkSplitter(node, txt) {
        const sp = document.createElement("div");
        sp.style.cssText = "flex:0 0 5px;cursor:col-resize;align-self:stretch;border-radius:2px;background:rgba(127,127,160,0.18);user-select:none";
        sp.title = "左右拖动调节当前节点的名字框宽窄 · 双击恢复自动全显";
        sp.addEventListener("dblclick", () => {
            getSplit(node).reset();
            renderPanel(node, true);
        });
        sp.addEventListener("mousedown", (e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startW = txt.offsetWidth || Math.round(txt.getBoundingClientRect().width);
            const rectW = txt.getBoundingClientRect().width;
            const scale = (rectW > 0 && startW > 0) ? (rectW / startW) : (app.canvas?.ds?.scale || 1);
            const split = getSplit(node);
            const move = (ev) => split.setManual(Math.max(60, startW + (ev.clientX - startX) / (scale || 1)));
            const up = () => {
                document.removeEventListener("mousemove", move);
                document.removeEventListener("mouseup", up);
            };
            document.addEventListener("mousemove", move);
            document.addEventListener("mouseup", up);
        });
        return sp;
    }
    function mkPicker(node, kind, widgetName, onPick, notesText, onNote) {
        const w = findWidget(node, widgetName);
        const wrap = document.createElement("div");
        wrap.style.cssText = "display:flex;gap:5px;align-items:center;flex:1 1 auto;min-width:0";
        // 名字框:【V28】点它直接弹出选择器(「选择」按钮已删)
        const txt = document.createElement("div");
        const raw = String(w?.value ?? "None");
        txt.textContent = pickerLabel(node, kind, raw);
        txt.title = raw + "\n（点击选择文件 · 拖中间竖条调宽窄）";   // 悬停看完整路径
        const splitW = getSplit(node).getW();   // 当前节点独立的分栏宽度(0=还没实测,先按文字自然宽度)
        txt.style.cssText = INP_CSS + ";cursor:pointer;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;width:" + (splitW > 0 ? splitW + "px" : "auto") + ";max-width:none;" + "opacity:" + (raw && raw !== "None" && raw !== "none" ? "1" : ".6");
        txt.className = "h3-name-box";   // 拖动条靠这个 class 找到全节点所有名字框一起调
        txt.addEventListener("click", () => {
            node.__h3PickerOwner = txt;          // 弹层贴着名字框弹
            node.__h3PickLora = widgetName;
            // 每次打开都 force 重新拉清单:你在 lora 文件夹里挪动/改名后,这里即时同步
            ensurePickData(node, kind, true).then(() => openPicker(node, kind, onPick));
        });
        wrap.appendChild(txt);
        // 拖动条:左右拖调节两框宽窄
        wrap.appendChild(mkSplitter(node, txt));
        // 说明框:【V28】直接可输入(onNote 写回控件+落盘),不用点开「配置键」
        const nb = mkInput(node, String(notesText == null ? "" : notesText), (v) => { if (onNote) onNote(v); });
        nb.placeholder = "（无说明,可直接输入）";
        nb.title = String(notesText == null ? "" : notesText) || "（无说明,可直接输入）";
        nb.style.cssText = INP_CSS + ";width:auto;flex:1 1 0;min-width:0;font-size:10px";
        wrap.appendChild(nb);
        return wrap;
    }
    function pickerLabel(node, kind, rawVal) {
        const raw = String(rawVal == null ? "" : rawVal);
        if (!raw || raw === "None" || raw === "none") return "（未选）";
        const n = raw.replace(/\//g, "\\");
        const tree = node[`__h3Pick_${kind}`];
        // 1) 优先用后端树(带清洗后的显示名);V23 起文件可能藏在任意深度的目录里,
        //    所以从根节点的全量清单里找,不能只看顶层分类的 files。
        if (tree && tree.root) {
            for (const f of tree.root.all || []) {
                if (f.name === raw || f.name === n) {
                    return f.label;   // 【V27】只显示文件名(目录/完整路径悬停名字框可见)
                }
            }
        }
        // 2) 兜底:本地拆路径,只留末段文件名(去 .safetensors)
        const i = n.lastIndexOf("\\");
        let base = n.slice(i + 1);
        if (/\.safetensors$/i.test(base)) base = base.slice(0, -".safetensors".length);
        return base;
    }

    // ==================================================================
    // 数量 / 控件读写
    // ==================================================================
    function getCount(node) {
        const c = parseInt(findWidget(node, "lora_count")?.value, 10);
        if (!Number.isFinite(c)) return 3;
        return Math.max(1, Math.min(MAX_LORA, c));
    }
    function setCount(node, v) {
        const nv = Math.max(1, Math.min(MAX_LORA, v));
        const w = findWidget(node, "lora_count");
        if (w) w.value = nv;
        markDirty(node);
    }
    function setVal(node, name, v) {
        const w = findWidget(node, name);
        if (w) w.value = v;
    }
    function fillWidget(node, i, base, value) {
        const w = findWidget(node, `${base}_${i}`);
        if (!w) return;
        if (String(w.value ?? "") === String(value ?? "")) return;
        w.value = value;
    }
    // 隐藏所有数据控件(全部用面板自绘)—— 名字/序列化顺序不变,后端照常按名取值。
    function hideWidgetZero(w) {
        if (!w) return;
        w.hidden = true;
        w.computeSize = () => [0, -4];
        w.computeLayoutSize = () => ({ minHeight: 0, minWidth: 0 });
        const el = w.element;
        if (el && el.style) el.style.display = "none";
    }
    function hideAllDataWidgets(node) {
        hideWidgetZero(findWidget(node, "lora_count"));
        for (let i = 1; i <= MAX_LORA; i++) {
            for (const b of DATA_BASES) {
                hideWidgetZero(findWidget(node, `${b}_${i}`));
            }
        }
    }
    // 【V25】把某个槽的数据全部清成"空槽"(后端认可的默认值)。
    // 为什么非清不可:槽位被"减少"收起来之后,如果里面还留着**你早就删掉的 lora 名**,
    // ComfyUI 提交时会拿它去校验候选列表,不在里面就报 "value not in list",
    // 工作流一直排队失败,而这个槽你还看不见 —— 光靠隐藏治不了。
    const SLOT_DEFAULTS = {
        order: (i) => i,
        lora_name: () => "None",
        strength_model: () => 1,
        enable_lora: () => false,
        manual_trigger: () => "",
        manual_notes: () => "",
    };
    function clearSlotData(node, i) {
        for (const base of DATA_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (!w) continue;
            const dv = SLOT_DEFAULTS[base](i);
            if (String(w.value ?? "") !== String(dv)) {
                w.value = dv;
                try { w.callback?.(dv); } catch (e) { /* 忽略 */ }
            }
            const el = w.element;
            if (el && "value" in el) el.value = String(dv);   // DOM textarea 同步
        }
        try { node.__h3Open?.delete(i); } catch (e) { /* 忽略 */ }
        if (node.__h3SaveTimers) { clearTimeout(node.__h3SaveTimers[i]); delete node.__h3SaveTimers[i]; }
        markDirty(node);
    }
    // 把"超出当前槽数"的槽统统清空 —— 老工作流里残留的已删 lora 名就是这么被清掉的。
    function sanitizeHiddenSlots(node) {
        const count = getCount(node);
        for (let i = count + 1; i <= MAX_LORA; i++) clearSlotData(node, i);
    }

    function isOn(node, i) { return !!findWidget(node, `enable_lora_${i}`)?.value; }
    function setOn(node, i, v) { const w = findWidget(node, `enable_lora_${i}`); if (w) w.value = !!v; }

    // 序号重排:把第 src 行的整行内容(文件/权重/开关/触发词/说明)移动到 target 位,
    // 其余行依次顺移,序号归位 1..N。加载顺序 = 界面从上到下(后端按槽位 1..N 依次加载)。
    // 只「搬运控件内容」,不依赖 order 控件的读值 —— 即使序号控件读不到也照样能排。
    function reorderSlots(node, src, target) {
        const count = getCount(node);
        if (src == null || target == null) { renderPanel(node, true); return; }
        src = Math.max(1, Math.min(count, src));
        target = Math.max(1, Math.min(count, target));
        // 【V28】调序前先把还没落盘的触发词/说明立即保存——防抖没到就被调序打断,
        // 到点后 saveSlot 会拿"调序后"的槽位写文档,把内容写到错误的 LoRA 名下。这里一次清账。
        const timers = node.__h3SaveTimers || {};
        Object.keys(timers).forEach((k) => {
            clearTimeout(timers[k]);
            const si = parseInt(k, 10);
            if (si >= 1 && si <= count) saveSlot(node, si);
        });
        node.__h3SaveTimers = {};
        const rows = [];
        for (let i = 1; i <= count; i++) rows.push(DATA_BASES.map((b) => findWidget(node, `${b}_${i}`)?.value));
        const moved = rows.splice(src - 1, 1)[0];
        rows.splice(target - 1, 0, moved);
        rows.forEach((r, idx) => {
            const i = idx + 1;
            DATA_BASES.forEach((b, k) => fillWidget(node, i, b, r[k]));
            fillWidget(node, i, "order", i);   // 序号归位(order 仅作持久化镜像,后端不读)
        });
        renderPanel(node, true);   // 用户主动排序 → 强制重建(绕开焦点保护,保证即时生效)
        updateHeight(node);
    }

    // ==================================================================
    // 文档联动:选中回填 / 手工修改写回
    // ==================================================================
    function populate(node, i, loraName) {
        const name = String(loraName ?? "");
        if (!name || name === "None" || name === "none") {
            fillWidget(node, i, "manual_trigger", "");
            fillWidget(node, i, "manual_notes", "");
            renderPanel(node); updateHeight(node);
            return;
        }
        if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
        apiJson("/h3_lora_notes/query", { name }).then((r) => {
            const cur = String(findWidget(node, `lora_name_${i}`)?.value ?? "");
            if (cur !== name) return;   // 期间换了文件,丢弃旧结果
            fillWidget(node, i, "manual_trigger", r.found ? (r.trigger || "") : "");
            fillWidget(node, i, "manual_notes", r.found ? (r.notes || "") : "");
            renderPanel(node); updateHeight(node);
        }).catch((e) => flash(node, "读取文档失败:" + (e?.message || e), true));
    }
    function scheduleSave(node, i) {
        node.__h3SaveTimers = node.__h3SaveTimers || {};
        clearTimeout(node.__h3SaveTimers[i]);
        node.__h3SaveTimers[i] = setTimeout(() => saveSlot(node, i), SAVE_DEBOUNCE_MS);
    }
    function saveSlot(node, i) {
        const nameW = findWidget(node, `lora_name_${i}`);
        const name = String(nameW?.value ?? "");
        if (!name || name === "None" || name === "none") return;
        if (!api) return;
        const trigger = String(findWidget(node, `manual_trigger_${i}`)?.value ?? "");
        const notes = String(findWidget(node, `manual_notes_${i}`)?.value ?? "");
        apiJson("/h3_lora_notes/save", { name, trigger, notes }).then((r) => {
            if (r.ok) flash(node, `触发词已同步到文档 ✅ ${r.message || ""}`);
            else flash(node, `写入失败:${r.message || "未知原因"}`, true);
        }).catch((e) => flash(node, "写入失败:" + (e?.message || e), true));
    }

    // ==================================================================
    // 触发词注入导演台提示词框(V11 起)
    // ==================================================================
    const PROMPT_WIDGET_NAMES = ["global_prompt", "prompt", "positive", "text"];
    const PROMPT_NODE_HINTS = ["minimaxh3", "director", "h3director"];
    const SELF_TYPES = [NODE_TYPE.toLowerCase()];
    function collectTriggers(node) {
        const count = getCount(node);
        const list = [];
        for (let i = 1; i <= count; i++) {
            const name = String(findWidget(node, `lora_name_${i}`)?.value ?? "");
            if (!name || name === "None" || name === "none") continue;
            if (findWidget(node, `enable_lora_${i}`)?.value === false) continue;
            const txt = String(findWidget(node, `manual_trigger_${i}`)?.value ?? "");
            for (const piece of txt.split(/[,\n]/)) { const s = piece.trim(); if (s) list.push(s); }
        }
        return [...new Set(list)];
    }
    function findPromptWidget(node) {
        for (const name of PROMPT_WIDGET_NAMES) { const w = findWidget(node, name); if (w) return w; }
        return (node.widgets || []).find((x) => x.options?.multiline) || null;
    }
    function injectTriggers(node) {
        try {
            const triggers = collectTriggers(node);
            const prefix = triggers.join(", ");
            const nodes = graphNodes();
            if (!nodes) return 0;
            const active = new Set(triggers.map((x) => x.toLowerCase()));
            const prev = node.__h3Injected || new Set();
            let hit = 0, wrote = 0;
            for (const other of nodes) {
                if (other === node) continue;
                const t = String(other.type || "").toLowerCase();
                if (SELF_TYPES.includes(t)) continue;
                if (!PROMPT_NODE_HINTS.some((h) => t.includes(h))) continue;
                const w = findPromptWidget(other);
                if (!w) continue;
                let original = String(w.value ?? "");
                if (prev.size) {
                    const parts = original.split(",").map((s) => s.trim()).filter(Boolean);
                    const kept = parts.filter((p) => { const pl = p.toLowerCase(); return !prev.has(pl) || active.has(pl); });
                    const next = kept.join(", ");
                    if (next !== original) { original = next; w.value = next; try { w.callback?.(next); } catch (_) { /* 忽略 */ } wrote++; }
                }
                if (!triggers.length) { hit++; continue; }
                if (original.trimStart().startsWith(prefix)) { hit++; continue; }
                const low = original.toLowerCase();
                if (triggers.every((x) => low.includes(x.toLowerCase()))) { hit++; continue; }
                const merged = original.trim() ? `${prefix}, ${original.trim()}` : prefix;
                w.value = merged;
                try { w.callback?.(merged); } catch (_) { /* 忽略 */ }
                hit++; wrote++;
            }
            node.__h3Injected = new Set(active);
            if (wrote > 0) { console.log(`[H3 智能LoRA] 导演台提示词已同步:${prefix || "(触发词已清空)"}`); app.canvas?.setDirty(true, true); }
            return hit;
        } catch (e) { console.warn("[H3 智能LoRA] 注入失败", e); return 0; }
    }
    // 取画布上的节点列表
    function graphNodes() {
        const g = app.canvas?.graph;
        if (!g) return null;
        return g.nodes || g._nodes || [];
    }

    // ==================================================================
    // 面板骨架
    // ==================================================================
    function buildPanel(node) {
        if (node.__h3PanelRoot) return;
        const root = document.createElement("div");
        root.className = "h3-lora-root";
        root.style.cssText = [
            "box-sizing:border-box", "padding:6px 8px",
            "background:rgba(127,119,221,0.06)",
            "border:1px solid rgba(127,119,221,0.28)", "border-radius:8px",
            "font-size:11px", "line-height:1.5", "color:var(--input-text,#333)",
            "user-select:text", "height:auto",
            "word-break:break-all", "overflow-wrap:anywhere",
        ].join(";");
        node.__h3PanelRoot = root;
        bindPanelSelect(node, root);      // 点面板任何地方也算"点了这个节点"(水印才会出来)

        // 支持从 Buchi管理「LoRA管理」直接拖拽 LoRA 卡片到本节点添加
        root.addEventListener("dragover", (e) => {
            if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("application/x-buchi-asset")) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "copy";
            root.style.outline = "2px dashed #38bdf8";
            root.style.outlineOffset = "-2px";
        });
        root.addEventListener("dragleave", () => {
            root.style.outline = "";
            root.style.outlineOffset = "";
        });
        root.addEventListener("drop", (e) => {
            root.style.outline = "";
            root.style.outlineOffset = "";
            const raw = e.dataTransfer?.getData("application/x-buchi-asset");
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            try {
                const payload = JSON.parse(raw);
                if (payload.kind !== "lora") return;
                const norm = (s) => String(s || "").replace(/\\/g, "/").toLowerCase();
                const relN = norm(payload.rel);
                const baseN = norm(payload.rel).split("/").pop() || norm(payload.name);
                const w1 = findWidget(node, "lora_name_1");
                const vals = Array.isArray(w1?.options?.values) ? w1.options.values : [];
                let matched = vals.find((v) => v && v !== "None" && (norm(v) === relN || relN.endsWith("/" + norm(v)) || norm(v).endsWith("/" + relN)));
                if (!matched && baseN) matched = vals.find((v) => v && v !== "None" && norm(v).split("/").pop() === baseN);
                if (!matched) matched = payload.rel || payload.name;
                if (matched) applyBatchLoras(node, [matched], {
                    weight: payload.weight || "",
                    trigger: payload.trigger || "",
                    notes: payload.notes || "",
                });
            } catch (err) {
                console.warn("[H3 智能LoRA] 拖拽添加失败", err);
            }
        });

        try {
            node.addDOMWidget("h3lorapanel", "div", root, { serialize: false });
        } catch (e) { console.warn("[H3 智能LoRA] addDOMWidget 不可用", e); }
        const w = findWidget(node, "h3lorapanel");
        if (w) {
            w.serialize = false;
            if (w.options) w.options.serialize = false;
            try { const ws = node.widgets || []; const idx = ws.indexOf(w); if (idx > 0) { ws.splice(idx, 1); ws.unshift(w); } } catch (e) { /* 忽略 */ }
        }
        node.__h3PanelWidget = w;
        node.__h3AddLoras = (list, meta) => applyBatchLoras(node, list, meta);
        node.__h3RemoveSlot = (slotIdx) => {
            const lw = findWidget(node, `lora_name_${slotIdx}`);
            if (lw) { lw.value = "None"; renderPanel(node); }
        };
        renderPanel(node);
    }
    function syncPanel(node) {
        const root = node.__h3PanelRoot;
        const w = findWidget(node, "h3lorapanel");
        if (!root || !w) return false;
        try {
            const nw = domWidth(node);
            root.style.setProperty("width", nw + "px", "important");
            root.style.setProperty("max-width", nw + "px", "important");
            root.style.overflow = "visible";
            root.style.height = "auto";
            if (node.__h3LastDomW !== nw) {
                node.__h3LastDomW = nw;
                try { getSplit(node).scheduleFit(); } catch (e) { /* 忽略 */ }
            }
            node.__h3PanelH = root.scrollHeight;
            w.computeLayoutSize = () => ({ minHeight: node.__h3PanelH || 0, minWidth: 0 });
            w.computeSize = () => [domWidth(node), node.__h3PanelH || 0];
        } catch (e) { /* 忽略 */ }
        return true;
    }
    function updateHeight(node) {
        try {
            syncPanel(node);
            if (typeof node.computeSize !== "function") return;
            const h = node.computeSize()[1];
            if (!Number.isFinite(h)) return;
            const w = node.size?.[0] ?? 0;
            if (Math.abs((node.size?.[1] ?? 0) - h) <= 0.5) return;
            node.setSize([w, h]);
            node.setDirtyCanvas?.(true, true);
            app.canvas?.setDirty(true, true);
        } catch (e) { /* 忽略 */ }
    }

    // ==================================================================
    // 渲染面板
    // ==================================================================
    function collectValidOpts(node) {
        node.__h3ValidOpts = node.__h3ValidOpts || {};
        const bases = ["lora_name", "enable_lora", "order", "strength_model", "manual_trigger", "manual_notes"];
        for (let i = 1; i <= MAX_LORA; i++) for (const b of bases) {
            const w = findWidget(node, `${b}_${i}`);
            if (w && Array.isArray(w.options?.values)) node.__h3ValidOpts[`${b}_${i}`] = new Set(w.options.values);
        }
    }
    function healComboOpts(node) {
        for (let i = 1; i <= MAX_LORA; i++) {
            const w = findWidget(node, `lora_name_${i}`);
            if (!w || !Array.isArray(w.options?.values)) continue;
            const v = w.value;
            if (v && v !== "None" && v !== "none" && !w.options.values.includes(v)) {
                w.options.values = w.options.values.slice();
                w.options.values.push(v);
            }
        }
    }
    function isSlotMissing(node, base, i) {
        const w = findWidget(node, `${base}_${i}`);
        if (!w) return false;
        const v = w.value;
        if (!v || v === "None" || v === "none") return false;
        const valid = node.__h3ValidOpts ? node.__h3ValidOpts[`${base}_${i}`] : null;
        if (valid) return !valid.has(v);
        return false;
    }

    function renderPanel(node, force) {
        const root = node.__h3PanelRoot;
        if (!root) return;
        // 焦点保护:面板里有输入框/下拉正在使用时,不重建 DOM(否则会打断打字、
        // 抢走焦点、把刚输入的值冲掉)。等它失焦后自动补一次重绘。
        // 用户主动操作(排序/开关/增减)传 force=true 绕开,保证即时生效。
        const ae = document.activeElement;
        if (!force && ae && root.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
            if (!node.__h3PendRender) {
                node.__h3PendRender = true;
                ae.addEventListener("blur", () => {
                    node.__h3PendRender = false;
                    try { renderPanel(node, true); updateHeight(node); } catch (e) { /* 忽略 */ }
                }, { once: true });
            }
            return;
        }
        const count = getCount(node);
        const openSet = node.__h3Open || (node.__h3Open = new Set());
        root.innerHTML = "";
        collectValidOpts(node); healComboOpts(node);   // 记合法候选 + 把已删文件的当前值补进候选防预标红

        // ===== ① 顶部紧凑栏:提示 + 增加/减少 =====
        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;padding:0 2px";
        const title = document.createElement("div");
        title.textContent = "LoRA · 多选叠加，下拉箭头调顺序";
        title.style.cssText = "font-size:11px;color:#8b95a9;user-select:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
        const topActs = document.createElement("div");
        topActs.style.cssText = "display:flex;gap:5px;flex:0 0 auto";
        const mkMiniBtn = (label, primary, onClick) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.style.cssText = [
                "cursor:pointer", "font-size:11px", "font-family:inherit",
                "padding:3px 9px", "border-radius:7px", "line-height:1.3",
                primary
                    ? "background:rgba(6,182,212,0.16);border:1px solid rgba(6,182,212,0.48);color:#a5f3fc"
                    : "background:#222530;border:1px solid #323646;color:#cbd5e1",
            ].join(";");
            b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
            return b;
        };
        const batchB = mkMiniBtn("粘贴LoRA", false, async () => {
            let items = [];
            try {
                const mem = window.__BUCHI_COPIED_LORAS__ || JSON.parse(localStorage.getItem("buchi_copied_loras") || "null");
                if (mem && Array.isArray(mem.items) && mem.items.length) items = mem.items;
            } catch (_) {}
            if (!items.length) {
                try {
                    const txt = await navigator.clipboard.readText();
                    const re = /<lora:([^:>]+):([0-9.-]+)>/gi;
                    let m;
                    while ((m = re.exec(txt || "")) !== null) {
                        items.push({ name: m[1].trim(), strength: Number(m[2]) || 1.0, trigger: "", note: "" });
                    }
                } catch (_) {}
            }
            if (!items.length) {
                flash(node, "未检测到已复制的 LoRA，请先在图片管理点击「LoRA」复制。", true);
                return;
            }
            const cur = getCount(node);
            for (let i = 1; i <= cur; i++) {
                try { clearSlotData(node, i); } catch (_) {}
            }
            const w1 = findWidget(node, "lora_name_1");
            const allOpts = Array.isArray(w1?.options?.values) ? w1.options.values : [];
            const matchLocalLora = (raw) => {
                const target = String(raw || "").trim();
                if (!target) return "None";
                if (allOpts.includes(target)) return target;
                const norm = (s) => String(s).replace(/\\/g, "/").toLowerCase();
                const base = (s) => norm(s).split("/").pop().replace(/\.(safetensors|pt|ckpt)$/i, "");
                const tNorm = norm(target);
                const tBase = base(target);
                const exactPath = allOpts.find((o) => norm(o) === tNorm);
                if (exactPath) return exactPath;
                const exactBase = allOpts.find((o) => base(o) === tBase);
                if (exactBase) return exactBase;
                const fuzzy = allOpts.find((o) => base(o).includes(tBase) || tBase.includes(base(o)));
                return fuzzy || target;
            };
            const list = items.slice(0, MAX_LORA);
            setCount(node, Math.max(1, list.length));
            const queries = [];
            list.forEach((it, idx) => {
                const slot = idx + 1;
                const matched = matchLocalLora(it.name);
                fillWidget(node, slot, "lora_name", matched);
                fillWidget(node, slot, "strength_model", Number.isFinite(Number(it.strength)) ? Number(it.strength) : 1.0);
                fillWidget(node, slot, "enable_lora", true);
                const initTrig = String(it.trigger || "").trim();
                const initNote = String(it.note || "").trim();
                fillWidget(node, slot, "manual_trigger", initTrig);
                fillWidget(node, slot, "manual_notes", initNote);
                if (api && matched && matched !== "None" && matched !== "none") {
                    queries.push(
                        apiJson("/h3_lora_notes/query", { name: matched }).then((r) => {
                            const curName = String(findWidget(node, `lora_name_${slot}`)?.value ?? "");
                            if (curName !== matched) return;
                            const docTrig = r?.found ? String(r.trigger || "").trim() : "";
                            const docNote = r?.found ? String(r.notes || "").trim() : "";
                            if (docTrig) fillWidget(node, slot, "manual_trigger", docTrig);
                            if (docNote) fillWidget(node, slot, "manual_notes", docNote);
                        }).catch(() => {})
                    );
                }
            });
            renderPanel(node);
            updateHeight(node);
            node.setDirtyCanvas?.(true, true);
            if (queries.length) {
                Promise.all(queries).then(() => {
                    renderPanel(node);
                    updateHeight(node);
                    try { injectTriggers(node); } catch (_) {}
                    node.setDirtyCanvas?.(true, true);
                });
            } else {
                try { injectTriggers(node); } catch (_) {}
            }
            flash(node, `已清空原列表并粘贴 ${list.length} 个 LoRA`, false);
        });
        const addB = mkMiniBtn("+ 添加", true, () => {
            const c = getCount(node);
            if (c >= MAX_LORA) { flash(node, `最多 ${MAX_LORA} 个 LoRA。`, true); return; }
            setCount(node, c + 1);
            renderPanel(node); updateHeight(node);
        });
        const delB = mkMiniBtn("− 减少", false, () => {
            const cur = getCount(node);
            if (cur <= 1) { flash(node, "至少要保留 1 个 LoRA。", true); return; }
            const rawName = String(findWidget(node, `lora_name_${cur}`)?.value ?? "");
            const gone = (rawName && rawName !== "None")
                ? rawName.split(/[\\/]/).pop().replace(/\.safetensors$/i, "") : "";
            clearSlotData(node, cur);
            setCount(node, cur - 1);
            renderPanel(node); updateHeight(node);
            flash(node, `已删除第 ${cur} 槽${gone ? "「" + gone + "」" : ""}`, false);
        });
        topActs.append(batchB, addB);
        top.append(title, topActs);
        root.appendChild(top);

        // ===== ③ 每个 LoRA 槽:双区胶囊开关 + lora名/备注 + 权重 + 展开 =====
        for (let i = 1; i <= count; i++) {
            const on = isOn(node, i);
            const opened = openSet.has(i);
            const card = document.createElement("div");
            const missing = isSlotMissing(node, "lora_name", i);
            let borderColor, bg, leftBar;
            if (missing && on) {
                borderColor = "#ff4040"; bg = "rgba(255,64,64,0.12)"; leftBar = "3px solid #ff4040";
            } else if (missing && !on) {
                borderColor = "#e0a000"; bg = "rgba(224,160,0,0.10)"; leftBar = "3px solid #e0a000";
            } else if (on) {
                borderColor = "rgba(6,182,212,0.40)";
                bg = "linear-gradient(90deg, rgba(6,182,212,0.14) 0%, rgba(28,30,39,0.92) 42%)";
                leftBar = "3px solid #06b6d4";
            } else {
                borderColor = "rgba(255,255,255,0.05)";
                bg = "rgba(26,28,36,0.78)";
                leftBar = "3px solid transparent";
            }
            card.style.cssText = [
                "border:1px solid " + borderColor,
                "border-left:" + leftBar,
                "border-radius:9px", "margin-bottom:5px",
                "background:" + bg,
                "opacity:" + (on || missing ? "1" : "0.62"),
                "transition:opacity .12s,border-color .12s",
            ].join(";");

            const row = document.createElement("div");
            row.style.cssText = "display:flex;align-items:center;gap:7px;padding:5px 7px";

            // 双区圆润胶囊 [ 1 | ▾ ]：左边大号数字切换启用/停用，右边下拉箭头选序号排序
            const cap = document.createElement("div");
            cap.style.cssText = [
                "display:inline-flex", "align-items:center", "flex:0 0 auto",
                "width:54px", "height:30px", "border-radius:15px", "overflow:hidden", "box-sizing:border-box",
                "user-select:none",
                on
                    ? "background:#0891b2;color:#fff;border:1px solid #22d3ee;box-shadow:0 0 8px rgba(6,182,212,0.45)"
                    : "background:#222531;color:#94a3b8;border:1px solid #323646",
            ].join(";");

            const thumbBtn = document.createElement("button");
            thumbBtn.type = "button";
            thumbBtn.textContent = String(i);
            thumbBtn.title = on ? "已启用（点击关闭；可多选）" : "点击启用此 LoRA（可多选）";
            thumbBtn.style.cssText = "cursor:pointer;flex:1 1 auto;height:100%;border:0;background:transparent;color:inherit;font-size:14px;font-weight:700;padding:0;font-family:inherit;line-height:1";
            thumbBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                setOn(node, i, !on);
                renderPanel(node);
                updateHeight(node);
            });

            // 胶囊右侧：上下两个小箭头 —— 上 ▸ 展开/收起触发词，下 ▾ 调整顺序
            const stack = document.createElement("div");
            stack.style.cssText = "flex:0 0 22px;height:100%;display:flex;flex-direction:column;border-left:1px solid " + (on ? "rgba(255,255,255,0.28)" : "rgba(148,163,184,0.22)");

            const cfg = document.createElement("button");
            cfg.type = "button";
            cfg.textContent = opened ? "▾" : "▸";
            cfg.title = opened ? "收起触发词" : "展开触发词";
            cfg.style.cssText = "cursor:pointer;flex:1 1 50%;height:50%;border:0;border-bottom:1px solid " + (on ? "rgba(255,255,255,0.22)" : "rgba(148,163,184,0.18)") + ";background:transparent;color:inherit;font-size:13px;padding:0;line-height:1;font-family:inherit;text-align:center;opacity:.92";
            cfg.addEventListener("mouseenter", () => { cfg.style.background = on ? "rgba(255,255,255,0.16)" : "#2b2f3d"; });
            cfg.addEventListener("mouseleave", () => { cfg.style.background = "transparent"; });
            cfg.addEventListener("click", (e) => {
                e.stopPropagation();
                if (openSet.has(i)) openSet.delete(i); else openSet.add(i);
                renderPanel(node); updateHeight(node);
            });

            const ordWrap = document.createElement("div");
            ordWrap.style.cssText = "position:relative;flex:1 1 50%;height:50%;display:flex;align-items:center;justify-content:center";
            const arrow = document.createElement("span");
            arrow.textContent = "▾";
            arrow.style.cssText = "font-size:13px;opacity:.9;pointer-events:none;line-height:1";
            const ordSel = document.createElement("select");
            ordSel.title = "调整顺序：选几，这一行就搬到第几位";
            ordSel.style.cssText = "position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer";
            for (let k = 1; k <= count; k++) {
                const opt = document.createElement("option");
                opt.value = String(k);
                opt.textContent = String(k);
                opt.style.cssText = "background:#1e2028;color:#f1f5f9";
                if (k === i) opt.selected = true;
                ordSel.appendChild(opt);
            }
            ordSel.addEventListener("change", () => {
                const target = Math.max(1, Math.min(count, parseInt(ordSel.value, 10) || i));
                reorderSlots(node, i, target);
            });
            ["mousedown", "pointerdown", "click"].forEach((ev) => ordSel.addEventListener(ev, (e) => e.stopPropagation()));
            ordWrap.append(arrow, ordSel);
            stack.append(cfg, ordWrap);
            cap.append(thumbBtn, stack);
            row.appendChild(cap);

            // lora名 + 备注
            const loraPick = mkPicker(node, "lora", `lora_name_${i}`, (v) => {
                setVal(node, `lora_name_${i}`, v);
                renderPanel(node); updateHeight(node);
                populate(node, i, v);
            }, String(findWidget(node, `manual_notes_${i}`)?.value || ""), (v) => {
                setVal(node, `manual_notes_${i}`, v);
                scheduleSave(node, i);
            });
            loraPick.style.flex = "1 1 auto";
            loraPick.style.minWidth = "0";
            row.appendChild(loraPick);

            // 权重纯数字输入框（支持任意负数与大数值）
            const wEl = mkNumber(node, findWidget(node, `strength_model_${i}`)?.value ?? 1, "0.05",
                (v) => { const f = parseFloat(v); setVal(node, `strength_model_${i}`, Number.isFinite(f) ? f : 1); });
            wEl.style.cssText = "box-sizing:border-box;flex:0 0 58px;width:58px;height:26px;border-radius:6px;background:#15171e;border:1px solid transparent;color:#e2e8f0;font-size:11px;font-weight:600;text-align:center;outline:none;padding:0 4px;font-family:inherit";
            wEl.addEventListener("focus", () => { wEl.style.borderColor = "#06b6d4"; });
            wEl.addEventListener("blur", () => { wEl.style.borderColor = "transparent"; });
            wEl.title = "这个 LoRA 的权重(strength_model)，支持负数及任意数值";
            row.appendChild(wEl);

            // 触发词箭头已并入左侧胶囊（上 ▸），此处不再单独渲染
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.textContent = "✕";
            rmBtn.title = "删除此行";
            rmBtn.style.cssText = "flex:0 0 auto;width:18px;height:18px;line-height:16px;text-align:center;padding:0;margin-left:2px;border-radius:4px;border:none;background:transparent;color:#64748b;font-size:11px;cursor:pointer;";
            rmBtn.addEventListener("mouseenter", () => { rmBtn.style.background = "rgba(239,68,68,0.2)"; rmBtn.style.color = "#f87171"; });
            rmBtn.addEventListener("mouseleave", () => { rmBtn.style.background = "transparent"; rmBtn.style.color = "#64748b"; });
            rmBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                const cur = getCount(node);
                if (cur <= 1) {
                    clearSlotData(node, 1);
                    renderPanel(node); updateHeight(node);
                    return;
                }
                const fields = ["enable_lora", "lora_name", "lora_strength", "strength_clip", "trigger_word", "manual_notes"];
                for (let k = i; k < cur; k++) {
                    for (const fn of fields) {
                        const dst = findWidget(node, `${fn}_${k}`);
                        const src = findWidget(node, `${fn}_${k + 1}`);
                        if (dst && src) dst.value = src.value;
                    }
                }
                clearSlotData(node, cur);
                setCount(node, cur - 1);
                renderPanel(node); updateHeight(node);
            });
            row.appendChild(rmBtn);
            if (missing) {
                const badge = document.createElement("div");
                badge.textContent = on
                    ? "⚠ LoRA 文件已删除（此槽已启用，运行将报错 —— 请重选 LoRA 或删除该槽）"
                    : "⚠ LoRA 文件已删除（未启用，不影响当前运行）";
                badge.style.cssText = "font-size:10px;font-weight:600;padding:2px 6px;line-height:1.4;" +
                    (on ? "color:#ff6b6b;background:rgba(255,64,64,0.14)" : "color:#e0a000;background:rgba(224,160,0,0.12)");
                card.appendChild(badge);
            }
            card.appendChild(row);

            if (opened) {
                const pad = document.createElement("div");
                pad.style.cssText = "padding:4px 8px 6px 8px;border-top:1px solid rgba(255,255,255,0.06)";
                pad.appendChild(mkLabelRow("触发词", mkInput(node,
                    String(findWidget(node, `manual_trigger_${i}`)?.value || ""),
                    (v) => { setVal(node, `manual_trigger_${i}`, v); scheduleSave(node, i); })));
                card.appendChild(pad);
            }
            root.appendChild(card);
        }

        // ===== ④ 底部轻量工具栏 =====
        const bar = document.createElement("div");
        bar.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.06)";
        const mkGhostBtn = (label, onClick) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.style.cssText = "cursor:pointer;font-size:11px;font-family:inherit;padding:4px 10px;border-radius:7px;background:transparent;border:1px solid #2b2f3d;color:#94a3b8;line-height:1.3";
            b.addEventListener("mouseenter", () => { b.style.background = "#252936"; b.style.color = "#f1f5f9"; });
            b.addEventListener("mouseleave", () => { b.style.background = "transparent"; b.style.color = "#94a3b8"; });
            b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
            return b;
        };
        const btnOpen = mkGhostBtn("📄 Lora文档", () => {
            if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
            apiJson("/h3_lora_notes/open", {}).then((d) => { if (!d.ok) flash(node, d.error || "打开失败", true); })
                .catch((e) => flash(node, "打开失败:" + (e?.message || e), true));
        });
        btnOpen.title = "打开 LoRA 触发词文档 (lora_notes.json)";
        const btnReload = mkGhostBtn("↻ 重读文档", () => {
            if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
            apiJson("/h3_lora_notes/reload", {}).then((d) => flash(node, `文档已重新读取,共 ${d.count} 条登记。`))
                .catch((e) => flash(node, "重新读取失败:" + (e?.message || e), true));
        });
        btnReload.title = "重新读取 lora_notes.json";
        const btnAi = mkGhostBtn("✨ AI补全", () => {
            if (!api || !window.__H3_AI_NOTES__) { flash(node, "AI补全模块未就绪,请 Ctrl+F5 刷新。", true); return; }
            const names = [];
            for (let i = 1; i <= getCount(node); i++) {
                const v = String(findWidget(node, `lora_name_${i}`)?.value ?? "").trim();
                if (v && v !== "None" && v !== "none") names.push(v);
            }
            if (!names.length) { flash(node, "请先选择至少一个 LoRA。", true); return; }
            flash(node, `正在用本地 Ollama 补全 ${names.length} 个 LoRA 信息…`);
            window.__H3_AI_NOTES__.enrichItems(api, "lora", names, false).then((res) => {
                if (!res || !res.ok) { flash(node, res?.message || "AI补全失败", true); return; }
                const byName = {};
                for (const item of (res.results || [])) if (item?.name) byName[item.name] = item;
                for (let i = 1; i <= getCount(node); i++) {
                    const nm = String(findWidget(node, `lora_name_${i}`)?.value ?? "").trim();
                    const hit = byName[nm];
                    if (!hit || !hit.ok) continue;
                    if (hit.notes && !String(findWidget(node, `manual_notes_${i}`)?.value ?? "").trim()) {
                        fillWidget(node, i, "manual_notes", hit.notes);
                    }
                    if (hit.trigger && !String(findWidget(node, `manual_trigger_${i}`)?.value ?? "").trim()) {
                        fillWidget(node, i, "manual_trigger", hit.trigger);
                    }
                }
                renderPanel(node, true);
                updateHeight(node);
                const msg = `AI补全完成：新增 ${res.updated || 0} 条，保留手写 ${res.skipped || 0} 条` + (res.failed ? `，失败 ${res.failed} 条` : "");
                flash(node, msg, (res.updated || 0) === 0 && (res.failed || 0) > 0);
            }).catch((e) => flash(node, "AI补全失败:" + (e?.message || e), true));
        });
        btnAi.title = "通过本地元数据 + Civitai 哈希 + 本地 Ollama 自动补全空白槽位的触发词与说明（不覆盖已手写内容）";
        const btnAiCfg = mkGhostBtn("⚙", () => {
            if (!api || !window.__H3_AI_NOTES__) { flash(node, "AI补全模块未就绪,请 Ctrl+F5 刷新。", true); return; }
            window.__H3_AI_NOTES__.openConfigModal(api, (m, err) => flash(node, m, err));
        });
        btnAiCfg.title = "配置本地 Ollama 地址与模型";
        node.__h3LocalRow = [btnOpen, btnReload, btnAi, btnAiCfg];      // 存一份,给 tick 补挂时用
        const wmEl = mkWatermark(node);
        wmEl.style.marginTop = "0";
        wmEl.style.paddingTop = "0";
        wmEl.style.borderTop = "none";
        wmEl.style.flex = "1 1 auto";
        wmEl.style.minWidth = "0";
        wmEl.style.padding = "0 6px";
        wmEl.style.whiteSpace = "nowrap";
        wmEl.style.overflow = "hidden";
        wmEl.style.textOverflow = "ellipsis";
        bar.appendChild(btnOpen);
        bar.appendChild(btnReload);
        bar.appendChild(btnAi);
        bar.appendChild(wmEl);
        bar.appendChild(btnAiCfg);
        root.appendChild(bar);

        // ===== ⑥ 分栏宽度:面板重建后按当前节点文字实测并重套 =====
        try { const sp = getSplit(node); sp.fit(); sp.scheduleFit(); } catch (e) { /* 忽略 */ }
    }

    // 幂等挂载底部那两个本机按钮。
    // 两个用处:
    //   ① 面板重绘后重新挂上(按钮在 renderPanel 里新建,所以每次都重挂);
    //   ② h3_bundle.js 比本文件晚加载时,tick 会补挂一次(扩展脚本加载顺序不保证)。
    function ensureBundleSection(node, root) {
        // V13 起本节点不再有「工作流库」区块,这一段保留只是为了兼容旧调用点。
        // 面板底部那行按钮由 renderPanel 自己 append,这里不用再做任何事。
        return false;
    }

    // ==================================================================
    // 初始化
    // ==================================================================
    function ensureReady(node) {
        if (node.__h3Ready) return;
        node.__h3Ready = true;
        try {
            hideAllDataWidgets(node);
            sanitizeHiddenSlots(node);   // 【V25】进节点就把超出的槽清干净
            buildPanel(node);
            renderPanel(node);
            setTimeout(() => updateHeight(node), 60);
        } catch (e) { console.warn("[H3 智能LoRA] 初始化失败", e); }
        try { fetchWatermark(node); } catch (e) { /* 忽略 */ }
    }

    function tick() {
        try {
            const nodes = graphNodes();
            if (!nodes) return;
            for (const n of nodes) {
                if (n?.type === NODE_TYPE) {
                    if (n.__h3Ready) { try { syncPanel(n); } catch (e) { /* 忽略 */ } }
                    // 【V25】脏槽自愈:槽数没变过就跳过,几乎零开销。
                    // 已经坏掉的老工作流,打开就自动清干净,提交不再报 value not in list。
                    try {
                        const c = getCount(n);
                        if (n.__h3SanCnt !== c) { n.__h3SanCnt = c; sanitizeHiddenSlots(n); }
                    } catch (e) { /* 忽略 */ }
                    try { injectTriggers(n); } catch (e) { /* 忽略 */ }
                }
            }
        } catch (e) { /* 忽略 */ }
    }
    try { setInterval(tick, TICK_MS); } catch (e) { /* 忽略 */ }

    // ==================================================================
    // 注册扩展
    // ==================================================================
    app.registerExtension({
        name: "H3.SmartLoRA",

        async setup() {
            // 每次出图前把触发词写进导演台提示词框(兜底)
            for (const holder of [app, api]) {
                if (holder && typeof holder.queuePrompt === "function" && !holder.__h3QueueHooked) {
                    holder.__h3QueueHooked = true;
                    chain(holder, "queuePrompt", function () {
                        try {
                            const nodes = graphNodes();
                            if (!nodes) return;
                            for (const n of nodes) if (n?.type === NODE_TYPE) injectTriggers(n);
                        } catch (e) { /* 忽略 */ }
                    });
                }
            }
        },

        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            chain(nodeType.prototype, "onNodeCreated", function () { ensureReady(this); });

            // 水印:只有这个节点被选中时才显示,点节点以外任何地方就消失
            chain(nodeType.prototype, "onSelected", function () { showWatermark(this, true); });
            chain(nodeType.prototype, "onDeselected", function () { showWatermark(this, false); });

            // 拖拽改宽/改高时用 rAF 即时同步面板宽度（不再等 500ms 巡检导致卡顿），并允许自由上下拉大
            chain(nodeType.prototype, "onResize", function () {
                const node = this;
                if (node.__h3ResizeRaf) return;
                node.__h3ResizeRaf = requestAnimationFrame(() => {
                    node.__h3ResizeRaf = 0;
                    try {
                        syncPanel(node);
                        if (typeof node.computeSize === "function") {
                            const minH = node.computeSize()[1];
                            if (Number.isFinite(minH) && (node.size?.[1] ?? 0) < minH - 0.5) {
                                node.setSize([node.size[0], minH]);
                            }
                        }
                    } catch (e) { /* 忽略 */ }
                });
            });

            // 节点删除时清掉防抖定时器,防泄漏
            chain(nodeType.prototype, "onRemoved", function () {
                const node = this;
                // 弹层是挂在 document.body 上的:节点被删时务必一并收掉遮罩/弹层,否则会挡住整个界面
                try { closePicker(node); } catch (e) { /* 忽略 */ }
                try {
                    if (node.__h3SaveTimers) Object.values(node.__h3SaveTimers).forEach(clearTimeout);
                    if (node.__h3SaveTimers) node.__h3SaveTimers = {};
                } catch (e) { /* 忽略 */ }
            });

            // 工作流恢复:原生逻辑先把 widgets_values 灌进隐藏控件(按 INPUT_TYPES 顺序,
            // 与保存时一致),再 renderPanel 重画面板即可。无需按位置重排。
            const origOC = nodeType.prototype.onConfigure;
            nodeType.prototype.onConfigure = function (data) {
                const node = this;
                let r;
                if (typeof origOC === "function") {
                    try { r = origOC.call(this, data); } catch (e) { console.warn("[H3 智能LoRA] onConfigure 异常", e); }
                }
                try {
                    ensureReady(node);
                    getSplit(node).syncFromProps();
                    hideAllDataWidgets(node);
                    node.__h3Open = node.__h3Open || new Set();
                    sanitizeHiddenSlots(node);   // 【V25】老工作流里超出槽数的脏数据在这清掉
                    renderPanel(node);
                    updateHeight(node);
                } catch (e) { console.warn("[H3 智能LoRA] 恢复失败", e); }
                setTimeout(() => updateHeight(node), 80);
                return r;
            };
        },
    });

    console.log("[H3 智能LoRA] 前端扩展已加载(V30 · 分栏宽度全画布统一(拖一个全部一起动/双击复位) · 默认按最长文字实测,左边内容全部显示 · 名字框默认按文字宽度露全(双击滑块恢复默认) · 点名字框选文件 + 说明框直接输入 + 拖滑块全节点同步 + 配置键「说明」已删 · 调序先落盘不丢备注 · 失效槽标色红/黄 · 减少槽位=真删除)");
})();
