// -*- coding: utf-8 -*-
// BUCHI Skill Director 前端：节点扩展 + 管理控制台（深色主题）
// 原则：所有数据来自真实接口，无演示数据；失败显示真实错误。
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const API = "/buchi_skill_director";
const SKILL_NODE = "不吃谢谢🙂-Skill总监";

// ---------- 通用 ----------
async function jfetch(url, opts) {
    const res = await api.fetchApi(url, opts);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data) {
        throw new Error("接口错误 HTTP " + res.status + (data && data.error ? "：" + data.error : ""));
    }
    return data;
}
const $ = (sel, root) => (root || document).querySelector(sel);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- 控制台 ----------
const Console = {
    el: null, page: "home", skills: [], stats: null, cfg: null,
    detectResult: null, execDetail: null,

    ensure() {
        if (this.el) return this.el;
        const root = document.createElement("div");
        root.id = "bsd-console";
        root.innerHTML = `
        <style>
        #bsd-console{position:fixed;top:0;right:0;bottom:0;z-index:9999;display:none;pointer-events:none;font-family:"Segoe UI","Noto Sans SC",sans-serif;}
        #bsd-console.open{display:flex;justify-content:flex-end;}
        .bsd-win{pointer-events:auto;width:min(700px,46vw);min-width:420px;height:100vh;background:#181a21;border-left:1px solid #2b2f3d;border-radius:0;display:flex;flex-direction:column;overflow:hidden;color:#e5e7eb;box-shadow:-12px 0 36px rgba(0,0,0,.52);}
        .bsd-top{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#1e2028;border-bottom:1px solid #2b2f3d;}
        .bsd-logo{width:28px;height:28px;border-radius:7px;background:linear-gradient(135deg,#6366f1,#06b6d4);color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
        .bsd-title{font-size:14px;font-weight:600;white-space:nowrap;}
        .bsd-sub{font-size:10.5px;color:#8b95a9;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .bsd-svc{margin-left:auto;font-size:11px;color:#3fb950;background:#12261e;border-radius:999px;padding:4px 10px;white-space:nowrap;}
        .bsd-svc.bad{color:#f85149;background:#2d1517;}
        .bsd-close{background:#232632;border:1px solid #323646;color:#e5e7eb;border-radius:7px;padding:5px 11px;cursor:pointer;font-size:12px;flex-shrink:0;}
        .bsd-close:hover{border-color:#6366f1;color:#fff;}
        .bsd-body{display:flex;flex-direction:column;flex:1;min-height:0;}
        .bsd-nav{width:100%;box-sizing:border-box;background:#14161c;border-bottom:1px solid #252834;padding:8px 12px;display:flex;flex-direction:row;align-items:center;gap:6px;overflow-x:auto;flex-shrink:0;}
        .bsd-nav .cap{display:none;}
        .bsd-nav button{background:transparent;border:1px solid transparent;color:#94a3b8;text-align:center;padding:6px 12px;border-radius:7px;font-size:12.5px;cursor:pointer;transition:all .15s;white-space:nowrap;flex-shrink:0;}
        .bsd-nav button.on{background:rgba(99,102,241,.2);color:#fff;border-color:rgba(99,102,241,.4);}
        .bsd-nav button:hover{color:#f1f5f9;background:#20232d;}
        .bsd-main{flex:1;overflow:auto;padding:16px 16px;scrollbar-width:thin;scrollbar-color:#383c4d transparent;}
        .bsd-main::-webkit-scrollbar{width:5px;height:5px;}
        .bsd-main::-webkit-scrollbar-thumb{background:#383c4d;border-radius:4px;}
        .bsd-main h2{font-size:19px;margin:0 0 4px;}
        .bsd-hint{font-size:11.5px;color:#8b95a9;margin-bottom:16px;}
        .card{background:#1e2028;border:1px solid #2b2f3d;border-radius:12px;padding:16px 18px;margin-bottom:14px;}
        .card h3{font-size:14px;margin:0 0 10px;}
        .card .sub{font-size:11.5px;color:#8b95a9;font-weight:400;margin-left:8px;}
        .row{display:flex;gap:10px;align-items:center;}
        .grow{flex:1;}
        .stats{display:flex;gap:12px;margin-bottom:14px;}
        .stat{flex:1;background:#1e2028;border:1px solid #2b2f3d;border-radius:12px;padding:14px 16px;}
        .stat .l{font-size:12px;color:#94a3b8;}
        .stat .v{font-size:26px;font-weight:700;margin-top:2px;}
        .stat .s{font-size:10.5px;color:#64748b;margin-top:2px;}
        input.bsd,select.bsd,textarea.bsd{background:#15171e;border:1px solid transparent;color:#f1f5f9;border-radius:8px;padding:9px 12px;font-size:12.5px;outline:none;}
        input.bsd:focus,select.bsd:focus,textarea.bsd:focus{border-color:#6366f1;}
        textarea.bsd{width:100%;resize:vertical;}
        .btn{background:#1fc2a7;color:#06251f;border:0;border-radius:8px;padding:10px 16px;font-size:12.5px;font-weight:600;cursor:pointer;}
        .btn.ghost{background:#21262d;color:#e6edf3;}
        .btn.danger{background:#2d1517;color:#f85149;}
        .btn.sm{padding:7px 12px;font-size:11.5px;}
        .btn:disabled{opacity:.45;cursor:default;}
        .pill{display:inline-block;font-size:11px;border-radius:999px;padding:4px 10px;}
        .pill.ok{background:#12261e;color:#3fb950;}
        .pill.off{background:#2a210a;color:#d29922;}
        .pill.bad{background:#2d1517;color:#f85149;}
        .pill.info{background:#10312b;color:#3fe0c0;}
        .list .item{display:flex;align-items:center;gap:10px;background:#0d1117;border-radius:8px;padding:11px 13px;margin-bottom:6px;cursor:pointer;border:1px solid transparent;}
        .list .item:hover{border-color:#30363d;}
        .list .item.sel{background:#10312b;border-color:#1fc2a7;}
        .list .item .nm{font-size:13px;font-weight:600;}
        .list .item .mt{font-size:11.5px;color:#8b949e;}
        .switch{width:34px;height:20px;border-radius:10px;background:#30363d;position:relative;cursor:pointer;flex:none;}
        .switch.on{background:#238636;}
        .switch i{position:absolute;top:3px;width:14px;height:14px;border-radius:7px;background:#fff;}
        .switch:not(.on) i{left:3px;} .switch.on i{right:3px;}
        table.bsd{width:100%;border-collapse:collapse;font-size:12px;}
        table.bsd th{color:#6e7681;font-weight:500;text-align:left;padding:7px 9px;border-bottom:1px solid #21262d;}
        table.bsd td{padding:9px;border-bottom:1px solid #1a2029;}
        tr.fail{background:#2d1517;}
        .kv{display:flex;justify-content:space-between;font-size:12.5px;padding:4px 0;}
        .kv .k{color:#6e7681;}
        .evi{font-size:11.5px;color:#6e7681;margin-top:4px;line-height:1.6;}
        .errbox{background:#2d1517;color:#f85149;border-radius:8px;padding:11px 13px;font-size:12.5px;margin-top:10px;white-space:pre-wrap;}
        .okbox{background:#12261e;color:#3fb950;border-radius:8px;padding:11px 13px;font-size:12.5px;margin-top:10px;white-space:pre-wrap;}
        .empty{color:#6e7681;font-size:12.5px;padding:16px;text-align:center;}
        .grp{border-left:3px solid #30363d;padding-left:12px;margin-bottom:12px;}
        .grp.g-ok{border-color:#238636;} .grp.g-warn{border-color:#d29922;} .grp.g-bad{border-color:#f85149;}
        </style>
        <div class="bsd-win">
          <div class="bsd-top">
            <div class="bsd-logo">B</div>
            <div><div class="bsd-title">Buchi Skill Director 管理控制台</div><div class="bsd-sub">Skill 管理 · 智能调度 · 模型识别 · 执行记录</div></div>
            <div class="bsd-svc" id="bsd-svc">检测中…</div>
            <button class="bsd-close" id="bsd-close">关闭</button>
          </div>
          <div class="bsd-body">
            <div class="bsd-nav">
              <div class="cap">功能导航</div>
              <button data-p="home" class="on">工作台</button>
              <button data-p="skills">Skill 库</button>
              <button data-p="detect">模型识别</button>
              <button data-p="service">模型服务</button>
              <button data-p="logs">执行记录</button>
            </div>
            <div class="bsd-main" id="bsd-main"></div>
          </div>
        </div>`;
        document.body.appendChild(root);
        this.el = root;
        root.querySelector("#bsd-close").onclick = () => this.close();
        root.querySelectorAll(".bsd-nav button").forEach((b) => {
            b.onclick = () => this.go(b.dataset.p);
        });
        return root;
    },

    open(page) { this.ensure().classList.add("open"); this.go(page || this.page); },
    close() { this.el.classList.remove("open"); },
    go(page) {
        this.page = page;
        this.el.querySelectorAll(".bsd-nav button").forEach((b) => b.classList.toggle("on", b.dataset.p === page));
        const main = this.el.querySelector("#bsd-main");
        main.innerHTML = `<div class="empty">加载中…</div>`;
        const fn = { home: pgHome, skills: pgSkills, detect: pgDetect, service: pgService, logs: pgLogs }[page];
        Promise.resolve(fn.call(this, main)).catch((e) => { main.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; });
    },
};

