// sizing.js —— 智能节点尺寸调整（隔离原型 P1）
// 四类尺寸：紧凑 / 标准 / 内容 / 展示。按节点实际内容（widgets 数量、文本长度）计算，
// 不能统一大小、不能截断控件。

const SIZE_STRATEGY = {
  compact: { name: "紧凑", pad: 8,  lineH: 18, minW: 180, minH: 60 },
  balanced:{ name: "均衡", pad: 12, lineH: 22, minW: 220, minH: 80 },
  roomy:   { name: "宽松", pad: 18, lineH: 26, minW: 260, minH: 100 },
};

// 节点「内容型」判定：长文本 / 多控件 / 预览类
function isContentHeavy(node) {
  const t = node.type || "";
  if (/Preview|Display|showAnything|ShowText|Note|Markdown|Label/i.test(t)) return true;
  // widget 数量多
  const wc = (node.widgets_values || []).length;
  if (wc >= 6) return true;
  // 有长文本 widget
  for (const w of (node.widgets_values || [])) {
    if (typeof w === "string" && w.length > 60) return true;
  }
  return false;
}

function isCompact(node) {
  const t = node.type || "";
  if (/Reroute|GetNode|SetNode|Primitive|Seed|Switch|ifElse|ResolutionSelector/i.test(t)) return true;
  return (node.widgets_values || []).length === 0;
}

function isDisplay(node) {
  const t = node.type || "";
  return /Preview|SaveImage|Display|showAnything|Comparer|ImageAndMaskPreview/i.test(t);
}

/**
 * 计算单个节点的目标尺寸。
 * @param {object} node 序列化节点（含 widgets_values, inputs, outputs, type, title）
 * @param {string} strategy compact|balanced|roomy
 * @returns {{w:number, h:number, kind:string}}
 */
export function computeNodeSize(node, strategy = "balanced") {
  const s = SIZE_STRATEGY[strategy] || SIZE_STRATEGY.balanced;
  const t = node.type || "";
  const title = node.title || t || "";
  const wc = (node.widgets_values || []).length;
  const inN = (node.inputs || []).length;
  const outN = (node.outputs || []).length;

  let kind = "standard";
  if (isDisplay(node)) kind = "display";
  else if (isCompact(node)) kind = "compact";
  else if (isContentHeavy(node)) kind = "content";

  // 宽度：标题长度 + 控件 + 端口
  let w = s.minW;
  // 标题估算（英文每字符约 7px，中文约 14px）
  const titlePx = estimateTextWidth(title);
  w = Math.max(w, titlePx + s.pad * 2 + 40);

  // 端口多时加宽
  const maxPort = Math.max(inN, outN);
  w = Math.max(w, s.minW + maxPort * 0);

  // 高度：标题 + 每控件一行 + 端口区
  let rows = wc + 1; // 控件 + 标题
  let h = rows * s.lineH + s.pad * 2;

  switch (kind) {
    case "compact":
      w = Math.max(s.minW, w);
      h = Math.max(s.minH, h);
      break;
    case "standard":
      w = Math.max(s.minW, w);
      h = Math.max(s.minH, h);
      break;
    case "content":
      w = Math.max(s.minW + 80, w);
      h = Math.max(s.minH + 40, h);
      break;
    case "display":
      // 预览/展示：更大，给图片留空间
      w = Math.max(s.minW + 160, w);
      h = Math.max(s.minH + 180, h);
      break;
  }

  // 上限保护，避免异常超大
  w = Math.min(w, 720);
  h = Math.min(h, 1200);

  return { w: Math.round(w), h: Math.round(h), kind };
}

function estimateTextWidth(text) {
  let px = 0;
  for (const ch of String(text || "")) {
    px += ch.charCodeAt(0) > 255 ? 14 : 7.5;
  }
  return px;
}

export { SIZE_STRATEGY };
