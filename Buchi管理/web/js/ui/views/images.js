// views/images.js —— 图片管理模块（4 视图：图库浏览 / 多图对比 / 参数反查 / 筛选与归档）
import { el, div, btn, toast } from "../ui-kit.js";

const SAMPLE_IMAGES = [
  { id: "i1", group: "今天", time: "2026-12-10 13:24:18", wf: "文生-Krea2-双采极清", name: "ComfyUI_00412.png", res: "768×1368", model: "IntoRealismV6", loras: ["krea2-Cc-MJ-影视柔光", "Krea-2-Turbo_Style"], steps: "10", cfg: "1.0", sampler: "euler / simple", seed: "5902760055", tag: "精选", prompt: "East Asian woman, soft cinematic lighting, translucent lotus petals, shallow depth of field", negPrompt: "blurry, lowres", grad: "linear-gradient(135deg,#3a2d4f,#1d2233)" },
  { id: "i2", group: "今天", time: "2026-12-10 11:08:42", wf: "文生-Krea2-双采极清", name: "ComfyUI_00411.png", res: "768×1368", model: "IntoRealismV6", loras: ["krea2-Cc-MJ-影视柔光"], steps: "10", cfg: "1.0", sampler: "euler / simple", seed: "5902760054", tag: "待选", prompt: "East Asian woman, amber resin, studio rim light, warm golden hour glow", negPrompt: "watermark", grad: "linear-gradient(135deg,#4a3324,#1d1e26)" },
  { id: "i3", group: "昨天", time: "2026-12-09 19:45:03", wf: "功能-Qwen-换装", name: "ComfyUI_00408.png", res: "1024×1024", model: "Qwen-Image-Edit-v2", loras: ["Qwen-Edit-Cloth"], steps: "16", cfg: "2.5", sampler: "dpmpp_2m / karras", seed: "1849203112", tag: "精选", prompt: "Minimalist architectural glass curtain, soft daylight, fashion editorial", negPrompt: "text", grad: "linear-gradient(135deg,#1f3b44,#161b24)" },
  { id: "i4", group: "昨天", time: "2026-12-09 15:12:55", wf: "director_单采", name: "ComfyUI_00401.png", res: "768×1368", model: "FLUX.1-dev-fp8", loras: ["breast胸腔", "Krea-2-Turbo_Style"], steps: "20", cfg: "1.0", sampler: "euler / beta", seed: "992014421", tag: "废片", prompt: "Portrait in rainy street, neon reflections, 85mm lens", negPrompt: "deformed", grad: "linear-gradient(135deg,#2c2c38,#181920)" },
];

// 模块级共享图片缓存与并发请求合并：避免 5 个子视图重复请求 & 每次重开面板闪“正在扫描...”
let _SHARED_IMAGES_CACHE = null;
let _SHARED_IMAGES_INFLIGHT = null;

export class ImagesView {
  constructor(panel, subId) {
    this.panel = panel;
    this.subId = subId;
    this.el = div("buchi-bf-view");
    this._selectedId = "i1";
    const saved = (() => {
      try { return JSON.parse(localStorage.getItem("buchi_mgr_images_prefs_v1") || "{}"); } catch { return {}; }
    })();
    this._timeUnit = saved.timeUnit || "all";
    this._mediaFilter = saved.mediaFilter || ""; // "" = 全部, "image" = 仅图片, "video" = 仅视频
    this._timeVal = saved.timeVal !== undefined ? saved.timeVal : 1;
    this._pillMode = "最新优先";
    this._filters = Array.isArray(saved.filters) && saved.filters.length === 4 ? saved.filters : [
      { dim: "wf", val: "" },
      { dim: "model", val: "" },
      { dim: "lora", val: "" },
      { dim: "prompt", val: "" },
    ];
    this._compareMode = "slider";
    this._groupMode = false;
    this._folderPath = [];
    this._classifyDims = Array.isArray(saved.classifyDims) && saved.classifyDims.length === 4 ? saved.classifyDims : ["wf", "model", "lora", "none"];
    this._xyX = saved.xyX || "model";
    this._xyY = saved.xyY || "lora";
    this._xyXVal = saved.xyXVal || "";
    this._xyYVal = saved.xyYVal || "";
    this._images = Array.isArray(_SHARED_IMAGES_CACHE) ? _SHARED_IMAGES_CACHE.slice() : [];
    this._loading = !Array.isArray(_SHARED_IMAGES_CACHE);
    this._openedId = null;      // 当前右栏已打开的图片 id
    this._openedKind = null;    // "single" | "compare"
    this._viewMode = saved.viewMode || localStorage.getItem("buchi_mgr_images_view") || "card";
    this._sourceFilter = "all"; // "all" | "unsaved" | "saved"
    this._multiSelect = false;
    this._selectedIds = new Set();
    this._bindDropSave();
    this._render();
    this._loadImages();
    this._bindAutoRefresh();
  }

  _bindAutoRefresh() {
    if (this._autoRefreshBound) return;
    this._autoRefreshBound = true;
    let timer = null;
    window.addEventListener("buchi:execution-finished", () => {
      if (!this.el || !this.el.isConnected) return;
      clearTimeout(timer);
      timer = setTimeout(() => { this._loadImages(); }, 350);
    });
    window.addEventListener("buchi:image-meta-updated", (ev) => {
      const { id, filename, elapsed } = ev?.detail || {};
      if (!id && !filename) return;
      const list = this.state?.allImages;
      if (Array.isArray(list)) {
        const hit = list.find((it) => it && (it.id === id || it.name === filename));
        if (hit) {
          hit.elapsed = elapsed;
          if (this.el && this.el.isConnected && typeof this._render === "function") this._render();
        }
      }
    });
    window.addEventListener("keydown", (ev) => {
      if (!this.el || !this.el.isConnected) return;
      if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return;
      if (String(ev.key || "").toLowerCase() !== "c") return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;
      const selTxt = String(window.getSelection?.()?.toString() || "").trim();
      if (selTxt) return;
      const picked = this._images.filter((im) => this._selectedIds.has(im.id));
      const targets = picked.length
        ? picked
        : (this._openedKind === "single" && this._openedId ? this._images.filter((im) => im.id === this._openedId) : []);
      if (!targets.length) return;
      ev.preventDefault();
      this._copyImagesToClipboard(targets);
    });
  }

  _bindDropSave() {
    let dropMask = null;
    const showMask = (show) => {
      if (show) {
        if (!dropMask) {
          dropMask = document.createElement("div");
          dropMask.style.cssText = "position:fixed;top:22px;left:58px;width:50vw;min-width:520px;max-width:960px;height:calc(100vh - 22px);z-index:1210;background:rgba(76,110,245,0.18);backdrop-filter:blur(2px);border:3px dashed #6c8eff;display:flex;align-items:center;justify-content:center;pointer-events:none;";
          dropMask.innerHTML = `<div style="background:#13161f;border:1px solid #6c8eff;border-radius:12px;padding:18px 28px;font-size:16px;font-weight:600;color:#fff;box-shadow:0 8px 28px rgba(0,0,0,0.5);">📥 松手保存到 output 并添加到图片管理</div>`;
        }
        if (!dropMask.parentNode) document.body.appendChild(dropMask);
      } else if (dropMask && dropMask.parentNode) {
        dropMask.remove();
      }
    };

    this.el.addEventListener("dragover", (e) => {
      e.preventDefault();
      showMask(true);
    });
    this.el.addEventListener("dragleave", (e) => {
      if (!this.el.contains(e.relatedTarget)) showMask(false);
    });
    this.el.addEventListener("drop", async (e) => {
      e.preventDefault();
      showMask(false);
      const wf = window.app?.graph?.serialize ? window.app.graph.serialize() : null;
      const payloads = [];

      const buchiRaw = e.dataTransfer?.getData("application/x-txt-buchi-cards") || "";
      if (buchiRaw) {
        try {
          const parsed = JSON.parse(buchiRaw);
          if (parsed && Array.isArray(parsed.items)) {
            parsed.items.forEach(it => {
              if (it && it.path) payloads.push({ path: it.path, filename: it.name || "", workflow: wf });
            });
          }
        } catch {}
      }

      if (!payloads.length) {
        const uriList = e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain") || "";
        const urls = uriList.split(/\r?\n/).map(s => s.trim()).filter(s => s && s.includes("/view"));
        if (!urls.length) {
          const html = e.dataTransfer?.getData("text/html") || "";
          const matches = [...html.matchAll(/src=["']([^"']+)["']/gi)].map(m => m[1]).filter(s => s.includes("/view"));
          urls.push(...matches);
        }
        for (const src of urls) {
          try {
            const u = new URL(src, window.location.origin);
            const filename = u.searchParams.get("filename");
            const subfolder = u.searchParams.get("subfolder") || "";
            const type = u.searchParams.get("type") || "temp";
            if (filename) payloads.push({ filename, subfolder, type, workflow: wf });
          } catch {}
        }
      }
      if (!payloads.length) return;

      let okCnt = 0;
      for (const body of payloads) {
        try {
          const resp = await fetch("/buchi_mgr/images/save_to_output", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await resp.json();
          if (data && data.ok) okCnt++;
        } catch {}
      }
      if (okCnt > 0) {
        toast(`已保存 ${okCnt} 张图片到 output 并入库`, "success");
        this._loadImages();
      } else {
        toast("拖拽保存失败", "error");
      }
    });
  }

  async _loadImages(force = false) {
    const hasCache = Array.isArray(_SHARED_IMAGES_CACHE) && _SHARED_IMAGES_CACHE.length > 0;
    if (!hasCache) this._loading = true;
    try {
      if (!_SHARED_IMAGES_INFLIGHT || force) {
        _SHARED_IMAGES_INFLIGHT = fetch("/buchi_mgr/images/list?limit=0")
          .then(async (resp) => {
            if (!resp.ok) return null;
            const data = await resp.json();
            if (data && data.ok && Array.isArray(data.images)) {
              _SHARED_IMAGES_CACHE = data.images;
              return data.images;
            }
            return null;
          })
          .catch((e) => {
            console.warn("[Buchi管理] 加载 output 图片失败:", e);
            return null;
          })
          .finally(() => {
            _SHARED_IMAGES_INFLIGHT = null;
          });
      }
      const imgs = await _SHARED_IMAGES_INFLIGHT;
      if (Array.isArray(imgs)) {
        this._images = imgs.slice();
        if (!this._selectedId && this._images.length) this._selectedId = this._images[0].id;
      }
    } finally {
      this._loading = false;
      this._render();
    }
  }

  async _saveMeta(imgId, patch) {
    try {
      const resp = await fetch("/buchi_mgr/images/meta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: imgId, ...patch }),
      });
      if (resp.ok) {
        toast("已保存", "success");
      }
    } catch (e) {
      toast("保存失败", "error");
    }
  }

  _modelSeries(name) {
    const s = String(name || "").toLowerCase();
    if (!s || s === "未解析") return "未解析";
    if (s.includes("krea2") || s.includes("krea-2") || s.includes("krea_2")) return "Krea2";
    if (s.includes("qwen") && s.includes("2.1")) return "千问 2.1";
    if (s.includes("qwen")) return "Qwen";
    if (s.includes("moss")) return "MOSS";
    if (s.includes("flux")) return "FLUX";
    if (s.includes("sdxl")) return "SDXL";
    return "其他";
  }