// ---------- 页：工作台 ----------
async function pgHome(main) {
    const [sk, lg] = await Promise.all([
        jfetch(`${API}/skills`), jfetch(`${API}/logs?limit=5`),
    ]);
    this.skills = sk.skills; this.stats = sk.stats;
    const recents = (lg.entries || []).slice(0, 5);
    main.innerHTML = `
      <h2>工作台</h2><div class="bsd-hint">服务状态 · Skill 概览 · 快速测试 —— 全部为真实数据</div>
      <div class="stats">
        <div class="stat"><div class="l">已发现 Skill</div><div class="v">${sk.stats.total}</div><div class="s">来自 skills/ 目录实时扫描</div></div>
        <div class="stat"><div class="l">已启用</div><div class="v">${sk.stats.enabled}</div><div class="s">参与调度</div></div>
        <div class="stat"><div class="l">异常</div><div class="v" style="color:${sk.stats.abnormal ? "#f85149" : "#e6edf3"}">${sk.stats.abnormal}</div><div class="s">缺字段/重名/损坏</div></div>
        <div class="stat"><div class="l">执行记录</div><div class="v">${lg.stats.total}</div><div class="s">成功 ${lg.stats.ok} · 失败 ${lg.stats.fail}</div></div>
      </div>
      <div class="card">
        <h3>快速测试<span class="sub">与节点执行走同一套调度与执行逻辑 · 模型按功能自动匹配</span></h3>
        <div class="row">
          <input class="bsd grow" id="bsd-test-text" placeholder="输入任务描述，例如：把这句话扩写成 FLUX 文生图提示词…">
          <select class="bsd" id="bsd-test-skill"></select>
          <button class="btn" id="bsd-test-run">执行</button>
        </div>
        <div class="row" style="margin-top:8px;flex-wrap:wrap">
          <button class="btn sm ghost" id="bsd-test-img-btn" style="display:none">📎 选图片</button>
          <span id="bsd-test-img-name" style="font-size:11.5px;color:#6e7681"></span>
          <input type="file" id="bsd-test-img" accept="image/*" style="display:none">
          <span class="grow"></span>
          <span style="font-size:11.5px;color:#6e7681">模型</span>
          <select class="bsd" id="bsd-test-model" style="max-width:260px"></select>
          <span class="pill info" id="bsd-test-msrc">…</span>
        </div>
        <div id="bsd-test-out" style="margin-top:10px"><div class="empty">尚未执行 · 结果与错误原因将显示在这里</div></div>
      </div>
      <div class="card">
        <h3>最近使用的 Skill</h3>
        ${recents.length ? recents.map((e) => `
          <div class="row" style="background:#0d1117;border-radius:8px;padding:10px 13px;margin-bottom:6px">
            <span style="font-size:13px;font-weight:600">${esc(e.skill)}</span>
            <span class="grow"></span>
            <span style="font-size:11.5px;color:#6e7681">${esc(e.time)} · ${e.ms != null ? e.ms + "ms" : "-"}</span>
            <span class="pill ${e.ok ? "ok" : "bad"}">${e.ok ? "成功" : "失败"}</span>
          </div>`).join("") : `<div class="empty">暂无执行记录（空状态，不造假数据）</div>`}
      </div>`;
    const sel = main.querySelector("#bsd-test-skill");
    const usable = sk.skills.filter((s) => s.ok && s.enabled && !s.issues.length);
    sel.innerHTML = usable.length
        ? usable.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")
        : `<option value="">（无可用 Skill）</option>`;
    // ---- 模型自动匹配：选功能即自动搭模型；可手动更换（更换会被记住）----
    const mSel = main.querySelector("#bsd-test-model");
    const mSrc = main.querySelector("#bsd-test-msrc");
    const imgBtn = main.querySelector("#bsd-test-img-btn");
    const imgInput = main.querySelector("#bsd-test-img");
    const imgName = main.querySelector("#bsd-test-img-name");
    let pickedImages = [];   // base64 列表（不带 data: 前缀）
    const SRC_LABEL = { manual: "手动指定", skill: "Skill 推荐", auto: "自动匹配", global: "跟随全局" };
    async function loadModelMatch() {
        const id = sel.value;
        if (!id) { mSel.innerHTML = `<option value="">（无 Skill）</option>`; mSrc.textContent = "-"; return; }
        mSrc.textContent = "匹配中…";
        try {
            const r = await jfetch(`${API}/skill/model?id=${encodeURIComponent(id)}`);
            if (!r.ok) { mSel.innerHTML = `<option value="">（匹配失败）</option>`; mSrc.textContent = "!"; return; }
            const m = r.match;
            const opts = new Set(r.available || []);
            if (m.model) opts.add(m.model);
            mSel.innerHTML = [...opts].map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join("")
                || `<option value="">（服务无模型列表）</option>`;
            if (m.model) mSel.value = m.model;
            mSrc.textContent = SRC_LABEL[m.source] || m.source;
            // 视觉类 Skill：显示选图入口
            imgBtn.style.display = m.vision_needed ? "" : "none";
            if (!m.vision_needed) { pickedImages = []; imgInput.value = ""; imgName.textContent = ""; }
        } catch (e) { mSrc.textContent = "匹配失败"; }
    }
    sel.onchange = loadModelMatch;
    loadModelMatch();
    // 手动换模型 → 记住（下次选这个功能还是它）；换回自动匹配项也可再清除覆盖
    mSel.onchange = async () => {
        const id = sel.value;
        if (!id) return;
        try {
            const r = await jfetch(`${API}/skill/model`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, model: mSel.value }) });
            if (r.ok && r.match) mSrc.textContent = SRC_LABEL[r.match.source] || r.match.source;
        } catch (e) { mSrc.textContent = "保存失败"; }
    };
    imgBtn.onclick = () => imgInput.click();
    imgInput.onchange = async () => {
        const f = imgInput.files && imgInput.files[0];
        if (!f) return;
        pickedImages = [await new Promise((ok, bad) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(",")[1] || ""); rd.onerror = bad; rd.readAsDataURL(f); })];
        imgName.textContent = `已选：${f.name}（${Math.round(f.size / 1024)}KB）`;
    };
    main.querySelector("#bsd-test-run").onclick = async () => {
        const btn = main.querySelector("#bsd-test-run");
        const out = main.querySelector("#bsd-test-out");
        const text = main.querySelector("#bsd-test-text").value.trim();
        if (!text) { out.innerHTML = `<div class="errbox">请先输入任务描述</div>`; return; }
        btn.disabled = true; btn.textContent = "执行中…";
        out.innerHTML = `<div class="empty">执行中（真实调用 LLM，请稍候）…</div>`;
        try {
            const body = { skill_id: sel.value, text };
            if (pickedImages.length) body.images = pickedImages;
            const r = await jfetch(`${API}/execute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            out.innerHTML = r.ok
                ? `<div class="okbox">${esc(r.output)}</div><div class="evi">${esc(r.service)} · ${esc(r.model)} · ${r.ms}ms</div>`
                : `<div class="errbox">✗ ${esc(r.error)}</div>`;
            this.go("home");
        } catch (e) { out.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
        btn.disabled = false; btn.textContent = "执行";
    };
}

// ---------- 页：Skill 库 ----------
let skillFilter = { q: "", cat: "全部", sel: null };
async function pgSkills(main) {
    const sk = await jfetch(`${API}/skills`);
    this.skills = sk.skills; this.stats = sk.stats;
    const cats = ["全部", "反推", "文生图", "图生图", "视频提示词", "文本工具"];
    const inCat = (s) => {
        if (skillFilter.cat === "全部") return true;
        // 优先用 SKILL.md 里的 category 一级分类字段（2026-11-24）；
        // 老 skill 未填 category 时，回退按 name 里的【分类】前缀判断。
        if (s.category) return s.category === skillFilter.cat;
        const tag = (String(s.name || "").match(/^【([^】]+)】/) || [])[1] || "";
        if (tag) return tag === skillFilter.cat;
        return true;
    };
    const q = skillFilter.q.toLowerCase();
    const shown = this.skills.filter((s) => (!q || (s.name + s.id + s.description).toLowerCase().includes(q)) && inCat(s));
    const selObj = shown.find((s) => s.id === skillFilter.sel) || shown[0];
    if (selObj) skillFilter.sel = selObj.id;
    main.innerHTML = `
      <div class="row" style="margin-bottom:12px">
        <h2 class="grow" style="margin:0">Skill 库</h2>
        <button class="btn sm" id="bsd-new">新建 Skill</button>
        <button class="btn sm ghost" id="bsd-open-dir">打开目录</button>
        <button class="btn sm ghost" id="bsd-rescan">重新扫描</button>
      </div>
      <div class="row" style="margin-bottom:12px">
        <input class="bsd grow" id="bsd-search" placeholder="搜索名称 / id / 说明…" value="${esc(skillFilter.q)}">
        <div class="row" id="bsd-tabs">${cats.map((c) => `<button class="btn sm ${c === skillFilter.cat ? "" : "ghost"}" data-c="${c}">${c}</button>`).join("")}</div>
      </div>
      ${sk.scan_error ? `<div class="errbox">${esc(sk.scan_error)}</div>` : ""}
      <div class="row" style="align-items:flex-start">
        <div class="card list grow" style="margin:0" id="bsd-list">
          ${shown.length ? shown.map((s) => `
            <div class="item ${s.id === skillFilter.sel ? "sel" : ""}" data-id="${esc(s.id)}">
              <div class="grow"><div class="nm">${esc(s.name)} <span class="mt">${esc(s.id)}</span></div>
              <div class="mt">${esc(s.description) || "（无描述）"}</div>
              ${s.issues.length ? `<div class="mt" style="color:#d29922">⚠ ${esc(s.issues.join("；"))}</div>` : ""}</div>
              <div class="switch ${s.enabled && s.ok ? "on" : ""}" data-tg="${esc(s.id)}"><i></i></div>
            </div>`).join("") : `<div class="empty">没有匹配的 Skill（空状态）</div>`}
        </div>
        <div class="card" style="width:360px;flex:none;margin:0" id="bsd-detail"></div>
      </div>`;
    // 事件
    main.querySelector("#bsd-search").oninput = (e) => { skillFilter.q = e.target.value; this.go("skills"); };
    main.querySelectorAll("#bsd-tabs button").forEach((b) => b.onclick = () => { skillFilter.cat = b.dataset.c; this.go("skills"); });
    main.querySelector("#bsd-rescan").onclick = async () => { await jfetch(`${API}/skills/rescan`, { method: "POST" }); this.go("skills"); };
    main.querySelector("#bsd-open-dir").onclick = async () => {
        // 通过后端在资源管理器中打开（真实行为）
        try { await jfetch(`${API}/skills/open_dir`, { method: "POST" }); }
        catch (e) { bsdToast("打开目录失败：" + e.message, true); }
    };
    main.querySelector("#bsd-new").onclick = () => newSkillDialog(this);
    main.querySelectorAll("#bsd-list .item").forEach((it) => it.onclick = (ev) => {
        if (ev.target.closest(".switch")) return;
        skillFilter.sel = it.dataset.id; this.go("skills");
    });
    main.querySelectorAll(".switch").forEach((sw) => sw.onclick = async (ev) => {
        ev.stopPropagation();
        const id = sw.dataset.tg;
        const cur = this.skills.find((s) => s.id === id);
        const r = await jfetch(`${API}/skills/toggle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, enabled: !(cur && cur.enabled && cur.ok) }) });
        if (r.error) bsdToast(r.error, true);
        this.go("skills");
    });
    // 详情
    const det = main.querySelector("#bsd-detail");
    if (!selObj) { det.innerHTML = `<div class="empty">左侧选择一个 Skill 查看详情</div>`; return; }
    det.innerHTML = `
      <div class="row"><h3 style="margin:0" class="grow">${esc(selObj.name)}</h3>
        <span class="pill ${selObj.ok ? (selObj.enabled ? "ok" : "off") : "bad"}">${!selObj.ok ? "异常" : selObj.enabled ? "已启用" : "已停用"}</span></div>
      <div class="evi" style="margin:8px 0">${esc(selObj.description)}</div>
      <div class="kv"><span class="k">id</span><span>${esc(selObj.id)}</span></div>
      <div class="kv"><span class="k">输入 → 输出</span><span>${esc((selObj.input_types || []).join("/"))} → ${esc((selObj.output_types || []).join("/"))}</span></div>
      <div class="kv"><span class="k">任务类型</span><span>${esc((selObj.task_types || []).join(", ")) || "-"}</span></div>
      <div class="kv"><span class="k">版本</span><span>${esc(selObj.version || "-")}</span></div>
      <div class="kv"><span class="k">文件</span><span style="color:#3fe0c0;font-size:11px">skills/${esc(selObj.id)}/SKILL.md</span></div>
      ${selObj.issues.length ? `<div class="errbox">检查：${esc(selObj.issues.join("；"))}</div>` : `<div class="okbox">检查：无问题</div>`}
      <div class="row" style="margin-top:12px">
        <button class="btn sm ghost" id="bsd-see-file">查看文件</button>
        <button class="btn sm" id="bsd-test-one">手动测试</button>
      </div>
      <div id="bsd-one-out" style="margin-top:10px"></div>`;
    det.querySelector("#bsd-see-file").onclick = async () => {
        const r = await jfetch(`${API}/skills/file?id=${encodeURIComponent(selObj.id)}`);
        det.querySelector("#bsd-one-out").innerHTML = r.ok
            ? `<textarea class="bsd" rows="12" readonly>${esc(r.content)}</textarea>`
            : `<div class="errbox">${esc(r.error)}</div>`;
    };
    det.querySelector("#bsd-test-one").onclick = async () => {
        const out = det.querySelector("#bsd-one-out");
        out.innerHTML = `<div class="empty">执行中…</div>`;
        const r = await jfetch(`${API}/execute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skill_id: selObj.id, text: "（手动测试）请简要介绍你自己按本 Skill 应如何处理输入。", max_tokens: 256 }) });
        out.innerHTML = r.ok ? `<div class="okbox">${esc(r.output)}</div>` : `<div class="errbox">✗ ${esc(r.error)}</div>`;
    };
}

async function newSkillDialog(ctx) {
    const id = await bsdDialog({ mode: "prompt", title: "新建 Skill — 输入 Skill ID", placeholder: "字母数字连字符，例：prompt-optimize" });
    if (!id || !id.trim()) return;
    const name = (await bsdDialog({ mode: "prompt", title: "显示名称", defaultValue: id.trim() })) || id.trim();
    const desc = (await bsdDialog({ mode: "prompt", title: "一句话说明用途（可选）", placeholder: "说明该 Skill 的用途…" })) || "";
    jfetch(`${API}/skills/create`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: id.trim(), name: name.trim(), description: desc.trim() }) })
        .then((r) => { if (r.error) { bsdToast("创建失败：" + r.error, true); } else { bsdToast("Skill 已创建"); } ctx.go("skills"); })
        .catch((e) => bsdToast(e.message, true));
}

// ---------- 页：模型识别 ----------
async function pgDetect(main) {
    main.innerHTML = `
      <div class="row" style="margin-bottom:12px">
        <h2 class="grow" style="margin:0">模型识别 · 当前工作流</h2>
        <button class="btn sm" id="bsd-detect">重新识别</button>
      </div>
      <div class="bsd-hint">读取当前画布的节点类型、控件值与文件名做规则匹配；只读，不加载模型。识别结果 = 结果 + 依据 + 置信，三者分开显示。</div>
      <div id="bsd-detect-out"><div class="empty">点击「重新识别」读取当前工作流</div></div>`;
    main.querySelector("#bsd-detect").onclick = () => runDetect(main);
}

function collectWorkflowItems() {
    const items = [];
    const graph = app.graph;
    if (!graph || !graph._nodes) return items;
    for (const n of graph._nodes) {
        if (n.mode === 2 || n.mode === 4) continue; // 旁路/停用跳过
        const widgets = (n.widgets || []).map((w) => w.value);
        items.push({ type: n.type, widgets, title: n.title });
    }
    return items;
}

async function runDetect(main) {
    const out = main.querySelector("#bsd-detect-out");
    const items = collectWorkflowItems();
    if (!items.length) { out.innerHTML = `<div class="empty">当前画布没有节点（空状态）</div>`; return; }
    out.innerHTML = `<div class="empty">识别中…</div>`;
    const r = await jfetch(`${API}/detect/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) });
    if (!r.ok) { out.innerHTML = `<div class="errbox">${esc(r.error)}</div>`; return; }
    const res = r.result;
    Console.detectResult = res;
    const fam = res.main_model || {};
    const confBadge = { confirmed: `<span class="pill ok">✓ 已确认</span>`, guess: `<span class="pill off">~ 推断</span>`, unknown: `<span class="pill bad">⚠ 未知</span>` }[fam.confidence] || "";
    const famOptions = ["flux", "qwen_image", "sdxl", "sd15", "sd3", "wan", "minimax_h3"];
    out.innerHTML = `
      <div class="card grp g-${fam.confidence === "confirmed" ? "ok" : fam.confidence === "guess" ? "warn" : "bad"}">
        <div class="row"><h3 class="grow">主模型</h3>${confBadge}</div>
        <div style="font-size:13.5px">${fam.family ? esc(fam.family) : "未识别 / 尚无工作流数据"}</div>
        <div class="evi">依据：${(fam.evidence || []).map(esc).join("；") || "无"}</div>
        ${fam.confidence !== "confirmed" ? `
        <div class="row" style="margin-top:8px">
          <select class="bsd" id="bsd-ov-fam">${famOptions.map((f) => `<option value="${f}">${f}</option>`).join("")}</select>
          <label style="font-size:11.5px;color:#8b949e"><input type="checkbox" id="bsd-ov-save"> 保存为本地识别规则（不勾 = 仅本次）</label>
          <button class="btn sm" id="bsd-ov-btn">手动指定家族</button>
        </div>` : ""}
      </div>
      <div class="card grp g-warn"><h3>LoRA（${(res.loras || []).length} 个加载中）</h3>
        ${(res.loras || []).map((l) => `<div class="row" style="background:#0d1117;border-radius:8px;padding:9px 12px;margin-bottom:5px">
            <span class="grow" style="font-size:12.5px">${esc(l.name)}${l.weight != null ? `　权重 ${l.weight}` : ""}</span>
            <span class="pill off">类型：${esc(l.type)}</span></div>`).join("") || `<div class="empty">尚未发现 LoRA</div>`}
        <div class="evi">※ 本插件只展示识别信息，不做 LoRA 兼容性判定（属另一个独立插件）。</div>
      </div>
      <div class="card grp g-ok"><h3>文本编码器</h3>
        <div style="font-size:13px">${(res.text_encoders.files || []).length ? esc(res.text_encoders.files.join(" ＋ ")) : "未发现独立编码器节点"}</div>
        ${res.text_encoders.note ? `<div class="evi">${esc(res.text_encoders.note)}</div>` : ""}
      </div>
      <div class="card grp"><h3>其它组件</h3>
        <div style="font-size:12.5px;color:#8b949e">VAE ×${(res.vae || []).length} · ControlNet ×${(res.controlnet || []).length}</div>
      </div>
      <div class="card grp g-bad"><h3>未知加载节点（${(res.unknown || []).length}）</h3>
        ${(res.unknown || []).map((u) => `<div style="font-size:12.5px">⚠ ${esc(u)}（节点类型不在注册表）</div>`).join("") || `<div class="empty">无未知项</div>`}
      </div>`;
    const ovBtn = out.querySelector("#bsd-ov-btn");
    if (ovBtn) ovBtn.onclick = async () => {
        const family_id = out.querySelector("#bsd-ov-fam").value;
        const save_rule = out.querySelector("#bsd-ov-save").checked;
        const fname = (res.main_model.evidence || []).join(" ");
        const r2 = await jfetch(`${API}/detect/override`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ family_id, save_rule, filename: "" }) });
        if (r2.ok) { res.main_model = { family_id: r2.family_id, family: r2.family, confidence: "confirmed", evidence: r2.evidence }; pgDetectRedraw(out, res); }
        else bsdToast(r2.error, true);
    };
}

