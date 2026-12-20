// views/sort_order.js —— 模型 / LoRA / 工作流 卡片手动序号排序（localStorage 持久化）

const PREFIX = "buchi_manual_order_v1_";

// 启动时从后端 sort_order.json 拉取并同步到 localStorage，保证跨浏览器/跨模块一致
let _syncedFromServer = false;
export function syncOrderFromServer() {
  if (_syncedFromServer) return;
  _syncedFromServer = true;
  fetch("/buchi_mgr/sort_order")
    .then((r) => r.json())
    .then((d) => {
      if (!d || !d.ok || !d.orders || typeof d.orders !== "object") return;
      let changed = false;
      for (const [k, v] of Object.entries(d.orders)) {
        if (!v || typeof v !== "object") continue;
        const cur = loadOrderMap(k);
        const merged = Object.assign({}, v, cur);
        const nextStr = JSON.stringify(merged);
        const prevStr = localStorage.getItem(PREFIX + k) || "{}";
        if (nextStr !== prevStr) {
          try { localStorage.setItem(PREFIX + k, nextStr); } catch (_) {}
          changed = true;
        }
      }
      if (changed) notifyBuchiDataChanged({ scope: "order", source: "server" });
    })
    .catch(() => {});
}
syncOrderFromServer();

export function notifyBuchiDataChanged(detail = {}) {
  try {
    if (detail.scope === "cover") {
      window.__BUCHI_COVER_VER__ = Date.now();
    }
    window.dispatchEvent(new CustomEvent("buchi:data-changed", { detail }));
  } catch (_) {}
}

export function getCoverVer() {
  if (!window.__BUCHI_COVER_VER__) window.__BUCHI_COVER_VER__ = Date.now();
  return window.__BUCHI_COVER_VER__;
}

export function loadOrderMap(moduleKey) {
  try {
    const raw = localStorage.getItem(PREFIX + moduleKey);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch (_) {
    return {};
  }
}

export function saveOrderValue(moduleKey, itemKey, val) {
  const map = loadOrderMap(moduleKey);
  const s = String(val ?? "").trim();
  const prev = map[itemKey];
  if (s === "") {
    if (prev === undefined) return false;
    delete map[itemKey];
  } else {
    const num = Number(s);
    if (!Number.isFinite(num)) return false;
    if (prev === num) return false;
    map[itemKey] = num;
  }
  try {
    localStorage.setItem(PREFIX + moduleKey, JSON.stringify(map));
  } catch (_) {}
  fetch("/buchi_mgr/sort_order", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ moduleKey, map }),
  }).catch(() => {});
  notifyBuchiDataChanged({ scope: "order", moduleKey, itemKey });
  return true;
}

/**
 * 按手动序号重排：填了序号的排前面（按数值升序），未填的保持原有默认顺序排后面
 */
export function applyManualOrder(moduleKey, items, getKey) {
  const map = loadOrderMap(moduleKey);
  return items
    .map((item, idx) => {
      const k = getKey(item);
      const v = map[k];
      return { item, idx, has: typeof v === "number" && Number.isFinite(v), val: v };
    })
    .sort((a, b) => {
      if (a.has && b.has) return a.val !== b.val ? a.val - b.val : a.idx - b.idx;
      if (a.has) return -1;
      if (b.has) return 1;
      return a.idx - b.idx;
    })
    .map((x) => x.item);
}

/**
 * 在卡片顶部居中创建序号输入框
 */
export function createOrderBadge(moduleKey, itemKey, onChanged) {
  const map = loadOrderMap(moduleKey);
  const cur = map[itemKey];
  const hasVal = typeof cur === "number" && Number.isFinite(cur);

  const inp = document.createElement("input");
  inp.type = "text";
  inp.inputMode = "decimal";
  inp.value = hasVal ? String(cur) : "";
  inp.placeholder = "#";
  inp.title = "输入序号排序（如 1、2、3，清空恢复默认）";

  const applyStyle = (filled, focused) => {
    inp.style.cssText = [
      "position:absolute",
      "top:6px",
      "left:50%",
      "transform:translateX(-50%)",
      "z-index:5",
      "width:52px",
      "height:32px",
      "padding:0 4px",
      "border-radius:7px",
      "text-align:center",
      "font-size:20px",
      "font-weight:800",
      "outline:none",
      "box-sizing:border-box",
      "transition:all .15s",
      focused
        ? "background:rgba(15,23,42,0.95);color:#fff;border:1.5px solid #60a5fa;box-shadow:0 0 8px rgba(96,165,250,0.6);width:64px;"
        : filled
          ? "background:rgba(37,99,235,0.86);color:#fff;border:1px solid rgba(147,197,253,0.85);box-shadow:0 2px 6px rgba(0,0,0,0.45);"
          : "background:rgba(15,23,42,0.58);color:#cbd5e1;border:1px solid rgba(148,163,184,0.38);",
    ].join(";");
  };
  applyStyle(hasVal, false);

  const stop = (e) => e.stopPropagation();
  inp.addEventListener("click", stop);
  inp.addEventListener("mousedown", stop);
  inp.addEventListener("pointerdown", stop);
  inp.addEventListener("dblclick", stop);
  inp.addEventListener("focus", (e) => {
    e.stopPropagation();
    applyStyle(inp.value.trim() !== "", true);
    inp.select();
  });

  const commit = () => {
    const changed = saveOrderValue(moduleKey, itemKey, inp.value);
    const updatedMap = loadOrderMap(moduleKey);
    const v = updatedMap[itemKey];
    const ok = typeof v === "number" && Number.isFinite(v);
    inp.value = ok ? String(v) : "";
    applyStyle(ok, false);
    if (changed && typeof onChanged === "function") onChanged();
  };

  inp.addEventListener("blur", commit);
  inp.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      inp.blur();
    } else if (e.key === "Escape") {
      const m = loadOrderMap(moduleKey);
      const v = m[itemKey];
      inp.value = typeof v === "number" && Number.isFinite(v) ? String(v) : "";
      inp.blur();
    }
  });

  return inp;
}
