# -*- coding: utf-8 -*-
"""
route_nodes.py
==============
不吃谢谢😊-智能路由节点(V6 / 控制中枢版)。

系统对外统一叫 **智能模板节点**;这个节点是它的「中枢」:
不碰模型、不碰权重,只负责**决定这一张图用哪一套配置**,然后把指令发下去。

节点里有 1~20 个「功能槽」,每个槽自带:
  功能名 + 启用开关 + 1 个模型 + 模型备注 + 0~5 个 LoRA + 功能提示词。

V6 架构(用户 2026-10-04 定)
---------------------------
**本节点没有任何输入接口**,只有三条输出,都是 STRING:

    模型控制 ──▶ 智能模型加载   (告诉它加载哪个大模型)
    LoRA控制 ──▶ 智能Lora加载   (告诉它挂哪几个 LoRA、各多强)
    提示词   ──▶ 文本编码节点   (LoRA触发词 + 功能提示词)

真正干力气活(加载模型、加载 LoRA)的是下游那两个节点,它们各自多了一个
STRING 输入口「路由控制」,接上就能被本节点指挥。

为什么要这样
------------
* 大模型始终只有一份,由「智能模型加载」持有,链路清晰;
* 本节点不参与数据流,就不会出现"改了 LoRA 还得重新接 MODEL 线"的麻烦;
* 三条控制线都是普通 STRING —— 不引入任何新的、别家节点看不懂的数据类型。

执行规则
--------
1. **单选启用**:同一时刻只处理被启用的那一槽,其余槽一概不碰
   (未启用槽的 LoRA 绝不会出现在指令里)。
2. **三重条件**:「槽被启用」+「LoRA 数量 >= j」+「第 j 个 LoRA 自身开关为开」,
   三条同时满足才会写进 LoRA 指令。
3. **顺序即语义**:指令里的 LoRA 顺序就是 1 → 2 → 3 …,下游照着顺序加载。
   **加速 / 蒸馏 LoRA 请放在第 1 位**(紧贴底模),风格·功能 LoRA 依次往后 ——
   本节点不会替你猜哪个是加速的。
4. **触发词一定在最前边**:输出的提示词 = LoRA 触发词 + 功能提示词,
   触发词永远排在前面(已去重,原提示词里已有的不再重复加)。
5. **LoRA 可以为 0**:没有 LoRA 就只出模型控制和提示词,绝不报错。
6. **一个槽都没启用** → 明确报错,不会偷偷拿某一槽去跑。

复用现有代码
------------
* 触发词:复用 `trigger_parser.parse_one` + `prompt_manager.merge_prompt`(已含去重)。
* 路径解析:复用 `nodes.py` 的 `_resolve_path`(只用来读触发词,不加载权重)。
* 不重新实现任何模型下载器 / 管理器 / 环境相关逻辑。

环境安全
--------
不装包、不改环境、不动其它插件、不改 ComfyUI / PyTorch / CUDA。

规模上限:MAX_FUNCS=10 个功能槽,每槽 MAX_LORA_PER_FUNC=5 个 LoRA。

控件总数:**316**
----------------------------------------
10 槽 × 31 + 6(模板区)= **316**。
每槽 31 个 = 5 个基础控件(func_on / func_name / model_name / model_notes /
func_lora_count)+ 5 个 LoRA × 5 个字段 + 1 个 func_prompt。

【2026-11-13】按用户要求「3 个不够用」,每槽 LoRA 上限 3 → 5,控件 216 → 316。
前端 h3_smart_router.js 的 MAX_LORA 必须同步改成 5。
模型/LoRA 下拉候选仍只留 "None"(避免约 1.5 万条 option 拖慢切换工作流),
真正选文件在面板选择器里完成。

历史控件总数(只用来识别老档):
* 626 = 20 槽 × 31 + 6  —— V26~V27,每槽 5 个 LoRA(已退役)
* 426 = 20 槽 × 21 + 6  —— V22~V24,20 槽 3 LoRA(已退役)
* 246 = 10 槽 × 21 + 6 + 30 个已废弃的 CLIP 权重  —— V5/V6
* 216 = 10 槽 × 21 + 6  —— V7~V31,**上一版版式**(现为老档)
* 316 = 10 槽 × 31 + 6  —— V32,**当前版式**
* 219 = V3 版式;66 = V1 版式

**老档兼容(重要)**:每次改槽数 / LoRA 上限,都会把**每槽的控件位置整个撑开或收窄**,
老工作流按位置恢复会整体错位。所以前端 `onConfigure` 里对老档做
**按控件名重新映射**(映射表见 `web/js/h3_smart_router.js` 的 `LEGACY_LEN`,
626 / 426 / 246 / 216 / 316 / 219 / 66 都有对应布局)。

V5/V6 曾在控件**末尾**额外挂过 30 个 CLIP 权重(`strength_clip_{i}_{j}`)。
**V7 把它们彻底删掉了**,理由(用户 2026-10-04 定):
* CLIP 是工作流里**单独的 CLIPLoader** 提供的,不由本节点管理;
* 那两个权重从头到尾都是**死值** —— 下游 `H3SmartLoRALoader.load()` 只取模型权重
  (`wm`),而且它调用 `load_lora_for_models(model, None, lora, strength, 0)`,
  clip 传的就是 `None`,CLIP 权重根本没有作用对象。
所以删掉它既不多花钱、也不少功能,还省掉一个容易让人误会「怎么有两个权重」的框。
"""

