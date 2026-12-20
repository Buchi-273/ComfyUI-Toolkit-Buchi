# -*- coding: utf-8 -*-
"""
matcher.py
==========
把“工作流需要什么”和“本地有什么”对上，并给出处理建议。

匹配优先级（项目书 7.3）：
  1. 工作流取值本身可用（下拉框里就有）        → ok
  2. 历史已确认映射 / 用户别名                  → 直接沿用
  3. 文件名一致 + 类别一致 + 唯一               → 可自动校准
  4. 文件名一致但类别不符                       → 报类型不符，禁止自动
  5. 同名多个候选                               → 必须人工确认
  6. 相似名候选                                 → 只给选项，绝不自动采用
  7. 找不到                                     → 缺失清单

另外判断“能不能归位”：源文件是否真实存在、是否正在使用、目标是否冲突、
磁盘空间够不够、目标目录是否可写 —— 这些都放进计划里，执行前就能看到。
"""

import os
from dataclasses import dataclass, field
from typing import Any

from . import logger as logmod
from . import model_detector as md
from . import node_registry as nr
from . import scanner as sc
from . import workflow_parser as wp
from .config_manager import CONFIG, TIER_COMFY, TIER_CUSTOM
from .constants import (
    ACTIONABLE_STATUSES,
    CATEGORY_LABELS,
    NEEDS_HUMAN_STATUSES,
    STATUS_AMBIGUOUS,
    STATUS_CALIBRATE,
    STATUS_CALIBRATE_CONFIRM,
    STATUS_MISSING,
    STATUS_MODE_UNKNOWN,
    STATUS_OK,
    STATUS_RELOCATE,
    STATUS_RELOCATE_CONFIRM,
    STATUS_TYPE_MISMATCH,
    STATUS_UNCONFIRMED,
    STATUS_UNSUPPORTED,
)
from .indexer import INDEX


def _tier_ok(cov: dict | None, tier: str) -> bool:
    """这一层是否完整扫过。没扫完就不能据此说“找不到”。"""
    t = ((cov or {}).get("tiers") or {}).get(tier) or {}
    return bool(t.get("complete"))


def _cov_hint(cov: dict | None) -> str:
    reasons = list((cov or {}).get("reasons") or [])
    if not (cov or {}).get("known"):
        reasons = reasons or ["还没有完成过一次模型扫描"]
    if not reasons:
        reasons = ["有目录未能扫描完整"]
    return "扫描不完整：" + "；".join(reasons[:3]) + "。请到「设置」检查目录后重新扫描"



def label(category: str | None) -> str:
    if not category:
        return "未知类别"
    return CATEGORY_LABELS.get(category, category)


def _index_brief() -> dict[str, Any]:
    """索引现状摘要（界面用它决定是否露出「失联」入口）。读失败不影响分析。"""
    try:
        st = INDEX.stats()
        return {
            "total": int(st.get("total") or 0),
            "missing": int(st.get("missing") or 0),
            "lost_root": int(st.get("lost_root") or 0),
        }
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"读取索引摘要失败: {e}")
        return {"total": 0, "missing": 0, "lost_root": 0}


@dataclass
class Demand:
    category: str | None
    value: str
    refs: list[wp.ModelRef] = field(default_factory=list)

    @property
    def key(self) -> str:
        return f"{self.category or '?'}::{self.value}"


def _group_refs(refs: list[wp.ModelRef]) -> list[Demand]:
    buckets: dict[str, Demand] = {}
    for r in refs:
        k = f"{r.category or '?'}::{r.value}"
        if k not in buckets:
            buckets[k] = Demand(category=r.category, value=r.value)
        buckets[k].refs.append(r)
    return list(buckets.values())


def _cand_public(rec: dict, category: str | None, with_choice: bool = True) -> dict[str, Any]:
    cat = rec.get("category")
    choice = None
    if with_choice and category:
        choice = md.choice_for_path(category, rec["abs_path"])
    return {
        "abs_path": rec["abs_path"],
        "file_name": rec.get("file_name") or os.path.basename(rec["abs_path"]),
        "size": int(rec.get("size") or 0),
        "mtime": rec.get("mtime"),
        "category": cat,
        "category_label": label(cat),
        "choice": choice,
        "similarity": rec.get("similarity"),
        "status": rec.get("status") or "ok",
    }


