// h3_bundle.js —— 配置随工作流走(办法2)
//
// 【V6 变化(2026-10-11)】
//   · 「导出功能列表」改为弹出系统保存对话框(showSaveFilePicker),
//     让用户自己选位置和文件名,而不是固定写到 function_templates.json。
//     浏览器不支持或用户取消时,自动降级为原来的默认路径保存。
//   · 后端 /h3_bundle/save_templates_to_local 新增 dry_run 参数,只准备合并后的 JSON 不写盘。
//
// 【V5 变化(2026-10-11)】
//   · 恢复「导入功能列表」按钮:通过文件选择框读取本地 JSON 功能模板文件,
//     合并到当前工作流(同名覆盖,工作流独有保留)。
//   · 「导出功能模板」改名为「导出功能列表」,保存到本机 function_templates.json
//     (默认合并,可编辑),而不是生成带时间戳的 h3_功能模板_xxx.json。
//   · 「功能列表」按钮直接打开本机 function_templates.json,
//     和「导出功能列表」保存到的是同一个文件,可直接编辑。
//
// 【V4 变化(2026-10-11)】
//   · 移除「导入功能模板」按钮及相关界面入口。
//     原因:智能路由节点现在会在功能槽配置变化后自动保存到工作流模板库,
//     不再需要用户手工把本机文档导入工作流。
//   · 保留「导出功能模板」和右侧三个「打开文件」按钮,方便手动编辑本机文档。
//
// 【V3 变化(需求⑳,2026-10-04)】
//   · 导入/导出**方向反转**:导入 = 本机文档 → 这份工作流;导出 = 这份工作流 → 本机 json 文件。
//     删掉了原来的 importToLocal(工作流→本机) 和 exportToWorkflow(本机→工作流)。
//   · 导出落成一个真实文件(ComfyUI 根目录 h3_功能模板_时间戳.json),导出后弹所在文件夹,
//     提示**只显示一行**「已导出到:xxx」,方便用户直接去手改这个文件。
//   · 导入策略:合并 + 把冲突名字列出来给用户看,不静默覆盖。
//   · 底部按钮改一行五个:左边「导入 / 导出」,中间留空,右边「功能列表 / 模型列表 / Lora列表」。
//   · 任务预设(smart_routes.json)已删干净:它 tasks 恒为 {}、前端一次都没调过 /h3_routes/*。
//
// 【为什么有这个文件】
// 三份文档(通用模板库 / 模型备注 / LoRA 触发词说明)都躺在 ComfyUI 根目录,
// **不在工作流里**。所以你把工作流发给別人:功能槽里的模型、LoRA、权重、提示词
// 都跟着走(那是节点控件值),但你的模板库和备注一个字都不会跟过去。
//
// 【怎么解决的】
// ComfyUI 的工作流 JSON 有一个官方的 `extra` 数据袋(工作流级自由字段)。实测本机
// 前端(comfyui_frontend_package 1.x,ComfyUI 0.38)确认:
//   · 加载:`_configureBase` 里 `let {id, extra} = e; this.extra = extra ? structuredClone(extra) : {}`
//     → app.graph.extra 能完整拿到工作流里写的数据
//   · 保存:`serialize()` 返回 `{...this.workflow, extra:{...this.workflow.extra, ...}}`
//     → 写进去的字段原样带回
// 所以把三份文档塞进 `app.graph.extra.h3_bundle`,这份工作流就自带全套配置。
//
// 【安全设计:绝不静默覆盖别人的数据】
// 检测到工作流里带着配置包时,**只提示、不自动导入**。要导入得点按钮,
// 而且默认仍不覆盖(本机已有且内容不同 → 只报告冲突),要覆盖再点「强制覆盖」。
//
// 【不碰什么】
// 不改 ComfyUI 核心、不改原生节点、只操作 app.graph.extra 里我们自己的 h3_bundle 键。

