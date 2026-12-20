import { el, div, btn, toast } from "../ui-kit.js?v=20261212";

const FAV_STORAGE_KEY = "buchi_favorite_nodes_v1";

export function loadFavNodes() {
  try {
    const raw = localStorage.getItem(FAV_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

export function saveFavNodes(list) {
  try {
    localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(list || []));
  } catch (_) {}
}

export function isFavNode(type) {
  return loadFavNodes().some((x) => x.type === type);
}

function _captureNodeFromCanvas(node) {
  try {
    const app = window.app;
    const canvas = app?.canvas;
    const srcEl = canvas?.canvas;
    if (!srcEl || !node || !Array.isArray(node.pos) || !Array.isArray(node.size)) return "";
    const ds = canvas.ds;
    const scale = ds?.scale || 1;
    const offX = ds?.offset?.[0] || 0;
    const offY = ds?.offset?.[1] || 0;
    const dpr = window.devicePixelRatio || 1;
    const titleH = window.LiteGraph?.NODE_TITLE_HEIGHT || 30;
    const pad = 10;

    const gx = node.pos[0] - pad;
    const gy = node.pos[1] - titleH - pad;
    const gw = (node.size[0] || 200) + pad * 2;
    const gh = (node.size[1] || 100) + titleH + pad * 2;

    const sx = Math.max(0, Math.round((gx + offX) * scale * dpr));
    const sy = Math.max(0, Math.round((gy + offY) * scale * dpr));
    const sw = Math.min(srcEl.width - sx, Math.round(gw * scale * dpr));
    const sh = Math.min(srcEl.height - sy, Math.round(gh * scale * dpr));
    if (sw < 16 || sh < 16) return "";

    const maxW = 520;
    const maxH = 380;
    const ratio = Math.min(maxW / sw, maxH / sh, 1);
    const dw = Math.max(1, Math.round(sw * ratio));
    const dh = Math.max(1, Math.round(sh * ratio));

    const out = document.createElement("canvas");
    out.width = dw;
    out.height = dh;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#161922";
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, dw, dh);
    return out.toDataURL("image/webp", 0.88);
  } catch (_) {
    return "";
  }
}

function _renderNodeSchematic(nodeType, displayName) {
  try {
    const LG = window.LiteGraph;
    const tmp = LG?.createNode?.(nodeType);
    const title = String(displayName || tmp?.title || nodeType || "Node");
    const inputs = Array.isArray(tmp?.inputs) ? tmp.inputs.slice(0, 6) : [];
    const outputs = Array.isArray(tmp?.outputs) ? tmp.outputs.slice(0, 6) : [];
    const widgets = Array.isArray(tmp?.widgets) ? tmp.widgets.slice(0, 4) : [];
    const headerBg = tmp?.color || "#2a3142";
    const bodyBg = tmp?.bgcolor || "#1f2430";

    const rows = Math.max(inputs.length, outputs.length, 1);
    const w = 260;
    const h = Math.min(200, Math.max(116, 36 + rows * 18 + widgets.length * 20 + 16));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");

    ctx.fillStyle = "#141720";
    ctx.fillRect(0, 0, w, h);

    // 节点主体
    const bx = 14, by = 10, bw = w - 28, bh = h - 20;
    ctx.fillStyle = bodyBg;
    ctx.strokeStyle = "rgba(148,163,184,0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 8);
    ctx.fill();
    ctx.stroke();

    // 标题栏
    ctx.fillStyle = headerBg;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, 26, [8, 8, 0, 0]);
    ctx.fill();

    ctx.fillStyle = "#f1f5f9";
    ctx.font = "bold 12px sans-serif";
    ctx.fillText(title.length > 24 ? title.slice(0, 23) + "…" : title, bx + 10, by + 17);

    // 输入输出端口
    ctx.font = "10.5px sans-serif";
    inputs.forEach((inp, i) => {
      const py = by + 38 + i * 17;
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(bx + 6, py - 3, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText(String(inp.name || inp.type || "in").slice(0, 14), bx + 14, py);
    });
    outputs.forEach((outp, i) => {
      const py = by + 38 + i * 17;
      ctx.fillStyle = "#a78bfa";
      ctx.beginPath();
      ctx.arc(bx + bw - 6, py - 3, 3.5, 0, Math.PI * 2);
      ctx.fill();
      const txt = String(outp.name || outp.type || "out").slice(0, 14);
      ctx.fillStyle = "#cbd5e1";
      const tw = ctx.measureText(txt).width;
      ctx.fillText(txt, bx + bw - 14 - tw, py);
    });

    // 控件条
    let wy = by + 36 + rows * 17 + 4;
    widgets.forEach((wg) => {
      if (wy + 16 > by + bh - 4) return;
      ctx.fillStyle = "rgba(15,23,42,0.75)";
      ctx.beginPath();
      ctx.roundRect(bx + 10, wy, bw - 20, 15, 4);
      ctx.fill();
      ctx.fillStyle = "#94a3b8";
      ctx.font = "10px sans-serif";
      const label = `${wg.name || "param"}: ${wg.value != null ? String(wg.value).slice(0, 14) : ""}`;
      ctx.fillText(label.slice(0, 28), bx + 16, wy + 11);
      wy += 19;
    });

    return c.toDataURL("image/webp", 0.85);
  } catch (_) {
    return "";
  }
}

export function toggleFavNode(item) {
  if (!item || !item.type) return false;
  const list = loadFavNodes();
  const idx = list.findIndex((x) => x.type === item.type);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveFavNodes(list);
    return false;
  }
  const preview = item.preview || _renderNodeSchematic(item.type, item.displayName || item.title);
  list.unshift({
    type: item.type,
    displayName: item.displayName || item.title || item.type,
    category: item.category || "",
    plugin: item.plugin || "",
    note: item.note || "",
    preview,
    addedAt: Date.now(),
  });
  saveFavNodes(list);
  return true;
}

