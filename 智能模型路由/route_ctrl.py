# -*- coding: utf-8 -*-
"""
route_ctrl.py
=============
智能路由节点 ↔ 两个加载节点之间的**指令编解码**。

独立成文件的原因:`route_nodes.py` 要从 `nodes.py` 里 import 取路径的函数,
如果再把解析函数放进 route_nodes,`nodes.py` 反过来 import 它就会循环引用。
所以这个模块谁都能 import,而它自己不 import 插件里的任何东西。

线上跑的就是一根普通 STRING(不引入 ComfyUI 新类型,任何节点都能看),
内容 = 固定前缀 + 一个 JSON:

    __H3ROUTE__{"v":1,"kind":"model","slot":1,"func":"换头","model":"Qwen\\\\xxx.safetensors"}
    __H3ROUTE__{"v":1,"kind":"lora","slot":1,"func":"换头","loras":[
        {"name":"Qwen\\\\a.safetensors","wm":1.0,"on":true,"trigger":"xxx"}
    ]}

kind 目前只有 "model" 和 "lora" 两种,以后加别的资源类型直接加 kind 即可。

注意:LoRA 指令里**只有 MODEL 权重 `wm`**(V7 起)。
CLIP 是工作流里单独的 CLIPLoader 提供的,不由路由节点管理,
所以指令里不带 CLIP 权重;下游加载器也只用 `wm`。
"""

import json

# 前缀:下游靠它判断"这根 STRING 线是不是自家指令"
CTRL_PREFIX = "__H3ROUTE__"

KIND_MODEL = "model"
KIND_LORA = "lora"


def encode(obj):
    """把指令对象编成线上字符串。"""
    try:
        return CTRL_PREFIX + json.dumps(obj or {}, ensure_ascii=False)
    except Exception:
        return ""


def parse(text):
    """
    解析一根 STRING 线。

    返回:
        dict  解析成功
        None  这不是一条指令(空串、没前缀、JSON 坏了)—— 调用方应**忽略**而不是报错,
              因为用户完全可能把别的字符串接过来。
    """
    if not text:
        return None
    s = str(text).strip()
    if not s.startswith(CTRL_PREFIX):
        return None
    body = s[len(CTRL_PREFIX):].strip()
    if not body:
        return None
    try:
        obj = json.loads(body)
    except Exception:
        return None
    return obj if isinstance(obj, dict) else None
