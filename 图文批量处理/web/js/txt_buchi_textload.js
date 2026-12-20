// txt_buchi_textload.js —— 节点2「不吃谢谢😊-文本批量加载」前端界面
//
// 界面结构（自上而下）：
//   ┌ 选择文件 ┬ 选择文件夹 ┬ 复制 ┬ 粘贴 ┬ 清空全部 ┐
//   │ 📁 路径 / 已选文件数                            │
//   │ 状态行：已选 N 个文件 · 共 M 字                 │
//   │ 文本框（可编辑 / 可滚动，节点拉高它就变高）     │
//   │ 水印                                            │
//   └─────────────────────────────────────────────────┘
//
// 文件来源：① 选择文件（可多选 txt/md/docx）② 选择文件夹（含子文件夹）
//          ③ 直接把文件或文件夹拖进来
//
// 合并规则：每个文件之间自动留一个空行，节点1 用「按空行」或「智能」就能正确分段。
//
// 文本框（本轮新增）：
//   · 直接可编辑 —— 选完文件后想改几个字、删几段，就地改；
//   · 「复制」把框里的内容抄进系统剪贴板；「粘贴」把剪贴板内容填进框里；
//   · 只要手工改过（打字或粘贴），节点就**以文本框为准**，不再重新读盘；
//     重新点「选择文件 / 选择文件夹」或拖文件进来，就回到"以文件为准"。
(function () {
    "use strict";

    let app = window.comfyAPI?.app?.app || window.app || null;
    const NODE_TYPE = "TXTBuchiTextLoad";
    // V43：app 晚到不再直接 return，等它出现再注册（同 image.js）

    function C() {
        const c = window.TxtBuchiCommon;
        if (!c) throw new Error("batch-Buchi 公共模块未加载");
        return c;
    }

    const TEXT_RE = /\.(txt|md|markdown|text|csv|log|json|docx)$/i;
    const PICK_FILETYPES = [["文字文件", "*.txt *.md *.csv *.log *.json *.docx"], ["所有文件", "*.*"]];

    function hideNative(node) {
        const c = C();
        ["files_json", "folder", "recursive", "cached_text", "manual_edit"].forEach((n) => {
            c.hideWidgetVisually(node, c.findWidget(node, n));
        });
    }

    function setStatus(node, text) {
        if (node.__tbStatus) node.__tbStatus.textContent = text || "";
    }

    function getFiles(node) {
        const c = C();
        const raw = c.getVal(node, "files_json", "[]");
        try {
            const arr = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
            if (!Array.isArray(arr)) return [];
            return arr.filter((x) => x && x.path).map((x) => ({
                path: String(x.path),
                name: String(x.name || String(x.path).replace(/\\/g, "/").split("/").pop() || ""),
            }));
        } catch (e) {
            return [];
        }
    }

    function setFiles(node, files) {
        const c = C();
        c.setVal(node, "files_json", JSON.stringify(files || []));
        renderPathLine(node);
    }

    function renderPathLine(node) {
        const c = C();
        if (!node.__tbPathLine) return;
        const files = getFiles(node);
        const folder = String(c.getVal(node, "folder", "") || "").trim();
        let t = "";
        if (folder) t += "📁 " + folder;
        if (files.length) t += (t ? "　+　" : "") + "📄 已选 " + files.length + " 个文件";
        if (!t) t = "📁 还没有选择任何文件或文件夹（也可以直接拖进来）";
        node.__tbPathLine.textContent = t;
        node.__tbPathLine.title = folder || "";
    }

    /** 把缓存里的文本同步进文本框（只在没人在打字时动它，免得把光标顶掉）。 */
    function renderPreview(node) {
        const c = C();
        const el = node.__tbPreview;
        if (!el) return;
        if (document.activeElement === el) return;         // 正在打字：别碰
        const text = String(c.getVal(node, "cached_text", "") || "");
        if (el.value !== text) el.value = text;
    }

    /** 文件读出来的文本 -> 文本框，并回到"以文件为准"。 */
    function setLoadedText(node, text) {
        const c = C();
        const v = String(text == null ? "" : text);
        c.setVal(node, "manual_edit", false);
        const el = node.__tbPreview;
        if (el) el.value = v;
        c.setVal(node, "cached_text", v);
    }

    /** 用户手工写进去的文本（粘贴 / 清空）-> 文本框，并标记"以文本框为准"。 */
    function setPreviewText(node, text) {
        const c = C();
        const v = String(text == null ? "" : text);
        c.setVal(node, "manual_edit", true);
        const el = node.__tbPreview;
        if (el) el.value = v;
        c.setVal(node, "cached_text", v);
    }

    /** 写系统剪贴板。优先用异步 Clipboard API，权限/协议不允许时退回 execCommand。 */
    async function writeClipboard(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(String(text));
                return true;
            }
        } catch (e) { /* 降级到下面的老办法 */ }
        try {
            const ta = document.createElement("textarea");
            ta.value = String(text);
            ta.setAttribute("readonly", "readonly");
            ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return !!ok;
        } catch (e) {
            return false;
        }
    }

    function buildPanel(node) {
        const c = C();
        if (node.__tbBuilt) return;
        node.__tbBuilt = true;

        node.size[0] = Math.max(node.size?.[0] || 0, 340);

        const root = c.makePanelRoot(node);

        const row1 = c.makeBtnRow(4);
        const bPickFiles = c.makeBtn("选择文件", "", () => onPickFiles(node));
        const bPickDir = c.makeBtn("选择文件夹", "", () => onPickFolder(node));
        const bCopy = c.makeBtn("复制", "", () => onCopy(node));
        const bPaste = c.makeBtn("粘贴", "", () => onPaste(node));
        const bClear = c.makeBtn("清空全部", "", () => onClear(node));
        bPickFiles.title = "选一批文字文件（可多选）";
        bPickDir.title = "选一个文件夹，里面的文字文件全读进来";
        bCopy.title = "把下面文本框里的内容复制到系统剪贴板";
        bPaste.title = "把系统剪贴板里的内容粘贴到下面的文本框";
        bClear.title = "清空已选文件、文件夹和文本框（点了就清，不弹窗）";
        row1.append(bPickFiles, bPickDir, bCopy, bPaste, bClear);

        const pathLine = document.createElement("div");
        pathLine.style.cssText = [
            "font-size:10px", "color:var(--descrip-text,#888)",
            "padding:1px 1px 3px", "overflow:hidden",
            "text-overflow:ellipsis", "white-space:nowrap",
        ].join(";");

        const status = c.makeStatusLine("已选 0 个文件");

        // 文本框用 textarea：既能看，也能直接改（还支持选中后 Ctrl+C/V）。
        const textarea = document.createElement("textarea");
        textarea.className = "tb-textbox";
        textarea.spellcheck = false;
        textarea.placeholder = "还没有内容。\n"
            + "点「选择文件 / 选择文件夹」，或把文件 / 文件夹直接拖进节点；\n"
            + "也可以点「粘贴」把剪贴板里的文本填进来。";
        textarea.style.cssText = [
            "box-sizing:border-box", "display:block", "width:100%",
            "overflow:auto", "resize:none", "outline:none",
            "padding:5px 6px", "border-radius:6px", "font-size:11px",
            "line-height:1.55", "white-space:pre-wrap", "word-break:break-word",
            "background:rgba(127,127,140,0.07)",
            "border:1px solid rgba(127,127,140,0.22)",
            "color:var(--input-text,#222)", "font-family:inherit",
        ].join(";");
        textarea.style.height = "150px";
        // 文本框是面板里唯一可伸缩的区域：节点拉高它就变高，拉矮保底 110px。
        node.__tbFillEl = textarea;
        node.__tbFillMin = 110;
        // 打字：边打边存，并把节点切到"以文本框为准"
        textarea.addEventListener("input", () => {
            const c2 = C();
            if (c2.getVal(node, "manual_edit", false) !== true) c2.setVal(node, "manual_edit", true);
            c2.setVal(node, "cached_text", textarea.value);
            refreshStatus(node);
        });

        root.append(row1, pathLine, status, textarea);
        c.buildWatermark(node, root);

        // 拖拽（文件和文件夹都收）
        root.addEventListener("dragover", (e) => { e.preventDefault(); });
        root.addEventListener("drop", (e) => {
            e.preventDefault();
            try { handleDrop(node, e.dataTransfer); } catch (err) { /* 忽略 */ }
        });

        node.__tbStatus = status;
        node.__tbPathLine = pathLine;
        node.__tbPreview = textarea;
        node.__tbBtns = { bPickFiles, bPickDir, bCopy, bPaste, bClear };

        c.mountPanel(node, root, () => {
            renderPathLine(node);
            renderPreview(node);
            refreshStatus(node);
            setBusy(node, false);
        });
    }

    function setBusy(node, busy) {
        node.__tbBusy = !!busy;
        Object.values(node.__tbBtns || {}).forEach((b) => {
            if (b) { b.disabled = !!busy; b.style.opacity = busy ? "0.45" : "1"; }
        });
    }

    function refreshStatus(node) {
        const c = C();
        const files = getFiles(node);
        const text = String(c.getVal(node, "cached_text", "") || "");
        const manual = c.getVal(node, "manual_edit", false) === true;
        setStatus(node, "已选 " + files.length + " 个文件"
            + (text.trim() ? " · 共 " + text.length + " 字" : "")
            + (manual ? " · 文本框改过（输出以文本框为准）" : ""));
    }

    // ------------------------------------------------------------------
    // 载入（调后端读文件，写进缓存与预览）
    // ------------------------------------------------------------------
    async function doLoad(node, opts) {
        const c = C();
        const files = getFiles(node);
        const folder = String(c.getVal(node, "folder", "") || "").trim();
        const recursive = c.getVal(node, "recursive", true) !== false;

        if (!files.length && !folder) {
            if (!opts?.silent) c.toast(node, "还没有选择任何文件或文件夹。", "warn");
            renderPreview(node);
            return;
        }

        setBusy(node, true);
        setStatus(node, "正在读取…");
        try {
            const r = await c.postJSON("/txt_buchi/read_text", {
                paths: files.map((f) => f.path),
                folder: folder,
                recursive: recursive,
            });
            const text = String(r?.text || "");
            setLoadedText(node, text);          // 重新读盘 -> 回到"以文件为准"
            renderPreview(node);
            refreshStatus(node);

            const errs = r?.errors || [];
            if (!text.trim()) {
                c.toast(node, "没有读到任何内容。\n"
                    + (errs.length ? errs.slice(0, 3).join("\n") : "检查文件是不是空的，或者换个格式（支持 txt / md / docx）。"), "warn");
            } else {
                c.toast(node, "已载入 " + (r.count || 0) + " 个文件，共 " + text.length + " 字"
                    + (errs.length ? "\n（" + errs.length + " 个文件被跳过）" : ""), "ok");
            }
        } catch (e) {
            c.toast(node, "载入失败：" + (e?.message || e), "err");
            refreshStatus(node);
        } finally {
            setBusy(node, false);
        }
    }

    // ------------------------------------------------------------------
    // 复制 / 粘贴
    // ------------------------------------------------------------------
    async function onCopy(node) {
        const c = C();
        if (node.__tbBusy) return;
        const el = node.__tbPreview;
        const text = String(el ? el.value : (c.getVal(node, "cached_text", "") || ""));
        if (!text) {
            c.toast(node, "文本框里还没有内容，没东西可复制。", "warn");
            return;
        }
        const ok = await writeClipboard(text);
        c.toast(node, ok
            ? "已复制 " + text.length + " 字到剪贴板。"
            : "复制失败：浏览器不让网页写剪贴板。\n可以点一下文本框，按 Ctrl + A 全选、Ctrl + C 复制。",
            ok ? "ok" : "err");
    }

    async function onPaste(node) {
        const c = C();
        if (node.__tbBusy) return;
        const el = node.__tbPreview;

        let text = null;
        try {
            if (navigator.clipboard && navigator.clipboard.readText) {
                text = await navigator.clipboard.readText();
            }
        } catch (e) {
            text = null;            // 没授权 / 非安全来源 -> 走下面的退路
        }

        if (text == null) {
            // 浏览器不给读剪贴板（比如用局域网 IP 打开、或用户点了"阻止"）：
            // 把光标放进文本框，让用户自己 Ctrl+V —— 这是最稳的退路。
            try {
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
            } catch (e) { /* 忽略 */ }
            c.toast(node, "浏览器不允许网页直接读剪贴板。\n"
                + "已经把光标放进文本框了，按 Ctrl + V 粘贴就行。", "warn");
            return;
        }
        if (!text) {
            c.toast(node, "剪贴板里没有文字。", "info");
            return;
        }

        // 插在光标处；没在框里打字就接在末尾
        const cur = String(el ? el.value : "");
        let s = cur.length;
        let e2 = cur.length;
        try {
            if (document.activeElement === el) {
                s = el.selectionStart != null ? el.selectionStart : cur.length;
                e2 = el.selectionEnd != null ? el.selectionEnd : s;
            }
        } catch (e) { s = e2 = cur.length; }

        const next = cur.slice(0, s) + text + cur.slice(e2);
        setPreviewText(node, next);          // 手工写入 -> 输出以文本框为准
        refreshStatus(node);
        c.toast(node, "已粘贴 " + text.length + " 字（现在共 " + next.length + " 字）。", "ok");
    }

    // ------------------------------------------------------------------
    // 选择 / 拖拽
    // ------------------------------------------------------------------
    function addPaths(node, paths, names) {
        const c = C();
        const files = getFiles(node);
        const has = new Set(files.map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
        let add = 0, skip = 0;
        (paths || []).forEach((p, i) => {
            const k = String(p || "").replace(/\\/g, "/").toLowerCase();
            if (!p || has.has(k)) { skip++; return; }
            has.add(k);
            files.push({
                path: p,
                name: (names && names[i]) || String(p).replace(/\\/g, "/").split("/").pop() || "",
            });
            add++;
        });
        setFiles(node, files);
        return { add, skip };
    }

    async function onPickFiles(node) {
        const c = C();
        if (node.__tbBusy) return;
        try {
            const r = await c.postJSON("/txt_buchi/pick", {
                mode: "files", title: "选择文字文件（可多选）", filetypes: PICK_FILETYPES,
            });
            if (!r.ok) {
                if (!r.canceled) c.toast(node, r.error || "没有选中文件", "warn");
                return;
            }
            const { add, skip } = addPaths(node, r.paths);
            renderPathLine(node);
            if (add) await doLoad(node, { silent: true });
            else if (skip) c.toast(node, "这些文件已经在列表里了。", "info");
        } catch (e) {
            c.toast(node, "选择文件失败：" + (e?.message || e), "err");
        }
    }

    async function onPickFolder(node) {
        const c = C();
        if (node.__tbBusy) return;
        try {
            const r = await c.postJSON("/txt_buchi/pick", { mode: "dir", title: "选择文字文件夹" });
            if (!r.ok) {
                if (!r.canceled) c.toast(node, r.error || "没有选中文件夹", "warn");
                return;
            }
            c.setVal(node, "folder", r.paths[0]);
            renderPathLine(node);
            await doLoad(node, { silent: true });
        } catch (e) {
            c.toast(node, "选择文件夹失败：" + (e?.message || e), "err");
        }
    }

    async function walkEntry(entry, out) {
        if (!entry) return;
        if (entry.isFile) {
            const f = await new Promise((res) => entry.file(res, () => res(null)));
            if (f && TEXT_RE.test(f.name)) out.push(f);
            return;
        }
        if (entry.isDirectory) {
            const reader = entry.createReader();
            for (;;) {
                const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
                if (!batch || !batch.length) break;
                for (const e of batch) await walkEntry(e, out);
            }
        }
    }

    async function collectDropFiles(dt) {
        const out = [];
        for (const it of Array.from(dt?.items || [])) {
            if (it.kind !== "file") continue;
            const entry = it.webkitGetAsEntry?.();
            if (entry) await walkEntry(entry, out);
        }
        if (!out.length) {
            out.push(...Array.from(dt?.files || []).filter((f) => TEXT_RE.test(f.name)));
        }
        return out;
    }

    async function handleDrop(node, dt) {
        const c = C();
        if (node.__tbBusy) return;

        let files = [];
        try { files = await collectDropFiles(dt); } catch (e) { files = []; }
        if (!files.length) {
            c.toast(node, "没有可用的文字文件。\n支持：txt / md / csv / log / json / docx（老式 .doc 读不了）。", "warn");
            return;
        }

        setBusy(node, true);
        setStatus(node, "正在导入 " + files.length + " 个文件…");
        try {
            const fd = new FormData();
            files.forEach((f) => fd.append("file", f, f.name));
            const resp = await c.api.fetchApi("/txt_buchi/upload", { method: "POST", body: fd });
            const r = await resp.json();
            const paths = r?.paths || [];
            if (!paths.length) {
                c.toast(node, "导入失败：" + ((r?.errors || [])[0] || "没有可用的文件"), "err");
                return;
            }
            const { skip } = addPaths(node, paths);
            renderPathLine(node);
            await doLoad(node, { silent: true });
            if (skip) c.toast(node, skip + " 个重复文件已跳过。", "info");
        } catch (e) {
            c.toast(node, "导入失败：" + (e?.message || e), "err");
        } finally {
            setBusy(node, false);
        }
    }

    /** 清空全部：文件、文件夹、文本框一起清（点了就清，不弹确认框）。 */
    async function onClear(node) {
        const c = C();
        const files = getFiles(node);
        const folder = String(c.getVal(node, "folder", "") || "").trim();
        const text = String(c.getVal(node, "cached_text", "") || "");
        // **点了就清、不弹任何东西**（用户 2026-10-09 要求，和另外两个节点的清空保持一致）：
        // 文件列表 / 文件夹路径 / 文本框一起清掉，界面自己会变空，不再弹提示。
        if (!files.length && !folder && !text.trim()) return;   // 本来就是空的：静默返回
        setFiles(node, []);
        c.setVal(node, "folder", "");
        setLoadedText(node, "");
        renderPathLine(node);
        renderPreview(node);
        refreshStatus(node);
    }

    // ------------------------------------------------------------------
    // 注册（V43：app 晚到时等待重试，不再整份 return）
    // ------------------------------------------------------------------
    function installExtension() {
        if (!app) return false;
        app.registerExtension({
        name: "TxtBuchi.TextLoad",

        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            const c = window.TxtBuchiCommon;
            if (!c) {
                console.error("[batch-Buchi 文本加载] 公共模块未加载，本节点界面不可用。");
                return;
            }
            c.installSizeMenu?.(nodeType);     // 右键「恢复自动高度」（手动尺寸的回头路）

            c.chainCallback(nodeType.prototype, "onNodeCreated", function () {
                const node = this;
                try {
                    hideNative(node);
                    buildPanel(node);
                } catch (e) {
                    console.warn("[batch-Buchi 文本加载] 建立界面失败", e);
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
                    if (!node.__tbBuilt) buildPanel(node);
                    setTimeout(() => {
                        renderPathLine(node);
                        renderPreview(node);
                        refreshStatus(node);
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
    });
        console.log("[batch-Buchi] 文本批量加载 前端扩展已加载(V43 · app晚到重试)");
        return true;
    }
    if (!installExtension()) {
        let waited = 0;
        const timer = setInterval(() => {
            app = window.comfyAPI?.app?.app || window.app || app;
            if (installExtension()) clearInterval(timer);
            else if (++waited >= 200) {
                clearInterval(timer);
                console.error("[batch-Buchi 文本加载] 等了 20 秒仍找不到 app 实例，前端扩展未启用。");
            }
        }, 100);
    }
})();
