<div align="center">

<img src="docs/images/buchi-logo.png" alt="Buchi管理 V4" width="260" />

# ComfyUI-Toolkit-Buchi

**不吃谢谢 Buchi · 个人 ComfyUI 资源管理与出图效率工具箱（V4.0）**

*All-in-one ComfyUI toolkit: LoRA / Model / Workflow / Image Manager, Smart Model Router, Batch Processor, Skill Director & Pose Gallery.*

把 **资源管理 · 个人知识库 · 引用关系反查 · 智能模型路由 · 图文批量 · Skill总监 · 图片导演台** 打通成一套可联动的系统

<p>
  <img src="https://img.shields.io/badge/Version-V4.0-f5c542?style=flat-square" alt="Version V4.0" />
  <img src="https://img.shields.io/badge/ComfyUI-Custom%20Nodes-4c8bf5?style=flat-square" alt="ComfyUI Custom Nodes" />
  <img src="https://img.shields.io/badge/License-个人免费%20%2F%20非商业-2ea043?style=flat-square" alt="License" />
</p>

<p>
  <a href="#一为什么做这个工具箱痛点与方案一一对应">核心定位与痛点</a> ·
  <a href="#二五大模块详解与界面预览">五大模块与截图</a> ·
  <a href="#三核心架构数据共享与跨模块联动">数据共享与联动</a> ·
  <a href="#四安装更新与卸载">安装使用</a> ·
  <a href="#五常见问题-faq">FAQ</a> ·
  <a href="#六第三方素材库原始地址与合规指引">素材溯源</a> ·
  <a href="#七授权协议与免责声明">授权声明</a>
</p>

</div>

---

## 一、为什么做这个工具箱？（痛点与方案一一对应）

它不是又一个插件市场，也不是堆节点的合集，而是面向个人 ComfyUI 工作环境的**一体化资源管理与出图效率中心**——解决 **「资源管理 · 个人知识管理 · 资源关系管理」** 三个层次的真实问题。

下面 **5 个痛点** 与第二节的 **5 大模块** 严格一一对应：

| # | 真实痛点 | 传统做法 | 对应模块与解决方案 |
| :---: | :--- | :--- | :--- |
| **1** | **资产分散、没备注、不敢删**：模型/LoRA/工作流/图片/插件越攒越多，记不住用法，删文件怕搞崩工作流 | 翻硬盘、建 Excel、盲删赌运气 | **Buchi管理**：6 大模块统一管理 + 个人备注独立存储 + **引用关系反查与风险预警** + 图片资产库与双栏对比 |
| **2** | **换模型/LoRA 改一堆线**：每次换底模都要改节点、重连、手动贴触发词，备注和节点各写各的 | 删旧节点、重连、到处复制触发词 | **智能模型路由**：`智能路由节点` 三根线统管整条链；与 **Buchi管理共享同一份备注数据**，一处修改实时同步 |
| **3** | **批量跑图机械重复**：几十上百条提示词或参考图，手动复制粘贴、改序号跑到崩溃 | 手动改文本框、逐张点运行 | **图文批量处理**：网格选图、智能拆 TXT、自动去重、图配文自动配对、按序自动流转 |
| **4** | **不同模型提示词写法各异**：换模型就要重查文档、手改提示词格式，费时又容易写歪 | 手翻文档、反复试错 | **Skill总监**：自动感知画布中的模型系列与任务类型，按目标模型方言一键改写并支持试跑对比 |
| **5** | **控姿/服装/脸型找图麻烦**：开一堆网页、存一堆文件夹，每次都要手动切图上传 | 切窗口、拖文件夹 | **图片导演台**：本地化统一筛选姿势 / 服装 / 人像参考图并输出骨架/参考图（第三方素材需自行下载） |

---

## 二、五大模块详解与界面预览

### 1. Buchi管理（侧边栏一站式个人资源管理中心）
> 入口：ComfyUI 左侧边栏 **`Buchi`** 图标 · **不占用画布节点，不挤压原生画布**（左侧主面板浏览 + 右侧按需展开详情/对比）