function pgDetectRedraw(out, res) { /* 覆绘识别区 */ runDetectDone(out, res); }
function runDetectDone(out, res) {
    const fam = res.main_model || {};
    out.querySelector || null;
    // 简单处理：重绘主模型卡片文字
    const cards = out.querySelectorAll(".card");
    if (cards[0]) {
        cards[0].className = "card grp g-ok";
        cards[0].innerHTML = `<div class="row"><h3 class="grow">主模型</h3><span class="pill ok">✓ 已确认（手动）</span></div>
          <div style="font-size:13.5px">${esc(fam.family)}</div><div class="evi">依据：${(fam.evidence || []).map(esc).join("；")}</div>`;
    }
}

// ---------- 页：模型服务 ----------
async function pgService(main) {
    const r = await jfetch(`${API}/config`);
    const c = r.config;
    main.innerHTML = `
      <h2>模型服务</h2><div class="bsd-hint">真实连接测试 · 密钥遮蔽显示 · 保存后重启仍生效</div>
      <div class="card" style="max-width:640px">
        <div class="kv"><span class="k">服务类型</span></div>
        <div class="row" style="margin:6px 0 12px">
          <button class="btn sm ${c.service_type === "ollama" ? "" : "ghost"}" id="bsd-st-ollama">Ollama</button>
          <button class="btn sm ${c.service_type === "openai" ? "" : "ghost"}" id="bsd-st-openai">OpenAI 兼容 API</button>
        </div>
        <div class="kv"><span class="k">服务地址</span></div>
        <input class="bsd" id="bsd-url" style="width:100%;margin:6px 0 12px" value="${esc(c.base_url)}">
        <div class="kv"><span class="k">模型名称</span></div>
        <div class="row" style="margin:6px 0 12px">
          <input class="bsd grow" id="bsd-model" value="${esc(c.model)}">
          <select class="bsd" id="bsd-model-pick" style="max-width:180px" title="从已安装模型中选择">
            <option value="">▾ 已装模型</option>
          </select>
          <button class="btn sm ghost" id="bsd-models">刷新模型列表</button>
        </div>
        <div class="kv"><span class="k">Ollama 程序路径（留空 = 自动探测：环境变量 / PATH / 常见安装位置）</span></div>
        <input class="bsd" id="bsd-ollama-exe" style="width:100%;margin:6px 0 12px" value="${esc(c.ollama_executable || "")}" placeholder="换电脑时留空即可；特殊安装位置才手动填">
        <div class="kv"><span class="k">Ollama 模型目录（留空 = 用 Ollama 自己的默认）</span></div>
        <input class="bsd" id="bsd-ollama-models" style="width:100%;margin:6px 0 12px" value="${esc(c.ollama_models_dir || "")}" placeholder="可选，对应 OLLAMA_MODELS">
        <div class="kv"><span class="k">API 密钥（仅 OpenAI 兼容 API；${c.api_key_set ? "已设置" : "未设置"}，遮蔽显示）</span></div>
        <input class="bsd" id="bsd-key" style="width:100%;margin:6px 0 12px" value="${esc(c.api_key)}" placeholder="sk-…">
        <div class="row" style="margin-bottom:12px">
          <div class="grow"><div class="kv"><span class="k">超时（秒）</span></div><input class="bsd" id="bsd-timeout" style="width:100%" value="${c.timeout}"></div>
          <div class="grow"><div class="kv"><span class="k">重试次数</span></div><input class="bsd" id="bsd-retries" style="width:100%" value="${c.retries}"></div>
          <div class="grow"><div class="kv"><span class="k">上下文长度</span></div><input class="bsd" id="bsd-ctx" style="width:100%" value="${c.context_length}"></div>
        </div>
        <div class="kv"><span class="k">能力标记</span></div>
        <div class="row" style="margin:6px 0 12px;font-size:12.5px">
          <label><input type="checkbox" id="bsd-textcap" ${c.text_capability ? "checked" : ""}> 文本能力</label>
          <label><input type="checkbox" id="bsd-viscap" ${c.vision_capability ? "checked" : ""}> 视觉能力（图片反推需要）</label>
        </div>
        <div class="row" style="background:#0d1117;border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12.5px">
          当前使用：<b>${c.service_type === "ollama" ? "Ollama" : "OpenAI 兼容 API"} · ${esc(c.model || "（未设置）")}</b>
        </div>
        <div class="row">
          <button class="btn" id="bsd-test">测试连接</button>
          <button class="btn ghost" id="bsd-save">保存</button>
          <button class="btn ghost" id="bsd-reset">恢复默认</button>
        </div>
        <div id="bsd-svc-out"></div>
      </div>`;
    const readCfg = () => ({
        service_type: r.config._st || c.service_type,
        base_url: main.querySelector("#bsd-url").value.trim(),
        model: main.querySelector("#bsd-model").value.trim(),
        api_key: main.querySelector("#bsd-key").value.trim(),
        timeout: main.querySelector("#bsd-timeout").value,
        retries: main.querySelector("#bsd-retries").value,
        context_length: main.querySelector("#bsd-ctx").value,
        text_capability: main.querySelector("#bsd-textcap").checked,
        vision_capability: main.querySelector("#bsd-viscap").checked,
        ollama_executable: main.querySelector("#bsd-ollama-exe").value.trim(),
        ollama_models_dir: main.querySelector("#bsd-ollama-models").value.trim(),
    });
    let stype = c.service_type;
    const setStype = (t) => { stype = t; r.config._st = t; main.querySelector("#bsd-st-ollama").className = "btn sm " + (t === "ollama" ? "" : "ghost"); main.querySelector("#bsd-st-openai").className = "btn sm " + (t === "openai" ? "" : "ghost"); main.querySelector("#bsd-url").value = t === "ollama" ? "http://127.0.0.1:11434" : "https://api.openai.com/v1"; };
    main.querySelector("#bsd-st-ollama").onclick = () => setStype("ollama");
    main.querySelector("#bsd-st-openai").onclick = () => setStype("openai");
    const svcOut = main.querySelector("#bsd-svc-out");
    const STATE_TXT = {
        service_running: "服务已在运行", service_not_running: "服务未启动（自动拉起已关闭）",
        program_missing: "找不到 Ollama 程序", autostart_ok: "Ollama 已自动拉起",
        autostart_failed: "自动拉起失败", service_unreachable: "服务连不上"
    };
    main.querySelector("#bsd-test").onclick = async () => {
        svcOut.innerHTML = `<div class="empty">正在做真实连接 + 真实生成测试…</div>`;
        try {
            const rr = await jfetch(`${API}/service/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: Object.assign(readCfg(), { service_type: stype }), verify_generation: true }) });
            const gen = rr.generation || {}, au = rr.autostart || {}, err = rr.error || {};
            const st = STATE_TXT[rr.state] || rr.state || "状态未知";
            const parts = [];
            parts.push(rr.ok
                ? `<div class="okbox">✓ ${esc(st)} · ${rr.latency_ms}ms · 模型 ${rr.models.length} 个：${esc(rr.models.slice(0, 8).join(", "))}${rr.models.length > 8 ? " …" : ""}</div>`
                : `<div class="errbox">✗ ${esc(st)} · ${esc(err.type || "连接错误")}：${esc(err.message || au.reason || "服务不可用")}</div>`);
            if (au.reason) parts.push(`<div class="evi">服务状态：${esc(au.reason)}</div>`);
            if (gen.attempted) {
                parts.push(gen.ok
                    ? `<div class="okbox">✓ 模型真实生成成功 · ${esc(gen.model || "")} · ${gen.chars || 0} 字 · 预览：${esc(gen.preview || "")}</div>`
                    : `<div class="errbox">✗ 模型未能真实生成 · ${esc(gen.error || "未知原因")}</div>`);
            } else {
                parts.push(`<div class="empty">未做真实生成验证（服务不可用或没有可用模型）</div>`);
            }
            parts.push(`<div class="evi">结论：${rr.verdict === "ready" ? "服务可用且真实生成通过" : rr.verdict === "degraded" ? "服务可用但生成失败，不能算功能可用" : rr.verdict === "connect_only" ? "仅连接通过" : "服务不可用"}</div>`);
            svcOut.innerHTML = parts.join("");
        } catch (e) { svcOut.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
    };
    const loadModelList = async () => {
        try {
            const rr = await jfetch(`${API}/service/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: Object.assign(readCfg(), { service_type: stype }), verify_generation: false }) });
            const pick = main.querySelector("#bsd-model-pick");
            const cur = pick.value;
            pick.innerHTML = `<option value="">▾ 已装模型（${(rr.models || []).length}）</option>`
                + (rr.models || []).map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
            pick.value = cur;
            if (!rr.ok) svcOut.innerHTML = `<div class="errbox">✗ ${esc(rr.error.type)}：${esc(rr.error.message)}</div>`;
        } catch (e) { /* 服务没起就静默，用户点「刷新模型列表」或「测试连接」会再试 */ }
    };
    main.querySelector("#bsd-model-pick").onchange = (e) => {
        const v = e.target.value;
        if (v) main.querySelector("#bsd-model").value = v;
    };
    main.querySelector("#bsd-models").onclick = loadModelList;
    loadModelList();  // 打开页面即拉取，右侧下拉列出全部已装模型；输入框仍可手输
    main.querySelector("#bsd-save").onclick = async () => {
        try {
            const rr = await jfetch(`${API}/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: Object.assign(readCfg(), { service_type: stype }) }) });
            svcOut.innerHTML = rr.ok ? `<div class="okbox">✓ 已保存</div>` : `<div class="errbox">${esc(rr.error)}</div>`;
            refreshSvcBadge();
        } catch (e) { svcOut.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
    };
    main.querySelector("#bsd-reset").onclick = async () => {
        if (!(await bsdDialog({ mode: "confirm", title: "恢复默认配置？只重置服务设置，不动 Skill / 日志 / 本地识别规则。" }))) return;
        await jfetch(`${API}/config/reset`, { method: "POST" });
        this.go("service");
    };
}

// ---------- 页：执行记录 ----------
let logStatus = "all";
async function pgLogs(main) {
    const status = logStatus;
    const r = await jfetch(`${API}/logs?limit=100&status=${status}`);
    main.innerHTML = `
      <div class="row" style="margin-bottom:12px">
        <h2 class="grow" style="margin:0">执行记录</h2>
        <button class="btn sm danger" id="bsd-clear">清空记录</button>
      </div>
      <div class="row" style="margin-bottom:12px">
        ${[["all", `全部 ${r.stats.total}`], ["ok", `成功 ${r.stats.ok}`], ["fail", `失败 ${r.stats.fail}`]].map(([k, t]) => `<button class="btn sm ${k === status ? "" : "ghost"}" data-s="${k}">${t}</button>`).join("")}
      </div>
      <div class="card">
        ${(r.entries || []).length ? `<table class="bsd">
          <tr><th>时间</th><th>Skill</th><th>任务摘要</th><th>状态</th><th>耗时</th><th>来源</th><th>操作</th></tr>
          ${r.entries.map((e) => `<tr class="${e.ok ? "" : "fail"}">
            <td style="color:#8b949e">${esc(e.time)}</td>
            <td style="font-weight:600">${esc(e.skill)}</td>
            <td style="color:#8b949e">${e.text_len ? `文本 ${e.text_len} 字` : "-"}</td>
            <td style="color:${e.ok ? "#3fb950" : "#f85149"}">${e.ok ? "✓ 成功" : "✗ 失败"}</td>
            <td style="color:#8b949e">${e.ms != null ? e.ms + "ms" : "-"}</td>
            <td style="color:#8b949e">${esc(e.source || "-")}</td>
            <td><a href="javascript:void 0" data-d="${esc(e.error || "")}" class="bsd-detail-link" style="color:#3fe0c0">${e.error ? "错误详情" : "-"}</a></td>
          </tr>`).join("")}
        </table>` : `<div class="empty">暂无记录（空状态，不造假数据）</div>`}
      </div>
      <div id="bsd-log-detail"></div>`;
    main.querySelectorAll(".row button[data-s]").forEach((b) => b.onclick = () => { logStatus = b.dataset.s; Console.go("logs"); });
    main.querySelectorAll(".bsd-detail-link").forEach((a) => a.onclick = () => {
        main.querySelector("#bsd-log-detail").innerHTML = a.dataset.d
            ? `<div class="errbox">${esc(a.dataset.d)}</div>` : "";
    });
    main.querySelector("#bsd-clear").onclick = async () => {
        if (!(await bsdDialog({ mode: "confirm", title: "确认清空全部执行记录？此操作不可恢复。" }))) return;
        await jfetch(`${API}/logs/clear`, { method: "POST" });
        this.go("logs");
    };
}

// ---------- 服务状态徽标 ----------
async function refreshSvcBadge() {
    if (!Console.el) return;
    const badge = Console.el.querySelector("#bsd-svc");
    try {
        const r = await jfetch(`${API}/service/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ verify_generation: false }) });
        const c = await jfetch(`${API}/config`);
        badge.className = "bsd-svc" + (r.ok ? "" : " bad");
        badge.textContent = r.ok
            ? `${c.config.service_type === "ollama" ? "Ollama" : "OpenAI 兼容"} · 已连接 · ${c.config.model || "未选模型"}`
            : `服务未连接（${r.error.type}）`;
    } catch (e) {
        badge.className = "bsd-svc bad"; badge.textContent = "服务状态未知";
    }
}

