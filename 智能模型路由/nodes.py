# -*- coding: utf-8 -*-
"""
nodes.py
========
H3 Smart LoRA Loader 节点定义。

V2 改动(按用户实际使用反馈)
---------------------------
1. 去掉 CLIP —— H3 导演台场景下 LoRA 只需要作用于 model。
   原生 comfy.sd.load_lora_for_models 第 111/125 行本就支持 clip=None,
   所以直接传 None,行为与原生 LoraLoaderModelOnly 一致。
2. 去掉 TRIGGER_WORDS / FINAL_PROMPT / USAGE_NOTES 三个输出。
   触发词改为由前端直接写进 H3 导演台的 global_prompt 框(见 web/h3_smart_lora.js),
   不再需要手动接线。
3. LoRA 槽位改为可增减 1~MAX_LORA(前端 JS 动态显隐)。
4. 每个槽位下方显示该 LoRA 的触发词与使用说明(前端渲染)。
5. 节点底部加按钮,一键打开 lora_notes.json。

环境安全
--------
只用 Python 标准库 + ComfyUI 已有依赖,不装新包,
不改系统 Python / CUDA / PyTorch / 环境变量 / 现有节点 / 现有工作流。
"""

import os
import re

import folder_paths

# 复用 ComfyUI 原生模块,不自己实现权重算法
import comfy.sd
import comfy.utils

from . import lora_notes_db
from . import trigger_parser
from . import prompt_manager
from . import route_ctrl as _ctrl

# 最大槽位数(实际使用数量由前端 lora_count 控制)
MAX_LORA = 15

# 分类名用中文,菜单里好找
CATEGORY = "LoRA 加载器"


def _lora_list():
    """LoRA 下拉列表。用 ComfyUI 自己的目录机制,不硬编码路径。"""
    try:
        return folder_paths.get_filename_list("loras")
    except Exception:
        return []


# 文件名尾部的描述后缀,如 xxx【忧郁冷调】.safetensors / xxx（尊享版）.safetensors
_BRACKET_TAIL = re.compile(r"[【（(\[][^】）)\]]*[】）)\]]\s*$")


def _strip_descriptor(stem):
    """去掉文件名尾部的方括号/圆括号描述后缀(可叠加多层)。"""
    s = stem
    while True:
        n = _BRACKET_TAIL.sub("", s).rstrip(" _-·")
        if n == s:
            return s
        s = n


def _resolve_renamed(lora_name):
    """文件被改名(例如加了【中文说明】后缀)时的兜底解析。

    两级:先在同目录找,找不到再查整个 loras 库(容忍目录也被改名)。
    每一级都要求去掉尾部描述后缀后**名字唯一**,多个候选视为歧义,返回 None 交给调用方报错。
    """
    target = lora_name.replace("\\", "/").strip("/")
    tdir = os.path.dirname(target)
    tstem = _strip_descriptor(os.path.splitext(os.path.basename(target))[0]).casefold()
    if not tstem:
        return None

    all_roots, same_roots = [], []
    try:
        for d in folder_paths.get_folder_paths("loras"):
            all_roots.append(d)
            sub = os.path.join(d, tdir) if tdir else d
            if os.path.isdir(sub):
                same_roots.append(sub)
    except Exception:
        return None

    def scan(roots):
        found = []
        for root in dict.fromkeys(roots):
            if not os.path.isdir(root):
                continue
            for cur, _dirs, files in os.walk(root):
                for f in files:
                    if not f.lower().endswith(".safetensors"):
                        continue
                    if _strip_descriptor(os.path.splitext(f)[0]).casefold() == tstem:
                        found.append(os.path.normpath(os.path.join(cur, f)))
        return list(dict.fromkeys(found))

    hits = scan(same_roots)
    if not hits:
        hits = scan(all_roots)
    return hits[0] if len(hits) == 1 else None


def _resolve_path(lora_name):
    """把下拉里的文件名解析成绝对路径。取不到返回 None。"""
    if not lora_name:
        return None
    try:
        p = folder_paths.get_full_path("loras", lora_name)
        if p and os.path.isfile(p):
            return p
    except Exception:
        pass
    try:
        for d in folder_paths.get_folder_paths("loras"):
            p = os.path.join(d, lora_name)
            if os.path.isfile(p):
                return p
    except Exception:
        pass

    # 兜底:文件被改名(加中文后缀等)时按去掉描述后缀的唯一同名文件匹配
    try:
        p = _resolve_renamed(lora_name)
        if p and os.path.isfile(p):
            print(f"[H3 Smart LoRA] 文件已改名,自动匹配: {lora_name} -> {p}")
            return p
    except Exception:
        pass

    return None