核心定位分三层：**资源管理**（扫描/增删改查/移动/重复识别）、**个人知识管理**（备注/使用说明/评价/推荐权重/资产资料，与原文件分离存储）、**资源关系管理**（依赖识别、引用反查、删除/禁用前风险预警）。

| 一级模块 | 核心功能 |
| :--- | :--- |
| **当前工作流** | 识别当前画布节点/模型/LoRA 与缺失项；**模型归位**（先给建议、确认再改）、**路径校准**、**工作流自动整理美化**（分区/框/命名/多方案预览/可撤销，**不破坏连接关系**） |
| **工作流库** | 本地工作流扫描、分类筛选、列表/卡片切换；自动标记**缺模型/缺节点**；个人备注与原 JSON 分离，改备注绝不破坏工作流文件 |
| **模型管理** | 扫描、搜索、分类、**重复模型识别**、查看关联工作流/LoRA/图片；详情分「基础信息 / 个人资料 / 关联信息」，支持 Civitai 与本地补全 |
| **LoRA管理** | 扫描、分类、**重复 LoRA 识别**、追踪工作流引用；维护推荐权重与触发词；**不因重复检测擅自删除文件** |
| **图片管理** | 扫描 `output` 与未保存 `temp`，读取元数据；支持**多图并排对比**与**双图叠加滑动对比**；内置**个人资产库**（`人物 / 场景 / 道具` 无限子分类，移动不复制、删除二次确认、绝不丢原图） |
| **插件管理** | 本地插件扫描、启用/禁用状态、节点清单精确映射、独立 `plugin_notes.json` 备注、**工作流引用反查与删除风险预警**（**不做**在线安装/市场/自动改配置） |

<p align="center">
  <img src="docs/images/01-buchi-manager.jpg" alt="Buchi管理台 - 图片管理" width="840" />
</p>

| LoRA管理（库 / 重复与清理 / 对比 / C站来源） | 模型管理（库 / 重复与清理 / 节点数 / 备注） |
| :---: | :---: |
| <img src="docs/images/01b-lora-manager.jpg" alt="LoRA管理" width="420" /> | <img src="docs/images/01c-model-manager.jpg" alt="模型管理" width="420" /> |

| 工作流管理（缺模型 / 缺节点自动标记 / 收藏） | 插件管理（插件库 / 节点收藏 / 热度 / 工作流引用） |
| :---: | :---: |
| <img src="docs/images/01d-workflow-manager.jpg" alt="工作流管理" width="420" /> | <img src="docs/images/01e-plugin-manager.jpg" alt="插件管理" width="420" /> |

#### 展开详情 & 双栏对比视图
- **图片详情展开**：大图预览、关联工作流 / 大模型 / LoRA 权重、正向提示词与风格词一键复制、完整采样参数。
<p align="center"><img src="docs/images/01f-image-detail.jpg" alt="图片详情展开" width="840" /></p>

- **LoRA 双栏对比**：C 站原图与本地实测并排对照、触发词一键复制、自动补全与直达 C 站。
<p align="center"><img src="docs/images/01g-lora-compare.jpg" alt="LoRA 双栏对比" width="840" /></p>

- **模型双栏对比**：并排对比底模架构、量化精度、体积、修改时间与详细介绍，支持 Civitai / 本地补全。
<p align="center"><img src="docs/images/01h-model-compare.jpg" alt="模型双栏对比" width="840" /></p>

---

### 2. 智能模型路由（换模与 LoRA 联动路由）
> 搜索关键词：`智能模型加载` · `智能Lora加载` · `智能路由节点`

- **智能路由节点**：用 `模型控制` / `LoRA控制` / `提示词` 三根线统管整条工作流；支持 `+ 添加`、`粘贴` 预设与联动「功能 / 模型 / LoRA 文档」。
- **智能模型加载**：接 `route_ctrl` 或单独用；点 `批量选择` / `+ 添加` 挂多个大模型并写备注，多选即可**逐张切换出图**（支持 `AI补全`、`重读文档`）。
- **智能Lora加载**：接 `model` 和 `route_ctrl`；多选叠加 LoRA、箭头调整加载顺序、右侧改权重，支持 `粘贴Lora` 与 `AI补全`。
- **关键优势**：与 **Buchi管理共享同一份 `model_notes.json` / `lora_notes.json`**，在管理台写好的备注与触发词，节点里直接可见、实时同步。

