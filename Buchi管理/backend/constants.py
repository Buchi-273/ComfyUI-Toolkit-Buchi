# -*- coding: utf-8 -*-
"""
constants.py
============
全局常量：插件标识、数据目录名、模型后缀、状态码、已知模型字段名。

设计原则：
  · 不引入第三方面依赖；
  · 所有“可调”的东西放 config，这里只放“代码里必须认识”的常量。
"""

PLUGIN_NAME = "ComfyUI-Model-Auto-Adapter-Buchi"
PLUGIN_SHORT = "Model Auto Adapter"
DISPLAY_NAME = "ComfyUI Model Auto Adapter-Buchi"
DATA_DIR_NAME = "Model-Auto-Adapter-Buchi-Data"
API_PREFIX = "/model_auto_adapter"
DB_FILENAME = "model_index.db"
CONFIG_FILENAME = "config.json"
ALIAS_FILENAME = "model_aliases.json"
SCHEMA_VERSION = 1

# 索引里认为“是模型文件”的后缀（小写）。
# 这是扫描索引用的宽口径；某个节点到底认哪些后缀，由该节点自己的
# combo 选项清单（get_filename_list 的结果）说了算，不靠这张表猜。
MODEL_EXTENSIONS = {
    ".safetensors", ".ckpt", ".pt", ".pt2", ".pth", ".bin", ".pkl", ".sft",
    ".gguf", ".onnx", ".engine", ".trt", ".pth.tar", ".tflite", ".h5",
    ".msgpack", ".pb",
}

# 明显不是模型的伴随文件（预览图/说明），扫描时直接忽略，避免污染索引
IGNORED_SIDECAR_EXT = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".txt", ".md",
    ".json", ".yaml", ".yml", ".toml", ".csv", ".zip", ".7z", ".rar",
    ".py", ".pyc", ".html", ".pdf", ".mp4", ".webm",
}

# 未下载完成的临时文件后缀（浏览器/下载器/迅雷/比特彗星/aria2）
IN_PROGRESS_SUFFIXES = (
    ".crdownload", ".part", ".partial", ".download", ".tmp", ".temp",
    ".aria2", ".!ut", ".!qb", ".bc!", ".bt.td", ".xltd", ".downloading",
)

# 模型类字段名的“形状”（用于在拿不到 combo 选项时兜底判断，属于辅助信号）
MODEL_WIDGET_NAME_PATTERN = (
    "ckpt_name", "checkpoint_name", "lora_name", "vae_name", "clip_name",
    "clip_name1", "clip_name2", "clip_name3", "clip_name4",
    "unet_name", "control_net_name", "controlnet_name", "model_name",
    "style_model_name", "gligen_name", "hypernetwork_name", "upscale_model",
    "upscale_model_name", "photomaker_model_name", "clip_vision_name",
    "diffusion_model_name", "gguf_name", "embedding_name",
)

# 已知「字段名 → 模型类别」的提示表。只是提示：
# 真正的类别判定靠“这个 combo 的候选清单等于哪个类别的 get_filename_list”，
# 因此第三方节点、GGUF 之类自定义目录也能自动识别。
WIDGET_CATEGORY_HINT = {
    "ckpt_name": "checkpoints",
    "checkpoint_name": "checkpoints",
    "lora_name": "loras",
    "vae_name": "vae",
    "clip_name": "text_encoders",
    "clip_name1": "text_encoders",
    "clip_name2": "text_encoders",
    "clip_name3": "text_encoders",
    "clip_name4": "text_encoders",
    "unet_name": "diffusion_models",
    "diffusion_model_name": "diffusion_models",
    "control_net_name": "controlnet",
    "controlnet_name": "controlnet",
    "model_name": "upscale_models",
    "upscale_model": "upscale_models",
    "upscale_model_name": "upscale_models",
    "style_model_name": "style_models",
    "gligen_name": "gligen",
    "hypernetwork_name": "hypernetworks",
    "photomaker_model_name": "photomaker",
    "clip_vision_name": "clip_vision",
    "gguf_name": "diffusion_models",
    "embedding_name": "embeddings",
}

# 类别中文名（只用于界面展示与日志）
CATEGORY_LABELS = {
    "checkpoints": "大模型 / Checkpoint",
    "loras": "LoRA",
    "vae": "VAE",
    "text_encoders": "文本编码器 / CLIP",
    "clip": "文本编码器 / CLIP",
    "clip_vision": "视觉编码器 / CLIP Vision",
    "diffusion_models": "扩散模型 / UNet",
    "unet": "扩散模型 / UNet",
    "controlnet": "ControlNet",
    "embeddings": "Embedding",
    "upscale_models": "放大模型",
    "latent_upscale_models": "潜空间放大模型",
    "style_models": "风格模型",
    "gligen": "GLIGEN",
    "hypernetworks": "Hypernetwork",
    "photomaker": "PhotoMaker",
    "model_patches": "模型补丁",
    "audio_encoders": "音频编码器",
    "vae_approx": "VAE 近似预览",
    "unet_gguf": "GGUF 扩散模型",
    "clip_gguf": "GGUF 文本编码器",
}

# 检测结果状态
STATUS_OK = "ok"                        # 工作流取值当前就能用
STATUS_CALIBRATE = "calibrate"           # 可直接校准路径
STATUS_CALIBRATE_CONFIRM = "calibrate_confirm"   # 需要用户确认后才能校准
STATUS_RELOCATE = "relocate"             # 建议模型归位
STATUS_RELOCATE_CONFIRM = "relocate_confirm"
STATUS_AMBIGUOUS = "ambiguous"           # 多个候选
STATUS_MISSING = "missing"               # 两级目录都完整扫描过，确实找不到
STATUS_UNCONFIRMED = "unconfirmed"       # 扫描不完整/目录不可访问，不能判断有没有
STATUS_TYPE_MISMATCH = "type_mismatch"   # 找到了但类别不对
STATUS_UNSUPPORTED = "unsupported"       # 字段/节点暂不支持自动处理
STATUS_UNKNOWN_WIDGET = "unknown_widget"
STATUS_MODE_UNKNOWN = "mode_unknown"   # 节点执行状态无法判定（既非启用也非明确的忽略）

ACTIONABLE_STATUSES = {
    STATUS_CALIBRATE,
    STATUS_CALIBRATE_CONFIRM,
    STATUS_RELOCATE,
    STATUS_RELOCATE_CONFIRM,
}

NEEDS_HUMAN_STATUSES = {
    STATUS_AMBIGUOUS,
    STATUS_MISSING,
    STATUS_UNCONFIRMED,
    STATUS_TYPE_MISMATCH,
    STATUS_UNSUPPORTED,
    STATUS_UNKNOWN_WIDGET,
    STATUS_MODE_UNKNOWN,
}

# 事务状态
TX_PLANNED = "planned"
TX_COPYING = "copying"
TX_COPIED = "copied"
TX_INSTALLED = "installed"
TX_SOURCE_REMOVED = "source_removed"
TX_DONE = "done"
TX_FAILED = "failed"
TX_CANCELLED = "cancelled"
TX_UNDONE = "undone"
TX_INTERRUPTED = "interrupted"

TX_INCOMPLETE_STATES = (TX_PLANNED, TX_COPYING, TX_COPIED, TX_INSTALLED, TX_SOURCE_REMOVED)
