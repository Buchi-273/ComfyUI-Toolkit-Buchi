<p align="center">
  <img src="docs/images/buchi-logo.png" alt="Buchi管理 V4" width="260" />
</p>

# ComfyUI-Toolkit-Buchi · 不吃谢谢 Buchi 插件工具箱（V4.0）

**把 ComfyUI 最折腾的 5 件事打包到一起**：工作流/模型统一管理、智能换模与 LoRA 联动路由、图文批量跑图、姿态/服装/人像导演台、AI Skill 提示词总监。

> **为什么做这个工具箱？**
> 普通 ComfyUI 插件大多「一个插件只管一个小功能」，节点散、配置乱、换个模型要改一堆线。**Buchi 工具箱**从真实出图流程出发，让**管理台、模型路由、批量任务、导演台、AI 技能**打通联动——**少连线、少翻文件夹、少重复调参**。

---

## 一、核心功能：每个模块到底解决什么问题？

| 模块 | 一句话解决什么痛点 | 和普通插件不一样在哪 | 菜单搜索关键词 |
| :--- | :--- | :--- | :--- |
| **Buchi管理** | 工作流太乱、老工作流找不到模型/LoRA、图片没地方归档 | 侧边栏一站式管理台：**当前工作流美化 + 模型自动校准**、工作流库、模型库、LoRA 库、图片库统一管 | 左侧边栏「Buchi管理」（无节点） |
| **智能模型路由** | 每次换底模/LoRA 都要翻菜单、手动贴触发词、重新改权重 | **一次挂多模型 & 多 LoRA**，自动带出触发词与备注；**智能路由节点**用「模型 / LoRA / 提示词」三根线统管整条链 | `智能模型加载` / `智能Lora加载` / `智能路由节点` |
| **图文批量处理** | 几十上百条提示词或参考图，手动复制粘贴跑到崩溃 | 卡片式管理提示词与图片：读文件夹汇总文本、拆 TXT、按序号批量驱动生图、图配文自动配对 | `文本批量处理` / `图片批量处理` |
| **图片导演台** | 找姿势、换服装、挑脸型要开一堆网页和文件夹，还要手动切图 | 内置本地图库筛选与姿态/骨架参考图输出（**第三方图片不随包分发，需自行下载**） | `图片导演台` |
| **Skill总监** | 不同模型吃的提示词格式不一样，手改提示词费时又容易写歪 | 用本地配置 + AI API / 技能模板，把一段简单描述按目标模型方言自动扩写、改写提示词 | `Skill总监` |

---

## 二、怎么联动更省事？（典型用法）

- **换模不改全图**：在 **Buchi管理** 里一键校准缺失模型 → 交给 **智能路由节点** 统一分发「底模 + LoRA + 触发词」到后面的采样器。
- **批量出图流**：用 **图文批量处理** 按序号批量喂提示词/图片 → 经过 **Skill总监** 自动适配当前模型的提示词写法 → 自动批量跑完一整组。
- **控姿出图流**：在 **图片导演台** 挑好姿势/服装/脸型参考 → 直接输出参考图或骨架图接给 ControlNet / 采样节点。

---

## 三、界面与节点截图

### 1. Buchi管理台（工作流 / 模型 / LoRA / 图片 / 插件统一管理）
<p align="center"><img src="docs/images/01-buchi-manager.jpg" alt="Buchi管理台" width="820" /></p>

### 2. 智能模型路由（智能路由 / 智能模型加载 / 智能Lora加载）
| 智能路由节点 | 智能模型加载 | 智能Lora加载 |
| :---: | :---: | :---: |
| <img src="docs/images/04-smart-router.png" alt="智能路由节点" width="270" /> | <img src="docs/images/05-smart-model.png" alt="智能模型加载" width="270" /> | <img src="docs/images/03-smart-lora.png" alt="智能Lora加载" width="270" /> |

### 3. 图文批量处理（图片批量加载 / 文本批量处理 / 文本）
| 图片批量加载 | 文本批量处理 | 文本节点 |
| :---: | :---: | :---: |
| <img src="docs/images/02-image-batch.jpg" alt="图片批量加载" width="270" /> | <img src="docs/images/06-text-batch.jpg" alt="文本批量处理" width="270" /> | <img src="docs/images/07-text-node.jpg" alt="文本节点" width="270" /> |

