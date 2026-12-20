# 智能模型路由（smart_buchi）· 使用说明

ComfyUI 自定义节点。加载多个 LoRA,自动把触发词加到提示词最前面,并在节点下方显示每个 LoRA 的使用注意事项。

---

## 安装位置

```
ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/智能模型路由/
```

数据文档(你自己维护):

```
ComfyUI/lora_notes.json
```

## 启动方式

重启 ComfyUI 即可。**不需要重装 ComfyUI,不需要换 Python,不需要装任何依赖。**

前端如果没刷新说明框,按 `Ctrl+F5` 强制刷新浏览器。

---

## 节点

### 1. H3 Smart LoRA Loader(主节点)

分类在 `H3/loaders`。

**输入**

| 参数 | 说明 |
|---|---|
| model / clip | 从上游接模型和 CLIP |
| prompt | 原始提示词,触发词会自动加在它前面 |
| enable_injection | 总开关。关掉后 LoRA 照常加载,只是不注入触发词 |
| remove_duplicate | 触发词去重 |
| trigger_first | 触发词放前面。关掉则放后面 |
| LoRA 1~5 | 每槽位有:name / 模型强度 / CLIP 强度 / 自动检测开关 / 手动触发词 |

**输出**

| 输出 | 说明 |
|---|---|
| MODEL | 加载后的模型,接采样器 |
| CLIP | 加载后的 CLIP |
| TRIGGER_WORDS | 逗号分隔的触发词,可接别的节点 |
| FINAL_PROMPT | 注入后的完整提示词,接 CLIP Text Encode |
| USAGE_NOTES | 注意事项文本,自动显示在节点下方 |

### 2. H3 Lora Notes Viewer(查询工具)

按文件名查文档里登记了什么,不加载 LoRA。写完文档后用它验证有没有登记成功。

分类在 `H3/loaders`。

---

## 使用方法

1. 把 `H3 Smart LoRA Loader` 拖进工作流
2. 接上 model 和 clip(从 Checkpoint Loader 那类节点)
3. 在 LoRA 1~5 里选文件,填权重
4. prompt 框里写你的提示词
5. `FINAL_PROMPT` 接到 `CLIP Text Encode` 的 positive
6. 执行

### 典型接法

```
Checkpoint Loader ──┬── MODEL ──┐
                    └── CLIP  ──┤
                                 ▼
                   H3 Smart LoRA Loader
                                 │
              MODEL ─────────────┼──→ 采样器
                                 │
              FINAL_PROMPT ──────┴──→ CLIP Text Encode (positive)
```

---

## 怎么写 lora_notes.json

这是本插件的核心。**触发词由你自己写,插件只负责读和注入。**

### 为什么不用自动检测

实测本机 117 个 LoRA:

- 含 `trigger_words` / `activation_text` / `keywords` 等标准字段的:**0 个**
- 含 `ss_tag_frequency` 的:14 个,但内容是训练标签统计,不是触发词
- 这些 LoRA 多数是 ai-toolkit 训练的,ai-toolkit 不把触发词写进 safetensors

也试过用 sha256 去 Civitai 反查 `trainedWords`,77 个文件命中 0 个(这些是中文圈自建包,没上传到 Civitai)。

所以改成手工维护文档 —— 你最清楚每个 LoRA 的触发词是什么。

### 两种写法

**最简:只写触发词**

```json
{
  "wushu_action.safetensors": "wushu_action"
}
```

**完整:触发词 + 注意事项**

```json
{
  "JOKER141H3_Combat_V2（基础战斗）": {
    "trigger": "joker141_h3_combat",
    "weight_hint": "0.7-0.9",
    "notes": "H3 基础战斗 LoRA,配合 FL2VA / No-ADALN 使用。\n权重超过 1.0 容易出现肢体扭曲,建议 0.7~0.9。",
    "aliases": ["joker141_combat"]
  }
}
```

### 字段说明

| 字段 | 必填 | 说明 |
|---|---|---|
| `trigger` | 否 | 触发词,多个用英文逗号分隔。留空表示这 LoRA 不需要触发词 |
| `notes` | 否 | 使用注意事项,会显示在节点下方。`\n` 换行 |
| `weight_hint` | 否 | 推荐权重,只是提示,不会自动填进强度框 |
| `aliases` | 否 | 别名,备用匹配 |

### key 怎么写

**不用写全名,写任意一部分就行,大小写不敏感。**

- 写 `"joker141"` → 匹配 `JOKER141 Bunny_weapon_combat.safetensors`
- 写 `"Combat_V2"` → 匹配 `JOKER141H3_Combat_V2（基础战斗）.safetensors`
- 写完整文件名 → 也能匹配

匹配时取**最具体**的那条(完全相等 > 包含关系 > 长的优先)。

### 注释

以 `_` 开头的 key 会被忽略,可以拿来写说明。文件开头已经有一段 `_说明` 示范。

