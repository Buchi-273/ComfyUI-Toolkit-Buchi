// 新人首次使用分步引导（Onboarding Tour）
// 仅首次打开自动触发，完成后记录在 localStorage，随时可通过顶部「? 教程」重新打开

const ONBOARDING_KEY = "buchi_onboarding_done_v1";

export function shouldAutoStartOnboarding() {
  try {
    return localStorage.getItem(ONBOARDING_KEY) !== "1";
  } catch (_) {
    return false;
  }
}

export function markOnboardingDone() {
  try {
    localStorage.setItem(ONBOARDING_KEY, "1");
  } catch (_) {}
}

const STEPS = [
  {
    title: "欢迎使用 Buchi管理 ✨",
    badge: "1 / 7 · 整体布局",
    body: "Buchi管理是你的本地 ComfyUI 资源中心。左侧面板负责搜索与浏览，右侧按需展开详情或对比，中间随时保留原生画布可操作。",
    tip: "小技巧：随时可点击顶部「? 教程」重新查看本引导。",
    getTarget: (panel) => panel?.container?.querySelector(".buchi-bf-topbar"),
  },
  {
    title: "当前工作流：校准与缺失节点平替",
    badge: "2 / 7 · 当前工作流",
    body: "打开别人分享的工作流报错？这里自动检查缺失模型并支持一键路径校准；缺失节点还能自动匹配你本地已安装的平替节点，或一键直达原插件 GitHub 仓库。",
    tip: "切换模块时，面板会自动记住你上次停留的界面。",
    mod: "workflow",
    getTarget: (panel) => panel?._modTabs?.workflow,
  },
  {
    title: "工作流管理：体检徽章与一键加载",
    badge: "3 / 7 · 工作流管理",
    body: "集中管理本地所有工作流。卡片直接显示「缺模型 / 缺节点」体检徽章，不用打开画布就知道能不能跑；点击可查看详情、写备注或一键加载到画布。",
    tip: "在图片放大预览里，还可以一键把满意的成品图设为工作流封面。",
    mod: "workflows",
    getTarget: (panel) => panel?._modTabs?.workflows,
  },
  {
    title: "模型 & LoRA 管理：写备注 + 拖拽进节点",
    badge: "4 / 7 · 模型 / LoRA",
    body: "点击卡片在右侧编辑使用说明、触发词和推荐权重，保存后会实时同步到你的「智能模型加载 / 智能 LoRA」节点。更支持直接把卡片拖进画布智能节点，LoRA 会自动带入权重与触发词！",
    tip: "详情页还支持「Civitai/本地补全」一键补齐封面与底模信息，绝不覆盖手写备注。",
    mod: "loras",
    getTarget: (panel) => panel?._modTabs?.loras || panel?._modTabs?.models,
  },
  {
    title: "图片管理：对比、资产库与拖图",
    badge: "5 / 7 · 图片管理",
    body: "支持按工作流、模型、LoRA、提示词多维筛选；点击「+ 对比」可多图并排或双图滑动叠加；常用人物/场景素材可一键移入「个人资产库」，且图片卡片可直接拖进画布的图片批量节点。",
    tip: "资产库移动原文件不复制，同一张图只占一份硬盘空间。",
    mod: "images",
    getTarget: (panel) => panel?._modTabs?.images,
  },
  {
    title: "插件管理 & 节点收藏",
    badge: "6 / 7 · 插件与常用节点",
    body: "像表格一样按体积、热度、工作流引用数排序，快速发现「占空间却零引用」的插件防误删。切换到「节点收藏」还能把画布上常用的节点截图收藏成卡片，以后一键点击或拖拽放入画布。",
    tip: "提示：插件安装与更新仍交给秋叶启动器 / ComfyUI-Manager，Buchi 专注资料与安全反查。",
    mod: "plugins",
    getTarget: (panel) => panel?._modTabs?.plugins,
  },
  {
    title: "一键收起，随时腾出画布空间",
    badge: "7 / 7 · 快捷操作",
    body: "对比图片或调参时，点最左上角「收起」按钮可瞬间把左侧面板藏起来，只留右侧工作区或完整画布；再点「展开」立刻复原。",
    tip: "引导完成！祝你出图顺手～",
    getTarget: () => document.getElementById("buchi-bf-expand-tab"),
  },
];

let _activeCleanup = null;