# 权重缓存 —— 照搬原生 LoraLoader 的 mtime+size 签名模式
_LORA_CACHE = {}


def _load_lora_weights(lora_path):
    """读取 LoRA 权重,带内存缓存。失败返回 (None, None),不抛异常。"""
    try:
        st = os.stat(lora_path)
        sig = (st.st_mtime, st.st_size)
    except OSError:
        return None, None

    cached = _LORA_CACHE.get(lora_path)
    if cached and cached[0] == sig:
        return cached[1], cached[2]

    try:
        lora, meta = comfy.utils.load_torch_file(lora_path, safe_load=True, return_metadata=True)
    except Exception as e:
        print(f"[H3 Smart LoRA] 权重读取失败 {os.path.basename(lora_path)}: {e}")
        return None, None

    _LORA_CACHE[lora_path] = (sig, lora, meta)
    return lora, meta


class H3SmartLoRALoader:
    """
    智能 LoRA 加载器。

    加载若干 LoRA 到 model,自动从 lora_notes.json 读取每个 LoRA 的触发词与使用说明。
    触发词由前端注入到 H3 导演台的提示词框,本节点只负责加载 + 汇总信息。
    """

    def __init__(self):
        pass

    @classmethod
    def INPUT_TYPES(cls):
        loras = _lora_list()

        # 所有界面文案用中文。参数名保持英文(后端契约,不能改),
        # 界面上显示的是这些中文 label。
        required = {
            "model": ("MODEL", {"tooltip": "输入模型 —— 接 H3 的 UNETLoader 输出"}),
            "lora_count": ("INT", {
                "default": 3, "min": 1, "max": MAX_LORA, "step": 1,
                "tooltip": f"LoRA 数量:用几个槽位(1~{MAX_LORA})。改小后多余槽位会从节点上删除(再加回来数据还在)。",
            }),
        }

        # 每个槽位 6 个控件:序号 / 文件名 / 模型强度 / 本槽开关 / 手动触发词 / 手动说明
        # V13:新增「序号」—— 用户改序号,前端自动把整行(文件/权重/开关/触发词/说明)
        #      按序号从小到大重新排到 1..N;加载顺序 = 界面从上到下。
        optional = {}

        # 智能路由节点的「LoRA控制」输出接这里。接上之后,挂哪几个 LoRA、各多强、
        # 什么顺序,全由路由当前启用的功能槽决定;本节点自己的槽位就不再参与。
        optional["route_ctrl"] = ("STRING", {
            "forceInput": True,
            "tooltip": "接「智能路由节点」的「LoRA控制」输出。接上后 LoRA 清单由路由的功能槽决定;"
                       "不接就用本节点自己的槽位。",
        })

        for i in range(1, MAX_LORA + 1):
            # 下拉第一项放 "None":空槽位是合法值,不会触发前端"无效输入"校验报错
            optional[f"order_{i}"] = ("INT", {
                "default": i, "min": 1, "max": MAX_LORA, "step": 1,
                "tooltip": f"第 {i} 行的序号:改成几,这一行(文件/权重/开关/触发词/说明)就移到第几位,"
                           f"其余行依次顺移,序号自动归位 1~{MAX_LORA}。LoRA 按 从上到下 的顺序依次介入。",
            })
            optional[f"lora_name_{i}"] = (["None"] + loras, {"tooltip": f"第 {i} 个 LoRA:选择文件(选 None = 这个槽位空着)"})
            optional[f"strength_model_{i}"] = ("FLOAT", {
                "default": 1.0, "min": -100.0, "max": 100.0, "step": 0.01,
                "tooltip": f"第 {i} 个 LoRA 的强度。填 0.8 就是 0.8,原样传给原生加载器。",
            })
            optional[f"enable_lora_{i}"] = ("BOOLEAN", {
                "default": True,
                "tooltip": f"第 {i} 个 LoRA 的开关。关掉 = 不加载这个 LoRA,也不注入它的触发词。",
            })
            optional[f"manual_trigger_{i}"] = ("STRING", {
                "default": "",
                "tooltip": f"第 {i} 个:触发词。选好 LoRA 后会自动从文档填入此处;"
                           f"可直接在这里修改,改完会自动写回 lora_notes.json(同步到表单)。多个用逗号分隔。",
            })
            optional[f"manual_notes_{i}"] = ("STRING", {
                "default": "",
                "multiline": True,
                "tooltip": f"第 {i} 个:手动使用说明。填了会覆盖文档里写的。",
            })

        # 注意:internal 用的 notes_db_json **不能**放在 optional 里 ——
        # 放在 optional 会在节点上生成一个可见的输入框(用户反馈过这个问题)。
        # 它作为第 2 个输出返回,由前端 JS 读取,不占界面空间。

        return {"required": required, "optional": optional}

    # 只有一个输出:模型。
    # (V7 去掉了原来的「内部数据」输出口 —— 触发词改由前端直接读节点文本框汇总,
    #  界面上不再多出一个用不到的接线口。)
    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("模型",)
    OUTPUT_TOOLTIPS = ("加载后的模型,接给导演台的 model 输入",)
    FUNCTION = "load"
    CATEGORY = CATEGORY
    DESCRIPTION = "加载多个 LoRA,自动读取触发词文档里登记的触发词与使用说明,触发词会自动写入导演台提示词框。"
    SEARCH_ALIASES = ["h3 lora", "smart lora", "lora trigger", "trigger words", "多lora", "触发词", "h3 lora loader"]

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        # 【故意全部放行,千万不要在这里 return False】
        # ① 本方法带 **kwargs 时,ComfyUI 会跳过本节点所有内置输入校验
        #    (execution.py: validate_has_kwargs → 不查 min/max/combo options),
        #    所以"未启用但 LoRA 文件已删"的槽不会报 value_not_in_list、不拦工作流。
        # ② "启用且文件已删"交给 load() 运行时 raise ValueError —— 只报一条、信息清楚、节点爆红。
        # 反面教材:在这里 return (False, msg) 会被 ComfyUI 复制到节点的**每一个输入**上
        # (execution.py 约 1114 行),62 个输入就刷 62 条"无效输入",用户会看到上百条噪音。
        return True

    def load(self, model, lora_count=3, route_ctrl=None, **kwargs):
        """
        返回加载后的 model。

        触发词/使用说明由前端从 lora_notes.json 读取并显示在节点的文本框里,
        出图前由前端写进 H3 导演台的提示词框,所以这里不再向外输出文本。
        每个槽位有自己的开关 enable_lora_i:关掉 = 不加载也不注入。

        若「路由控制」接了智能路由节点的「LoRA控制」,则 LoRA 清单**完全由路由决定**
        (本节点自己的槽位不参与)。
        """
        info = {
            "slots": [],
            "trigger_words": [],
            "notes_db_path": lora_notes_db.get_db_path(),
        }

        # ---- 路由指挥模式:LoRA 清单来自智能路由节点 ----
        ctrl = _ctrl.parse(route_ctrl)
        if ctrl is not None:
            kind = str(ctrl.get("kind") or "")
            if kind != _ctrl.KIND_LORA:
                raise ValueError(
                    "智能Lora加载:「路由控制」这根线接错了。\n"
                    "这里要接的是智能路由节点的**「LoRA控制」**输出口,"
                    f"你现在接的是「{kind or '未知'}」指令。\n"
                    "把线换到路由节点的第二个输出口(LoRA控制)即可。"
                )

            items = ctrl.get("loras") or []
            print(f"[智能模板节点] 智能Lora加载:按路由第 {ctrl.get('slot')} 槽"
                  f"「{ctrl.get('func') or '未命名'}」的指令加载 {len(items)} 个 LoRA")

            all_triggers = []
            for idx, item in enumerate(items, start=1):
                item = item if isinstance(item, dict) else {}
                name = str(item.get("name") or "").strip()
                if not name or name in ("None", "none"):
                    continue
                if not item.get("on", True):
                    print(f"[H3 Smart LoRA] 第 {idx} 个开关是关的,跳过")
                    continue

                try:
                    strength = float(item.get("wm", 1.0))
                except Exception:
                    strength = 1.0
                if strength == 0:
                    continue

                path = _resolve_path(name)
                if path is None:
                    # 路由点名的 LoRA 必须真的存在 —— 这里明确报错,不静默跳过
                    raise ValueError(
                        f"智能Lora加载:找不到 LoRA 文件「{name}」(路由第 {idx} 个)。\n"
                        f"请确认它在 ComfyUI 的 models/loras 目录里(可以是子目录),并刷新过 ComfyUI。"
                    )

                lora, lora_metadata = _load_lora_weights(path)
                if lora is None:
                    raise ValueError(
                        f"智能Lora加载:LoRA 权重读取失败「{name}」(路径 {path})。\n"
                        f"文件可能损坏或不是 safetensors。详见 ComfyUI 控制台日志。"
                    )

                try:
                    model, _ = comfy.sd.load_lora_for_models(
                        model, None, lora, strength, 0, lora_metadata=lora_metadata
                    )
                except Exception as e:
                    raise ValueError(
                        f"智能Lora加载:加载 LoRA「{name}」时出错:{e}\n"
                        f"常见原因:这个 LoRA 的架构和当前大模型不匹配。"
                    ) from e

                tg = str(item.get("trigger") or "")
                if tg:
                    all_triggers.extend([t.strip() for t in tg.split(",") if t.strip()])
                print(f"[H3 Smart LoRA] Loaded: {os.path.basename(name)}  "
                      f"strength={strength}  Trigger: {tg or 'None'}")

            info["trigger_words"] = prompt_manager.dedupe_triggers(all_triggers, True)
            if info["trigger_words"]:
                print(f"[H3 Smart LoRA] Trigger words: {', '.join(info['trigger_words'])}")
            return (model,)

        # ---- 没被指挥:走原来的槽位逻辑 ----
        try:
            count = max(1, min(int(lora_count), MAX_LORA))
        except Exception:
            count = MAX_LORA

        all_triggers = []

        for i in range(1, count + 1):
            lora_name = kwargs.get(f"lora_name_{i}")
            slot = {
                "index": i,
                "name": lora_name or "",
                "short": os.path.basename(lora_name) if lora_name else "",
                "trigger": "",
                "notes": "",
                "weight_hint": "",
                "source": "none",
                "loaded": False,
            }

            # 本槽开关:关掉 = 跳过(不加载、不注入),相当于这个槽位不存在
            if not kwargs.get(f"enable_lora_{i}", True):
                slot["empty"] = True
                slot["disabled"] = True
                info["slots"].append(slot)
                continue

            if not lora_name or lora_name in ("None", "none"):
                slot["empty"] = True
                info["slots"].append(slot)
                continue

            strength = kwargs.get(f"strength_model_{i}", 1.0)
            manual_trigger = kwargs.get(f"manual_trigger_{i}", "")
            manual_notes = kwargs.get(f"manual_notes_{i}", "")

            lora_path = _resolve_path(lora_name)

            # ---- 解析触发词与说明(独立于权重加载;自动读取始终开启)----
            parsed = trigger_parser.parse_one(lora_name, lora_path, manual_trigger, True)

            # 手动说明覆盖文档说明
            if manual_notes and manual_notes.strip():
                parsed["notes"] = manual_notes.strip()

            slot["trigger"] = ", ".join(parsed["triggers"])
            slot["notes"] = parsed["notes"]
            slot["weight_hint"] = parsed.get("weight_hint", "")
            slot["source"] = parsed["source"]

            if parsed["triggers"]:
                all_triggers.extend(parsed["triggers"])

            # ---- 权重加载(原生机制,clip 传 None)----
            if strength == 0:
                info["slots"].append(slot)
                continue

            if lora_path is None:
                # 启用 + 选了文件 + 文件被删 → 明确报错(只报一条),让节点爆红。
                # 未启用的槽在上面已经 continue,不会走到这里 → "未启用失效"依然不报错。
                raise ValueError(
                    f"智能Lora加载:第 {i} 个 LoRA 槽已启用,但 LoRA 文件「{lora_name}」已不存在"
                    f"(可能已被删除)。\n请重新选择一个存在的 LoRA,或关闭该槽开关 / 删除该槽后再运行。"
                )

            lora, lora_metadata = _load_lora_weights(lora_path)
            if lora is None:
                info["slots"].append(slot)
                continue

            try:
                # clip=None:与原生 LoraLoaderModelOnly 行为一致
                model, _ = comfy.sd.load_lora_for_models(
                    model, None, lora, strength, 0, lora_metadata=lora_metadata
                )
                slot["loaded"] = True
            except Exception as e:
                print(f"[H3 Smart LoRA] 加载失败 {os.path.basename(lora_name)}: {e}")
                info["slots"].append(slot)
                continue

            print(f"[H3 Smart LoRA] Loaded: {os.path.basename(lora_name)}  "
                  f"Trigger: {slot['trigger'] or 'None'}")

        info["trigger_words"] = prompt_manager.dedupe_triggers(all_triggers, True)
        if info["trigger_words"]:
            print(f"[H3 Smart LoRA] Trigger words: {', '.join(info['trigger_words'])}")

        return (model,)