// ---------- 文本框高度（v4 · 布局引擎原生弹性） ----------
// 历史教训：v1/v2 增量法、v3 等式法都在和前端布局引擎打架。翻遍新版 ComfyUI 前端
// 源码（arrangeWidgets）确认：凡挂 computeSize 的控件一律按"固定高度"处理、不参与
// 弹性分配，且布局用 widget 实测坐标；而等式法的高度来自旧版 node.computeSize() 估算，
// 与新布局实测有偏差——偏差全砸在「任务模式」等下方控件上（压框根因）。
// v4 顺着布局引擎来：把「输入文本」声明为弹性控件（去掉 computeSize，改挂
// computeLayoutSize 只给 minHeight、不给上限），distributeSpace 会把节点剩余高度
// 自动分给文本框，元素尺寸也由前端统一同步；插件不再碰 el.style.height，无回环。
const TF_MIN = 80;   // 文本框最小高度：节点再矮也保底可输入
console.log("[Buchi Skill Director] 文本框 v4（布局引擎原生弹性）已加载");
function tfWidget(node) { return (node.widgets || []).find((x) => x.name === "输入文本"); }
function tfInit(node) {
    const w = tfWidget(node); if (!w) return;
    if (!w.__sdFlex) {
        w.__sdFlex = true;
        w.computeSize = null;      // 退出"固定高度"分支（ OWN 属性遮蔽原型，置 null 即跳过）
        w.computeLayoutSize = () => ({ minHeight: TF_MIN, minWidth: 0 });  // 无 maxHeight = 弹性填满剩余空间
    }
    app.graph.setDirtyCanvas(true, false);
}
function tfOnResize(node) { /* v4：高度全由布局引擎分配，无需处理 */ }

