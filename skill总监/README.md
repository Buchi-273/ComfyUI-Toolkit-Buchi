# skill总监（skill_director_buchi）· 使用说明

独立 ComfyUI 插件：Skill 管理控制台 + 工作流执行节点。不依赖、不修改任何其它插件。

## 安装 / 启动

1. 本目录已在 `ComfyUI/custom_nodes/` 下，重启 ComfyUI 即加载。
2. 浏览器 `Ctrl+F5` 刷新前端。
3. 卸载：删除本目录即可（`skills/`、`config/`、`logs/` 都在里面，删前自行备份）。

## 使用

- **节点**：搜索节点「不吃谢谢🙂-Skill总监」（分类 BUCHI）。
  - 输入：输入文本（STRING，必填）；输出：处理后文本 + 执行状态（STRING×2）。
  - 控件：任务模式 / Skill选择 / 模型服务 / 超时秒 / 输出长度。
  - 先点节点上的「**刷新 Skill 列表**」加载下拉，再选 Skill。
  - 执行失败会以真实错误抛出（含分类与恢复建议），不会用空字符串伪装成功。
- **控制台**：节点上的「管理控制台」按钮，或 ComfyUI 菜单里的「Skill总监 控制台」。五个页面：
  - 工作台：概览统计（真实扫描）、快速测试（真实调用 LLM）、最近使用（真实日志）。
  - Skill 库：搜索/分类/启停/新建/重新扫描/查看文件/手动测试。新增 Skill = 在 `skills/` 下新建文件夹放 `SKILL.md`（可参考自带 4 个示例）。
  - 模型识别：读取当前画布的加载节点做规则匹配（只读、不加载模型），显示依据与置信；未知项可手动指定家族，可存为本地识别规则。
  - 模型服务：Ollama / OpenAI 兼容 API，真实连接测试、模型列表、密钥遮蔽、错误分类（连接/鉴权/模型不存在/超时/服务返回/响应格式）。
  - 执行记录：真实执行日志，可筛选成功/失败、看错误详情、清空（需确认）。

## 目录

```
core/        加载/校验/注册表/执行器/LLM适配/配置/日志（纯标准库）
skills/      用户 Skill 目录（一个 Skill 一个文件夹 + SKILL.md，可自行扩展）
registries/  model_families.json 模型识别注册表（本地识别规则也存这里）
config/      settings.json 服务配置 + skill_states.json 启停状态
logs/        executions.json 执行日志
web/js/      前端控制台与节点扩展
tests/       单元测试（python -m unittest discover -s tests）
```

## 约束与已知限制

- 不修改任何 TXT 节点与其它插件；不新增 Python 依赖；API 密钥不写日志、接口返回遮蔽。
- 图片输入（视觉反推）**尚未实现**：`input_types: image` 的 Skill 在执行层会被明确拦截并提示，需要等视觉调用链打通（阶段4）。
- 自动调度/六级匹配为阶段4 内容；当前节点为手动选择 Skill。
- 修改 `SKILL.md` 后需在控制台点「重新扫描」（或重启）。
- 未验证项：真实 ComfyUI 运行时内的端到端执行（需重启 ComfyUI 后由用户实测）；Ollama/OpenAI 真实服务的连通性取决于本机服务状态。