  _isAssetImg(img) {
    if (!img || img.unsaved) return false;
    const rp = String(img.rel_path || img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : "")).replace(/\\/g, "/");
    return rp.startsWith("Buchi个人资产库/");
  }

  _matchOneFilter(img, f) {
    if (!f || f.dim === "none") return true;
    if (f.dim === "asset") return this._isAssetImg(img);
    if (f.dim === "non_asset") return !this._isAssetImg(img);
    const q = String(f.val || "").trim().toLowerCase();
    if (!q || q === "无") return true;
    if (f.dim === "wf") return String(img.wf || "").toLowerCase().includes(q);
    if (f.dim === "series") return this._modelSeries(img.model).toLowerCase().includes(q);
    if (f.dim === "model") return String(img.model || "").toLowerCase().includes(q);
    if (f.dim === "lora") return (img.loras || []).some(l => String(l).toLowerCase().includes(q));
    if (f.dim === "prompt") {
      const hay = `${img.prompt || ""} ${img.negPrompt || ""}`.toLowerCase();
      return q.split(/\s+/).filter(Boolean).every(kw => hay.includes(kw));
    }
    return true;
  }

  _getFilteredImages(uptoLevel = 4) {
    let list = this._images.slice();
    for (let i = 0; i < uptoLevel; i++) {
      list = list.filter(img => this._matchOneFilter(img, this._filters[i]));
    }
    return list;
  }

  _getCandidateOptions(levelIdx, dim) {
    const base = this._getFilteredImages(levelIdx);
    const set = new Set();
    for (const img of base) {
      if (dim === "wf" && img.wf) set.add(img.wf);
      else if (dim === "series") set.add(this._modelSeries(img.model));
      else if (dim === "model" && img.model) set.add(img.model);
      else if (dim === "lora") (img.loras || []).forEach(l => l && set.add(l));
    }
    return Array.from(set);
  }

  // 懒加载本地目录映射（工作流 / 模型 / LoRA），用于把候选项按本地文件夹层级归类排序
  async _ensureDirMap(dim) {
    if (!this._dirMaps) this._dirMaps = {};
    if (this._dirMaps[dim]) return this._dirMaps[dim];
    const map = new Map();
    const put = (key, dir) => {
      if (!key) return;
      const k = String(key).toLowerCase();
      if (!map.has(k)) map.set(k, dir || "");
    };
    try {
      if (dim === "wf") {
        const resp = await fetch("/buchi_mgr/workflows/list");
        const data = await resp.json();
        const items = data.workflows || data.items || [];
        for (const it of items) {
          const rel = String(it.rel || it.path || it.name || "").replace(/\\/g, "/");
          const dir = it.dir !== undefined ? String(it.dir || "").replace(/\\/g, "/") : rel.split("/").slice(0, -1).join("/");
          const base = rel.split("/").pop() || "";
          const stem = it.stem || base.replace(/\.[^.]+$/, "");
          put(rel, dir); put(base, dir); put(stem, dir); put(it.name, dir);
        }
      } else if (dim === "model") {
        const resp = await fetch("/buchi_mgr/models/list");
        const data = await resp.json();
        for (const it of (data.models || [])) {
          const rel = String(it.rel || "").replace(/\\/g, "/");
          const parts = rel.split("/");
          const dir = parts.slice(0, -1).join("/").replace(/^diffusion_models\/?/, "");
          const base = parts.pop() || "";
          const stem = it.stem || base.replace(/\.[^.]+$/, "");
          put(rel, dir); put(base, dir); put(stem, dir); put(it.name, dir);
        }
      } else if (dim === "lora") {
        const resp = await fetch("/buchi_mgr/loras/list");
        const data = await resp.json();
        for (const it of (data.loras || [])) {
          const rel = String(it.id || it.rel || "").replace(/\\/g, "/");
          const dir = rel.split("/").slice(0, -1).join("/");
          const base = rel.split("/").pop() || "";
          const stem = it.stem || base.replace(/\.[^.]+$/, "");
          put(rel, dir); put(base, dir); put(stem, dir); put(it.name, dir);
        }
      }
    } catch {}
    this._dirMaps[dim] = map;
    return map;
  }

  _closeFilterPopup() {
    if (this._filterPopupCleanup) {
      this._filterPopupCleanup();
      this._filterPopupCleanup = null;
    }
    const old = document.getElementById("buchi-img-filter-popup");
    if (old) old.remove();
  }

  async _openFolderFilterPopup(anchorEl, dim, candidates, currentVal, searchKw, onPick) {
    this._closeFilterPopup();
    const dirMap = await this._ensureDirMap(dim);

    // 为每个候选项解析其本地文件夹路径与显示名
    const entries = candidates.map((raw) => {
      const norm = String(raw || "").replace(/\\/g, "/");
      const slash = norm.lastIndexOf("/");
      let dir = "";
      let label = norm;
      if (slash >= 0) {
        dir = norm.slice(0, slash).replace(/^diffusion_models\/?/, "");
        label = norm.slice(slash + 1);
      } else {
        const base = norm;
        const stem = base.replace(/\.[^.]+$/, "");
        dir = dirMap.get(base.toLowerCase()) || dirMap.get(stem.toLowerCase()) || "";
      }
      return { raw, dir, label };
    });

    const pop = document.createElement("div");
    pop.id = "buchi-img-filter-popup";
    const rect = anchorEl.getBoundingClientRect();
    const popW = Math.max(rect.width, 300);
    const left = Math.min(rect.left, window.innerWidth - popW - 12);
    const top = Math.min(rect.bottom + 4, window.innerHeight - 360);
    pop.style.cssText = `position:fixed;left:${Math.max(8, left)}px;top:${Math.max(8, top)}px;width:${popW}px;max-height:360px;z-index:2600;background:#161a24;border:1px solid rgba(255,255,255,0.16);border-radius:10px;box-shadow:0 14px 36px rgba(0,0,0,0.72);display:flex;flex-direction:column;overflow:hidden;color:#e5e7eb;font-size:13px;`;

    let curDir = "";
    const renderBody = (kw) => {
      pop.innerHTML = "";
      const q = String(kw || "").trim().toLowerCase();

      // 顶部栏：快捷项 + 面包屑
      const hdr = document.createElement("div");
      hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;border-bottom:1px solid rgba(255,255,255,0.08);background:#1b202c;flex-shrink:0;";

      const leftBar = document.createElement("div");
      leftBar.style.cssText = "display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;";
      if (!q && curDir) {
        const backBtn = document.createElement("button");
        backBtn.type = "button";
        backBtn.textContent = "← 上一级";
        backBtn.style.cssText = "height:22px;padding:0 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.16);background:#232938;color:#e5e7eb;font-size:12px;cursor:pointer;flex-shrink:0;";
        backBtn.onclick = (e) => {
          e.stopPropagation();
          const parts = curDir.split("/").filter(Boolean);
          parts.pop();
          curDir = parts.join("/");
          renderBody("");
        };
        const pathTxt = document.createElement("span");
        pathTxt.textContent = `📁 ${curDir}`;
        pathTxt.title = curDir;
        pathTxt.style.cssText = "font-size:12px;color:#93c5fd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        leftBar.append(backBtn, pathTxt);
      } else {
        const titleTxt = document.createElement("span");
        titleTxt.textContent = q ? `搜索：${kw}` : "📁 根目录（按本地文件夹）";
        titleTxt.style.cssText = "font-size:12px;color:#94a3b8;";
        leftBar.appendChild(titleTxt);
      }

      const rightBar = document.createElement("div");
      rightBar.style.cssText = "display:flex;align-items:center;gap:4px;flex-shrink:0;";
      const mkQuick = (text, val) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.style.cssText = "height:22px;padding:0 8px;border-radius:5px;border:1px solid rgba(255,255,255,0.14);background:#232938;color:#cbd5e1;font-size:11.5px;cursor:pointer;";
        b.onclick = (e) => { e.stopPropagation(); this._closeFilterPopup(); onPick(val); };
        return b;
      };
      rightBar.append(mkQuick("全部", ""), mkQuick("无", "无"));
      hdr.append(leftBar, rightBar);
      pop.appendChild(hdr);

      const listEl = document.createElement("div");
      listEl.style.cssText = "overflow-y:auto;padding:4px;display:flex;flex-direction:column;gap:2px;";

      const mkRow = (icon, mainText, subText, active, onClick) => {
        const row = document.createElement("div");
        row.style.cssText = `display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer;${active ? "background:rgba(91,140,255,0.22);color:#fff;" : "color:#e5e7eb;"}`;
        row.onmouseenter = () => { if (!active) row.style.background = "rgba(255,255,255,0.07)"; };
        row.onmouseleave = () => { if (!active) row.style.background = "transparent"; };
        row.innerHTML = `
          <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
            <span style="flex-shrink:0;">${icon}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${String(mainText).replace(/"/g, "&quot;")}">${mainText}</span>
          </div>
          ${subText ? `<span style="font-size:11.5px;color:#94a3b8;flex-shrink:0;">${subText}</span>` : ""}
        `;
        row.onclick = (e) => { e.stopPropagation(); onClick(); };
        return row;
      };

      if (q) {
        const matched = entries
          .filter(it => it.raw.toLowerCase().includes(q) || it.label.toLowerCase().includes(q) || it.dir.toLowerCase().includes(q))
          .sort((a, b) => a.dir.localeCompare(b.dir) || a.label.localeCompare(b.label));
        if (!matched.length) {
          listEl.innerHTML = `<div style="padding:14px;text-align:center;color:#64748b;font-size:12px;">无匹配项</div>`;
        } else {
          matched.forEach(it => {
            listEl.appendChild(mkRow("📄", it.label, it.dir ? `📁 ${it.dir}` : "", it.raw === currentVal, () => {
              this._closeFilterPopup();
              onPick(it.raw);
            }));
          });
        }
      } else {
        const prefix = curDir ? `${curDir}/` : "";
        const subFolders = new Map();
        const files = [];
        for (const it of entries) {
          const d = it.dir || "";
          if (curDir) {
            if (d === curDir) {
              files.push(it);
            } else if (d.startsWith(prefix)) {
              const rest = d.slice(prefix.length);
              const seg = rest.split("/")[0];
              subFolders.set(seg, (subFolders.get(seg) || 0) + 1);
            }
          } else {
            if (!d) {
              files.push(it);
            } else {
              const seg = d.split("/")[0];
              subFolders.set(seg, (subFolders.get(seg) || 0) + 1);
            }
          }
        }
        const sortedFolders = Array.from(subFolders.entries()).sort((a, b) => a[0].localeCompare(b[0]));
        const sortedFiles = files.sort((a, b) => a.label.localeCompare(b.label));

        sortedFolders.forEach(([name, count]) => {
          listEl.appendChild(mkRow("📁", name, `${count} 项 ›`, false, () => {
            curDir = prefix + name;
            renderBody("");
          }));
        });
        sortedFiles.forEach((it) => {
          listEl.appendChild(mkRow("📄", it.label, "", it.raw === currentVal, () => {
            this._closeFilterPopup();
            onPick(it.raw);
          }));
        });
        if (!sortedFolders.length && !sortedFiles.length) {
          listEl.innerHTML = `<div style="padding:14px;text-align:center;color:#64748b;font-size:12px;">暂无可选项</div>`;
        }
      }
      pop.appendChild(listEl);
    };

    pop._updateFilter = (kw) => renderBody(kw);
    renderBody(searchKw);
    document.body.appendChild(pop);

    const onDocDown = (e) => {
      if (!pop.contains(e.target) && !anchorEl.contains(e.target)) this._closeFilterPopup();
    };
    const onKey = (e) => { if (e.key === "Escape") this._closeFilterPopup(); };
    setTimeout(() => {
      document.addEventListener("mousedown", onDocDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    this._filterPopupCleanup = () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }

  onEnter() { if (!this._images?.length || !this.el.childElementCount) this._render(); }

  onLeave() {
    this._closeImgDrawer();
    const ids = this._compareIds();
    if (ids.length) ids.length = 0;
    this._syncImgCardSel();
  }

  _render() {
    try {
      localStorage.setItem("buchi_mgr_images_prefs_v1", JSON.stringify({
        timeUnit: this._timeUnit,
        timeVal: this._timeVal,
        filters: this._filters,
        classifyDims: this._classifyDims,
        xyX: this._xyX,
        xyY: this._xyY,
        xyXVal: this._xyXVal,
        xyYVal: this._xyYVal,
        viewMode: this._viewMode,
      }));
    } catch {}
    if (!document.getElementById("buchi-bf-right-img-drawer")) {
      this._openedId = null;
      this._openedKind = null;
    }
    this._closeFilterPopup();
    this.el.innerHTML = "";
    if (this.subId === "images_gallery") { this._groupMode = false; this._renderGallery(); }
    else if (this.subId === "images_classify") { this._renderClassify(); }
    else if (this.subId === "images_compare") this._renderCompare();
    else if (this.subId === "images_assets") this._renderAssets();
    else if (this.subId === "images_detail") this._renderDetail();
    else this._renderArchive();
    this._syncViewMode();
  }

  _syncViewMode() {
    if (!this.el) return;
    this.el.querySelectorAll(".buchi-bf-mgr-grid").forEach((g) => {
      g.classList.toggle("is-list", this._viewMode === "list");
    });
  }

  _shortTime(t) {
    const m = String(t || "").match(/^\d{4}-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
    return m ? `${m[1]}/${m[2]} ${m[3]}` : (t || "-");
  }

  async _saveTempImage(img, { silent = false, reload = true } = {}) {
    if (!img || !img.unsaved) return true;
    try {
      const wfObj = (window.app && window.app.graph && typeof window.app.graph.serialize === "function")
        ? window.app.graph.serialize() : null;
      const resp = await fetch("/buchi_mgr/images/save_to_output", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: img.name,
          subfolder: img.subfolder || "",
          type: img.sourceType || "temp",
          workflow: wfObj,
        }),
      });
      const data = await resp.json();
      if (!data || !data.ok) throw new Error(data?.error || "保存失败");
      img.unsaved = false;
      this._selectedIds.delete(img.id);
      if (!silent) toast(`已保存到本地：${data.filename || img.name}`, "success");
      if (reload) await this._loadImages();
      return true;
    } catch (err) {
      if (!silent) toast(`保存失败：${err.message || err}`, "error");
      return false;
    }
  }

  async _saveSelectedTempImages(btnEl) {
    const targets = this._images.filter((im) => im.unsaved && this._selectedIds.has(im.id));
    if (!targets.length) {
      toast("请先勾选至少 1 张未保存的图片", "info");
      return;
    }
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = `保存中 0/${targets.length}…`;
    }
    let okCount = 0;
    for (let i = 0; i < targets.length; i++) {
      const ok = await this._saveTempImage(targets[i], { silent: true, reload: false });
      if (ok) okCount++;
      if (btnEl) btnEl.textContent = `保存中 ${i + 1}/${targets.length}…`;
    }
    this._multiSelect = false;
    this._selectedIds.clear();
    toast(`批量保存完成：成功 ${okCount}/${targets.length} 张`, okCount === targets.length ? "success" : "warn");
    await this._loadImages();
  }

  async _downloadSelectedImages(finalImages, btnEl) {
    const pool = Array.isArray(finalImages) && finalImages.length ? finalImages : this._images;
    const targets = pool.filter((im) => this._selectedIds.has(im.id));
    if (!targets.length) {
      toast("请先勾选至少 1 张图片", "info");
      return;
    }
    const oldText = btnEl ? btnEl.textContent : "";
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = targets.length > 1 ? `打包下载中 (${targets.length})…` : "下载中…";
    }
    try {
      // 多张优先走后端打包 zip，避免浏览器拦截多文件下载
      if (targets.length > 1) {
        const items = targets.map((im) => ({
          rel_path: im.rel_path || im.name || "",
          name: im.name || "",
          unsaved: !!im.unsaved,
          tempType: im.tempType || "temp",
          tempSubfolder: im.tempSubfolder || "",
        }));
        try {
          const resp = await fetch("/buchi_mgr/images/export_zip", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items }),
          });
          if (resp.ok) {
            const blob = await resp.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
            a.download = `Buchi_Images_${ts}_${targets.length}p.zip`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            toast(`已打包下载 ${targets.length} 张图片`, "success");
            return;
          }
        } catch (_) {}
      }
      // 单张或后端未重启时降级为逐张下载
      let okCnt = 0;
      for (let i = 0; i < targets.length; i++) {
        const im = targets[i];
        let url = im.fullUrl || "";
        if (!url) {
          const rp = String(im.rel_path || im.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
          const parts = rp.split("/");
          const fname = parts.pop() || im.name || "";
          const subf = parts.join("/");
          const type = im.unsaved ? (im.tempType || "temp") : "output";
          const q = [`filename=${encodeURIComponent(fname)}`, `type=${encodeURIComponent(type)}`];
          if (subf) q.push(`subfolder=${encodeURIComponent(subf)}`);
          url = `/view?${q.join("&")}`;
        }
        const a = document.createElement("a");
        a.href = url;
        a.download = im.name || `image_${i + 1}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        okCnt++;
        if (targets.length > 1) await new Promise((r) => setTimeout(r, 220));
      }
      toast(`已触发下载 ${okCnt} 张图片`, "success");
    } catch (e) {
      toast(`下载失败：${e?.message || e}`, "error");
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = oldText;
      }
    }
  }

  _cardHtml(img) {
    const badgeCss = "font-size:11px;padding:1px 5px;border-radius:4px;background:rgba(15,23,42,0.82);color:#e2e8f0;border:1px solid rgba(255,255,255,0.18);pointer-events:none;white-space:nowrap;line-height:1.4;";
    const isChecked = this._selectedIds.has(img.id);
    const isVideo = this._isVideo(img);
    const videoBadge = isVideo
      ? `<span style="position:absolute;z-index:4;top:0;left:0;right:0;height:2px;background:#22d3ee;box-shadow:0 0 8px rgba(34,211,238,0.65);pointer-events:none;"></span><span style="position:absolute;z-index:3;left:50%;top:50%;transform:translate(-50%,-50%);width:40px;height:40px;border-radius:50%;background:rgba(15,23,42,0.62);border:1.5px solid rgba(34,211,238,0.85);color:#fff;font-size:16px;display:flex;align-items:center;justify-content:center;padding-left:3px;box-shadow:0 4px 14px rgba(0,0,0,0.45);backdrop-filter:blur(2px);pointer-events:none;">▶</span>`
      : "";
    const ratioCss = "3 / 4";
    const thumbUrl = (() => {
      const u = String(img.url || "");
      if (!u || isVideo) return u;
      if (u.startsWith("/view?")) return `/buchi_mgr/images/thumb?${u.slice(6)}&w=360`;
      return u;
    })();
    const mediaHtml = img.url
      ? (isVideo
          ? `<video src="${img.url}#t=0.1" muted loop playsinline preload="metadata" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#0b0d14;"></video>`
          : `<img data-lazy-src="${thumbUrl}" data-orig-src="${img.url}" onerror="if(this.dataset.origSrc&&this.src!==this.dataset.origSrc){this.src=this.dataset.origSrc;}" decoding="async" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#0b0d14;" />`)
      : "";
    const elapsedInt = (img.elapsed !== "" && img.elapsed !== null && img.elapsed !== undefined && !Number.isNaN(Number(img.elapsed)))
      ? `${Math.round(Number(img.elapsed))}s`
      : "";
    const compactSize = (() => {
      const s = String(img.fileSize || "").trim();
      if (!s) return "";
      const m = s.match(/^([0-9.]+)\s*(KB|MB|GB|K|M|G|B)$/i);
      if (!m) return s;
      const val = parseFloat(m[1]);
      const unit = m[2].toUpperCase().replace(/^([KMG])B$/, "$1");
      if (!Number.isFinite(val)) return s;
      if (unit === "K") {
        const mb = val / 1024;
        return mb >= 0.1 ? `${mb.toFixed(1)}M` : `${Math.max(0.01, mb).toFixed(2)}M`;
      }
      if (unit === "M" || unit === "G") {
        return val >= 10 ? `${Math.round(val)}${unit}` : `${val.toFixed(1).replace(/\.0$/, "")}${unit}`;
      }
      return `${Math.round(val)}${unit}`;
    })();
    const modelLabel = (() => {
      const s = (this._dimKeys && this._dimKeys(img, "series")?.[0]) || "";
      if (s && s !== "未分类" && s !== "未知") return s;
      return img.model || img.wf || img.name;
    })();
    const resStr = (img.res && img.res !== "-") ? String(img.res) : "";
    return `
      <div class="buchi-bf-mgr-cover tall" style="background:#0b0d14;position:relative;overflow:hidden;height:auto;aspect-ratio:${ratioCss};">
        ${mediaHtml}
        <div class="buchi-img-tl-bar" style="position:absolute;z-index:5;top:6px;left:6px;display:flex;align-items:center;gap:4px;">
          <button type="button" class="buchi-img-chk" title="点击选择（按住 Shift 可连选，Ctrl+C 复制图片）" style="width:18px;height:18px;padding:0;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;cursor:pointer;background:${isChecked ? "#6366f1" : "rgba(15,23,42,0.55)"};color:#fff;border:1.5px solid ${isChecked ? "#a5b4fc" : "rgba(255,255,255,0.65)"};backdrop-filter:blur(2px);flex:0 0 auto;">${isChecked ? "✓" : ""}</button>
          ${elapsedInt ? `<span style="${badgeCss}">${elapsedInt}</span>` : ""}
          ${compactSize ? `<span style="${badgeCss}">${compactSize}</span>` : ""}
        </div>
        ${videoBadge}
        <div class="buchi-img-bl-bar" style="position:absolute;z-index:5;bottom:6px;left:6px;display:flex;align-items:center;gap:3px;flex-wrap:wrap;">
          <button type="button" class="buchi-img-copy-all" title="复制完整配方（大模型 + LoRA含权重/触发词 + 提示词），可直接粘贴到智能路由节点" style="font-size:10.5px;padding:1px 4px;border-radius:4px;background:rgba(15,23,42,0.88);color:#34d399;border:1px solid rgba(52,211,153,0.7);cursor:pointer;font-weight:700;line-height:1.4;">全复制</button>
          <button type="button" class="buchi-img-copy-prompt" title="复制生成图片的正向提示词" style="font-size:10.5px;padding:1px 4px;border-radius:4px;background:rgba(15,23,42,0.86);color:#93c5fd;border:1px solid rgba(96,165,250,0.65);cursor:pointer;font-weight:600;line-height:1.4;">提示词</button>
          <button type="button" class="buchi-img-copy-style" title="提取并复制风格提示词（去除具体人物和物体）" style="font-size:10.5px;padding:1px 4px;border-radius:4px;background:rgba(15,23,42,0.86);color:#f9a8d4;border:1px solid rgba(244,114,182,0.65);cursor:pointer;font-weight:600;line-height:1.4;">风格词</button>
          <button type="button" class="buchi-img-copy-lora" title="复制该图 LoRA 组合、权重与触发词，可一键粘贴到 LoRA 智能加载节点" style="font-size:10.5px;padding:1px 4px;border-radius:4px;background:rgba(15,23,42,0.86);color:#c4b5fd;border:1px solid rgba(167,139,250,0.65);cursor:pointer;font-weight:600;line-height:1.4;">LoRA</button>
        </div>
        ${!img.unsaved ? `<span title="已保存在本地 ComfyUI output 目录" style="position:absolute;z-index:5;bottom:6px;right:6px;height:20px;line-height:17px;padding:0 5px;border-radius:5px;border:1.5px solid #facc15;background:rgba(15,23,42,0.88);color:#fde047;font-size:11px;font-weight:700;white-space:nowrap;pointer-events:none;box-sizing:border-box;box-shadow:0 2px 6px rgba(0,0,0,0.45);">本地</span>` : ""}
      </div>
      <div class="buchi-bf-mgr-body" style="padding:5px 7px;display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:5px;">
        <div class="buchi-bf-mgr-name" title="${[this._dimKeys?.(img, "series")?.[0], img.model, img.wf].filter(Boolean).join(" · ")}" style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">${modelLabel}</div>
        ${resStr ? `<div style="font-size:12px;font-weight:600;color:#cbd5e1;white-space:nowrap;flex:0 0 auto;">${resStr}</div>` : ""}
        <div style="font-size:11px;color:#94a3b8;white-space:nowrap;flex:0 0 auto;">${this._shortTime(img.time)}</div>
      </div>
    `;
  }

  // —— 卡片：点一下打开右栏大图，再点同一张关闭；多选模式下点一下切换勾选 ——
  _imageCard(img) {
    const card = div("buchi-bf-mgr-card");
    card.dataset.imgId = img.id;
    card.draggable = true;
    card.title = "点击查看大图；可直接拖动到画布「图片批量管理」节点";
    card.addEventListener("dragstart", (e) => {
      try {
        const makeInfo = (it) => {
          const rp = String(it.rel_path || it.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
          const parts = rp.split("/");
          const fname = parts.pop() || it.name || "";
          const subf = parts.join("/");
          const type = it.unsaved ? (it.tempType || "temp") : "output";
          const q = [`filename=${encodeURIComponent(fname)}`, `type=${encodeURIComponent(type)}`];
          if (subf) q.push(`subfolder=${encodeURIComponent(subf)}`);
          const viewUrl = it.unsaved && it.fullUrl ? it.fullUrl : `${window.location.origin}/view?${q.join("&")}`;
          return {
            filename: fname,
            subfolder: subf,
            type,
            preview_url: viewUrl,
            display_name: fname,
          };
        };
        let dragList = [img];
        if (this._multiSelect && this._selectedIds.has(img.id) && this._selectedIds.size > 1) {
          const all = Array.isArray(this._items) ? this._items : [];
          const picked = all.filter((x) => this._selectedIds.has(x.id));
          if (picked.length) dragList = picked;
        }
        const infos = dragList.map(makeInfo);
        e.dataTransfer.setData("application/x-comfy-asset-info", JSON.stringify(infos[0]));
        const uriList = infos.map((x) => x.preview_url).join("\r\n");
        e.dataTransfer.setData("text/uri-list", uriList);
        e.dataTransfer.setData("text/plain", uriList);
        e.dataTransfer.effectAllowed = "copy";
      } catch (_) {}
    });
    card.innerHTML = this._cardHtml(img);
    const lazyImg = card.querySelector("img[data-lazy-src]");
    if (lazyImg) {
      if (!this._imgIO) {
        this._imgIO = new IntersectionObserver((entries) => {
          for (const ent of entries) {
            const elImg = ent.target;
            if (ent.isIntersecting) {
              if (!elImg._lazyTimer && elImg.dataset.lazySrc) {
                elImg._lazyTimer = setTimeout(() => {
                  elImg._lazyTimer = null;
                  const s = elImg.dataset.lazySrc;
                  if (s && !elImg.getAttribute("src")) {
                    elImg.src = s;
                    delete elImg.dataset.lazySrc;
                  }
                  this._imgIO && this._imgIO.unobserve(elImg);
                }, 60);
              }
            } else if (elImg._lazyTimer) {
              clearTimeout(elImg._lazyTimer);
              elImg._lazyTimer = null;
            }
          }
        }, { rootMargin: "240px 0px" });
      }
      this._imgIO.observe(lazyImg);
    }
    if (this._isVideo(img)) {
      const vid = card.querySelector("video");
      if (vid) {
        card.addEventListener("mouseenter", () => { try { vid.play(); } catch (_) {} });
        card.addEventListener("mouseleave", () => { try { vid.pause(); } catch (_) {} });
      }
    }
    if (img.unsaved) {
      card.style.border = "1.5px solid #f59e0b";
      card.style.boxShadow = "0 0 0 1px rgba(245,158,11,0.28)";
    }
    if (this._selectedIds.has(img.id)) {
      card.style.border = "2px solid #818cf8";
      card.style.boxShadow = "0 0 0 2px rgba(129,140,248,0.35)";
    }
    if (this._openedKind === "single" && this._openedId === img.id) card.classList.add("is-sel");

    // 左上角复选框（支持单击勾选 + 按住 Shift 连选）
    const chkBtn = card.querySelector(".buchi-img-chk");
    if (chkBtn) {
      chkBtn.onclick = (e) => {
        e.stopPropagation();
        this._toggleSelectImg(img, e.shiftKey);
      };
    }
    // 左下角「全」：复制完整配方（模型 + LoRA + 提示词）
    const copyAllBtn = card.querySelector(".buchi-img-copy-all");
    if (copyAllBtn) {
      copyAllBtn.onclick = (e) => {
        e.stopPropagation();
        this._copyImageAll(img);
      };
    }
    // 左下角「提示词」：复制正向提示词
    const copyPromptBtn = card.querySelector(".buchi-img-copy-prompt");
    if (copyPromptBtn) {
      copyPromptBtn.onclick = (e) => {
        e.stopPropagation();
        this._copyImagePrompt(img);
      };
    }
    // 左下角「风格词」：提取并复制风格提示词
    const copyStyleBtn = card.querySelector(".buchi-img-copy-style");
    if (copyStyleBtn) {
      copyStyleBtn.onclick = (e) => {
        e.stopPropagation();
        this._copyImageStylePrompt(img);
      };
    }
    // 左下角「LoRA」：复制 LoRA（含权重与触发词）
    const copyLoraBtn = card.querySelector(".buchi-img-copy-lora");
    if (copyLoraBtn) {
      copyLoraBtn.onclick = (e) => {
        e.stopPropagation();
        this._copyImageLoras(img);
      };
    }

    card.onclick = (e) => {
      if (e.shiftKey) {
        this._toggleSelectImg(img, true);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        this._toggleSelectImg(img, false);
        return;
      }
      // 普通单击图片任意位置：取消此前多选，仅选中当前这张图并打开预览
      this._selectedIds.clear();
      this._selectedIds.add(img.id);
      this._lastCheckedId = img.id;
      this._toggleImageOpen(img);
      this._syncImgCardSel();
    };
    // 右上角操作栏：从右往左依次为 ✕（删除到垃圾箱）、☆/★（收藏/资产库）、+ 对比
    const cover = card.querySelector(".buchi-bf-mgr-cover");
    if (cover && !this._multiSelect) {
      cover.style.position = "relative";
      const topBar = document.createElement("div");
      topBar.className = "buchi-img-top-actions";
      topBar.style.cssText = "position:absolute;z-index:4;top:6px;right:6px;display:flex;align-items:center;gap:4px;";
      cover.appendChild(topBar);

      // 1. 对比 + 收藏：紧挨左上角大小徽章右侧，远离右上角删除按钮防误触
      const tlBar = cover.querySelector(".buchi-img-tl-bar") || topBar;
      this._attachCompareBtn(card, img, tlBar);

      // 2. 中间：☆/★ 收藏（个人资产库）
      if (!img.unsaved) {
        let rp = String(img.rel_path || img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : img.name) || "").replace(/\\/g, "/");
        let inAsset = rp.startsWith("Buchi个人资产库/");
        const ab = document.createElement("button");
        ab.type = "button";
        ab.className = "buchi-img-star-btn";
        ab.textContent = inAsset ? "★" : "☆";
        ab.title = inAsset
          ? "已在资产库，点击移出（回移 output，不删除原图）"
          : "加入资产库（安全移动原图，不复制）";
        ab.style.cssText = inAsset
          ? "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(250,204,21,0.9);background:rgba(15,23,42,0.88);color:#facc15;font-size:18px;line-height:24px;text-align:center;cursor:pointer;box-shadow:0 0 8px rgba(250,204,21,0.45);"
          : "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(255,255,255,0.26);background:rgba(15,23,42,0.72);color:#e2e8f0;font-size:18px;line-height:24px;text-align:center;cursor:pointer;backdrop-filter:blur(4px);";
        ab.onclick = async (e) => {
          e.stopPropagation();
          if (ab.disabled) return;
          ab.disabled = true;
          try {
            if (inAsset) {
              const r = await fetch("/buchi_mgr/assets/remove", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ rel: rp, rel_path: rp }),
              });
              const d = await r.json().catch(() => ({}));
              if (d.ok) {
                toast("已移出资产库（原图已回移 output）", "success");
                this._loadImages();
              } else {
                toast("移出失败：" + (d.error || ""), "error");
              }
            } else {
              const batchTargets = (this._selectedIds && this._selectedIds.size > 1 && this._selectedIds.has(img.id))
                ? this._images.filter((x) => this._selectedIds.has(x.id) && !x.unsaved)
                : [img];
              const isBatch = batchTargets.length > 1;
              let okCnt = 0;
              let lastErr = "";
              let dLastRel = "";
              for (const it of batchTargets) {
                const itRp = String(it.rel_path || it.rel || (it.subfolder ? `${it.subfolder}/${it.name}` : it.name) || "").replace(/\\/g, "/");
                if (itRp.startsWith("Buchi个人资产库/")) continue;
                const parts = itRp.split("/");
                const fname = it.name || parts[parts.length - 1] || "";
                const subf = it.subfolder !== undefined ? String(it.subfolder || "") : parts.slice(0, -1).join("/");
                const r = await fetch("/buchi_mgr/assets/add", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ filename: fname, subfolder: subf, folder: "", rel_path: itRp, elapsed: it.elapsed ?? "" }),
                });
                const d = await r.json().catch(() => ({}));
                if (d.ok) {
                  okCnt++;
                  if (d.rel_path || d.rel) {
                    dLastRel = String(d.rel_path || d.rel).replace(/\\/g, "/");
                    rp = dLastRel;
                  }
                }
                else lastErr = d.error || "未知错误";
              }
              if (okCnt > 0) {
                if (isBatch) {
                  this._selectedIds.clear();
                  toast(`已批量加入资产库（${okCnt} 张）`, "success");
                  const scEl = this._scrollEl || this.el?.querySelector(".buchi-bf-scroll, .buchi-img-grid-wrap");
                  const prevTop = scEl ? scEl.scrollTop : 0;
                  await this._loadImages();
                  if (scEl) requestAnimationFrame(() => { scEl.scrollTop = prevTop; });
                } else {
                  inAsset = true;
                  ab.textContent = "★";
                  ab.title = "已在资产库，点击移出（回移 output，不删除原图）";
                  ab.style.cssText = "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(250,204,21,0.9);background:rgba(15,23,42,0.88);color:#facc15;font-size:18px;line-height:24px;text-align:center;cursor:pointer;box-shadow:0 0 8px rgba(250,204,21,0.45);";
                  img.rel_path = dLastRel || img.rel_path;
                  toast("已加入资产库", "success");
                }
              } else {
                toast("加入失败：" + (lastErr || "所选图片已在资产库或未保存"), "error");
              }
            }
          } catch (err) {
            toast("操作失败：" + (err?.message || err), "error");
          } finally {
            ab.disabled = false;
          }
        };
        tlBar.appendChild(ab);
      }

      // 3. 最右侧：✕ 删除（本地图片同步移入回收站）
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.textContent = "✕";
      delBtn.title = img.unsaved ? "移除此未保存图片" : "删除图片（同步移入系统回收站）";
      delBtn.style.cssText =
        "width:24px;height:24px;padding:0;border-radius:6px;border:1px solid rgba(248,113,113,0.42);" +
        "background:rgba(15,23,42,0.78);color:#fca5a5;font-size:12px;font-weight:700;line-height:22px;" +
        "text-align:center;cursor:pointer;backdrop-filter:blur(4px);transition:all .15s;";
      delBtn.onmouseenter = () => {
        delBtn.style.background = "rgba(220,38,38,0.9)";
        delBtn.style.color = "#fff";
        delBtn.style.borderColor = "#f87171";
      };
      delBtn.onmouseleave = () => {
        delBtn.style.background = "rgba(15,23,42,0.78)";
        delBtn.style.color = "#fca5a5";
        delBtn.style.borderColor = "rgba(248,113,113,0.42)";
      };
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        if (this._selectedIds && this._selectedIds.size > 1) {
          await this._deleteSelectedImages();
          return;
        }
        const removeFromList = () => {
          if (Array.isArray(this._images)) {
            this._images = this._images.filter((x) => x.id !== img.id);
          }
          if (Array.isArray(_SHARED_IMAGES_CACHE)) {
            _SHARED_IMAGES_CACHE = _SHARED_IMAGES_CACHE.filter((x) => x.id !== img.id);
          }
          if (this._selectedIds) this._selectedIds.delete(img.id);
          const cids = this._compareIds();
          const ci = cids.indexOf(img.id);
          if (ci >= 0) cids.splice(ci, 1);
          if (this._openedId === img.id) this._closeImgDrawer();
          this._render();
          this._syncCompareDrawer();
        };
        const rel = String(img.rel_path || img.rel || img.id || "").replace(/\\/g, "/");
        if (!rel && !img.unsaved) return;
        delBtn.disabled = true;
        try {
          const r = await fetch("/buchi_mgr/assets/delete_image", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              rel,
              unsaved: !!img.unsaved,
              tempSubfolder: img.tempSubfolder || "",
              name: img.name || "",
              confirmed: true,
            }),
          });
          const d = await r.json().catch(() => ({}));
          if (r.status === 404 || String(d.error || "").includes("不存在")) {
            removeFromList();
            toast("文件已不存在，已从列表移除", "info");
            return;
          }
          if (!d.ok) throw new Error(d.error || "删除失败");
          removeFromList();
          toast("已移入回收站", "success");
        } catch (err) {
          delBtn.disabled = false;
          toast("删除失败：" + (err?.message || err), "error");
        }
      };
      topBar.appendChild(delBtn);
    }
    if (img.unsaved && !this._multiSelect) {
      const cover = card.querySelector(".buchi-bf-mgr-cover");
      if (cover) {
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.textContent = "💾 保存";
        saveBtn.title = "单击保存到 ComfyUI/output 本地目录";
        saveBtn.style.cssText = "position:absolute;z-index:4;bottom:30px;right:6px;padding:3px 9px;border-radius:6px;border:1px solid rgba(245,158,11,0.8);background:rgba(245,158,11,0.92);color:#111827;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.45);";
        saveBtn.onclick = async (e) => {
          e.stopPropagation();
          saveBtn.disabled = true;
          saveBtn.textContent = "保存中…";
          const ok = await this._saveTempImage(img);
          if (!ok) {
            saveBtn.disabled = false;
            saveBtn.textContent = "💾 保存";
          }
        };
        cover.appendChild(saveBtn);
      }
    }
    return card;
  }

  _toggleImageOpen(img) {
    const drawer = document.getElementById("buchi-bf-right-img-drawer");
    if (drawer && this._openedKind === "single" && this._openedId === img.id) {
      this._closeImgDrawer();
      return;
    }
    this._selectedId = img.id;
    this._openRightDetailDrawer(img);
  }

  _closeImgDrawer() {
    if (this._drawerKeyHandler) {
      window.removeEventListener("keydown", this._drawerKeyHandler, true);
      this._drawerKeyHandler = null;
    }
    const pinBtn = document.getElementById("buchi-bf-compare-pin-toggle");
    if (pinBtn) pinBtn.remove();
    const d = document.getElementById("buchi-bf-right-img-drawer");
    if (d) d.remove();
    this._openedId = null;
    this._openedKind = null;
    this._syncImgCardSel();
  }

  _syncImgCardSel() {
    if (!this.el) return;
    this.el.querySelectorAll(".buchi-bf-mgr-card[data-img-id]").forEach((c) => {
      const id = c.dataset.imgId;
      const isOpened = this._openedKind === "single" && id === this._openedId;
      const isChecked = this._selectedIds && this._selectedIds.has(id);
      c.classList.toggle("is-sel", isOpened || isChecked);
      const chk = c.querySelector(".buchi-img-sel-chk");
      if (chk) {
        chk.textContent = isChecked ? "✓" : "";
        chk.style.background = isChecked ? "#6366f1" : "rgba(15,23,42,0.72)";
        chk.style.borderColor = isChecked ? "#a5b4fc" : "rgba(255,255,255,0.45)";
      }
    });
    if (this.panel && this.panel.subBarRight) {
      const delBtn = Array.from(this.panel.subBarRight.querySelectorAll("button")).find((b) => (b.textContent || "").startsWith("删除"));
      if (delBtn) {
        const n = this._selectedIds ? this._selectedIds.size : 0;
        delBtn.textContent = n > 0 ? `删除(${n})` : "删除";
      }
    }
  }

  _dimKeys(img, dim, opts) {
    if (dim === "asset") return [this._isAssetImg(img) ? "资产库" : "非资产库"];
    if (dim === "wf") return [img.wf || "未分类"];
    if (dim === "series") return [this._modelSeries(img.model)];
    if (dim === "model") return [img.model || "未解析"];
    if (dim === "lora") {
      const list = (img.loras && img.loras.length)
        ? Array.from(new Set(img.loras.map(l => String(l || "").trim()).filter(l => l && l.toLowerCase() !== "none")))
        : [];
      if (!list.length) return ["无 LoRA"];
      if (opts && opts.combo) return [list.slice().sort((a, b) => a.localeCompare(b)).join(" + ")];
      return list;
    }
    if (dim === "steps") return [img.steps ? `${img.steps}步` : "-"];
    if (dim === "cfg") return [img.cfg ? `CFG ${img.cfg}` : "-"];
    if (dim === "sampler") return [img.sampler || "-"];
    if (dim === "seed") return [img.seed || "-"];
    if (dim === "prompt") return [(img.prompt || "无提示词").split(",")[0].trim() || "无提示词"];
    return ["全部"];
  }

  _renderGroupTabs() {
    if (!this.el || !this.el.classList.contains("active")) return;
    if (!this.panel.subBarRight) return;
    this.panel.subBarRight.innerHTML = "";

    // 媒体类型快捷切换：单击「仅图片」仅显示图片，单击「仅视频」仅显示视频，都不选则全部显示
    const mkMediaBtn = (key, label) => {
      const active = this._mediaFilter === key;
      const b = btn("buchi-bf-pill" + (active ? " active" : ""), label);
      b.style.cssText = active
        ? "flex:0 0 auto;height:26px;padding:0 9px;font-size:12px;border-radius:6px;border:1px solid #818cf8;background:#4f46e5;color:#fff;font-weight:700;"
        : "flex:0 0 auto;height:26px;padding:0 9px;font-size:12px;border-radius:6px;border:1px solid rgba(148,163,184,0.38);background:rgba(255,255,255,0.04);color:#cbd5e1;";
      b.title = active ? `点击取消「${label}」，恢复显示全部` : `切换到${label}`;
      b.onclick = () => {
        this._mediaFilter = this._mediaFilter === key ? "" : key;
        this._render();
      };
      return b;
    };
    this.panel.subBarRight.append(mkMediaBtn("image", "仅图片"), mkMediaBtn("video", "仅视频"));

    const units = [
      ["all", "全部"],
      ["hour", "时"],
      ["day", "天"],
      ["week", "周"],
      ["month", "月"],
    ];
    const unitSel = document.createElement("select");
    unitSel.className = "buchi-bf-input";
    unitSel.style.cssText = "height:26px;padding:0 6px;width:82px;";
    units.forEach(([v, t]) => {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = t;
      if (this._timeUnit === v) o.selected = true;
      unitSel.appendChild(o);
    });
    unitSel.onchange = () => {
      this._timeUnit = unitSel.value;
      this._timeVal = 1;
      this._render();
    };
    this.panel.subBarRight.appendChild(unitSel);

    const valSel = document.createElement("select");
    valSel.className = "buchi-bf-input";
    valSel.style.cssText = "height:26px;padding:0 6px;width:104px;";
    const opts = this._timeUnit === "all"
      ? [[0, "全部"]]
      : this._timeUnit === "hour"
        ? [1, 3, 7, 12, 24].map(n => [n, `${n}小时内`])
        : this._timeUnit === "day"
          ? [1, 2, 3, 4, 5, 7, 15, 30].map(n => [n, `${n}天内`])
          : this._timeUnit === "week"
            ? [1, 2, 3, 4].map(n => [n, `${n}周内`])
            : [[0, "本月"], [2, "2个月内"], [3, "3个月内"], [4, "4个月内"], [6, "6个月内"], [12, "12个月内"]];
    if (!opts.some(o => o[0] === this._timeVal)) this._timeVal = opts[0][0];
    opts.forEach(([v, t]) => {
      const o = document.createElement("option");
      o.value = String(v);
      o.textContent = t;
      if (Number(this._timeVal) === v) o.selected = true;
      valSel.appendChild(o);
    });
    valSel.disabled = this._timeUnit === "all";
    valSel.onchange = () => { this._timeVal = Number(valSel.value); this._render(); };
    this.panel.subBarRight.appendChild(valSel);
  }

  // 把「重置 / 刷新」放到二级栏右侧（时间筛选下拉之后）
  _subBarAction(label, onClick, title) {
    const b = btn("buchi-bf-pill", label);
    b.style.cssText = "flex:0 0 auto;height:26px;padding:0 10px;font-size:12px;";
    if (title) b.title = title;
    b.onclick = onClick;
    return b;
  }

  _appendSubBarActions(resetFn) {
    if (!this.el || !this.el.classList.contains("active")) return;
    const host = this.panel.subBarRight;
    if (!host) return;
    const viewBtn = this._subBarAction(
      this._viewMode === "list" ? "▦ 卡片" : "☰ 列表",
      () => {
        this._viewMode = this._viewMode === "list" ? "card" : "list";
        try { localStorage.setItem("buchi_mgr_images_view", this._viewMode); } catch {}
        viewBtn.textContent = this._viewMode === "list" ? "▦ 卡片" : "☰ 列表";
        this._render();
      },
      "切换显示方式：图片卡片 / 横排详细列表"
    );
    host.appendChild(viewBtn);
    const boxStyle = "border:1px solid rgba(148,163,184,0.35);background:rgba(255,255,255,0.04);border-radius:6px;padding:0 8px;";
    const clrBtn = this._subBarAction("清空", () => {
      const ids = this._compareIds();
      if (ids.length) {
        ids.length = 0;
        this._syncCompareDrawer();
        toast("已清空对比项", "info");
      } else if (resetFn) {
        resetFn();
      }
      this._render();
    }, "清空对比项目（无对比项时清空筛选）");
    clrBtn.style.cssText += ";" + boxStyle;
    host.appendChild(clrBtn);

    const selCnt = this._selectedIds.size;
    const delBtn = this._subBarAction(selCnt > 0 ? `删除(${selCnt})` : "删除", () => this._deleteSelectedImages(), "删除已勾选的图片（同步删到本地垃圾箱）");
    delBtn.style.cssText += ";" + (selCnt > 0
      ? "border:1px solid rgba(239,68,68,0.75);background:rgba(220,38,38,0.25);color:#fca5a5;border-radius:6px;padding:0 8px;font-weight:700;"
      : "border:1px solid rgba(248,113,113,0.4);background:rgba(239,68,68,0.08);color:#fca5a5;border-radius:6px;padding:0 8px;");
    host.appendChild(delBtn);

    const refBtn = this._subBarAction("刷新", () => this._loadImages(), "重新扫描 output 目录");
    refBtn.style.cssText += ";" + boxStyle;
    host.appendChild(refBtn);
  }

  _isVideo(im) {
    if (!im) return false;
    return im.media_type === "video" || /\.(mp4|webm|mov|mkv)$/i.test(String(im.name || ""));
  }

  _toggleSelectImg(img, isShift) {
    const scEl = this._scrollEl || this.container?.querySelector?.(".buchi-bf-scroll, .buchi-img-grid-wrap") || this.el?.querySelector?.(".buchi-bf-scroll, .buchi-img-grid-wrap");
    const prevTop = scEl ? scEl.scrollTop : null;
    const restoreScroll = () => {
      if (prevTop === null) return;
      const cur = this._scrollEl || this.container?.querySelector?.(".buchi-bf-scroll, .buchi-img-grid-wrap") || this.el?.querySelector?.(".buchi-bf-scroll, .buchi-img-grid-wrap");
      if (cur) cur.scrollTop = prevTop;
    };
    const list = Array.isArray(this._lastRenderedList) && this._lastRenderedList.length ? this._lastRenderedList : this._images;
    if (isShift && this._lastCheckedId) {
      const i1 = list.findIndex((x) => x.id === this._lastCheckedId);
      const i2 = list.findIndex((x) => x.id === img.id);
      if (i1 >= 0 && i2 >= 0) {
        const [s, e] = i1 <= i2 ? [i1, i2] : [i2, i1];
        for (let i = s; i <= e; i++) this._selectedIds.add(list[i].id);
        this._lastCheckedId = img.id;
        this._render();
        restoreScroll();
        return;
      }
    }
    if (this._selectedIds.has(img.id)) this._selectedIds.delete(img.id);
    else this._selectedIds.add(img.id);
    this._lastCheckedId = img.id;
    this._render();
    restoreScroll();
  }

  async _copyImagePrompt(img) {
    const p = String(img.prompt || "").trim();
    if (!p) {
      toast("该图片未解析到提示词", "info");
      return;
    }
    try {
      await navigator.clipboard.writeText(p);
      toast("已复制正向提示词", "success");
    } catch (_) {
      toast("复制失败，请检查剪贴板权限", "error");
    }
  }

  _extractStylePrompt(raw) {
    const src = String(raw || "").trim();
    if (!src) return "";
    const parts = src
      .split(/[，,。.;；\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const styleRe = /(风格|画风|质感|光影|光线|逆光|柔光|顶光|侧光|丁达尔|电影|剧照|写实|插画|厚涂|水彩|油画|赛博|二次元|国风|古风|胶片|摄影|镜头|景深|虚化|特写|构图|色调|色彩|氛围|渲染|极清|超清|高清|细节|光晕|通透|唯美|梦幻|史诗|CG|3A|8k|4k|masterpiece|best quality|cinematic|lighting|photorealistic|realistic|anime|illustration|watercolor|oil painting|bokeh|depth of field|lens|mm|unreal|octane|ray tracing|volumetric|pastel|vintage|film|grain|aesthetic|color|tone|atmosphere|composition|high detail|ultra detailed|sharp focus|hdr)/i;
    const subjectRe = /(女孩|少女|女子|女性|女人|男孩|男人|男子|人物|主角|美女|少年|小孩|老人|机甲|机器人|战士|骑士|身穿|穿着|戴着|拿着|手持|站在|坐在|躺在|面向|看着|长发|短发|白发|黑发|金发|银发|裙子|连衣裙|汉服|西装|盔甲|眼睛|嘴唇|微笑|表情|1girl|1boy|woman|man|girl|boy|wearing|standing|sitting|holding|hair|eyes|dress|armor|mecha|robot|cat|dog|dragon)/i;
    const picked = [];
    for (const seg of parts) {
      if (styleRe.test(seg) && !subjectRe.test(seg)) {
        picked.push(seg);
      } else if (styleRe.test(seg) && seg.length <= 22) {
        // 短句以风格词为主时也保留
        picked.push(seg);
      }
    }
    return picked.join("，");
  }

  async _copyImageStylePrompt(img) {
    const sp = this._extractStylePrompt(img.prompt || "");
    if (!sp) {
      toast("未从提示词中识别出独立风格词", "info");
      return;
    }
    try {
      await navigator.clipboard.writeText(sp);
      toast("已复制风格提示词", "success");
    } catch (_) {
      toast("复制失败，请检查剪贴板权限", "error");
    }
  }

  async _copyImageLoras(img) {
    const rawItems = Array.isArray(img.loraItems) && img.loraItems.length
      ? img.loraItems
      : (Array.isArray(img.loras) ? img.loras.map((n) => ({ name: n, strength: 1.0 })) : []);
    if (!rawItems.length) {
      toast("该图片未使用 LoRA", "info");
      return;
    }
    const items = rawItems.map((it) => {
      if (typeof it === "string") return { name: it, strength: 1.0, trigger: "", note: "" };
      return {
        name: it.name || it.lora || "",
        strength: Number(it.strength ?? it.weight ?? it.strength_model ?? 1.0),
        trigger: it.trigger || it.trigger_words || "",
        note: it.note || "",
      };
    }).filter((x) => x.name);
    const payload = { source: "buchi_image", image: img.name || "", time: Date.now(), items };
    window.__BUCHI_COPIED_LORAS__ = payload;
    try { localStorage.setItem("buchi_copied_loras", JSON.stringify(payload)); } catch (_) {}
    const text = items.map((x) => `<lora:${x.name}:${x.strength}>${x.trigger ? ` (${x.trigger})` : ""}`).join("\n");
    try { await navigator.clipboard.writeText(text); } catch (_) {}
    toast(`已复制 ${items.length} 个 LoRA（可到 LoRA 智能节点点「粘贴LoRA」）`, "success");
  }

  async _copyImageAll(img) {
    const rawItems = Array.isArray(img.loraItems) && img.loraItems.length
      ? img.loraItems
      : (Array.isArray(img.loras) ? img.loras.map((n) => ({ name: n, strength: 1.0 })) : []);
    const loras = rawItems.map((it) => {
      if (typeof it === "string") return { name: it, strength: 1.0, trigger: "", note: "" };
      return {
        name: it.name || it.lora || "",
        strength: Number(it.strength ?? it.weight ?? it.strength_model ?? 1.0),
        trigger: it.trigger || it.trigger_words || "",
        note: it.note || "",
      };
    }).filter((x) => x.name);
    const model = String(img.model || "").trim();
    const prompt = String(img.prompt || "").trim();
    const negPrompt = String(img.negPrompt || "").trim();
    const series = (this._dimKeys && this._dimKeys(img, "series")?.[0]) || "";
    const recipe = {
      source: "buchi_image_all",
      time: Date.now(),
      name: (series && series !== "未分类" && series !== "未知") ? series : (model ? model.split(/[\\/]/).pop().replace(/\.[^.]+$/, "") : (img.name || "图片配方")),
      model,
      loras,
      prompt,
      negPrompt,
    };
    window.__BUCHI_COPIED_RECIPE__ = recipe;
    try { localStorage.setItem("buchi_copied_recipe", JSON.stringify(recipe)); } catch (_) {}
    const lines = [];
    if (model) lines.push(`Model: ${model}`);
    if (loras.length) lines.push(...loras.map((x) => `<lora:${x.name}:${x.strength}>${x.trigger ? ` (${x.trigger})` : ""}`));
    if (prompt) lines.push(`Prompt: ${prompt}`);
    try { await navigator.clipboard.writeText(lines.join("\n")); } catch (_) {}
    toast("已复制完整配方（模型 + LoRA + 提示词），可在智能路由节点点击「粘贴」", "success");
  }

  async _copyImagesToClipboard(targets) {
    if (!Array.isArray(targets) || !targets.length) return;
    try {
      const payload = targets.map((im) => ({
        rel_path: im.rel_path || (im.subfolder ? `${im.subfolder}/${im.name}` : im.name) || "",
        name: im.name || "",
        unsaved: !!im.unsaved,
        tempSubfolder: im.tempSubfolder || "",
      }));
      const resp = await fetch("/buchi_mgr/images/copy_clipboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: payload }),
      });
      if (resp.ok) {
        const d = await resp.json().catch(() => ({}));
        if (d.ok) {
          toast(`已复制 ${d.count || targets.length} 张图片到剪贴板（可直接 Ctrl+V 粘贴）`, "success");
          return;
        }
      }
    } catch (_) {}
    // 兜底：单张图片通过浏览器 ClipboardItem 复制图片本体
    if (targets.length === 1 && targets[0].url && !this._isVideo(targets[0]) && window.ClipboardItem) {
      try {
        const res = await fetch(targets[0].url);
        const blob = await res.blob();
        let pngBlob = blob;
        if (blob.type !== "image/png") {
          const bmp = await createImageBitmap(blob);
          const cv = document.createElement("canvas");
          cv.width = bmp.width;
          cv.height = bmp.height;
          cv.getContext("2d").drawImage(bmp, 0, 0);
          pngBlob = await new Promise((resolve) => cv.toBlob(resolve, "image/png"));
        }
        await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
        toast("已复制图片到剪贴板（可直接 Ctrl+V 粘贴）", "success");
        return;
      } catch (_) {}
    }
    toast("复制图片失败（重启 ComfyUI 后支持多图直接 Ctrl+C 复制文件）", "error");
  }

  async _deleteSelectedImages() {
    const targets = this._images.filter((im) => this._selectedIds.has(im.id));
    if (!targets.length) {
      toast("请先勾选要删除的图片（点击左上角方框，按住 Shift 可连选）", "info");
      return;
    }
    const removedIds = new Set();
    let okCnt = 0;
    for (const im of targets) {
      try {
        const rel = String(im.rel_path || im.rel || (im.subfolder ? `${im.subfolder}/${im.name}` : im.name) || "").replace(/\\/g, "/");
        const resp = await fetch("/buchi_mgr/assets/delete_image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rel,
            unsaved: !!im.unsaved,
            tempSubfolder: im.tempSubfolder || "",
            name: im.name || "",
            confirmed: true,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.ok) {
          removedIds.add(im.id);
          okCnt++;
        }
      } catch (_) {}
    }
    if (removedIds.size > 0) {
      this._images = this._images.filter((x) => !removedIds.has(x.id));
      if (Array.isArray(_SHARED_IMAGES_CACHE.items)) {
        _SHARED_IMAGES_CACHE.items = _SHARED_IMAGES_CACHE.items.filter((x) => !removedIds.has(x.id));
      }
      removedIds.forEach((id) => this._selectedIds.delete(id));
      this._render();
      toast(`已删除 ${okCnt} 张图片到垃圾箱`, "success");
    } else {
      toast("删除失败，请检查文件状态", "error");
    }
  }

  _filterByGroup(list) {
    let out = list;
    if (this._mediaFilter === "image") {
      out = out.filter(x => !this._isVideo(x));
    } else if (this._mediaFilter === "video") {
      out = out.filter(x => this._isVideo(x));
    }
    if (!this._timeUnit || this._timeUnit === "all") return out;
    const now = new Date();
    const nowMs = now.getTime();
    const v = Number(this._timeVal || 1);
    return out.filter(x => {
      if (!x.time) return false;
      const t = new Date(String(x.time).replace(" ", "T")).getTime();
      if (Number.isNaN(t)) return false;
      if (this._timeUnit === "hour") return (nowMs - t) <= v * 3600 * 1000;
      if (this._timeUnit === "day") return (nowMs - t) <= v * 86400 * 1000;
      if (this._timeUnit === "week") return (nowMs - t) <= v * 7 * 86400 * 1000;
      if (this._timeUnit === "month") {
        if (v === 0) {
          const d = new Date(t);
          return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
        }
        return (nowMs - t) <= v * 30 * 86400 * 1000;
      }
      return true;
    });
  }

  _renderClassify() {
    this._renderGroupTabs();
    const dimOpts = [
      ["none", "不限"],
      ["asset", "资产库"],
      ["wf", "工作流"],
      ["series", "模型系列"],
      ["model", "模型名称"],
      ["lora", "LoRA"],
      ["steps", "步数"],
      ["sampler", "采样器"],
    ];
    const bar = div("buchi-bf-mgr-toolbar");
    bar.style.cssText = "position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:8px;flex-wrap:nowrap;margin-bottom:8px;padding:6px 10px;background:var(--bf-bg-2);border:1px solid var(--bf-border);border-radius:8px;";
    for (let i = 0; i < 4; i++) {
      const wrap = div("");
      wrap.style.cssText = "display:flex;align-items:center;gap:4px;flex:1;min-width:0;";
      const lbl = el("span", "", `${i + 1}级`);
      lbl.style.cssText = "font-size:12px;color:#94a3b8;flex-shrink:0;";
      const sel = document.createElement("select");
      sel.className = "buchi-bf-input";
      sel.style.cssText = "flex:1;min-width:0;height:26px;padding:0 6px;font-size:12px;";
      dimOpts.forEach(([val, text]) => {
        const o = document.createElement("option");
        o.value = val;
        o.textContent = text;
        if (this._classifyDims[i] === val) o.selected = true;
        sel.appendChild(o);
      });
      sel.onchange = () => {
        this._classifyDims[i] = sel.value;
        this._folderPath = [];
        this._render();
      };
      wrap.append(lbl, sel);
      bar.appendChild(wrap);
    }
    bar.style.paddingRight = "10px";
    this.el.appendChild(bar);
    // 「重置 / 刷新」上移到二级栏右侧
    this._appendSubBarActions(() => {
      this._classifyDims = ["none", "none", "none", "none"];
      this._folderPath = [];
      this._render();
    });

    if (this._loading && !this._images.length) {
      const empty = div("");
      empty.style.cssText = "padding:32px;text-align:center;opacity:0.65;font-size:13px;";
      empty.textContent = "正在扫描 ComfyUI output 目录...";
      this.el.appendChild(empty);
      return;
    }

    const activeDims = this._classifyDims.filter(d => d && d !== "none");
    let curImages = this._filterByGroup(this._images.slice());
    for (let i = 0; i < this._folderPath.length && i < activeDims.length; i++) {
      const d = activeDims[i];
      const key = this._folderPath[i];
      curImages = curImages.filter(img => this._dimKeys(img, d, { combo: true }).includes(key));
    }

    if (this._folderPath.length > 0) {
      const crumb = div("");
      crumb.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;font-size:12px;";
      const rootLink = btn("buchi-bf-pill", "📁 全部");
      rootLink.onclick = () => { this._folderPath = []; this._render(); };
      crumb.appendChild(rootLink);
      this._folderPath.forEach((p, idx) => {
        crumb.appendChild(el("span", "", "/"));
        const b = btn("buchi-bf-pill" + (idx === this._folderPath.length - 1 ? " active" : ""), p);
        b.onclick = () => { this._folderPath = this._folderPath.slice(0, idx + 1); this._render(); };
        crumb.appendChild(b);
      });
      this.el.appendChild(crumb);
    }

    const grid = div("buchi-bf-mgr-grid buchi-img-masonry");
    const depth = this._folderPath.length;
    if (depth < activeDims.length) {
      const curDim = activeDims[depth];
      const buckets = new Map();
      for (const img of curImages) {
        for (const k of this._dimKeys(img, curDim, { combo: true })) {
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push(img);
        }
      }
      for (const [k, imgs] of buckets.entries()) {
        const folder = div("buchi-bf-mgr-card");
        const coverUrl = imgs[0]?.url || "";
        folder.innerHTML = `
          <div class="buchi-bf-mgr-cover tall" style="background:${imgs[0]?.grad || "#1e2433"};position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;">
            ${coverUrl ? `<img src="${coverUrl}" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.65;" />` : ""}
            <span class="buchi-bf-mgr-badge cyan" style="position:relative;z-index:1;">📁 文件夹</span>
            <span class="buchi-bf-mgr-arch" style="position:relative;z-index:1;">${imgs.length} 张</span>
          </div>
          <div class="buchi-bf-mgr-body" style="padding:6px 8px;">
            <div class="buchi-bf-mgr-name" title="${k}">📁 ${k}</div>
          </div>
        `;
        folder.onclick = () => { this._folderPath.push(k); this._render(); };
        grid.appendChild(folder);
      }
    } else {
      this._appendCardsPaged(grid, curImages, 60);
    }
    this.el.appendChild(grid);
  }

  _renderGallery() {
    this._renderGroupTabs();

    const filterBar = div("buchi-bf-mgr-toolbar");
    filterBar.style.display = "flex";
    filterBar.style.alignItems = "center";
    filterBar.style.gap = "6px";
    filterBar.style.flexWrap = "nowrap";

    const slotsWrap = div("");
    slotsWrap.style.flex = "1";
    slotsWrap.style.minWidth = "0";
    slotsWrap.style.display = "grid";
    slotsWrap.style.gridTemplateColumns = "repeat(4, minmax(0, 1fr))";
    slotsWrap.style.gap = "6px";

    const DIMS = [
      ["none", "不限"],
      ["wf", "工作流"],
      ["prompt", "提示词"],
      ["model", "模型"],
      ["lora", "LoRA"],
      ["asset", "资产库"],
      ["non_asset", "非资产库"],
    ];

    this._filters.forEach((f, idx) => {
      const slot = div("");
      slot.style.display = "flex";
      slot.style.alignItems = "center";
      slot.style.gap = "4px";
      slot.style.background = "var(--bf-bg-2, #1b1e26)";
      slot.style.border = "1px solid var(--bf-border, #2c313d)";
      slot.style.borderRadius = "6px";
      slot.style.padding = "3px 6px";

      const sel = document.createElement("select");
      sel.style.cssText = "background:transparent;border:none;color:var(--bf-text,#e5e7eb);font-size:11px;outline:none;cursor:pointer;flex:0 0 auto;";
      DIMS.forEach(([val, label]) => {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = label;
        opt.style.background = "#1b1e26";
        if (f.dim === val) opt.selected = true;
        sel.appendChild(opt);
      });

      const useFolderPopup = f.dim === "wf" || f.dim === "model" || f.dim === "lora";
      const inp = document.createElement("input");
      inp.className = "buchi-bf-input";
      inp.style.cssText = "flex:1;min-width:0;border:none;background:transparent;padding:2px 4px;font-size:11px;outline:none;";
      inp.value = (f.dim === "asset" || f.dim === "non_asset") ? "" : f.val;
      inp.disabled = f.dim === "none" || f.dim === "asset" || f.dim === "non_asset";
      inp.placeholder = f.dim === "none"
        ? `第${idx + 1}级（未启用）`
        : f.dim === "asset"
          ? "仅显示资产库"
          : f.dim === "non_asset"
            ? "仅显示非资产库"
            : (f.dim === "prompt" ? "关键词（空格分隔）" : "选择或输入...");

      sel.onchange = () => {
        f.dim = sel.value;
        f.val = "";
        this._render();
      };
      inp.onchange = () => {
        if (useFolderPopup) return;
        f.val = inp.value;
        this._render();
      };
      inp.onkeydown = (e) => {
        if (e.key === "Enter") {
          this._closeFilterPopup();
          f.val = inp.value;
          this._render();
        }
      };

      if (useFolderPopup) {
        const openPop = () => {
          const cands = this._getCandidateOptions(idx, f.dim);
          const kw = inp.value === f.val ? "" : inp.value;
          this._openFolderFilterPopup(slot, f.dim, cands, f.val, kw, (picked) => {
            f.val = picked;
            this._render();
          });
        };
        inp.onfocus = () => openPop();
        inp.onclick = (e) => { e.stopPropagation(); openPop(); };
        inp.oninput = () => {
          const pop = document.getElementById("buchi-img-filter-popup");
          if (pop && typeof pop._updateFilter === "function") {
            pop._updateFilter(inp.value);
          } else {
            openPop();
          }
        };
        const dropBtn = document.createElement("button");
        dropBtn.type = "button";
        dropBtn.textContent = "▾";
        dropBtn.title = "按本地文件夹选择";
        dropBtn.style.cssText = "background:transparent;border:none;color:#94a3b8;font-size:12px;cursor:pointer;padding:0 3px;line-height:1;flex:0 0 auto;";
        dropBtn.onclick = (e) => { e.stopPropagation(); openPop(); };
        slot.append(sel, inp, dropBtn);
      } else {
        slot.append(sel, inp);
      }
      slotsWrap.appendChild(slot);
    });

    filterBar.append(slotsWrap);
    this.el.appendChild(filterBar);
    // 「重置 / 刷新」上移到二级栏右侧
    this._appendSubBarActions(() => {
      this._filters.forEach(f => { f.val = ""; });
      this._folderPath = [];
      this._render();
    });

    const split = div("buchi-bf-split");
    const main = div("buchi-bf-split-main");
    const grid = div("buchi-bf-mgr-grid buchi-img-masonry");
    const baseImages = this._filterByGroup(this._getFilteredImages(4));
    const finalImages = baseImages;
    this._lastRenderedList = finalImages;

    if (this._loading && !this._images.length) {
      const empty = div("");
      empty.style.cssText = "padding:32px;text-align:center;opacity:0.65;font-size:13px;";
      empty.textContent = "正在扫描 ComfyUI output 目录并解析 PNG Info...";
      main.appendChild(empty);
    } else if (!finalImages.length) {
      const empty = div("");
      empty.style.cssText = "padding:32px;text-align:center;opacity:0.6;font-size:13px;";
      empty.textContent = "没有符合当前四级筛选条件的图片";
      main.appendChild(empty);
    } else if (this._groupMode) {
      const groupDims = this._filters.filter(f => f.dim !== "none" && !(f.val || "").trim()).map(f => f.dim);
      let curImages = finalImages.slice();
      for (let i = 0; i < this._folderPath.length && i < groupDims.length; i++) {
        const d = groupDims[i];
        const key = this._folderPath[i];
        curImages = curImages.filter(img => {
          if (d === "wf") return (img.wf || "未分类") === key;
          if (d === "model") return (img.model || "未分类") === key;
          if (d === "lora") return (img.loras && img.loras.length) ? img.loras.includes(key) : key === "无 LoRA";
          if (d === "prompt") return (img.prompt || "").split(",")[0].trim() === key;
          return true;
        });
      }

      const crumb = div("");
      crumb.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;font-size:12px;";
      const rootLink = btn("buchi-bf-pill" + (this._folderPath.length === 0 ? " active" : ""), "📁 全部");
      rootLink.onclick = () => { this._folderPath = []; this._render(); };
      crumb.appendChild(rootLink);
      this._folderPath.forEach((p, idx) => {
        crumb.appendChild(el("span", "", "/"));
        const b = btn("buchi-bf-pill" + (idx === this._folderPath.length - 1 ? " active" : ""), p);
        b.onclick = () => { this._folderPath = this._folderPath.slice(0, idx + 1); this._render(); };
        crumb.appendChild(b);
      });
      main.appendChild(crumb);

      const depth = this._folderPath.length;
      if (depth < groupDims.length) {
        const curDim = groupDims[depth];
        const buckets = new Map();
        for (const img of curImages) {
          const keys = curDim === "wf" ? [img.wf || "未分类"]
            : curDim === "model" ? [img.model || "未分类"]
            : curDim === "lora" ? ((img.loras && img.loras.length) ? img.loras : ["无 LoRA"])
            : [(img.prompt || "无提示词").split(",")[0].trim()];
          for (const k of keys) {
            if (!buckets.has(k)) buckets.set(k, []);
            buckets.get(k).push(img);
          }
        }
        for (const [k, imgs] of buckets.entries()) {
          const folder = div("buchi-bf-mgr-card");
          const coverGrad = imgs[0]?.grad || "linear-gradient(135deg,#2a3142,#171b24)";
          folder.innerHTML = `
            <div class="buchi-bf-mgr-cover tall" style="background:${coverGrad};display:flex;flex-direction:column;justify-content:space-between;">
              <span class="buchi-bf-mgr-badge cyan">📁 文件夹</span>
              <span class="buchi-bf-mgr-arch">${imgs.length} 张图</span>
            </div>
            <div class="buchi-bf-mgr-body">
              <div class="buchi-bf-mgr-name" title="${k}">📁 ${k}</div>
              <div class="buchi-bf-mgr-note">点击进入下一级</div>
            </div>
          `;
          folder.onclick = () => { this._folderPath.push(k); this._render(); };
          grid.appendChild(folder);
        }
      } else {
        this._appendCardsPaged(grid, curImages, 60);
      }
    } else if (this._viewMode === "list") {
      this._renderImagesTable(finalImages, main);
    } else {
      this._appendCardsPaged(grid, finalImages, 60);
      main.appendChild(grid);
    }
    split.append(main);
    this.el.appendChild(split);
  }

  _renderImagesTable(list, host) {
    if (!this._tblSort) this._tblSort = { key: "time", asc: false };
    const parseSize = (s) => {
      const m = String(s || "").match(/([\d.]+)\s*([GMK]?)/i);
      if (!m) return 0;
      const v = parseFloat(m[1]) || 0;
      const u = (m[2] || "").toUpperCase();
      return u === "G" ? v * 1024 : (u === "M" ? v : v / 1024);
    };
    const parseRes = (s) => {
      const m = String(s || "").match(/(\d+)\s*[×xX]\s*(\d+)/);
      return m ? (parseInt(m[1], 10) * parseInt(m[2], 10)) : 0;
    };
    const getModelLabel = (img) => {
      const s = (this._dimKeys && this._dimKeys(img, "series")?.[0]) || "";
      if (s && s !== "未分类" && s !== "未知") return s;
      return img.model || img.wf || img.name || "";
    };
    const { key, asc } = this._tblSort;
    const sorted = list.slice().sort((a, b) => {
      let d = 0;
      if (key === "model") d = getModelLabel(a).localeCompare(getModelLabel(b));
      else if (key === "res") d = parseRes(a.res) - parseRes(b.res);
      else if (key === "size") d = parseSize(a.fileSize) - parseSize(b.fileSize);
      else if (key === "elapsed") d = (Number(a.elapsed) || 0) - (Number(b.elapsed) || 0);
      else d = String(a.time || "").localeCompare(String(b.time || ""));
      return asc ? d : -d;
    });
    this._lastRenderedList = sorted;

    const wrap = div("");
    wrap.style.cssText = "border:1px solid rgba(148,163,184,0.16);border-radius:10px;overflow:hidden;background:rgba(15,23,42,0.45);";
    const cols = "32px minmax(180px,1.5fr) 92px 72px 66px 104px 132px";
    const hdr = div("");
    hdr.style.cssText = `display:grid;grid-template-columns:${cols};align-items:center;gap:6px;padding:8px 10px;background:rgba(30,41,59,0.75);border-bottom:1px solid rgba(148,163,184,0.16);font-size:12.5px;font-weight:700;color:#cbd5e1;user-select:none;`;

    const allChecked = sorted.length > 0 && sorted.every((x) => this._selectedIds.has(x.id));
    const chkAll = document.createElement("button");
    chkAll.type = "button";
    chkAll.textContent = allChecked ? "✓" : "";
    chkAll.title = "全选 / 取消全选";
    chkAll.style.cssText = `width:18px;height:18px;padding:0;border-radius:4px;border:1.5px solid ${allChecked ? "#818cf8" : "rgba(255,255,255,0.4)"};background:${allChecked ? "#6366f1" : "transparent"};color:#fff;font-size:12px;cursor:pointer;`;
    chkAll.onclick = () => {
      if (allChecked) sorted.forEach((x) => this._selectedIds.delete(x.id));
      else sorted.forEach((x) => this._selectedIds.add(x.id));
      this._render();
    };
    hdr.appendChild(chkAll);

    const mkTh = (k, label, align = "left") => {
      const th = document.createElement("div");
      const active = key === k;
      th.style.cssText = `cursor:pointer;text-align:${align};color:${active ? "#a5b4fc" : "#cbd5e1"};white-space:nowrap;`;
      th.textContent = `${label} ${active ? (asc ? "▲" : "▼") : "⇅"}`;
      th.onclick = () => {
        if (this._tblSort.key === k) this._tblSort.asc = !this._tblSort.asc;
        else this._tblSort = { key: k, asc: k === "model" };
        this._render();
      };
      return th;
    };
    hdr.append(
      mkTh("model", "缩略图 / 模型类"),
      mkTh("res", "分辨率", "center"),
      mkTh("size", "大小", "right"),
      mkTh("elapsed", "耗时", "right"),
      mkTh("time", "生成时间", "right"),
    );
    const actTh = document.createElement("div");
    actTh.style.cssText = "text-align:center;color:#cbd5e1;";
    actTh.textContent = "操作";
    hdr.appendChild(actTh);
    wrap.appendChild(hdr);

    const ids = this._compareIds();
    for (const img of sorted) {
      const row = div("");
      const isChecked = this._selectedIds.has(img.id);
      row.style.cssText = `display:grid;grid-template-columns:${cols};align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid rgba(148,163,184,0.09);font-size:13px;cursor:pointer;background:${isChecked ? "rgba(99,102,241,0.14)" : "transparent"};transition:background .12s;`;
      row.onmouseenter = () => { if (!isChecked) row.style.background = "rgba(255,255,255,0.04)"; };
      row.onmouseleave = () => { row.style.background = isChecked ? "rgba(99,102,241,0.14)" : "transparent"; };
      row.onclick = (e) => {
        if (e.shiftKey) { this._toggleSelectImg(img, true); return; }
        if (e.ctrlKey || e.metaKey) { this._toggleSelectImg(img, false); return; }
        this._selectedIds.clear();
        this._selectedIds.add(img.id);
        this._lastCheckedId = img.id;
        this._toggleImageOpen(img);
        this._syncImgCardSel();
      };

      const chk = document.createElement("button");
      chk.type = "button";
      chk.textContent = isChecked ? "✓" : "";
      chk.style.cssText = `width:18px;height:18px;padding:0;border-radius:4px;border:1.5px solid ${isChecked ? "#818cf8" : "rgba(255,255,255,0.35)"};background:${isChecked ? "#6366f1" : "transparent"};color:#fff;font-size:12px;cursor:pointer;`;
      chk.onclick = (e) => { e.stopPropagation(); this._toggleSelectImg(img, e.shiftKey); };

      const nameCell = div("");
      nameCell.style.cssText = "display:flex;align-items:center;gap:8px;min-width:0;";
      const isVid = this._isVideo(img);
      const thumb = isVid
        ? `<video src="${img.url}" muted preload="none" style="width:36px;height:36px;border-radius:6px;object-fit:cover;flex:0 0 36px;background:#000;"></video>`
        : `<img src="${img.url}" loading="lazy" style="width:36px;height:36px;border-radius:6px;object-fit:cover;flex:0 0 36px;background:#111;" />`;
      nameCell.innerHTML = `${thumb}<div style="min-width:0;flex:1;"><div style="font-weight:600;color:#f1f5f9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${getModelLabel(img)}${isVid ? ' <span style="font-size:10px;padding:1px 4px;border-radius:4px;background:#4f46e5;color:#fff;">视</span>' : ""}</div><div style="font-size:11.5px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${img.name || ""}</div></div>`;

      const resCell = el("div", "", img.res || "-");
      resCell.style.cssText = "text-align:center;color:#94a3b8;font-size:12px;";
      const sizeCell = el("div", "", img.fileSize || "-");
      sizeCell.style.cssText = "text-align:right;color:#cbd5e1;font-size:12.5px;";
      const elpVal = (img.elapsed !== "" && img.elapsed !== null && img.elapsed !== undefined && !Number.isNaN(Number(img.elapsed))) ? `${Math.round(Number(img.elapsed))}s` : "-";
      const elpCell = el("div", "", elpVal);
      elpCell.style.cssText = "text-align:right;color:#94a3b8;font-size:12.5px;";
      const timeCell = el("div", "", this._shortTime(img.time));
      timeCell.style.cssText = "text-align:right;color:#94a3b8;font-size:12px;";

      const acts = div("");
      acts.style.cssText = "display:flex;align-items:center;justify-content:center;gap:4px;";
      const mkAct = (txt, title, color, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = txt;
        b.title = title;
        b.style.cssText = `padding:2px 6px;border-radius:5px;border:1px solid ${color};background:rgba(15,23,42,0.7);color:${color};font-size:11.5px;cursor:pointer;font-weight:600;`;
        b.onclick = (e) => { e.stopPropagation(); fn(); };
        return b;
      };
      const onCmp = ids.includes(img.id);
      acts.append(
        mkAct("词", "复制提示词", "#93c5fd", () => this._copyImagePrompt(img)),
        mkAct("LoRA", "复制 LoRA", "#c4b5fd", () => this._copyImageLoras(img)),
        mkAct(onCmp ? "✓" : "比", "加入/移出对比", onCmp ? "#60a5fa" : "#cbd5e1", () => {
          const i = ids.indexOf(img.id);
          if (i >= 0) ids.splice(i, 1);
          else if (ids.length < 4) ids.push(img.id);
          this._render();
          this._syncCompareDrawer();
        }),
      );
      row.append(chk, nameCell, resCell, sizeCell, elpCell, timeCell, acts);
      wrap.appendChild(row);
    }
    host.appendChild(wrap);
  }

  _compareIds() {
    if (!Array.isArray(window.__buchiCompareIds)) window.__buchiCompareIds = [];
    return window.__buchiCompareIds;
  }

  _attachCompareBtn(card, img, hostEl = null) {
    const ids = this._compareIds();
    const on = ids.includes(img.id);
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = on ? "✓对比" : "对比";
    b.title = "加入/移出对比（最多 4 张）";
    b.style.cssText = hostEl
      ? `height:24px;font-size:12px;padding:0 8px;border-radius:6px;cursor:pointer;border:1px solid ${on ? "#6c8eff" : "rgba(255,255,255,0.25)"};background:${on ? "#4c6ef5" : "rgba(0,0,0,0.65)"};color:#fff;white-space:nowrap;`
      : `position:absolute;top:6px;right:6px;z-index:3;font-size:12px;padding:3px 8px;border-radius:6px;cursor:pointer;border:1px solid ${on ? "#6c8eff" : "rgba(255,255,255,0.25)"};background:${on ? "#4c6ef5" : "rgba(0,0,0,0.6)"};color:#fff;`;
    b.onclick = (e) => {
      e.stopPropagation();
      const i = ids.indexOf(img.id);
      if (i >= 0) ids.splice(i, 1);
      else {
        // 如果当前右侧正在单图预览另一张图，自动把第一张图也一并加入对比（与 LoRA 管理一致）
        if (this._openedKind === "single" && this._openedId && this._openedId !== img.id && !ids.includes(this._openedId)) {
          if (ids.length < 4) ids.push(this._openedId);
        }
        if (ids.length >= 4) { toast("最多对比 4 张", "info"); return; }
        ids.push(img.id);
      }
      toast(`对比：${ids.length} 张`, "success");
      this._render();
      this._syncCompareDrawer();
    };
    if (hostEl) {
      hostEl.appendChild(b);
    } else {
      const cover = card.querySelector(".buchi-bf-mgr-cover") || card;
      cover.style.position = "relative";
      cover.appendChild(b);
    }
  }

  _renderCompare() {
    this._renderGroupTabs();
    const dims = [
      ["none", "无"],
      ["series", "模型系列"],
      ["model", "模型名称"],
      ["lora", "LoRA"],
      ["steps", "步数"],
      ["cfg", "CFG"],
      ["sampler", "采样器"],
      ["wf", "工作流"],
      ["prompt", "提示词"],
      ["seed", "Seed"],
    ];
    const bar = div("buchi-bf-mgr-toolbar");
    bar.style.cssText = "position:sticky;top:0;z-index:10;display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;padding:6px 10px;background:var(--bf-bg-2);border:1px solid var(--bf-border);border-radius:8px;";
    const baseImgs = this._filterByGroup(this._images);
    const getDimCands = (dim) => {
      const m = new Map();
      for (const im of baseImgs) {
        for (const k of this._dimKeys(im, dim)) {
          if (k && k !== "未解析" && k !== "无") m.set(k, (m.get(k) || 0) + 1);
        }
      }
      return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
    };
    const mkSel = (label, cur, curVal, onChangeDim, onChangeVal) => {
      const w = div("");
      w.style.cssText = "display:flex;align-items:center;gap:4px;";
      w.appendChild(el("span", "", label));
      const s = document.createElement("select");
      s.className = "buchi-bf-input";
      s.style.cssText = "height:26px;padding:0 6px;font-size:12px;width:96px;";
      dims.forEach(([v, t]) => {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = t;
        if (v === cur) o.selected = true;
        s.appendChild(o);
      });
      s.onchange = () => { onChangeDim(s.value); this._render(); };
      w.appendChild(s);

      if (cur !== "none") {
        const useFolderPop = cur === "model" || cur === "lora" || cur === "wf";
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "buchi-bf-input";
        inp.style.cssText = "height:26px;padding:0 8px;font-size:12px;width:150px;";
        inp.placeholder = useFolderPop ? "全部（选目录/具体项）" : "全部（输关键词）";
        inp.value = curVal || "";
        const dlId = `buchi-xy-dl-${cur}-${Math.random().toString(36).slice(2, 6)}`;
        if (!useFolderPop) {
          const dl = document.createElement("datalist");
          dl.id = dlId;
          for (const [k] of getDimCands(cur).slice(0, 60)) {
            const o = document.createElement("option");
            o.value = k;
            dl.appendChild(o);
          }
          w.appendChild(dl);
          inp.setAttribute("list", dlId);
        }
        inp.onchange = () => { onChangeVal(inp.value.trim()); this._render(); };
        inp.onkeydown = (e) => {
          if (e.key === "Enter") {
            this._closeFilterPopup?.();
            onChangeVal(inp.value.trim());
            this._render();
          }
        };
        w.appendChild(inp);

        if (useFolderPop) {
          const openPop = () => {
            const cands = getDimCands(cur);
            const kw = inp.value === (curVal || "") ? "" : inp.value;
            this._openFolderFilterPopup(w, cur, cands, curVal || "", kw, (picked) => {
              onChangeVal(picked);
              this._render();
            });
          };
          inp.onfocus = () => openPop();
          inp.onclick = (e) => { e.stopPropagation(); openPop(); };
          inp.oninput = () => {
            const pop = document.getElementById("buchi-img-filter-popup");
            if (pop && typeof pop._updateFilter === "function") pop._updateFilter(inp.value);
            else openPop();
          };
          const dropBtn = document.createElement("button");
          dropBtn.type = "button";
          dropBtn.textContent = "▾";
          dropBtn.title = "按本地目录或具体项选择";
          dropBtn.style.cssText = "background:transparent;border:none;color:#94a3b8;font-size:12px;cursor:pointer;padding:0 2px;line-height:1;";
          dropBtn.onclick = (e) => { e.stopPropagation(); openPop(); };
          w.appendChild(dropBtn);
        }
      }
      return w;
    };
    const swapBtn = btn("buchi-bf-pill", "⇄ 互换 X/Y");
    swapBtn.onclick = () => {
      const td = this._xyX; this._xyX = this._xyY; this._xyY = td;
      const tv = this._xyXVal; this._xyXVal = this._xyYVal; this._xyYVal = tv;
      this._render();
    };
    bar.append(
      mkSel("X 轴（列）:", this._xyX, this._xyXVal, v => { this._xyX = v; this._xyXVal = ""; }, v => { this._xyXVal = v; }),
      mkSel("Y 轴（行）:", this._xyY, this._xyYVal, v => { this._xyY = v; this._xyYVal = ""; }, v => { this._xyYVal = v; }),
      swapBtn
    );
    this.el.appendChild(bar);
    // 「清空 / 刷新」上移到二级栏右侧
    this._appendSubBarActions(() => {
      this._timeFilter = "all";
      this._groupFilter = "all";
      this._xyX = "model";
      this._xyY = "lora";
      this._xyXVal = "";
      this._xyYVal = "";
      this._render();
    });

    const matchAxisKey = (key, val) => {
      const q = String(val || "").trim().toLowerCase();
      if (!q) return true;
      const kl = String(key || "").toLowerCase();
      return kl.includes(q);
    };
    const imgs = baseImgs.filter((img) => {
      const xOk = !this._xyXVal || this._dimKeys(img, this._xyX).some(k => matchAxisKey(k, this._xyXVal));
      const yOk = !this._xyYVal || this._dimKeys(img, this._xyY).some(k => matchAxisKey(k, this._xyYVal));
      return xOk && yOk;
    });
    if (!imgs.length) {
      const tip = div("");
      tip.style.cssText = "padding:32px;text-align:center;opacity:.65;font-size:13px;";
      tip.textContent = this._loading ? "正在加载图片..." : "当前 X/Y 筛选条件下暂无匹配图片";
      this.el.appendChild(tip);
      return;
    }

    const xKeys = [], yKeys = [];
    const xSet = new Set(), ySet = new Set();
    for (const img of imgs) {
      for (const k of this._dimKeys(img, this._xyX)) {
        if (!matchAxisKey(k, this._xyXVal)) continue;
        if (!xSet.has(k) && xKeys.length < 16) { xSet.add(k); xKeys.push(k); }
      }
      for (const k of this._dimKeys(img, this._xyY)) {
        if (!matchAxisKey(k, this._xyYVal)) continue;
        if (!ySet.has(k) && yKeys.length < 16) { ySet.add(k); yKeys.push(k); }
      }
    }

    const topScroll = div("");
    topScroll.style.cssText = "overflow-x:auto;overflow-y:hidden;height:12px;margin-bottom:4px;";
    const topInner = div("");
    topInner.style.height = "1px";
    topScroll.appendChild(topInner);

    const wrap = div("");
    wrap.style.cssText = "overflow:auto;border:1px solid var(--bf-border);border-radius:8px;background:#0d0f15;";
    const tbl = document.createElement("table");
    tbl.style.cssText = "border-collapse:collapse;width:100%;font-size:12px;";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    hr.innerHTML = `<th style="padding:8px;border:1px solid rgba(255,255,255,0.08);background:#171b26;color:#94a3b8;min-width:110px;">Y \\ X</th>` +
      xKeys.map(xk => `<th style="padding:8px;border:1px solid rgba(255,255,255,0.08);background:#171b26;color:#e2e8f0;min-width:140px;max-width:180px;word-break:break-all;">${xk}</th>`).join("");
    thead.appendChild(hr);
    tbl.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const yk of yKeys) {
      const tr = document.createElement("tr");
      const th = document.createElement("td");
      th.style.cssText = "padding:8px;border:1px solid rgba(255,255,255,0.08);background:#151923;color:#e2e8f0;font-weight:600;word-break:break-all;";
      th.textContent = yk;
      tr.appendChild(th);

      for (const xk of xKeys) {
        const td = document.createElement("td");
        td.style.cssText = "padding:6px;border:1px solid rgba(255,255,255,0.06);vertical-align:top;text-align:center;";
        const hit = imgs.filter(img => this._dimKeys(img, this._xyX).includes(xk) && this._dimKeys(img, this._xyY).includes(yk));
        if (hit.length) {
          const im = hit[0];
          td.innerHTML = `<div style="position:relative;cursor:pointer;border-radius:6px;overflow:hidden;aspect-ratio:3/4;background:#111;">
            <img src="${im.url}" loading="lazy" style="width:100%;height:100%;object-fit:cover;" />
            ${hit.length > 1 ? `<span style="position:absolute;right:4px;bottom:4px;background:rgba(0,0,0,.7);padding:1px 6px;border-radius:4px;font-size:11px;">${hit.length}张</span>` : ""}
          </div>`;
          td.firstChild.onclick = () => this._toggleImageOpen(im);
          this._attachCompareBtn(td.firstChild, im);
        } else {
          td.innerHTML = `<span style="opacity:.25;font-size:11px;">—</span>`;
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    this.el.append(topScroll, wrap);
    requestAnimationFrame(() => { topInner.style.width = `${tbl.scrollWidth}px`; });
    topScroll.addEventListener("scroll", () => { wrap.scrollLeft = topScroll.scrollLeft; });
    wrap.addEventListener("scroll", () => { topScroll.scrollLeft = wrap.scrollLeft; });
  }

  _renderCompareOld() {
    const hdr = div("buchi-bf-section-head");
    const pills = div("buchi-bf-mgr-pills");
    [["slider", "左右卷帘对比"], ["side2", "2 图并排同步"], ["side4", "4 图网格对比"]].forEach(([id, label]) => {
      const p = btn("buchi-bf-pill" + (this._compareMode === id ? " active" : ""), label);
      p.onclick = () => { this._compareMode = id; this._render(); };
      pills.appendChild(p);
    });
    hdr.appendChild(pills);
    this.el.appendChild(hdr);

    // 对比画布区
    const stage = div("buchi-bf-card");
    if (this._compareMode === "slider") {
      stage.innerHTML = `
        <div class="buchi-bf-slider-stage">
          <div class="buchi-bf-slider-half left"><span>图 A · ${SAMPLE_IMAGES[0].name}</span><small>${SAMPLE_IMAGES[0].model}</small></div>
          <div class="buchi-bf-slider-divider"><span>⇄</span></div>
          <div class="buchi-bf-slider-half right"><span>图 B · ${SAMPLE_IMAGES[1].name}</span><small>${SAMPLE_IMAGES[1].model}</small></div>
        </div>
      `;
    } else {
      const cols = this._compareMode === "side4" ? SAMPLE_IMAGES : SAMPLE_IMAGES.slice(0, 2);
      stage.innerHTML = `
        <div class="buchi-bf-grid-2">
          ${cols.map((x, idx) => `<div class="buchi-bf-compare-slot" style="background:${x.grad}">图 ${String.fromCharCode(65 + idx)} · ${x.name}<br><small>${x.model} · Seed ${x.seed}</small></div>`).join("")}
        </div>
      `;
    }
    this.el.appendChild(stage);

    // 参数差异高亮表
    const diff = div("buchi-bf-card");
    diff.innerHTML = `
      <div class="buchi-bf-section-title" style="margin-bottom:8px">🔍 参数差异高亮表</div>
      <table class="buchi-bf-table">
        <thead><tr><th>参数项</th><th>图 A (${SAMPLE_IMAGES[0].name})</th><th>图 B (${SAMPLE_IMAGES[1].name})</th></tr></thead>
        <tbody>
          <tr><td>底模</td><td>${SAMPLE_IMAGES[0].model}</td><td>${SAMPLE_IMAGES[1].model}</td></tr>
          <tr class="buchi-bf-diff-row"><td>Seed（不同）</td><td><b>${SAMPLE_IMAGES[0].seed}</b></td><td><b>${SAMPLE_IMAGES[1].seed}</b></td></tr>
          <tr class="buchi-bf-diff-row"><td>提示词关键词（不同）</td><td><b>translucent lotus petals</b></td><td><b>amber resin, studio rim light</b></td></tr>
        </tbody>
      </table>
    `;
    this.el.appendChild(diff);
  }

  _renderDetail() {
    const img = this._images.find(x => x.id === this._selectedId) || this._images[0];
    if (!img) {
      this.el.appendChild(el("div", "buchi-bf-section-title", "暂无图片"));
      return;
    }
    const hdr = div("buchi-bf-section-head");
    hdr.appendChild(el("div", "buchi-bf-section-title", `参数反查 · ${img.name}`));
    const back = btn("buchi-bf-btn", "← 返回图库");
    back.onclick = () => this.panel.navigate("images_gallery");
    hdr.appendChild(back);
    this.el.appendChild(hdr);

    const cols = div("buchi-bf-grid-2");
    const preview = div("buchi-bf-card");
    preview.innerHTML = img.url
      ? (this._isVideo(img)
          ? `<div style="text-align:center;"><video src="${img.url}" controls autoplay loop playsinline style="max-width:100%;max-height:420px;border-radius:8px;background:#000;"></video><div style="margin-top:6px;font-size:12px;opacity:.75;">${img.name} · 视频</div></div>`
          : `<div style="text-align:center;"><img src="${img.url}" style="max-width:100%;max-height:420px;border-radius:8px;object-fit:contain;" /><div style="margin-top:6px;font-size:12px;opacity:.75;">${img.name} · ${img.res}</div></div>`)
      : `<div class="buchi-bf-img-preview" style="background:${img.grad}"><span>${img.name}</span><small>${img.res} · ${img.wf}</small></div>`;
    const info = div("buchi-bf-card");
    const loraHtml = (img.loras && img.loras.length)
      ? img.loras.map(l => `<span class="buchi-bf-tag" style="margin-left:4px">${l}</span>`).join("")
      : `<span style="opacity:.6">无</span>`;
    info.innerHTML = `
      <div class="buchi-bf-kv"><span>生成时间</span><b>${img.time || img.group || "-"}</b></div>
      <div class="buchi-bf-kv"><span>所属工作流</span><b>${img.wf || "-"}</b></div>
      <div class="buchi-bf-kv"><span>分辨率</span><b>${img.res || "-"}</b></div>
      <div class="buchi-bf-kv"><span>底模</span><b>${img.model || "-"}</b></div>
      <div class="buchi-bf-kv"><span>LoRA</span><b style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px">${loraHtml}</b></div>
      <div class="buchi-bf-kv"><span>采样步数 / CFG</span><b>${img.steps} / ${img.cfg}</b></div>
      <div class="buchi-bf-kv"><span>采样器 / 调度</span><b>${img.sampler || "-"}</b></div>
      <div class="buchi-bf-kv"><span>Seed</span><b>${img.seed}</b></div>
      <div class="buchi-bf-form-row" style="margin-top:8px"><label>正向提示词（PNG Info 解析）</label><textarea class="buchi-bf-textarea" rows="3" readonly>${img.prompt || ""}</textarea></div>
      <div class="buchi-bf-form-row" style="margin-top:6px"><label>负向提示词</label><textarea class="buchi-bf-textarea" rows="2" readonly>${img.negPrompt || ""}</textarea></div>
      <div class="buchi-bf-form-row" style="margin-top:6px"><label>图片备注</label><textarea class="buchi-bf-textarea" data-role="img-note" rows="2" placeholder="输入对该图片的备注（如：光影不错、手部待修、可做参考等）...">${img.note || ""}</textarea></div>
    `;
    const noteEl = info.querySelector('[data-role="img-note"]');
    if (noteEl) {
      noteEl.addEventListener("input", () => { img.note = noteEl.value; });
      noteEl.addEventListener("blur", () => {
        img.note = noteEl.value;
        this._saveMeta(img.id, { tag: img.tag || "待选", note: img.note });
      });
    }
    const row = div("buchi-bf-btn-row");
    row.style.marginTop = "10px";
    const cp = btn("buchi-bf-btn", "复制提示词");
    cp.onclick = () => toast("已复制提示词", "success");
    const wf = btn("buchi-bf-btn", "提取工作流到画布");
    wf.onclick = () => toast("UI 演示：后续阶段接入工作流提取", "info");
    const note = btn("buchi-bf-btn primary", "给所用模型写笔记");
    note.onclick = () => this.panel.navigate("models_detail");
    row.append(cp, wf, note);
    info.appendChild(row);

    cols.append(preview, info);
    this.el.appendChild(cols);
  }

  _renderArchive() {
    this.el.appendChild(el("div", "buchi-bf-section-title", "筛选与归档（仅做分类标记 · 不删原文件）"));
    const kpi = div("buchi-bf-kpi-row");
    kpi.innerHTML = `
      <div class="buchi-bf-kpi"><span>全部图片</span><b>4 张</b></div>
      <div class="buchi-bf-kpi"><span>★ 精选</span><b style="color:#fbbf24">2 张</b></div>
      <div class="buchi-bf-kpi"><span>🕒 待选</span><b>1 张</b></div>
      <div class="buchi-bf-kpi"><span>🗑 废片标记</span><b>1 张</b></div>
    `;
    this.el.appendChild(kpi);

    const card = div("buchi-bf-card");
    const row = div("buchi-bf-btn-row");
    const exp = btn("buchi-bf-btn primary", "批量导出精选图");
    exp.onclick = () => toast("UI 演示：打包导出 2 张精选图", "success");
    const clr = btn("buchi-bf-btn", "清空废片标记");
    clr.onclick = () => toast("UI 演示：已清空废片标记（原文件未删除）", "info");
    row.append(exp, clr);
    card.appendChild(row);
    this.el.appendChild(card);
  }

  _drawerLeft() {
    const root = document.querySelector(".buchi-bf-root");
    if (root && root.classList.contains("is-collapsed")) return "64px";
    if (root) {
      const r = root.getBoundingClientRect();
      if (r.right > 0) return `${Math.round(r.right)}px`;
    }
    return "calc(58px + 50vw)";
  }

  // 抽屉顶边：与左侧主面板顶边齐平，收起时顶满屏幕顶部不留缝隙
  _drawerTop() {
    const root = document.querySelector(".buchi-bf-root");
    if (root && root.classList.contains("is-collapsed")) return 0;
    if (root) {
      const r = root.getBoundingClientRect();
      if (r.top >= 0) return Math.round(r.top);
    }
    return 0;
  }

  _openRightDetailDrawer(img) {
    const existing = document.getElementById("buchi-bf-right-img-drawer");
    this._selectedId = img.id;
    this._openedKind = "single";
    this._openedId = img.id;
    this._syncImgCardSel();

    const drawer = existing || document.createElement("div");
    drawer.id = "buchi-bf-right-img-drawer";
    const dt = this._drawerTop();
    drawer.style.cssText = [
      "position:fixed",
      `top:${dt}px`,
      `left:${this._drawerLeft()}`,
      "right:0",
      `height:calc(100vh - ${dt}px - 10px)`,
      "z-index:1205",
      "background:#13161f",
      "border-left:1px solid rgba(255,255,255,0.12)",
      "border-top:1px solid rgba(255,255,255,0.08)",
      "border-radius:10px 0 0 10px",
      "box-shadow:-8px 0 32px rgba(0,0,0,0.55)",
      "display:flex",
      "flex-direction:column",
      "color:#e2e8f0",
      "font-family:inherit",
      "box-sizing:border-box",
      "overflow:hidden",
    ].join(";");

    const hdr = div("");
    hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 12px;min-height:32px;box-sizing:border-box;border-bottom:1px solid rgba(255,255,255,0.08);background:#171b26;flex-shrink:0;";
    const relPath = String(img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : img.name) || "").replace(/\\/g, "/");
    const isAsset = !img.unsaved && relPath.startsWith("Buchi个人资产库/");
    const unsavedTag = img.unsaved
      ? `<span style="display:inline-block;margin-right:6px;padding:1px 7px;border-radius:5px;background:#f59e0b;color:#111827;font-size:11.5px;font-weight:700;vertical-align:middle;">未保存</span>`
      : isAsset
        ? `<span style="display:inline-block;margin-right:6px;padding:1px 7px;border-radius:5px;background:#10b981;color:#052e16;font-size:11.5px;font-weight:700;vertical-align:middle;">个人资产</span>`
        : "";
    let curRelPath = relPath;
    let curIsAsset = isAsset;
    const titleLeft = document.createElement("div");
    titleLeft.style.cssText = "flex:1;min-width:0;display:flex;align-items:center;gap:10px;";

    // 最左侧：红色马叉关闭按钮（放在黄色五角星左边，避免误触删除）
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "✕";
    closeBtn.title = "关闭大图预览";
    closeBtn.style.cssText = "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(248,113,113,0.75);background:rgba(220,38,38,0.24);color:#f87171;font-size:15px;font-weight:800;line-height:24px;text-align:center;cursor:pointer;flex-shrink:0;transition:all .15s;";
    closeBtn.onmouseenter = () => { closeBtn.style.background = "rgba(220,38,38,0.88)"; closeBtn.style.color = "#fff"; };
    closeBtn.onmouseleave = () => { closeBtn.style.background = "rgba(220,38,38,0.24)"; closeBtn.style.color = "#f87171"; };
    closeBtn.onclick = () => this._closeImgDrawer();
    titleLeft.appendChild(closeBtn);
    if (!img.unsaved) {
      const bigStar = document.createElement("button");
      bigStar.type = "button";
      const syncBigStar = () => {
        bigStar.textContent = curIsAsset ? "★" : "☆";
        bigStar.title = curIsAsset ? "已在资产库，点击移出" : "点击加入资产库";
        bigStar.style.cssText = curIsAsset
          ? "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(250,204,21,0.9);background:rgba(250,204,21,0.16);color:#facc15;font-size:18px;line-height:24px;text-align:center;cursor:pointer;flex-shrink:0;box-shadow:0 0 10px rgba(250,204,21,0.35);"
          : "width:26px;height:26px;padding:0;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(255,255,255,0.05);color:#cbd5e1;font-size:18px;line-height:24px;text-align:center;cursor:pointer;flex-shrink:0;";
      };
      syncBigStar();
      bigStar.onclick = async (ev) => {
        ev.stopPropagation();
        if (bigStar.disabled) return;
        bigStar.disabled = true;
        try {
          if (curIsAsset) {
            const r = await fetch("/buchi_mgr/assets/remove", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rel: curRelPath, rel_path: curRelPath }),
            });
            const d = await r.json().catch(() => ({}));
            if (d.ok) {
              curIsAsset = false;
              if (d.rel || d.new_rel) {
                curRelPath = String(d.rel || d.new_rel).replace(/\\/g, "/");
                img.rel = curRelPath; img.rel_path = curRelPath;
              }
              syncBigStar();
              toast("已移出资产库", "success");
              this._loadImages();
            } else {
              toast("移出失败：" + (d.error || ""), "error");
            }
          } else {
            const r = await fetch("/buchi_mgr/assets/add", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ filename: img.name, subfolder: img.subfolder || "", folder: "", rel_path: curRelPath, note: img.note || "", elapsed: img.elapsed ?? "" }),
            });
            const d = await r.json().catch(() => ({}));
            if (!d.ok) { toast("加入失败：" + (d.error || ""), "error"); return; }
            curIsAsset = true;
            curRelPath = String(d.rel || d.new_rel || `Buchi个人资产库/${img.name}`).replace(/\\/g, "/");
            img.rel = curRelPath;
            img.rel_path = curRelPath;
            img.subfolder = "Buchi个人资产库";
            syncBigStar();
            toast("已加入资产库", "success");
            this._loadImages();
          }
        } catch (e) {
          toast("操作失败：" + (e?.message || e), "error");
        } finally {
          bigStar.disabled = false;
        }
      };
      titleLeft.appendChild(bigStar);
    }
    const titleSpan = document.createElement("div");
    titleSpan.style.cssText = "flex:1;min-width:0;font-size:13.5px;font-weight:600;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    titleSpan.innerHTML = `${unsavedTag}${img.name}`;
    titleLeft.appendChild(titleSpan);
    hdr.appendChild(titleLeft);
    if (img.unsaved) {
      const saveTopBtn = btn("buchi-bf-pill active", "💾 保存到本地");
      saveTopBtn.style.cssText += ";background:#f59e0b;color:#111827;border-color:#f59e0b;font-weight:700;";
      saveTopBtn.onclick = async () => {
        saveTopBtn.disabled = true;
        saveTopBtn.textContent = "保存中…";
        const ok = await this._saveTempImage(img);
        if (ok) this._closeImgDrawer();
        else {
          saveTopBtn.disabled = false;
          saveTopBtn.textContent = "💾 保存到本地";
        }
      };
      hdr.appendChild(saveTopBtn);
    }
    // 中间操作区：左边 全复制/提示词/风格词/LoRA，中间 本地删除，右边 上一张/下一张
    hdr.style.position = "relative";
    const centerBar = document.createElement("div");
    centerBar.style.cssText = "position:absolute;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;z-index:2;";

    const mkCopyTopBtn = (label, title, borderCol, bgCol, textCol, hoverBg, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = title;
      b.style.cssText = `padding:2px 8px;border-radius:6px;border:1px solid ${borderCol};background:${bgCol};color:${textCol};font-size:11.5px;font-weight:700;line-height:1.4;cursor:pointer;transition:all .15s;white-space:nowrap;`;
      b.onmouseenter = () => { b.style.background = hoverBg; b.style.color = "#fff"; };
      b.onmouseleave = () => { b.style.background = bgCol; b.style.color = textCol; };
      b.onclick = (ev) => { ev.stopPropagation(); onClick(); };
      return b;
    };
    const copyWrap = document.createElement("div");
    copyWrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
    copyWrap.append(
      mkCopyTopBtn("全复制", "复制模型 + LoRA（含权重/触发词）+ 提示词（可粘贴到智能路由节点）", "rgba(52,211,153,0.65)", "rgba(16,185,129,0.22)", "#6ee7b7", "rgba(16,185,129,0.75)", () => this._copyImageAll(img)),
      mkCopyTopBtn("提示词", "复制正向提示词", "rgba(96,165,250,0.65)", "rgba(59,130,246,0.22)", "#93c5fd", "rgba(59,130,246,0.75)", () => this._copyImagePrompt(img)),
      mkCopyTopBtn("风格词", "复制从提示词中提取的风格提示词", "rgba(244,114,182,0.65)", "rgba(236,72,153,0.22)", "#f9a8d4", "rgba(236,72,153,0.75)", () => this._copyImageStylePrompt(img)),
      mkCopyTopBtn("LoRA", "复制 LoRA 组合（含权重与触发词，可到 LoRA 智能加载节点粘贴）", "rgba(167,139,250,0.65)", "rgba(139,92,246,0.22)", "#c4b5fd", "rgba(139,92,246,0.75)", () => this._copyImageLoras(img))
    );
    centerBar.appendChild(copyWrap);

    if (!img.unsaved) {
      const delImgBtn = document.createElement("button");
      delImgBtn.type = "button";
      delImgBtn.textContent = "🗑 本地删除";
      delImgBtn.title = "本地删除（移入系统回收站）";
      delImgBtn.style.cssText = "padding:2px 10px;border-radius:6px;border:1px solid rgba(248,113,113,0.65);background:rgba(127,29,29,0.45);color:#fecaca;font-size:11.5px;font-weight:700;line-height:1.4;cursor:pointer;transition:all .15s;letter-spacing:0.3px;white-space:nowrap;";
      delImgBtn.onmouseenter = () => { delImgBtn.style.background = "rgba(220,38,38,0.88)"; delImgBtn.style.color = "#fff"; };
      delImgBtn.onmouseleave = () => { delImgBtn.style.background = "rgba(127,29,29,0.45)"; delImgBtn.style.color = "#fecaca"; };
      delImgBtn.onclick = async () => {
        delImgBtn.disabled = true;
        try {
          const r = await fetch("/buchi_mgr/assets/delete_image", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rel: curRelPath, confirmed: true }),
          });
          const d = await r.json();
          if (!d.ok) throw new Error(d.error || "删除失败");
          toast("图片已删除", "success");
          this._closeImgDrawer();
          this._loadImages();
        } catch (e) {
          toast("删除失败：" + e.message, "error");
          delImgBtn.disabled = false;
        }
      };
      centerBar.appendChild(delImgBtn);
    }

    // 上一张 / 下一张翻页（支持点击与键盘方向键：左右逐张，上下跳上一行/下一行第一个，左侧列表同步跟随滚动）
    const navList = (this._getFilteredImages ? this._getFilteredImages() : this._images) || [];
    const curIdx = navList.findIndex((x) => x && x.id === img.id);

    const getGridCols = () => {
      const grid = this.el?.querySelector(".buchi-bf-mgr-grid");
      if (!grid) return 1;
      const tpl = window.getComputedStyle(grid).gridTemplateColumns || "";
      const cnt = tpl.split(/\s+/).filter((s) => s && s !== "none").length;
      return Math.max(1, cnt);
    };

    const syncLeftCardFollow = (targetId) => {
      if (!this.el || !targetId) return;
      const cards = this.el.querySelectorAll(".buchi-bf-mgr-card[data-img-id]");
      let hit = null;
      cards.forEach((c) => {
        const isHit = c.dataset.imgId === targetId;
        c.classList.toggle("active", isHit);
        if (isHit) {
          c.style.outline = "2px solid #818cf8";
          c.style.outlineOffset = "-2px";
          hit = c;
        } else if (c.style.outline) {
          c.style.outline = "";
          c.style.outlineOffset = "";
        }
      });
      if (hit) {
        hit.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
    syncLeftCardFollow(img.id);

    const goToIndex = (nextIdx, dirHint) => {
      if (!navList.length || curIdx < 0) return;
      if (nextIdx < 0 || nextIdx >= navList.length) {
        toast(dirHint < 0 ? "已经是第一张了" : "已经是最后一张了", "info");
        return;
      }
      const nextImg = navList[nextIdx];
      this._openRightDetailDrawer(nextImg);
      syncLeftCardFollow(nextImg.id);
    };
    const goOffset = (delta) => goToIndex(curIdx + delta, delta);

    const mkNavBtn = (label, title, delta, disabled) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = title;
      b.disabled = disabled;
      b.style.cssText = `padding:2px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.38);background:rgba(30,41,59,0.72);color:${disabled ? "#64748b" : "#e2e8f0"};font-size:11.5px;font-weight:600;line-height:1.4;cursor:${disabled ? "not-allowed" : "pointer"};transition:all .15s;white-space:nowrap;opacity:${disabled ? "0.55" : "1"};`;
      if (!disabled) {
        b.onmouseenter = () => { b.style.background = "rgba(59,130,246,0.35)"; b.style.borderColor = "rgba(96,165,250,0.75)"; b.style.color = "#fff"; };
        b.onmouseleave = () => { b.style.background = "rgba(30,41,59,0.72)"; b.style.borderColor = "rgba(148,163,184,0.38)"; b.style.color = "#e2e8f0"; };
      }
      b.onclick = () => goOffset(delta);
      return b;
    };
    const navWrap = document.createElement("div");
    navWrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
    navWrap.append(
      mkNavBtn("‹ 上一张", "上一张（← 逐张 / ↑ 上一行第一个）", -1, curIdx <= 0),
      mkNavBtn("下一张 ›", "下一张（→ 逐张 / ↓ 下一行第一个）", 1, curIdx < 0 || curIdx >= navList.length - 1)
    );
    centerBar.appendChild(navWrap);
    hdr.appendChild(centerBar);

    if (this._drawerKeyHandler) {
      window.removeEventListener("keydown", this._drawerKeyHandler, true);
    }
    this._drawerKeyHandler = (e) => {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (!document.getElementById("buchi-bf-right-img-drawer")) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        goToIndex(curIdx - 1, -1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        goToIndex(curIdx + 1, 1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        const cols = getGridCols();
        const nextRowFirst = (Math.floor(curIdx / cols) + 1) * cols;
        if (nextRowFirst < navList.length) goToIndex(nextRowFirst, 1);
        else if (curIdx < navList.length - 1) goToIndex(navList.length - 1, 1);
        else toast("已经是最后一行了", "info");
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const cols = getGridCols();
        const curRow = Math.floor(curIdx / cols);
        if (curRow > 0) goToIndex((curRow - 1) * cols, -1);
        else if (curIdx > 0) goToIndex(0, -1);
        else toast("已经是第一张了", "info");
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this._closeImgDrawer();
      }
    };
    window.addEventListener("keydown", this._drawerKeyHandler, true);

    const body = div("");
    body.style.cssText = "flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) clamp(420px,44%,560px);box-sizing:border-box;";

    const loraItems = (img.loraItems && img.loraItems.length)
      ? img.loraItems.filter(x => x && x.name && String(x.name).toLowerCase() !== "none")
      : (img.loras || []).filter(l => l && String(l).toLowerCase() !== "none").map(l => ({ name: l, strength: "" }));
    const coverBtnHtml = (kind, name) => {
      const safe = String(name || "").replace(/"/g, "&quot;");
      if (!safe || safe === "-" || safe === "未解析" || img.unsaved) return "";
      return `<button type="button" data-cover-kind="${kind}" data-cover-name="${safe}" title="点击将当前图片设为该${kind === "workflow" ? "工作流" : kind === "model" ? "模型" : "LoRA"}的封面（灰=无封面，彩=已有封面）" style="padding:1px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.32);background:rgba(255,255,255,0.06);color:#94a3b8;font-size:11.5px;font-weight:600;cursor:pointer;flex-shrink:0;transition:all .15s;">封面</button>`;
    };

    const parts = String(img.res || "").split(/[×x]/);
    const isLandscape = Number(parts[0] || 0) > Number(parts[1] || 0);

    const loraListStyle = isLandscape
      ? "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;width:100%;"
      : "display:flex;flex-direction:column;gap:5px;width:100%;";
    const loraSection = loraItems.length
      ? `<div style="padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
          <div style="font-size:13px;color:#94a3b8;margin-bottom:5px;">LoRA (${loraItems.length})</div>
          <div style="${loraListStyle}">
            ${loraItems.map((it, idx) => `<div data-res-kind="lora" data-res-name="${String(it.name || "").replace(/"/g, "&quot;")}" title="点击查看 LoRA 详情：${String(it.name || "").replace(/"/g, "&quot;")}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:6px;padding:5px 8px;font-size:12.5px;line-height:1.35;cursor:pointer;transition:border-color .15s,background .15s;">
              <span style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
                ${coverBtnHtml("lora", it.name)}
                <span style="color:#818cf8;font-weight:700;flex-shrink:0;">#${idx + 1}</span>
                <span style="color:#f1f5f9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${it.name}</span>
              </span>
              ${it.strength !== "" && it.strength !== undefined ? `<span style="color:#38bdf8;font-weight:600;flex-shrink:0;font-size:12px;background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.28);border-radius:4px;padding:1px 6px;">${it.strength}</span>` : ""}
            </div>`).join("")}
          </div>
        </div>`
      : `<div style="display:flex;align-items:center;gap:12px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.06);font-size:13.5px;"><span style="color:#94a3b8;">LoRA</span><span style="opacity:.6;color:#cbd5e1;">无</span></div>`;

    const kvCell = (k, v) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);min-width:0;">
        <span style="font-size:12px;color:#94a3b8;white-space:nowrap;flex-shrink:0;">${k}</span>
        <b title="${String(v ?? "").replace(/"/g, "&quot;")}" style="color:#f1f5f9;font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">${v}</b>
      </div>`;

    const info = div("buchi-bf-card");
    info.style.padding = "12px 14px";
    info.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:6px 10px;border-radius:8px;border:1px solid rgba(251,191,36,0.45);background:rgba(251,191,36,0.06);">
        <label style="font-size:13px;font-weight:700;color:#fbbf24;white-space:nowrap;flex-shrink:0;margin:0;">📝 图片备注</label>
        <input type="text" data-role="drawer-note" value="${String(img.note || "").replace(/"/g, "&quot;")}" placeholder="输入备注..." style="flex:1;min-width:0;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(251,191,36,0.28);background:rgba(15,17,23,0.75);color:#f1f5f9;font-size:13px;outline:none;" />
      </div>
      <div style="${isLandscape ? "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:6px;" : ""}">
        <div style="display:flex;align-items:center;gap:8px;${isLandscape ? "" : "margin-bottom:6px;"}padding:6px 9px;border-radius:7px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.08);min-width:0;">
          ${coverBtnHtml("workflow", img.wf)}
          <span style="font-size:12.5px;color:#94a3b8;white-space:nowrap;flex-shrink:0;">工作流</span>
          <b title="${String(img.wf || "-").replace(/"/g, "&quot;")}" style="flex:1;min-width:0;color:#f1f5f9;font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${img.wf || "-"}</b>
        </div>
        <div data-res-kind="model" data-res-name="${String(img.model || "").replace(/"/g, "&quot;")}" title="点击查看底模详情" style="display:flex;align-items:center;gap:8px;${isLandscape ? "" : "margin-bottom:6px;"}padding:6px 9px;border-radius:7px;background:rgba(99,102,241,0.08);border:1px solid rgba(99,102,241,0.32);min-width:0;cursor:pointer;transition:background .15s;">
          ${coverBtnHtml("model", img.model)}
          <span style="font-size:12.5px;color:#a5b4fc;white-space:nowrap;flex-shrink:0;">大模型 ↗</span>
          <b title="${String(img.model || "-").replace(/"/g, "&quot;")}" style="flex:1;min-width:0;color:#f1f5f9;font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${img.model || "-"}</b>
        </div>
      </div>
      ${loraSection}
      <div class="buchi-bf-form-row" style="margin-top:8px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
          <label style="font-size:14px;color:#93c5fd;font-weight:600;margin:0;">正向提示词</label>
          <button type="button" data-role="copy-prompt-btn" style="padding:1px 8px;border-radius:4px;border:1px solid rgba(96,165,250,0.55);background:rgba(96,165,250,0.14);color:#93c5fd;font-size:12px;font-weight:600;cursor:pointer;line-height:1.4;">复制</button>
        </div>
        <textarea class="buchi-bf-textarea" style="font-size:14px;line-height:1.55;${isLandscape ? "min-height:84px;" : "min-height:260px;"}resize:vertical;" rows="${isLandscape ? 4 : 13}" readonly>${img.prompt || ""}</textarea>
      </div>
      <div class="buchi-bf-form-row" style="margin-top:8px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
          <label style="font-size:14px;color:#f9a8d4;font-weight:600;margin:0;">风格提示词</label>
          <button type="button" data-role="copy-style-btn" style="padding:1px 8px;border-radius:4px;border:1px solid rgba(244,114,182,0.55);background:rgba(244,114,182,0.14);color:#f9a8d4;font-size:12px;font-weight:600;cursor:pointer;line-height:1.4;">复制</button>
        </div>
        <textarea class="buchi-bf-textarea" style="font-size:13.5px;line-height:1.5;${isLandscape ? "min-height:62px;" : "min-height:145px;"}border-color:rgba(244,114,182,0.28);resize:vertical;" rows="${isLandscape ? 3 : 7}" readonly placeholder="未识别到独立风格词">${this._extractStylePrompt(img.prompt || "")}</textarea>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:5px;margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.06);">
        ${kvCell("时间", img.time || img.group || "-")}
        ${kvCell("分辨率", img.res || "-")}
        ${kvCell("步数/CFG", `${img.steps} / ${img.cfg}`)}
        ${kvCell("采样器", img.sampler || "-")}
        ${kvCell("Seed", img.seed)}
      </div>
      <div class="buchi-bf-form-row" style="margin-top:8px"><label style="font-size:13px;color:#94a3b8;">负向提示词</label><textarea class="buchi-bf-textarea" style="font-size:13px;line-height:1.45;resize:vertical;" rows="${img.negPrompt ? 2 : 1}" readonly>${img.negPrompt || ""}</textarea></div>
    `;
    const copyPromptDrawerBtn = info.querySelector('[data-role="copy-prompt-btn"]');
    if (copyPromptDrawerBtn) {
      copyPromptDrawerBtn.onclick = () => this._copyImagePrompt(img);
    }
    const copyStyleDrawerBtn = info.querySelector('[data-role="copy-style-btn"]');
    if (copyStyleDrawerBtn) {
      copyStyleDrawerBtn.onclick = () => this._copyImageStylePrompt(img);
    }
    const noteEl = info.querySelector('[data-role="drawer-note"]');
    if (noteEl) {
      noteEl.addEventListener("input", () => { img.note = noteEl.value; });
      noteEl.addEventListener("blur", () => {
        img.note = noteEl.value;
        this._saveMeta(img.id, { tag: img.tag || "待选", note: img.note });
      });
    }



    const viewer = this._buildZoomGrid([img], 1);
    viewer.style.position = "relative";

    // 点击底模或 LoRA 时，在原图片显示区域（viewer）直接挂载与 LoRA管理/模型管理 完全一致的 detail.js 完整详情面板
    let activeResKey = "";
    const _matchResourceItem = async (kind, cleanName) => {
      const cacheKey = kind === "lora" ? "_loraListCache" : "_modelListCache";
      let list = window.__BUCHI_RES_CACHE__?.[cacheKey];
      if (!Array.isArray(list)) {
        try {
          const ep = kind === "lora" ? "/buchi_mgr/loras/list" : "/buchi_mgr/models/list";
          const r = await fetch(ep);
          const d = await r.json().catch(() => ({}));
          list = kind === "lora" ? (d.loras || d.items || []) : (d.models || d.items || []);
          window.__BUCHI_RES_CACHE__ = window.__BUCHI_RES_CACHE__ || {};
          window.__BUCHI_RES_CACHE__[cacheKey] = list;
        } catch (_) { list = []; }
      }
      const norm = (s) => String(s || "").replace(/\\/g, "/").replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, "").toLowerCase();
      const target = norm(cleanName);
      const targetBase = target.split("/").pop();
      return list.find((it) => {
        const id = norm(it.id || it.rel || it.name || it.stem);
        const base = id.split("/").pop();
        return id === target || base === targetBase || norm(it.stem) === targetBase;
      }) || list.find((it) => {
        const id = norm(it.id || it.rel || it.name || it.stem);
        return targetBase && id.includes(targetBase);
      }) || null;
    };

    const showResourceOverlay = async (kind, name) => {
      const cleanName = String(name || "").trim();
      if (!cleanName || cleanName === "-" || cleanName === "未解析") return;
      const key = `${kind}:${cleanName}`;
      const old = viewer.querySelector(".buchi-res-inline-overlay");
      if (old) {
        old.remove();
        if (activeResKey === key) { activeResKey = ""; return; }
      }
      activeResKey = key;
      const ov = document.createElement("div");
      ov.className = "buchi-res-inline-overlay";
      ov.style.cssText = "position:absolute;inset:0;z-index:20;background:#14171e;display:flex;flex-direction:column;overflow:hidden;color:#e2e8f0;";
      ["wheel", "mousedown", "click"].forEach((evName) => ov.addEventListener(evName, (e) => e.stopPropagation()));

      const topBar = document.createElement("div");
      topBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 14px;border-bottom:1px solid #232833;background:#171b23;flex:0 0 auto;";
      topBar.innerHTML = `<span style="padding:2px 8px;border-radius:6px;font-size:12px;font-weight:700;background:${kind === "lora" ? "rgba(167,139,250,0.22)" : "rgba(56,189,248,0.22)"};color:${kind === "lora" ? "#c4b5fd" : "#7dd3fc"};">${kind === "lora" ? "LoRA 详情" : "模型详情"}</span>`;
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.textContent = "← 返回看图";
      backBtn.style.cssText = "padding:4px 10px;border-radius:6px;border:1px solid rgba(148,163,184,0.3);background:rgba(255,255,255,0.06);color:#e2e8f0;font-size:12.5px;font-weight:600;cursor:pointer;";
      backBtn.onclick = () => { ov.remove(); activeResKey = ""; };
      topBar.appendChild(backBtn);
      ov.appendChild(topBar);

      const host = document.createElement("div");
      host.style.cssText = "flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden;";
      host.innerHTML = `<div style="padding:18px;color:#94a3b8;font-size:13.5px;">正在加载${kind === "lora" ? " LoRA " : "模型"}详情…</div>`;
      ov.appendChild(host);
      viewer.appendChild(ov);

      try {
        const [matched, { renderItemDetail }] = await Promise.all([
          _matchResourceItem(kind, cleanName),
          import("./detail.js"),
        ]);
        const targetId = matched ? (kind === "lora" ? (matched.id || matched.rel) : (matched.rel || matched.id)) : cleanName;
        const fallback = matched || { id: cleanName, rel: cleanName, stem: cleanName, name: cleanName };
        const viewInst = this.panel?._viewInstances?.[kind === "lora" ? "loras_list" : "models_list"];
        host.innerHTML = "";
        renderItemDetail(host, {
          kind,
          id: targetId,
          fallback,
          onClose: () => { ov.remove(); activeResKey = ""; },
          onEdit: (item) => {
            if (viewInst && typeof viewInst._openEditor === "function") {
              viewInst._openEditor(item || fallback);
            } else {
              toast("请点击下方备注框直接编辑并失焦自动保存", "info");
            }
          },
          onSaved: () => {
            if (window.__BUCHI_RES_CACHE__) delete window.__BUCHI_RES_CACHE__[kind === "lora" ? "_loraListCache" : "_modelListCache"];
          },
        });
      } catch (e) {
        host.innerHTML = `<div style="padding:18px;color:#f87171;font-size:13.5px;">加载详情失败：${e.message || e}</div>`;
      }
    };

    const markCoverBtnActive = (btnEl) => {
      btnEl.style.background = "linear-gradient(135deg,#38bdf8,#a855f7)";
      btnEl.style.borderColor = "rgba(125,211,252,0.85)";
      btnEl.style.color = "#ffffff";
      btnEl.style.boxShadow = "0 0 8px rgba(56,189,248,0.38)";
    };
    const coverBtns = Array.from(info.querySelectorAll("[data-cover-kind]"));
    coverBtns.forEach((cb) => {
      const cKind = cb.dataset.coverKind;
      const cName = cb.dataset.coverName;
      // 异步检测是否已有封面：有则自动点亮为彩色
      (async () => {
        try {
          if (cKind === "workflow") {
            const r = await fetch("/buchi_mgr/workflows/list");
            const d = await r.json().catch(() => ({}));
            const list = d.workflows || d.items || [];
            const low = String(cName || "").toLowerCase();
            const hit = list.find((w) => {
              const n = String(w.name || w.rel || w.id || "").toLowerCase();
              return n === low || n.replace(/\.json$/i, "") === low || n.endsWith("/" + low) || n.endsWith("/" + low + ".json");
            });
            if (hit && (hit.hasCover || hit.coverUrl || hit.cover)) markCoverBtnActive(cb);
          } else {
            const hit = await _matchResourceItem(cKind, cName);
            if (hit && (hit.hasCover || hit.coverUrl)) markCoverBtnActive(cb);
          }
        } catch (_) {}
      })();
      cb.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        cb.disabled = true;
        const oldText = cb.textContent;
        cb.textContent = "…";
        try {
          if (cKind === "workflow") {
            const r = await fetch("/buchi_mgr/workflows/set_cover", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ workflow_name: cName, image_rel: relPath }),
            });
            const d = await r.json().catch(() => ({}));
            if (!d.ok) throw new Error(d.error || "设置失败");
            markCoverBtnActive(cb);
            toast(`已设为工作流「${d.workflow || cName}」的封面`, "success");
          } else {
            const hit = await _matchResourceItem(cKind, cName);
            const targetRel = hit ? (hit.rel || hit.id || cName) : cName;
            const r = await fetch("/buchi_mgr/resource/set_cover", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind: cKind, rel: targetRel, name: cName, image_rel: relPath }),
            });
            const d = await r.json().catch(() => ({}));
            if (!d.ok) throw new Error(d.error || "设置失败（如刚更新请先重启 ComfyUI）");
            markCoverBtnActive(cb);
            if (window.__BUCHI_RES_CACHE__) delete window.__BUCHI_RES_CACHE__[cKind === "lora" ? "_loraListCache" : "_modelListCache"];
            window.__BUCHI_COVER_VER__ = Date.now();
            window.dispatchEvent(new CustomEvent("buchi:data-changed", { detail: { kind: cKind, scope: "cover" } }));
            // 若中间正在展示该 LoRA/模型的详情面板，立刻重载详情以展示双图（C站图 + 我的实测）
            const curOv = viewer.querySelector(".buchi-res-inline-overlay");
            if (curOv && activeResKey === `${cKind}:${cName}`) {
              activeResKey = "";
              showResourceOverlay(cKind, cName);
            }
            toast(`已设为${cKind === "lora" ? "LoRA" : "模型"}「${cName}」的封面`, "success");
          }
        } catch (e) {
          toast("设为封面失败：" + (e.message || e), "error");
        } finally {
          cb.disabled = false;
          cb.textContent = oldText;
        }
      });
    });

    info.querySelectorAll("[data-res-kind]").forEach((el) => {
      el.addEventListener("click", () => {
        showResourceOverlay(el.dataset.resKind, el.dataset.resName);
      });
    });
    const side = div("");
    info.style.padding = "12px 14px";
    info.querySelectorAll('div[style*="font-size:15px"]').forEach(d => { d.style.fontSize = "13.5px"; });
    if (isLandscape) {
      body.style.cssText = "flex:1;min-height:0;display:flex;flex-direction:column;";
      viewer.style.flex = "1";
      side.style.cssText = "flex-shrink:0;max-height:36vh;overflow-y:auto;scrollbar-gutter:stable;padding:12px 16px 14px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(255,255,255,0.08);";
    } else {
      side.style.cssText = "overflow-y:auto;scrollbar-gutter:stable;padding:14px 16px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;border-left:1px solid rgba(255,255,255,0.08);";
    }
    side.append(info);
    body.append(viewer, side);
    drawer.replaceChildren(hdr, body);
    if (!existing) document.body.appendChild(drawer);
  }

  _drawerShell(titleHtml) {
    const existing = document.getElementById("buchi-bf-right-img-drawer");
    const drawer = existing || document.createElement("div");
    drawer.id = "buchi-bf-right-img-drawer";
    const dt2 = this._drawerTop();
    drawer.style.cssText = `position:fixed;top:${dt2}px;left:${this._drawerLeft()};right:0;height:calc(100vh - ${dt2}px - 10px);z-index:1205;background:#13161f;border-left:1px solid rgba(255,255,255,0.12);border-top:1px solid rgba(255,255,255,0.08);border-radius:10px 0 0 10px;box-shadow:-8px 0 32px rgba(0,0,0,0.55);display:flex;flex-direction:column;color:#e2e8f0;box-sizing:border-box;overflow:hidden;`;
    const hdr = div("");
    hdr.style.cssText = "display:flex;align-items:center;gap:8px;padding:10px 14px;min-height:46px;box-sizing:border-box;border-bottom:1px solid rgba(255,255,255,0.08);background:#171b26;flex-shrink:0;";
    // 清理旧的悬浮收起按钮（收起/展开已统一移至主面板顶栏右上角）
    const oldPin = document.getElementById("buchi-bf-compare-pin-toggle");
    if (oldPin) oldPin.remove();
    const tools = div("");
    tools.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
    if (titleHtml) {
      const t = div("");
      t.style.cssText = "font-size:13px;font-weight:600;flex-shrink:0;margin-right:4px;white-space:nowrap;";
      t.innerHTML = titleHtml;
      hdr.append(t, tools);
    } else {
      hdr.append(tools);
    }
    const body = div("");
    body.style.cssText = "flex:1;min-height:0;display:flex;flex-direction:column;";
    drawer.replaceChildren(hdr, body);
    if (!existing) document.body.appendChild(drawer);
    return { drawer, tools, body };
  }

  // 图片网格 + 滚轮缩放 / 拖动平移 / 双击复位（多图同步）
  _buildZoomGrid(list, cols, zoomCtrl) {
    const wrap = div("");
    const rows = Math.ceil(list.length / cols);
    wrap.style.cssText = `position:relative;min-height:0;height:100%;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));grid-template-rows:repeat(${rows},minmax(0,1fr));gap:4px;background:#0d0f15;padding:4px;`;
    const imgs = [];
    const boxes = [];
    list.forEach((x, i) => {
      const box = div("");
      const isVid = this._isVideo(x);
      box.style.cssText = `position:relative;overflow:hidden;min-height:0;background:#0a0c11;border-radius:6px;cursor:${isVid ? "default" : "grab"};`;
      let im;
      if (isVid) {
        im = document.createElement("video");
        im.src = x.url;
        im.controls = true;
        im.autoplay = true;
        im.loop = true;
        im.playsInline = true;
        im.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;";
      } else {
        im = document.createElement("img");
        im.src = x.url;
        im.draggable = false;
        im.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:center center;user-select:none;";
      }
      box.appendChild(im);
      if (list.length > 1) {
        const lab = document.createElement("span");
        lab.textContent = `${String.fromCharCode(65 + i)} · ${x.model || ""}`;
        lab.style.cssText = "position:absolute;left:6px;top:6px;z-index:2;background:rgba(0,0,0,.72);padding:4px 10px;border-radius:6px;font-size:14px;font-weight:600;max-width:calc(100% - 46px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        box.appendChild(lab);

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.textContent = "×";
        rmBtn.title = "从对比中移出这张图";
        rmBtn.style.cssText = "position:absolute;right:6px;top:6px;z-index:5;width:26px;height:26px;border-radius:6px;border:1px solid rgba(255,255,255,0.28);background:rgba(220,38,38,0.85);color:#fff;font-size:16px;font-weight:700;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;";
        rmBtn.onmousedown = (e) => e.stopPropagation();
        rmBtn.onclick = (e) => {
          e.stopPropagation();
          const ids = this._compareIds();
          const idx = ids.indexOf(x.id);
          if (idx >= 0) ids.splice(idx, 1);
          this._render();
          this._syncCompareDrawer();
        };
        box.appendChild(rmBtn);
      }
      imgs.push(im);
      boxes.push(box);
      wrap.appendChild(box);
    });
    this._attachZoom(boxes, imgs, null, zoomCtrl);
    const hint = document.createElement("span");
    hint.textContent = "滚轮缩放 · 拖动平移 · 双击复位";
    hint.style.cssText = "position:absolute;right:10px;bottom:8px;z-index:3;font-size:11px;opacity:.55;background:rgba(0,0,0,.5);padding:2px 8px;border-radius:5px;pointer-events:none;";
    wrap.appendChild(hint);
    return wrap;
  }

  _attachZoom(boxes, imgs, skipEl, zoomCtrl) {
    const states = imgs.map(() => ({ s: 1, x: 0, y: 0 }));
    const applyOne = (i) => {
      const st = states[i];
      imgs[i].style.transform = `translate(${st.x}px,${st.y}px) scale(${st.s})`;
    };
    const resetAll = () => {
      states.forEach((st, i) => { st.s = 1; st.x = 0; st.y = 0; applyOne(i); });
    };
    if (zoomCtrl) zoomCtrl.resetAll = resetAll;

    boxes.forEach((box, idx) => {
      const targetIndices = () => (zoomCtrl && !zoomCtrl.linked) ? [idx] : imgs.map((_, i) => i);
      box.addEventListener("wheel", (e) => {
        e.preventDefault();
        const r = box.getBoundingClientRect();
        const px = e.clientX - r.left - r.width / 2;
        const py = e.clientY - r.top - r.height / 2;
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        targetIndices().forEach(i => {
          const st = states[i];
          const ns = Math.max(1, Math.min(12, st.s * factor));
          st.x = px - (px - st.x) * (ns / st.s);
          st.y = py - (py - st.y) * (ns / st.s);
          st.s = ns;
          if (st.s === 1) { st.x = 0; st.y = 0; }
          applyOne(i);
        });
      }, { passive: false });
      box.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || (skipEl && skipEl.contains(e.target))) return;
        e.preventDefault();
        const idxs = targetIndices();
        const starts = idxs.map(i => ({ i, sx: e.clientX - states[i].x, sy: e.clientY - states[i].y }));
        box.style.cursor = "grabbing";
        const mv = (ev) => {
          starts.forEach(({ i, sx, sy }) => {
            states[i].x = ev.clientX - sx;
            states[i].y = ev.clientY - sy;
            applyOne(i);
          });
        };
        const up = () => { box.style.cursor = "grab"; window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); };
        window.addEventListener("mousemove", mv);
        window.addEventListener("mouseup", up);
      });
      box.addEventListener("dblclick", () => {
        targetIndices().forEach(i => { states[i].s = 1; states[i].x = 0; states[i].y = 0; applyOne(i); });
      });
    });
  }

  _syncCompareDrawer() {
    const ids = this._compareIds();
    const list = ids.map(id => this._images.find(x => x.id === id)).filter(Boolean);
    if (list.length >= 2) this._openCompareDrawer(list);
    else if (list.length === 1) this._openRightDetailDrawer(list[0]);
    else this._closeImgDrawer();
  }

  _openCompareDrawer(list) {
    if (!this._cmpMode) this._cmpMode = "slider";
    if (this._zoomLinked === undefined) this._zoomLinked = true;
    this._openedKind = "compare";
    this._openedId = null;
    const zoomCtrl = { linked: this._zoomLinked, resetAll: null };
    const { tools, body } = this._drawerShell("");
    const styleToolBtn = (b, accent) => {
      b.style.cssText = `padding:4px 10px;border-radius:6px;font-size:12px;border:1px solid ${accent === "red" ? "rgba(248,113,113,0.35)" : "rgba(255,255,255,0.14)"};background:${accent === "red" ? "rgba(248,113,113,0.1)" : "rgba(255,255,255,0.05)"};color:${accent === "red" ? "#fca5a5" : "#e2e8f0"};`;
    };
    if (list.length === 2) {
      [["slider", "滑杆"], ["side", "左右"]].forEach(([id, label]) => {
        const p = btn("buchi-bf-pill" + (this._cmpMode === id ? " active" : ""), label);
        styleToolBtn(p);
        p.onclick = () => { this._cmpMode = id; this._openCompareDrawer(list); };
        tools.appendChild(p);
      });
    }
    if (list.length >= 2 && !(list.length === 2 && this._cmpMode === "slider")) {
      const linkBtn = btn("buchi-bf-pill" + (this._zoomLinked ? " active" : ""), this._zoomLinked ? "🔗 联动放大" : "🔓 单独放大");
      styleToolBtn(linkBtn);
      linkBtn.onclick = () => {
        this._zoomLinked = !this._zoomLinked;
        zoomCtrl.linked = this._zoomLinked;
        linkBtn.textContent = this._zoomLinked ? "🔗 联动放大" : "🔓 单独放大";
        linkBtn.classList.toggle("active", this._zoomLinked);
      };
      tools.appendChild(linkBtn);
    }
    const rstZoomBtn = btn("buchi-bf-pill", "↺ 全部还原");
    styleToolBtn(rstZoomBtn);
    rstZoomBtn.onclick = () => { if (zoomCtrl.resetAll) zoomCtrl.resetAll(); };
    tools.appendChild(rstZoomBtn);
    const clr = btn("buchi-bf-pill", "清空对比");
    styleToolBtn(clr, "red");
    clr.onclick = () => { this._compareIds().length = 0; this._syncCompareDrawer(); this._render(); };
    tools.appendChild(clr);

    const stage = div("");
    stage.style.cssText = "flex:1;min-height:0;position:relative;";
    if (list.length === 2 && this._cmpMode === "slider") {
      const [a, b] = list;
      const box = div("");
      box.style.cssText = "position:absolute;inset:4px;overflow:hidden;background:#0a0c11;border-radius:6px;cursor:grab;";
      const mkMedia = (item) => {
        const isV = this._isVideo(item);
        const el = document.createElement(isV ? "video" : "img");
        el.src = item.url;
        el.draggable = false;
        if (isV) {
          el.muted = true;
          el.loop = true;
          el.autoplay = true;
          el.playsInline = true;
          el.preload = "auto";
        }
        el.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:center center;user-select:none;";
        return el;
      };
      const imB = mkMedia(b);
      const imA = mkMedia(a);
      const clip = div("");
      clip.style.cssText = "position:absolute;inset:0;clip-path:inset(0 50% 0 0);pointer-events:none;";
      clip.appendChild(imA);
      const handle = div("");
      handle.style.cssText = "position:absolute;top:0;bottom:0;left:50%;width:24px;margin-left:-12px;z-index:3;pointer-events:none;display:flex;justify-content:center;";
      handle.innerHTML = `<div style="width:2px;height:100%;background:#fff;box-shadow:0 0 6px rgba(0,0,0,.7);"></div><div style="position:absolute;top:50%;transform:translateY(-50%);width:26px;height:26px;border-radius:50%;background:#4c6ef5;color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;">⇄</div>`;
      box.addEventListener("mousemove", (ev) => {
        if (ev.target && ev.target.closest && ev.target.closest(".buchi-vid-sync-bar")) return;
        const r = box.getBoundingClientRect();
        const p = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        clip.style.clipPath = `inset(0 ${100 - p}% 0 0)`;
        handle.style.left = `${p}%`;
      });
      const la = document.createElement("span");
      la.textContent = "A";
      la.style.cssText = "position:absolute;left:8px;top:8px;z-index:2;background:rgba(0,0,0,.65);padding:2px 8px;border-radius:5px;font-size:12px;";
      const lb = la.cloneNode(true);
      lb.textContent = "B";
      lb.style.left = "auto";
      lb.style.right = "8px";
      box.append(imB, clip, handle, la, lb);

      // 若包含视频，增加底部同步播放/暂停与进度条控制栏
      const vids = [imA, imB].filter((el) => el.tagName === "VIDEO");
      if (vids.length) {
        const vbar = document.createElement("div");
        vbar.className = "buchi-vid-sync-bar";
        vbar.style.cssText = "position:absolute;left:12px;right:12px;bottom:10px;z-index:6;display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:rgba(15,23,42,0.86);border:1px solid rgba(148,163,184,0.28);backdrop-filter:blur(6px);cursor:default;";
        ["mousedown", "mousemove", "click", "wheel"].forEach((evName) => vbar.addEventListener(evName, (e) => e.stopPropagation()));

        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.textContent = "⏸ 暂停";
        playBtn.style.cssText = "padding:3px 9px;border-radius:6px;border:1px solid rgba(99,102,241,0.55);background:rgba(99,102,241,0.22);color:#e0e7ff;font-size:12px;font-weight:600;cursor:pointer;flex-shrink:0;";
        let paused = false;
        playBtn.onclick = () => {
          paused = !paused;
          vids.forEach((v) => { try { paused ? v.pause() : v.play(); } catch (_) {} });
          playBtn.textContent = paused ? "▶ 播放" : "⏸ 暂停";
        };

        const seek = document.createElement("input");
        seek.type = "range";
        seek.min = "0";
        seek.max = "1000";
        seek.value = "0";
        seek.style.cssText = "flex:1;accent-color:#6366f1;cursor:pointer;";

        const timeLbl = document.createElement("span");
        timeLbl.style.cssText = "font-size:12px;color:#cbd5e1;font-variant-numeric:tabular-nums;min-width:74px;text-align:right;flex-shrink:0;";
        timeLbl.textContent = "0.0s / 0.0s";

        const master = vids[0];
        let seeking = false;
        seek.addEventListener("input", () => {
          seeking = true;
          const ratio = Number(seek.value) / 1000;
          vids.forEach((v) => {
            if (Number.isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration * ratio;
          });
          if (Number.isFinite(master.duration) && master.duration > 0) {
            timeLbl.textContent = `${(master.duration * ratio).toFixed(1)}s / ${master.duration.toFixed(1)}s`;
          }
        });
        seek.addEventListener("change", () => { seeking = false; });
        master.addEventListener("timeupdate", () => {
          if (seeking || !Number.isFinite(master.duration) || master.duration <= 0) return;
          seek.value = String(Math.round((master.currentTime / master.duration) * 1000));
          timeLbl.textContent = `${master.currentTime.toFixed(1)}s / ${master.duration.toFixed(1)}s`;
        });

        vbar.append(playBtn, seek, timeLbl);
        box.appendChild(vbar);
      }

      this._attachZoom([box], [imA, imB], handle, zoomCtrl);
      stage.appendChild(box);
    } else {
      const n = list.length;
      const parts = String(list[0].res || "").split(/[×x]/);
      const isPortrait = Number(parts[1] || 0) >= Number(parts[0] || 0);
      const cols = isPortrait ? Math.min(n, 4) : (n === 2 ? 2 : n <= 4 ? 2 : 3);
      const grid = this._buildZoomGrid(list, cols, zoomCtrl);
      grid.style.position = "absolute";
      grid.style.inset = "0";
      stage.appendChild(grid);
    }
    body.appendChild(stage);

    const loraStr = (x) => {
      const items = (x.loraItems && x.loraItems.length) ? x.loraItems : (x.loras || []).map(nm => ({ name: nm, strength: "" }));
      return items.length ? items.map(it => `${it.name}${it.strength !== "" ? " (" + it.strength + ")" : ""}`).join("；") : "无";
    };
    const rows = [
      ["文件", x => x.name], ["工作流", x => x.wf], ["分辨率", x => x.res], ["底模", x => x.model], ["LoRA", loraStr],
      ["步数/CFG", x => `${x.steps} / ${x.cfg}`], ["采样器", x => x.sampler], ["Seed", x => x.seed],
    ];
    const parts = String(list[0].res || "").split(/[×x]/);
    const isPortrait = Number(parts[1] || 0) >= Number(parts[0] || 0);
    const mkMiniCopyBtns = (imgObj) => {
      const wrap = document.createElement("span");
      wrap.style.cssText = "display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;vertical-align:middle;";
      const defs = [
        ["全复制", "复制模型 + LoRA + 提示词", "rgba(52,211,153,0.65)", "rgba(16,185,129,0.22)", "#6ee7b7", "rgba(16,185,129,0.75)", () => this._copyImageAll(imgObj)],
        ["提示词", "复制正向提示词", "rgba(96,165,250,0.65)", "rgba(59,130,246,0.22)", "#93c5fd", "rgba(59,130,246,0.75)", () => this._copyImagePrompt(imgObj)],
        ["风格词", "复制风格提示词", "rgba(244,114,182,0.65)", "rgba(236,72,153,0.22)", "#f9a8d4", "rgba(236,72,153,0.75)", () => this._copyImageStylePrompt(imgObj)],
        ["LoRA", "复制 LoRA 组合", "rgba(167,139,250,0.65)", "rgba(139,92,246,0.22)", "#c4b5fd", "rgba(139,92,246,0.75)", () => this._copyImageLoras(imgObj)],
      ];
      for (const [lb, tip, bd, bg, fg, hbg, fn] of defs) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = lb;
        b.title = tip;
        b.style.cssText = `padding:1px 6px;border-radius:4px;border:1px solid ${bd};background:${bg};color:${fg};font-size:11px;font-weight:700;line-height:1.4;cursor:pointer;transition:all .12s;white-space:nowrap;`;
        b.onmouseenter = () => { b.style.background = hbg; b.style.color = "#fff"; };
        b.onmouseleave = () => { b.style.background = bg; b.style.color = fg; };
        b.onclick = (ev) => { ev.stopPropagation(); fn(); };
        wrap.appendChild(b);
      }
      return wrap;
    };

    if (list.length === 2 && isPortrait) {
      body.style.cssText = "flex:1;min-height:0;display:grid;grid-template-columns:220px minmax(0,1fr) 220px;";
      const mkSide = (label, imgObj, otherObj) => {
        const s = div("");
        s.style.cssText = "overflow-y:auto;padding:10px;background:#151923;border-right:1px solid rgba(255,255,255,0.08);border-left:1px solid rgba(255,255,255,0.08);font-size:12px;line-height:1.45;";
        const topHead = div("");
        topHead.style.cssText = "display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px;";
        const lbl = document.createElement("span");
        lbl.textContent = `图 ${label} 参数`;
        lbl.style.cssText = "font-weight:700;color:#6c8eff;";
        topHead.append(lbl, mkMiniCopyBtns(imgObj));
        s.appendChild(topHead);
        const rowsWrap = div("");
        rowsWrap.innerHTML = rows.map(([k, f]) => {
          const v = String(f(imgObj) ?? "-"), ov = String(f(otherObj) ?? "-");
          const diff = v !== ov;
          return `<div style="padding:5px 0;border-bottom:1px solid rgba(255,255,255,0.05);"><div style="color:#94a3b8;font-size:11px;">${k}</div><div style="word-break:break-all;${diff ? "color:#fbbf24;font-weight:600;" : "color:#e2e8f0;"}">${v}</div></div>`;
        }).join("");
        s.appendChild(rowsWrap);
        return s;
      };
      body.innerHTML = "";
      body.append(mkSide("A", list[0], list[1]), stage, mkSide("B", list[1], list[0]));
    } else {
      const tbl = div("");
      tbl.style.cssText = "flex-shrink:0;max-height:28vh;overflow:auto;padding:8px 12px;border-top:1px solid rgba(255,255,255,0.08);font-size:14px;line-height:1.55;";
      tbl.innerHTML = `<table style="width:100%;border-collapse:collapse;"><thead><tr style="color:#94a3b8;"><th style="text-align:left;width:76px;padding:4px 6px;"></th>${list.map((_, i) => `<th data-cmp-col="${i}" style="text-align:left;padding:4px 6px;"><span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"><span>${String.fromCharCode(65 + i)}</span><span data-cmp-btns="${i}"></span></span></th>`).join("")}</tr></thead><tbody>${rows.map(([k, f]) => {
        const vals = list.map(x => String(f(x) ?? "-"));
        const d = new Set(vals).size > 1;
        const c = d ? "color:#fbbf24;font-weight:600;" : "";
        return `<tr style="border-top:1px solid rgba(255,255,255,0.06);"><td style="color:#94a3b8;padding:4px 6px;">${k}</td>${vals.map(v => `<td style="padding:4px 6px;word-break:break-all;${c}">${v}</td>`).join("")}</tr>`;
      }).join("")}</tbody></table>`;
      list.forEach((im, i) => {
        const slot = tbl.querySelector(`[data-cmp-btns="${i}"]`);
        if (slot) slot.appendChild(mkMiniCopyBtns(im));
      });
      body.appendChild(tbl);
    }
    this._syncImgCardSel();
  }

  async _renderAssets() {
    if (this.panel && this.panel.subBarRight && this.el && this.el.classList.contains("active")) {
      this.panel.subBarRight.innerHTML = "";
    }
    this._appendSubBarActions(() => { this._assetFolder = ""; this._render(); });
    const wrap = div("");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:10px;";
    this.el.appendChild(wrap);

    const curDir = String(this._assetFolder || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");

    // 顶部面包屑 + 右侧「+ 新建文件夹」（与 LoRA/模型管理一致）
    const bar = div("");
    bar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 2px;";

    const left = div("");
    left.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
    const rootBtn = btn("buchi-bf-btn sm", "📁 根目录");
    rootBtn.style.cssText = `height:30px;padding:0 12px;font-size:14px;font-weight:600;${!curDir ? "border-color:var(--bf-accent,#6366f1);color:var(--bf-accent,#818cf8);" : ""}`;
    rootBtn.onclick = () => { if (this._assetFolder) { this._assetFolder = ""; this._render(); } };
    left.appendChild(rootBtn);

    if (curDir) {
      const parts = curDir.split("/").filter(Boolean);
      parts.forEach((seg, i) => {
        const sep = document.createElement("span");
        sep.textContent = "/";
        sep.style.cssText = "color:#64748b;font-size:13px;";
        left.appendChild(sep);
        const target = parts.slice(0, i + 1).join("/");
        const b = btn("buchi-bf-btn sm", seg);
        b.style.cssText = `height:30px;padding:0 12px;font-size:14px;font-weight:600;${i === parts.length - 1 ? "border-color:var(--bf-accent,#6366f1);color:var(--bf-accent,#818cf8);" : ""}`;
        b.onclick = () => { if (this._assetFolder !== target) { this._assetFolder = target; this._render(); } };
        left.appendChild(b);
      });
    }

    const right = div("");
    right.style.cssText = "display:flex;align-items:center;gap:6px;flex-shrink:0;";
    const mkInputWrap = div("");
    mkInputWrap.style.cssText = "display:none;align-items:center;gap:5px;";
    const mkdirInp = document.createElement("input");
    mkdirInp.type = "text";
    mkdirInp.placeholder = curDir ? `在「${curDir}」下新建...` : "输入文件夹名，回车创建";
    mkdirInp.style.cssText = "width:170px;height:30px;padding:0 8px;border-radius:6px;border:1px solid rgba(129,140,248,0.55);background:#0f131d;color:#e2e8f0;font-size:12.5px;outline:none;box-sizing:border-box;";
    const okBtn = btn("buchi-bf-btn sm", "确定");
    okBtn.style.cssText = "height:30px;padding:0 10px;font-size:12.5px;background:#4f46e5;color:#fff;border-color:#6366f1;";
    const cancelBtn = btn("buchi-bf-btn sm", "取消");
    cancelBtn.style.cssText = "height:30px;padding:0 8px;font-size:12.5px;";
    const doMkdir = async () => {
      const name = mkdirInp.value.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!name) { mkdirInp.focus(); return; }
      const fullRel = curDir ? `${curDir}/${name}` : name;
      try {
        const r = await fetch("/buchi_mgr/assets/mkdir", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rel: fullRel, folder: fullRel }),
        });
        const d = await r.json();
        if (!d.ok) { toast("新建失败：" + (d.error || "未知错误"), "error"); return; }
        mkdirInp.value = "";
        toast(`已新建文件夹「${name}」`, "success");
        this._render();
      } catch (e) { toast("新建失败：" + e.message, "error"); }
    };
    okBtn.onclick = doMkdir;
    cancelBtn.onclick = () => { mkInputWrap.style.display = "none"; mkBtn.style.display = ""; };
    mkdirInp.onkeydown = (ke) => {
      if (ke.key === "Enter") doMkdir();
      else if (ke.key === "Escape") { mkInputWrap.style.display = "none"; mkBtn.style.display = ""; }
    };
    mkInputWrap.append(mkdirInp, okBtn, cancelBtn);

    const mkBtn = btn("buchi-bf-btn sm", "📁 新建");
    mkBtn.title = "新建资产分类文件夹";
    mkBtn.style.cssText = "height:30px;padding:0 12px;font-size:13.5px;";
    mkBtn.onclick = () => {
      mkBtn.style.display = "none";
      mkInputWrap.style.display = "inline-flex";
      mkdirInp.focus();
    };
    right.append(mkInputWrap, mkBtn);
    bar.append(left, right);
    wrap.appendChild(bar);

    const grid = div("buchi-bf-mgr-grid buchi-img-masonry");
    wrap.appendChild(grid);

    let folders = ["人物", "场景", "道具"];
    try {
      const r = await fetch("/buchi_mgr/assets/tree");
      const d = await r.json();
      if (d.ok && Array.isArray(d.folders) && d.folders.length) {
        folders = d.folders
          .map(f => (typeof f === "string" ? f : String(f?.rel || f?.path || f?.name || f?.folder || "").trim()))
          .filter(Boolean);
      }
    } catch {}

    const prefix = "Buchi个人资产库/";
    const allAssets = (this._images || this._items || []).filter((img) => {
      if (img.unsaved) return false;
      const rp = String(img.rel_path || img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : "")).replace(/\\/g, "/");
      return rp.startsWith(prefix);
    });

    // 找出当前目录 curDir 下的直接子文件夹与直接图片
    const dirPrefix = curDir ? `${curDir}/` : "";
    const childFolders = [];
    const childSet = new Set();
    for (const raw of folders) {
      const f = String(raw || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!f) continue;
      if (dirPrefix) {
        if (!f.startsWith(dirPrefix)) continue;
        const rest = f.slice(dirPrefix.length);
        const seg = rest.split("/")[0];
        if (seg && !childSet.has(seg)) { childSet.add(seg); childFolders.push(seg); }
      } else {
        const seg = f.split("/")[0];
        if (seg && !childSet.has(seg)) { childSet.add(seg); childFolders.push(seg); }
      }
    }

    const directImages = [];
    for (const img of allAssets) {
      const rp = String(img.rel_path || img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : "")).replace(/\\/g, "/");
      const inside = rp.slice(prefix.length);
      if (dirPrefix) {
        if (!inside.startsWith(dirPrefix)) continue;
        const rest = inside.slice(dirPrefix.length);
        if (!rest.includes("/")) directImages.push(img);
      } else {
        if (!inside.includes("/")) directImages.push(img);
      }
    }
    this._lastRenderedList = directImages;

    // 渲染文件夹卡片（与 LoRA 管理视觉风格一致）
    for (const seg of childFolders) {
      const fullFolder = curDir ? `${curDir}/${seg}` : seg;
      const folderPrefix = prefix + fullFolder + "/";
      const imgsInFolder = allAssets.filter((img) =>
        String(img.rel_path || img.rel || (img.subfolder ? `${img.subfolder}/${img.name}` : "")).replace(/\\/g, "/").startsWith(folderPrefix)
      );
      const hasSubDir = folders.some((raw) => {
        const f = String(raw || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        return f.startsWith(fullFolder + "/");
      });
      const coverUrl = imgsInFolder[0]?.url || "";
      const card = div("buchi-bf-mgr-card");
      card.style.cssText = "cursor:pointer;position:relative;";
      card.innerHTML = `
        <div class="buchi-bf-mgr-cover tall" style="background:linear-gradient(135deg,#252b3b,#151923);position:relative;overflow:hidden;height:auto;aspect-ratio:3/4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;box-sizing:border-box;">
          ${coverUrl ? `<img src="${coverUrl}" loading="lazy" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.32;filter:blur(1px);" />` : ""}
          <div style="position:relative;z-index:1;font-size:44px;line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,.5));">📁</div>
          <div title="${fullFolder}" style="position:relative;z-index:2;max-width:94%;padding:5px 12px;border-radius:8px;background:rgba(10,14,24,0.65);color:#ffffff;font-size:22px;font-weight:800;line-height:1.25;text-align:center;word-break:break-word;text-shadow:0 2px 8px rgba(0,0,0,0.85);">${seg}</div>
          <span class="buchi-bf-mgr-badge" style="position:relative;z-index:2;font-size:13px;padding:2px 10px;background:rgba(15,23,42,0.78);border:1px solid rgba(255,255,255,0.16);">${imgsInFolder.length} 个</span>
          ${(!hasSubDir && imgsInFolder.length === 0) ? `<button type="button" data-del-folder="1" title="删除空文件夹" style="position:absolute;right:8px;bottom:8px;z-index:3;width:28px;height:28px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(15,23,42,0.75);color:#cbd5e1;cursor:pointer;">🗑</button>` : ""}
        </div>
      `;
      const delBtn = card.querySelector("[data-del-folder]");
      if (delBtn) {
        delBtn.onmouseenter = () => { delBtn.style.color = "#f87171"; delBtn.style.borderColor = "rgba(248,113,113,0.6)"; };
        delBtn.onmouseleave = () => { delBtn.style.color = "#94a3b8"; delBtn.style.borderColor = "rgba(148,163,184,0.28)"; };
        delBtn.onclick = async (ev) => {
          ev.stopPropagation();
          try {
            const r = await fetch("/buchi_mgr/assets/rmdir", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rel: fullFolder, folder: fullFolder }),
            });
            const d = await r.json();
            if (!d.ok) { toast("无法删除：" + (d.error || "文件夹非空"), "error"); return; }
            toast(`已删除空文件夹「${seg}」`, "success");
            this._render();
          } catch (e) { toast("删除失败：" + e.message, "error"); }
        };
      }
      card.onclick = () => { this._assetFolder = fullFolder; this._render(); };
      grid.appendChild(card);
    }

    this._appendCardsPaged(grid, directImages, 60);

    if (!childFolders.length && !directImages.length) {
      const empty = div("buchi-bf-empty");
      empty.textContent = curDir
        ? `文件夹「${curDir}」暂无图片。在「筛选」页点击任意图片左上角 ☆ 即可移入，或点击右上角「+ 新建文件夹」建子目录。`
        : "资产库暂无图片。在「筛选」页点击任意图片左上角 ☆ 即可快速移入资产库。";
      wrap.appendChild(empty);
    }
    this._syncViewMode();
    this._syncImgCardSel();
  }

  // 分批渲染卡片网格（首屏只渲染 60 张，滚到底部自动追加，避免几千张图一次性塞进 DOM 卡死主线程）
  _appendCardsPaged(grid, list, pageSize = 60) {
    if (!Array.isArray(list) || !list.length) return;
    let offset = 0;
    const batchSize = 48;
    const renderBatch = (count) => {
      const end = Math.min(offset + count, list.length);
      const frag = document.createDocumentFragment();
      for (; offset < end; offset++) {
        frag.appendChild(this._imageCard(list[offset]));
      }
      grid.appendChild(frag);
    };
    renderBatch(pageSize);
    if (offset >= list.length) return;
    const sentinel = document.createElement("div");
    sentinel.style.cssText = "grid-column:1 / -1;text-align:center;padding:10px 0;font-size:12px;color:#94a3b8;cursor:pointer;user-select:none;";
    const updateLabel = () => {
      sentinel.textContent = `已显示 ${offset} / ${list.length} 项 · 向下滚动或点击加载更多`;
    };
    updateLabel();
    const loadMore = () => {
      if (offset >= list.length) {
        sentinel.remove();
        return;
      }
      if (sentinel.parentNode === grid) grid.removeChild(sentinel);
      renderBatch(batchSize);
      if (offset < list.length) {
        updateLabel();
        grid.appendChild(sentinel);
      } else if (io) {
        try { io.disconnect(); } catch {}
      }
    };
    sentinel.onclick = loadMore;
    grid.appendChild(sentinel);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore();
    }, { root: null, rootMargin: "300px 0px" });
    io.observe(sentinel);
  }
}