export function spawnNodeOnCanvas(nodeType, pos = null) {
  const app = window.app;
  const LG = window.LiteGraph;
  if (!app || !app.graph || !LG) {
    toast("ComfyUI 画布未就绪", "error");
    return null;
  }
  const node = LG.createNode(nodeType);
  if (!node) {
    toast(`无法创建节点：${nodeType}（可能未加载）`, "error");
    return null;
  }
  if (Array.isArray(pos) && pos.length === 2 && Number.isFinite(pos[0]) && Number.isFinite(pos[1])) {
    node.pos = [pos[0], pos[1]];
  } else if (app.canvas && app.canvas.ds) {
    const ds = app.canvas.ds;
    const rect = app.canvas.canvas?.getBoundingClientRect?.() || { width: 1200, height: 800 };
    const cx = (-ds.offset[0]) + (rect.width / 2) / (ds.scale || 1);
    const cy = (-ds.offset[1]) + (rect.height / 2) / (ds.scale || 1);
    const jitter = Math.round((Math.random() - 0.5) * 40);
    node.pos = [Math.round(cx - (node.size?.[0] || 200) / 2 + jitter), Math.round(cy - (node.size?.[1] || 100) / 2 + jitter)];
  }
  app.graph.add(node);
  try {
    app.canvas?.selectNode?.(node, false);
    app.graph.setDirtyCanvas(true, true);
  } catch (_) {}
  return node;
}

function _ensureCanvasDropHook() {
  if (window.__buchiFavNodeDropBound) return;
  const canvasEl = window.app?.canvas?.canvas;
  if (!canvasEl) return;
  window.__buchiFavNodeDropBound = true;

  canvasEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("application/x-buchi-fav-node")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  canvasEl.addEventListener("drop", (e) => {
    const raw = e.dataTransfer?.getData("application/x-buchi-fav-node");
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      const payload = JSON.parse(raw);
      if (!payload || !payload.type) return;
      let pos = null;
      if (window.app?.canvas?.convertEventToCanvasOffset) {
        pos = window.app.canvas.convertEventToCanvasOffset(e);
      }
      const n = spawnNodeOnCanvas(payload.type, pos);
      if (n) toast(`已拖入画布：${payload.displayName || payload.type}`, "success");
    } catch (err) {
      toast(`拖入节点失败：${err.message || err}`, "error");
    }
  });
}

