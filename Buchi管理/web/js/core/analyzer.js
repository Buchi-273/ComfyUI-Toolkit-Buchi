// analyzer.js —— 智能功能识别（隔离原型 P1）
// 输入：app.graph 序列化后的 { nodes, links, groups }
// 输出：每个节点的功能分类（region），供分区/尺寸/布局使用。

// 分类依据：节点类型（主）+ 输入输出连接（辅）+ 内容特征（兜底）。
// 不只看节点名。识别不确定的进入「待分类」区。

const TYPE_RULES = [
  // [region, 匹配函数或正则，权重]
  { region: "model",    re: /Loader|LoadCheckpoint|Checkpoint|UNETLoader|VAELoader|CLIPLoader|LoraLoader|UpscaleModelLoader|ClipProjLoader|SmartModel|SmartLoRA|EmbeddingLoader|ControlNetLoader|DiffusionLoader|StyleModelLoader|ModelPatch/i, w: 100 },
  { region: "prompt",   re: /CLIPTextEncode|TextEncode|Prompt|WD14Tagger|StringMultiline|Text Concatenate|TextConcat|text display|ShowText|TextBatch|TextLoad|反推|Skill/i, w: 90 },
  { region: "lora",     re: /Lora/i, w: 95 },
  { region: "sampler",  re: /Sampler|KSampler|Scheduler|Sigmas|Guider|Noise|CFG|Conditioning/i, w: 90 },
  { region: "vae",      re: /VAE/i, w: 85 },
  { region: "latent",   re: /Latent/i, w: 85 },
  { region: "upscale",  re: /Upscale|ScaleBy|ScaleTo|Resize|LatentUpscale|UltimateSDUpscale|HighRes|放大|缩放/i, w: 80 },
  { region: "postprocess", re: /Sharpen|ColorMatch|FaceRefine|Refine|PostProcess|PurgeVRAM|cleanGpuUsed|AttnPatch|SolAttn|Pathch|JoinImage|SplitImage|WithAlpha/i, w: 60 },
  { region: "output",   re: /SaveImage|PreviewImage|PreviewAny|SaveVideo|CreateVideo|ImageAndMaskPreview|DisplayAny|showAnything|Image Comparer|Comparer|SaveAudio/i, w: 85 },
  { region: "controlnet", re: /ControlNet|IPAdapter|iPadapter|Pose|OpenPose|Canny|Depth|SAM3|Detect|Segmentation/i, w: 75 },
  { region: "inpaint",  re: /Inpaint|Mask|Crop|局部重绘|ExpandMask|CropRestore|MaskCrop/i, w: 70 },
  { region: "video",    re: /Video|Audio|TTS|indexTTS|Director3D|3D_Director/i, w: 70 },
  { region: "image_input", re: /LoadImage|LoadImageGoohai|LoadVideo|ImageBatch|LoadImageFromUrl/i, w: 80 },
  { region: "reroute",  re: /Reroute|GetNode|SetNode|Switch|ifElse|Primitive|Seed|ResolutionSelector/i, w: 30 },
  { region: "note",     re: /Note|Label|Markdown|注释|Label \(rgthree\)/i, w: 100 },
];

const REGION_META = {
  model:      { cn: "模型加载", en: "MODEL LOADING" },
  prompt:     { cn: "提示词",   en: "PROMPT" },
  lora:       { cn: "LoRA 加载", en: "LORA" },
  sampler:    { cn: "采样生成", en: "SAMPLER" },
  vae:        { cn: "VAE 编解码", en: "VAE" },
  latent:     { cn: "潜空间",   en: "LATENT" },
  upscale:    { cn: "高清放大", en: "UPSCALE" },
  postprocess:{ cn: "后处理",   en: "POST PROCESS" },
  output:     { cn: "最终输出", en: "OUTPUT" },
  controlnet: { cn: "ControlNet / IPAdapter", en: "CONTROLNET" },
  inpaint:    { cn: "局部重绘与修复", en: "INPAINT" },
  video:      { cn: "视频 / 音频", en: "VIDEO" },
  image_input:{ cn: "图像输入", en: "IMAGE INPUT" },
  reroute:    { cn: "辅助 / 控制", en: "UTILITY" },
  note:       { cn: "注释",     en: "NOTE" },
  unknown:    { cn: "待分类",   en: "UNCLASSIFIED" },
};