| 智能路由节点 | 智能模型加载 | 智能Lora加载 |
| :---: | :---: | :---: |
| <img src="docs/images/04-smart-router.png" alt="智能路由节点" width="280" /> | <img src="docs/images/05-smart-model.png" alt="智能模型加载" width="280" /> | <img src="docs/images/03-smart-lora.png" alt="智能Lora加载" width="280" /> |

---

### 3. 图文批量处理（卡片式批量跑图）
> 搜索关键词：`图片批量加载` · `文本批量处理` · `文本`

- **文本节点**：点 `选择文件 / 选择文件夹` 或直接拖入 txt，编辑后从 `文本批量加载` 口输出。
- **文本批量处理**：接 `反推 / 文本批量加载 / clip`；点 `拆分TXT` 自动智能拆条并去重；支持 `逐条导出 / 合并导出`，输出 `提示词 / 条件 / 配对批量图片`。
- **图片批量加载**：点 `添加图片文件 / 图片例库` 或接 `输入图片 / 配对批量文本`；网格勾选、调序、开启 `自动流转`（支持 `随机 / 全库`），输出 `输出图片 / 遮罩 / 图片文件名`。

| 图片批量加载 | 文本批量处理 | 文本节点 |
| :---: | :---: | :---: |
| <img src="docs/images/02-image-batch.jpg" alt="图片批量加载" width="280" /> | <img src="docs/images/06-text-batch.jpg" alt="文本批量处理" width="280" /> | <img src="docs/images/07-text-node.jpg" alt="文本节点" width="280" /> |

---

### 4. Skill总监（自动感知模型方言 & 提示词总监）
> 搜索关键词：`Skill总监`

- **具体作用**：自动感知画布中的模型系列（如 Qwen-Image 等）、任务模式与 LoRA 数量，把简短描述按目标模型的提示词方言自动扩写/改写。
- **怎么用**：输入接 `图片` 或 `文本` → `任务模式 / Skill选择 / 本地模型` 保持自动或手动指定 → 点 **`仅试跑`** 预览，不满意点 **`换一版`** → 输出 `处理后文本 / 负向提示词` 给 CLIP 编码。

<p align="center">
  <img src="docs/images/08-skill-director.png" alt="Skill总监" width="560" />
</p>

---

### 5. 图片导演台（姿势 / 服装 / 人像参考）
> 搜索关键词：`图片导演台`

