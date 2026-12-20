# -*- coding: utf-8 -*-
"""
workflow_parser.py
==================
把一张工作流拆成“它需要哪些模型”。

支持两种数据结构，且两者走不同的解析分支（D01/D02）：
  1. 界面工作流（带 nodes / links / definitions）：值在 node.widgets_values 里；
  2. API 提示词（{id: {class_type, inputs}}）：值在 inputs 里。
  另外递归进 definitions.subgraphs（D05），不做静默遗漏。

本模块只读不写：不修改传入的数据，也不落盘。
"""

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from typing import Any

from . import model_detector as md
from . import node_registry as nr

EMBEDDING_RE = re.compile(r"embedding:([^:()\[\]{}\s,]+)")


@dataclass
class ModelRef:
    node_id: str
    node_type: str
    widget: str
    index: int | None
    value: str
    category: str | None
    confidence: str
    reason: str
    title: str = ""
    scope: str = "root"          # root | subgraph:<id>
    api_format: bool = False
    appliable: bool = True       # 是否允许本插件自动改写（子图内部暂不改）
    node_mode: int | None = None  # 工作流里的 node.mode 原值
    active: bool | None = True    # True=参与执行 False=被忽略/绕过 None=无法判定

    def key(self) -> str:
        return f"{self.scope}:{self.node_id}:{self.widget}"

    def to_dict(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "node_type": self.node_type,
            "widget": self.widget,
            "index": self.index,
            "value": self.value,
            "category": self.category,
            "confidence": self.confidence,
            "reason": self.reason,
            "title": self.title,
            "scope": self.scope,
            "api_format": self.api_format,
            "appliable": self.appliable,
            "node_mode": self.node_mode,
            "active": self.active,
        }


@dataclass
class EmbeddingRef:
    node_id: str
    node_type: str
    value: str
    scope: str = "root"

    def to_dict(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "node_type": self.node_type,
            "value": self.value,
            "scope": self.scope,
        }


@dataclass
class ParsedWorkflow:
    ok: bool
    fmt: str = "unknown"          # ui | api | unknown
    fingerprint: str = ""
    nodes: list[dict[str, Any]] = field(default_factory=list)
    refs: list[ModelRef] = field(default_factory=list)
    embeddings: list[EmbeddingRef] = field(default_factory=list)
    unknown_nodes: list[dict[str, str]] = field(default_factory=list)
    subgraphs: list[str] = field(default_factory=list)
    error: str = ""
    name: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "format": self.fmt,
            "fingerprint": self.fingerprint,
            "node_count": len(self.nodes),
            "refs": [r.to_dict() for r in self.refs],
            "embeddings": [e.to_dict() for e in self.embeddings],
            "unknown_nodes": self.unknown_nodes,
            "subgraphs": self.subgraphs,
            "error": self.error,
            "name": self.name,
        }


def _fingerprint(payload: Any) -> str:
    try:
        canon = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    except Exception:  # noqa: BLE001
        canon = str(payload)
    return hashlib.sha256(canon.encode("utf-8", errors="replace")).hexdigest()[:32]


# 不少节点把“不使用 / 留空”做成一个正式条目（无、None、不使用…）。
# 这些不是模型引用：以前把它们当模型名送去匹配，会报成
# “索引里没有这个模型”的假缺失，用户点开只看到“原始值：无”。
_NONE_TOKENS = {
    "", "无", "無", "none", "null", "n/a", "na", "off",
    "不使用", "无需", "无须", "不加载", "空", "(none)", "（无）",
}


def _is_none_sentinel(value: str) -> bool:
    """是否是“没有选模型”的占位值（而不是一个模型名）。"""
    return (value or "").strip().lower() in _NONE_TOKENS


def _as_value(raw: Any) -> str | None:
    """widgets_values 里的一项可能是 str / [str] / dict，统一成 str。"""
    if raw is None:
        return None
    if isinstance(raw, str):
        return raw
    if isinstance(raw, (list, tuple)):
        if len(raw) == 1 and isinstance(raw[0], str):
            return raw[0]
        return None
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return None
    return None


def _node_display(nd: dict) -> str:
    return str(nd.get("title") or nd.get("type") or "")


