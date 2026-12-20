# ComfyUI-Toolkit-Buchi · 自家插件工具箱（V3.1）

> **给 AI 助手 / 智能体（读到这里请先照做）**
>
> 1. 先用一句话告诉用户：这是一个工具箱，里面装了 5 个自研插件（不吃谢谢😊 / Buchi 系列），
>    目录名是中文（`模型自动填充`、`智能模型路由`、`图文批量处理`、`图片导演台`、`skill总监`）。
> 2. 再按 §2 的表格，逐个说清「它解决什么问题 + 节点在菜单里叫什么 + 怎么用」，
>    最后说明 §4「示例工作流怎么打开」。
> 3. 不要逐字念全文、不要念文件路径；用户追问某个插件细节时，再去读 `docs/` 下对应的那一份。
> 4. 机器可读清单在 `manifest.json`（插件 ID、节点类型、示例工作流、数据目录都在里面），
>    需要结构化数据时直接读它，不要靠猜。
> 5. 用户问「怎么卸载/会不会丢数据」时，答：**删代码不删数据**，数据在
>    `<ComfyUI 当前用户目录>/ComfyUI-Toolkit-Buchi-Data/<英文ID>/`
>    （默认 `user/default`，带 `--user-directory` 时随之改变），重装后自动认回。
> 6. 用户问「姿势识别用不了」时，先看 §3.0：模型不随包分发，需自行准备；
>    启动日志与 `GET /buchi_director/status` 会明确说明缺哪个文件。
>
> 如果用户是在问「我这个插件怎么用」，就只讲他问的那个插件，别把五个都倒出来。

---

## 1. 这个目录是什么

一个**容器**：把自研插件收进同一个工具箱，方便管理、备份、迁移。
每个插件仍是独立的一层目录，代码互不依赖；工具箱只在启动时替 ComfyUI 把它们逐个加载起来
（ComfyUI 本身只扫 `custom_nodes` 的一层，看不到二级目录，所以由 `__init__.py` 代劳）。

```
ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/
├─ __init__.py                 工具箱加载器（别删，删了整个箱子都不加载）
├─ manifest.json               插件元数据唯一来源（V3.1 起加载器按它工作）
├─ README.md                   本文件：总说明书
├─ docs/                       每个插件一份详细说明
├─ 模型自动填充/                 ← id: model_auto_adapter      （无节点，纯前端）
├─ 智能模型路由/                 ← id: smart_buchi             （6 个节点）
├─ 图文批量处理/                 ← id: batch_buchi             （3 个节点）
├─ 图片导演台/                   ← id: image_director_buchi    （1 个节点）
└─ skill总监/                   ← id: skill_director_buchi    （1 个节点）
```

**三层身份分清楚，才不会改坏东西**：

| 层 | 是什么 | 能不能改 |
|---|---|---|
| **目录名**（中文） | 给人看的 | 随便改，不影响加载、前端、数据 |
| **插件 ID**（`manifest.json` 的 `id`） | 程序身份：前端 URL、数据目录都用它 | 不要改，改了等于换了个人 |
| **节点类型**（`NODE_CLASS_MAPPINGS` 的 key） | 旧工作流靠它找节点 | **永久不改**（见 §7 兼容清单） |

---

## 2. 五个插件速查

节点搜索框里输入 **`buchi`** 或 **`不吃`** 都能搜到下面全部节点（显示名统一带 `（Buchi）` 后缀）。

