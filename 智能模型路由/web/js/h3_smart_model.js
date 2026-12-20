// h3_smart_model.js —— H3 智能大模型加载 前端扩展 V20(减少槽位=真删除)
//
// 【V20 变化】(用户 2026-10-07 要求:减少槽位必须"真删除")
//   起因:减少某个槽后,把该槽里的模型文件删了,节点就一直报错 —— 因为残留的
//   模型名还被提交上去,ComfyUI 校验候选列表直接报 "value not in list"。
//   现在「− 减少大模型」收槽前先 clearSlotData():模型名清成 "None"、开关 false、
//   备注清空,再把控件摘掉;加载老工作流时也自动清超出槽数的脏槽
//   (applySlots + watch 巡检双保险),坏档不用重新拖节点。
//
// 【V19 变化】面板整块改成和「智能LoRA加载」同款卡片式 DOM 面板:
//   顶部「＋增加大模型 / −减少大模型」→ 标题 → 每槽卡片(开关/序号/「选择」/「备注」)
//   → 底部「模型备注 / 重读文档」→ 居中水印。大模型**不带触发词/权重**,只有备注。
//   原生控件(model_count + 10 槽)全部隐藏,只负责存值,控件名与序列化顺序没动。
//
// 【V6 变化】(用户 2026-10-06 要求)
//   ① 水印行(含抖音号)从面板第一行挪到**最后一行**,排在两个按钮下面。
//   ② 修"底部面板框有时超出节点下边"的老毛病。根因:
//      syncPanel() 把面板宽度用 !important 锁成 px、并按内容实测高度给节点分配高度,
//      但节点宽度被手动拖拽时没有任何回调去重测 —— 巡检器只比对"值"的签名,
//      值没变就提前返回。宽度一变 → 按钮换行/文字折行 → 内容实际变高,
//      而面板控件的高度还是旧值 → 整个底部框戳出节点。
//      修法:三重保险 ——
//        a) 挂 node.onResize 钩子,拖拽改宽立即重测;
//        b) 面板挂 ResizeObserver,内容盒尺寸一变(换行等)自动重测;
//        c) 巡检器在签名比对**之前**先比对节点宽度,宽变了也强制重测。
//      三个入口最终都收敛到 syncPanel():宽度锁新值 → 重测 scrollHeight →
//      更新控件高度 → updateNodeHeight,高度一致时直接返回,不会死循环。
//
// 【V5 变化】(用户 2026-10-04 要求:底部参照智能 LoRA 加载节点)
//   面板底部改成和「智能 LoRA 加载」**完全一致**的两个按钮,一行,两个:
//     ① 打开模型备注总文档(增删模型) —— 打开 model_notes.json,记录每个大模型的名字+备注
//     ② 重新读取文档               —— 你手工改过文档后点这个,插件立刻重读一遍
//   所以 V2 加的「刷新模型列表」和 V3 加的「📂 按目录选模型」**连按钮带实现一起删掉**。
//   (目录树那套代码 fetchModelTree / openModelPicker / normPickResp 留着,
//    以后想恢复按目录挑模型,重新接一个按钮调用 openModelPicker 就行,不用重写。)
//
//   ⚠️ 顺手修一个 V4 留下的 bug:V4 把这两个按钮从 h3_bundle.js 的「本地库」块里
//   拿出来时,按钮对象建好了却**忘了 append 到面板**,结果面板上一个都不显示。
//   现在直接 append 到 bar,不再依赖外部排版。
//
// 【V4 变化】(用户 2026-10-04 要求:两个节点不要工作流库)
//   删掉整个「工作流库 / 本地库」两块 UI(h3_bundle.js 的 buildSection 只给路由节点用),
//   本节点的备注/触发词文档本来就存在本机,不需要跟着工作流走。
//
// 【V3 变化】(用户 2026-10-04 要求:所有下拉遇到 2 级 3 级目录也要分类)
//   曾新增按钮「📂 按目录选模型」(V5 已删,实现保留):
//   本节点的模型名是**原生 combo**,选项是一长条平铺,几十个模型挤在一个下拉里根本翻不动。
//   该按钮开一棵目录树,像翻文件夹一样一层层点进去,硬盘上几层就支持几层。
//   当时**不把 combo 换掉**而是对并存:
//     模型名的值存在 widgets_values 里,老工作流靠它还原。换成自绘控件虽然也写回
//     同一个 widget,但 combo 还兼任"一眼看到全部选项"的角色。所以两套并存 ——
//     想快选点 combo,想按文件夹挑点这个,序列化和老工作流一个字都不用动。
//   选完写到**当前开启的那个槽位**(一个都没开就落第 1 个槽),值写回 combo 本身。
//   弹层的遮罩挂在 document.body 上,已加进 onRemoved 收掉(否则节点删了遮罩残留)。
//
// 【设计同源 H3 智能 LoRA 加载器 V18,复用其已验证无坑的模式】
//   1) 数量步进器用自建 DOM 控件(V14 教训:前端画布数字控件的箭头不触发
//      callback,点箭头没反应 —— 这里彻底绕开,自建 [−] 数字 [+])。
//   2) 槽位增减是**真删除/恢复**(V12 教训:隐藏会触发"无效输入"校验报错,
//      且保存工作流会序列化多余槽位)。
//   3) 面板/详情框宽度用 setProperty(...,"important") 锁死在节点宽度内,
//      并用 word-break:break-all —— 杜绝"文字跑到框外"(V16/V17/V18 教训:
//      Tailwind 的 .w-full 会覆盖宽度,且溢出检测必须同一单位 px)。
//   4) 巡检器带签名提前返回(V13.1 教训:每 400ms 无条件回流会卡顿)。
//   5) 水印文案在后端(watermark.py),前端只显示 + 独立复算校验(V15 A/B)。
//
// 【本节点相对 LoRA 加载器的差异】
//   - 没有触发词文本框;每个槽只有:模型文件 / 启用开关 / 备注。
//   - 互斥单选:同一时刻**只开启一个大模型**——开启某槽会自动关闭其余槽
//     (前端开关回调即 enforcement,巡检器再做兜底,后端也兜底)。
//   - 备注自动读写 model_notes.json(替代触发词文档)。
//   - 底部状态显示当前选中模型 + 识别出的架构(复用 compat_check.probe_path)。
//
// 【V2 变化】(用户 2026-10-04 要求 · V5 已删按钮)
//   曾新增「刷新模型列表」:本节点的模型名是原生 combo,选项只在
//   「节点被新建那一刻」由后端 INPUT_TYPES 算一次。你在模型文件夹里挪动/改名/
//   加删文件后,下拉里还是旧清单(新的选不到、删的还在),以前只能删节点重画。
//   V5 按用户要求把按钮删了 —— 现在模型文件夹变动需要删掉节点重画,或走路由节点。
//
// 只操作本插件自己的节点,不改 ComfyUI 核心与其他节点。
(function () {
    "use strict";

    const app = window.comfyAPI?.app?.app;
    const api = window.comfyAPI?.api?.api;

    if (!app) {
        console.error("[H3 大模型] 找不到 window.comfyAPI —— 前端版本过旧,扩展未启用。");
        return;
    }

    const NODE_TYPE = "H3SmartModelLoader";
    const MAX_MODEL = 10;
    const ROW_BASES = ["model_name", "enable_model", "manual_notes"];
    // 参与备份/恢复的"数据"控件(本节点没有序号)
    const DATA_BASES = ["model_name", "enable_model", "manual_notes"];
    const TICK_MS = 400;              // 巡检间隔:不依赖控件回调,自己比对值
    const SAVE_DEBOUNCE_MS = 900;     // 手工改备注后多久写回文档

    // ==================================================================
    // 水印(与 LoRA 加载器共用后端文案;前端只显示 + 复算校验)
    // ==================================================================
    function djb2(str) {
        const bytes = new TextEncoder().encode(str);
        let h = 5381;
        for (let i = 0; i < bytes.length; i++) {
            h = ((((h << 5) + h) >>> 0) + bytes[i]) >>> 0;
        }
        return h;
    }

    function applyWatermark(node, p) {
        // V19:水印不再是独立的持久 DOM 元素,而是由 renderPanel 里的 mkWatermark(node)
        // 读取 node.__h3WmText 每次重画。所以这里把文案落到 __h3WmText / __h3WmBad,
        // 再重绘一次面板让水印刷新(老代码写的 node.__h3Watermark 元素已不存在)。
        const setBad = (msg) => { node.__h3WmText = msg; node.__h3WmBad = true; };
        if (!p || !p.text) {
            setBad("⚠ 水印未下发(接口无响应)");
        } else {
            const expect = parseInt(String(p.expect_hash || "").replace(/^0x/i, ""), 16);
            const actual = djb2(p.text);
            const ok = Number.isFinite(expect) ? (actual === expect) : !!p.ok;
            if (ok) {
                node.__h3WmText = "🔒 " + p.text;
                node.__h3WmBad = false;
            } else {
                setBad("⚠ 水印校验失败——此文件被修改过,请勿使用");
                if (!node.__h3WatermarkBad) {
                    node.__h3WatermarkBad = true;
                    console.error("%c[H3 大模型] ⚠⚠⚠ 水印校验失败 ⚠⚠⚠",
                        "color:#fff;background:#c00;font-weight:bold;font-size:14px;padding:2px 6px");
                    console.error("[H3 大模型] 后端下发文案:", JSON.stringify(p.text),
                        "期望哈希", p.expect_hash, "实际哈希", "0x" + actual.toString(16));
                }
            }
        }
        if (node.__h3Panel) {
            try { renderPanel(node, true); } catch (e) { /* 忽略 */ }
        }
    }

    async function fetchWatermark(node) {
        if (!api) return;
        try {
            const resp = await api.fetchApi("/h3_watermark", { method: "POST" });
            const data = await readJson(resp);
            applyWatermark(node, data.watermark);
        } catch (e) {
            applyWatermark(node, null);
        }
    }

    // ==================================================================
    // 中文标签
    // ==================================================================
    const BASE_LABEL = {
        model_count: "大模型数量(1-10)",
    };
    function slotLabel(base, i) {
        switch (base) {
            case "model_name": return `大模型文件 ${i}`;
            case "enable_model": return `启用大模型 ${i}`;
            case "manual_notes": return `备注 ${i}`;
            default: return `${base}_${i}`;
        }
    }

    // ==================================================================
    // 通用工具
    // ==================================================================
    function findWidget(node, name) {
        return (node?.widgets || []).find((w) => w.name === name) || null;
    }

    async function readJson(resp) {
        const text = await resp.text();
        try {
            return JSON.parse(text);
        } catch (e) {
            if (resp.status === 404 || resp.status === 405) {
                throw new Error(
                    "文档接口没加载(HTTP " + resp.status + ")。" +
                    "请【完全关闭并重启 ComfyUI 服务端】(只按 Ctrl+F5 刷浏览器无效)," +
                    "再重开这个工作流即可。"
                );
            }
            throw new Error(
                "接口返回异常(HTTP " + resp.status + "):" + String(text).slice(0, 60)
            );
        }
    }

    function chainCallback(object, property, callback) {
        if (!object) return;
        const orig = object[property];
        object[property] = function () {
            let r;
            if (typeof orig === "function") r = orig.apply(this, arguments);
            try { callback.apply(this, arguments); } catch (e) { /* 不让插件异常影响前端 */ }
            return r;
        };
    }

    // ==================================================================
    // V3:按文件夹逐层选模型(用户 2026-10-04 要求:下拉遇到 2 级 3 级目录也要分类)
    //
    // 为什么是"另加一个按钮"而不是把 combo 换掉:
    //   模型名这个控件的**值**存在 widgets_values 里,老工作流靠它还原。
    //   换成自绘控件虽然也能写回同一个 widget,但 combo 还兼任"一眼看到全部选项"
    //   的作用。所以保留 combo,另加一个走目录树的按钮 —— 两套并存,想快选点 combo,
    //   想按文件夹挑点这个,序列化和老工作流一个字都不用动。
    // ==================================================================
    function normPickResp(d) {
        const groups = (d && Array.isArray(d.groups)) ? d.groups : [];
        let root = (d && d.root) ? d.root : null;
        if (!root || !Array.isArray(root.dirs)) {
            // 老后端(ComfyUI 没重启):只有一层 groups,现搭一层树兜底
            root = { id: "", label: "全部", dirs: [], files: [], all: [], count: 0, family: "", family_display: "" };
            for (const g of groups) {
                if (g.id === "（根目录）") { root.files = root.files.concat(g.files || []); continue; }
                root.dirs.push(g);
            }
            root.all = groups.reduce((a, g) => a.concat(g.files || []), []);
            root.count = root.all.length;
        }
        return { root: root, groups: groups, total: (d && d.total) || root.count || 0 };
    }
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
    function pickDirOfFile(tree, fileName) {
        const n = String(fileName || "").replace(/\//g, "\\");
        if (!n) return "";
        const stack = [tree?.root].filter(Boolean);
        while (stack.length) {
            const nd = stack.pop();
            for (const f of nd.files || []) if (f.name === n) return nd.id || "";
            for (const d of nd.dirs || []) stack.push(d);
        }
        return "";
    }
    function closePickBox(node) {
        try { if (node.__h3PickBox) node.__h3PickBox.remove(); } catch (e) { /* 忽略 */ }
        try { if (node.__h3PickMask) node.__h3PickMask.remove(); } catch (e) { /* 忽略 */ }
        if (node.__h3PickKey) {
            try { document.removeEventListener("keydown", node.__h3PickKey, true); } catch (e) { /* 忽略 */ }
            node.__h3PickKey = null;
        }
        node.__h3PickBox = null;
        node.__h3PickMask = null;
    }
    function applyBatchModels(node, list) {
        if (!Array.isArray(list) || !list.length) return;
        let count = getCount(node);
        const norm = (s) => String(s || "").replace(/\\/g, "/").toLowerCase();
        const existing = new Set();
        for (let i = 1; i <= count; i++) {
            const v = String(findWidget(node, `model_name_${i}`)?.value || "");
            if (v && v !== "None") existing.add(norm(v));
        }
        let added = 0, skippedDup = 0, skippedFull = 0;
        for (const item of list) {
            if (!item || item === "None") continue;
            if (existing.has(norm(item))) { skippedDup++; continue; }
            let targetSlot = 0;
            for (let i = 1; i <= count; i++) {
                const v = String(findWidget(node, `model_name_${i}`)?.value || "");
                if (!v || v === "None") { targetSlot = i; break; }
            }
            if (!targetSlot) {
                if (count >= MAX_MODEL) { skippedFull++; continue; }
                count += 1;
                setCounter(node, count);
                targetSlot = count;
            }
            const wName = findWidget(node, `model_name_${targetSlot}`);
            if (wName) {
                wName.value = item;
                if (typeof wName.callback === "function") try { wName.callback(item); } catch {}
            }
            existing.add(norm(item));
            added++;
        }
        renderActive(node);
        setTimeout(() => {
            try { renderPanel(node, true); updateNodeHeight(node); } catch (e) { /* 忽略 */ }
        }, 60);
        const msg = [`已批量填入 ${added} 个大模型`];
        if (skippedDup) msg.push(`跳过重复 ${skippedDup} 个`);
        if (skippedFull) msg.push(`超出上限 ${skippedFull} 个`);
        flash(node, msg.join("，"), skippedFull > 0);
    }

    // 打开新版可视化选择器(带多级目录树 / 卡片封面 / C站健康图一键拉取 / 手改备注)
    function openModelPicker(node, slotIndex, mkBtn, onPicked, extraOpts) {
        const w = findWidget(node, `model_name_${slotIndex}`) || findWidget(node, "model_name_1");
        const curVal = extraOpts?.initialMulti ? "" : String(w?.value || "");
        const rawItems = Array.isArray(w?.options?.values) ? w.options.values : [];
        const fetchNotes = async () => {
            try {
                const r = await fetch("/h3_model_notes/reload", { method: "POST" });
                const j = await r.json();
                const map = {};
                for (const [k, v] of Object.entries(j.entries || {})) {
                    map[k] = typeof v === "string" ? v : (v?.notes || "");
                }
                return map;
            } catch { return {}; }
        };
        import("./h3_visual_picker.js").then(async ({ openVisualPicker }) => {
            const notesMap = await fetchNotes();
            openVisualPicker({
                kind: "model",
                title: "选择大模型",
                items: rawItems,
                notesMap,
                currentValue: curVal,
                initialMulti: !!extraOpts?.initialMulti,
                onSelect: (nv) => { if (typeof onPicked === "function") onPicked(nv || "None"); },
                onMultiSelect: (list) => applyBatchModels(node, list),
                onRefresh: async () => {
                    const nm = await fetchNotes();
                    let fresh = Array.isArray(w?.options?.values) ? w.options.values : rawItems;
                    try {
                        const r = await fetch("/h3_picker/list_files?kind=model&force=1");
                        const d = await r.json();
                        if (d && d.ok && Array.isArray(d.items) && d.items.length) {
                            fresh = d.items;
                            if (w?.options) w.options.values = ["None", ...fresh];
                        }
                    } catch (_) {}
                    return { items: fresh, notesMap: nm };
                },
            });
        });
        return;
        if (node.__h3PickBox) { closePickBox(node); return; }
        let tree = node.__h3PickModel || normPickResp(null);
        let curId = "";
        const cur = String(findWidget(node, `model_name_${slotIndex}`)?.value || "");
        if (cur && cur !== "None") {
            const d = pickDirOfFile(tree, cur);
            if (d !== null) curId = d;
        }

        // 全屏透明遮罩:点弹层以外任意位置即关闭
        const mask = document.createElement("div");
        mask.style.cssText = "position:fixed;inset:0;z-index:99998;background:transparent";
        mask.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); closePickBox(node); });
        document.body.appendChild(mask);
        node.__h3PickMask = mask;

        const box = document.createElement("div");
        box.style.cssText = [
            "position:fixed", "z-index:99999", "max-width:340px", "min-width:220px",
            "max-height:400px", "display:flex", "flex-direction:column", "overflow:hidden",
            "background:var(--comfy-menu-bg,#2b2b35)", "color:var(--input-text,#e6e6ee)",
            "border:1px solid rgba(127,119,221,0.75)", "border-radius:8px",
            "box-shadow:0 8px 24px rgba(0,0,0,0.45)", "padding:6px",
            "font-size:11px", "line-height:1.5",
        ].join(";");
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:5px;user-select:none;flex:0 0 auto";
        const headTitle = document.createElement("div");
        headTitle.textContent = "选择大模型（按文件夹逐层选）";
        headTitle.style.cssText = "font-weight:700;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        head.appendChild(headTitle);
        const btnReload = mkBtn("刷新清单");
        btnReload.style.cssText += ";padding:1px 7px;font-size:10px";
        btnReload.title = "重新读取硬盘上的大模型清单(挪动/改名/加删文件后点这个)";
        head.appendChild(btnReload);
        box.appendChild(head);

        const crumb = document.createElement("div");
        crumb.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:2px;margin-bottom:4px;font-size:10px;flex:0 0 auto";
        box.appendChild(crumb);

        const listWrap = document.createElement("div");
        listWrap.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto";
        box.appendChild(listWrap);

        const renderCrumb = () => {
            crumb.innerHTML = "";
            const segs = curId ? String(curId).split("\\") : [];
            const put = (label, targetId, isLast) => {
                const b = mkBtn(label);
                b.style.cssText += ";padding:1px 5px;font-size:10px;" + (isLast ? "font-weight:700;opacity:1" : "opacity:.72");
                b.addEventListener("click", (e) => { e.stopPropagation(); curId = targetId; renderCrumb(); renderNode(); });
                crumb.appendChild(b);
            };
            put("全部", "", segs.length === 0);
            segs.forEach((s, i) => {
                const sep = document.createElement("span");
                sep.textContent = "›";
                sep.style.cssText = "opacity:.45";
                crumb.appendChild(sep);
                put(s, segs.slice(0, i + 1).join("\\"), i === segs.length - 1);
            });
        };
        const renderNode = () => {
            renderCrumb();
            listWrap.innerHTML = "";
            const nd = pickFindNode(tree, curId);
            if (!nd) { curId = ""; return renderNode(); }
            const dirs = nd.dirs || [];
            const files = nd.files || [];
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
                tip.textContent = "先点文件夹一层层进去,再选模型。";
                tip.style.cssText = "opacity:.7;margin:1px 0 4px;user-select:none";
                listWrap.appendChild(tip);
            }
            for (const d of dirs) {
                const b = mkBtn("");
                b.style.cssText += ";display:flex;width:100%;align-items:center;justify-content:space-between;gap:8px;text-align:left;margin-bottom:3px;padding:4px 7px";
                b.addEventListener("click", (e) => { e.stopPropagation(); curId = d.id; renderCrumb(); renderNode(); });
                const left = document.createElement("span");
                left.textContent = "📁 " + d.label;
                left.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                b.appendChild(left);
                const right = document.createElement("span");
                right.textContent = (d.family_display ? d.family_display + " ·" : "") + d.count;
                right.style.cssText = "opacity:.55;font-size:10px;flex:0 0 auto";
                b.appendChild(right);
                b.title = d.label + "\\(" + d.count + " 个文件)";
                listWrap.appendChild(b);
            }
            for (const f of files) {
                const b = mkBtn("");
                b.style.cssText += ";display:flex;width:100%;text-align:left;margin-bottom:2px;padding:3px 7px";
                b.addEventListener("click", (e) => {
                    e.stopPropagation();
                    onPicked(f.name);
                    closePickBox(node);
                });
                b.title = f.name;
                const nm = document.createElement("span");
                nm.textContent = f.label;
                nm.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                b.appendChild(nm);
                listWrap.appendChild(b);
            }
            if (!files.length && dirs.length) {
                const e = document.createElement("div");
                e.textContent = "这一层没有直接放文件,请继续点上面的文件夹。";
                e.style.cssText = "opacity:.7;padding:4px 2px;margin-top:2px";
                listWrap.appendChild(e);
            }
            const noneBtn = mkBtn("（不选 / 清空）");
            noneBtn.style.cssText += ";display:block;width:100%;margin-top:5px";
            noneBtn.addEventListener("click", (e) => { e.stopPropagation(); onPicked("None"); closePickBox(node); });
            listWrap.appendChild(noneBtn);
        };

        // 贴着「选择」按钮弹出。原来这里**没有定位代码**,弹层会跑到窗口左上角
        // (那段弹层以前没被任何地方调用过,所以没暴露;V19 面板接上它,顺手补上)。
        try {
            const anchor = node.__h3PickAnchor;
            const r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
            if (r) {
                box.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 350)) + "px";
                box.style.top = Math.min(r.bottom + 2, window.innerHeight - 420) + "px";
            } else { box.style.left = "60px"; box.style.top = "120px"; }
        } catch (e) { box.style.left = "60px"; box.style.top = "120px"; }
        document.body.appendChild(box);
        node.__h3PickBox = box;
        const onKey = (ev) => { if (ev.key === "Escape") closePickBox(node); };
        document.addEventListener("keydown", onKey, true);
        node.__h3PickKey = onKey;

        btnReload.addEventListener("mousedown", (e) => { e.stopPropagation(); });
        btnReload.addEventListener("click", (e) => {
            e.preventDefault(); e.stopPropagation();
            if (btnReload.disabled) return;
            btnReload.disabled = true;
            btnReload.textContent = "刷新中…";
            fetchModelTree(true).then((t) => {
                tree = t;
                node.__h3PickModel = t;
                // 原来那层还在就留着,不在了往上一层退
                let id = curId;
                while (id && !pickFindNode(tree, id)) id = id.split("\\").slice(0, -1).join("\\");
                curId = id;
                renderCrumb(); renderNode();
                btnReload.textContent = "刷新清单";
                btnReload.title = `已刷新:${(tree.groups || []).length} 个顶层分类 / ${tree.total || 0} 个文件`;
            }).catch((err) => {
                btnReload.textContent = "刷新失败,点重试";
                setTimeout(() => { btnReload.textContent = "刷新清单"; }, 2200);
            }).then(() => { btnReload.disabled = false; });
        });

        renderCrumb();
        renderNode();
    }
    // 拉一次模型目录树(force=1 时后端丢掉 folder_paths 弱缓存真重扫磁盘)
    function fetchModelTree(force) {
        if (!api) return Promise.reject(new Error("接口未就绪,请 Ctrl+F5 刷新浏览器。"));
        return api.fetchApi("/h3_picks/models", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ force: force ? 1 : 0 }),
        }).then(readJson).then(normPickResp);
    }

    function graphNodes() {
        const g = app.canvas?.graph;
        if (!g) return null;
        return g._nodes || g.nodes || [];
    }

    function getCount(node) {
        if (node.__h3Counter) return node.__h3Counter.value;
        let count = parseInt(findWidget(node, "model_count")?.value, 10);
        if (!Number.isFinite(count)) count = 3;
        return Math.max(1, Math.min(MAX_MODEL, count));
    }

    function domWidth(node) {
        return Math.max(180, Math.round(node?.size?.[0] ?? 280) - 30);
    }

    // ==================================================================
    // 自建数量步进器(彻底绕开画布数字控件箭头黑盒)
    // ==================================================================
    function hideWidgetVisually(node, w) {
        if (!w) return;
        w.type = "h3Hidden";
        w.computeSize = () => [0, -4];
        w.computeLayoutSize = () => ({ minHeight: 0, minWidth: 0 });
        w.hidden = true;
    }

    // 【V19】数量控件不再用自建步进器了 —— 面板顶部那对「＋增加大模型 / −减少大模型」
    // 就是它。这里只负责把原生 model_count 藏起来并缓存它的值。
    function setupCounter(node) {
        if (node.__h3Counter) return node.__h3Counter;
        const cw = findWidget(node, "model_count");
        if (!cw) return null;
        const start = Math.max(1, Math.min(MAX_MODEL, parseInt(cw.value, 10) || 1));
        node.__h3Counter = { value: start, cw };
        hideWidgetVisually(node, cw);
        return node.__h3Counter;
    }

    function setCounter(node, v, skipApply) {
        const c = node.__h3Counter;
        if (!c) return;
        const nv = Math.max(1, Math.min(MAX_MODEL, parseInt(v, 10) || 1));
        const changed = nv !== c.value;
        c.value = nv;
        if (c.input && document.activeElement !== c.input) c.input.value = String(nv);
        try { c.cw.value = nv; if (c.cw._state) c.cw._state.value = nv; } catch (e) { /* 忽略 */ }
        if (!changed || skipApply) return;
        if (node.__h3Snap) node.__h3Snap.count = nv;
        requestAnimationFrame(() => {
            try {
                applySlots(node);
                if (node.__h3Snap) node.__h3Snap.count = getCount(node);
            } catch (e) {
                console.warn("[H3 大模型] 调整槽位数量失败,巡检器会自动重试", e);
            }
        });
    }

    // ==================================================================
    // 尺寸重算
    // ==================================================================
    function updateNodeHeight(node) {
        try {
            syncPanel(node);          // 先按当前内容重测面板高度,再让节点跟着长
            if (typeof node.computeSize !== "function") return;
            const h = node.computeSize()[1];
            if (!Number.isFinite(h)) return;
            const w = node.size?.[0] ?? 0;
            const cur = node.size?.[1] ?? 0;
            if (Math.abs(cur - h) <= 0.5) return;
            node.setSize([w, h]);
            node.setDirtyCanvas?.(true, true);
            app.canvas?.setDirty(true, true);
        } catch (e) {
            console.warn("[H3 大模型] 重算尺寸失败", e);
        }
    }

    // ==================================================================
    // 槽位真删除/恢复(参考 Easy-Use 动态控件)
    // ==================================================================
    function createSlotWidgets(node, i) {
        const comboVals = findWidget(node, "model_name_1")?.options?.values || ["None"];
        const ws = [];

        ws.push(node.addWidget("combo", `model_name_${i}`, "None", () => {}, { values: comboVals }));
        ws.push(node.addWidget("toggle", `enable_model_${i}`, i === 1, () => {}));

        const ta = document.createElement("textarea");
        ta.rows = 2;
        const notesW = node.addDOMWidget(`manual_notes_${i}`, "custom", ta, {
            serialize: true,
            getValue: () => ta.value,
            setValue: (v) => { ta.value = String(v ?? ""); },
        });
        notesW.serialize = true;
        ws.push(notesW);

        const panelW = node.__h3PanelWidget || node.widgets[node.widgets.length - 1];
        const at = Math.max(0, node.widgets.indexOf(panelW));
        ws.forEach((w, k) => {
            const cur = node.widgets.indexOf(w);
            if (cur >= 0) node.widgets.splice(cur, 1);
            node.widgets.splice(at + k, 0, w);
        });

        for (const base of ROW_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (w) { const l = slotLabel(base, i); w.label = l; w.localized_name = l; }
        }
        hookExclusive(node, i);
        hideSlotWidgets(node, i);     // 【V19】控件建出来就藏起来,界面全由 DOM 面板画
        return ws;
    }

    // 【V20】把某个槽的数据全部清成"空槽"。
    // 为什么非清不可:减少槽位后,被收起来的槽如果还留着**已经被你删掉的模型名**,
    // ComfyUI 提交时会拿这个值去校验候选列表,值不在里面就直接报
    // "value not in list",整个工作流一直排队失败 —— 而且这个槽你还看不见。
    // 清成 "None"(后端认可的合法空值)就彻底没这回事了。
    function clearSlotData(node, i) {
        const defaults = { model_name: "None", enable_model: false, manual_notes: "" };
        for (const base of ROW_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (!w) continue;
            const dv = defaults[base];
            if (String(w.value ?? "") !== String(dv)) {
                w.value = dv;
                try { w.callback?.(dv); } catch (e) { /* 忽略 */ }
            }
            const el = w.element;
            if (el && "value" in el) el.value = String(dv);   // DOM textarea 同步
        }
        try { node.__h3OpenNotes?.delete(i); } catch (e) { /* 忽略 */ }
        if (node.__h3Snap) {
            delete node.__h3Snap[`model_name_${i}`];
            delete node.__h3Snap[`enable_model_${i}`];
            delete node.__h3Snap[`manual_notes_${i}`];
        }
    }

    function removeSlotWidgets(node, i) {
        clearSlotData(node, i);   // 【V20】先清干净再收起来:不留"看不见的脏槽"
        const ws = [];
        for (const base of ROW_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (!w) continue;
            const idx = node.widgets.indexOf(w);
            if (idx >= 0) node.widgets.splice(idx, 1);
            const el = w.element;
            if (el && el.style) el.style.display = "none";
            ws.push(w);
        }
        if (ws.length) {
            node.__h3Removed = node.__h3Removed || {};
            node.__h3Removed[i] = ws;
        }
    }

    function restoreSlotWidgets(node, i) {
        let ws = node.__h3Removed?.[i];
        if (!ws || !ws.length) {
            console.warn(`[H3 大模型] 槽 ${i} 的控件缓存丢失,已重建`);
            ws = createSlotWidgets(node, i);
            node.__h3Removed = node.__h3Removed || {};
            node.__h3Removed[i] = ws;
            return;
        }

        const panelW = node.__h3PanelWidget || node.widgets[node.widgets.length - 1];
        const at = Math.max(0, node.widgets.indexOf(panelW));
        ws.forEach((w, k) => {
            const cur = node.widgets.indexOf(w);
            if (cur >= 0) node.widgets.splice(cur, 1);
            node.widgets.splice(at + k, 0, w);
        });
        delete node.__h3Removed[i];

        for (const base of ROW_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (w) { const l = slotLabel(base, i); w.label = l; w.localized_name = l; }
        }
        hookExclusive(node, i);
        hideSlotWidgets(node, i);     // 【V19】恢复出来的槽同样保持隐藏
    }

    function applySlots(node, forceCount) {
        const count = forceCount ?? getCount(node);
        for (let i = 1; i <= MAX_MODEL; i++) {
            try {
                const present = !!findWidget(node, `model_name_${i}`);
                if (i <= count && !present) restoreSlotWidgets(node, i);
                else if (i > count && present) removeSlotWidgets(node, i);
            } catch (e) {
                console.warn(`[H3 大模型] 槽 ${i} 增删失败,稍后自动重试`, e);
                throw e;
            }
        }
        enforceExclusive(node);
        updateNodeHeight(node);
        node.setDirtyCanvas?.(true, true);
    }

    // ==================================================================
    // 多选启用（多选时由 queuePrompt 拦截器逐个模型依次提交，一张图一张图出）
    // ==================================================================
    function enforceExclusive(node) {
        return false;
    }

    function hookExclusive(node, i) {
        const w = findWidget(node, `enable_model_${i}`);
        if (!w || w.__h3ExHooked) return;
        w.__h3ExHooked = true;
        const origCb = w.callback;
        w.callback = function (v) {
            const r = typeof origCb === "function" ? origCb.apply(this, arguments) : undefined;
            try {
                if (node.__h3Ready) {
                    if (node.__h3Snap) node.__h3Snap[`enable_model_${i}`] = String(!!v);
                    renderActive(node);
                    node.setDirtyCanvas?.(true, true);
                }
            } catch (e) { /* 忽略 */ }
            return r;
        };
    }

    // ==================================================================
    // 保存值解析:widgets_values = [count, (model_name,enable,notes)*count]
    // ==================================================================
    function parseSavedValues(vals) {
        if (!Array.isArray(vals) || !vals.length) return null;
        const count = Math.max(1, Math.min(MAX_MODEL, parseInt(vals[0], 10) || 1));
        const slots = [];
        if (vals.length >= 1 + 3 * count) {
            for (let i = 0; i < count; i++) {
                const off = 1 + i * 3;
                slots.push({
                    name: vals[off],
                    enable: vals[off + 1] !== false,
                    notes: vals[off + 2],
                });
            }
            return { count, slots };
        }
        return null;
    }

    function assignWidget(node, name, v) {
        if (v === undefined || v === null) return;
        const w = findWidget(node, name);
        if (w) w.value = coerceForWidget(w, v);
    }

    const NOTE_BOX_H = 54;
    const NOTE_BOX_PAD = 16;

    function sizeTextBoxes(node) {
        for (let i = 1; i <= MAX_MODEL; i++) {
            const w = findWidget(node, `manual_notes_${i}`);
            if (!w) continue;

            if (!w.__h3Sized) {
                w.__h3Sized = true;
                w.computeLayoutSize = () => ({ minHeight: NOTE_BOX_H + 10, minWidth: 0 });
            }

            const el = w.element;
            if (!el || el.__h3Styled || !el.style) continue;
            el.__h3Styled = true;

            const ta = (el.tagName === "TEXTAREA" ? el : el.querySelector?.("textarea")) || el;
            if (ta && ta.style) {
                ta.style.height = NOTE_BOX_H + "px";
                ta.style.minHeight = NOTE_BOX_H + "px";
                ta.style.maxHeight = NOTE_BOX_H + "px";
                ta.style.boxSizing = "border-box";
                ta.style.paddingTop = NOTE_BOX_PAD + "px";
                ta.rows = 2;
                if (ta.tagName === "TEXTAREA") {
                    ta.placeholder = `第 ${i} 个大模型的备注(改这里会自动写回文档)`;
                }
            }
        }
    }

    // ==================================================================
    // 状态 / 工具
    // ==================================================================
    // 面板状态提示改成**浮动气泡**(照「智能LoRA加载」的做法)。
    // 原来它是面板里的一行文字,一出现/消失面板高度就跳、节点跟着抖;
    // 换成浮动层后不占版面。所有老调用点原样可用,不用改。
    function setStatus(node, text) {
        flash(node, text);
    }

    function coerceForWidget(w, v) {
        if (w && w.type === "number" && typeof v === "string" && v.trim() !== "") {
            const n = Number(v);
            if (Number.isFinite(n)) return n;
        }
        return v;
    }

    function fillWidget(node, i, base, value) {
        const full = `${base}_${i}`;
        const w = findWidget(node, full);
        if (!w) return;
        const v = coerceForWidget(w, value);
        if (String(w.value ?? "") === String(v ?? "")) return;
        w.value = v;
        if (node.__h3Snap) node.__h3Snap[full] = String(v ?? "");
    }

    // 选中模型 → 回填备注 + 探测架构
    function populate(node, i, modelName) {
        const name = String(modelName ?? "");
        if (!name || name === "None" || name === "none") {
            fillWidget(node, i, `manual_notes`, "");
            setStatus(node, `第 ${i} 个槽位未选模型,已清空备注。`);
            renderActive(node);
            return;
        }
        if (!api) {
            setStatus(node, "接口未就绪:按 Ctrl+F5 强制刷新浏览器。");
            return;
        }

        api.fetchApi("/h3_model_notes/query", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
        })
            .then(readJson)
            .then((r) => {
                const cur = String(findWidget(node, `model_name_${i}`)?.value ?? "");
                if (cur !== name) return;   // 期间换了文件,丢弃旧结果
                fillWidget(node, i, `manual_notes`, r.found ? (r.notes || "") : "");
                node.__h3Arch = node.__h3Arch || {};
                node.__h3Arch[i] = {
                    family: r.family || "",
                    family_display: r.family_display || "",
                    source: r.family_source || "",
                    evidence: r.family_evidence || "",
                };
                node.setDirtyCanvas?.(true, true);
                renderActive(node);
                if (r.found) {
                    setStatus(node, `第 ${i} 个:已从文档载入备注(改文本框会自动写回文档)`);
                } else {
                    setStatus(node, `第 ${i} 个:备注文档里还没登记。填好文本框会自动写入文档。`);
                }
            })
            .catch((e) => setStatus(node, "读取备注失败:" + (e?.message || e)));
    }

    function scheduleSave(node, i) {
        node.__h3SaveTimers = node.__h3SaveTimers || {};
        clearTimeout(node.__h3SaveTimers[i]);
        node.__h3SaveTimers[i] = setTimeout(() => saveSlot(node, i), SAVE_DEBOUNCE_MS);
    }

    function saveSlot(node, i) {
        const nameW = findWidget(node, `model_name_${i}`);
        const name = String(nameW?.value ?? "");
        if (!name || name === "None" || name === "none") return;
        if (!api) return;

        const notes = String(findWidget(node, `manual_notes_${i}`)?.value ?? "");
        api.fetchApi("/h3_model_notes/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, notes }),
        })
            .then(readJson)
            .then((r) => setStatus(node,
                r.ok
                    ? `备注已同步到文档 ✅ ${r.message}（重新选这个模型也会是改后的值）`
                    : `写入失败:${r.message || "未知原因"}`))
            .catch((e) => setStatus(node, "写入失败:" + (e?.message || e)));
    }

    // ==================================================================
    // 面板小控件(与「智能LoRA加载」同款外观 —— 两个节点的 UI 保持一致)
    // ==================================================================
    const INP_CSS = [
        "box-sizing:border-box", "width:100%", "font-size:11px", "font-family:inherit",
        "color:inherit", "background:rgba(127,127,160,0.10)",
        "border:1px solid rgba(160,160,190,0.45)", "border-radius:4px", "padding:2px 4px",
    ].join(";");
    function stopKeys(el) {
        el.addEventListener("keydown", (e) => e.stopPropagation());
        el.addEventListener("keyup", (e) => e.stopPropagation());
    }
    function mkTextarea(value, rows, onInput) {
        const el = document.createElement("textarea");
        el.value = value == null ? "" : value;
        el.rows = rows || 3;
        el.style.cssText = INP_CSS + ";resize:vertical;min-height:40px";
        el.addEventListener("input", () => { if (onInput) onInput(el.value); });
        stopKeys(el);
        return el;
    }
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
        el.addEventListener("change", () => { if (onChange) onChange(el.value); });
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
        lb.style.cssText = "flex:0 0 34px;font-size:10px;opacity:.75;padding-top:3px;user-select:none";
        const box = document.createElement("div");
        box.style.cssText = "flex:1 1 auto;min-width:0";
        box.appendChild(el);
        row.appendChild(lb); row.appendChild(box);
        return row;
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

    // 水印(文案在后端下发,前端只显示 + 独立复算校验)—— 居中显示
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

    // 浮动提示:面板状态换它显示(原来是面板里的一行文字,一出现/消失面板高度就跳)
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

    function isOn(node, i) { return findWidget(node, `enable_model_${i}`)?.value === true; }
    function setOn(node, i, v) {
        const w = findWidget(node, `enable_model_${i}`);
        if (w) w.value = !!v;
    }
    function realName(v) {
        const t = String(v == null ? "" : v);
        return !!t && t !== "None" && t !== "none";
    }

    // ==================================================================
    // 面板:整块 DOM 自绘(顶部增减 / 槽位卡片 / 底部文档按钮 / 居中水印)
    // 数据仍存在原生控件里(model_name_i / enable_model_i / manual_notes_i),
    // 只是全部隐藏起来,由这块面板读写并显示 —— 和「智能LoRA加载」同一套做法。
    // ==================================================================
    function syncPanel(node) {
        const root = node.__h3Panel;
        const w = findWidget(node, "h3panel");
        if (!root || !w) return false;
        try {
            const nw = domWidth(node);
            root.style.setProperty("width", nw + "px", "important");
            root.style.setProperty("max-width", nw + "px", "important");
            root.style.overflow = "visible";
            root.style.height = "auto";
            root.style.maxHeight = "none";
            if (node.__h3LastDomW !== nw) {
                node.__h3LastDomW = nw;
                try { getSplit(node).scheduleFit(); } catch (e) { /* 忽略 */ }
            }
            const holder = root.parentElement;
            if (holder && holder.style) {
                holder.style.overflow = "visible";
                holder.style.height = "auto";
            }
            node.__h3PanelH = root.scrollHeight || root.offsetHeight || 0;
            w.computeLayoutSize = () => ({ minHeight: node.__h3PanelH || 0, minWidth: 0 });
            w.computeSize = () => [domWidth(node), node.__h3PanelH || 0];
        } catch (e) { /* 忽略 */ }
        return true;
    }

    function buildPanel(node) {
        if (node.__h3Panel) return;

        const root = document.createElement("div");
        root.className = "h3-model-panel";
        root.style.cssText = [
            "box-sizing:border-box", "padding:6px 8px",
            "background:rgba(127,119,221,0.06)",
            "border:1px solid rgba(127,119,221,0.28)", "border-radius:8px",
            "font-size:11px", "line-height:1.5", "color:var(--input-text,#333)",
            "user-select:text", "height:auto",
            "word-break:break-all", "overflow-wrap:anywhere",
        ].join(";");
        root.style.setProperty("width", domWidth(node) + "px", "important");
        root.style.setProperty("max-width", domWidth(node) + "px", "important");

        // 支持从 Buchi管理「模型管理」直接拖拽模型卡片到本节点添加
        root.addEventListener("dragover", (e) => {
            if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("application/x-buchi-asset")) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "copy";
            root.style.outline = "2px dashed #6366f1";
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
                if (payload.kind !== "model") return;
                const norm = (s) => String(s || "").replace(/\\/g, "/").toLowerCase();
                const relN = norm(payload.rel);
                const baseN = norm(payload.rel).split("/").pop() || norm(payload.name);
                const w1 = findWidget(node, "model_name_1");
                const vals = Array.isArray(w1?.options?.values) ? w1.options.values : [];
                let matched = vals.find((v) => v && v !== "None" && (norm(v) === relN || relN.endsWith("/" + norm(v)) || norm(v).endsWith("/" + relN)));
                if (!matched && baseN) matched = vals.find((v) => v && v !== "None" && norm(v).split("/").pop() === baseN);
                if (!matched) {
                    const stripped = String(payload.rel || "").replace(/^[^/\\]+[/\\]/, "");
                    matched = stripped || payload.rel || payload.name;
                }
                if (matched) applyBatchModels(node, [matched]);
            } catch (err) {
                console.warn("[H3 大模型] 拖拽添加失败", err);
            }
        });

        try {
            node.addDOMWidget("h3panel", "div", root, { serialize: false });
        } catch (e) {
            console.warn("[H3 大模型] addDOMWidget 不可用,面板降级", e);
        }
        const pw = findWidget(node, "h3panel");
        if (pw) {
            pw.serialize = false;
            if (pw.options) pw.options.serialize = false;
        }

        node.__h3Panel = root;
        node.__h3PanelWidget = pw;
        node.__h3AddModels = (list) => applyBatchModels(node, list);
        node.__h3RemoveSlot = (slotIdx) => {
            const mw = findWidget(node, `model_name_${slotIdx}`);
            if (mw) { mw.value = "None"; renderPanel(node, true); }
        };
        bindPanelSelect(node, root);      // 点面板任何地方也算"点了这个节点"(水印才会出来)
        renderPanel(node, true);
        syncPanel(node);

        // 内容盒尺寸一变(按钮换行/文字折行等)就自动重测高度。
        // syncPanel 只改 holder.minHeight 和 root 宽度(值不变时无变化),不会反过来改
        // root 高度,所以不会触发死循环。
        try {
            node.__h3PanelRO = new ResizeObserver(() => {
                requestAnimationFrame(() => {
                    try { if (syncPanel(node)) updateNodeHeight(node); } catch (e) { /* 忽略 */ }
                });
            });
            node.__h3PanelRO.observe(root);
        } catch (e) { /* 老前端没有 ResizeObserver,靠 onResize + 巡检兜底 */ }
    }

    // 「目录 / 文件名」显示(和 LoRA 面板同款);模型树没拉到就退化成拆路径

    // ==================================================================
    // 名字框 / 备注框之间的分栏宽度 —— 按节点独立管理，不影响其他节点
    // 自动模式：优先保证模型名字全部展示（用不受画布缩放影响的逻辑像素实测）
    // 手动模式：以用户手工拖动滑块的位置为准，并持久化到 node.properties
    // ==================================================================
    const SPLIT_PROP_KEY = "__h3SplitManualW";
    function getSplit(node) {
        if (node.__h3Split) return node.__h3Split;
        const S = { mode: "auto", w: 0, autoW: 0, raf: 0 };
        const all = () => {
            const r = node.__h3Panel || node.__h3PanelRoot;
            return r ? Array.from(r.querySelectorAll(".h3-name-box")) : [];
        };
        // 只给右侧分隔条 + 间距 + 备注框留极小保底空间(48px)，优先把宽度让给模型名字全部显示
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

    // 两框中间的可拖动分隔条:左右拖调节当前节点名字框/备注框宽窄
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

    function modelPickerLabel(node, rawVal) {
        const raw = String(rawVal == null ? "" : rawVal);
        if (!realName(raw)) return "（未选）";
        const n = raw.replace(/\//g, "\\");
        const tree = node.__h3PickModel;
        if (tree && tree.root) {
            for (const f of (tree.root.all || [])) {
                if (f.name === raw || f.name === n) {
                    return f.label;   // 【V22】只显示文件名(完整路径悬停名字框可见)
                }
            }
        }
        const i = n.lastIndexOf("\\");
        let base = n.slice(i + 1);
        if (/\.safetensors$/i.test(base)) base = base.slice(0, -".safetensors".length);
        return base;
    }

    // 序号 = 把整行(模型 / 开关 / 备注)搬到目标位次,其余顺移,序号归位 1..N
    function reorderSlots(node, src, target) {
        const count = getCount(node);
        if (src == null || target == null) { renderPanel(node, true); return; }
        src = Math.max(1, Math.min(count, src));
        target = Math.max(1, Math.min(count, target));
        // 【V24】调序前先把还没落盘的备注立即保存——防抖没到就被调序打断会出两个问题:
        // ①刚改的备注还没写进文档,马上被巡检 populate 用文档旧值覆盖;
        // ②防抖到点后 saveSlot 会拿"调序后"的槽位写文档,把备注写到错误的模型名下。这里一次清账。
        const timers = node.__h3SaveTimers || {};
        Object.keys(timers).forEach((k) => {
            clearTimeout(timers[k]);
            const si = parseInt(k, 10);
            if (si >= 1 && si <= count) saveSlot(node, si);
        });
        node.__h3SaveTimers = {};
        const rows = [];
        for (let i = 1; i <= count; i++) {
            rows.push(ROW_BASES.map((b) => findWidget(node, `${b}_${i}`)?.value));
        }
        const moved = rows.splice(src - 1, 1)[0];
        rows.splice(target - 1, 0, moved);
        rows.forEach((r, idx) => {
            const i = idx + 1;
            ROW_BASES.forEach((b, k) => fillWidget(node, i, b, r[k]));
        });
        // 【V24】把巡检快照直接刷成重排后的值。不能用 count=-1 让巡检器"整轮重认":
        // 那会触发逐槽 populate,拿文档里的旧备注覆盖你刚改的备注(丢备注就是它干的)。
        if (node.__h3Snap) {
            for (let i = 1; i <= count; i++) {
                node.__h3Snap[`model_${i}`] = String(findWidget(node, `model_name_${i}`)?.value ?? "");
                node.__h3Snap[`enable_${i}`] = !!findWidget(node, `enable_model_${i}`)?.value;
                node.__h3Snap[`manual_notes_${i}`] = String(findWidget(node, `manual_notes_${i}`)?.value ?? "");
            }
        }
        renderActive(node);
        renderPanel(node, true);
        updateNodeHeight(node);
        node.setDirtyCanvas?.(true, true);
    }

    // 隐藏某个槽位的三个数据控件(值仍在控件里,后端照常按名取值)
    function hideSlotWidgets(node, i) {
        for (const base of ROW_BASES) {
            const w = findWidget(node, `${base}_${i}`);
            if (!w) continue;
            w.hidden = true;
            try {
                w.computeSize = () => [0, -4];
                w.computeLayoutSize = () => ({ minHeight: 0, minWidth: 0 });
            } catch (e) { /* 忽略 */ }
            const el = w.element;
            if (el && el.style) el.style.display = "none";
            const ta = el && el.querySelector ? el.querySelector("textarea") : null;
            if (ta && ta.style) ta.style.display = "none";
        }
    }
    // 把所有数据控件藏起来(数量控件 + 10 个槽位)—— 面板自绘后它们只负责存值
    function hideAllDataWidgets(node) {
        hideWidgetVisually(node, findWidget(node, "model_count"));
        for (let i = 1; i <= MAX_MODEL; i++) hideSlotWidgets(node, i);
    }

    // 收集每个 combo 控件的"合法候选集合"(后端 INPUT_TYPES 给的,不含后来补进去的 ghost 值)。
    // 用来判断某槽当前选的模型是不是已经不在候选里(=文件被删了)。
    function collectValidOpts(node) {
        node.__h3ValidOpts = node.__h3ValidOpts || {};
        const names = ["model_count"];
        for (let i = 1; i <= MAX_MODEL; i++) for (const b of ROW_BASES) names.push(`${b}_${i}`);
        for (const nm of names) {
            const w = findWidget(node, nm);
            if (w && Array.isArray(w.options?.values)) node.__h3ValidOpts[nm] = new Set(w.options.values);
        }
    }
    // 把隐藏槽当前指向的(可能已删除的)值补进 combo 候选,防止 ComfyUI 加载/入队时把它当
    // "无效输入"预标红。先 collect 再 heal → __h3ValidOpts 不含 ghost 值,失效判断才准。
    function healComboOpts(node) {
        for (let i = 1; i <= MAX_MODEL; i++) {
            const w = findWidget(node, `model_name_${i}`);
            if (!w || !Array.isArray(w.options?.values)) continue;
            const v = w.value;
            if (v && v !== "None" && v !== "none" && !w.options.values.includes(v)) {
                w.options.values = w.options.values.slice();
                w.options.values.push(v);
            }
        }
    }
    // 某槽的模型文件是否已不存在(前端只能判断"当前值是否还在合法候选里")
    function isSlotMissing(node, base, i) {
        const w = findWidget(node, `${base}_${i}`);
        if (!w) return false;
        const v = w.value;
        if (!v || v === "None" || v === "none") return false;
        const valid = node.__h3ValidOpts ? node.__h3ValidOpts[`${base}_${i}`] : null;
        if (valid) {
            if (valid.has(v)) return false;
            const norm = String(v).replace(/\\/g, "/");
            for (const opt of valid) {
                if (String(opt).replace(/\\/g, "/") === norm) return false;
            }
            return true;
        }
        return false;
    }

    function renderPanel(node, force) {
        const root = node.__h3Panel;
        if (!root) return;
        // 焦点保护:面板里有输入框正在用时先不重建 DOM(否则打断打字、抢走焦点)。
        // 用户主动操作传 force=true 绕开,保证即时生效。
        const ae = document.activeElement;
        if (!force && ae && root.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
            if (!node.__h3PendRender) {
                node.__h3PendRender = true;
                ae.addEventListener("blur", () => {
                    node.__h3PendRender = false;
                    try { renderPanel(node, true); updateNodeHeight(node); } catch (e) { /* 忽略 */ }
                }, { once: true });
            }
            return;
        }
        const count = getCount(node);
        const openSet = node.__h3OpenNotes || (node.__h3OpenNotes = new Set());
        root.innerHTML = "";

        // ===== ① 顶部紧凑栏:提示 + 增加/减少 =====
        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;padding:0 2px";
        const title = document.createElement("div");
        title.textContent = "大模型 · 可多选（多选逐张出图）";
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
                    ? "background:rgba(99,102,241,0.18);border:1px solid rgba(99,102,241,0.48);color:#c7d2fe"
                    : "background:#222530;border:1px solid #323646;color:#cbd5e1",
            ].join(";");
            b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
            return b;
        };
        const batchB = mkMiniBtn("批量选择", false, () => {
            openModelPicker(node, 1, null, null, { initialMulti: true });
        });
        const addB = mkMiniBtn("+ 添加", true, () => {
            const c = getCount(node);
            if (c >= MAX_MODEL) { flash(node, `最多 ${MAX_MODEL} 个大模型槽。`, true); return; }
            setCounter(node, c + 1);
            setTimeout(() => {
                try { renderPanel(node, true); updateNodeHeight(node); } catch (e) { /* 忽略 */ }
            }, 60);
        });
        const delB = mkMiniBtn("− 减少", false, () => {
            const cur = getCount(node);
            if (cur <= 1) { flash(node, "至少要保留 1 个大模型槽。", true); return; }
            const rawName = String(findWidget(node, `model_name_${cur}`)?.value ?? "");
            const gone = (rawName && rawName !== "None") ? rawName.split(/[\\/]/).pop() : "";
            if (isOn(node, cur)) {
                setOn(node, cur, false);
                setOn(node, cur - 1, true);
            }
            openSet.delete(cur);
            clearSlotData(node, cur);
            setCounter(node, cur - 1);
            flash(node, `已删除第 ${cur} 槽${gone ? "「" + gone + "」" : ""}`, false);
            renderActive(node);
            setTimeout(() => {
                try { renderPanel(node, true); updateNodeHeight(node); } catch (e) { /* 忽略 */ }
            }, 60);
        });
        topActs.append(batchB, addB);
        top.append(title, topActs);
        root.appendChild(top);

        // ===== ③ 每个大模型槽:双区胶囊开关 + 模型名 + 备注 =====
        for (let i = 1; i <= count; i++) {
            const on = isOn(node, i);
            const card = document.createElement("div");
            const missing = isSlotMissing(node, "model_name", i);
            let borderColor, bg, leftBar;
            if (missing && on) {
                borderColor = "#ff4040"; bg = "rgba(255,64,64,0.12)"; leftBar = "3px solid #ff4040";
            } else if (missing && !on) {
                borderColor = "#e0a000"; bg = "rgba(224,160,0,0.10)"; leftBar = "3px solid #e0a000";
            } else if (on) {
                borderColor = "rgba(99,102,241,0.42)";
                bg = "linear-gradient(90deg, rgba(99,102,241,0.16) 0%, rgba(28,30,39,0.92) 42%)";
                leftBar = "3px solid #6366f1";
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

            const raw = String(findWidget(node, `model_name_${i}`)?.value ?? "None");
            // 双区圆润胶囊 [ 1 | ▾ ]：左边大号数字切换启用(互斥)，右边下拉箭头选序号排序
            const cap = document.createElement("div");
            cap.style.cssText = [
                "display:inline-flex", "align-items:center", "flex:0 0 auto",
                "width:52px", "height:28px", "border-radius:14px", "overflow:hidden", "box-sizing:border-box",
                "user-select:none",
                on
                    ? "background:#6366f1;color:#fff;border:1px solid #818cf8;box-shadow:0 0 8px rgba(99,102,241,0.45)"
                    : "background:#222531;color:#94a3b8;border:1px solid #323646",
            ].join(";");

            const thumbBtn = document.createElement("button");
            thumbBtn.type = "button";
            thumbBtn.textContent = String(i);
            thumbBtn.title = on ? "已启用（点击关闭；互斥单选）" : "点击启用此大模型（互斥单选）";
            thumbBtn.style.cssText = "cursor:pointer;flex:1 1 auto;height:100%;border:0;background:transparent;color:inherit;font-size:14px;font-weight:700;padding:0;font-family:inherit;line-height:1";
            thumbBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const nv = !isOn(node, i);
                setOn(node, i, nv);
                if (node.__h3Snap) node.__h3Snap.count = -1;
                renderActive(node);
                renderPanel(node, true);
                updateNodeHeight(node);
                node.setDirtyCanvas?.(true, true);
            });

            const ordWrap = document.createElement("div");
            ordWrap.style.cssText = "position:relative;flex:0 0 22px;height:100%;display:flex;align-items:center;justify-content:center;border-left:1px solid " + (on ? "rgba(255,255,255,0.28)" : "rgba(148,163,184,0.22)");
            const arrow = document.createElement("span");
            arrow.textContent = "▾";
            arrow.style.cssText = "font-size:14px;opacity:.9;pointer-events:none;line-height:1";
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
            cap.append(thumbBtn, ordWrap);
            row.appendChild(cap);

            // 模型名 + 备注（去硬边框，用深底色区分层次）
            const pickWrap = document.createElement("div");
            pickWrap.style.cssText = "display:flex;gap:5px;align-items:center;flex:1 1 auto;min-width:0";
            const txt = document.createElement("div");
            txt.textContent = modelPickerLabel(node, raw);
            txt.title = raw + "\n（点击打开可视化选择器 · 拖中间竖条调宽窄）";
            const splitW = getSplit(node).getW();
            txt.style.cssText = [
                "box-sizing:border-box", "font-size:11px", "font-weight:500", "font-family:inherit",
                "color:#f1f5f9", "background:#15171e", "border:1px solid transparent",
                "border-radius:6px", "padding:5px 8px", "cursor:pointer",
                "min-width:0", "overflow:hidden", "text-overflow:ellipsis", "white-space:nowrap",
                "flex:0 1 auto", "width:" + (splitW > 0 ? splitW + "px" : "auto"), "max-width:none",
                "opacity:" + (realName(raw) ? "1" : ".55"),
            ].join(";");
            txt.className = "h3-name-box";
            txt.addEventListener("click", () => {
                if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
                const first = !node.__h3PickModel;
                fetchModelTree(first).then((t) => {
                    node.__h3PickModel = t;
                    node.__h3PickAnchor = txt;
                    openModelPicker(node, i, mkButton, (nv) => {
                        fillWidget(node, i, "model_name", nv);
                        if (node.__h3Snap) node.__h3Snap.count = -1;
                        renderPanel(node, true);
                        updateNodeHeight(node);
                        populate(node, i, nv);
                        node.setDirtyCanvas?.(true, true);
                    });
                }).catch((e) => flash(node, "读取模型清单失败:" + (e?.message || e), true));
            });
            pickWrap.appendChild(txt);
            pickWrap.appendChild(mkSplitter(node, txt));
            const note = String(findWidget(node, `manual_notes_${i}`)?.value || "");
            const nb = document.createElement("input");
            nb.type = "text";
            nb.value = note;
            nb.placeholder = "点击添加备注...";
            nb.title = note || "点击添加备注...";
            nb.style.cssText = "box-sizing:border-box;width:auto;flex:1 1 0;min-width:0;font-size:11px;font-family:inherit;color:#cbd5e1;background:#15171e;border:1px solid transparent;border-radius:6px;padding:5px 8px;outline:none";
            nb.addEventListener("focus", () => { nb.style.borderColor = "#6366f1"; });
            nb.addEventListener("blur", () => { nb.style.borderColor = "transparent"; });
            nb.addEventListener("input", () => { fillWidget(node, i, "manual_notes", nb.value); scheduleSave(node, i); });
            stopKeys(nb);
            pickWrap.appendChild(nb);
            row.appendChild(pickWrap);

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
                    setTimeout(() => { try { renderPanel(node, true); updateNodeHeight(node); } catch (e) {} }, 40);
                    return;
                }
                const fields = ["enable_model", "model_name", "manual_notes", "model_type", "clip_type", "weight_dtype"];
                for (let k = i; k < cur; k++) {
                    for (const fn of fields) {
                        const dst = findWidget(node, `${fn}_${k}`);
                        const src = findWidget(node, `${fn}_${k + 1}`);
                        if (dst && src) dst.value = src.value;
                    }
                }
                clearSlotData(node, cur);
                setCounter(node, cur - 1);
                renderActive(node);
                setTimeout(() => { try { renderPanel(node, true); updateNodeHeight(node); } catch (e) {} }, 40);
            });
            row.appendChild(rmBtn);

            if (missing) {
                const badge = document.createElement("div");
                badge.textContent = on
                    ? "⚠ 模型文件已删除（此槽已启用，运行将报错 —— 请重选模型或删除该槽）"
                    : "⚠ 模型文件已删除（未启用，不影响当前运行）";
                badge.style.cssText = "font-size:10px;font-weight:600;padding:2px 6px;line-height:1.4;" +
                    (on ? "color:#ff6b6b;background:rgba(255,64,64,0.14)" : "color:#e0a000;background:rgba(224,160,0,0.12)");
                card.appendChild(badge);
            }
            card.appendChild(row);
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
        const btnOpen = mkGhostBtn("📄 模型备注", () => {
            if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
            flash(node, "正在用系统默认程序打开文档…");
            api.fetchApi("/h3_model_notes/open", { method: "POST" })
                .then(readJson)
                .then((r) => flash(node, r.ok
                    ? `已打开文档:${r.path}`
                    : `无法自动打开(${r.error || "未知原因"}),请手动打开:${r.path}`, !r.ok))
                .catch((e) => flash(node, "打开失败:" + (e?.message || e), true));
        });
        btnOpen.title = "打开模型备注文档 (model_notes.json)";
        const btnReload = mkGhostBtn("↻ 重读文档", () => {
            if (!api) { flash(node, "接口未就绪,请 Ctrl+F5 刷新浏览器。", true); return; }
            flash(node, "正在重读文档…");
            api.fetchApi("/h3_model_notes/reload", { method: "POST" })
                .then(readJson)
                .then((r) => flash(node, `文档已重读,共 ${r.count} 条登记。`))
                .catch((e) => flash(node, "重读失败:" + (e?.message || e), true));
        });
        btnReload.title = "重新读取 model_notes.json";
        const btnAi = mkGhostBtn("✨ AI补全", () => {
            if (!api || !window.__H3_AI_NOTES__) { flash(node, "AI补全模块未就绪,请 Ctrl+F5 刷新。", true); return; }
            const names = [];
            for (let i = 1; i <= getCount(node); i++) {
                const v = String(findWidget(node, `model_name_${i}`)?.value ?? "").trim();
                if (v && v !== "None" && v !== "none") names.push(v);
            }
            if (!names.length) { flash(node, "请先选择至少一个大模型。", true); return; }
            flash(node, `正在用本地 Ollama 补全 ${names.length} 个大模型备注…`);
            window.__H3_AI_NOTES__.enrichItems(api, "model", names, false).then((res) => {
                if (!res || !res.ok) { flash(node, res?.message || "AI补全失败", true); return; }
                const byName = {};
                for (const item of (res.results || [])) if (item?.name) byName[item.name] = item;
                for (let i = 1; i <= getCount(node); i++) {
                    const nm = String(findWidget(node, `model_name_${i}`)?.value ?? "").trim();
                    const hit = byName[nm];
                    if (!hit || !hit.ok) continue;
                    const nw = findWidget(node, `manual_notes_${i}`);
                    if (hit.notes && nw && !String(nw.value ?? "").trim()) {
                        nw.value = hit.notes;
                        if (nw.element && "value" in nw.element) nw.element.value = hit.notes;
                    }
                }
                renderPanel(node, true);
                if (syncPanel(node)) updateNodeHeight(node);
                const msg = `AI补全完成：新增 ${res.updated || 0} 条，保留手写 ${res.skipped || 0} 条` + (res.failed ? `，失败 ${res.failed} 条` : "");
                flash(node, msg, (res.updated || 0) === 0 && (res.failed || 0) > 0);
            }).catch((e) => flash(node, "AI补全失败:" + (e?.message || e), true));
        });
        btnAi.title = "通过 Civitai 哈希 + 本地 Ollama 自动补全空白槽位的使用技巧（不覆盖已手写内容）";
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

    // 计算"当前启用/选中的大模型"架构,挂到 node.__h3ModelFamily 供下游
    // 「智能 LoRA 加载」读取(做架构预判)。面板已精简(只留水印+按钮),
    // 不再有"当前模型+架构"的展示行,所以这里只算不画。
    function renderActive(node) {
        const count = getCount(node);
        // 优先"启用"的;其次"第一个选中"的(兜底)
        let activeIdx = -1;
        for (let i = 1; i <= count; i++) {
            if (findWidget(node, `enable_model_${i}`)?.value === true) { activeIdx = i; break; }
        }
        if (activeIdx < 0) {
            for (let i = 1; i <= count; i++) {
                const n = String(findWidget(node, `model_name_${i}`)?.value ?? "");
                if (n && n !== "None" && n !== "none") { activeIdx = i; break; }
            }
        }
        if (activeIdx < 0) {
            node.__h3ModelFamily = "";      // 没有启用中的模型 → 不对外提供架构
            return;
        }
        const arch = (node.__h3Arch && node.__h3Arch[activeIdx]) || {};
        // 下游的 H3 智能 LoRA 加载器会读它来做出图前的架构预判
        node.__h3ModelFamily = arch.family || "";
    }

    // ==================================================================
    // 巡检器(带签名提前返回,避免卡顿)
    // ==================================================================
    function watch(node) {
        if (!node.__h3Ready) return;
        const snap = node.__h3Snap;
        const count = getCount(node);

        // 【V20】脏槽自愈:把"超出当前槽数"的槽清干净(槽数没变过就跳过,零开销)。
        // 已经坏掉的老工作流不用重新拖节点,打开就会被自动清掉,提交不再报错。
        if (snap.__sanCnt !== count) {
            snap.__sanCnt = count;
            for (let i = count + 1; i <= MAX_MODEL; i++) clearSlotData(node, i);
        }

        let sig = count + "|";
        for (let i = 1; i <= count; i++) {
            sig += findWidget(node, `model_name_${i}`)?.value + ",";
            sig += findWidget(node, `enable_model_${i}`)?.value + ",";
            sig += findWidget(node, `manual_notes_${i}`)?.value + ";";
        }
        // 【V6】防溢出保险③:节点宽度被拖拽后必须重测面板(签名里没有宽度,
        // 原来值不变就提前返回,宽变了面板高度还是旧值 → 底部框戳出节点)。
        const curW = Math.round(node.size?.[0] ?? 0);
        if (curW !== snap.__w) {
            snap.__w = curW;
            if (syncPanel(node)) updateNodeHeight(node);
        }

        if (sig === snap.__sig) return;
        snap.__sig = sig;

        syncPanel(node);
        updateNodeHeight(node);

        if (snap.count !== count) {
            applySlots(node);   // applySlots 内部会 enforceExclusive + 重算高度
            snap.count = count;
        }

        // 互斥兜底(恢复出来的旧工作流可能多个开启)
        if (enforceExclusive(node)) renderActive(node);

        // 【V19】值变了要把面板文字同步过去 —— DOM 面板不靠原生控件回调,
        // 靠这里(以及各处的主动重绘)。面板带焦点保护,正在打字时不会重建。
        renderPanel(node);

        for (let i = 1; i <= count; i++) {
            const modelName = String(findWidget(node, `model_name_${i}`)?.value ?? "");
            if (snap[`model_${i}`] !== modelName) {
                snap[`model_${i}`] = modelName;
                populate(node, i, modelName);
                continue;
            }

            // 开关变化 → 重渲染第一行(开启会触发 hookExclusive,这里兜底关闭情形)
            const en = !!findWidget(node, `enable_model_${i}`)?.value;
            if (snap[`enable_${i}`] === undefined) snap[`enable_${i}`] = en;
            else if (snap[`enable_${i}`] !== en) { snap[`enable_${i}`] = en; renderActive(node); }

            // 手工改备注 → 防抖写回文档
            const nkey = `manual_notes_${i}`;
            const nv = String(findWidget(node, nkey)?.value ?? "");
            if (snap[nkey] === undefined) { snap[nkey] = nv; continue; }
            if (snap[nkey] !== nv) { snap[nkey] = nv; scheduleSave(node, i); }
        }
    }

    let tickTimer = null;
    function tick() {
        try {
            const nodes = graphNodes();
            if (!nodes) return;
            for (const n of nodes) {
                if (n?.type === NODE_TYPE) {
                    watch(n);
                }
            }
        } catch (e) { /* 忽略 */ }
    }

    // 【V13】本节点不再有「工作流库」区块 —— 模型备注存在本机 model_notes.json,
    // 不需要跟着工作流走。底部那两个按钮(打开备注总文档 / 重新读取文档)在
    // buildPanel 里直接 append 到面板,所以这里没有要补挂的东西。
    function ensureBundleSection(node, root) {
        return false;
    }

    function ensureReady(node) {
        if (node.__h3Ready) return;
        node.__h3Ready = true;
        node.__h3Snap = { count: -1 };
        try {
            applyLabels(node);
            setupCounter(node);
            buildPanel(node);          // 建面板根 + 先画一次
            applySlots(node);          // 建/删槽位控件(建出来就是隐藏的)
            hideAllDataWidgets(node);  // 所有数据控件藏起来,交给面板显示
            collectValidOpts(node);    // 记下"合法候选",用于判断哪些槽指向已删文件
            healComboOpts(node);       // 把隐藏槽已删文件的当前值补进候选,防 ComfyUI 预标红
            fetchWatermark(node);
            renderPanel(node, true);   // 控件齐了再画一次
            updateNodeHeight(node);
        } catch (e) {
            console.warn("[H3 大模型] 初始化失败", e);
        }
        setTimeout(() => {
            try { syncPanel(node); updateNodeHeight(node); renderActive(node); } catch (e) { /* 忽略 */ }
        }, 80);
    }

    function applyLabels(node) {
        for (const [name, label] of Object.entries(BASE_LABEL)) {
            const w = findWidget(node, name);
            if (w) { w.label = label; w.localized_name = label; }
        }
        for (let i = 1; i <= MAX_MODEL; i++) {
            for (const base of ROW_BASES) {
                const w = findWidget(node, `${base}_${i}`);
                if (w) { const l = slotLabel(base, i); w.label = l; w.localized_name = l; }
            }
        }
    }

    function removeStaleOutputs(node) {
        if (!Array.isArray(node.outputs)) return;
        node.outputs = node.outputs.filter((o) => {
            const n = String(o?.name || "");
            if (n === "模型" || n === "MODEL") return true;
            if (Array.isArray(o.links) && o.links.length) {
                o.hidden = true;
                o.label = "";
                return true;
            }
            return false;
        });
    }

    // ==================================================================
    // 注册扩展
    // ==================================================================
    app.registerExtension({
        name: "H3.SmartModel",

        async setup() {
            if (tickTimer === null) {
                setTimeout(() => { if (tickTimer === null) tickTimer = setInterval(tick, TICK_MS); }, 1500);
            }
            // 查找激活且多选（>=2个有效大模型）的 H3SmartModelLoader 节点
            const findMultiModelNode = () => {
                const nodes = (app && app.graph && app.graph._nodes) || [];
                return nodes.find((n) => {
                    if (!n || n.type !== NODE_TYPE) return false;
                    if (n.mode === 2 || n.mode === 4) return false;
                    const rc = (n.inputs || []).find((inp) => inp && inp.name === "route_ctrl");
                    if (rc && rc.link != null) return false;
                    const cnt = getCount(n);
                    let onCnt = 0;
                    for (let i = 1; i <= cnt; i++) {
                        const en = findWidget(n, `enable_model_${i}`)?.value === true;
                        const mn = String(findWidget(n, `model_name_${i}`)?.value ?? "").trim();
                        if (en && mn && mn !== "None") onCnt++;
                    }
                    return onCnt >= 2;
                }) || null;
            };
            const runWithEachSelectedModel = async (target, fn) => {
                if (!target) return await fn(0, 1);
                const cnt = getCount(target);
                const saved = {};
                const picked = [];
                for (let i = 1; i <= cnt; i++) {
                    const w = findWidget(target, `enable_model_${i}`);
                    const en = w?.value === true;
                    saved[i] = en;
                    const mn = String(findWidget(target, `model_name_${i}`)?.value ?? "").trim();
                    if (en && mn && mn !== "None") picked.push(i);
                }
                if (picked.length <= 1) return await fn(0, 1);
                let lastRes;
                try {
                    for (let k = 0; k < picked.length; k++) {
                        const slotIdx = picked[k];
                        for (let i = 1; i <= cnt; i++) {
                            const w = findWidget(target, `enable_model_${i}`);
                            if (w) w.value = (i === slotIdx);
                        }
                        lastRes = await fn(k, picked.length);
                    }
                } finally {
                    for (let i = 1; i <= cnt; i++) {
                        const w = findWidget(target, `enable_model_${i}`);
                        if (w) w.value = !!saved[i];
                    }
                    try { renderActive(target); } catch (_) { /* 忽略 */ }
                }
                return lastRes;
            };
            // 供图文批量处理流水线调用：多选大模型时逐个跑完再切下一个（后端自动清显存+内存）
            window.__H3_RUN_PER_MODEL__ = async (fn) => {
                if (app.__h3MultiModelDispatching) return await fn(0, 1);
                const target = findMultiModelNode();
                if (!target) return await fn(0, 1);
                app.__h3MultiModelDispatching = true;
                try {
                    return await runWithEachSelectedModel(target, fn);
                } finally {
                    app.__h3MultiModelDispatching = false;
                }
            };
            // 顶部「运行」按钮：多选大模型时逐个入队，每次只驻留 1 个大模型
            if (app && typeof app.queuePrompt === "function" && !app.__h3MultiModelHooked) {
                app.__h3MultiModelHooked = true;
                const origQueuePrompt = app.queuePrompt.bind(app);
                app.queuePrompt = async function (...args) {
                    if (app.__h3MultiModelDispatching) return await origQueuePrompt(...args);
                    const target = findMultiModelNode();
                    if (!target) return await origQueuePrompt(...args);
                    app.__h3MultiModelDispatching = true;
                    try {
                        return await runWithEachSelectedModel(target, async () => await origQueuePrompt(...args));
                    } finally {
                        app.__h3MultiModelDispatching = false;
                    }
                };
            }
        },

        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            chainCallback(nodeType.prototype, "onNodeCreated", function () {
                const node = this;
                ensureReady(node);
                node.__h3RenderActive = () => renderActive(node);

                const cw = findWidget(node, "model_count");
                if (cw && !cw.__h3Hooked) {
                    cw.__h3Hooked = true;
                    const origCb = cw.callback;
                    cw.callback = function () {
                        const r = typeof origCb === "function" ? origCb.apply(this, arguments) : undefined;
                        try {
                            if (node.__h3Ready) {
                                applySlots(node);
                                if (node.__h3Snap) node.__h3Snap.count = getCount(node);
                            }
                        } catch (e) { /* 巡检器会重试 */ }
                        return r;
                    };
                }
            });

            // 拖拽改宽/改高时：用 rAF 即时同步面板宽度，且只在高度不够防溢出时才撑高，允许用户自由上下拉大
            chainCallback(nodeType.prototype, "onResize", function () {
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

            // 水印:只有这个节点被选中时才显示,点节点以外任何地方就消失
            chainCallback(nodeType.prototype, "onSelected", function () { showWatermark(this, true); });
            chainCallback(nodeType.prototype, "onDeselected", function () { showWatermark(this, false); });

            chainCallback(nodeType.prototype, "onRemoved", function () {
                const node = this;
                try {
                    if (node.__h3SaveTimers) Object.values(node.__h3SaveTimers).forEach(clearTimeout);
                    if (node.__h3SaveTimers) node.__h3SaveTimers = {};
                } catch (e) { /* 忽略 */ }
                try { if (node.__h3PanelRO) { node.__h3PanelRO.disconnect(); node.__h3PanelRO = null; } } catch (e) { /* 忽略 */ }
                // 浮动提示挂在 document.body 上,节点删掉要一并收走
                try {
                    clearTimeout(node.__h3ToastTimer);
                    if (node.__h3Toast) node.__h3Toast.remove();
                    node.__h3Toast = null;
                } catch (e) { /* 忽略 */ }
                // V3:选择弹层和遮罩挂在 document.body 上,节点被删时必须收掉,
                // 否则那块透明遮罩会留在页面上,整个界面都点不动。
                try { closePickBox(node); } catch (e) { /* 忽略 */ }
            });

            chainCallback(nodeType.prototype, "onConfigure", function (data) {
                const node = this;
                ensureReady(node);
                try { getSplit(node).syncFromProps(); } catch (e) { /* 忽略 */ }
                try {
                    removeStaleOutputs(node);
                    const parsed = parseSavedValues(data?.widgets_values);
                    if (parsed) {
                        setupCounter(node);
                        setCounter(node, parsed.count, true);
                        applySlots(node, parsed.count);
                        parsed.slots.forEach((s, idx) => {
                            const i = idx + 1;
                            assignWidget(node, `model_name_${i}`, s.name);
                            assignWidget(node, `enable_model_${i}`, s.enable);
                            assignWidget(node, `manual_notes_${i}`, s.notes);
                        });
                    } else {
                        applySlots(node);
                    }
                } catch (e) { console.warn("[H3 大模型] 恢复工作流值失败", e); }
                node.__h3Snap = { count: -1 };
                try { collectValidOpts(node); healComboOpts(node); } catch (e) { /* 忽略 */ }
                try { hideAllDataWidgets(node); renderPanel(node, true); } catch (e) { /* 忽略 */ }
                setTimeout(() => {
                    try { syncPanel(node); updateNodeHeight(node); renderActive(node); } catch (e) { /* 忽略 */ }
                }, 0);
            });
        },
    });

    console.log("[H3 大模型] 前端扩展已加载(V25 · 分栏宽度全画布统一(拖一个全部一起动/双击复位) · 默认按最长文字实测,左边内容全部显示 · 名字框默认按文字宽度露全(双击滑块恢复默认) · 点名字框选文件 + 备注框直接输入 + 拖滑块全节点同步 + 「备注」键和展开区已删 · 调序先落盘不丢备注 · 失效槽标色红/黄 · 减少槽位=真删除)");
})();
