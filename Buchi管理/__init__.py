# -*- coding: utf-8 -*-
"""
ComfyUI-Toolkit-Buchi-Beautifier-Prototype
智能工作流整理美化 —— 隔离原型（P1）

⚠ 本目录为【隔离原型】，不属于正式插件，不注册任何后端节点。
   只提供前端侧边栏入口，通过 app.registerExtension 挂载 UI。

   生产插件 = ComfyUI-Toolkit-Buchi（本目录之外的正式插件）。
   本原型不修改、不引用、不合并到生产插件。
"""
import os

# 纯前端插件：声明前端目录即可，ComfyUI 自动挂载 EXTENSION_WEB_DIRS。
WEB_DIRECTORY = "web"

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

try:
    from .image_routes import register_image_routes
    register_image_routes()
except Exception as e:
    print(f"[Buchi管理] 注册图片路由失败: {e}")

try:
    from .loras_routes import register_lora_routes
    register_lora_routes()
except Exception as e:
    print(f"[Buchi管理] 注册 LoRA 路由失败: {e}")

try:
    from .models_routes import register_model_routes
    register_model_routes()
except Exception as e:
    print(f"[Buchi管理] 注册模型路由失败: {e}")

try:
    from .detail_routes import register_detail_routes
    register_detail_routes()
except Exception as e:
    print(f"[Buchi管理] 注册详情路由失败: {e}")

try:
    from .workflows_routes import register_workflow_routes
    register_workflow_routes()
except Exception as e:
    print(f"[Buchi管理] 注册工作流路由失败: {e}")

try:
    from .fs_routes import register_fs_routes
    register_fs_routes()
except Exception as e:
    print(f"[Buchi管理] 注册文件管理路由失败: {e}")

try:
    from .plugins_routes import register_plugin_routes
    register_plugin_routes()
except Exception as e:
    print(f"[Buchi管理] 注册插件管理路由失败: {e}")

try:
    from .relations_routes import register_relation_routes
    register_relation_routes()
except Exception as e:
    print(f"[Buchi管理] 注册资源关联路由失败: {e}")

try:
    from .assets_routes import register_asset_routes
    register_asset_routes()
except Exception as e:
    print(f"[Buchi管理] 注册个人资产库路由失败: {e}")

try:
    import threading
    import time
    from .backend import config_manager as _maa_cfg
    from .backend import logger as _maa_log
    from .backend import routes as _maa_routes
    from .backend import scanner as _maa_scanner
    from .backend.indexer import INDEX as _MAA_INDEX

    _maa_paths = _maa_cfg.init()
    _maa_log.get_logger(_maa_paths["logs"]).info("[Buchi管理] 模型校准后端就绪，数据目录: %s", _maa_paths["data"])
    _MAA_INDEX.init_db()

    def _maa_register_later(attempts: int = 20, interval: float = 1.5) -> None:
        for _ in range(attempts):
            try:
                if _maa_routes.register_routes():
                    try:
                        _maa_scanner.ensure_index_ready(auto_scan=True)
                    except Exception as _se:
                        print(f"[Buchi管理] 模型校准初始索引失败: {_se}")
                    return
            except Exception:
                pass
            time.sleep(interval)

    threading.Thread(target=_maa_register_later, name="BuchiMgr-MAA-Register", daemon=True).start()
except Exception as e:
    print(f"[Buchi管理] 注册模型校准路由失败: {e}")

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