// 文本生图主链路：CLIPTextEncode -> KSampler 是关键边
// 采样器接 VAE 的，VAE 归到 sampler 之后、output 之前（流程顺序在布局阶段处理）

export function classifyNodeType(type) {
  if (!type) return "unknown";
  for (const r of TYPE_RULES) {
    if (r.re.test(type)) return r.region;
  }
  return "unknown";
}

/**
 * 返回节点分类的置信度（0-100）。基于：规则权重 + 是否有明确类型名匹配。
 * unknown（待分类）置信度为 0。
 */
export function classifyConfidence(type) {
  if (!type) return 0;
  let best = 0;
  for (const r of TYPE_RULES) {
    if (r.re.test(type)) best = Math.max(best, r.w);
  }
  return best;
}

/**
 * 对整张图做功能识别，返回 nodeId -> region 的映射。
 * 这里做一次「连接语义修正」：采样器下游紧邻的 VAE Decode 归入「采样生成」链，
 * 而不是独立 VAE 区（更符合视觉分区直觉）。
 */
export function analyzeRegions(graphData) {
  const nodes = graphData?.nodes || [];
  const links = graphData?.links || [];
  const regionById = {};

  // 第一遍：按类型粗分
  for (const n of nodes) {
    regionById[n.id] = classifyNodeType(n.type);
  }

  // 连接索引
  const byId = {};
  for (const n of nodes) byId[n.id] = n;

  // 第二遍：语义修正
  // Sampler 下游的 VAEDecode 归入 sampler 链（图生图/文生图主链）
  // links 格式 = [link_id, origin_id, origin_slot, target_id, target_slot, type]
  for (const n of nodes) {
    const t = n.type || "";
    if (/Sampler|KSampler|SamplerCustom/i.test(t)) {
      const seen = new Set([n.id]);
      const queue = [n.id];
      while (queue.length) {
        const id = queue.shift();
        for (const l of links) {
          if (!Array.isArray(l)) continue;
          const from = l[1], to = l[3];
          if (from === id && !seen.has(to)) {
            seen.add(to);
            const dn = byId[to];
            if (dn && /VAEDecode|VAE Decode/i.test(dn.type || "")) {
              regionById[to] = "sampler";
            }
            // 只往下追一层 decode，不再深追
          }
        }
      }
    }
  }

  return regionById;
}

/**
 * 返回区域的中英双语标题（带序号前缀，序号由调用方传入）。
 */
export function regionTitle(region, seq) {
  const m = REGION_META[region] || REGION_META.unknown;
  const no = String(seq).padStart(2, "0");
  return `${no} · ${m.en}｜${m.cn}`;
}

export function regionColor(region) {
  // 各区域柔和的背景色（ComfyUI group color 格式为 {color, bgcolor}）
  const map = {
    model:      "#4C78A8",
    prompt:     "#E45756",
    lora:       "#F58518",
    sampler:    "#54A24B",
    vae:        "#72B7B2",
    latent:     "#9D7660",
    upscale:    "#EECA3B",
    postprocess:"#B279A2",
    output:     "#54A24B",
    controlnet: "#4C78A8",
    inpaint:    "#FF9DA6",
    video:      "#72B7B2",
    image_input:"#4C78A8",
    reroute:    "#BAB0AC",
    note:       "#BAB0AC",
    unknown:    "#BAB0AC",
  };
  return map[region] || "#BAB0AC";
}

export { REGION_META };
