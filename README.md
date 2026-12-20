<div align="center">

<img src="docs/images/buchi-logo.png" alt="Buchi管理 V4" width="260" />

# ComfyUI-Toolkit-Buchi

**不吃谢谢 Buchi ComfyUI 一体化效率工具箱（V4.0）**

把 ComfyUI 最折腾的 **管理台 · 智能换模路由 · 图文批量 · 图片导演台 · AI Skill 总监** 整合成一套可联动的工具箱

<p>
  <img src="https://img.shields.io/badge/Version-V4.0-f5c542?style=flat-square" alt="Version V4.0" />
  <img src="https://img.shields.io/badge/ComfyUI-Custom%20Nodes-4c8bf5?style=flat-square" alt="ComfyUI Custom Nodes" />
  <img src="https://img.shields.io/badge/License-个人免费%20%2F%20非商业-2ea043?style=flat-square" alt="License" />
</p>

<p>
  <a href="#一为什么用它">核心亮点</a> ·
  <a href="#二五大模块详解与界面预览">模块与截图</a> ·
  <a href="#三跨模块联动玩法">联动玩法</a> ·
  <a href="#四安装更新与卸载">安装使用</a> ·
  <a href="#五常见问题-faq">FAQ</a> ·
  <a href="#六第三方素材库原始地址与合规指引">素材溯源</a> ·
  <a href="#七授权协议与免责声明">授权声明</a>
</p>

</div>

---

## 一、为什么用它？

普通 ComfyUI 插件往往「一个插件只管一个点」，节点散落各处、换个底模要改一堆线、批量跑图要反复复制粘贴。  
**ComfyUI-Toolkit-Buchi** 按真实出图流程设计，把 5 个高频痛点打包打通：

| 常见痛点 | 普通做法 | Buchi 工具箱做法 |
| :--- | :--- | :--- |
| 工作流/模型/图片太乱 | 翻硬盘、一个个搜缺失模型 | **Buchi管理**侧边栏一站式管理 + 模型自动校准 |
| 换模型/LoRA 要改一堆线 | 删旧节点、重连、手动贴触发词 | **智能路由节点**三根线统管整条链，多模型/LoRA 一次挂好 |
| 几十上百条图文批量出图 | 手动复制粘贴跑到崩溃 | **图文批量处理**卡片式管理，拆 TXT、图配文、按序自动跑 |
| 提示词要反复按模型改写 | 自己查文档、手改格式 | **Skill总监**自动识别模型方言 + AI 技能改写 |
| 找姿势/服装/脸型开一堆网页 | 手动切图、存一堆文件夹 | **图片导演台**统一筛选参考图与姿态骨架（素材需自行下载） |

---

## 二、五大模块详解与界面预览

### 1. Buchi管理（侧边栏一站式管理台）
> 菜单入口：ComfyUI 左侧边栏 **`Buchi`** 图标（纯前端管理台，不占用画布节点）

把原本分散在硬盘、不同插件和网页里的 6 大核心管理能力收进一个统一面板：

| 子模块 | 核心功能 | 常见用法 / 亮点 |
| :--- | :--- | :--- |
| **图片管理** | 本地生成图 / 视频统一浏览与归档 | 支持 **筛选 / 分类 / X/Y 对比 / 资产库** 四个视图；可按 **工作流、模型、关键词** 筛选，切换 `仅图片` / `仅视频` / `列表` 模式；卡片一键 **对比、收藏、全复制 / 复制提示词 / 风格词 / LoRA** |
| **LoRA管理** | 统一查看与整理本地 LoRA | 集中维护 LoRA 分类、备注与触发词，并与 **智能Lora加载** 节点联动 |
| **模型管理** | 统一查看与整理底模资产 | 集中管理本地大模型信息、别名与备注，并与 **智能模型加载** 节点联动 |
| **工作流管理** | 工作流库归档与快速调用 | 集中分类保存常用工作流，免去翻文件夹找 JSON |
| **当前工作流** | 画布整理美化 + 缺失模型自动校准 | 一键优化节点位置/尺寸/Group 视觉布局（**不改连接与参数**），并自动校准缺失模型名 |
| **插件管理** | 已装插件统一查看与管理 | 查看插件状态、缺失节点排查与统一管理 |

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

### 2. 智能模型路由（换模与 LoRA 联动神器）
> 搜索关键词：`智能模型加载` · `智能Lora加载` · `智能路由节点`

- **智能路由节点**：用 `模型控制` / `LoRA控制` / `提示词` 三根线统管整条工作流；支持 `+ 添加`、`粘贴` 预设与联动「功能/模型/LoRA 文档」。
- **智能模型加载**：接 `route_ctrl` 或单独用；点 `批量选择` / `+ 添加` 挂多个大模型并写备注，多选即可**逐张切换出图**（支持 `AI补全`、`重读文档`）。
- **智能Lora加载**：接 `model` 和 `route_ctrl`；多选叠加 LoRA、箭头调整加载顺序、右侧改权重，支持 `粘贴Lora` 与 `AI补全`。
- **快速连线**：`智能路由节点` → 分别连到 `智能模型加载 (route_ctrl)` 和 `智能Lora加载 (route_ctrl)` → `智能Lora加载 (模型)` 接采样器。

