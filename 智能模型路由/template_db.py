# -*- coding: utf-8 -*-
"""
template_db.py
==============
**通用模板库** —— 跨工作流复用的功能模板。

和 lora_notes.json / model_notes.json 同一套路:一份用户能直接打开改的 JSON 文档,
放在 ComfyUI 根目录,不绑任何工作流。

为什么独立成库(设计书第十~十三节)
----------------------------------
* 通用模板是「全局」的:所有工作流都能看到、都能导入;
* 导入进工作流之后是**深复制**,模板和当前工作流的功能从此互不干涉;
* 改模板不影响已导入的功能,删模板也不影响,反之亦然。

文档位置(按优先级,第一个存在的生效)
------------------------------------
1. 环境变量 H3_FUNC_TEMPLATES 指向的任意路径
2. ComfyUI 根目录        function_templates.json
3. 本插件目录            function_templates.json

文档格式
--------
{
  "_说明": "随便写,下划线开头的字段会被忽略",
  "templates": {
    "真人写实": {
      "model": "Qwen\\qwen_image_2.1_int8_convrot.safetensors",
      "notes": "模型备注",
      "prompt": "功能提示词",
      "loras": [
        {"name": "Qwen\\xxx.safetensors", "wm": 1.0,
         "on": true, "trigger": "xxx", "notes": "使用说明"}
      ]
    }
  }
}

wm = 作用于 MODEL 的权重,on = 这个 LoRA 开不开。
LoRA 顺序就是数组顺序(1 → 2 → 3)。

(V7 起去掉了 wc / CLIP 权重:CLIP 由工作流的 CLIPLoader 单独提供,
 路由和 LoRA 加载器都不管它。老模板里多出来的 wc 字段会被自动忽略。)

稳定性
------
读不到 / 格式坏 / 编码错 → 一律返回空结果并打印一行日志,
**绝不抛异常**,不让一个坏文件拖垮整个工作流。
"""

import json
import os
import time

try:  # 单测里可能按顶层模块导入
    from .paths_compat import comfy_root, data_dir
except ImportError:  # pragma: no cover
    from paths_compat import comfy_root, data_dir

_DB_CACHE = {}
_CACHE_TTL = 5.0
_last_check = {}

DB_FILENAME = "function_templates.json"


def _candidate_paths():
    paths = []

    env = os.environ.get("H3_FUNC_TEMPLATES")
    if env:
        paths.append(env)

    here = os.path.dirname(os.path.abspath(__file__))
    paths.append(os.path.join(data_dir(), DB_FILENAME))
    paths.append(os.path.join(comfy_root(), DB_FILENAME))  # 老位置（兼容未迁移环境）
    paths.append(os.path.join(here, DB_FILENAME))

    seen = set()
    uniq = []
    for p in paths:
        if p and p not in seen:
            seen.add(p)
            uniq.append(p)
    return uniq


def _find_db_path():
    for p in _candidate_paths():
        try:
            if p and os.path.isfile(p):
                return p
        except Exception:
            continue
    return None


def _default_path():
    """文档还不存在时,默认建在工具箱统一数据目录。"""
    return os.path.join(data_dir(), DB_FILENAME)


def _read_raw():
    """读原文。返回 (raw_dict_or_None, path)。失败返回 (None, path)。"""
    path = _find_db_path()
    if not path:
        return None, _default_path()
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as e:
        print(f"[智能模板节点] {DB_FILENAME} 解析失败,已忽略: {e}")
        return None, path
    if not isinstance(raw, dict):
        print(f"[智能模板节点] {DB_FILENAME} 顶层必须是 JSON 对象,已忽略")
        return None, path
    return raw, path


def _templates_of(raw):
    """兼容两种顶层:直接是 {名字: {...}},或 {"templates": {名字: {...}}}。"""
    if raw is None:
        return {}
    if "templates" in raw and isinstance(raw.get("templates"), dict):
        return raw["templates"]
    return {k: v for k, v in raw.items() if not str(k).startswith("_")}


def load_templates():
    """返回 {模板名: 模板字典}。带 5 秒缓存。"""
    path = _find_db_path()
    if not path:
        return {}

    now = time.time()
    if path in _DB_CACHE and now - _last_check.get(path, 0) < _CACHE_TTL:
        return _DB_CACHE[path][1]

    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return {}

    cached = _DB_CACHE.get(path)
    if cached and cached[0] == mtime:
        _last_check[path] = now
        return cached[1]

    raw, _ = _read_raw()
    tpls = _templates_of(raw)

    _DB_CACHE[path] = (mtime, tpls)
    _last_check[path] = now
    return tpls


def list_template_names():
    """模板名列表(按名字排序)。"""
    try:
        return sorted(load_templates().keys())
    except Exception:
        return []


def get_template(name):
    """取一个模板的深复制。不存在返回 None。"""
    if not name:
        return None
    t = load_templates().get(str(name))
    if t is None:
        return None
    try:
        import copy
        return copy.deepcopy(t)     # 深复制:导入后与模板彻底独立
    except Exception:
        return t


def save_template(name, data):
    """
    保存/更新一个模板(按名字 upsert)。

    返回 (ok, message)。
    """
    name = str(name or "").strip()
    if not name:
        return False, "模板名是空的,没有保存"

    raw, path = _read_raw()
    if raw is None:
        raw = {}
        path = path or _default_path()

    # 保持原有的包装结构
    if "templates" in raw and isinstance(raw.get("templates"), dict):
        target = raw["templates"]
    else:
        # 平铺结构:把下划线开头的说明字段留下,其余视为模板
        target = raw

    existed = name in target
    target[name] = data if isinstance(data, dict) else {}

    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return False, f"写入失败({e})"

    reload_db()
    return True, ("已更新通用模板「%s」" % name) if existed else ("已存入通用模板「%s」" % name)


def delete_template(name):
    """删除一个模板。返回 (ok, message)。"""
    name = str(name or "").strip()
    if not name:
        return False, "模板名是空的,没有删除"

    raw, path = _read_raw()
    if raw is None:
        return False, f"没找到 {DB_FILENAME}"

    target = raw.get("templates") if isinstance(raw.get("templates"), dict) else raw
    if name not in target:
        return False, f"通用模板库里没有「{name}」"

    del target[name]
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception as e:
        return False, f"删除失败({e})"

    reload_db()
    return True, f"已删除通用模板「{name}」"


def get_db_path():
    """给 UI 显示用:当前实际生效的文档路径。"""
    return _find_db_path() or f"(还没有 {DB_FILENAME},存入时会自动创建)"


def reload_db():
    """清缓存,下次调用重新读盘。"""
    _DB_CACHE.clear()
    _last_check.clear()