export function startOnboarding(panel, { force = false } = {}) {
  if (!force && !shouldAutoStartOnboarding()) return;
  if (_activeCleanup) {
    _activeCleanup();
    _activeCleanup = null;
  }

  let idx = 0;

  // 遮罩层（不拦截高亮框，点击背景可关闭）
  const overlay = document.createElement("div");
  overlay.id = "buchi-bf-tour-overlay";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:20000;background:rgba(6,8,14,0.62);backdrop-filter:blur(1.5px);transition:opacity .2s;";

  // 高亮框
  const ring = document.createElement("div");
  ring.id = "buchi-bf-tour-ring";
  ring.style.cssText =
    "position:fixed;z-index:20001;pointer-events:none;border-radius:10px;" +
    "border:2px solid #7c9aff;box-shadow:0 0 0 4px rgba(108,142,255,0.22), 0 0 24px rgba(108,142,255,0.45);" +
    "transition:all .22s cubic-bezier(.22,1,.36,1);display:none;";

  // 引导气泡卡片
  const card = document.createElement("div");
  card.id = "buchi-bf-tour-card";
  card.style.cssText =
    "position:fixed;z-index:20002;width:380px;max-width:calc(100vw - 32px);" +
    "background:linear-gradient(160deg,#1a1f2e 0%,#121622 100%);" +
    "border:1px solid rgba(124,154,255,0.42);border-radius:14px;padding:18px 20px;" +
    "box-shadow:0 20px 50px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.04) inset;" +
    "color:#e2e8f0;font-family:inherit;";

  document.body.append(overlay, ring, card);

  const cleanup = (markDone = true) => {
    if (markDone) markOnboardingDone();
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", render);
    overlay.remove();
    ring.remove();
    card.remove();
    _activeCleanup = null;
  };
  _activeCleanup = () => cleanup(false);

  const onKey = (e) => {
    if (e.key === "Escape") cleanup(true);
    else if (e.key === "ArrowRight" || e.key === "Enter") {
      if (idx < STEPS.length - 1) {
        idx++;
        render();
      } else {
        cleanup(true);
      }
    } else if (e.key === "ArrowLeft" && idx > 0) {
      idx--;
      render();
    }
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", render);
  overlay.onclick = () => cleanup(true);

  function render() {
    const step = STEPS[idx];
    const target = typeof step.getTarget === "function" ? step.getTarget(panel) : null;
    const rect = target && target.getBoundingClientRect ? target.getBoundingClientRect() : null;
    const hasRect = rect && rect.width > 0 && rect.height > 0;

    if (hasRect) {
      ring.style.display = "block";
      ring.style.left = `${Math.max(2, rect.left - 4)}px`;
      ring.style.top = `${Math.max(2, rect.top - 4)}px`;
      ring.style.width = `${rect.width + 8}px`;
      ring.style.height = `${rect.height + 8}px`;
    } else {
      ring.style.display = "none";
    }

    const dotsHtml = STEPS.map((_, i) => {
      const active = i === idx;
      return `<span style="width:${active ? 18 : 6}px;height:6px;border-radius:99px;background:${
        active ? "#7c9aff" : "rgba(255,255,255,0.18)"
      };transition:all .2s;"></span>`;
    }).join("");

    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
        <span style="font-size:11.5px;font-weight:700;padding:2px 9px;border-radius:99px;background:rgba(108,142,255,0.16);color:#9db7ff;border:1px solid rgba(108,142,255,0.3);">${step.badge}</span>
        <button data-act="skip" style="background:none;border:none;color:#8b95a7;font-size:12px;cursor:pointer;padding:2px 6px;">跳过 ✕</button>
      </div>
      <div style="font-size:16px;font-weight:700;color:#f8fafc;margin-bottom:8px;line-height:1.35;">${step.title}</div>
      <div style="font-size:13.5px;color:#cbd5e1;line-height:1.65;margin-bottom:10px;">${step.body}</div>
      ${
        step.tip
          ? `<div style="font-size:12px;color:#93c5fd;background:rgba(59,130,246,0.1);border:1px solid rgba(59,130,246,0.22);border-radius:8px;padding:7px 10px;line-height:1.5;margin-bottom:14px;">💡 ${step.tip}</div>`
          : ""
      }
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div style="display:flex;align-items:center;gap:5px;">${dotsHtml}</div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${
            idx > 0
              ? `<button data-act="prev" style="height:32px;padding:0 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.05);color:#cbd5e1;font-size:13px;cursor:pointer;">上一步</button>`
              : ""
          }
          <button data-act="next" style="height:32px;padding:0 16px;border-radius:8px;border:none;background:linear-gradient(135deg,#6366f1,#4f46e5);color:#fff;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 4px 12px rgba(99,102,241,0.38);">
            ${idx === STEPS.length - 1 ? "开始使用 ✓" : "下一步 →"}
          </button>
        </div>
      </div>
    `;

    card.querySelector('[data-act="skip"]').onclick = () => cleanup(true);
    const prevBtn = card.querySelector('[data-act="prev"]');
    if (prevBtn) {
      prevBtn.onclick = () => {
        idx = Math.max(0, idx - 1);
        render();
      };
    }
    card.querySelector('[data-act="next"]').onclick = () => {
      if (idx < STEPS.length - 1) {
        idx++;
        render();
      } else {
        cleanup(true);
      }
    };

    // 定位气泡卡片
    const cw = Math.min(380, window.innerWidth - 32);
    const ch = card.offsetHeight || 220;
    let left = Math.round((window.innerWidth - cw) / 2);
    let top = Math.round((window.innerHeight - ch) / 2);

    if (hasRect) {
      left = Math.max(16, Math.min(window.innerWidth - cw - 16, Math.round(rect.left)));
      const belowTop = Math.round(rect.bottom + 14);
      if (belowTop + ch + 16 <= window.innerHeight) {
        top = belowTop;
      } else {
        top = Math.max(16, Math.round(rect.top - ch - 14));
      }
    }
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }

  render();
}
