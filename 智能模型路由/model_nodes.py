# -*- coding: utf-8 -*-
"""
model_nodes.py
==============
H3 Smart Model Loader —— 大模型(UNET/扩散模型)加载器。

设计要点
--------
1. 只输出 MODEL(与 H3 导演台的 UNETLoader 出口一致),对接导演台 model 输入。
2. 从 diffusion_models 目录读取(UNETLoader 用的就是它,映射到 models/unet 与
   models/diffusion_models 两个位置),加载用 comfy.sd.load_diffusion_model。
3. 可增减槽位(1~10),但**同一时刻最多只启用一个大模型**(互斥单选):
   开启某槽会自动关闭其余槽;后端也做了兜底——只加载"第一个启用"的模型。
4. 每个槽有独立「备注」文本框,自动读写 model_notes.json(跨工作流共享、可手动增删)。
5. 不注入触发词(大模型没有触发词概念),不叠加权重。

环境安全
--------
只用 Python 标准库 + ComfyUI 已有依赖,不装新包,不改系统/环境/其他节点。
"""

import os

import folder_paths
import comfy.sd

from . import model_notes_db
from . import route_ctrl as _ctrl

# 最大槽位数(实际使用数量由前端 model_count 控制)
MAX_MODEL = 10

# 分类名用中文,菜单里好找
CATEGORY = "大模型加载器"


def _model_list():
    """大模型下拉列表。用 ComfyUI 自己的 diffusion_models 目录机制,不硬编码路径。"""
    try:
        return folder_paths.get_filename_list("diffusion_models")
    except Exception:
        return []


def _resolve_path(model_name):
    """把下拉里的文件名解析成绝对路径。取不到返回 None。"""
    if not model_name:
        return None
    try:
        p = folder_paths.get_full_path("diffusion_models", model_name)
        if p and os.path.isfile(p):
            return p
    except Exception:
        pass
    try:
        for d in folder_paths.get_folder_paths("diffusion_models"):
            p = os.path.join(d, model_name)
            if os.path.isfile(p):
                return p
    except Exception:
        pass
    return None


# 权重缓存 —— 照搬原生 UNETLoader 的 mtime+size 签名模式
_MODEL_CACHE = {}


def _load_model_weights(model_path):
    """加载大模型(扩散模型),带内存缓存。失败返回 None。"""
    try:
        st = os.stat(model_path)
        sig = (st.st_mtime, st.st_size)
    except OSError:
        return None

    cached = _MODEL_CACHE.get(model_path)
    if cached and cached[0] == sig:
        return cached[1]

    # 只保留最近 1 个大模型：切换新模型前自动清空旧缓存并释放内存/显存，防止多模型累积把内存撑爆
    if _MODEL_CACHE:
        _MODEL_CACHE.clear()
        try:
            import gc
            import comfy.model_management as mm
            mm.unload_all_models()
            mm.soft_empty_cache()
            gc.collect()
        except Exception:
            pass

    try:
        # load_diffusion_model:非弃用路径(load_unet 已弃用并转调它),
        # 直接返回 ModelPatcher(MODEL),正好对接导演台 UNETLoader 出口。
        model = comfy.sd.load_diffusion_model(model_path)
    except Exception as e:
        print(f"[H3 大模型加载器] 模型读取失败 {os.path.basename(model_path)}: {e}")
        return None

    _MODEL_CACHE[model_path] = (sig, model)
    return model