export class NodeFavoritesView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this._query = "";
    this._addQuery = "";
  }

  mount() {
    _ensureCanvasDropHook();
    this._render();
    return this.el;
  }

  onEnter() {
    _ensureCanvasDropHook();
    this._render();
  }

  _getAllRegisteredNodes() {
    const LG = window.LiteGraph;
    const reg = LG?.registered_node_types || {};
    const out = [];
    for (const [type, ctor] of Object.entries(reg)) {
      if (!type || !ctor) continue;
      out.push({
        type,
        displayName: ctor.title || ctor.comfyClass || type,
        category: ctor.category || "",
      });
    }
    return out;
  }

  _collectSelectedFromCanvas() {
    const sel = window.app?.canvas?.selected_nodes;
    const nodes = sel ? Object.values(sel) : [];
    if (!nodes.length) {
      toast("请先在右侧画布中点击选中一个或多个节点", "info");
      return;
    }
    let added = 0;
    let updatedSnap = 0;
    const list = loadFavNodes();
    for (const n of nodes) {
      if (!n || !n.type) continue;
      const snap = _captureNodeFromCanvas(n) || _renderNodeSchematic(n.type, n.title);
      const existing = list.find((x) => x.type === n.type);
      if (existing) {
        if (snap) {
          existing.preview = snap;
          existing.displayName = n.title || existing.displayName;
          updatedSnap++;
        }
        continue;
      }
      const ctor = window.LiteGraph?.registered_node_types?.[n.type];
      list.unshift({
        type: n.type,
        displayName: n.title || ctor?.title || n.type,
        category: ctor?.category || "",
        plugin: "",
        note: "",
        preview: snap,
        addedAt: Date.now(),
      });
      added++;
    }
    saveFavNodes(list);
    if (added > 0) {
      toast(`已收藏画布中选中的 ${added} 个节点（含节点外观图）`, "success");
      this._render();
    } else if (updatedSnap > 0) {
      toast(`已刷新 ${updatedSnap} 个已收藏节点的外观截图`, "success");
      this._render();
    } else {
      toast("选中的节点已在收藏夹中", "info");
    }
  }

  _render() {
    this.el.innerHTML = "";
    const host = this.panel && this.panel.subBarRight;
    if (host) {
      host.innerHTML = "";
      host.style.cssText = "margin-left:auto;display:flex;align-items:center;gap:6px;";

      const addSelBtn = btn("buchi-bf-btn primary sm", "+ 收藏画布选中节点");
      addSelBtn.title = "把当前在 ComfyUI 画布上选中的节点一键加入收藏";
      addSelBtn.onclick = () => this._collectSelectedFromCanvas();

      const search = document.createElement("input");
      search.className = "buchi-bf-input";
      search.placeholder = "筛选已收藏节点…";
      search.value = this._query;
      search.style.cssText = "width:170px;height:28px;font-size:13px;";
      search.oninput = () => {
        this._query = search.value;
        this._renderList();
      };
      host.append(addSelBtn, search);
    }

    // 顶部快速搜索全量节点添加区
    const addBox = div("");
    addBox.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:10px 12px;margin-bottom:12px;background:rgba(15,23,42,0.55);border:1px solid rgba(255,255,255,0.08);border-radius:10px;";
    const addRow = div("");
    addRow.style.cssText = "display:flex;align-items:center;gap:8px;";
    const addInput = document.createElement("input");
    addInput.className = "buchi-bf-input";
    addInput.placeholder = "搜索本地所有已安装节点并一键收藏（输入节点名或分类）…";
    addInput.value = this._addQuery;
    addInput.style.cssText = "flex:1;height:32px;font-size:13.5px;";
    addRow.appendChild(addInput);

    const suggestWrap = div("");
    suggestWrap.style.cssText = "display:none;flex-wrap:wrap;gap:6px;max-height:160px;overflow:auto;";

    const renderSuggest = () => {
      const q = (this._addQuery || "").trim().toLowerCase();
      suggestWrap.innerHTML = "";
      if (!q) {
        suggestWrap.style.display = "none";
        return;
      }
      const all = this._getAllRegisteredNodes();
      const hits = all.filter((x) => `${x.displayName} ${x.type} ${x.category}`.toLowerCase().includes(q)).slice(0, 24);
      if (!hits.length) {
        suggestWrap.style.display = "flex";
        const empty = el("span", "", "未找到匹配的本地节点");
        empty.style.cssText = "font-size:12.5px;color:#94a3b8;";
        suggestWrap.appendChild(empty);
        return;
      }
      suggestWrap.style.display = "flex";
      for (const h of hits) {
        const faved = isFavNode(h.type);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.style.cssText = faved
          ? "display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:6px;border:1px solid rgba(251,191,36,0.55);background:rgba(251,191,36,0.14);color:#fde68a;font-size:12.5px;cursor:pointer;"
          : "display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:6px;border:1px solid rgba(255,255,255,0.12);background:rgba(30,41,59,0.75);color:#e2e8f0;font-size:12.5px;cursor:pointer;";
        chip.textContent = `${faved ? "★" : "☆"} ${h.displayName}`;
        chip.title = `${h.type}${h.category ? " · " + h.category : ""}`;
        chip.onclick = () => {
          const added = toggleFavNode(h);
          toast(added ? `已收藏：${h.displayName}` : `已取消收藏：${h.displayName}`, added ? "success" : "info");
          renderSuggest();
          this._renderList();
        };
        suggestWrap.appendChild(chip);
      }
    };
    addInput.oninput = () => {
      this._addQuery = addInput.value;
      renderSuggest();
    };
    addBox.append(addRow, suggestWrap);
    this.el.appendChild(addBox);

    this._listWrap = div("");
    this.el.appendChild(this._listWrap);
    this._renderList();
  }

  _renderList() {
    if (!this._listWrap) return;
    this._listWrap.innerHTML = "";
    const q = (this._query || "").trim().toLowerCase();
    const list = loadFavNodes().filter((x) => {
      if (!q) return true;
      return `${x.displayName} ${x.type} ${x.category} ${x.note} ${x.plugin}`.toLowerCase().includes(q);
    });

    if (!list.length) {
      const empty = div("");
      empty.style.cssText = "padding:36px 20px;text-align:center;color:#94a3b8;font-size:14px;line-height:1.8;border:1px dashed rgba(255,255,255,0.12);border-radius:10px;";
      empty.innerHTML = `还没有收藏常用节点。<br>你可以在上方搜索添加、在画布选中节点后点右上角「+ 收藏画布选中节点」，或在「插件库」展开插件详情时点 ☆ 收藏。<br><span style="font-size:12.5px;color:#64748b;">收藏后的节点支持一键放入画布，或直接拖拽到画布任意位置。</span>`;
      this._listWrap.appendChild(empty);
      return;
    }

    const grid = div("");
    grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:14px;";

    for (const item of list) {
      // 旧收藏如果没有预览图，自动补生成一张节点示意图
      if (!item.preview) {
        item.preview = _renderNodeSchematic(item.type, item.displayName);
      }

      const card = div("");
      card.draggable = true;
      card.title = "拖动到 ComfyUI 画布任意位置松手即可创建该节点";
      card.style.cssText = "display:flex;flex-direction:column;overflow:hidden;border-radius:10px;border:1px solid rgba(255,255,255,0.10);background:rgba(20,24,36,0.82);cursor:grab;transition:border-color .15s,transform .12s;";
      card.onmouseenter = () => { card.style.borderColor = "rgba(99,102,241,0.65)"; };
      card.onmouseleave = () => { card.style.borderColor = "rgba(255,255,255,0.10)"; };
      card.addEventListener("dragstart", (e) => {
        try {
          e.dataTransfer.setData("application/x-buchi-fav-node", JSON.stringify({
            type: item.type,
            displayName: item.displayName,
          }));
          e.dataTransfer.effectAllowed = "copy";
        } catch (_) {}
      });

      // 上半部分：方块节点外观预览图
      const previewBox = div("");
      previewBox.style.cssText = "position:relative;width:100%;aspect-ratio:4/3;background:#11141c;display:flex;align-items:center;justify-content:center;overflow:hidden;border-bottom:1px solid rgba(255,255,255,0.06);";
      if (item.preview) {
        const img = document.createElement("img");
        img.src = item.preview;
        img.alt = item.displayName || item.type;
        img.draggable = false;
        img.style.cssText = "width:100%;height:100%;object-fit:contain;padding:6px;box-sizing:border-box;pointer-events:none;";
        previewBox.appendChild(img);
      }
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.textContent = "★";
      rmBtn.title = "取消收藏";
      rmBtn.style.cssText = "position:absolute;top:6px;right:6px;width:24px;height:24px;padding:0;border-radius:6px;border:1px solid rgba(251,191,36,0.5);background:rgba(15,23,42,0.82);color:#fbbf24;font-size:13px;cursor:pointer;";
      rmBtn.onclick = (e) => {
        e.stopPropagation();
        toggleFavNode(item);
        this._renderList();
      };
      previewBox.appendChild(rmBtn);

      // 下半部分：标题 + 备注 + 放入画布
      const body = div("");
      body.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:11px 12px;";

      const title = el("div", "", item.displayName || item.type);
      title.style.cssText = "font-size:15px;font-weight:700;color:#f1f5f9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      title.title = `${item.displayName || item.type} (${item.type})`;

      const noteInput = document.createElement("input");
      noteInput.className = "buchi-bf-input";
      noteInput.placeholder = "用法备注…";
      noteInput.value = item.note || "";
      noteInput.style.cssText = "height:30px;font-size:13px;background:rgba(15,23,42,0.65);";
      noteInput.onblur = () => {
        const all = loadFavNodes();
        const hit = all.find((x) => x.type === item.type);
        if (hit && hit.note !== noteInput.value) {
          hit.note = noteInput.value;
          saveFavNodes(all);
        }
      };

      const actRow = div("");
      actRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;";
      const dragHint = el("span", "", "可拖入画布");
      dragHint.style.cssText = "font-size:12px;color:#64748b;";
      const putBtn = btn("buchi-bf-btn primary sm", "+ 放入画布");
      putBtn.style.cssText = "height:28px;padding:0 12px;font-size:13px;";
      putBtn.onclick = (e) => {
        e.stopPropagation();
        const n = spawnNodeOnCanvas(item.type);
        if (n) toast(`已添加到画布：${item.displayName || item.type}`, "success");
      };
      actRow.append(dragHint, putBtn);

      body.append(title, noteInput, actRow);
      card.append(previewBox, body);
      grid.appendChild(card);
    }

    this._listWrap.appendChild(grid);
  }
}