def _relocate_plan_src(category: str, value: str) -> dict[str, Any]:
    """模型归位的目标位置：类别主目录 + 工作流里的相对路径（保持原值可用）。"""
    root = md.primary_root(category)
    if not root:
        return {"src": None, "dst": None, "error": f"类别 {category} 没有可用目录"}
    rel = value.replace("\\", "/").lstrip("/")
    parts = [p for p in rel.split("/") if p not in ("", ".", "..")]
    if not parts:
        return {"src": None, "dst": None, "error": "工作流取值不是有效相对路径"}
    dst = os.path.abspath(os.path.join(root, *parts))
    if not md._is_under(dst, root):
        return {"src": None, "dst": None, "error": "目标路径越界，拒绝归位"}
    return {"src": None, "dst": dst, "target_root": root, "error": None}


def check_relocate(src: str, dst: str, category: str) -> dict[str, Any]:
    """归位的可行性预检（不产生任何副作用）。

    同名冲突分三态（V2.0 阶段 2）：
      · SHA256 相同 → noop：目标已有同一份文件，不重复复制（不算冲突）
      · SHA256 不同 → conflict：禁止覆盖，交给用户决定
      · 还没算/算不出来 → conflict：不给“未校验”开绿灯
    """
    out: dict[str, Any] = {
        "src": src, "dst": dst, "ok": False, "blocked_reason": "",
        "conflict": None, "free_bytes": None, "need_bytes": None,
        "cross_device": True, "same_file": False, "noop": False,
    }
    if not os.path.isfile(src):
        out["blocked_reason"] = "源文件不存在"
        return out
    try:
        st = os.stat(src)
    except OSError as e:
        out["blocked_reason"] = f"无法读取源文件: {e}"
        return out
    out["need_bytes"] = int(st.st_size)
    out["cross_device"] = not md.same_device(src, os.path.dirname(dst) or dst)

    if os.path.exists(dst):
        if md.same_file(src, dst):
            out["same_file"] = True
            out["noop"] = True
            out["ok"] = True
            out["blocked_reason"] = "源与目标已是同一个文件，无需移动"
            return out
        try:
            dst_st = os.stat(dst)
        except OSError as e:
            out["blocked_reason"] = f"目标文件状态无法读取: {e}"
            return out
        src_size, dst_size = int(st.st_size), int(dst_st.st_size)
        conflict = {
            "dst_size": dst_size,
            "src_size": src_size,
            "same_size": dst_size == src_size,
            "same_content": False,
        }
        if not conflict["same_size"]:
            # 大小都不同 → 必然不是同一份内容，不用算哈希
            conflict["verdict"] = "different"
            out["conflict"] = conflict
            out["blocked_reason"] = (
                f"目标位置已有同名但大小不同的文件"
                f"（目标 {dst_size / 1048576:.1f} MB / 源 {src_size / 1048576:.1f} MB），不会覆盖"
            )
            return out
        if not CONFIG.get("compute_sha256_on_conflict", True):
            conflict["verdict"] = "unverified"
            out["conflict"] = conflict
            out["blocked_reason"] = "目标位置已有同名文件，且当前配置不校验哈希，不会覆盖"
            return out
        a = compute_sha256(src)
        b = compute_sha256(dst)
        conflict["src_sha256"] = a
        conflict["dst_sha256"] = b
        if a and b and a == b:
            conflict["same_content"] = True
            conflict["verdict"] = "same"
            out["noop"] = True
            out["ok"] = True
            out["blocked_reason"] = "目标位置已有内容完全相同的文件，无需重复复制"
            return out
        conflict["verdict"] = "different" if (a and b) else "unverified"
        out["conflict"] = conflict
        out["blocked_reason"] = (
            "目标位置已有同名但内容不同的文件（SHA256 不一致），不会覆盖，需你决定"
            if (a and b) else
            "目标位置已有同名文件，但哈希算不出来，无法确认是否同一份，不会覆盖"
        )
        return out

    parent = os.path.dirname(dst)
    probe = parent
    while probe and not os.path.isdir(probe):
        nxt = os.path.dirname(probe)
        if nxt == probe:
            break
        probe = nxt
    free = md.disk_free_bytes(probe) if probe else None
    out["free_bytes"] = free
    if free is not None:
        min_free = int(CONFIG.get("min_free_space_mb", 2048)) * 1024 * 1024
        if free < out["need_bytes"] + min_free:
            out["blocked_reason"] = (
                f"目标磁盘空间不足：需要 {(out['need_bytes'] or 0) / 1048576:.1f} MB + "
                f"安全余量 {min_free / 1048576:.0f} MB，剩余 {free / 1048576:.1f} MB"
            )
            return out
    if CONFIG.get("probe_write_lock_before_move", True):
        busy, why = md.is_file_busy(src)
        if busy:
            out["blocked_reason"] = why
            return out
    out["ok"] = True
    return out