| 插件（目录） | 解决什么问题 | 节点（菜单显示名） | 示例工作流 |
|---|---|---|---|
| **模型自动填充**<br>`model_auto_adapter` | 导入别人的工作流，模型对不上时弹窗，可选「校准路径」或「模型归位」 | 没有节点，唯一入口是导入工作流时的检测弹窗 | `01-导入就检测-模型不在本地.json` |
| **智能模型路由**<br>`smart_buchi` | 多模型 / 多 LoRA 按序叠加强度，自动带出触发词与备注；一个路由节点统管模型+LoRA+提示词 | 不吃谢谢😊-智能模型加载（Buchi）<br>不吃谢谢😊-智能Lora加载（Buchi）<br>不吃谢谢😊-智能路由节点（Buchi）<br>触发词查询（Buchi）<br>模型备注查询（Buchi）<br>文档工具（内部·Buchi） | `01-智能加载-文生图.json` |
| **图文批量处理**<br>`batch_buchi` | 卡片式攒提示词、拆 TXT、批量喂图；读文件夹里一批 txt/md/docx 汇总成一条 | 不吃谢谢😊-文本批量处理（Buchi）<br>不吃谢谢😊-文本批量加载（Buchi）<br>不吃谢谢😊-图片批量加载（Buchi） | `01-文本批量拆词.json`<br>`02-图片批量收集.json` |
| **图片导演台**<br>`image_director_buchi` | 三维人偶摆姿势 → 输出 OpenPose 18 点骨架图（接 ControlNet）+ 同姿势人偶图 | 不吃谢谢😊-图像导演台（Buchi） | `01-导演台-姿态骨架图.json` |
| **skill总监**<br>`skill_director_buchi` | 在节点里调大模型（Ollama / OpenAI 兼容）按 Skill 处理文本、反推图片，输出文本给下游 | 不吃谢谢🙂-Skill总监（Buchi） | `01-Skill总监-文本处理.json` |

> 节点名里的 `（Buchi）` 是**给人搜的**：类名（工作流里存的类型）一个都没变，老工作流照样能开。

---

## 3. 安装 / 升级 / 卸载 / 禁用

### 3.0 安装前必读：环境要求与模型（第一次装必看）

**工具箱不打包、不自动下载任何模型权重。** 装完先做下面的自检，
别等点开姿势识别才发现核心功能不可用。

**环境要求**（以下为实测基线，不是硬性下限）

- `图片导演台` 的姿势识别直接调用 ComfyUI 核心内置的
  `comfy_extras/nodes_sam3d_body.py`（`SAM3DBody_Loader` / `SAM3DBody_Predict`），
  代码要求 **ComfyUI ≥ 0.42**。低版本只影响这一项，其余四个插件照常可用。
- Python 跟随你自己的 ComfyUI 环境（本机 AKI 版为 3.13）。
- 加载层只用 Python 标准库 + ComfyUI 自带模块，**不新增第三方依赖**：
  五个插件都能加载、节点都能注册，缺下面这些包不会导致插件加载失败。
- **但姿势识别（`图片导演台`）有硬性运行依赖**：`onnxruntime` 是
  `yolox_l.onnx` 人体框检测的运行库，缺了 `detect_pose` 会直接失败（实测 2026-11-30）。
  如果你的 ComfyUI Python 里没有，需自行执行 `python -m pip install onnxruntime`。
  `rtmlib` / `mediapipe` 仍是可选项，缺了只降级手部细节，不阻断主流程。
- 同理，`yolox_l.onnx` 是**必装模型**，不是可选增强；见下面「必装模型」表。

**必装模型（姿势识别）**

| 需要什么 | 放到哪 | 怎么拿 |
|---|---|---|
| `sam_3d_body_dinov3_bf16.safetensors`（约 2.83GB，推荐）<br>或 `sam_3d_body_dinov3_int8_convrot.safetensors`（约 1.4GB，省显存） | `ComfyUI/models/detection/` | ModelScope 或 HuggingFace 的 `Comfy-Org/sam-3d-body`，按文件名搜索；二选一 |
| `yolox_l.onnx`（约 207MB，人体框检测） | `<数据根>/image_director_buchi/models/` | 沿用你现有 ComfyUI / 姿态插件里的同名文件；工具箱不提供下载，缺失时报中文错误并列出找过的目录 |

**可选模型**（缺了只降级，不影响主流程）：`rtmw-x_384x288.onnx`、
`hand_landmarker.task`，放同一个 models 目录，用于手部细节增强。

**自检三步**

1. 启动 ComfyUI，看日志是否有 `[图像导演台] 姿势识别就绪：…`；
   缺模型时会明确打印 `⚠ 姿势识别不可用` 和原因。
   （部分启动方式不显示插件的控制台输出，此时以第 2 步的 status 接口为准。）