// ---------- 水印垫条 ----------
// v4 里弹性文本框会吃满节点全部剩余空间，底部零留白，onDrawBackground 先画的水印
// 会被后绘制的控件盖住（2026-10-19 用户反馈"水印没有了"）。
// 显式垫一条不可见的固定高度控件，布局引擎会在末尾给它留出空档，水印/状态栏专用。
function addWmSpacer(node) {
    if ((node.widgets || []).some((x) => x.name === "__sd_wm_spacer")) return;
    node.addCustomWidget({
        name: "__sd_wm_spacer",
        type: "custom",
        value: null,
        serialize: false,
        options: { serialize: false },
        computeSize: function (width) { return [width, 18]; },  // 固定高度 → 布局引擎保留这条
        draw: function () { /* 不画任何东西：只给水印留白 */ },
    });
}

// ---------- 任务模式联动 ----------
// 自动模式下实际执行的 skill 由任务内容匹配（含兜底），Skill选择 行只是历史遗留的
// 备胎入口——挂一行可点的下拉会让人误以为要手选（2026-10-19 用户反馈）。
// 自动 → 值换成占位文案并禁用该行；具体模式 → 恢复可点。占位文案以"（"开头，
// 后端 run() 会把它当未手选处理，不影响执行。
const AUTO_SKILL_PLACEHOLDER = "（自动：按画布与内容智能匹配）";
const LEGACY_AUTO_PLACEHOLDER = "（自动：按任务内容匹配）";
const AUTO_MODEL_OPTION = "（自动：按任务智能选模）";
const ADV_WIDGET_NAMES = [
    "模型服务",
    "用完释放显存",
    "过滤思考过程",
    "超时秒",
    "输出长度",
    "随机种子",
    "感知画布上下文",
    "自动融入LoRA触发词",
];
const ADV_STORAGE_KEY = "buchi_sd_adv_open";

function _isAdvOpen() {
    try { return localStorage.getItem(ADV_STORAGE_KEY) === "1"; } catch { return false; }
}
function _setAdvOpen(v) {
    try { localStorage.setItem(ADV_STORAGE_KEY, v ? "1" : "0"); } catch {}
}

function _getWidget(node, name) {
    return (node && node.widgets || []).find((x) => x && x.name === name);
}
function _hasLinkedInput(node, name) {
    const inp = (node && node.inputs || []).find((x) => x && x.name === name);
    return Boolean(inp && inp.link != null);
}

function syncWidgetsVisibility(node) {
    if (!node) return;
    const advOpen = node.__sdAdvOpen != null ? Boolean(node.__sdAdvOpen) : _isAdvOpen();
    node.__sdAdvOpen = advOpen;
    const svcW = _getWidget(node, "模型服务");
    const isLocal = !svcW || svcW.value === "本地 GGUF（直连）";

    // 「本地模型」常驻可见（仅在切到云端服务时隐藏）；其余 8 个低频项归入高级折叠
    const localModelW = _getWidget(node, "本地模型");
    if (localModelW) localModelW.hidden = !isLocal;

    for (const wn of ADV_WIDGET_NAMES) {
        const w = _getWidget(node, wn);
        if (!w) continue;
        if (!advOpen) {
            w.hidden = true;
        } else if ((wn === "用完释放显存" || wn === "过滤思考过程") && !isLocal) {
            w.hidden = true;
        } else {
            w.hidden = false;
        }
    }

    if (node.__sdActionDom && node.__sdActionDom.advBtn) {
        const b = node.__sdActionDom.advBtn;
        b.textContent = advOpen ? "⚙️ 高级 ▾" : "⚙️ 高级 ▸";
        b.style.background = advOpen ? "rgba(99,102,241,0.28)" : "rgba(255,255,255,0.06)";
        b.style.borderColor = advOpen ? "rgba(129,140,248,0.6)" : "rgba(148,163,184,0.28)";
        b.style.color = advOpen ? "#e0e7ff" : "#cbd5e1";
    }
    app.graph.setDirtyCanvas(true, true);
}

function _serializeGraphForInspect() {
    if (!app || !app.graph || typeof app.graph.serialize !== "function") return null;
    try {
        const ser = app.graph.serialize();
        const liveNodes = app.graph._nodes || [];
        const liveMap = new Map();
        for (const ln of liveNodes) {
            if (ln && ln.id != null) liveMap.set(String(ln.id), ln);
        }
        if (Array.isArray(ser.nodes)) {
            for (const sn of ser.nodes) {
                const ln = liveMap.get(String(sn.id));
                if (!ln || !Array.isArray(ln.widgets)) continue;
                const named = {};
                for (const w of ln.widgets) {
                    if (!w || !w.name) continue;
                    const v = w.value;
                    if (v === null || ["string", "number", "boolean"].includes(typeof v)) {
                        named[w.name] = v;
                    } else if (v && typeof v === "object" && ("lora" in v || "on" in v)) {
                        named[w.name] = v;
                    }
                }
                sn.named_widgets = named;
            }
        }
        return ser;
    } catch {
        return null;
    }
}

function ensureSenseBar(node) {
    if (node.__sdSenseDom) return node.__sdSenseDom;
    const bar = document.createElement("div");
    bar.style.cssText = "width:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;background:linear-gradient(90deg,rgba(15,23,42,0.92),rgba(23,37,64,0.88));border:1px solid rgba(56,189,248,0.28);border-radius:7px;color:#e2e8f0;font-size:11px;";
    const txt = document.createElement("span");
    txt.textContent = "🧭 画布感知中…";
    txt.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#93c5fd;";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "🔍 感知";
    btn.title = "立即重新扫描当前画布底模、管线与 LoRA 触发词";
    btn.style.cssText = "padding:2px 7px;border-radius:5px;border:1px solid rgba(56,189,248,0.4);background:rgba(56,189,248,0.14);color:#e0f2fe;font-size:11px;cursor:pointer;flex-shrink:0;";
    btn.onclick = () => inspectWorkflowForNode(node, true);
    bar.appendChild(txt);
    bar.appendChild(btn);
    node.__sdSenseDom = { bar, txt, btn };
    if (typeof node.addDOMWidget === "function") {
        const w = node.addDOMWidget("buchi_sd_sense", "custom", bar, {
            serialize: false,
            hideOnZoom: false,
        });
        if (w) w.computeSize = (width) => [width, 30];
    }
    return node.__sdSenseDom;
}

function ensureActionBar(node) {
    if (node.__sdActionDom) return node.__sdActionDom;
    const bar = document.createElement("div");
    bar.style.cssText = "width:100%;box-sizing:border-box;display:flex;align-items:center;gap:4px;padding:2px 0;flex-wrap:nowrap;";

    const mkBtn = (label, title, styleExtra, onClick) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.title = title;
        b.style.cssText = "padding:3px 7px;border-radius:5px;border:1px solid rgba(148,163,184,0.28);background:rgba(255,255,255,0.06);color:#e2e8f0;font-size:11px;line-height:1.25;cursor:pointer;white-space:nowrap;flex-shrink:0;transition:opacity 0.15s;" + (styleExtra || "");
        b.onclick = onClick;
        return b;
    };

    const previewBtn = mkBtn(
        "⚡ 仅试跑",
        "只运行提示词扩写并在此预览，不触发下游生图/生视频大模型",
        "flex:1;background:linear-gradient(90deg,rgba(16,185,129,0.22),rgba(6,182,212,0.22));border-color:rgba(45,212,191,0.5);color:#ccfbf1;font-weight:600;",
        () => runQuickPreview(node, false)
    );
    const rerollBtn = mkBtn(
        "🎲 换一版",
        "自动切换随机种子并立刻重新试跑一版提示词",
        "background:rgba(245,158,11,0.16);border-color:rgba(251,191,36,0.42);color:#fef3c7;",
        () => runQuickPreview(node, true)
    );
    const editBtn = mkBtn(
        "✏️ Skill",
        "编辑当前选中（或最近自动命中）的 Skill 提示词模板",
        "",
        () => {
            const sw = _getWidget(node, "Skill选择");
            const raw = String((sw && sw.value) || "");
            const sid = (raw && !raw.startsWith("（"))
                ? raw.split(" · ")[0].trim()
                : (node.__sdLastPickedSkill || node.__sdRecommendedSkill || "prompt-optimize");
            Console.open("skills");
            setTimeout(() => {
                const el = document.querySelector(`[data-skill-id="${sid}"]`) || document.querySelector(`[data-id="${sid}"]`);
                if (el) el.click();
            }, 250);
        }
    );
    const refreshBtn = mkBtn(
        "🔄",
        "刷新 Skill 列表、本地 GGUF 模型列表并重新感知画布",
        "padding:3px 6px;",
        () => {
            refreshBtn.textContent = "…";
            refreshBtn.disabled = true;
            Promise.all([
                loadSkillOptions(node),
                loadLocalModelOptions(node),
                inspectWorkflowForNode(node, false),
            ]).finally(() => {
                refreshBtn.textContent = "🔄";
                refreshBtn.disabled = false;
                bsdToast("已刷新 Skill、本地模型与画布感知");
            });
        }
    );
    const consoleBtn = mkBtn(
        "🎛️",
        "打开 Skill总监 管理控制台（Skill 库 / 模型服务 / 日志）",
        "padding:3px 6px;",
        () => Console.open()
    );
    const advBtn = mkBtn(
        _isAdvOpen() ? "⚙️ 高级 ▾" : "⚙️ 高级 ▸",
        "折叠 / 展开高级参数（模型服务、显存释放、长度、种子等）",
        "",
        () => {
            node.__sdAdvOpen = !Boolean(node.__sdAdvOpen);
            _setAdvOpen(node.__sdAdvOpen);
            syncWidgetsVisibility(node);
        }
    );

    bar.appendChild(previewBtn);
    bar.appendChild(rerollBtn);
    bar.appendChild(editBtn);
    bar.appendChild(refreshBtn);
    bar.appendChild(consoleBtn);
    bar.appendChild(advBtn);
    node.__sdActionDom = { bar, previewBtn, rerollBtn, editBtn, refreshBtn, consoleBtn, advBtn };

    if (typeof node.addDOMWidget === "function") {
        const w = node.addDOMWidget("buchi_sd_actions", "custom", bar, {
            serialize: false,
            hideOnZoom: false,
        });
        if (w) w.computeSize = (width) => [width, 30];
    }
    return node.__sdActionDom;
}