def compute_sha256(path: str, chunk: int = 4 * 1024 * 1024) -> str | None:
    """按需计算文件哈希（大文件分块，绝不一次读进内存）。"""
    import hashlib

    try:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            while True:
                b = f.read(chunk)
                if not b:
                    break
                h.update(b)
        return h.hexdigest()
    except Exception as e:  # noqa: BLE001
        logmod.warn(f"计算 SHA256 失败 {path}: {e}")
        return None


def _candidates_for(category: str | None, value: str) -> list[dict]:
    """按文件名取全部候选，调用方再按“实际所在目录”分同类别 / 跨类别。

    不再先用 category 过滤 SQL：索引里存的类别会过期（插件装卸、多个类别名
    指向同一目录），先过滤会把正确的那条直接漏掉。

    另外要现场核一遍文件还在不在：用户把模型换了位置、但还没重新扫描时，
    索引里那条记录仍然标着 ok，直接拿来当候选会给出一个指向空路径的
    “可校准”——点了才失败，比不报更糟。
    """
    base = os.path.basename(value.replace("\\", "/"))
    hits = INDEX.find_by_name(base, category=None)
    alive: list[dict] = []
    for h in hits:
        p = h.get("abs_path") or ""
        if p and os.path.isfile(p):
            alive.append(h)
        else:
            logmod.debug(f"候选已不在原位置，跳过：{p}")
    return alive


def _stale_record(category: str | None, value: str) -> str | None:
    """索引里还有同名记录、但文件已不在本机 → 返回那条记录的原路径。

    只用来解释“为什么判缺失”，不参与判定：记录本身不会被删除。
    """
    base = os.path.basename(value.replace("\\", "/"))
    if not base:
        return None
    try:
        rows = INDEX.find_by_name(base, category=None, include_missing=True)
    except Exception as e:  # noqa: BLE001
        logmod.debug(f"查询失联记录失败: {e}")
        return None
    for r in rows:
        if (r.get("status") or "") in ("missing", "lost_root") and r.get("abs_path"):
            return r["abs_path"]
    return None


def _mapping_hint(category: str | None, value: str) -> dict | None:
    if not category:
        return None
    m = INDEX.get_mapping(category, value)
    if not m:
        return None
    p = m.get("local_abs_path")
    if p and os.path.isfile(p):
        return m
    return None


def _alias_hint(value: str) -> str | None:
    al = CONFIG.aliases
    p = al.get(value) or al.get(os.path.basename(value.replace("\\", "/")))
    if p and os.path.isfile(p):
        return p
    return None


def _mode_unknown_item(d: Demand) -> dict[str, Any]:
    """节点执行状态无法判定的依赖：列出来但标"待确认"，不参与自动处理。"""
    modes = sorted({r.node_mode for r in d.refs if r.node_mode is not None})
    return {
        "key": d.key,
        "category": d.category,
        "category_label": label(d.category),
        "value": d.value,
        "file_name": os.path.basename(d.value.replace("\\", "/")),
        "status": STATUS_MODE_UNKNOWN,
        "confidence": "low",
        "reason": (f"节点的执行状态无法识别（mode={modes or '未知'}），"
                   "既不确认启用也不确认忽略，不会自动修改或移动"),
        "candidates": [],
        "chosen": None,
        "relocate": None,
        "notes": ["请先在 ComfyUI 里确认该节点是启用还是被忽略，再重新导入工作流"],
        "appliable": False,
        "refs": [r.to_dict() for r in d.refs],
        "node_ids": [r.node_id for r in d.refs],
        "node_types": sorted({r.node_type for r in d.refs}),
        "titles": sorted({r.title for r in d.refs if r.title}),
    }


