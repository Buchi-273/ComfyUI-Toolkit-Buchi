// api_client.js —— 后端接口封装
// 所有请求都带超时；失败一律转成 {ok:false, error:"中文提示"}，界面永远有话可说。

const API_ROOT = "/model_auto_adapter";

// ComfyUI 会把自定义节点的路由同时挂到 /api 前缀下，并且支持子路径部署，
// 所以优先用它自己的 apiURL() 拼地址，拿不到再退回裸路径。
function apiRoot() {
  try {
    const f = window.comfyAPI?.api?.apiURL;
    if (typeof f === "function") return f(API_ROOT);
  } catch (e) { /* 忽略 */ }
  return API_ROOT;
}

async function request(path, options = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(apiRoot() + path, {
      ...options,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (e) {
      return { ok: false, error: `后端返回的不是 JSON（HTTP ${resp.status}）`, raw: text.slice(0, 400) };
    }
    if (!resp.ok && data && data.ok === undefined) {
      return { ok: false, error: `HTTP ${resp.status}: ${data.error || text.slice(0, 200)}` };
    }
    return data;
  } catch (e) {
    if (e && e.name === "AbortError") {
      return { ok: false, error: "请求超时（后端可能还在处理大文件）" };
    }
    return { ok: false, error: `请求失败: ${e && e.message ? e.message : e}` };
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  status: () => request("/status", { method: "GET" }),
  getConfig: () => request("/config", { method: "GET" }),
  saveConfig: (patch) =>
    request("/config", { method: "POST", body: JSON.stringify(patch) }),
  scan: (body = {}) => request("/scan", { method: "POST", body: JSON.stringify(body) }, 15000),
  scanStatus: () => request("/scan/status", { method: "GET" }),
  scanCancel: () => request("/scan/cancel", { method: "POST", body: "{}" }),
  analyze: (workflow, name, opts = {}) =>
    request("/analyze", {
      method: "POST",
      body: JSON.stringify({ workflow, name, refresh: opts.refresh !== false }),
    }, 60000),
  calibrate: (items) =>
    request("/calibrate", { method: "POST", body: JSON.stringify({ items }) }, 60000),
  resolve: (category, absPath) =>
    request("/resolve", {
      method: "POST",
      body: JSON.stringify({ category, abs_path: absPath }),
    }, 30000),
  saveCopy: (payload) =>
    request("/calibrate/save", { method: "POST", body: JSON.stringify(payload) }, 120000),
  workflowDir: () => request("/calibrate/dir", { method: "GET" }),
  plan: (items) =>
    request("/relocate/plan", { method: "POST", body: JSON.stringify({ items }) }, 120000),
  execute: (plans, mode) =>
    request("/relocate/execute", {
      method: "POST",
      body: JSON.stringify({ plans, mode: mode || "copy" }),
    }, 600000),
  relocateStatus: () => request("/relocate/status", { method: "GET" }),
  relocateCancel: () => request("/relocate/cancel", { method: "POST", body: "{}" }),
  undo: (txId) => request("/undo", { method: "POST", body: JSON.stringify({ tx_id: txId }) }, 300000),
  undoList: () => request("/undo/list", { method: "GET" }),
  history: () => request("/history", { method: "GET" }),
  categories: () => request("/categories", { method: "GET" }),
  search: (q, category) =>
    request(`/search?q=${encodeURIComponent(q)}${category ? `&category=${encodeURIComponent(category)}` : ""}`,
      { method: "GET" }),
  alias: (body) => request("/alias", { method: "POST", body: JSON.stringify(body) }),
  recover: () => request("/recover", { method: "POST", body: "{}" }, 120000),
  duplicates: () => request("/duplicates", { method: "GET" }),
  duplicatesScan: (minSize) =>
    request("/duplicates/scan", {
      method: "POST",
      body: JSON.stringify({ min_size: Number(minSize) || 0 }),
    }, 20000),
  duplicatesStatus: () => request("/duplicates/status", { method: "GET" }),
  duplicatesCancel: () => request("/duplicates/cancel", { method: "POST", body: "{}" }),
  duplicatesDelete: (paths) =>
    request("/duplicates/delete", {
      method: "POST",
      body: JSON.stringify({ paths: Array.isArray(paths) ? paths : [paths] }),
    }),
  lost: () => request("/lost", { method: "GET" }),
  workflows: () => request("/workflows", { method: "GET" }, 30000),
  workflowsAnalyze: (body = {}) =>
    request("/workflows/analyze", { method: "POST", body: JSON.stringify(body) }, 20000),
  workflowsStatus: () => request("/workflows/status", { method: "GET" }, 30000),
  workflowsCancel: () => request("/workflows/cancel", { method: "POST", body: "{}" }),
  plugins: () => request("/plugins", { method: "GET" }, 60000),
  // 只统计当前打开的工作流用到的插件（不看全部工作流）
  pluginsCurrent: (workflow, name) =>
    request("/plugins/current", {
      method: "POST",
      body: JSON.stringify({ workflow, name }),
    }, 60000),
  probePath: (p) => request(`/config/probe?path=${encodeURIComponent(p || "")}`, { method: "GET" }, 20000),
};