function renderPreviewBox(node, { outText = "", statusText = "", negText = "", wfSummary = "" }) {
    if (!node) return;
    if (wfSummary) {
        const sd = ensureSenseBar(node);
        sd.txt.textContent = `🧭 ${wfSummary}`;
        sd.txt.style.color = "#3fe0c0";
    }
    // 从状态文本里提取实际命中的 Skill ID，方便点「✏️ Skill」精准跳转
    const mSkill = String(statusText || "").match(/·\s*\d+ms\s*·\s*([a-z0-9_-]+)/i);
    if (mSkill && mSkill[1]) node.__sdLastPickedSkill = mSkill[1];

    if (!node.__sdPreviewDom) {
        const wrap = document.createElement("div");
        wrap.style.cssText = "width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:4px;padding:6px 8px;background:#0d111a;border:1px solid rgba(148,163,184,0.22);border-radius:8px;color:#e2e8f0;font-size:12px;";
        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:4px;";
        const st = document.createElement("span");
        st.style.cssText = "color:#3fe0c0;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;";
        const reroll = document.createElement("button");
        reroll.type = "button";
        reroll.textContent = "🎲 换一版";
        reroll.title = "换个随机种子重新扩写";
        reroll.style.cssText = "padding:2px 6px;border-radius:5px;border:1px solid rgba(251,191,36,0.38);background:rgba(245,158,11,0.14);color:#fef3c7;font-size:10px;cursor:pointer;flex-shrink:0;";
        reroll.onclick = () => runQuickPreview(node, true);
        const cp = document.createElement("button");
        cp.type = "button";
        cp.textContent = "📋 复制";
        cp.title = "复制正向提示词";
        cp.style.cssText = "padding:2px 7px;border-radius:5px;border:1px solid rgba(148,163,184,0.3);background:rgba(255,255,255,0.06);color:#f8fafc;font-size:10px;cursor:pointer;flex-shrink:0;";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.textContent = "✕";
        closeBtn.title = "收起预览框";
        closeBtn.style.cssText = "padding:2px 5px;border-radius:5px;border:1px solid rgba(148,163,184,0.22);background:transparent;color:#94a3b8;font-size:10px;cursor:pointer;flex-shrink:0;";
        const ta = document.createElement("textarea");
        ta.rows = 4;
        ta.placeholder = "扩写结果将显示在这里（可直接选中或微调后复制）";
        ta.style.cssText = "width:100%;box-sizing:border-box;resize:none;background:#080b12;color:#f1f5f9;border:1px solid rgba(148,163,184,0.16);border-radius:6px;padding:6px;font-size:12px;line-height:1.45;outline:none;";
        cp.onclick = async () => {
            try {
                await navigator.clipboard.writeText(ta.value || "");
                bsdToast("已复制正向提示词");
            } catch {
                bsdToast("复制失败", true);
            }
        };

        const negBox = document.createElement("div");
        negBox.style.cssText = "display:none;flex-direction:column;gap:3px;margin-top:2px;";
        const negHead = document.createElement("div");
        negHead.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;";
        const negLbl = document.createElement("span");
        negLbl.textContent = "负向提示词（自动适配）";
        negLbl.style.cssText = "color:#f59e0b;font-size:11px;";
        const cpNeg = document.createElement("button");
        cpNeg.type = "button";
        cpNeg.textContent = "📋 复制负向";
        cpNeg.style.cssText = "padding:1px 7px;border-radius:4px;border:1px solid rgba(245,158,11,0.35);background:rgba(245,158,11,0.12);color:#fde68a;font-size:10px;cursor:pointer;";
        const negTa = document.createElement("textarea");
        negTa.rows = 2;
        negTa.style.cssText = "width:100%;box-sizing:border-box;resize:none;background:#0b0d14;color:#cbd5e1;border:1px solid rgba(245,158,11,0.22);border-radius:5px;padding:4px 6px;font-size:11px;line-height:1.35;outline:none;";
        cpNeg.onclick = async () => {
            try {
                await navigator.clipboard.writeText(negTa.value || "");
                bsdToast("已复制负向提示词");
            } catch {
                bsdToast("复制失败", true);
            }
        };
        negHead.appendChild(negLbl);
        negHead.appendChild(cpNeg);
        negBox.appendChild(negHead);
        negBox.appendChild(negTa);

        top.appendChild(st);
        top.appendChild(reroll);
        top.appendChild(cp);
        top.appendChild(closeBtn);
        wrap.appendChild(top);
        wrap.appendChild(ta);
        wrap.appendChild(negBox);

        let widgetRef = null;
        if (typeof node.addDOMWidget === "function") {
            widgetRef = node.addDOMWidget("buchi_sd_preview", "custom", wrap, {
                serialize: false,
                hideOnZoom: false,
            });
            if (widgetRef) {
                widgetRef.computeSize = (width) => {
                    if (widgetRef.hidden) return [width, 0];
                    return [width, negBox.style.display === "none" ? 124 : 188];
                };
            }
        }
        closeBtn.onclick = () => {
            if (widgetRef) widgetRef.hidden = true;
            wrap.style.display = "none";
            app.graph.setDirtyCanvas(true, true);
        };
        node.__sdPreviewDom = { wrap, st, ta, negBox, negTa, widgetRef };
    }

    const dom = node.__sdPreviewDom;
    if (dom.widgetRef) dom.widgetRef.hidden = false;
    dom.wrap.style.display = "flex";
    dom.st.textContent = statusText || "执行完成";
    dom.st.title = statusText || "";
    dom.ta.value = outText;
    if (negText.trim()) {
        dom.negBox.style.display = "flex";
        dom.negTa.value = negText;
    } else {
        dom.negBox.style.display = "none";
        dom.negTa.value = "";
    }
    app.graph.setDirtyCanvas(true, true);
}