def analyze_demand(d: Demand, cov: dict | None = None) -> dict[str, Any]:
    """单个模型依赖的判定。

    cov 是最近一次扫描的覆盖情况：只用它决定“找不到”是 missing 还是 unconfirmed，
    已有命中（下拉框可用 / 同名候选 / 归位候选）仍然按证据判定。
    """
    category = d.category
    value = d.value
    base_choice = None
    options: list[str] = []
    if category:
        # 以磁盘现状为准：节点 INPUT_TYPES 里的下拉框只是“那一刻的快照”，
        # 用户换了模型位置之后它不会自己更新。以前优先用快照，会出现
        # “文件已经搬走、重新检测还说取值就在清单里”的假正常。
        options = md.filename_list(category)
        if not options:
            options = nr.widget_options(d.refs[0].node_type, d.refs[0].widget, fresh=True)
    if value in options:
        base_choice = value

    item: dict[str, Any] = {
        "key": d.key,
        "category": category,
        "category_label": label(category),
        "value": value,
        "file_name": os.path.basename(value.replace("\\", "/")),
        "status": STATUS_OK,
        "confidence": "high",
        "reason": "",
        "candidates": [],
        "chosen": None,
        "relocate": None,
        "notes": [],
        "appliable": all(r.appliable for r in d.refs),
        "refs": [r.to_dict() for r in d.refs],
        "node_ids": [r.node_id for r in d.refs],
        "node_types": sorted({r.node_type for r in d.refs}),
        "titles": sorted({r.title for r in d.refs if r.title}),
    }

    if base_choice:
        item["reason"] = "工作流取值就在当前下拉框清单里"
        item["chosen"] = {"choice": base_choice, "already_valid": True}
        return item

    if not category:
        # 类别未定：只能看本地有没有同名文件，然后靠位置反推类别
        hits = _candidates_for(None, value)
        if len(hits) == 1:
            cat2 = hits[0].get("category")
            if cat2:
                item["status"] = STATUS_CALIBRATE_CONFIRM
                item["confidence"] = "low"
                item["reason"] = "节点类别无法确定，按本地文件位置推断类别"
                item["chosen"] = {"abs_path": hits[0]["abs_path"],
                                  "choice": md.choice_for_path(cat2, hits[0]["abs_path"]),
                                  "inferred_category": cat2}
                item["candidates"] = [_cand_public(h, cat2) for h in hits]
                return item
        item["status"] = STATUS_UNSUPPORTED
        item["reason"] = "无法判断这个字段该读哪一类模型（节点未适配）"
        item["notes"].append("可在模型库里按文件名手动确认后，用「归位」或手动指定")
        return item

    # 1) 取值解析得到的实际路径存在，但清单里没有 → 刷新清单再看（B09）
    real = md.resolve_value_path(category, value)
    if real:
        md.refresh_category_cache([category])
        if value in md.filename_list(category):
            item["chosen"] = {"choice": value, "already_valid": True}
            item["reason"] = "刷新模型清单后该取值已可用"
            return item

    # 2) 历史映射 / 别名
    hint = _mapping_hint(category, value)
    hint_path = hint["local_abs_path"] if hint else _alias_hint(value)
    hint_source = "历史映射" if hint else ("别名" if hint_path else "")

    # 3) 同名候选
    hits = _candidates_for(category, value)
    # 按“文件实际所在目录”分类，而不是索引里可能过期的 category 字段：
    # 同一目录可能被多个类别名注册（如 text_encoders 与 clip_gguf），
    # 用字符串比较会把它们判成“类型不符”。
    same_cat = [h for h in hits if md.path_in_category(h["abs_path"], category)]
    other_cat = [h for h in hits if h not in same_cat]

    if not hits:
        # 索引里可能还留着这条记录（文件被删/移走、目录被停用）——说清楚，别让人以为是插件丢了数据
        dead = _stale_record(category, value)
        if dead:
            item["notes"].append(
                f"索引里还留着这条记录（{dead}），但文件已不在本机；记录不会自动删除，"
                "文件回来或目录恢复后重新检测即可恢复正常"
            )

    def _resolve_calibrate(rec: dict, confidence: str, reason: str) -> bool:
        choice = md.choice_for_path(category, rec["abs_path"])
        item["candidates"] = [_cand_public(h, category) for h in (same_cat or hits)[:8]]
        if choice:
            item["status"] = STATUS_CALIBRATE if confidence == "high" else STATUS_CALIBRATE_CONFIRM
            item["confidence"] = confidence
            item["reason"] = reason
            item["chosen"] = {"abs_path": rec["abs_path"], "choice": choice}
            return True
        return False

    if hint_path:
        if md.path_in_category(hint_path, category):
            rec = INDEX.get_model(hint_path) or {"abs_path": hint_path, "size": 0}
            if _resolve_calibrate(rec, "high", f"命中{hint_source}，直接沿用"):
                item["chosen"]["abs_path"] = hint_path
                return item

    if len(same_cat) == 1:
        rec = same_cat[0]
        if rec.get("status") == "in_progress":
            item["status"] = STATUS_CALIBRATE_CONFIRM
            item["reason"] = "找到同名文件，但它可能还没下载完成"
            item["candidates"] = [_cand_public(rec, category)]
            return item
        if _resolve_calibrate(rec, "high", "文件名一致、类别一致、候选唯一"):
            item["notes"].append("模型不移动，只改工作流里的选择值")
            return item
        # 文件在类别目录里，但换算不出清单条目（后缀不被接受等）
        item["status"] = STATUS_UNSUPPORTED
        item["reason"] = "找到了文件，但它不在该加载器的候选清单里（可能后缀不被支持）"
        item["candidates"] = [_cand_public(rec, category, with_choice=False)]
        return item

    if len(same_cat) > 1:
        item["status"] = STATUS_AMBIGUOUS
        item["reason"] = f"同类别下有 {len(same_cat)} 个同名文件，必须由你选择"
        item["candidates"] = [_cand_public(h, category) for h in same_cat[:10]]
        if hint_path:
            for c in item["candidates"]:
                if os.path.normcase(c["abs_path"]) == os.path.normcase(hint_path):
                    item["chosen"] = {"abs_path": c["abs_path"], "choice": c["choice"]}
                    item["reason"] += f"（{hint_source}指向其中一个，已预选）"
                    break
        return item

    # 4) 只有“未注册目录”里有同名文件 → 归位候选
    externals = [h for h in hits if not h.get("category")]
    if externals:
        item["candidates"] = [_cand_public(h, None) for h in externals[:8]]
        if not _tier_ok(cov, TIER_COMFY):
            # 第一层没扫完就断定“模型只在外部”是危险的：可能是扫描失败漏了它
            item["status"] = STATUS_UNCONFIRMED
            item["confidence"] = "low"
            item["reason"] = (
                f"外部目录找到 {len(externals)} 个同名文件，但 ComfyUI 模型目录这次没有扫描完整，"
                "不能确认它是否已经在第一层，暂不提供归位"
            )
            item["notes"].append(_cov_hint(cov))
            return item
        if len(externals) == 1:
            item["status"] = STATUS_RELOCATE
            item["confidence"] = "high"
            item["reason"] = "模型不在 ComfyUI 模型目录里，可以归位（工作流取值不用改）"
            item["chosen"] = {"abs_path": externals[0]["abs_path"]}
        else:
            item["status"] = STATUS_RELOCATE_CONFIRM
            item["reason"] = f"未注册目录里有 {len(externals)} 个同名文件，需要你选择从哪个归位"
        return item

    # 5) 只有别的类别里有同名文件 → 类型不符
    if other_cat:
        item["status"] = STATUS_TYPE_MISMATCH
        item["reason"] = "找到同名文件，但它在别的模型目录里（类型不符，不会自动使用）"
        item["candidates"] = [_cand_public(h, h.get("category")) for h in other_cat[:8]]
        return item

    # 5.5) 去用户标签（如【中文备注】/括号/★）后的归一化精准匹配（严格校验：同类别 + 同后缀）
    norm_hits = INDEX.find_normalized(os.path.basename(value.replace("\\", "/")), category=category)
    if norm_hits:
        valid_cands = []
        for h in norm_hits:
            ch = md.choice_for_path(category, h["abs_path"]) if category else None
            if ch:
                valid_cands.append((h, ch))
        if len(valid_cands) == 1:
            rec, ch = valid_cands[0]
            sz_mb = round(int(rec.get("size") or 0) / (1024 * 1024), 1)
            item["status"] = STATUS_CALIBRATE
            item["confidence"] = "high"
            item["reason"] = f"已忽略文件名中的中文/括号标签精准匹配（同类别同后缀，{sz_mb} MB）"
            item["candidates"] = [_cand_public(rec, category)]
            item["chosen"] = {"abs_path": rec["abs_path"], "choice": ch}
            return item
        if len(valid_cands) > 1:
            item["status"] = STATUS_AMBIGUOUS
            item["confidence"] = "medium"
            item["reason"] = f"忽略标签后找到 {len(valid_cands)} 个同类别同后缀候选，请手动确认"
            item["candidates"] = [_cand_public(h, category) for h, _ in valid_cands[:10]]
            return item

    # 6) 相似名候选（只给选项）
    sim = INDEX.find_fuzzy(os.path.basename(value.replace("\\", "/")), category=category,
                           threshold=float(CONFIG.get("similar_name_threshold", 0.86)),
                           limit=int(CONFIG.get("max_candidates", 8)))
    if sim:
        item["status"] = STATUS_AMBIGUOUS
        item["confidence"] = "low"
        item["reason"] = "没有同名文件，下面只是名字相近的候选（需要你确认）"
        item["candidates"] = [_cand_public(h, category) for h in sim]
        return item

    # 7) 两级目录都完整扫过还找不到 → 缺失；任一层没扫完 → 无法确认
    if _tier_ok(cov, TIER_COMFY) and _tier_ok(cov, TIER_CUSTOM):
        item["status"] = STATUS_MISSING
        item["reason"] = "两级目录都已完整扫描，索引里没有这个模型，也没有相近候选"
        if not INDEX.stats().get("total"):
            item["notes"].append("模型索引还是空的，先在弹窗里执行一次扫描")
        return item

    item["status"] = STATUS_UNCONFIRMED
    item["confidence"] = "low"
    item["reason"] = "扫描没有完整结束，无法确认这个模型是否真的缺失"
    item["notes"].append(_cov_hint(cov))
    return item