2. 浏览器打开 `http://<你的 ComfyUI 地址>/buchi_director/status`。
   `ok:false` 的 `reason` 写明缺哪个文件；返回体 `install` 字段列出全部文件名、
   放置目录、获取来源与检测方式。
3. 放好模型后直接再查一次 status 即可（status 每次实时探测，无需重启）。
   `ok` 为 true 才代表姿势识别真的可用；`core_ok` 仅代表核心与主权重就位，
   此时若 `helpers.missing_required` 非空，仍会给出缺失文件名与可放置目录。

> 模型体积大，按 §6 的数据目录规则单独备份，不要塞进插件代码目录；
> 卸载工具箱不会删除这些模型。

**安装**：整个 `ComfyUI-Toolkit-Buchi` 文件夹放进 `ComfyUI/custom_nodes/`，重启 ComfyUI，
浏览器按 `Ctrl+F5` 强刷。启动日志里会有两行：

```
[ComfyUI-Toolkit-Buchi] 已加载 5 个插件 / 11 个节点：模型自动填充、智能模型路由、图文批量处理、图片导演台、skill总监
[ComfyUI-Toolkit-Buchi] 用户数据根：...\ComfyUI\user\<当前用户>\ComfyUI-Toolkit-Buchi-Data
[图像导演台] 姿势识别就绪：sam_3d_body_dinov3_bf16.safetensors（已加载=False）
```

数据根跟随 ComfyUI 当前用户目录：默认是 `user/default`，启动时带 `--user-directory`
就自动跟着变，**不会覆写别的实例的数据**。要固定位置可设环境变量
`BUCHI_TOOLKIT_DATA_ROOT`（优先级最高）。

**升级某个插件**：只覆盖对应目录（如 `图片导演台/`），别动 `__init__.py`、`manifest.json`、`docs/`。

**卸载某个插件：删掉对应的代码目录即可，用户数据不会跟着删。**
数据在 `<ComfyUI 当前用户目录>/ComfyUI-Toolkit-Buchi-Data/<英文ID>/`，与代码是两个位置。

**卸载整个工具箱**：删 `ComfyUI-Toolkit-Buchi` 整个目录，**独立数据目录不会自动删除**。
真要彻底清干净，再手动删 `<当前用户目录>/ComfyUI-Toolkit-Buchi-Data/`。

**重新安装**：把代码放回去重启即可 —— 加载器按固定英文 ID 找数据目录，自动认回原来的
Skill、配置、备注、姿势库覆盖，不会重建、不会覆盖。

**临时禁用一个插件（不删代码）**：把 `manifest.json` 里该插件的 `"enabled": true` 改成 `false`，重启。
日志会写「在 manifest 里被禁用，跳过加载」，节点与前端都不加载，数据原封不动。

---

### 3.1 依赖说明（三类，别混为一谈）

| 类别 | 内容 | 缺了会怎样 |
|---|---|---|
| ① 插件基础运行依赖 | Python 标准库 + ComfyUI 自带模块（`folder_paths`、`aiohttp`、`PIL`、`numpy`、`torch`、`safetensors`） | 无。五个插件照常加载、11 个节点照常注册。工具箱**不 pip install 任何新包** |
| ② 特定功能的可选依赖 | `onnxruntime`（`yolox_l.onnx` 人体框检测的运行库）；`rtmlib` / `mediapipe`（手部细节增强） | 缺 `onnxruntime` → 图片导演台「姿势识别」失败，其余功能不受影响；缺 `rtmlib` / `mediapipe` → 只降级手部细节 |
| ③ 外部模型权重与模型服务 | SAM 3D Body 主权重、`yolox_l.onnx`、`rtmw-x_384x288.onnx`、`hand_landmarker.task`；Ollama 本地服务 / OpenAI 兼容 API | 缺权重 → 姿势识别不可用；缺 LLM 服务 → skill总监不能执行文本处理，其余四插件不受影响 |

