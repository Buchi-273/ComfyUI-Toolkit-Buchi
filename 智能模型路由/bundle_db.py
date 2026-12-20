# -*- coding: utf-8 -*-
"""
bundle_db.py
============
**配置包** —— 让「功能通用模板 / 模型备注 / LoRA 备注」跟着工作流一起走。

问题背景
----------
这三份文档都躺在 ComfyUI 根目录(不在工作流里),所以:
    你把工作流发给別人 → 对方拖进来,功能槽里的模型/LoRA/权重/提示词都在
    (那是节点控件值,天然跟着走),但你的**通用模板库**和**备注/触发词**全都没有。

解决办法(用户 2026-10-04 定:走「办法2 = 塞进工作流」)
------------------------------------------------------
ComfyUI 的工作流 JSON 有一个官方的 `extra` 数据袋(工作流级自由字段):
    * 前端 `app.graph.extra` 加载工作流时被**完整读回**(内部 structuredClone 深拷贝);
    * 保存时 `serialize()` 原样带回。
所以只要把三份文档塞进 `extra.h3_bundle`,这份工作流就自带全套配置。

本模块只负责**后端这一半**:把三份文档读出来打包 / 把打包内容写回本地 /
把工作流里那份导出成一个文件(用户手改用) / 从本地读进工作流。
前端那一半(读写 `app.graph.extra`)在 web/js/h3_bundle.js。

【V15】删掉了第四份「任务预设」(smart_routes.json / route_db)。
    用户 2026-10-04 要求。查证过不是误删:那个文件里 tasks 恒为空 {},
    前端 4 个 JS 一次都没调过 /h3_routes/*,面板上也没有入口 —— 半成品。

安全设计(怕覆盖别人已有的东西)
--------------------------------
导入时**默认不覆盖**。每个文档都带"来源标记":
    * 本机从来没有过这份文档 → 直接写入(对方首次使用,正是我们想要的);
    * 本机已有,且内容与包里**完全一样** → 跳过(无意义的重复写);
    * 本机已有,且内容**不一样** → **跳过并在返回里报告**,让用户自己决定。
绝不做"静默覆盖用户数据"这种不可逆的事。

稳定性:读不到 / 格式坏 → 返回空结果并打印一行日志,**绝不抛异常**,
不让一个坏文件拖垮整个工作流(和现有 db 模块同一口径)。
"""

import json
import os
import time

from . import lora_notes_db
from . import model_notes_db
from . import template_db
from .paths_compat import comfy_root, data_dir

# 配置包在 workflow.extra 里的键名(前端与后端必须一致)
BUNDLE_KEY = "h3_bundle"
# 配置包格式版本。以后字段变了靠它做迁移。
BUNDLE_VERSION = 1

# 三份文档的文件名。
# 注意:只有 template_db 有 DB_FILENAME 常量,另外两个模块里是硬编码字符串
# (见各自 _candidate_paths),所以这里显式写死一份,避免依赖不存在的属性。
FN_TEMPLATES = "function_templates.json"
FN_MODEL_NOTES = "model_notes.json"
FN_LORA_NOTES = "lora_notes.json"

# 参与打包的三份文档。key 是包内的短名,value 是取内容的函数。
# 用函数而不是直接引模块,是为了统一"读不出来就当空"的口径。
#
# 【V15 删掉第四份「任务预设」】用户 2026-10-04 要求删的。删的理由(查证过,不是猜):
#   smart_routes.json 里 tasks 是空的 {},前端 4 个 JS 里**一次都没调用**过
#   /h3_routes/*,面板上也没有它的按钮 —— V10 重排版之后就没人用了,是个半成品。
#   它会让导出文件里多一个空壳字段,还会让"导出共几条"多一个恒为 0 的项。
DOC_SPECS = (
    ("templates", "功能通用模板库", lambda: template_db.load_templates()),
    ("model_notes", "大模型备注", lambda: model_notes_db.load_notes_db()),
    ("lora_notes", "LoRA 触发词与说明", lambda: lora_notes_db.load_notes_db()),
)