def analyze(workflow: Any, name: str = "") -> dict[str, Any]:
    parsed = wp.parse(workflow, name=name)
    if not parsed.ok:
        return {"ok": False, "error": parsed.error, "format": parsed.fmt}

    # 节点状态过滤：只在“真的会执行”的节点上做适配。
    # 依据（本机 ComfyUI 0.46 / 前端 1.59.15 实测）：node.mode 的
    # NEVER=2、BYPASS=4 在前端生成执行提示词时就被跳过，模型不会被加载；
    # ALWAYS=0、ON_EVENT=1、ON_TRIGGER=3 参与执行。
    active_refs = [r for r in parsed.refs if r.active is True]
    ignored_refs = [r for r in parsed.refs if r.active is False]
    unknown_refs = [r for r in parsed.refs if r.active is None]

    # 分析前把相关类别的清单刷新一次，避免拿到启动时的旧缓存
    cats = sorted({r.category for r in active_refs if r.category})
    if cats:
        md.refresh_category_cache(cats)

    demands = _group_refs(active_refs)
    cov = sc.coverage()
    items = [analyze_demand(d, cov) for d in demands]

    # 状态判定不出来的节点：只提示，绝不自动改、也不自动搬
    for d in _group_refs(unknown_refs):
        items.append(_mode_unknown_item(d))

    # embeddings 只做提示
    emb_items = []
    for e in parsed.embeddings:
        hits = INDEX.find_by_name(
            e.value if e.value.lower().endswith(tuple([".pt", ".safetensors", ".bin"]))
            else e.value + ".safetensors",
            category="embeddings",
        )
        emb_items.append({
            "value": e.value,
            "node_id": e.node_id,
            "node_type": e.node_type,
            "found": bool(hits),
            "candidates": [_cand_public(h, "embeddings") for h in hits[:5]],
        })

    counts = {STATUS_OK: 0}
    for it in items:
        counts[it["status"]] = counts.get(it["status"], 0) + 1

    actionable = sum(v for k, v in counts.items() if k in ACTIONABLE_STATUSES)
    human = sum(v for k, v in counts.items() if k in NEEDS_HUMAN_STATUSES)
    missing_emb = [e for e in emb_items if not e["found"]]

    ignored_files = {(r.category, r.value) for r in ignored_refs}
    active_files = {(r.category, r.value) for r in active_refs}
    report = {
        "ok": True,
        "name": name or parsed.name,
        "format": parsed.fmt,
        "fingerprint": parsed.fingerprint,
        "summary": {
            # total = 参与检测的“不同模型文件数”（界面上的“模型依赖”）
            "total": len(items),
            # refs = 引用这些模型的节点数（同一模型被多节点引用时大于 total）
            "refs": len(active_refs),
            "ignored": len(ignored_refs),
            "ignored_files": len(ignored_files),
            "ignored_only_files": len(ignored_files - active_files),
            "ignored_nodes": len({r.node_id for r in ignored_refs}),
            "mode_unknown": len(unknown_refs),
            "ok": counts.get(STATUS_OK, 0),
            "calibratable": counts.get(STATUS_CALIBRATE, 0) + counts.get(STATUS_CALIBRATE_CONFIRM, 0),
            "relocatable": counts.get(STATUS_RELOCATE, 0) + counts.get(STATUS_RELOCATE_CONFIRM, 0),
            "needs_confirm": counts.get(STATUS_AMBIGUOUS, 0) + counts.get(STATUS_CALIBRATE_CONFIRM, 0)
                              + counts.get(STATUS_RELOCATE_CONFIRM, 0),
            "missing": counts.get(STATUS_MISSING, 0),
            "unconfirmed": counts.get(STATUS_UNCONFIRMED, 0),
            "type_mismatch": counts.get(STATUS_TYPE_MISMATCH, 0),
            "unsupported": counts.get(STATUS_UNSUPPORTED, 0),
            "embedding_missing": len(missing_emb),
            "needs_action": bool(actionable or human or missing_emb),
            "actionable": actionable,
            "human": human,
        },
        "items": items,
        "embeddings": emb_items,
        "unknown_nodes": parsed.unknown_nodes,
        "subgraphs": parsed.subgraphs,
        "node_count": len(parsed.nodes),
        # 扫描完整性：界面据此显示“扫描不完整”提示，且不要把 unconfirmed 当缺失
        "scan": {
            "known": bool(cov.get("known")),
            "complete": bool(cov.get("complete")),
            "reasons": list(cov.get("reasons") or []),
            "finished_at": cov.get("finished_at"),
            "tiers": cov.get("tiers") or {},
        },
        # 索引现状（界面据此决定要不要露出「失联」入口；与工作流判定无关）
        "index": _index_brief(),
    }

    INDEX.record_adaptation(parsed.fingerprint, report["name"], "analyze", report["summary"])
    return report