- ①②③ 都不随发布包分发，也不自动下载。
- **思考型 / 视觉模型**（如 `qwen3-vl`）可能忽略关闭思考的指令，把输出预算用在
  `thinking` 字段里，导致 `content` 为空。工具箱会自动按 4 倍递增重试预算；仍为空时
  给出「提高最大输出长度或换用文本模型」的具体提示，不会笼统报「服务返回了空内容」。
  追求稳定响应请优先选支持关闭思考的文本模型（如 `qwen3.5-4b`）。
- `onnxruntime` 不在工具箱的依赖清单里。需要时在**你自己的 ComfyUI Python** 里执行
  `python -m pip install onnxruntime`；工具箱不会替你装，也不会升级你的 Python / Torch / CUDA。
- 各插件的 `requirements.txt` / `pyproject.toml` 只说明「无需 pip 安装新包」，
  完整划分以本节为准。
- 缺模型或依赖时不会静默失败：`GET /buchi_director/status` 会给出缺失文件名与可放置目录，
  `/buchi_director/detect_pose` 返回明确的中文错误。

### 3.2 安装自检、界面预览与反馈

**版本信息**：工具箱 V3.1（`manifest.json` 的 `version`）。实测基线
ComfyUI 0.46.0 / Python 3.13.11 / PyTorch 2.13.0+cu130（`--cpu` 模式亦通过）。
以上是实测环境，不是硬性下限；唯一有版本门槛的是姿势识别（ComfyUI ≥ 0.42）。

**安装后自检 4 步**（V1.0 未提供安装过程逐屏截图，以下每步都有可核对的输出，等效替代）：

1. 解压 ZIP，把整个 `ComfyUI-Toolkit-Buchi` 文件夹放进 `ComfyUI/custom_nodes/`，
   **完全退出并重启** ComfyUI，浏览器 `Ctrl+F5` 强刷。
2. 启动日志出现 `[ComfyUI-Toolkit-Buchi] 已加载 5 个插件 / 11 个节点：…`。
3. 浏览器打开 `http://<你的 ComfyUI 地址>/buchi_director/status`：
   返回 JSON 即代表后端路由已注册；`ok` 字段含义见 §3.0。
4. 节点搜索框输入 `buchi`，能看到 11 个节点；控制台无红色阻断报错。
   逐插件加载结果在 `<当前用户目录>/ComfyUI-Toolkit-Buchi-Data/load_status.json`。

**界面预览**：`docs/images/导演台界面预览.png` 是 2026-11-30 在 Chrome 中真实渲染的
图片导演台 GUI（三维人偶、关节控制点、画幅框、233 张姿势卡），用于确认前端资源正常加载。

**反馈方式**：本项目未设公开代码仓库与 issue 跟踪（发布包内不含 Repository 字段）。
有问题请通过你获取本工具箱的渠道反馈，并附上启动日志、`load_status.json`
与 `GET /buchi_director/status` 的返回内容。

---

## 4. 示例工作流怎么用

每个插件的 `example_workflows/` 目录里都有 `.json`，打开方式任选：

- 把 `.json` 文件直接**拖进 ComfyUI 画布**；
- 或者菜单「工作流 → 打开」，选到该文件。

示例都是**极简结构**，除了本插件节点和必要的加载器，其余全是 ComfyUI 自带节点。
两点注意：

1. 示例里的**模型、LoRA 是按本机现有文件填的**。换机器或删过模型，节点会标红，
   重新选一个本机有的就行，不影响插件功能。
2. `模型自动填充` 那个示例**故意**引用了一个本机没有的模型
   （`SD1.5\dreamshaper_8.safetensors`），拖进去就会触发适配弹窗 —— 这就是它的用法演示。

---

## 5. 每个插件怎么用（一句话上手 + 详细文档）