async function runQuickPreview(node, bumpSeed = false) {
    if (!node || node.__sdQuickRunning) return;
    const textW = _getWidget(node, "输入文本");
    const seedW = _getWidget(node, "随机种子");
    const rawText = String((textW && textW.value) || "").trim();

    if (bumpSeed && seedW) {
        const curSeed = Number(seedW.value) || 0;
        seedW.value = curSeed > 0 ? (curSeed + 1) : (Math.floor(Math.random() * 900000) + 100);
        app.graph.setDirtyCanvas(true, false);
    }

    if (!rawText) {
        if (_hasLinkedInput(node, "文本") || _hasLinkedInput(node, "图片")) {
            bsdToast(bumpSeed
                ? `已切新种子(${seedW ? seedW.value : ""})：输入来自上游连线，请点运行队列生效`
                : "当前输入来自上游「文本/图片」连线，请直接点 ComfyUI 运行队列执行");
        } else {
            bsdToast("请先在「输入文本」框写几句想法再试跑", true);
        }
        return;
    }

    node.__sdQuickRunning = true;
    const act = ensureActionBar(node);
    const oldPrevLabel = act.previewBtn.textContent;
    act.previewBtn.textContent = "⏳ 扩写中…";
    act.previewBtn.disabled = true;
    act.rerollBtn.disabled = true;

    try {
        const wf = _serializeGraphForInspect();
        const payload = {
            text: rawText,
            task_mode: String((_getWidget(node, "任务模式") || {}).value || "自动"),
            skill_choice: String((_getWidget(node, "Skill选择") || {}).value || AUTO_SKILL_PLACEHOLDER),
            service_mode: String((_getWidget(node, "模型服务") || {}).value || "本地 GGUF（直连）"),
            local_model: String((_getWidget(node, "本地模型") || {}).value || AUTO_MODEL_OPTION),
            unload_after: Boolean((_getWidget(node, "用完释放显存") || { value: true }).value),
            filter_think: Boolean((_getWidget(node, "过滤思考过程") || { value: true }).value),
            timeout: Number((_getWidget(node, "超时秒") || {}).value || 120),
            max_tokens: Number((_getWidget(node, "输出长度") || {}).value || 1024),
            seed: Number((seedW || {}).value || 0),
            sense_canvas: Boolean((_getWidget(node, "感知画布上下文") || { value: true }).value),
            inject_lora: Boolean((_getWidget(node, "自动融入LoRA触发词") || { value: true }).value),
            self_id: String(node.id ?? ""),
            workflow: wf,
        };
        const resp = await fetch(`${API}/quick_preview`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        const data = await resp.json();
        if (data && data.ok) {
            renderPreviewBox(node, {
                outText: data.pos || "",
                statusText: data.status || "试跑完成",
                negText: data.neg || "",
                wfSummary: data.wf_summary || "",
            });
            bsdToast(bumpSeed ? "已换一版新提示词（未触发下游出图）" : "仅扩写预览完成（未触发下游出图）");
        } else {
            bsdToast(`试跑失败：${(data && data.error) || "未知错误"}`, true);
        }
    } catch (e) {
        bsdToast(`试跑请求失败：${e}`, true);
    } finally {
        node.__sdQuickRunning = false;
        act.previewBtn.textContent = oldPrevLabel;
        act.previewBtn.disabled = false;
        act.rerollBtn.disabled = false;
    }
}

async function inspectWorkflowForNode(node, manual = false) {
    if (!node) return;
    const now = Date.now();
    if (!manual && node.__sdLastInspectAt && (now - node.__sdLastInspectAt) < 6000) return;
    node.__sdLastInspectAt = now;
    const dom = ensureSenseBar(node);
    const wf = _serializeGraphForInspect();
    if (!wf) return;
    if (manual) {
        dom.btn.textContent = "扫描中…";
        dom.btn.disabled = true;
    }
    try {
        const trigW = _getWidget(node, "自动融入LoRA触发词");
        const textW = _getWidget(node, "输入文本");
        const modeW = _getWidget(node, "任务模式");
        const loadTriggers = trigW ? Boolean(trigW.value) : true;
        const resp = await fetch(`${API}/inspect_workflow`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                workflow: wf,
                self_id: String(node.id ?? ""),
                load_triggers: loadTriggers,
                text: String((textW && textW.value) || "").slice(0, 300),
                task_mode: String((modeW && modeW.value) || "自动"),
                has_image: _hasLinkedInput(node, "图片"),
            }),
        });
        const data = await resp.json();
        if (data && data.ok) {
            const ctx = data.context || {};
            const summary = data.summary || "独立运行";
            const recSkill = data.recommended_skill || "";
            const recModel = data.recommended_model || "";
            if (recSkill) node.__sdRecommendedSkill = recSkill;
            const shortModel = recModel ? recModel.replace(/\.gguf$/i, "").replace(/-UD-Q4_K_XL|-Q4_K_M|-Aggressive/gi, "") : "";
            const lmW = _getWidget(node, "本地模型");
            const isAutoModel = !lmW || String(lmW.value || "").startsWith("（");
            dom.txt.textContent = `🧭 ${summary}` + (isAutoModel && shortModel ? ` · 预选 ${shortModel}` : "");
            dom.txt.style.color = ctx.family_id ? "#3fe0c0" : "#94a3b8";
            const tipParts = [
                `底模家族：${ctx.family_name || "未识别"} (${ctx.evidence || "无"})`,
                `任务管线：${ctx.pipeline_label || ctx.pipeline || "unknown"}`,
                ctx.needs_negative ? "负向输出：自动生成负向提示词" : "负向输出：当前底模无需负向词（留空）",
            ];
            if (recSkill) tipParts.push(`预判 Skill：${recSkill}`);
            if (recModel) tipParts.push(`自动预选模型：${recModel}（${data.recommended_model_reason || ""}）`);
            if (Array.isArray(ctx.lora_triggers) && ctx.lora_triggers.length) {
                tipParts.push(`已读触发词：${ctx.lora_triggers.join(", ")}`);
            }
            dom.bar.title = tipParts.join("\n");
            if (manual) bsdToast(`画布感知完成：${summary}`);
        } else if (manual) {
            bsdToast(`感知失败：${(data && data.error) || "未知错误"}`, true);
        }
    } catch (e) {
        if (manual) bsdToast(`感知请求失败：${e}`, true);
    } finally {
        dom.btn.textContent = "🔍 感知";
        dom.btn.disabled = false;
        app.graph.setDirtyCanvas(true, false);
    }
}
// 自动模式跑的时候，把「Skill选择」那行换成**实际选用的 Skill 名**（用户 2026-11-11 要求：
// 自动时不知道到底用了哪个）。
// 铁律：这只改显示，不改提交值 —— 挂 serializeValue 把提交值钉死成占位符，
// 否则下一次运行就变成「手选那个 Skill」，自动路由直接失效（ComfyUI 提交会走 serializeValue）。
function showPickedSkill(node, id) {
    if (!node || !id) return;
    const modeW = (node.widgets || []).find((x) => x.name === "任务模式");
    if (!modeW || String(modeW.value) !== "自动") return;
    const skillW = (node.widgets || []).find((x) => x.name === "Skill选择");
    if (!skillW) return;
    const norm = (s) => String(s || "").toLowerCase().replace(/[_\-]+/g, "");
    const hit = ((skillW.options.values || [])).find(
        (v) => norm(String(v).split(" · ")[0]) === norm(id));
    if (!hit || node.__sdPicked === hit) return;
    node.__sdPicked = hit;
    applyModeUI(node);
}
function applyModeUI(node) {
    const modeW = (node.widgets || []).find((x) => x.name === "任务模式");
    const skillW = (node.widgets || []).find((x) => x.name === "Skill选择");
    if (!modeW || !skillW) return;
    const vals = skillW.options.values || [];
    if (!vals.includes(AUTO_SKILL_PLACEHOLDER)) {
        skillW.options.values = [AUTO_SKILL_PLACEHOLDER, ...vals];
    }
    if (skillW.value === LEGACY_AUTO_PLACEHOLDER) {
        skillW.value = AUTO_SKILL_PLACEHOLDER;
    }
    // 解除旧版锁死 serializeValue 的反人类限制：允许用户在任何模式下直接手选具体 Skill，所见即所得
    skillW.disabled = false;
    if (skillW.__sdSer) { delete skillW.serializeValue; delete skillW.__sdSer; }
    app.graph.setDirtyCanvas(true, false);
}

// ---------- 节点水印（与其它 Buchi 插件同一套规矩：选中才显示，权威副本在后端） ----------
// 用户 2026-10-08 定的规矩：点这个节点 → 节点最下方显示水印；点以外任何地方 → 消失。
const WM = {
    text: "🔒 插件更新关注抖音66953312173\nGitHub: https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi",  // 兜底文案（🔒 由文案自带）
    expect: "0x90ae33f4",
};
function wmDjb2(text) {
    let h = 5381;
    const bytes = new TextEncoder().encode(String(text));
    for (let i = 0; i < bytes.length; i++) h = ((((h << 5) + h) >>> 0) + bytes[i]) >>> 0;
    return h >>> 0;
}
async function loadWatermark() {
    try {
        const r = await jfetch(`${API}/watermark`);
        if (!r || !r.text) return;
        WM.text = r.text;
        const got = "0x" + wmDjb2(r.text).toString(16).padStart(8, "0");
        if (r.expect_hash && got !== String(r.expect_hash).toLowerCase()) {
            WM.text = "⚠ 水印校验失败：本插件文件被修改过";
            console.warn("[Buchi Skill Director] 水印校验失败", r);
        }
    } catch (e) { /* 后端没起来就用兜底文案 */ }
}
function drawWatermark(node, ctx) {
    if (!node.__sdWmOn) return;
    const w = node.size[0], h = node.size[1];
    ctx.save();
    ctx.fillStyle = WM.text.startsWith("⚠") ? "#e74c3c" : "rgba(224,178,60,0.9)";
    ctx.font = "10px 'Segoe UI',sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(WM.text, w / 2, h - 4, w - 16);
    ctx.restore();
}

// ---------- 节点底部状态栏（水印上方一行，字要少） ----------
// 后端执行期间实时上报（core/progress.py），这里每秒轮询一次。执行完保留 3 分钟。
const PROG_KEEP_MS = 3 * 60 * 1000;
function drawProgress(node, ctx) {
    const p = node.__sdProg;
    if (!p) return false;
    if (p.phase !== "run" && Date.now() - (node.__sdProgGotAt || 0) > PROG_KEEP_MS) return false;
    const w = node.size[0], h = node.size[1];
    // 实际选用的 Skill（2026-10-19 用户要求：自动模式下得能看出最后用了哪个）
    const pickRaw = String(p.pick || "");
    const pickShort = pickRaw.startsWith("手动") ? "手动" : pickRaw;
    const skTag = p.skill ? String(p.skill) + (pickShort ? `（${pickShort}）` : "") : "";
    let color = "#e0b23c", line = "";
    if (p.phase === "error") {
        color = "#e74c3c";
        line = "❌ " + (p.error || "失败");
    } else if (p.phase === "done") {
        color = "#7ad17a";
        line = "✅ " + Math.round((p.elapsed_ms || 0) / 1000) + "s"
            + (skTag ? " · " + skTag : "")
            + (p.seg_count ? " · " + p.seg_count + "段" : "");
    } else {
        const elapsed = node.__sdStartedAt ? Math.round((Date.now() - node.__sdStartedAt) / 1000) : 0;
        const bt = p.blocks_total || 1;
        line = "⏳ " + (skTag ? skTag + " · " : "")
            + (bt > 1 ? (p.blocks_done || 0) + "/" + bt + " · " : "") + elapsed + "s";
        if (p.eta_sec) line += " / ~" + p.eta_sec + "s";
    }
    ctx.save();
    ctx.font = "10px 'Segoe UI',sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = color;
    ctx.fillText(String(line).slice(0, 60), 8, h - 15, w - 16);
    ctx.restore();
    return true;
}
function progApply(node, p) {
    if (!p || !Object.keys(p).length) return;
    const prev = node.__sdProg;
    if (prev && prev.ts === p.ts && prev.phase === p.phase && prev.blocks_done === p.blocks_done) {
        return; // 无变化不重绘
    }
    node.__sdProg = p;
    node.__sdProgGotAt = Date.now();
    if (p.skill) showPickedSkill(node, p.skill);  // 自动模式：真名直接显示在「Skill选择」那行
    app.graph.setDirtyCanvas(true, false);
}
function progPoll(node) {
    const nid = String(node.id ?? "");
    if (!nid) return;
    api.fetchApi(`${API}/progress?node_id=${encodeURIComponent(nid)}`)
        .then((r) => r.json())
        .then((d) => {
            const p = d && d.progress;
            const prev = node.__sdProg;
            if (p && prev && p.ts === prev.ts && p.phase === prev.phase
                && p.blocks_done === prev.blocks_done && p.phase === "run") {
                app.graph.setDirtyCanvas(true, false);  // 无新数据，但让"已 Xs"走秒
                return;
            }
            progApply(node, p);
        })
        .catch(() => {});
}
// 执行事件驱动：本节点开跑 → 起轮询；执行结束 → 停轮询（最后状态保留显示 3 分钟）
api.addEventListener("executing", (e) => {
    const nid = e.detail;
    if (nid == null) {
        Object.values(app.graph._nodes_by_id || {}).forEach((n) => {
            if (n.__sdPoll) { clearInterval(n.__sdPoll); n.__sdPoll = null; }
        });
        return;
    }
    const node = (app.graph._nodes_by_id || {})[String(nid)];
    if (node && node.__sdIsDirector && !node.__sdPoll) {
        node.__sdStartedAt = Date.now();
        node.__sdProg = null;  // 新一轮执行：清掉上次的完成态
        if (node.__sdPicked) { node.__sdPicked = null; applyModeUI(node); }  // 行内名字也回占位
        progPoll(node);        // 立即拉一次，避免 1s 空窗
        node.__sdPoll = setInterval(() => progPoll(node), 1000);
    }
});