(function () {
    "use strict";

    const app = window.comfyAPI?.app?.app;
    const api = window.comfyAPI?.api?.api;

    if (!app) {
        console.error("[H3 配置包] 找不到 window.comfyAPI —— 前端版本过旧,扩展未启用。");
        return;
    }

    // 与后端 bundle_db.py 保持一致
    const BUNDLE_KEY = "h3_bundle";
    const BUNDLE_VERSION = 1;

    // ------------------------------------------------------------------
    // 小工具
    // ------------------------------------------------------------------
    function readJsonResp(r) {
        return r.text().then((t) => {
            try { return JSON.parse(t); }
            catch (e) { throw new Error("接口返回的不是 JSON(HTTP " + r.status + "):" + String(t).slice(0, 80)); }
        });
    }
    function apiJson(url, body) {
        return api.fetchApi(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        }).then(readJsonResp);
    }
    function getGraph() {
        return app.graph;
    }
    // 读工作流数据袋(打不开就当没有,绝不抛)
    function readBundle() {
        try {
            const g = getGraph();
            const ex = g?.extra;
            if (!ex || typeof ex !== "object") return null;
            const b = ex[BUNDLE_KEY];
            if (!b || typeof b !== "object" || typeof b.docs !== "object") return null;
            return b;
        } catch (e) {
            return null;
        }
    }
    // 把配置包写进工作流数据袋
    function writeBundle(bundle) {
        const g = getGraph();
        if (!g) return false;
        if (!g.extra || typeof g.extra !== "object") g.extra = {};
        g.extra[BUNDLE_KEY] = bundle;
        return true;
    }
    function clearBundle() {
        try {
            const g = getGraph();
            if (g?.extra && typeof g.extra === "object") delete g.extra[BUNDLE_KEY];
            return true;
        } catch (e) { return false; }
    }
    function bundleInfo(b) {
        if (!b || !b.docs) return "空";
        // 注意计数口径:要剥掉 _开头的说明字段 —— 直接数键会把 _meta 也数进去
        // (后端 bundle_db._count_of 是同一套口径,两边必须一致)。
        // V15:任务预设已删,只剩三份。
        const n = (k) => {
            const d = b.docs[k];
            if (!d || typeof d !== "object") return 0;
            const clean = {};
            for (const key in d) if (!String(key).startsWith("_")) clean[key] = d[key];
            return Object.keys(clean).length;
        };
        return `模板 ${n("templates")} · 模型备注 ${n("model_notes")} · LoRA 说明 ${n("lora_notes")}`;
    }
    function markDirty() {
        const g = getGraph();
        try { g?.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
    }

    // ------------------------------------------------------------------
    // 工作流里的功能模板库 —— 纯前端同步读写(数据就在 app.graph.extra 里)
    // ------------------------------------------------------------------
    // 【为什么改成"工作流是唯一来源"(用户 2026-10-04 拍板)】
    // 以前功能名下拉读的是**本机** function_templates.json,所以:
    //   ① 你把工作流里的配置删了,下拉里还残留着那些功能名(数据源根本不是工作流);
    //   ② 新增模板后必须手工点「刷新模板列表」才看得到。
    // 现在下拉直接同步读工作流 → 存/删/导入/导出之后立刻重绘,永远不用手工刷新。
    // 顺带好处:载入模板也变成同步的了(以前要发一次 /h3_templates/get 请求),
    // 下拉里点一下立刻就填进去,不用等网络往返。
    //
    // 【结构口径与后端 bundle_db._flatten_for_template_db 保持一致】
    // 认 {"templates": {...}} 和平铺 {...} 两种形态,并剥掉 _开头的说明字段。
    function flattenTemplates(raw) {
        if (!raw || typeof raw !== "object") return {};
        const src = (raw.templates && typeof raw.templates === "object") ? raw.templates : raw;
        const out = {};
        for (const k in src) {
            if (String(k).startsWith("_")) continue;
            const v = src[k];
            if (v && typeof v === "object") out[k] = v;
        }
        return out;
    }
    // 这份工作流带的模板库。没带过配置包 → 返回 null(和"带了但一个模板都没有"要分清:
    // 前者要自动补灌一份,后者是用户真的清空了)。
    function readWorkflowTemplates() {
        const b = readBundle();
        if (!b || !b.docs || typeof b.docs !== "object") return null;
        return flattenTemplates(b.docs.templates);
    }

    const TPL_EVENT = "h3-templates-changed";
    // 模板条数,拿不到就返回 0(只用于拼提示文案,数错不会造成功能问题)
    function templateCountSafe() {
        const m = readWorkflowTemplates();
        return m ? Object.keys(m).length : 0;
    }
    function notifyTemplatesChanged(reason, detail) {
        const d = detail || {};
        d.reason = reason;
        try {
            window.dispatchEvent(new CustomEvent(TPL_EVENT, { detail: d }));
        } catch (e) { /* 忽略 */ }
    }

    // 保证工作流里有配置包,没有就把本机的四份文档导一份进去当底。
    // 安全:只写 app.graph.extra(要保存工作流才落盘),**不碰本机任何文件**,不删任何东西。
    let autoFilling = false;
    function ensureBundle() {
        const b = readBundle();
        if (b) return Promise.resolve(b);
        return apiJson("/h3_bundle/export", {}).then((r) => {
            if (!r || !r.ok || !r.bundle) {
                throw new Error((r && r.error) || "接口没返回配置");
            }
            if (!writeBundle(r.bundle)) {
                throw new Error("拿不到工作流数据袋(app.graph.extra),请 Ctrl+F5 刷新浏览器再试");
            }
            markDirty();
            return r.bundle;
        });
    }

    // ------------------------------------------------------------------
    // 挂在 window 上,给三个节点的面板调用(面板代码不重复实现网络逻辑)
    // ------------------------------------------------------------------
    window.H3Bundle = {
        BUNDLE_KEY: BUNDLE_KEY,
        BUNDLE_VERSION: BUNDLE_VERSION,

        /** 面板初始化:读一次状态,返回 {hasBundle, info, builtAt} */
        inspect: function () {
            const b = readBundle();
            return {
                hasBundle: !!b,
                info: bundleInfo(b),
                builtAt: (b && b.built_at) || "",
                version: (b && b.v) || 0,
            };
        },

        /** 导出当前四份文档 → 写进工作流数据袋。返回 {ok, message, info} */
        embed: function () {
            return apiJson("/h3_bundle/export", {}).then((r) => {
                if (!r || !r.ok || !r.bundle) {
                    return { ok: false, message: "导出失败:" + ((r && r.error) || "接口没返回数据") };
                }
                if (!writeBundle(r.bundle)) {
                    return { ok: false, message: "拿不到工作流数据袋(app.graph.extra),请刷新浏览器再试" };
                }
                const g = getGraph();
                try { g?.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
                return {
                    ok: true,
                    message: "已把本机配置写进这份工作流 ✅ 现在保存工作流就能带走",
                    info: bundleInfo(r.bundle),
                };
            }).catch((e) => ({ ok: false, message: "导出失败:" + (e?.message || e) }));
        },

        /** 从工作流数据袋移除(分享前想清掉自己的配置时用) */
        detach: function () {
            const had = !!readBundle();
            const ok = clearBundle();
            const g = getGraph();
            try { g?.setDirtyCanvas?.(true, true); } catch (e) { /* 忽略 */ }
            return {
                ok: ok,
                message: had ? "已从这份工作流移除配置(下次打开不会带你的模板库和备注)" : "这份工作流里本来就没有配置",
            };
        },

        /**
         * 把工作流里带的配置写回本机文档。
         * force=false:本机已有且不同 → 只报冲突不覆盖(默认)
         * force=true :无脑写入
         * 返回 {ok, message, conflicts:[...]}
         */
        restore: function (force) {
            const b = readBundle();
            if (!b) {
                return Promise.resolve({ ok: false, message: "这份工作流里没有配置包(点「把本机配置写进工作流」先生成)" });
            }
            return apiJson("/h3_bundle/import", { bundle: b, force: !!force }).then((r) => {
                if (!r || !r.ok) {
                    return { ok: false, message: (r && r.error) || "导入失败" };
                }
                const results = r.results || [];
                const conflicts = results.filter((x) => x.conflict);
                const written = results.filter((x) => x.written);
                const skipped = results.filter((x) => x.skipped && !x.conflict);
                const errored = results.filter((x) => x.error);

                if (errored.length) {
                    return {
                        ok: false,
                        message: "有 " + errored.length + " 份写入失败:" + errored.map((e) => e.label).join("、"),
                    };
                }
                if (conflicts.length) {
                    return {
                        ok: false,
                        needForce: true,
                        conflicts: conflicts,
                        message: "本机已有配置且内容不同,为保护你的数据**没有自动覆盖**:\n"
                            + conflicts.map((c) => "· " + c.label + ":" + c.reason).join("\n")
                            + "\n\n确认要覆盖就再点一次「覆盖本机」。",
                    };
                }
                const parts = [];
                if (written.length) parts.push("已写入:" + written.map((w) => `${w.label}(${w.count}条)`).join("、"));
                if (skipped.length) parts.push("跳过(本机已一样):" + skipped.map((w) => w.label).join("、"));
                return {
                    ok: true,
                    message: parts.join("\n") || "没有需要写入的内容",
                };
            }).catch((e) => ({ ok: false, message: "导入失败:" + (e?.message || e) }));
        },

        /** 当前四份文档各几条 */
        status: function () {
            return apiJson("/h3_bundle/status", {}).then((r) => ({
                ok: !!(r && r.ok),
                summary: (r && r.summary) || [],
                error: (r && r.error) || "",
            })).catch((e) => ({ ok: false, summary: [], error: e?.message || String(e) }));
        },

        // ----------------------------------------------------------------
        // 功能模板库:工作流是唯一来源(用户 2026-10-04 拍板)
        // 下面这几个都是**同步**的 —— 数据就在 app.graph.extra 里,不用问后端,
        // 所以下拉渲染时直接调一下就有,不存在"读到旧数据要等刷新"的问题。
        // ----------------------------------------------------------------

        /** 工作流里的模板库(没有配置包时返回 null);永远给一份副本,改它不会污染工作流 */
        templates: function () {
            const m = readWorkflowTemplates();
            if (m === null) return null;
            return JSON.parse(JSON.stringify(m));
        },

        /** 下拉里要显示的模板名(已排序);没配置包时返回 null 让调用方决定怎么兜底 */
        templateNames: function () {
            const m = readWorkflowTemplates();
            if (m === null) return null;
            return Object.keys(m).sort((a, b) => a.localeCompare(b, "zh-CN"));
        },

        /**
         * 把一个模板写进工作流模板库(同名覆盖)。
         * 返回 Promise<{ok, message}> —— 首次调用时配置包还不存在,需要先导一份底。
         *
         * 【V20】新增 silent 参数:为 true 时不 dispatch h3-templates-changed 事件,
         * 也不把成功提示写进 message(仍返回 ok=true)。自动保存用,避免输入过程中
         * 频繁重绘面板导致焦点丢失。
         *
         * 【V33】新增 oldName(用户 2026-11-13 要求):在已有功能槽里改了名字后收起,
         * 要把「原来那条模板」**原地替换**掉,而不是按新名字再存一条、旧的还留着。
         * 传进来的 oldName 是这个槽展开时绑定的模板名;两者不同且旧名存在时,
         * 在同一次写入里 delete 旧键 + 写新键(原子改名,只发一次事件)。
         */
        saveTemplate: function (name, tpl, silent, oldName) {
            const n = String(name || "").trim();
            if (!n) return Promise.resolve({ ok: false, message: "模板名是空的,没保存" });
            const prev = String(oldName || "").trim();
            return ensureBundle().then((b) => {
                const docs = b.docs || (b.docs = {});
                const flat = flattenTemplates(docs.templates);
                const had = Object.prototype.hasOwnProperty.call(flat, n);
                const renamed = !!prev && prev !== n && Object.prototype.hasOwnProperty.call(flat, prev);
                if (renamed) delete flat[prev];
                flat[n] = JSON.parse(JSON.stringify(tpl || {}));
                docs.templates = flat;
                b.built_at = new Date().toISOString().replace("T", " ").slice(0, 19);
                if (!writeBundle(b)) throw new Error("拿不到工作流数据袋(app.graph.extra)");
                markDirty();
                if (!silent) notifyTemplatesChanged("save", { name: n, oldName: renamed ? prev : "" });
                return {
                    ok: true,
                    renamed: renamed,
                    message: silent ? "" : (
                        renamed ? ("已用当前配置替换原模板「" + prev + "」(现名「" + n + "」),没有新增条目。")
                        : ((had ? "已更新工作流模板「" : "已存入工作流模板「") + n + "」。"
                            + "记住:要存盘(保存工作流)才真的带上。")
                    ),
                };
            }).catch((e) => ({ ok: false, message: "存入工作流模板库失败:" + (e?.message || e) }));
        },

        /** 从工作流模板库删掉一个模板。只改工作流,本机文件不动。 */
        deleteTemplate: function (name) {
            const n = String(name || "").trim();
            if (!n) return Promise.resolve({ ok: false, message: "模板名是空的,没删" });
            const flat = readWorkflowTemplates();
            if (flat === null) {
                return Promise.resolve({ ok: false, message: "这份工作流里没有配置包,没东西可删" });
            }
            if (!Object.prototype.hasOwnProperty.call(flat, n)) {
                return Promise.resolve({ ok: false, message: "工作流模板库里没有「" + n + "」" });
            }
            const b = readBundle();
            delete b.docs.templates[n];
            b.built_at = new Date().toISOString().replace("T", " ").slice(0, 19);
            if (!writeBundle(b)) {
                return Promise.resolve({ ok: false, message: "拿不到工作流数据袋(app.graph.extra)" });
            }
            markDirty();
            notifyTemplatesChanged("delete", { name: n });
            return Promise.resolve({
                ok: true,
                message: "已从工作流模板库删除「" + n + "」。当前槽里的配置没有动,只是模板没了。",
            });
        },

        // ----------------------------------------------------------------
        // 【V34】本机 function_templates.json 的单条读写(用户 2026-11-14 要求)
        // 以前改功能名只动工作流里的配置包,本机「功能列表」文档里那条旧名字
        // 还留着 —— 看着就像"又生成了一个"。现在改名时把旧名从本机文件删掉,
        // 再把新名字+当前配置写回去,做到「不要老的,只留新的」。
        // 这两个接口后端已有(/h3_templates/delete、/h3_templates/save),
        // 不用改 Python、不用重启后端。
        // ----------------------------------------------------------------
        deleteLocalTemplate: function (name) {
            const n = String(name || "").trim();
            if (!n) return Promise.resolve({ ok: false });
            return apiJson("/h3_templates/delete", { name: n })
                .catch((e) => ({ ok: false, error: e?.message || String(e) }));
        },
        saveLocalTemplate: function (name, tpl) {
            const n = String(name || "").trim();
            if (!n) return Promise.resolve({ ok: false });
            return apiJson("/h3_templates/save", { name: n, template: tpl || {} })
                .catch((e) => ({ ok: false, error: e?.message || String(e) }));
        },

        /**
         * 「导出功能列表」:把**此时此刻这份工作流里**的功能模板导出为 JSON。
         *
         * 优先使用浏览器原生的「保存文件」对话框(showSaveFilePicker),
         * 让用户自己选位置和文件名;如果浏览器不支持或用户取消,
         * 则降级保存到本机 function_templates.json(同名合并)。
         */
        exportToFile: function () {
            const b = readBundle();
            if (!b) {
                return Promise.resolve({
                    ok: false,
                    message: "这份工作流里没有配置包,没东西可导出。\n"
                        + "新增或修改一个功能槽后,系统会自动把配置保存到工作流模板库。",
                });
            }
            const flat = readWorkflowTemplates() || {};
            if (!Object.keys(flat).length) {
                return Promise.resolve({
                    ok: false,
                    message: "这份工作流里一个功能模板都没有,没导出。",
                });
            }

            const self = window.H3Bundle;

            // 第一步:让后端把合并后的内容准备好(不写文件)
            return apiJson("/h3_bundle/save_templates_to_local", { bundle: b, dry_run: true }).then((r) => {
                if (!r || !r.ok || !r.data) {
                    return { ok: false, message: "导出准备失败:" + ((r && r.error) || "接口没返回数据") };
                }

                // 第二步:尝试弹出系统保存对话框,让用户自己选位置
                if (typeof window.showSaveFilePicker === "function") {
                    return Promise.resolve().then(() => window.showSaveFilePicker({
                        suggestedName: "function_templates.json",
                        types: [{
                            description: "JSON 功能模板",
                            accept: { "application/json": [".json"] },
                        }],
                    })).then((handle) => handle.createWritable())
                        .then((writable) => {
                            const blob = new Blob([r.data], { type: "application/json;charset=utf-8" });
                            return writable.write(blob).then(() => writable.close());
                        })
                        .then(() => ({
                            ok: true,
                            picked: true,
                            count: r.count || 0,
                            added: r.added || 0,
                            message: `已保存到您选择的位置\n共 ${r.count || 0} 个模板,新增 ${r.added || 0} 个`,
                        }))
                        .catch((e) => {
                            // 用户取消或对话框失败 → 降级到默认路径
                            if (e && (e.name === "AbortError" || e.name === "SecurityError")) {
                                return self._saveTemplatesToLocalDefault(b);
                            }
                            return { ok: false, message: "保存失败:" + (e?.message || e) };
                        });
                }

                // 浏览器不支持 showSaveFilePicker → 降级到默认路径
                return self._saveTemplatesToLocalDefault(b);
            }).catch((e) => ({ ok: false, message: "导出失败:" + (e?.message || e) }));
        },

        // 导出到默认 function_templates.json(用于不支持/取消系统保存对话框时降级)
        _saveTemplatesToLocalDefault: function (bundle) {
            return apiJson("/h3_bundle/save_templates_to_local", { bundle: bundle }).then((r) => {
                if (!r || !r.ok) {
                    return { ok: false, message: "导出失败:" + ((r && r.error) || "接口没返回说明") };
                }
                return {
                    ok: true,
                    picked: false,
                    path: r.path || "",
                    count: r.count || 0,
                    added: r.added || 0,
                    message: r.message || ("已保存到:" + (r.path || "(路径没返回)")),
                };
            }).catch((e) => ({ ok: false, message: "导出失败:" + (e?.message || e) }));
        },

        /**
         * 「导入功能模板」:把**本机**四份文档读进这份工作流。
         *
         * 合并策略(用户 2026-10-04 拍板「合并 + 列出冲突给你看」):
         *   · 本机独有的模板 → 全部加进工作流
         *   · 两边同名的     → **以本机为准,不动**用户手写的内容
         *   · 冲突的名字     → 在提示里列出来给用户看
         * 写进 graph.extra 后 dispatch 事件,所有路由节点的下拉立刻重绘。
         * 注意:这一步**不写本机文件**,只是把本机内容读进工作流(要 Ctrl+S 才落盘)。
         *
         * 【V20】UI 上的「导入功能模板」按钮已移除,该函数仍保留在 API 中以供
         * 需要时通过控制台或外部调用。日常 workflow 由智能路由节点自动保存模板,
         * 不再需要手工导入。
         */
        importFromLocal: function () {
            return apiJson("/h3_bundle/load_into_workflow", {}).then((r) => {
                if (!r || !r.ok || !r.bundle) {
                    return { ok: false, message: "导入失败:" + ((r && r.error) || "接口没返回配置") };
                }
                const wfBefore = readWorkflowTemplates();          // null = 没带过配置包
                const wf = wfBefore ? JSON.parse(JSON.stringify(wfBefore)) : {};
                const inc = flattenTemplates((r.bundle && r.bundle.docs) || {});
                const incNames = Object.keys(inc);
                if (!incNames.length) {
                    return { ok: false, message: "本机的功能模板库是空的,没导入(工作流里的没动)。" };
                }

                // 合并:同名的**保留工作流里那份**(本机同名的被跳过 = 不覆盖用户手改的)
                const added = [];
                const dupInWorkflow = [];
                for (const name of incNames) {
                    if (Object.prototype.hasOwnProperty.call(wf, name)) {
                        dupInWorkflow.push(name);            // 工作流里已经有了 → 不覆盖
                    } else {
                        wf[name] = inc[name];
                        added.push(name);
                    }
                }

                // 写进工作流数据袋
                const b = readBundle() || { v: BUNDLE_VERSION, built_at: "", docs: {} };
                b.docs = b.docs || {};
                b.docs.templates = wf;
                // 模型备注 / LoRA 说明也一起带进工作流(用户 2026-10-04 要求三份都带)
                const docs = r.bundle.docs || {};
                if (docs.model_notes) b.docs.model_notes = docs.model_notes;
                if (docs.lora_notes) b.docs.lora_notes = docs.lora_notes;
                b.v = b.v || BUNDLE_VERSION;
                b.built_at = new Date().toISOString().replace("T", " ").slice(0, 19);
                if (!writeBundle(b)) {
                    return { ok: false, message: "拿不到工作流数据袋(app.graph.extra),请 Ctrl+F5 刷新浏览器再试" };
                }
                markDirty();
                notifyTemplatesChanged("import", { added: added.length, dup: dupInWorkflow.length });

                // 提示:新增几个 + 冲突的名字(用户明确要"列出冲突给你看")
                const parts = [`新增 ${added.length} 个功能模板`];
                if (dupInWorkflow.length) {
                    parts.push(`名字重复 ${dupInWorkflow.length} 个(保留你工作流里的,没覆盖):`
                        + dupInWorkflow.slice(0, 8).join("、")
                        + (dupInWorkflow.length > 8 ? " 等" : ""));
                }
                parts.push("记得 Ctrl+S 保存工作流才真的带上。");
                return {
                    ok: true,
                    added: added.length,
                    duplicates: dupInWorkflow,
                    message: parts.join(" "),
                };
            }).catch((e) => ({ ok: false, message: "导入失败:" + (e?.message || e) }));
        },

        /**
         * 「导入功能列表」:从用户选择的本地 JSON 文件读取功能模板,
         * 合并进当前工作流。同名以文件里的为准,工作流里独有的保留。
         * 返回 Promise<{ok, message, added, overwritten}>。
         */
        importFromFile: function (file) {
            if (!file) return Promise.resolve({ ok: false, message: "没选文件" });
            return new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = () => {
                    let data;
                    try {
                        data = JSON.parse(String(reader.result || "{}"));
                    } catch (e) {
                        resolve({ ok: false, message: "文件不是合法 JSON:" + (e?.message || e) });
                        return;
                    }
                    // 兼容两种结构:完整配置包 {"docs":{"templates":{}}} 或 平铺模板 {}
                    let incoming = {};
                    if (data && typeof data.docs === "object" && data.docs.templates) {
                        incoming = flattenTemplates(data.docs.templates);
                    } else if (data && typeof data === "object") {
                        incoming = flattenTemplates(data);
                    }
                    const incNames = Object.keys(incoming);
                    if (!incNames.length) {
                        resolve({ ok: false, message: "这个文件里没有可用的功能模板" });
                        return;
                    }

                    const wfBefore = readWorkflowTemplates();
                    const wf = wfBefore ? JSON.parse(JSON.stringify(wfBefore)) : {};
                    const added = [];
                    const overwritten = [];
                    for (const name of incNames) {
                        if (Object.prototype.hasOwnProperty.call(wf, name)) {
                            overwritten.push(name);
                        } else {
                            added.push(name);
                        }
                        wf[name] = incoming[name];
                    }

                    const b = readBundle() || { v: BUNDLE_VERSION, built_at: "", docs: {} };
                    b.docs = b.docs || {};
                    b.docs.templates = wf;
                    // 如果是完整配置包,把模型备注 / LoRA 说明也一起带进来
                    const docs = (data && typeof data.docs === "object") ? data.docs : {};
                    if (docs.model_notes) b.docs.model_notes = docs.model_notes;
                    if (docs.lora_notes) b.docs.lora_notes = docs.lora_notes;
                    b.v = b.v || BUNDLE_VERSION;
                    b.built_at = new Date().toISOString().replace("T", " ").slice(0, 19);
                    if (!writeBundle(b)) {
                        resolve({ ok: false, message: "拿不到工作流数据袋(app.graph.extra),请 Ctrl+F5 刷新浏览器再试" });
                        return;
                    }
                    markDirty();
                    notifyTemplatesChanged("import-file", { added: added.length, overwritten: overwritten.length });

                    const parts = [];
                    if (added.length) parts.push(`新增 ${added.length} 个`);
                    if (overwritten.length) parts.push(`覆盖 ${overwritten.length} 个`);
                    parts.push("共 " + incNames.length + " 个功能模板已导入工作流");
                    resolve({
                        ok: true,
                        added: added.length,
                        overwritten: overwritten.length,
                        message: parts.join(", ") + "。记得 Ctrl+S 保存工作流。",
                    });
                };
                reader.onerror = () => resolve({ ok: false, message: "读取文件失败" });
                reader.readAsText(file);
            });
        },

        /**
         * 打开本机的某份文档。kind: "template" | "model" | "lora"
         * 三个加载节点和路由节点都要用,所以放在这里共用一份。
         *
         * 「功能列表」直接打开本机 function_templates.json,
         * 和「导出功能列表」保存到的是同一个文件。
         */
        openLocalDoc: function (kind) {
            const MAP = {
                template: { url: "/h3_templates/open", what: "功能模板文件(function_templates.json)" },
                lora: { url: "/h3_lora_notes/open", what: "LoRA 触发词文档(lora_notes.json)" },
                model: { url: "/h3_model_notes/open", what: "模型备注文档(model_notes.json)" },
            };
            const it = MAP[kind] || MAP.model;
            return apiJson(it.url, {}).then((d) => {
                if (d && d.ok) return { ok: true, message: "已打开" + it.what + ":" + (d.path || "") };
                return {
                    ok: false,
                    message: "没能自动打开" + it.what + ":" + ((d && d.error) || "未知原因")
                        + "\n请手动打开:" + (d && d.path ? d.path : "ComfyUI 根目录下的同名 json"),
                };
            }).catch((e) => ({ ok: false, message: "打开失败:" + (e?.message || e) }));
        },

        /**
         * 载入工作流后如果还没配置包,自动把本机的导一份进去。
         * 只写 graph.extra(要保存工作流才落盘),**不碰本机文件**,所以可以放心自动做。
         * 这解决了"老工作流打开时下拉是空的"的问题 —— 用户不用先点一次导出。
         */
        autoFill: function () {
            if (readBundle()) return Promise.resolve(false);
            if (autoFilling) return Promise.resolve(false);
            autoFilling = true;
            return ensureBundle().then((b) => {
                const n = Object.keys(flattenTemplates(b.docs?.templates)).length;
                notifyTemplatesChanged("auto-fill", { count: n });
                return true;
            }).catch((e) => {
                console.warn("[H3 配置包] 自动补灌失败(不影响节点使用):", e?.message || e);
                return false;
            }).finally(() => { autoFilling = false; });
        },

        // ----------------------------------------------------------------
        // 面板 UI:**只有路由节点**用这一段(模型节点/LoRA 节点不要工作流库,
        // 它们的内容在本机,面板里留自己的文档按钮就行)。
        //
        // 版式(V21):**一行五个按钮**,分左右两半,中间留间隔:
        //   左:导入功能列表 · 导出功能列表         (文件 ↔ 工作流)
        //   右:功能列表 · 模型列表 · Lora列表       (打开本机 json 直接编辑)
        //   其中「功能列表」和「导出功能列表」对应同一个 function_templates.json。
        //
        // 返回一个可反复 append 的 DOM 元素 —— 元素本身缓存在 node.__h3BundleSec,
        // 面板重绘(root.innerHTML="")后重新挂同一个,不会重复注册事件监听。
        //
        // opts.notify(text, bad) —— 各节点自己的提示方式(路由节点用 flash)
        // opts.onChanged()         —— 内容变了,让面板重算高度
        // ----------------------------------------------------------------
        buildSection: function (node, opts) {
            const o = opts || {};
            const notify = typeof o.notify === "function" ? o.notify : function () {};
            const onChanged = typeof o.onChanged === "function" ? o.onChanged : function () {};

            let sec = node.__h3BundleSec;
            if (!sec) {
                sec = document.createElement("div");
                sec.className = "h3-bundle-sec";
                sec.style.cssText = [
                    "margin-top:6px", "padding-top:5px",
                    "border-top:1px dashed rgba(127,119,221,0.45)",
                    "font-size:10px", "line-height:1.45", "user-select:none",
                ].join(";");
                node.__h3BundleSec = sec;

                // 面板每次重绘都会 root.innerHTML="",sec 被重新 append 回来时
                // **内部是空的**(元素还在,子节点全没了)。所以整套 UI 的搭建必须做成
                // 一个可重复调用的 build() —— 复用分支里重新跑一遍,否则第二次重绘后
                // 按钮全没了(踩过的坑:第一次能点,一动面板就消失)。
                sec.__h3Build = function () {
                    sec.innerHTML = "";
                    buildUi();
                };
                buildUi();
            } else {
                // 复用分支:sec 内部已被清空,重新搭一遍
                sec.__h3Build();
            }

            function buildUi() {
                // 紧凑底栏（与 H3SmartLoRALoader 统一）：左三个文档按钮，右一个 ⚙ 齿轮菜单（收纳导入/导出/删除模板）
                const bar = document.createElement("div");
                bar.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:nowrap;position:relative";
                sec.appendChild(bar);

                const mkBtn = (label, title) => {
                    const b = document.createElement("button");
                    b.textContent = label;
                    b.title = title || "";
                    b.style.cssText = [
                        "cursor:pointer", "flex:0 0 auto",
                        "padding:3px 8px", "font-size:11px", "font-family:inherit",
                        "border-radius:6px", "white-space:nowrap", "color:#cbd5e1",
                        "border:1px solid rgba(148,163,184,0.22)",
                        "background:rgba(255,255,255,0.04)",
                        "transition:all .12s",
                    ].join(";");
                    b.onmouseenter = () => { b.style.background = "rgba(148,163,184,0.14)"; b.style.color = "#fff"; };
                    b.onmouseleave = () => { b.style.background = "rgba(255,255,255,0.04)"; b.style.color = "#cbd5e1"; };
                    return b;
                };

                const bTpl = mkBtn("📄 功能文档", "打开本机的功能模板文件(function_templates.json)");
                const bModel = mkBtn("📄 模型文档", "打开本机的模型备注表单(model_notes.json)");
                const bLora = mkBtn("📄 LoRA文档", "打开本机的 LoRA 触发词表单(lora_notes.json)");
                bar.appendChild(bTpl);
                bar.appendChild(bModel);
                bar.appendChild(bLora);

                const spacer = document.createElement("div");
                spacer.style.cssText = "flex:1 1 auto";
                bar.appendChild(spacer);

                // ⚙ 齿轮按钮：收纳 导入功能列表 / 导出功能列表 / 删除选中模板
                const bGear = mkBtn("⚙", "更多操作：导入/导出功能列表、删除选中模板");
                bGear.style.padding = "3px 7px";
                bar.appendChild(bGear);

                const menu = document.createElement("div");
                menu.style.cssText = [
                    "display:none", "position:absolute", "right:0", "bottom:28px", "z-index:999",
                    "min-width:148px", "padding:4px", "border-radius:8px",
                    "background:#1e2130", "border:1px solid rgba(148,163,184,0.28)",
                    "box-shadow:0 8px 24px rgba(0,0,0,0.45)", "flex-direction:column", "gap:2px",
                ].join(";");
                bar.appendChild(menu);

                const mkMenuItem = (label, danger, onClick) => {
                    const it = document.createElement("button");
                    it.textContent = label;
                    it.style.cssText = [
                        "cursor:pointer", "width:100%", "text-align:left", "padding:5px 8px",
                        "font-size:11px", "font-family:inherit", "border:none", "border-radius:5px",
                        "background:transparent", "color:" + (danger ? "#fca5a5" : "#e2e8f0"),
                        "white-space:nowrap",
                    ].join(";");
                    it.onmouseenter = () => { it.style.background = danger ? "rgba(239,68,68,0.18)" : "rgba(148,163,184,0.14)"; };
                    it.onmouseleave = () => { it.style.background = "transparent"; };
                    it.addEventListener("click", (e) => {
                        e.stopPropagation();
                        menu.style.display = "none";
                        onClick(it);
                    });
                    return it;
                };

                const closeMenu = () => { menu.style.display = "none"; };
                bGear.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const open = menu.style.display === "flex";
                    menu.style.display = open ? "none" : "flex";
                    if (!open) {
                        const onDoc = () => { closeMenu(); document.removeEventListener("click", onDoc); };
                        setTimeout(() => document.addEventListener("click", onDoc), 0);
                    }
                });

                // 执行期间禁用 + 显示"处理中…",结束恢复原文字
                const busy = (b, fn) => {
                    return () => {
                        if (b.disabled) return;
                        b.disabled = true;
                        const old = b.textContent;
                        b.textContent = "处理中…";
                        Promise.resolve()
                            .then(fn)
                            .catch((e) => notify("操作失败:" + (e?.message || e), true))
                            .then(() => {
                                b.disabled = false;
                                b.textContent = old;
                            });
                    };
                };
                // 结果统一播报到各节点自己的提示区(flash),面板里不留任何常驻文字
                const report = (r) => {
                    const bad = !r || !r.ok;
                    const text = (r && r.message) || (bad ? "操作失败(接口没返回说明)" : "");
                    notify(text, bad);
                    onChanged();
                };

                // 导入功能列表:用隐藏的 <input type=file> 弹选择框
                const fileInput = document.createElement("input");
                fileInput.type = "file";
                fileInput.accept = ".json,application/json";
                fileInput.style.cssText = "position:absolute;opacity:0;width:1px;height:1px;pointer-events:none";
                sec.appendChild(fileInput);
                fileInput.addEventListener("change", () => {
                    const f = fileInput.files && fileInput.files[0];
                    fileInput.value = "";
                    if (!f) return;
                    window.H3Bundle.importFromFile(f)
                        .then(report)
                        .catch((e) => notify("导入失败:" + (e?.message || e), true));
                });

                menu.appendChild(mkMenuItem("📥 导入功能列表", false, () => fileInput.click()));
                menu.appendChild(mkMenuItem("📤 导出功能列表", false, () => {
                    window.H3Bundle.exportToFile().then(report).catch((e) => notify("导出失败:" + (e?.message || e), true));
                }));
                if (typeof o.onDeleteTemplate === "function") {
                    const sep = document.createElement("div");
                    sep.style.cssText = "height:1px;background:rgba(148,163,184,0.18);margin:2px 4px";
                    menu.appendChild(sep);
                    menu.appendChild(mkMenuItem("🗑 删除当前选中模板", true, () => o.onDeleteTemplate()));
                }

                bTpl.addEventListener("click", busy(bTpl, () => window.H3Bundle.openLocalDoc("template").then(report)));
                bModel.addEventListener("click", busy(bModel, () => window.H3Bundle.openLocalDoc("model").then(report)));
                bLora.addEventListener("click", busy(bLora, () => window.H3Bundle.openLocalDoc("lora").then(report)));
            }

            return sec;
        },
    };

    // ------------------------------------------------------------------
    // 自动检测:工作流被换掉 / 载入时报一次状态,并在缺配置包时自动补灌一份。
    //
    // 【自动补灌安不安全】——安全。它只调 /h3_bundle/export(纯读本机文档),
    // 把结果写进 app.graph.extra,**不写本机任何文件、不删任何东西**。
    // 而且要用户保存工作流才真正落盘。所以老工作流打开时功能名下拉不会是空的,
    // 不用先手点一次「导出功能模板」。
    //
    // 【为什么仍不自动导入本机】—— 导入会写本机文件,那是不可逆的。
    // V20 起 UI 上不再提供「导入功能模板」按钮,自动补灌只发生在工作流没有
    // 配置包时,把本机文档读进工作流(不写本机文件),保证老工作流也能正常
    // 使用模板库。后续所有模板变更由智能路由节点自动保存到工作流。
    // ------------------------------------------------------------------
    function notifyBundleChanged(reason) {
        const b = readBundle();
        window.dispatchEvent(new CustomEvent("h3-bundle-changed", {
            detail: { reason: reason, hasBundle: !!b, info: bundleInfo(b), builtAt: (b && b.built_at) || "" },
        }));
        if (!b) window.H3Bundle.autoFill();
    }

    app.registerExtension({
        name: "H3.Bundle",

        async setup() {
            // 载入工作流后的一小会儿,数据袋才填好 —— 延后再报一次
            const later = (ms) => setTimeout(() => notifyBundleChanged("after-setup"), ms);
            later(1200);
            later(3000);
        },

        // 这是**扩展钩子**(前端内部 invokeExtensionsAsync("afterConfigureGraph", nodes)),
        // 不是图事件 —— 注意别用 graph.on("afterConfigureGraph"),那样永远不会触发。
        // 参数 p 是节点数组,这里用不到,只借它当"工作流已载入完成"的信号。
        async afterConfigureGraph() {
            notifyBundleChanged("afterConfigureGraph");
        },
    });

    console.log("[H3 配置包] 前端扩展已加载(V5 · 本机功能列表单条 delete/save,改名彻底清旧只留新 · saveTemplate 支持 oldName 原子改名替换 · 导入=本机→工作流 · 导出=工作流→json 文件 · smart_routes 已删)");
})();
