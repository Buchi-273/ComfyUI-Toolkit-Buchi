// buchi_info_gear.js —— 为所有 Buchi 节点添加统一的 ⚙ 设置/说明入口（使用说明、GitHub 地址、授权与免责声明）
import { app } from "../../scripts/app.js";

const REPO_URL = "https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi";
const DOC_ATTR_URL = `${REPO_URL}/blob/main/docs/%E7%B4%A0%E6%9D%90%E5%BA%93%E6%BA%AF%E6%BA%90.md`;

const MODULE_TIPS = [
  { test: /H3Smart/i, name: "智能模型路由", tip: "一次挂多个模型与 LoRA 并自动带出触发词；配合「智能路由节点」用模型 / LoRA / 提示词三根线统管整条链。" },
  { test: /TXTBuchi/i, name: "图文批量处理", tip: "卡片式管理提示词与图片：读文件夹汇总文本、拆 TXT、按序号批量驱动生图、图配文自动配对。" },
  { test: /ImageDirector/i, name: "图片导演台", tip: "筛选姿势 / 服装 / 人像参考图并输出给后续节点。本插件不含第三方图片，请前往 GitHub 溯源表自行下载。" },
  { test: /SkillDirector/i, name: "Skill总监", tip: "用本地技能模板与 AI API 按目标模型方言改写提示词。请勿将真实 API Key 提交到公开仓库。" },
];

function isBuchiNode(node) {
  const type = String(node?.comfyClass || node?.type || "");
  const title = String(node?.title || "");
  return /H3Smart|TXTBuchi|ImageDirector|SkillDirector|Buchi/i.test(type) || /Buchi|不吃谢谢/i.test(title);
}

function getModuleInfo(node) {
  const type = String(node?.comfyClass || node?.type || "");
  const hit = MODULE_TIPS.find((m) => m.test.test(type));
  return hit || { name: "Buchi 插件工具箱", tip: "使用示例工作流可快速上手；卸载代码不会删除用户数据目录中的配置。" };
}

function showInfoModal(node) {
  const old = document.getElementById("buchi-gear-modal-mask");
  if (old) old.remove();

  const mod = getModuleInfo(node);
  const titleText = node?.title || node?.comfyClass || "Buchi 节点";

  const mask = document.createElement("div");
  mask.id = "buchi-gear-modal-mask";
  Object.assign(mask.style, {
    position: "fixed", inset: "0", zIndex: "100000",
    background: "rgba(0,0,0,0.58)", display: "flex",
    alignItems: "center", justifyContent: "center",
    fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  });

  const box = document.createElement("div");
  Object.assign(box.style, {
    width: "min(460px, 92vw)", background: "#1c1f26", color: "#e6e8ee",
    border: "1px solid #3a404d", borderRadius: "10px",
    padding: "18px 20px", boxShadow: "0 18px 50px rgba(0,0,0,0.5)",
    fontSize: "13px", lineHeight: "1.6",
  });

  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <div style="font-size:15px;font-weight:700;color:#f5c542;">⚙ ${titleText}</div>
      <button id="buchi-gear-close" style="background:transparent;border:none;color:#9aa3b2;font-size:18px;cursor:pointer;">✕</button>
    </div>
    <div style="color:#9aa3b2;font-size:12px;margin-bottom:10px;">所属模块：${mod.name} · 版本 V4.0</div>
    <div style="background:#252a34;border-radius:6px;padding:10px 12px;margin-bottom:10px;">
      <div style="font-weight:600;margin-bottom:4px;color:#fff;">使用说明</div>
      <div>${mod.tip}</div>
    </div>
    <div style="background:#252a34;border-radius:6px;padding:10px 12px;margin-bottom:10px;">
      <div style="font-weight:600;margin-bottom:4px;color:#fff;">官方地址与更新渠道</div>
      <div style="margin-bottom:4px;color:#f5c542;">🔒 插件更新关注抖音：<b>66953312173</b></div>
      <div><a href="${REPO_URL}" target="_blank" rel="noopener" style="color:#6cb6ff;text-decoration:none;word-break:break-all;">${REPO_URL}</a></div>
      <div style="margin-top:4px;"><a href="${DOC_ATTR_URL}" target="_blank" rel="noopener" style="color:#6cb6ff;text-decoration:none;font-size:12px;">第三方素材库溯源与下载地址 →</a></div>
    </div>
    <div style="background:#2a2420;border:1px solid #594432;border-radius:6px;padding:10px 12px;font-size:12px;color:#e6cdb5;">
      <div style="font-weight:600;margin-bottom:4px;color:#ffcf86;">授权与免责声明</div>
      <div>作者：Buchi / 不吃谢谢。本工具箱<b>仅供普通个人用户免费使用、学习与非商业研究</b>；未经书面授权，<b>严禁打包倒卖、收费分发或商用</b>，禁止去除署名。第三方参考图/模型版权归原作者所有，本软件按「现状」提供，使用风险自负。</div>
    </div>
  `;

  mask.appendChild(box);
  document.body.appendChild(mask);

  const close = () => mask.remove();
  box.querySelector("#buchi-gear-close")?.addEventListener("click", close);
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
}

app.registerExtension({
  name: "Buchi.Toolkit.InfoGear",
  nodeCreated(node) {
    if (!isBuchiNode(node)) return;

    const origDraw = node.onDrawForeground;
    node.onDrawForeground = function (ctx) {
      origDraw?.apply(this, arguments);
      if (this.flags?.collapsed) return;
      const w = this.size?.[0] ?? 200;
      const h = this.size?.[1] ?? 100;
      const gx = w - 20;
      const gy = h - 18;
      ctx.save();
      ctx.font = "13px sans-serif";
      ctx.fillStyle = "rgba(245, 197, 66, 0.85)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⚙", gx + 8, gy + 7);
      ctx.restore();
    };

    const origMouseDown = node.onMouseDown;
    node.onMouseDown = function (e, localPos) {
      if (!this.flags?.collapsed && localPos) {
        const w = this.size?.[0] ?? 200;
        const h = this.size?.[1] ?? 100;
        if (localPos[0] >= w - 26 && localPos[0] <= w && localPos[1] >= h - 24 && localPos[1] <= h) {
          showInfoModal(this);
          return true;
        }
      }
      return origMouseDown?.apply(this, arguments);
    };

    const origMenu = node.getExtraMenuOptions;
    node.getExtraMenuOptions = function (_, options) {
      origMenu?.apply(this, arguments);
      options.push(null, {
        content: "⚙ Buchi 使用说明 / 官方地址 / 授权",
        callback: () => showInfoModal(this),
      });
    };
  },
});