class H3SmartModelLoader:
    """
    智能大模型加载器。

    加载一个大模型(互斥:同时只启用一个)并输出 MODEL。
    每个槽的备注由前端从 model_notes.json 读取并显示在节点的文本框里,
    用户可直接修改,改完自动写回文档。
    """

    def __init__(self):
        pass

    @classmethod
    def INPUT_TYPES(cls):
        models = _model_list()

        required = {
            "model_count": ("INT", {
                "default": 3, "min": 1, "max": MAX_MODEL, "step": 1,
                "tooltip": f"大模型数量:用几个槽位(1~{MAX_MODEL})。改小后多余槽位会从节点上删除(再加回来数据还在)。",
            }),
        }

        optional = {}

        # 智能路由节点的「模型控制」输出接这里。接上之后,加载哪个模型由路由说了算,
        # 本节点自己那 10 个槽的选择就退居其次(路由没指定模型时才用它)。
        optional["route_ctrl"] = ("STRING", {
            "forceInput": True,
            "tooltip": "接「智能路由节点」的「模型控制」输出。接上后加载哪个大模型由路由决定;"
                       "不接就用本节点自己的槽位选择。",
        })

        # 每个槽位 3 个控件:文件名 / 本槽开关 / 备注
        # 互斥规则:同一时刻最多只开启一个(前端开启一个会自动关其余;
        # 后端也兜底只加载第一个启用的)。
        for i in range(1, MAX_MODEL + 1):
            # 默认:第 1 个槽开启,其余关闭 —— 保证新节点上来就"恰好一个"启用
            default_enable = (i == 1)
            optional[f"model_name_{i}"] = (["None"] + models, {
                "tooltip": f"第 {i} 个大模型:选择文件(选 None = 这个槽位空着)",
            })
            optional[f"enable_model_{i}"] = ("BOOLEAN", {
                "default": default_enable,
                "tooltip": f"第 {i} 个大模型的开关。开启它会自动关闭其他所有大模型"
                           f"(同一时刻只能用一个大模型)。",
            })
            optional[f"manual_notes_{i}"] = ("STRING", {
                "default": "",
                "multiline": True,
                "tooltip": f"第 {i} 个:使用备注。选好模型后会自动从文档填入此处;"
                           f"可直接在这里修改,改完会自动写回 model_notes.json。",
            })

        return {"required": required, "optional": optional}

    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("模型",)
    OUTPUT_TOOLTIPS = ("加载后的大模型,接给导演台的 model 输入(与 UNETLoader 出口一致)",)
    FUNCTION = "load"
    CATEGORY = CATEGORY
    DESCRIPTION = "加载一个大模型(扩散模型),同一时刻只启用一个;每个模型可单独填备注,备注自动读写 model_notes.json。"
    SEARCH_ALIASES = ["h3 model", "smart model", "大模型", "模型加载器", "unet loader", "h3 model loader"]

    def load(self, model_count=3, route_ctrl=None, **kwargs):
        """
        返回加载后的 model(MODEL)。

        优先级:
        1. 「路由控制」接了线,而且路由明确指定了模型 → 加载路由指定的那个;
        2. 否则走本节点自己的互斥规则:只加载"第一个启用"的大模型;
           若一个都没启用,则兜底加载第一个已选中的模型(并打印警告);
           若一个都没选中,则报错提示。
        """
        # ---- ① 先看有没有被智能路由指挥 ----
        ctrl = _ctrl.parse(route_ctrl)
        if ctrl is not None:
            kind = str(ctrl.get("kind") or "")
            if kind != _ctrl.KIND_MODEL:
                raise ValueError(
                    "智能模型加载:「路由控制」这根线接错了。\n"
                    "这里要接的是智能路由节点的**「模型控制」**输出口,"
                    f"你现在接的是「{kind or '未知'}」指令。\n"
                    "把线换到路由节点的第一个输出口(模型控制)即可。"
                )
            want = str(ctrl.get("model") or "").strip()
            if want:
                print(f"[智能模板节点] 智能模型加载:按路由指令加载「{os.path.basename(want)}」"
                      f"(来自第 {ctrl.get('slot')} 槽「{ctrl.get('func') or '未命名'}」)")
                path = _resolve_path(want)
                if not path:
                    raise ValueError(
                        f"智能模型加载:路由指定的大模型找不到「{want}」。\n"
                        f"请确认它在 diffusion_models(或 models/unet)目录里,并且刷新过 ComfyUI。"
                    )
                model = _load_model_weights(path)
                if model is None:
                    raise ValueError(f"智能模型加载:大模型加载失败「{want}」\n详见 ComfyUI 控制台日志。")
                return (model,)
            print("[智能模板节点] 智能模型加载:路由没指定模型,按本节点自己的槽位选择来。")

        # ---- ② 没被指挥:加载第一个启用的大模型（多选时由前端逐个切换，每次只驻留 1 个大模型） ----
        try:
            count = max(1, min(int(model_count), MAX_MODEL))
        except Exception:
            count = MAX_MODEL

        enabled = []     # 所有启用的槽 (i, name)
        selected = []    # 所有选了文件的槽 (i, name) —— 兜底用

        for i in range(1, count + 1):
            enable = kwargs.get(f"enable_model_{i}", False)
            name = kwargs.get(f"model_name_{i}")
            if name and name not in ("None", "none"):
                selected.append((i, name))
                if enable:
                    enabled.append((i, name))

        if enabled:
            target_i, target_name = enabled[0]
        elif selected:
            target_i, target_name = selected[0]
            print(f"[H3 大模型加载器] 没有开启任何大模型,已默认加载第 {target_i} 个已选模型「{target_name}」")
        else:
            raise ValueError(
                "没有选中任何大模型。请至少在一个槽位选择模型文件并开启开关。"
            )

        model_path = _resolve_path(target_name)
        if not model_path:
            raise ValueError(f"找不到大模型文件: {target_name}\n请确认它已放在 diffusion_models 目录(或 models/unet)。")
        model = _load_model_weights(model_path)
        if model is None:
            raise ValueError(f"大模型加载失败: {target_name}\n详见 ComfyUI 控制台日志。")
        print(f"[H3 大模型加载器] 已加载第 {target_i} 个大模型: {os.path.basename(target_name)}")
        return (model,)

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        # 【故意全部放行,千万不要在这里 return False】
        # ① 本方法带 **kwargs 时,ComfyUI 会跳过本节点所有内置输入校验
        #    (execution.py: validate_has_kwargs → 不查 min/max/combo options),
        #    所以"未启用但模型文件已删"的槽不会报 value_not_in_list、不拦工作流。
        # ② "启用且文件已删"交给 load() 运行时 raise ValueError —— 只报一条、信息清楚、节点爆红。
        # 反面教材:在这里 return (False, msg) 会被 ComfyUI 复制到节点的**每一个输入**上
        # (execution.py 约 1114 行),62 个输入就刷 62 条"无效输入",用户会看到上百条噪音。
        return True

