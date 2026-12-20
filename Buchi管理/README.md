# ComfyUI-Toolkit-Buchi-Beautifier-Prototype

**智能工作流整理美化 · 隔离原型（P1）**

> ⚠️ 隔离原型：仅运行在 8199 隔离端口，不接入正式插件，不触碰 8188。

## 一、这是什么

把 ComfyUI 工作流自动整理成「分区清楚、节点大小协调、排列规整」的专业工具。

核心能力：
- 智能功能识别（15 类区域，节点类型 + 连接语义）
- 自动分区 + 背景框 + 中英双语标题
- 节点尺寸自动调整（紧凑/均衡/宽松 × 4 类节点）
- 六种布局方案（本质策略差异，非换色）
- 多方案预览对照 + 结构校验 + 一键撤销

## 二、界面（完整产品 UI）

左侧导航 + 右侧内容区，共 8 个视图：

| 视图 | 说明 |
|---|---|
| 概览 | 主操作界面：范围→方案→尺寸→开关→操作 |
| 布局方案 | 六方案视觉卡片（缩略图/名称/说明/适用场景） |
| 多方案预览 | 六方案对比 + 整理前后对照 + 指标对比 |
| 分区编辑 | 区域改名/改色/合并/拆分/重新识别 |
| 节点尺寸 | 三策略 + 分类尺寸规则 + 特殊节点保护 |
| 高级设置 | 方向/间距/对齐/连线/Reroute/原Group保护 |
| 历史记录 | 结果统计 + 撤销恢复 + 历史方案回滚 |
| 关于 | 产品说明 |

## 三、六种布局方案

1. **横向流程式** — 按数据流从左到右分层
2. **纵向流程式** — 从上到下分层
3. **模块卡片式** — 功能区域聚成卡片网格
4. **紧凑高密度式** — 最小间距高密度排布
5. **专业展示式** — 区域纵向舒展排布，适合分享
6. **极简原生式** — 最小干预，仅去重叠对齐

## 四、安全保证

- 只改视觉属性：节点 `pos`/`size`、Group `title`/`color`/`bbox`
- 不改：节点 ID/类型/连接/widget 参数/执行模式
- 应用前保存快照，一键撤销
- 应用前后结构差异校验

## 五、如何打开

1. 确认隔离实例运行：`http://127.0.0.1:8199`
2. 侧边栏点击「智能整理」tab
3. 左侧导航切换 8 个视图逐个体验

## 六、启动隔离实例

```bash
cd F:/ComfyUI-aki-v3/ComfyUI
F:/ComfyUI-aki-v3/python/python.exe -s main.py \
  --port 8199 \
  --disable-all-custom-nodes \
  --whitelist-custom-nodes ComfyUI-Toolkit-Buchi-Beautifier-Prototype \
  --user-directory F:/ComfyUI-aki-v3/ComfyUI/user_beautifier_proto \
  --disable-auto-launch
```

## 七、文件结构

```
web/js/
  extension.js        注册入口 + 侧边栏 tab
  core/
    analyzer.js       功能识别
    sizing.js         节点尺寸
    layout.js         六种布局 + 连线评估
    engine.js         预览/应用/撤销/校验
  ui/
    ui-kit.js         共享组件（图标/toast/modal/开关）
    preview.js        SVG 工作流预览渲染器
    panel.js          主面板（框架+导航+状态）
    views/            8 个视图
web/css/styles.css    完整设计系统
```

## 八、已知限制（原型阶段）

- 连线优化仅评估计数，不实际改线（连线是禁改项）
- 分区编辑的「合并/拆分」目前只改 UI 状态，尚未回写布局引擎
- 「选中节点」范围过滤未完全生效