# 反向:包内短名 → (目标模块, 写盘函数)
_WRITERS = {
    "templates": template_db.save_template,
}


def _now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _safe(fn, default):
    """调一个可能抛异常的读函数。失败返回 default 并打印日志,绝不往上抛。"""
    try:
        return fn()
    except Exception as e:
        print(f"[H3 配置包] 读取失败({fn}): {e}")
        return default


def _read_doc_file(path):
    """直接读一个 JSON 文档文件(用于导入时比对/写入),读不到返回 None。"""
    try:
        if not path or not os.path.isfile(path):
            return None
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def _write_json_atomic(path, data):
    """原子写(先写 .tmp 再 replace)。和现有四个 db 模块完全同一套做法。"""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _ensure_parent(path):
    d = os.path.dirname(path)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)


# ------------------------------------------------------------------
# 导出:把四份文档打包成一个 dict
# ------------------------------------------------------------------
def export_bundle():
    """
    打出配置包。返回 dict,可直接塞进 workflow.extra。

    结构:
    {
      "v": 1,
      "built_at": "2026-10-04 17:30:00",
      "docs": {
        "templates":  {...},   # 通用模板库
        "model_notes": {...},  # 模型备注
        "lora_notes": {...},   # LoRA 触发词/说明
        "tasks":     {...}     # 任务预设
      }
    }
    """
    docs = {}
    empty = []
    for key, label, getter in DOC_SPECS:
        data = _safe(getter, None)
        if data is None:
            empty.append(label)
            data = {}
        docs[key] = data
    return {
        "v": BUNDLE_VERSION,
        "built_at": _now(),
        "docs": docs,
        "empty_docs": empty,      # 读不到的那几份,告诉用户"这份工作流里这部分是空的"
    }


def _count_of(key, data):
    """
    数一份文档里有几条**真实条目**(给 UI 显示用)。

    不能一律len(data):各文档都有 _开头的说明字段,那些不算条目。
    (以前 tasks 要特殊处理取它的 tasks 子字典 —— V15 已把「任务预设」删掉,
     那条分支也一起去了。)
    """
    if not isinstance(data, dict):
        return 0
    clean = {k: v for k, v in data.items() if not str(k).startswith("_")}
    return len(clean)


def export_summary():
    """给 UI 看的一行状态:每份文档有几条。"""
    out = []
    for key, label, getter in DOC_SPECS:
        data = _safe(getter, {})
        out.append({"key": key, "label": label, "count": _count_of(key, data)})
    return out


# ------------------------------------------------------------------
# 【V15 新增】导出成一个文件 / 从文件导入
#
# 用户 2026-10-04 定的语义(方向和老版正好相反,别搞混):
#   「导出功能模板」= 把**此时此刻这份工作流里**的配置打成**一个 json 文件**写到本机,
#                    报出完整路径,用户直接在文件里手改。
#   「导入功能模板」= 把本机的四份文档(或者一个导出文件)**读进这份工作流**。
# 所以这里的导出源是"工作流数据袋",不是本机文档 —— 和 export_bundle() 正好相反。
# ------------------------------------------------------------------

# 导出文件名前缀。用户看到的就是这个 + 时间戳。
EXPORT_PREFIX = "h3_功能模板_"
EXPORT_DIR_HINT = "ComfyUI 根目录"


def _comfy_root():
    """ComfyUI 根目录（统一由 paths_compat 判定，插件放哪一层都对）。"""
    return comfy_root()


def _export_dir():
    """
    导出目录 = ComfyUI 根目录(和四份文档同在)。

    放在这里而不是让前端传路径,是为了不让前端能指定任意目录 ——
    一旦开放"你随便给个路径我就往那儿写",这插件就成了任意写文件的口子。
    """
    return _comfy_root()