import json
import os

import folder_paths

from . import trigger_parser
from . import prompt_manager
from . import route_ctrl as _ctrl
from .nodes import _resolve_path as _resolve_lora_path

# 【2026-10-18 瘦身】功能槽上限 20 → 10。
# 实测本机所有工作流:实际有内容的最深槽号就是 10(h3_func_count 最大也是 10),
# 20 槽里第 11 槽往后全是空的,却照样建控件、照样在切换工作流时重建一遍。
MAX_FUNCS = 10
# 【2026-11-13 按用户要求】每槽 LoRA 上限 3 → 5(用户:3 个不够用)。
# 后端 MAX_LORA_PER_FUNC 与前端 h3_smart_router.js 的 MAX_LORA 必须始终一致,
# 否则控件总数与存档版式识别都会错位。
# 控件数:10 槽 × (5 基础 + 5 LoRA × 5 字段 + 1 提示词) + 6 模板 = 316。
# 老档(216/426/246/626/219/66)仍由前端 LEGACY_LEN 按控件名迁移,配置不会丢。
MAX_LORA_PER_FUNC = 5
CATEGORY = "路由"

# 三条控制指令的编解码统一放在 route_ctrl.py(避免和 nodes.py 循环引用)。
# 这里留个同名的别名,插件里其它地方照旧写 CTRL_PREFIX 也不会出错。
CTRL_PREFIX = _ctrl.CTRL_PREFIX

# 每个功能槽的控件数:func_on, func_name, model_name, model_notes, func_lora_count,
# 然后 MAX_LORA_PER_FUNC 个 LoRA × 5 个字段(名字/模型权重/开关/触发词/说明),最后 func_prompt
SLOT_WIDGETS = 5 + MAX_LORA_PER_FUNC * 5 + 1   # = 31
SLOT_BLOCK = MAX_FUNCS * SLOT_WIDGETS          # = 310
# 模板区(存工作流内):func_tpl_name, func_tpl_model, func_tpl_notes, func_tpl_prompt, func_tpl_loras, func_tpl_store
TPL_WIDGETS = 6
TOTAL_WIDGETS = SLOT_BLOCK + TPL_WIDGETS       # = 316(当前版本的控件总数)

# 历史控件总数:只用来**识别老工作流**(前端按这些长度决定该用哪套控件名做映射)。
# 注意:别再拿 MAX_FUNCS / MAX_LORA_PER_FUNC 去算它们 —— 上限一改,这些数字就
# 再也对不上老档了。真正的映射表在 web/js/h3_smart_router.js 的 LEGACY_LEN。
LEGACY_TOTAL_V22 = 426   # 20 槽 × 21 + 6        (V22~V24,每槽 3 个 LoRA)
LEGACY_TOTAL_V5 = 246    # 10 槽 × 21 + 6 + 30   (V5/V6,末尾多 30 个已废弃 CLIP 权重)
LEGACY_TOTAL_V7 = 216    # 10 槽 × 21 + 6        (V7~V31,上一版版式,现为老档)
LEGACY_TOTAL_V3 = 219    # V3 版式(10 槽,func_prompt 在槽内靠前)
LEGACY_TOTAL_V1 = 66     # V1 版式(10 槽,每个 LoRA 6 个字段)


class RouteConfig:
    """
    旧版的配置载体。V5 起节点已经直接输出真实 MODEL / CLIP,不再返回它。
    保留这个类只是为了不让外部(如果有)import 时报错。
    """

    def __init__(self, data):
        self.data = data or {}


def _lora_list():
    try:
        return folder_paths.get_filename_list("loras")
    except Exception:
        return []


