# ComfyUI-Toolkit-Buchi 打包与脱敏规范

任何脚本或智能体在打包本插件目录时，**必须**同时满足“必打入的插件说明”和“必排除的脱敏项”两项要求：

## 0. 必须打包的插件说明（不可遗漏）
每次发布打包**必须**将中文说明书一并打入压缩包，并在打包后校验其存在：
- `插件使用说明书.md`（插件总说明、功能介绍与安装使用指南）
- `Buchi管理/Buchi管理使用说明书.md`（Buchi管理模块说明）

## 1. 禁止打包的目录（敏感图 / 缓存 / 本地项目文档）
- `docs/`（项目书、设计冻结书、升级方案及旧版文档，仅保留在本地，不打入发布包）
- `图片导演台/web/ui/real_big/`（真人参考大图，可能包含敏感/性感内容，仅限本地使用，发布包仅保留 3D 人偶 `doll/`）
- `图片导演台/web/ui/real_thumbs/`（真人参考缩略图）
- `图片导演台/web/ui/real_ov/`（真人参考 overlay 图，同类敏感内容）
- `图文批量处理/_files/`、`图文批量处理/_tmp/`（本地临时缓存）
- `skill总监/logs/`（本地运行日志）
- `模型自动填充/database/`（本机模型索引库，含本机路径）
- `__pycache__/`、`.git/`、`.pytest_cache/`、`.mypy_cache/`、`node_modules/`

## 2. 禁止打包的文件（个人数据 / 缓存 / 密钥）
- `智能模型路由/lora_notes.json`、`智能模型路由/model_notes.json`、`*notes*.json`（个人模型/LoRA/插件备注与触发词记录）
- `Buchi管理/buchi_mgr_images_meta.json`（本机图片元信息缓存）
- `智能模型路由/picker_civitai_cache.json`（本地 C 站查询缓存）
- `PACKAGING_RULES.md`、`PROJECT_NOTES.md`、`*项目书*.md`、`*设计冻结书*.md`、`*升级方案*.md`（本地项目与打包规范文档，不打入发布包）
- `*.pyc`、`*.pyo`、`.DS_Store`
- `*.bak*`（开发过程中的临时备份文件，含旧代码，不进发布包）

## 3. 推荐打包命令（Windows PowerShell）
```powershell
$src = "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\ComfyUI-Toolkit-Buchi"
$dst = "F:\ComfyUI-aki-v3\ComfyUI\custom_nodes\ComfyUI-Toolkit-Buchi-V4.0-脱敏-$(Get-Date -Format 'yyyyMMdd').zip"
$tmp = Join-Path $env:TEMP "buchi_pkg_$(Get-Date -Format 'HHmmss')"
$pkgRoot = Join-Path $tmp "ComfyUI-Toolkit-Buchi"
New-Item -ItemType Directory -Path $pkgRoot -Force | Out-Null
robocopy $src $pkgRoot /E /XD __pycache__ .git .pytest_cache .mypy_cache node_modules real_big real_ov real_thumbs _files _tmp logs database docs /XF *.pyc *.pyo picker_civitai_cache.json *notes*.json buchi_mgr_images_meta.json PACKAGING_RULES.md PROJECT_NOTES.md *项目书*.md *设计冻结书*.md *升级方案*.md .DS_Store *.bak* *.log /NFL /NDL /NJH /NJS /NC /NS | Out-Null
# 校验中文插件说明已打入
if (-not (Test-Path (Join-Path $pkgRoot "插件使用说明书.md"))) { throw "缺少根目录 插件使用说明书.md！" }
if (-not (Test-Path (Join-Path $pkgRoot "Buchi管理\Buchi管理使用说明书.md"))) { throw "缺少 Buchi管理使用说明书.md！" }
Compress-Archive -Path $pkgRoot -DestinationPath $dst -CompressionLevel Optimal -Force
Remove-Item $tmp -Recurse -Force
```