- 本地化筛选姿势、服装、人像参考图并输出给后续节点 / ControlNet。
- **注意**：本仓库及发布包**不包含任何第三方图片与模型文件**，请参见下方 [第六节：素材溯源与下载指引](#六第三方素材库原始地址与合规指引)。

---

## 三、核心架构：数据共享与跨模块联动

```text
统一数据源：<ComfyUI 用户目录>/ComfyUI-Toolkit-Buchi-Data/
  ├─ smart_buchi/ (model_notes.json · lora_notes.json)  ◀── Buchi管理 & 智能模型路由 实时共享
  ├─ plugin_notes.json                                  ◀── 插件个人资料（与原插件目录分离）
  └─ 图片资产资料索引                                    ◀── 改名/移动不断链、删代码不丢数据

联动链路 1：Buchi管理（维护备注/校准缺失模型） ──▶ 智能路由节点 ──▶ 智能模型加载 / 智能Lora加载 ──▶ 采样器
联动链路 2：图文批量处理（读 TXT / 图片配对）  ──▶ Skill总监（适配模型方言） ──▶ 批量出图
联动链路 3：图片导演台（筛选姿势/服装/脸型）   ──▶ 输出参考图 / 骨架图 ──▶ ControlNet / 采样器
```

---

## 四、安装、更新与卸载

### 安装
```bash
cd ComfyUI/custom_nodes
git clone https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi.git
```
重启 ComfyUI 后，在各子目录的 `example_workflows/` 中把示例工作流 JSON **直接拖进画布**即可体验。

### 更新
```bash
cd ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi
git pull
```

### 卸载（绝不丢个人数据）
所有个人备注、资产资料、配置缓存都在 `<ComfyUI 用户目录>/ComfyUI-Toolkit-Buchi-Data/`，与代码目录完全分离。删除插件目录不会丢失数据，重装后自动认回。

---

## 五、常见问题（FAQ）

<details>
<summary><b>1. 装完后搜索不到节点怎么办？</b></summary>
请确认完整重启了 ComfyUI，且目录层级为 <code>ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/__init__.py</code>（不要多套一层压缩包目录）。在搜索框输入 <code>Buchi</code> 或 <code>不吃谢谢</code> 即可看到全部节点。
</details>

<details>
<summary><b>2. 图片导演台里没有参考图？</b></summary>
为遵守第三方版权规定，本仓库不随包分发任何参考图与姿态库图片。请查看下方第六节前往原始作者或上游仓库自行下载。
</details>

<details>
<summary><b>3. 节点右下角的 <code>⚙</code> 齿轮是干什么的？</b></summary>
点击节点右下角 <code>⚙</code>（或右键菜单 <code>Buchi 使用说明 / 官方地址 / 授权</code>），即可查看当前模块说明、作者抖音号、官方 GitHub 地址与授权声明。
</details>

<details>
<summary><b>4. 填写的 API Key 会被上传吗？</b></summary>
不会。本仓库不包含任何真实 API Key，本地填写的 Key 仅保存在你的本机配置目录中。
</details>

---

## 六、第三方素材库原始地址与合规指引

**本仓库不包含任何第三方参考图、姿态图、服装图、人像图、衍生发型图或模型权重**（已通过 `.gitignore` 排除）。如需使用 `图片导演台`，请前往原始出处自行下载：

| 资源 | 说明 / 原作者 | 地址 |
| :--- | :--- | :--- |
| **anhao/ai-pose-gallery-zh**（推荐） | 姿势 + 服装 + 人像三合一中文版，带节点与在线版 | https://github.com/anhao/ai-pose-gallery-zh · [在线版](https://ai-pose-gallery.anhao.app/) |
| **Deeyu/ai-costume-gallery-zh**（推荐） | 服装 / 脸型 / 姿势 / 深度 / 二次元五库，附原作者对照表 | https://github.com/Deeyu/ai-costume-gallery-zh |
| **姿势库原站** | ギア（@giaaibusi） | https://ai-pose-gallery.pages.dev/ |
| **服装库原站** | ギア（@giaaibusi）衣装集 COSTUME-DB-01 | https://ai-costume-gallery.pages.dev/ |
| **人像/脸型库原站** | あぎ（@agi_aibusi）AIモデル顔データベース | https://ai-portrait-gallery.pages.dev/ |
| **孤海FOTO（goohai）** | GitHub 主仓库（GPL-3.0）/ B站主页 | https://github.com/goohai/Goohaitools-comfyui · https://space.bilibili.com/1194488958 |

> 完整分库统计与核对说明：[docs/素材库溯源.md](docs/素材库溯源.md)

---

## 七、授权协议与免责声明

1. **授权协议**：本仓库原创代码与文档采用**个人免费 / 非商业许可**（详见 [LICENSE](LICENSE)）——**普通个人用户可免费下载、学习与非商业使用**；未经作者书面授权，**严禁收费倒卖、打包售卖、付费社群搬运、商业用途或去除署名**。如需商业授权，请通过 GitHub Issue 联系作者。
2. **第三方版权**：上述姿态、服装、人像、发型及证件照等素材版权均归对应原作者（ギア、あぎ、孤海FOTO 等）所有，请勿将其打包进公开仓库或对外发布包；部分「自定义」素材来源待验证，存在较高版权风险，请勿外传或商用。
3. **隐私与安全**：请勿将包含个人 API Key、账号或隐私信息的配置文件提交到公开仓库。
4. **免责声明**：本工具箱按「现状（AS IS）」提供，不作任何明示或暗示的担保。因不当使用、违规分发第三方素材或调用第三方 API 产生的任何法律风险、费用或损失，均由使用者自行承担。

---

<div align="center">
  <sub>插件更新关注抖音：<b>66953312173</b> · <a href="插件使用说明书.md">插件使用说明书</a> · <a href="docs/素材库溯源.md">素材库溯源</a></sub>
</div>