// ---------- 节点扩展 ----------
app.registerExtension({
    name: "Buchi.SkillDirector",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== SKILL_NODE) return;
        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
            this.__sdIsDirector = true;  // 执行事件用它识别要轮询进度的节点
            // 给水印预留一条底部空间（高度只加这一次）
            if (!this.__sdWmReserved) {
                this.__sdWmReserved = true;
                this.size = [Math.max(this.size[0], 340), this.size[1] + 22];
            }
            const __sdNode = this;
            ensureSenseBar(this);
            ensureActionBar(this);
            addWmSpacer(this);
            loadSkillOptions(this);
            loadLocalModelOptions(this);

            const svcW = _getWidget(this, "模型服务");
            if (svcW) {
                const origSvcCb = svcW.callback;
                svcW.callback = function () {
                    const rr = origSvcCb ? origSvcCb.apply(this, arguments) : undefined;
                    syncWidgetsVisibility(__sdNode);
                    return rr;
                };
            }
            setTimeout(() => syncWidgetsVisibility(__sdNode), 0);
            // 任务模式变化 → 联动 Skill选择 行并静默刷新预判
            const modeW = _getWidget(this, "任务模式");
            if (modeW) {
                const origModeCb = modeW.callback;
                modeW.callback = function () {
                    const rr = origModeCb ? origModeCb.apply(this, arguments) : undefined;
                    applyModeUI(__sdNode);
                    __sdNode.__sdLastInspectAt = 0;
                    inspectWorkflowForNode(__sdNode, false);
                    return rr;
                };
            }
            setTimeout(() => applyModeUI(__sdNode), 0);
            setTimeout(() => inspectWorkflowForNode(__sdNode, false), 450);
            // 输入框撑满节点剩余高度，并跟随缩放
            setTimeout(() => tfInit(this), 0);
            return r;
        };
        const oldExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            if (oldExecuted) oldExecuted.apply(this, arguments);
            const arr = message?.buchi_preview;
            if (!Array.isArray(arr) || !arr.length) return;
            renderPreviewBox(this, {
                outText: String(arr[0] || ""),
                statusText: String(arr[1] || ""),
                negText: String(arr[2] || ""),
                wfSummary: String(arr[3] || ""),
            });
        };
        const oldResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function () {
            if (oldResize) oldResize.apply(this, arguments);
            tfOnResize(this);
        };
        const oldConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            if (oldConfigure) oldConfigure.apply(this, arguments);
            // 同步打标（必须在下面的延时器之前）：已恢复保存尺寸的节点，
            // 之后跑的 tfInit 必须走"旧档"分支，绝不加高 —— 否则每开一次工作流节点长高 100px
            this.__sdConfigured = true;
            setTimeout(() => tfInit(this), 0);   // 打开老工作流后按保存尺寸反推框高
            setTimeout(() => applyModeUI(this), 0);  // 恢复后同步任务模式联动
            setTimeout(() => syncWidgetsVisibility(this), 0);
            setTimeout(() => inspectWorkflowForNode(this, false), 550);
            addWmSpacer(this);                            // 老工作流里没有垫条，补上
            loadSkillOptions(this);                      // 恢复旧值后再对一次列表，防红框
            loadLocalModelOptions(this);
        };
        // 选中才显示水印，且节流静默刷新一次画布感知（换完底模/LoRA点一下节点即自动更新）
        const oldSel = nodeType.prototype.onSelected;
        nodeType.prototype.onSelected = function () {
            if (oldSel) oldSel.apply(this, arguments);
            this.__sdWmOn = true;
            inspectWorkflowForNode(this, false);
            app.graph.setDirtyCanvas(true, false);
        };
        const oldDesel = nodeType.prototype.onDeselected;
        nodeType.prototype.onDeselected = function () {
            if (oldDesel) oldDesel.apply(this, arguments);
            this.__sdWmOn = false; app.graph.setDirtyCanvas(true, false);
        };
        const oldDrawBg = nodeType.prototype.onDrawBackground;
        nodeType.prototype.onDrawBackground = function (ctx) {
            if (oldDrawBg) oldDrawBg.apply(this, arguments);
            // 文本框高度校准：等式是固定点（布局含余量），绘制帧里收敛后不再变化
            if (this.__sdTfInit) tfOnResize(this);
            // 水印永远画在最下边（选中才显示）；状态栏画在水印上方（执行中/刚结束才有）
            drawWatermark(this, ctx);
            drawProgress(this, ctx);
        };
    },
    async setup() {
        // 顶部菜单入口
        const menu = document.querySelector(".comfy-menu");
        if (menu) {
            const btn = document.createElement("button");
            btn.textContent = "Skill总监 控制台";
            btn.onclick = () => Console.open();
            btn.style.title = "Buchi Skill Director 管理控制台";
            menu.appendChild(btn);
        }
        loadWatermark();  // 水印文案以后端为准（带哈希校验）
    },
});

async function loadLocalModelOptions(node) {
    const w = _getWidget(node, "本地模型");
    if (!w) return;
    try {
        const r = await jfetch(`${API}/local_models`);
        const list = Array.isArray(r && r.models) && r.models.length ? r.models : null;
        if (!list) return;
        const cur = String(w.value || "");
        const values = [...list];
        if (cur && !values.includes(cur)) {
            if (cur.startsWith("（")) {
                w.value = values[0];
            } else {
                values.push(cur);
            }
        } else if (!cur) {
            w.value = values[0];
        }
        w.options.values = values;
        app.graph.setDirtyCanvas(true, false);
    } catch { /* 静默保留初始列表 */ }
}

async function loadSkillOptions(node) {
    const w = (node.widgets || []).find((x) => x.name === "Skill选择");
    if (!w) return;
    let skillVals = [];
    try {
        const r = await jfetch(`${API}/skills`);
        const usable = (r.skills || []).filter((s) => s.ok && s.enabled && !s.issues.length);
        skillVals = usable.length ? usable.map((s) => `${s.id} · ${s.name}`) : [];
    } catch (e) {
        skillVals = [];
    }
    const values = [AUTO_SKILL_PLACEHOLDER, ...skillVals];
    if (!skillVals.length) values.push("（无可用 Skill —— 到控制台检查）");
    // ⚠ 红线 bug 防护：① 保留「自动」选项不被覆盖；② 旧值按 id 前缀重映射，防红框
    const cur = String(w.value || "");
    let target = null;
    if (!cur || cur === AUTO_SKILL_PLACEHOLDER || cur === LEGACY_AUTO_PLACEHOLDER) {
        target = AUTO_SKILL_PLACEHOLDER;
    } else {
        const curId = cur.split(" · ")[0].trim();
        target = values.find((v) => v === cur)
            || (curId ? values.find((v) => v.split(" · ")[0].trim() === curId) : null);
        if (!target && !cur.startsWith("（")) {
            values.splice(1, 0, cur);
            target = cur;
        }
    }
    if (!target) target = AUTO_SKILL_PLACEHOLDER;
    w.options.values = values;
    w.value = target;
    applyModeUI(node);
    app.graph.setDirtyCanvas(true, true);
    setTimeout(() => tfInit(node), 0);
}

function bsdToast(msg, isErr = false) {
    const el = document.createElement("div");
    el.textContent = String(msg || "");
    el.style.cssText = `position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:10060;padding:8px 16px;border-radius:8px;font-size:13px;font-weight:500;color:#fff;background:${isErr ? "#b91c1c" : "#1e293b"};border:1px solid ${isErr ? "rgba(248,113,113,0.5)" : "rgba(148,163,184,0.35)"};box-shadow:0 8px 24px rgba(0,0,0,0.45);pointer-events:none;`;
    document.body.appendChild(el);
    setTimeout(() => { el.style.transition = "opacity 0.25s"; el.style.opacity = "0"; setTimeout(() => el.remove(), 260); }, 2600);
}

function bsdDialog({ mode = "confirm", title = "", placeholder = "", defaultValue = "" }) {
    return new Promise((resolve) => {
        const mask = document.createElement("div");
        mask.style.cssText = "position:fixed;inset:0;z-index:10055;background:rgba(6,8,14,0.68);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;";
        const box = document.createElement("div");
        box.style.cssText = "width:380px;max-width:90vw;background:#141824;border:1px solid rgba(148,163,184,0.28);border-radius:12px;padding:16px 18px;box-shadow:0 16px 40px rgba(0,0,0,0.65);color:#e2e8f0;font-size:14px;display:flex;flex-direction:column;gap:12px;";
        const ttl = document.createElement("div");
        ttl.textContent = title;
        ttl.style.cssText = "font-weight:600;line-height:1.45;color:#f8fafc;";
        box.appendChild(ttl);
        let inp = null;
        if (mode === "prompt") {
            inp = document.createElement("input");
            inp.type = "text";
            inp.value = defaultValue || "";
            inp.placeholder = placeholder || "";
            inp.style.cssText = "width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,0.32);background:#0b0e17;color:#f8fafc;font-size:13.5px;outline:none;";
            box.appendChild(inp);
        }
        const row = document.createElement("div");
        row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:2px;";
        const btnCancel = document.createElement("button");
        btnCancel.type = "button";
        btnCancel.textContent = "取消";
        btnCancel.style.cssText = "padding:6px 14px;border-radius:7px;border:1px solid rgba(148,163,184,0.28);background:transparent;color:#cbd5e1;cursor:pointer;font-size:13px;";
        const btnOk = document.createElement("button");
        btnOk.type = "button";
        btnOk.textContent = "确定";
        btnOk.style.cssText = "padding:6px 16px;border-radius:7px;border:none;background:#4f46e5;color:#fff;font-weight:600;cursor:pointer;font-size:13px;";
        const done = (val) => { mask.remove(); resolve(val); };
        btnCancel.onclick = () => done(mode === "prompt" ? null : false);
        btnOk.onclick = () => done(mode === "prompt" ? (inp ? inp.value : "") : true);
        mask.onclick = (e) => { if (e.target === mask) done(mode === "prompt" ? null : false); };
        if (inp) {
            inp.onkeydown = (e) => {
                if (e.key === "Enter") { e.preventDefault(); btnOk.click(); }
                else if (e.key === "Escape") { e.preventDefault(); btnCancel.click(); }
            };
        }
        row.appendChild(btnCancel);
        row.appendChild(btnOk);
        box.appendChild(row);
        mask.appendChild(box);
        document.body.appendChild(mask);
        if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 20);
    });
}