| 智能路由节点 | 智能模型加载 | 智能Lora加载 |
| :---: | :---: | :---: |
| <img src="docs/images/04-smart-router.png" alt="智能路由节点" width="280" /> | <img src="docs/images/05-smart-model.png" alt="智能模型加载" width="280" /> | <img src="docs/images/03-smart-lora.png" alt="智能Lora加载" width="280" /> |

---

### 3. 图文批量处理（卡片式批量跑图）
> 搜索关键词：`图片批量加载` · `文本批量处理` · `文本`

- **文本节点**：点 `选择文件 / 选择文件夹` 或直接拖入 txt，编辑后从 `文本批量加载` 口输出。
- **文本批量处理**：接 `反推 / 文本批量加载 / clip`；点 `拆分TXT` 自动按智能规则拆条并去重；可 `逐条导出 / 合并导出`，输出 `提示词 / 条件 / 配对批量图片`。
- **图片批量加载**：点 `添加图片文件 / 图片例库` 或接 `输入图片 / 配对批量文本`；网格里勾选、调序、开启 `自动流转`（支持 `随机 / 全库`），输出 `输出图片 / 遮罩 / 图片文件名`。

| 图片批量加载 | 文本批量处理 | 文本节点 |
| :---: | :---: | :---: |
| <img src="docs/images/02-image-batch.jpg" alt="图片批量加载" width="280" /> | <img src="docs/images/06-text-batch.jpg" alt="文本批量处理" width="280" /> | <img src="docs/images/07-text-node.jpg" alt="文本节点" width="280" /> |

---

### 4. Skill总监（自动识别模型方言 & 提示词总监）
> 搜索关键词：`Skill总监`

- **具体作用**：自动感知画布中的模型系列（如 Qwen-Image 等）、任务模式与 LoRA 数量，把一句简单描述按目标模型的提示词方言自动扩写/改写。
- **怎么用**：
  1. 输入接 `图片` 或 `文本`（也可直接在文本框输入）；
  2. `任务模式 / Skill选择 / 本地模型` 可保持 **自动** 或手动指定；
  3. 点 **`仅试跑`** 预览改写效果，不满意点 **`换一版`**；满意后把 `处理后文本 / 负向提示词` 接给 CLIP 编码即可。

<p align="center">
  <img src="docs/images/08-skill-director.png" alt="Skill总监" width="560" />
</p>

---

### 5. 图片导演台（姿势 / 服装 / 人像参考）
> 搜索关键词：`图片导演台`

- 本地化筛选姿势、服装、人像参考图并输出给后续节点 / ControlNet。
- **注意**：本仓库及发布包**不包含任何第三方图片与模型文件**，请参见下方 [第六节：素材溯源与下载指引](#六第三方素材库原始地址与合规指引)。

---

## 三、跨模块联动玩法

```text
场景 A · 换模不改全图
Buchi管理（一键校准模型） ──▶ 智能路由节点（统一分发） ──▶ 模型加载 / LoRA加载 / 采样器

场景 B · 全自动批量出图
图文批量处理（读 TXT / 图片配对） ──▶ Skill总监（自动适配提示词方言） ──▶ 批量出图

场景 C · 控姿参考出图
图片导演台（筛选姿势/服装/脸型） ──▶ 输出参考图 / 骨架图 ──▶ ControlNet / 采样节点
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

### 卸载（不会丢数据）
本工具箱采用**代码与用户数据分离**设计：所有配置、备注、缓存都存放在  
`<ComfyUI 用户目录>/ComfyUI-Toolkit-Buchi-Data/`  
直接删除插件目录不会丢失个人配置，重装后自动认回。

---

## 五、常见问题（FAQ）

<details>
<summary><b>1. 装完后搜索不到节点怎么办？</b></summary>
请确认完整重启了 ComfyUI，且目录层级正确：<code>ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/__init__.py</code>（不要多套一层压缩包目录）。在节点搜索框输入 <code>Buchi</code> 或 <code>不吃谢谢</code> 即可看到全部节点。
</details>

<details>
<summary><b>2. 图片导演台里没有参考图？</b></summary>
为遵守第三方版权规定，本仓库不随包分发任何参考图与姿态库图片。请查看下方第六节前往原始作者或上游仓库自行下载。
</details>

<details>
<summary><b>3. 每个节点右下角的小齿轮是干什么的？</b></summary>
点击节点右下角的 <code>⚙</code>（或右键菜单中的 <code>Buchi 使用说明 / 官方地址 / 授权</code>），即可查看使用说明、官方 GitHub 地址与授权声明。
</details>

<details>
<summary><b>4. 填写的 API Key 会被上传吗？</b></summary>
不会。本仓库不包含任何真实 API Key，你在本地填写的 Key 仅保存在本地配置目录中。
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
  <sub>更多文档：<a href="插件使用说明书.md">插件使用说明书.md</a> · <a href="docs/素材库溯源.md">素材库溯源.md</a> · <a href="manifest.json">manifest.json</a></sub>
</div>