### 4. Skill总监（自动识别模型方言 & AI 提示词改写）
<p align="center"><img src="docs/images/08-skill-director.png" alt="Skill总监" width="540" /></p>

---

## 四、安装与快速上手

1. 将本仓库克隆或解压到 ComfyUI 的 `custom_nodes` 目录：
   ```bash
   cd ComfyUI/custom_nodes
   git clone https://github.com/Buchi-273/ComfyUI-Toolkit-Buchi.git
   ```
2. 重启 ComfyUI。
3. 在各子目录的 `example_workflows/` 中找到示例工作流 JSON，**直接拖进 ComfyUI 画布**即可运行体验。

> **卸载会不会丢数据？**
> 不会。**代码与用户数据分离**，你的配置、备注、缓存都存在 `<ComfyUI 用户目录>/ComfyUI-Toolkit-Buchi-Data/` 下，更新或重装代码后会自动认回。

---

## 五、第三方素材库原始地址与下载指引

**本仓库不包含任何第三方参考图、姿态图、服装图、人像图、衍生发型图或模型文件**（已在 `.gitignore` 中排除）。如需使用 `图片导演台` 的素材库，请前往以下原始出处自行下载：

| 资源 | 说明 / 原作者 | 地址 |
| :--- | :--- | :--- |
| **anhao/ai-pose-gallery-zh**（推荐） | 姿势 + 服装 + 人像三合一中文版，带节点与在线版 | https://github.com/anhao/ai-pose-gallery-zh · [在线版](https://ai-pose-gallery.anhao.app/) |
| **Deeyu/ai-costume-gallery-zh**（推荐） | 服装 / 脸型 / 姿势 / 深度 / 二次元五库，附原作者对照表 | https://github.com/Deeyu/ai-costume-gallery-zh |
| **姿势库原站** | ギア（@giaaibusi） | https://ai-pose-gallery.pages.dev/ |
| **服装库原站** | ギア（@giaaibusi）衣装集 COSTUME-DB-01 | https://ai-costume-gallery.pages.dev/ |
| **人像/脸型库原站** | あぎ（@agi_aibusi）AIモデル顔データベース | https://ai-portrait-gallery.pages.dev/ |
| **孤海FOTO（goohai）** | GitHub 主仓库（GPL-3.0）/ B站主页 | https://github.com/goohai/Goohaitools-comfyui · https://space.bilibili.com/1194488958 |

> 完整分库统计与核对说明请见：[docs/素材库溯源.md](docs/素材库溯源.md)

---

## 六、免责声明与开源许可

1. **授权协议**：本仓库原创代码与文档采用**个人免费 / 非商业许可**（详见 [LICENSE](LICENSE)）——**普通个人用户可免费下载、学习与非商业使用**；未经书面授权，**禁止倒卖、收费打包分发、商用或去除署名**。商业合作请通过 Issue 联系作者。本许可不覆盖任何第三方图片、模型权重或外部参考资源。
2. **第三方版权**：上述姿态、服装、人像、发型及证件照等素材版权均归对应原作者（ギア、あぎ、孤海FOTO 等）所有，多数明确**禁止未授权二次打包、倒卖及商用**。请勿将第三方素材放入公开仓库或对外发布的压缩包；如需商用或分发，请自行联系原作者取得授权。
3. **来源不明素材**：整合包中部分「自定义」分类素材公开渠道无明确出处，存在较高版权风险，**请勿外传或商用**。
4. **隐私与安全**：本仓库不包含任何真实 API Key 或密码。用户在 `Skill总监` 等模块填写的 API Key 仅保存在本地配置中，请勿误提交到公开仓库。
5. **责任限制**：本工具箱按「现状（AS IS）」提供，仅供学习、研究与个人工作流效率提升使用。因不当使用、违规分发第三方素材或调用第三方 API 产生的任何法律风险、费用或损失，均由使用者自行承担。

---

## 七、详细文档

- [docs/素材库溯源.md](docs/素材库溯源.md) — 图片导演台第三方素材完整溯源表
- [插件使用说明书.md](插件使用说明书.md) — 完整操作手册
- `docs/` — 各模块单独说明文档
- `manifest.json` — 机器可读插件清单与节点定义