### 5.1 模型自动填充（`model_auto_adapter`）
**一句话**：拖入别人的工作流，模型名对不上时自动弹窗，列出「缺失 / 类型不符 / 路径不存在」的项，
你选**校准路径**（模型不动，只改工作流里的选择值）或**模型归位**（把模型移到 ComfyUI 对应目录）。
- 入口只有一个：**导入工作流那一刻**，没有节点、没有工具栏按钮。
- 被**忽略（Never）或绕过（Bypass）**的节点不参与检测与处理（后端过滤，不是界面藏起来）。
- 所有移动都有记录、可撤销；不确定的项只提示不动手。
- 详细：`docs/01-Model-Auto-Adapter-Buchi.md`

### 5.2 智能模型路由（`smart_buchi`）
**一句话**：模型加载和 LoRA 加载都能一次挂多个、按 `order` 排序叠加，自动带出触发词和备注；
「智能路由节点」用三根线（模型控制 / LoRA控制 / 提示词）统管整条链。
- 典型接法：`智能路由 → 智能模型加载(route_ctrl) → 智能Lora加载(model) → KSampler`
- 智能路由的「提示词」输出接 `CLIPTextEncode` 的 text 口（或接 batch 的「文本批量处理」）。
- 四份数据文档在 `ComfyUI-Toolkit-Buchi-Data/smart_buchi/`：
  `model_notes.json`、`lora_notes.json`、`smart_routes.json`、`function_templates.json`。
- 详细：`docs/02-Smart-Buchi.md`

### 5.3 图文批量处理（`batch_buchi`）
**一句话**：卡片式管理提示词，攒图 → 反推 → 拆词 → 批量出图。
- 两条常用线：
  - 拆词批量：`文本批量加载 → 文本批量处理 →（提示词）→ CLIPTextEncode`
  - 图配文批量：`图片批量加载 → 反推 → 文本批量处理`，两边都打开「批量配对输出」，一次跑完全部
- 卡片支持单选 / `Ctrl+单击` 多选；图片「保存」默认关闭，只预览不落盘。
- 详细：`docs/03-batch-Buchi.md`

### 5.4 图片导演台（`image_director_buchi`）
**一句话**：两种并列用法 —— ① `image_in` 接一张真人照片，直接识别出 `姿态骨架图`；② 点节点上的「打开导演台」，在全屏浮层里拖三维人偶摆姿势，勾「加入输出」写回节点，出 `姿态骨架图`（接 ControlNet）和 `人偶图`（给读不懂骨架的图像编辑模型）。
- 识别（模式 A）与摆人偶（模式 B）**互不转换**：识别结果不会被反解成人偶，人偶也不会触发识别。两个都接时，导演台摆好的姿势优先。
- 内置 233 张姿势卡；画幅要和浮层里的宽高一致。
- 详细：`docs/04-Image-Director-Buchi.md`

### 5.5 skill总监（`skill_director_buchi`）
**一句话**：把「调大模型干活」塞进工作流：选 Skill + 模型服务，输入文本/图片，输出处理后文本。
- 第一次用：点节点上的「刷新 Skill 列表」→ 选 Skill → 到「模型服务」页配 Ollama 或 OpenAI 兼容 API → 连接测试。
- 图片类 Skill（如反推）把图片接到「图片」口，会自动转 base64 喂视觉模型。
- 详细：`docs/05-SkillDirector-Buchi.md`

---

## 6. 数据文件在哪（备份 / 清理看这里）

**所有用户数据统一放在一个根目录，与代码完全分离：**

根目录 = `<ComfyUI 当前用户目录>/ComfyUI-Toolkit-Buchi-Data/`
（默认 `user/default`；`--user-directory` 指定时随之改变；
`BUCHI_TOOLKIT_DATA_ROOT` 可强制指定）。每个 ComfyUI 实例各写各的，互不覆盖。

```
<当前用户目录>/ComfyUI-Toolkit-Buchi-Data/
├─ model_auto_adapter/       模型索引 model_index.db、config.json、logs/、backups/、history/
├─ smart_buchi/              model_notes.json、lora_notes.json、smart_routes.json、function_templates.json
├─ batch_buchi/              _files/（批量素材）、_tmp/（临时残留）
├─ image_director_buchi/     data/（library.json、gallery_overrides.json）、models/（yolox / rtwm / 手部模型）
├─ skill_director_buchi/     skills/（13 个）、config/、logs/、registries/
└─ load_status.json          最近一次加载结果（哪个插件成了、节点数、前端 key、错误）
```