def _model_list():
    try:
        return folder_paths.get_filename_list("diffusion_models")
    except Exception:
        return []


def _fmt_float(v):
    try:
        return round(float(v), 3)
    except Exception:
        return 0.0


class H3SmartRouter:
    """
    智能路由节点:N 个功能槽,单选启用一个;
    输出三条 STRING 指令(模型控制 / LoRA控制 / 提示词),交给下游节点执行。
    """

    def __init__(self):
        pass

    @classmethod
    def INPUT_TYPES(cls):
        models = _model_list()
        # 注意:LoRA 候选列表已经不用了(2026-10-18 起 combo 只留 "None"),
        # 所以这里**不要**再调 _lora_list() —— 每次 /object_info 都扫一遍 138 个文件是白费。

        required = {}

        optional = {}

        # 注意:V6 起本节点**没有任何输入接口**。
        # 全部靠三条输出去指挥下游的「智能模型加载 / 智能Lora加载 / 文本编码」。

        for i in range(1, MAX_FUNCS + 1):
            optional[f"func_on_{i}"] = ("BOOLEAN", {
                "default": i == 1,
                "tooltip": f"启用功能槽 {i}。同一时刻只能启用一个(前端自动单选),至少要启用一个。",
            })
            optional[f"func_name_{i}"] = ("STRING", {
                "default": f"功能{i}",
                "tooltip": f"功能槽 {i} 的名称(换头/换脸/去水印…)。显示在折叠列表上,也是存模板时的名字。",
            })
            # 这个模型名会通过「模型控制」输出口发给「智能模型加载」节点,由它真正加载。
            # 【2026-10-18 瘦身】候选列表不再塞全量文件(55 个模型 / 138 个 LoRA)。
            # 这 20 个模型下拉 + 60 个 LoRA 下拉,每个都把整份文件清单做成 <option>,
            # 合计约 1.5 万条 DOM,是切换工作流卡顿的头号开销。
            # 现在只留一个 "None":
            #   · 原生控件本来就全部 hidden(界面靠前端自绘面板),用户看不到下拉,没有体验损失;
            #   · VALIDATE_INPUTS 带 **kwargs 会跳过 combo 候选校验,不会报 value_not_in_list;
            #   · 前端 healComboOpts 会把真实值补进候选,onConfigure 再按控件名强写一遍,
            #     所以工作流里的模型名不会丢。
            # 真正给用户选模型的地方是面板里的选择器(/h3_picks 分类下钻),不是这个原生下拉。
            optional[f"model_name_{i}"] = (["None"], {
                "tooltip": f"功能槽 {i} 要用的大模型。会通过「模型控制」输出口告诉"
                           f"「智能模型加载」节点加载它(选 None = 不干预,用加载器自己的选择)。",
            })
            optional[f"model_notes_{i}"] = ("STRING", {
                "default": "", "multiline": True,
                "tooltip": f"功能槽 {i} 的模型备注:自动读 model_notes.json,可改,随任务存。",
            })
            optional[f"func_lora_count_{i}"] = ("INT", {
                "default": 0, "min": 0, "max": MAX_LORA_PER_FUNC, "step": 1,
                "tooltip": f"功能槽 {i} 的 LoRA 数量:0~{MAX_LORA_PER_FUNC}。**可以是 0**(原样通过,不改权重)。",
            })
            for j in range(1, MAX_LORA_PER_FUNC + 1):
                # 同上:候选只留 "None",理由见 model_name_{i} 上面的注释。
                optional[f"lora_name_{i}_{j}"] = (["None"], {
                    "tooltip": f"功能槽 {i} 的第 {j} 个 LoRA(选 None = 空着)。"
                               f"多个 LoRA 按 1→2→3→4→5 的顺序依次叠加。",
                })
                optional[f"strength_model_{i}_{j}"] = ("FLOAT", {
                    "default": 1.0, "min": -100.0, "max": 100.0, "step": 0.01,
                    "tooltip": f"功能槽 {i} 的第 {j} 个 LoRA 作用于 MODEL 的权重。",
                })
                optional[f"enable_lora_{i}_{j}"] = ("BOOLEAN", {
                    "default": True,
                    "tooltip": f"功能槽 {i} 的第 {j} 个 LoRA 开关(槽内单独开关,不影响整个槽的启用)。"
                               f"关掉 = 不加载它,也不注入它的触发词。",
                })
                optional[f"manual_trigger_{i}_{j}"] = ("STRING", {
                    "default": "",
                    "tooltip": f"功能槽 {i} 的第 {j} 个 LoRA 触发词:自动从 lora_notes.json 填入,可改。",
                })
                optional[f"manual_notes_{i}_{j}"] = ("STRING", {
                    "default": "", "multiline": True,
                    "tooltip": f"功能槽 {i} 的第 {j} 个 LoRA 使用说明。",
                })
            optional[f"func_prompt_{i}"] = ("STRING", {
                "default": "", "multiline": True,
                "tooltip": f"功能槽 {i} 的任务提示词。启用出图时与 LoRA 触发词合并(去重),"
                           f"从「提示词」输出口输出 STRING。",
            })

        # ---- 功能模板区(跟随工作流,存在节点自身)----
        optional["func_tpl_name"] = ("STRING", {
            "default": "",
            "tooltip": "功能模板名。填写后在下面的模板区保存该功能的完整参数,下拉框里就能选到。",
        })
        optional["func_tpl_model"] = (["None"] + models if models else ["None"], {
            "tooltip": "模板的模型。",
        })
        optional["func_tpl_notes"] = ("STRING", {
            "default": "", "multiline": True,
            "tooltip": "模板的模型备注。",
        })
        optional["func_tpl_prompt"] = ("STRING", {
            "default": "", "multiline": True,
            "tooltip": "模板的任务提示词。",
        })
        optional["func_tpl_loras"] = ("STRING", {
            "default": "",
            "tooltip": "模板的 LoRA 列表(内部格式,存 name|模型权重|enabled|trigger|notes,每行一个)。",
        })
        optional["func_tpl_store"] = ("STRING", {
            "default": "",
            "multiline": True,
            "tooltip": "功能模板库(内部格式,一般不用手改)。复制本节点到新工作流会得到一份独立的模板库。",
        })

        # 注意:本节点**没有** CLIP 权重控件(V7 已删)。
        # CLIP 由工作流里单独的 CLIPLoader 提供,不归本节点管;
        # 本节点只告诉下游「挂哪几个 LoRA、各多强(MODEL 权重)、什么顺序」。

        return {"required": required, "optional": optional}

    RETURN_TYPES = ("STRING", "STRING", "STRING")
    RETURN_NAMES = ("模型控制", "LoRA控制", "提示词")
    OUTPUT_TOOLTIPS = (
        "接到「智能模型加载」节点的「路由控制」输入口:告诉它加载哪个大模型。",
        "接到「智能Lora加载」节点的「路由控制」输入口:告诉它挂哪几个 LoRA、各多强、顺序如何。",
        "LoRA 触发词(永远排最前)+ 功能提示词,接到文本编码节点的提示词口。",
    )
    FUNCTION = "route"
    CATEGORY = CATEGORY
    DESCRIPTION = (
        "功能槽中枢:N 个功能槽(各带模型+0~5个LoRA+功能提示词),同一时刻启用一个。"
        "不接模型、不接 CLIP,只输出三条控制指令(模型 / LoRA / 提示词),"
        "由下游的加载节点照着执行。触发词永远排在提示词最前面。"
    )
    SEARCH_ALIASES = ["h3 route", "smart route", "路由", "智能路由", "功能槽", "lora router", "task preset"]

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        # 【故意全部放行,千万不要在这里 return False】
        # ① 本方法带 **kwargs 时,ComfyUI 会跳过本节点所有内置输入校验
        #    (execution.py: validate_has_kwargs → 不查 min/max/combo options),
        #    所以"未启用功能槽 / 未启用子 LoRA 指向已删文件"不会报 value_not_in_list。
        # ② 真正失效的模型/LoRA 会在下游(智能模型加载 / 智能Lora加载)运行时 raise,
        #    只报一条、信息清楚。路由自己只负责把控制指令发出去。
        # 反面教材:在这里 return (False, msg) 会被 ComfyUI 复制到节点的**每一个输入**上
        # (execution.py 约 1114 行),功能槽控件多,一刷就是上百条"无效输入"噪音。
        return True

    # ---------- 内部小工具 ----------

    def _pick_active_slot(self, kwargs):
        """找出被启用的功能槽。一个都没启用 → 抛错(绝不能偷偷执行某个未启用的槽)。"""
        for i in range(1, MAX_FUNCS + 1):
            if bool(kwargs.get(f"func_on_{i}", False)):
                return i
        raise ValueError(
            "智能路由节点:没有任何功能槽处于「开」的状态,不知道该用哪一套 LoRA。\n"
            "做法:在节点面板的功能槽列表里,把要用的那一槽点成「开」。"
            "(未启用的槽永远不会被加载 —— 这是刻意的设计,不会替你猜。)"
        )

    def _collect_loras(self, kwargs, active):
        """
        收集启用槽里真正要执行的 LoRA。
        条件:槽被启用 + LoRA 数量 >= j + 第 j 个 LoRA 自身开关为开 + 名字不是 None。

        返回 (要执行的列表, 被跳过的原因列表) —— 被跳过的原因会打印到控制台,
        方便你一眼看出"我明明配了 3 个怎么只加载了 2 个"。
        """
        try:
            lcount = max(0, min(int(kwargs.get(f"func_lora_count_{active}", 0) or 0), MAX_LORA_PER_FUNC))
        except Exception:
            lcount = 0

        out = []
        skipped = []
        for j in range(1, lcount + 1):
            nm = str(kwargs.get(f"lora_name_{active}_{j}", "None") or "None").strip()
            if not nm or nm in ("None", "none"):
                skipped.append(f"第 {j} 个:没选文件")
                continue
            if not bool(kwargs.get(f"enable_lora_{active}_{j}", True)):
                skipped.append(f"第 {j} 个「{os.path.basename(nm)}」:开关是关的")
                continue

            try:
                wm = float(kwargs.get(f"strength_model_{active}_{j}", 1.0))
            except Exception:
                wm = 1.0

            out.append({
                "index": j,
                "name": nm,
                "weight_model": wm,
                "manual_trigger": str(kwargs.get(f"manual_trigger_{active}_{j}", "") or ""),
            })
        out.sort(key=lambda x: x["index"])
        return out, skipped

    # --------------------------------------------------------------
    # 指令编码:三条输出都是普通 STRING,下游靠这个前缀认出"这是自家指令"
    # --------------------------------------------------------------
    def _encode_ctrl(self, obj):
        return _ctrl.encode(obj)

    def _triggers_of(self, name, manual_trigger):
        """读某个 LoRA 的触发词。读不到就返回空列表(不阻断工作流)。"""
        path = _resolve_lora_path(name)
        try:
            parsed = trigger_parser.parse_one(name, path, manual_trigger, True) or {}
        except Exception as e:
            print(f"[智能模板节点] 读触发词失败「{name}」: {e}")
            return []
        return parsed.get("triggers") or []

    # ---------- 主函数 ----------

    def route(self, **kwargs):
        # 1) 只处理被启用的那一槽(一个都没启用 → 抛错,绝不偷偷跑某一槽)
        active = self._pick_active_slot(kwargs)
        func_name = str(kwargs.get(f"func_name_{active}", "") or "").strip()
        mname = str(kwargs.get(f"model_name_{active}", "None") or "None")
        if mname.strip().lower() in ("none", ""):
            mname = ""

        # 2) 三重条件筛出这一槽真正要用的 LoRA
        loras, skipped = self._collect_loras(kwargs, active)

        # 3) 触发词(全部 LoRA 的,去重交给 merge_prompt)
        triggers = []
        per_lora = []
        for it in loras:
            tg = self._triggers_of(it["name"], it["manual_trigger"])
            for t in tg:
                if t:
                    triggers.append(t)
            per_lora.append({
                "name": it["name"],
                "wm": _fmt_float(it["weight_model"]),
                "on": True,
                "trigger": ", ".join(tg),
            })

        # 4) 三条指令
        model_ctrl = self._encode_ctrl({
            "v": 1,
            "kind": "model",
            "slot": active,
            "func": func_name,
            "model": mname,          # 空串 = 不干预,用加载器自己的选择
        })
        lora_ctrl = self._encode_ctrl({
            "v": 1,
            "kind": "lora",
            "slot": active,
            "func": func_name,
            "loras": per_lora,       # 顺序就是 1 → 2 → 3
        })

        # 5) 提示词:触发词永远在最前面(merge_prompt 已含去重)
        func_prompt = str(kwargs.get(f"func_prompt_{active}", "") or "")
        final_prompt, applied = prompt_manager.merge_prompt(
            func_prompt, triggers, remove_duplicate=True, trigger_first=True
        )

        print(
            f"[智能模板节点] 第 {active} 槽「{func_name or '未命名'}」: "
            f"模型={'不干预' if not mname else os.path.basename(mname)}, "
            f"LoRA {len(per_lora)} 个, 跳过 {len(skipped)} 个, 触发词注入 {len(applied)} 个"
        )
        for s in skipped or []:
            print(f"[智能模板节点]   跳过 {s}")

        return (model_ctrl, lora_ctrl, final_prompt)