### 改完怎么生效

保存文件 → 重启 ComfyUI(或用 `H3 Lora Notes Viewer` 查一下确认读到了)。

---

## 触发词优先级

```
手动触发词(节点里填的)
    ↓
lora_notes.json 里写的
    ↓
safetensors metadata(兜底,本机基本没有)
    ↓
None
```

手动填了就用手动值,覆盖文档里的。

---

## 行为细节

**去重**:比较时忽略大小写和空格,输出保留你写的原始大小写。三个 LoRA 分别是 `wushu` / `wushu` / `kungfu`,结果是 `wushu, kungfu`。

**防重复注入**:原提示词里已经有某个触发词就不会再加。`wushu, a woman fighting` 配上触发词 `wushu`,结果还是 `wushu, a woman fighting`。

**顺序**:按 LoRA 1→5 的槽位顺序,不会自动重排。

**原提示词为空**:只输出触发词。

**没有触发词的 LoRA**:正常加载,说明里显示 `触发词: None`,不报错。

**权重不受影响**:填 0.8 就是 0.8。触发词功能和权重加载完全独立,不会互相干扰。

---

## 水印

三个节点的面板最底部都有一行：

> 🔒 插件更新关注抖音66953312173

**它只在「你点了这个节点」的时候才显示。** 点节点以外任何地方（空白画布、别的节点），
水印立刻消失。

藏起来的时候那块位置**仍然留着**，所以节点高度不会因为点来点去一缩一长地跳；
只是字看不见而已。

文案与校验值只存在后端的 `watermark.py`，前端只负责显示、并用后端下发的期望值再独立
复算一次哈希。改过插件文件就会显示"⚠ 水印校验失败"，并在控制台红字报警。
**本地水印做不到 100% 不可篡改**，它的作用是"改动一定会被发现并暴露"。

---

## 支持的 metadata 字段

兜底读取,只读文件头不加载权重:

`trigger_words`、`activation_text`、`activation`、`keywords`、`trigger`

参考标签(不当作触发词,仅在文档没登记时用于展示):
`ss_tag_frequency`、`tags`、`caption`、`prompt`

文档里有登记时,以文档为准,不读 metadata。

---

## 已知限制

**1. 不会真的去改原生 Prompt 文本框**
这是故意的。ComfyUI 前端 UI 结构会随版本变,第一版不去动它。`FINAL_PROMPT` 是个独立输出,你把它接到 `CLIP Text Encode` 即可。想要「视觉上直接改文本框」得等前端稳定后再做。

**2. 槽位固定 5 个**
想加更多要改 `nodes.py` 里的 `MAX_LORA = 5`。

**3. 只对 LoRA 生效**
检测的是 `models/loras` 目录。ControlNet、IPAdapter 这些不参与。

**4. 注意事项是执行后才显示**
ComfyUI 的机制是节点执行时才算值,所以要执行一次才看到内容。

**5. 匹配可能撞车**
如果你有两个 LoRA 名字都很短且互为子串(比如 `a_skin` 和 `a_skin_detail`),写得短的可能会被误匹配。key 写长一点、具体一点更稳。

**6. 改文档要重启**
读文档有缓存(按文件修改时间判断),但为了简单没做热重载。

---

## 环境安全说明

这个插件:

- 只用 Python 标准库 + ComfyUI 自带的 safetensors
- 不装任何新包,不改 `requirements.txt` 之外的东西
- 不改系统 Python、PATH、环境变量、CUDA、PyTorch、注册表
- 不改 ComfyUI 核心代码,不覆盖原生节点
- 不改任何现有 LoRA 权重文件
- 不扫描 ComfyUI 目录以外的任何位置
- 权重加载直接调用原生 `comfy.sd.load_lora_for_models`,没自己实现算法,所以 H3 / FL2VA / No-ADALN / 普通 LoRA 的兼容性完全继承原生行为

---

## 自测

```bash
python custom_nodes/ComfyUI-Toolkit-Buchi/智能模型路由/test_h3.py
```

覆盖合并规则、去重、防重复注入、优先级、坏文档容错、真实 LoRA 的 metadata 读取。当前 57 项全部通过。

---

## 文件说明

| 文件 | 作用 |
|---|---|
| `__init__.py` | 节点注册入口 |
| `nodes.py` | 两个节点定义 + 原生加载调用 |
| `lora_notes_db.py` | 读 `lora_notes.json`,负责匹配 |
| `lora_metadata.py` | 读 safetensors metadata(兜底) |
| `trigger_parser.py` | 决定最终用哪个触发词 |
| `prompt_manager.py` | 合并 / 去重 / 防重复注入 |
| `web/h3_smart_lora.js` | 前端,在节点下方显示说明 |
| `test_h3.py` | 自测脚本 |
| `requirements.txt` | 依赖说明(实际不需要装) |