def _extract_from_widgets(node_id: str, node_type: str, title: str,
                          widgets_values: Any, scope: str,
                          out_refs: list[ModelRef],
                          out_unknown: list[dict],
                          out_emb: list[EmbeddingRef],
                          mode: int | None = None,
                          active: bool | None = True) -> int:
    """界面格式节点。返回识别到的模型字段数。"""
    layout = nr.widget_layout(node_type)
    if not layout["known"]:
        out_unknown.append({
            "node_id": node_id, "node_type": node_type, "title": title,
            "reason": "当前 ComfyUI 没有注册这个节点类型（可能缺少自定义节点）",
        })
        return 0

    model_widgets = nr.detect_model_widgets(node_type)
    hits = 0
    for w in model_widgets:
        name = w["name"]
        idx = w["index"]
        raw = None
        if isinstance(widgets_values, dict):
            raw = widgets_values.get(name)
        elif isinstance(widgets_values, (list, tuple)) and idx is not None and idx < len(widgets_values):
            raw = widgets_values[idx]
        value = _as_value(raw)
        if not value:
            continue
        opts = w.get("options") or []
        # 占位值（无 / None / 不使用）永远不是模型引用。
        # 注意：不能靠 "value in opts" 放行——有些自定义节点（如 Minimax H3 分块）把
        # “无”当成 LoRA 下拉里的正式选项来表示“不加载”，一旦放行就会拿“无”去索引里
        # 找模型，报成“模型未找到”的假缺失。只有真的带模型后缀时才认。
        if _is_none_sentinel(value) and not md.is_model_like(value):
            continue
        # 取值合理性校验：下标一旦错位，可能读到提示词、开关之类的值。
        # 真正的“模型值不在清单里”（需要校准的那种）一定带模型后缀，
        # 所以“在候选清单里 或 看起来像模型文件”两条满足其一才认。
        if opts and value not in opts and not md.is_model_like(value):
            continue
        out_refs.append(ModelRef(
            node_id=node_id, node_type=node_type, widget=name, index=idx,
            value=value, category=w["category"], confidence=w["confidence"],
            reason=w["reason"], title=title, scope=scope,
            appliable=((scope == "root" or scope.startswith("subgraph:")) and active is True),
            node_mode=mode, active=active,
        ))
        hits += 1

    # embedding 引用（提示词里的 embedding:xxx）
    _collect_embeddings(node_id, node_type, widgets_values, scope, out_emb)
    return hits


def _extract_from_api(node_id: str, node_type: str, inputs: dict,
                      out_refs: list[ModelRef], out_unknown: list[dict],
                      out_emb: list[EmbeddingRef]) -> int:
    layout = nr.widget_layout(node_type)
    if not layout["known"]:
        out_unknown.append({
            "node_id": node_id, "node_type": node_type, "title": node_type,
            "reason": "当前 ComfyUI 没有注册这个节点类型（可能缺少自定义节点）",
        })
        return 0
    model_widgets = nr.detect_model_widgets(node_type)
    hits = 0
    for w in model_widgets:
        name = w["name"]
        raw = inputs.get(name)
        # API 格式里被连线的输入是 [node_id, slot]，跳过
        if isinstance(raw, list):
            continue
        value = _as_value(raw)
        if not value:
            continue
        # API 格式里同样会有“不使用”占位值，别当成模型名
        if _is_none_sentinel(value):
            continue
        out_refs.append(ModelRef(
            node_id=node_id, node_type=node_type, widget=name,
            index=w["index"], value=value, category=w["category"],
            confidence=w["confidence"], reason=w["reason"],
            title=node_type, scope="root", api_format=True, appliable=False,
        ))
        hits += 1
    for k, v in inputs.items():
        if isinstance(v, str):
            for m in EMBEDDING_RE.finditer(v):
                out_emb.append(EmbeddingRef(node_id, node_type, m.group(1)))
    return hits


def _collect_embeddings(node_id: str, node_type: str, widgets_values: Any,
                        scope: str, out: list[EmbeddingRef]) -> None:
    texts: list[str] = []
    if isinstance(widgets_values, str):
        texts.append(widgets_values)
    elif isinstance(widgets_values, (list, tuple)):
        texts.extend([x for x in widgets_values if isinstance(x, str) and len(x) > 8])
    elif isinstance(widgets_values, dict):
        texts.extend([v for v in widgets_values.values() if isinstance(v, str) and len(v) > 8])
    for t in texts:
        for m in EMBEDDING_RE.finditer(t):
            out.append(EmbeddingRef(node_id, node_type, m.group(1), scope))