def export_bundle_to_file(bundle=None, timestamp=None):
    """
    把一份配置包写成一个 json 文件,返回 {ok, path, count, summary}。

    bundle=None → 用 export_bundle() 打包**本机**四份(当"我还没在工作流里配好"时的兜底)。
    bundle=dict → 直接写这份(正常路径:导出的就是工作流里那份)。

    文件名带时间戳,连点两次不会互相覆盖,也不会覆盖用户手改的旧导出。
    """
    pack = bundle if isinstance(bundle, dict) else export_bundle()
    if not isinstance(pack.get("docs"), dict):
        return {"ok": False, "error": "要导出的内容格式不对(没有 docs 字段)"}

    if not timestamp:
        timestamp = time.strftime("%Y%m%d_%H%M%S")
    path = os.path.join(_export_dir(), f"{EXPORT_PREFIX}{timestamp}.json")

    try:
        _ensure_parent(path)
        _write_json_atomic(path, pack)
    except Exception as e:
        return {"ok": False, "path": path, "error": f"写文件失败:{type(e).__name__}: {e}"}

    # 顺手统计每份几条,给 UI 报一句让用户知道导出了什么
    summary = []
    for key, label, _getter in DOC_SPECS:
        summary.append({"key": key, "label": label, "count": _count_of(key, pack["docs"].get(key) or {})})
    total = sum(x["count"] for x in summary)

    return {
        "ok": True,
        "path": path,
        "size": os.path.getsize(path),
        "total": total,
        "summary": summary,
        "empty_docs": pack.get("empty_docs") or [],
    }


def read_bundle_file(path):
    """读一个导出文件。读不到 / 格式坏 → 返回 (None, 中文原因)。"""
    p = str(path or "").strip()
    if not p:
        return None, "没给文件路径"
    if not os.path.isfile(p):
        return None, f"找不到文件:{p}"
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        return None, f"读文件失败:{type(e).__name__}: {e}"
    if not isinstance(data, dict) or not isinstance(data.get("docs"), dict):
        return None, "这不是本插件导出的功能模板文件(里面没有 docs 字段)"
    return data, ""


# ------------------------------------------------------------------
# 导入:把包里的内容写回本地文档
# ------------------------------------------------------------------
def _import_templates(data, force):
    """通用模板库:直接原子写整份文档(保留 _开头的说明字段),不逐条走 save_template。"""
    path = template_db._find_db_path() or template_db._default_path()
    old = _read_doc_file(path)
    flat = _flatten_for_template_db(data)
    if not flat:
        return {"skipped": True, "reason": "包里没有可用的模板"}
    if not force:
        # 本机一条模板都没有(= 对方首次使用 / 本机是空文档)→ 直接写。
        # 这条必须有,否则会把"首次安装"当成"内容冲突"报回去,配置就永远装不进去。
        if old is None or _len_templates(old) == 0:
            pass
        elif _same_templates(old, flat):
            return {"skipped": True, "reason": "本机模板库已经一样,没动"}
        else:
            # 本机已有且内容不同 → 报告冲突,让用户自己决定要不要覆盖
            return {
                "skipped": True,
                "conflict": True,
                "reason": f"本机已有 {_len_templates(old)} 个模板且内容不同,"
                          f"要覆盖请点「强制覆盖」",
            }
    # 写入:直接原子写整份文档(保留 _开头的说明字段)
    merged = dict(old) if isinstance(old, dict) else {}
    for k, v in flat.items():
        merged[k] = v
    _ensure_parent(path)
    _write_json_atomic(path, merged)
    template_db.reload_db()
    return {"written": True, "count": len(flat), "path": path}


def _len_templates(raw):
    return len(_flatten_for_template_db(raw))


def _flatten_for_template_db(raw):
    """把包里的 templates 摊平成 {名字: 模板},认得平铺和 {"templates":{}} 两种。"""
    if not isinstance(raw, dict):
        return {}
    src = raw.get("templates") if isinstance(raw.get("templates"), dict) else raw
    return {k: v for k, v in src.items() if not str(k).startswith("_") and isinstance(v, dict)}


