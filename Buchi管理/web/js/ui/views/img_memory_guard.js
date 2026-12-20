// img_memory_guard.js —— Buchi管理 内存与显存优化守卫
// 组合策略：
// 1. 离屏自动卸载（IntersectionObserver + 最大 48 张 LRU 上限）
// 2. 收起面板 / 切换 Tab 时主动卸图留壳，展开时仅恢复当前视口内图片
// 3. CSS content-visibility: auto 跳过屏幕外卡片排版与绘制

const EMPTY_GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const MAX_ACTIVE_IMGS = 48;

let _styleInjected = false;
function ensurePerfStyles() {
  if (_styleInjected || document.getElementById("buchi-img-mem-guard-css")) return;
  _styleInjected = true;
  const st = document.createElement("style");
  st.id = "buchi-img-mem-guard-css";
  st.textContent = `
    .buchi-bf-root .bm-card,
    .buchi-bf-root .buchi-card,
    .buchi-bf-root .buchi-img-card,
    .buchi-bf-root .buchi-folder-card {
      content-visibility: auto;
      contain-intrinsic-size: auto 240px;
    }
  `;
  document.head.appendChild(st);
}

function isManagedImg(img) {
  if (!img || img.tagName !== "IMG") return false;
  if (img.dataset && img.dataset.buchiNoUnload === "1") return false;
  const src = img.getAttribute("src") || "";
  if (img.dataset && img.dataset.buchiSrc) return true;
  if (!src || src === EMPTY_GIF) return false;
  if (src.startsWith("data:") || src.startsWith("blob:")) return false;
  return true;
}

export class ImgMemoryGuard {
  constructor(maxActive = MAX_ACTIVE_IMGS) {
    this.maxActive = maxActive;
    // Map<HTMLImageElement, boolean(inViewport)> 保持插入顺序做 LRU
    this._active = new Map();
    this._observed = new WeakSet();
    this._io = null;
    this._mo = null;
    this._currentContainer = null;
    ensurePerfStyles();
  }

  _unloadImg(img) {
    if (!img) return;
    const cur = img.getAttribute("src") || "";
    if (cur && cur !== EMPTY_GIF && !cur.startsWith("data:") && !cur.startsWith("blob:")) {
      img.dataset.buchiSrc = cur;
    }
    if (img.dataset.buchiSrc && img.getAttribute("src") !== EMPTY_GIF) {
      img.setAttribute("src", EMPTY_GIF);
    }
    this._active.delete(img);
  }

  _restoreImg(img) {
    if (!img) return;
    const saved = img.dataset.buchiSrc;
    if (saved && img.getAttribute("src") !== saved) {
      img.setAttribute("src", saved);
    }
    // 刷新 LRU 位置
    this._active.delete(img);
    this._active.set(img, true);
    this._enforceLimit();
  }

  _enforceLimit() {
    if (this._active.size <= this.maxActive) return;
    // 先卸载不在视口内的最老图片
    for (const [img, inView] of this._active) {
      if (this._active.size <= this.maxActive) break;
      if (!inView || !img.isConnected) {
        this._unloadImg(img);
      }
    }
    // 若仍超限（极少见），按最早顺序裁剪
    for (const [img] of this._active) {
      if (this._active.size <= this.maxActive) break;
      this._unloadImg(img);
    }
  }

  _observeImg(img) {
    if (!this._io || !isManagedImg(img)) return;
    if (!this._observed.has(img)) {
      this._observed.add(img);
      this._io.observe(img);
    }
  }

  /** 卸载指定容器内所有已渲染缩略图（留 DOM 壳与滚动位置） */
  unloadContainer(container) {
    if (!container) return;
    const imgs = container.querySelectorAll("img");
    for (const img of imgs) {
      if (isManagedImg(img)) {
        this._unloadImg(img);
      }
    }
  }

  /** 激活当前可见视图容器：只恢复视口及缓冲区内的图片，并自动纳管后续新渲染卡片 */
  activateContainer(container) {
    if (!container) return;
    if (this._io) {
      try { this._io.disconnect(); } catch {}
      this._io = null;
    }
    if (this._mo) {
      try { this._mo.disconnect(); } catch {}
      this._mo = null;
    }
    this._observed = new WeakSet();
    this._currentContainer = container;

    this._io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const img = entry.target;
        if (entry.isIntersecting) {
          this._restoreImg(img);
        } else {
          if (this._active.has(img)) {
            this._active.set(img, false);
          }
          this._unloadImg(img);
        }
      }
    }, {
      root: null,
      rootMargin: "500px 0px",
      threshold: 0,
    });

    const scan = (node) => {
      if (!node || node.nodeType !== 1) return;
      if (node.tagName === "IMG") {
        this._observeImg(node);
      } else if (node.querySelectorAll) {
        const imgs = node.querySelectorAll("img");
        for (const img of imgs) this._observeImg(img);
      }
    };

    scan(container);

    this._mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const n of m.addedNodes) scan(n);
      }
    });
    this._mo.observe(container, { childList: true, subtree: true });
  }

  /** 暂停监听并卸载全部图片（收起面板时调用） */
  suspendAll(rootEl) {
    if (this._io) {
      try { this._io.disconnect(); } catch {}
      this._io = null;
    }
    if (this._mo) {
      try { this._mo.disconnect(); } catch {}
      this._mo = null;
    }
    this._observed = new WeakSet();
    if (rootEl) this.unloadContainer(rootEl);
    this._active.clear();
  }
}