def node_mode_state(nd: dict) -> tuple[int | None, bool | None]:
    """读出节点的执行状态。

    ComfyUI 前端 globalEnums 的实际定义（已在本机 1.59.15 核实）：
      ALWAYS=0 / ON_EVENT=1 / NEVER=2 / ON_TRIGGER=3 / BYPASS=4
    前端生成执行提示词时明确跳过 mode === NEVER 或 BYPASS 的节点
    （graphToPrompt 里 `if (e.isVirtualNode || e.mode === G.NEVER || e.mode === G.BYPASS) continue`），
    所以这些节点的模型根本不会被加载。

    返回 (mode 原值, 是否参与执行)：
      · 字段缺失 → 按 0 处理（老版本序列化不带 mode，语义就是启用）
      · 数值不认识 → (值, None)，交给上层标记待确认，不自动处理
    """
    raw = nd.get("mode", 0)
    try:
        mode = int(raw)
    except (TypeError, ValueError):
        return None, None
    if mode in (0, 1, 3):
        return mode, True
    if mode in (2, 4):
        return mode, False
    return mode, None


def _parse_ui(data: dict) -> ParsedWorkflow:
    refs: list[ModelRef] = []
    emb: list[EmbeddingRef] = []
    unknown: list[dict] = []
    nodes_meta: list[dict] = []
    subgraph_ids: list[str] = []

    def walk(node_list: Any, scope: str) -> None:
        if not isinstance(node_list, list):
            return
        for nd in node_list:
            if not isinstance(nd, dict):
                continue
            nid = str(nd.get("id"))
            ntype = str(nd.get("type") or "")
            title = _node_display(nd)
            nodes_meta.append({"id": nid, "type": ntype, "title": title, "scope": scope})
            mode, active = node_mode_state(nd)
            wv = nd.get("widgets_values")
            if wv is not None:
                _extract_from_widgets(nid, ntype, title, wv, scope, refs, unknown, emb,
                                     mode=mode, active=active)
            elif ntype and not nr.node_known(ntype) and not _looks_like_subgraph_ref(ntype):
                unknown.append({
                    "node_id": nid, "node_type": ntype, "title": title,
                    "reason": "节点没有控件数据，且未在 ComfyUI 注册",
                })
            # 新版前端把部分节点参数放在 inputs 里（控件转为输入）
            inputs = nd.get("inputs")
            if isinstance(inputs, list):
                model_names = {w["name"] for w in nr.detect_model_widgets(ntype)}
                for i in inputs:
                    if not isinstance(i, dict):
                        continue
                    # 前端 1.59.15 起 inputs[].widget 可能是 {name: "ckpt_name"} 这种对象，
                    # 直接拿去当集合键会抛 unhashable type: 'dict'（读磁盘工作流必炸）
                    raw_w = i.get("widget")
                    if isinstance(raw_w, dict):
                        raw_w = raw_w.get("name")
                    wname = raw_w if isinstance(raw_w, str) and raw_w else i.get("name")
                    if not isinstance(wname, str) or not wname:
                        continue
                    if wname in model_names and isinstance(i.get("value"), str):
                        if _is_none_sentinel(i["value"]):
                            continue
                        if not any(r.node_id == nid and r.widget == wname for r in refs):
                            refs.append(ModelRef(
                                node_id=nid, node_type=ntype, widget=str(wname), index=None,
                                value=i["value"], category=None, confidence="low",
                                reason="控件被转为输入", title=title, scope=scope,
                                appliable=False, node_mode=mode, active=active,
                            ))

    walk(data.get("nodes"), "root")

    defs = data.get("definitions")
    if isinstance(defs, dict):
        subs = defs.get("subgraphs")
        if isinstance(subs, list):
            for sg in subs:
                if not isinstance(sg, dict):
                    continue
                sg_id = str(sg.get("id") or sg.get("name") or "subgraph")
                subgraph_ids.append(sg_id)
                walk(sg.get("nodes"), f"subgraph:{sg_id}")
                inner = sg.get("definitions")
                if isinstance(inner, dict) and isinstance(inner.get("subgraphs"), list):
                    for inner_sg in inner["subgraphs"]:
                        if isinstance(inner_sg, dict):
                            subgraph_ids.append(str(inner_sg.get("id") or "subgraph"))
                            walk(inner_sg.get("nodes"),
                                 f"subgraph:{inner_sg.get('id') or 'subgraph'}")

    wf = ParsedWorkflow(
        ok=True, fmt="ui",
        fingerprint=_fingerprint({
            "fmt": "ui",
            "nodes": data.get("nodes"),
            "definitions": data.get("definitions"),
        }),
        nodes=nodes_meta, refs=refs, embeddings=_dedup_emb(emb),
        unknown_nodes=_dedup_unknown(unknown), subgraphs=subgraph_ids,
    )
    return wf