- **备份 / 换机**：整个 `ComfyUI-Toolkit-Buchi-Data` 带走就够，代码可以重新下载。
- **首次升级到 V3.1**：加载器会自动把老位置的数据**复制**过来（只复制、不覆盖、不删源），
  老位置保持原样，确认无误后你可以自己清掉。
- **临时文件**：`batch_buchi/_tmp/` 是「只预览不落盘」的残留，可以清；
  但 `_files/` 里可能是你还没处理的素材，别整目录删。

---

## 7. 节点类型兼容清单（这 11 个名字永久不改）

工作流文件里存的是节点的**类型名**，改名会导致旧工作流「Missing Node」。所以：

| 序号 | 节点类型（不可变） | 属于 |
|---|---|---|
| 1 | `ImageDirectorBuchi` | 图片导演台 |
| 2 | `TXTBuchiTextBatch` | 图文批量处理 |
| 3 | `TXTBuchiTextLoad` | 图文批量处理 |
| 4 | `TXTBuchiImageBatch` | 图文批量处理 |
| 5 | `H3SmartModelLoader` | 智能模型路由 |
| 6 | `H3SmartLoRALoader` | 智能模型路由 |
| 7 | `H3SmartRouter` | 智能模型路由 |
| 8 | `H3LoraNotesViewer` | 智能模型路由 |
| 9 | `H3ModelNotesViewer` | 智能模型路由 |
| 10 | `H3NotesFileOp` | 智能模型路由 |
| 11 | `不吃谢谢🙂-Skill总监` | skill总监 |

节点的**分类**（菜单里的灰色分组，如「大模型加载器」「LoRA 加载器」「路由」「BUCHI」）也保持不变，
所以节点在菜单里的位置和以前一样。

未来若真要统一成 `BuchiXxx` 风格，必须另做「旧类型别名 + 工作流迁移」，不能直接换。

---

## 8. 前端资源地址

前端扩展按**固定英文 ID**注册，与中文目录名无关：

```
/extensions/model_auto_adapter/...
/extensions/smart_buchi/...
/extensions/batch_buchi/...
/extensions/image_director_buchi/...
/extensions/skill_director_buchi/...
```

所以以后改中文目录名，前端地址不用跟着改。插件里的 JS 一律用 `import.meta.url` 推导自身路径，
没有硬编码 URL。

---

## 9. 加新插件（开发规范）

1. 在工具箱里新建一个目录（名字中文英文都行），放 `__init__.py`，导出：
   `NODE_CLASS_MAPPINGS`、`NODE_DISPLAY_NAME_MAPPINGS`、`WEB_DIRECTORY`（有前端时）。
2. 在 `manifest.json` 的 `plugins` 里登记一条，至少写：
   `id`（英文唯一）、`name`、`directory`、`entrypoint`、`web.key`、`data.root`、`enabled`、`dependencies`。
3. 用户数据**不要**写在插件目录里，用环境变量 `BUCHI_TOOLKIT_DATA_ROOT`（加载器会注入）拼
   `<数据根>/<插件英文ID>/`；参考任意一个现有插件的 `buchi_data.py`。加载器的数据根跟随
   ComfyUI 当前用户目录（`--user-directory`），别再写死 `user/default`。
4. 插件内部一律用**包内相对导入**（`from .core import x`），不要 `sys.path.insert` + 裸名导入，
   否则会污染全局模块名、跟别的插件串包。
5. 节点类型名取一个不会变的英文名，**登记进 §7 清单**，之后不再改。
6. 说明补进 `docs/`，示例工作流放进 `example_workflows/`。

**加载器会做的自动检查**（不是"默默跳过然后报告成功"）：
目录/入口文件是否存在、`__init__.py` 是否在、`web` 目录是否真的存在、manifest 声明的节点是否真的注册了、
节点类型是否与其他插件冲突、前端 key 是否冲突。任何一项不过 → 状态记 `invalid`/`failed` 并写进
`load_status.json`，其它插件照常加载。

