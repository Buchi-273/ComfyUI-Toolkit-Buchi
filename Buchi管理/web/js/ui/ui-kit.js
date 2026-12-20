// ui-kit.js —— 共享 UI 组件与工具函数（隔离原型 P1）
// 提供 DOM 构建助手、图标、toast、modal、开关等，供各视图复用。

// ---------- DOM 助手 ----------
export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

export function div(cls, text) { return el("div", cls, text); }

export function btn(cls, text, onClick) {
  const b = el("button", cls, text);
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

export function icon(name, cls) {
  const s = document.createElement("span");
  s.className = cls || "buchi-bf-nav-icon";
  s.innerHTML = ICONS[name] || name;
  return s;
}

export function field(label, control, hint) {
  const f = el("div", "buchi-bf-field");
  if (label) f.appendChild(el("label", "buchi-bf-field-label", label));
  f.appendChild(control);
  if (hint) f.appendChild(el("div", "buchi-bf-field-hint", hint));
  return f;
}

export function selectBox(options, value, onChange) {
  const s = el("select", "buchi-bf-select");
  for (const o of options) {
    const op = document.createElement("option");
    op.value = o.value; op.textContent = o.label;
    s.appendChild(op);
  }
  if (value != null) s.value = value;
  if (onChange) s.addEventListener("change", () => onChange(s.value));
  return s;
}

export function switchBox(checked, onChange) {
  const l = el("label", "buchi-bf-switch");
  const input = document.createElement("input");
  input.type = "checkbox"; input.checked = !!checked;
  const track = el("span", "buchi-bf-switch-track");
  l.appendChild(input); l.appendChild(track);
  input.addEventListener("change", () => onChange && onChange(input.checked));
  return { el: l, input };
}

export function checkbox(label, checked, onChange) {
  const row = el("label", "buchi-bf-check");
  const input = document.createElement("input");
  input.type = "checkbox"; input.checked = !!checked;
  row.appendChild(input);
  row.appendChild(document.createTextNode(" " + label));
  input.addEventListener("change", () => onChange && onChange(input.checked));
  return { row, input };
}

// ---------- 图标（内联 SVG，统一风格） ----------
const ICONS = {
  dashboard: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  layout: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12M15 9v12"/></svg>',
  preview: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
  region: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>',
  size: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20L20 4M15 4h5v5"/></svg>',
  settings: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  history: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 3"/></svg>',
  info: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg>',
  play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>',
  undo: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/></svg>',
  redo: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 15-6.7L21 13"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  spark: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg>',
  plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/></svg>',
  merge: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 3v6c0 3 2 5 5 5s5 2 5 5v2M7 3v18"/></svg>',
  split: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M5 3v6c0 3 2 5 5 5M19 3v6c0 3-2 5-5 5"/></svg>',
};

// ---------- Toast ----------
let _toastTimer = null;
export function toast(msg, type = "info", duration = 2600) {
  const old = document.querySelector(".buchi-bf-toast");
  if (old) old.remove();
  const t = el("div", "buchi-bf-toast " + type);
  const ic = type === "success" ? "✓" : type === "error" ? "✕" : type === "warning" ? "⚠" : "ℹ";
  t.appendChild(el("span", "", ic));
  t.appendChild(el("span", "", msg));
  document.body.appendChild(t);
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.remove(), duration);
}

// ---------- Modal ----------
export function modal({ title, body, foot, onClose }) {
  const mask = el("div", "buchi-bf-modal-mask");
  const m = el("div", "buchi-bf-modal");
  const head = el("div", "buchi-bf-modal-head");
  head.appendChild(el("div", "buchi-bf-modal-title", title));
  const closeBtn = el("button", "buchi-bf-modal-close", "×");
  closeBtn.addEventListener("click", () => close());
  head.appendChild(closeBtn);
  m.appendChild(head);
  const bodyWrap = el("div", "buchi-bf-modal-body");
  if (typeof body === "string") bodyWrap.innerHTML = body;
  else if (body) bodyWrap.appendChild(body);
  m.appendChild(bodyWrap);
  if (foot) {
    const footWrap = el("div", "buchi-bf-modal-foot");
    foot.forEach((b) => footWrap.appendChild(b));
    m.appendChild(footWrap);
  }
  mask.appendChild(m);
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  document.body.appendChild(mask);
  function close() {
    mask.remove();
    onClose && onClose();
  }
  return { close, el: m };
}

// ---------- 空状态 ----------
export function emptyState(ic, title, hint) {
  const e = el("div", "buchi-bf-empty");
  if (ic) e.appendChild(el("div", "icon", ic));
  if (title) e.appendChild(el("div", "title", title));
  if (hint) e.appendChild(el("div", "hint", hint));
  return e;
}

// ---------- 演示数据标记 ----------
export function demoBadge() {
  return el("span", "buchi-bf-demo-badge", "演示数据");
}