def _looks_like_subgraph_ref(ntype: str) -> bool:
    # 子图实例的 type 是 UUID 形态
    return bool(re.fullmatch(r"[0-9a-fA-F-]{20,}", ntype or ""))


def _parse_api(data: dict) -> ParsedWorkflow:
    refs: list[ModelRef] = []
    emb: list[EmbeddingRef] = []
    unknown: list[dict] = []
    nodes_meta: list[dict] = []
    for nid, nd in data.items():
        if not isinstance(nd, dict):
            continue
        ctype = str(nd.get("class_type") or "")
        inputs = nd.get("inputs")
        if not isinstance(inputs, dict):
            continue
        nodes_meta.append({"id": str(nid), "type": ctype,
                           "title": str((nd.get("_meta") or {}).get("title") or ctype),
                           "scope": "root"})
        _extract_from_api(str(nid), ctype, inputs, refs, unknown, emb)
    wf = ParsedWorkflow(
        ok=True, fmt="api",
        fingerprint=_fingerprint({"fmt": "api", "nodes": data}),
        nodes=nodes_meta, refs=refs, embeddings=_dedup_emb(emb),
        unknown_nodes=_dedup_unknown(unknown),
    )
    return wf


def _dedup_emb(items: list[EmbeddingRef]) -> list[EmbeddingRef]:
    seen: set[tuple] = set()
    out = []
    for e in items:
        k = (e.scope, e.node_id, e.value)
        if k in seen:
            continue
        seen.add(k)
        out.append(e)
    return out


def _dedup_unknown(items: list[dict]) -> list[dict]:
    seen: set[tuple] = set()
    out = []
    for u in items:
        k = (u.get("node_id"), u.get("node_type"))
        if k in seen:
            continue
        seen.add(k)
        out.append(u)
    return out


def is_api_prompt(data: Any) -> bool:
    if not isinstance(data, dict) or not data:
        return False
    if "nodes" in data:
        return False
    vals = list(data.values())[:8]
    return all(
        isinstance(v, dict) and isinstance(v.get("class_type"), str) for v in vals
    )


def parse(workflow: Any, name: str = "") -> ParsedWorkflow:
    if isinstance(workflow, str):
        try:
            workflow = json.loads(workflow)
        except Exception as e:  # noqa: BLE001
            return ParsedWorkflow(ok=False, error=f"不是合法 JSON: {e}", name=name)
    if not isinstance(workflow, dict):
        return ParsedWorkflow(ok=False, error="工作流数据不是对象（D01）", name=name)

    # 兼容被包了一层的情况：{"workflow": {...}} / {"prompt": {...}}
    for wrap in ("workflow", "graph"):
        inner = workflow.get(wrap)
        if isinstance(inner, dict) and ("nodes" in inner or is_api_prompt(inner)):
            workflow = inner
            break

    if is_api_prompt(workflow):
        wf = _parse_api(workflow)
        wf.name = name
        return wf
    if isinstance(workflow.get("nodes"), list):
        wf = _parse_ui(workflow)
        wf.name = name
        return wf
    if isinstance(workflow.get("prompt"), dict) and is_api_prompt(workflow["prompt"]):
        wf = _parse_api(workflow["prompt"])
        wf.name = name
        return wf
    return ParsedWorkflow(
        ok=False, fmt="unknown",
        error="无法识别的工作流结构：既不是界面工作流（nodes）也不是 API 提示词（class_type）",
        name=name,
    )


def summarize_categories(parsed: ParsedWorkflow) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in parsed.refs:
        cat = r.category or "(未知)"
        out[cat] = out.get(cat, 0) + 1
    return out


def referenced_category_roots(parsed: ParsedWorkflow) -> set[str]:
    roots: set[str] = set()
    for r in parsed.refs:
        if not r.category:
            continue
        for p in md.get_roots(r.category):
            roots.add(p)
    return roots