def _same_templates(a, b):
    """比两份模板库是否等价(只看模板本身,忽略 _ 说明字段)。"""
    fa, fb = _flatten_for_template_db(a), _flatten_for_template_db(b)
    if set(fa.keys()) != set(fb.keys()):
        return False
    for k in fa:
        if json.dumps(fa[k], ensure_ascii=False, sort_keys=True) != \
           json.dumps(fb[k], ensure_ascii=False, sort_keys=True):
            return False
    return True


def _import_plain(data, path, force, label):
    """
    写一份"平铺"的文档(model_notes / lora_notes),结构是 {key: {...}}。

    策略:**按 key 合并,不删本机独有的条目**。
    理由:这类文档是"备注库",用户在节点里刚写的新备注不能因为导入一份别人的
    工作流就消失。包里有的 key 会更新,包里没有的本机条目原样保留。
    冲突判断和写入用同一个函数算出来的结果,保证"报冲突"和"真写进去"永远一致。
    """
    if not isinstance(data, dict):
        # 包里这一份是垃圾(比如手改坏了或版本不兼容)。当成"这份没内容"跳过,
        # 别抛 "'str' object has no attribute 'items'" 这种天书给用户看。
        return {"skipped": True, "reason": f"包里这份{label}格式不对(不是对象),已跳过"}
    incoming = {k: v for k, v in data.items() if not str(k).startswith("_")}
    if not incoming:
        return {"skipped": True, "reason": f"包里没有{label}"}
    old = _read_doc_file(path)
    old_clean = {k: v for k, v in (old or {}).items() if not str(k).startswith("_")} \
        if isinstance(old, dict) else {}

    merged = dict(old_clean)
    merged.update(incoming)

    if not force and old is not None and old_clean:
        # 注意 old_clean 为空(本机一条都没有 = 首次使用)时**不能**当冲突,
        # 否则"对方第一次导入"永远被拦住,配置装不进去。这是踩过的坑。
        if merged == old_clean:
            return {"skipped": True, "reason": f"本机{label}已经一样,没动"}
        if incoming != old_clean:
            # 确实会改动东西 → 默认停下问用户,除非强制覆盖
            return {
                "skipped": True,
                "conflict": True,
                "reason": f"本机{label}已有 {len(old_clean)} 条,导入后会更新 "
                          f"{len(incoming)} 条(本机独有的条目会保留),"
                          f"要写入请点「强制覆盖」",
            }

    # 写入:保留本机的 _说明 字段 + 合并后的条目
    kept = {k: v for k, v in (old or {}).items() if str(k).startswith("_")} \
        if isinstance(old, dict) else {}
    kept.update(merged)
    _ensure_parent(path)
    _write_json_atomic(path, kept)
    return {"written": True, "count": len(merged),
            "added": len([k for k in incoming if k not in old_clean]),
            "path": path}


def _clear_cache(mod):
    """清某个 db 模块的读缓存。三个 db 模块都有 reload_db()。"""
    fn = getattr(mod, "reload_db", None)
    if callable(fn):
        try:
            fn()
            return
        except Exception as e:
            print(f"[H3 配置包] {mod.__name__}.reload_db() 失败: {e}")