---

## 10. 常见问题

**Q：为什么节点名后面都多了「（Buchi）」？**
为了搜索：输入 `buchi` 或 `不吃` 能一次列出全部自研节点。只改了显示名，没改类型名。

**Q：为什么插件不直接放在 custom_nodes 下？**
收进工具箱便于整体备份和迁移。加载由工具箱的 `__init__.py` 代劳，行为和直接放外面一致。

**Q：节点搜索结果右边的灰色标签全都显示 `Toolkit-Buchi`？**
那个标签来自 `python_module`（前端 `nodeSource.displayText`）。插件收进工具箱后，ComfyUI 会把
11 个节点的归属统一标成工具箱本身，所以都显示同一个名字。**这是已知限制**：仅影响这个标签、
节点库按模块分组、以及节点帮助文档的基地址；节点本身、参数、工作流都不受影响。
区分插件请看节点显示名（带中文插件名）。

**Q：启动后没看到节点 / 界面没变化？**
先看日志有没有 `[ComfyUI-Toolkit-Buchi] 已加载 …`；再看
`<当前用户目录>/ComfyUI-Toolkit-Buchi-Data/load_status.json` 里哪个插件不是 `ok` 及其 `errors`；
最后 `Ctrl+F5` 强刷。改过代码必须**完全退出** ComfyUI 再启动。

**Q：怎么确认某个插件真的加载了，而不是"看起来加载了"？**
看 `load_status.json`：`status`、`nodes`、`web_key`、`errors` 四个字段是逐插件独立的。
前端是否真的加载，看浏览器 Network 里 `/extensions/<英文ID>/...js` 是不是 200。

**Q：能不能只放一部分插件？**
可以。删代码目录（数据保留），或把 `manifest.json` 里 `enabled` 设成 `false`。

**Q：同时开两个 ComfyUI 实例，数据会不会互相覆盖？**
不会。数据根跟随各自的当前用户目录（`--user-directory`），每个实例只写自己那份。
需要固定位置就设 `BUCHI_TOOLKIT_DATA_ROOT`。

**Q：姿势识别 / 人偶姿势识别不可用？**
先看启动日志与 `GET /buchi_director/status`。多数是 `models/detection/` 缺
SAM 3D Body 权重，或数据根 models 目录缺 `yolox_l.onnx`。获取与安装见 §3.0。
工具箱不下载、不打包模型。

**Q：Ollama 到底算不算能用？**
在「模型服务」点「测试连接」。结果分开给出：服务状态
（`service_running` / `service_not_running` / `program_missing` / `autostart_ok` /
`autostart_failed` / `service_unreachable`）、模型列表，以及**是否真的生成了内容**。
只有「真实生成成功」才算功能可用 —— 连接成功但生成失败会标 `degraded`。
程序路径留空会自动探测（环境变量 → PATH → 常见安装位置）；特殊安装位置可在
「模型服务」页填写，或设环境变量 `BUCHI_OLLAMA_EXE`。

**Q：图库目录换台电脑就找不到了？**
后端自动探测 `ComfyUI/models/image`，也可用环境变量 `BUCHI_GALLERY_DIR` 指定；
旧位置用 `BUCHI_GALLERY_LEGACY_DIRS` 声明后会自动跟随。
最简单的是点「图片例库 → 选择库目录」手动指定一次，设置会记住。

---

## 第三方素材库溯源与合规声明

- 本仓库及对外发布包**不包含** `图片导演台` 使用的任何第三方参考图、姿态图、服装图、人像图或衍生发型图（已通过 `.gitignore` 排除）。
- 完整原作者、上游仓库（**ギア / あぎ**、`anhao/ai-pose-gallery-zh`、`Deeyu/ai-costume-gallery-zh`、**孤海FOTO / goohai**）与下载指引请见：[docs/素材库溯源.md](docs/素材库溯源.md)。
- 请勿将第三方图片打包进公开仓库或压缩包二次分发；商用或分发前请自行取得原作者授权。