def plan_relocation(items: list[dict[str, Any]]) -> dict[str, Any]:
    """把分析结果里的“归位”需求变成可执行的计划（预检全部做完再执行）。"""
    plans: list[dict[str, Any]] = []
    seen_dst: dict[str, str] = {}
    errors: list[dict] = []

    for it in items:
        if it.get("status") not in (STATUS_RELOCATE, STATUS_RELOCATE_CONFIRM):
            continue
        category = it.get("category")
        value = it.get("value") or ""
        chosen = it.get("chosen") or {}
        cands = it.get("candidates") or []
        src = chosen.get("abs_path")
        if not src and len(cands) == 1:
            src = cands[0]["abs_path"]
        if not category or not src:
            errors.append({"key": it.get("key"),
                           "reason": "缺少类别或源文件（有多个候选时必须先选一个）"})
            continue
        tgt = _relocate_plan_src(category, value)
        if tgt.get("error"):
            errors.append({"key": it.get("key"), "reason": tgt["error"]})
            continue
        dst = tgt["dst"]
        check = check_relocate(src, dst, category)
        norm_dst = os.path.normcase(dst)
        if norm_dst in seen_dst:
            errors.append({"key": it.get("key"),
                           "reason": f"与另一个需求的目标位置相同: {dst}"})
            continue
        seen_dst[norm_dst] = src
        plans.append({
            "key": it.get("key"),
            "category": category,
            "category_label": label(category),
            "workflow_value": value,
            "src": os.path.abspath(src),
            "dst": dst,
            "need_bytes": check["need_bytes"],
            "free_bytes": check["free_bytes"],
            "cross_device": check["cross_device"],
            "conflict": check["conflict"],
            "noop": bool(check.get("noop")),
            "conflict_verdict": (check.get("conflict") or {}).get("verdict") or "",
            "blocked_reason": check["blocked_reason"],
            "ready": check["ok"] and not check.get("noop"),
            "node_ids": it.get("node_ids") or [],
        })

    ready = [p for p in plans if p["ready"] and not p.get("conflict")]
    noop = [p for p in plans if p.get("noop")]
    return {
        "ok": True,
        "plans": plans,
        "errors": errors,
        "ready_count": len(ready),
        "noop_count": len(noop),
        "blocked_count": len(plans) - len(ready) - len(noop),
        "total_bytes": sum(int(p.get("need_bytes") or 0) for p in ready),
    }