def import_bundle(bundle, force=False):
    """
    把配置包写回本地四份文档。

    force=False(默认):本机已有且内容不同 → **跳过并报告冲突**,不覆盖。
    force=True:无脑覆盖/合并。

    返回给 UI 看的报告: {"ok":bool, "results":[{key,label,status,detail}...]}
    """
    if not isinstance(bundle, dict):
        return {"ok": False, "error": "配置包格式不对(应该是一个对象)"}
    v = bundle.get("v")
    if v is not None and int(v) > BUNDLE_VERSION:
        return {"ok": False,
                "error": f"这份工作流里的配置包是 v{v} 版,比当前插件(v{BUNDLE_VERSION})新。"
                          f"请先更新插件再导入,否则可能丢字段。"}

    docs = bundle.get("docs")
    if not isinstance(docs, dict):
        return {"ok": False, "error": "配置包里没有 docs 字段"}

    results = []

    # --- 通用模板库 ---
    try:
        r = _import_templates(docs.get("templates") or {}, force)
    except Exception as e:
        r = {"error": str(e)}
    results.append({"key": "templates", "label": "功能通用模板库", **r})

    # --- 模型备注(平铺,按 key 合并) ---
    try:
        r = _import_plain(
            docs.get("model_notes") or {},
            model_notes_db._find_db_path() or _default_model_notes(),
            force, "模型备注",
        )
        if r.get("written"):
            model_notes_db.reload_db()
    except Exception as e:
        r = {"error": str(e)}
    results.append({"key": "model_notes", "label": "大模型备注", **r})

    # --- LoRA 备注(平铺,按 key 合并) ---
    try:
        r = _import_plain(
            docs.get("lora_notes") or {},
            lora_notes_db._find_db_path() or _default_lora_notes(),
            force, "LoRA 触发词与说明",
        )
        if r.get("written"):
            lora_notes_db.reload_db()
    except Exception as e:
        r = {"error": str(e)}
    results.append({"key": "lora_notes", "label": "LoRA 触发词与说明", **r})

    return {"ok": True, "results": results}


def _default_model_notes():
    """四份文档现在的家在工具箱统一数据目录（2026-11-29 起，与代码分离）。"""
    return os.path.join(data_dir(), FN_MODEL_NOTES)


def _default_lora_notes():
    return os.path.join(data_dir(), FN_LORA_NOTES)


# ------------------------------------------------------------------
# 与本机 function_templates.json 的互通
# ------------------------------------------------------------------
def save_templates_to_local(templates, force=False, dry_run=False):
    """
    把工作流里的功能模板保存/合并到本机 function_templates.json。

    默认合并(安全):工作流里的覆盖本机同名的,本机独有的原样保留。
    force=True:直接用工作流的 templates 整体替换本机文档(保留 _说明 字段)。
    dry_run=True:只准备合并后的数据,**不写文件**,用于前端自选保存位置。

    返回 {ok, message, path, default_path, count, added, data}
    其中 data 是 dry_run=True 时返回的 JSON 字符串(可直接写进用户选的文件)。
    """
    path = template_db._find_db_path() or template_db._default_path()
    raw = _read_doc_file(path) or {}
    incoming = _flatten_for_template_db(templates or {})
    if not incoming:
        return {"ok": False, "error": "工作流里没有功能模板可导出"}

    # 保留 _说明 字段
    notes = {k: v for k, v in raw.items() if str(k).startswith("_")}

    if "templates" in raw and isinstance(raw.get("templates"), dict):
        # 包装结构: {"templates": {...}, "_说明": ...}
        target = raw["templates"] if not force else {}
        merged = dict(target)
        merged.update(incoming)
        raw = dict(notes)
        raw["templates"] = merged
        new_target = merged
    else:
        # 平铺结构: {名字: 模板, "_说明": ...}
        target = {k: v for k, v in raw.items() if not str(k).startswith("_")}
        if force:
            new_target = dict(incoming)
        else:
            new_target = dict(target)
            new_target.update(incoming)
        raw = dict(notes)
        raw.update(new_target)

    added = len([k for k in incoming if k not in target])

    if dry_run:
        return {
            "ok": True,
            "default_path": path,
            "count": len(new_target),
            "added": added,
            "data": json.dumps(raw, ensure_ascii=False, indent=2),
            "message": f"已准备好 {len(new_target)} 个模板(新增 {added} 个),请选择保存位置",
        }

    _ensure_parent(path)
    _write_json_atomic(path, raw)
    template_db.reload_db()
    return {
        "ok": True,
        "path": path,
        "default_path": path,
        "count": len(new_target),
        "added": added,
        "data": None,
        "message": f"已保存到 {path}\n共 {len(new_target)} 个模板,新增 {added} 个",
    }
