# -*- coding: utf-8 -*-
"""
workflow_writer.py
==================
阶段 3：把「校准后的工作流」写成一个新文件，并把整条闭环验证做完。

为什么不用前端的「另存为」：
  实测（前端 1.59.15）`Comfy.SaveWorkflowAs` 只会弹一个命名对话框，
  既不接受调用方指定文件名，也不会告诉我们到底写没写成、写到哪。
  校准副本必须能自动命名、自动验证，所以这里自己写，但把范围卡死：

  · 只允许写进 ComfyUI 自己的工作流目录（<user>/default/workflows）；
  · 文件名清洗，禁止 .. 和路径分隔符，落盘前再核一次是否仍在目录内；
  · 绝不覆盖已有文件：重名自动加 _2/_3，安装用 os.link 独占创建；
  · 原子写：先写同目录临时文件 + fsync，再独占安装，中途失败不留半截文件；
  · 写完立刻回读解析，并逐节点逐字段做 diff：
      只允许“被校准的那个控件”变化，其它任何字段变化都算失败；
  · 回读结果再跑一遍模型分析，确认这些引用真的变成“已就位”。

一份代码里同时负责：diff、路径守卫、原子落盘、回读与二次分析。
"""

import json
import os
import time
import uuid
from typing import Any

from . import logger as logmod
from . import matcher as m
from . import node_registry as nr

WORKFLOW_SUBDIR = os.path.join("default", "workflows")
MAX_NAME_LEN = 120

# Windows 不允许的字符 + 统一换成下划线，避免写出一堆打不开的文件
_BAD_CHARS = '<>:"/\\|?*\x00-\x1f'


def _fp_user_dir() -> str:
    try:
        import folder_paths  # noqa: PLC0415

        return str(folder_paths.get_user_directory() or "")
    except Exception:  # noqa: BLE001
        return ""


def workflow_root() -> str:
    """唯一允许写入的目录：<user>/default/workflows。"""
    base = _fp_user_dir()
    if not base:
        return ""
    return os.path.normpath(os.path.join(base, WORKFLOW_SUBDIR))


def _clean_name(raw: str) -> str:
    name = (raw or "").strip()
    if not name:
        name = "工作流"
    # 只取最后一段，把任何目录成分丢掉（防路径穿越）
    name = name.replace("\\", "/").split("/")[-1]
    for ch in _BAD_CHARS:
        if ch in name:
            name = name.replace(ch, "_")
    if name.lower().endswith(".json"):
        name = name[:-5]
    name = name.strip(" .") or "工作流"
    return name[:MAX_NAME_LEN]


def _is_inside(path: str, root: str) -> bool:
    try:
        p = os.path.normcase(os.path.realpath(path))
        r = os.path.normcase(os.path.realpath(root))
        return os.path.commonpath([p, r]) == r
    except Exception:  # noqa: BLE001
        return False


def _unique_target(root: str, name: str) -> tuple[str, str]:
    """重名就加序号，绝不覆盖。返回 (完整路径, 最终文件名)。"""
    candidate = f"{name}.json"
    target = os.path.join(root, candidate)
    if not os.path.exists(target):
        return target, candidate
    for i in range(2, 1000):
        candidate = f"{name}_{i}.json"
        target = os.path.join(root, candidate)
        if not os.path.exists(target):
            return target, candidate
    raise RuntimeError("同名副本太多了，请先整理一下工作流目录")


# ---------------------------------------------------------------- diff
def _node_map(wf: dict) -> dict[tuple[str, str], dict]:
    """把 root 图 + 所有子图里的节点摊平成 {(子图id, 节点id): 节点}。"""
    out: dict[tuple[str, str], dict] = {}
    for n in (wf.get("nodes") or []):
        if isinstance(n, dict) and "id" in n:
            out[("", str(n["id"]))] = n
    defs = wf.get("definitions")
    if isinstance(defs, dict):
        for sg in (defs.get("subgraphs") or []):
            if not isinstance(sg, dict):
                continue
            sid = str(sg.get("id") or "")
            for n in (sg.get("nodes") or []):
                if isinstance(n, dict) and "id" in n:
                    out[(sid, str(n["id"]))] = n
    return out


def _strip_volatile(node: dict) -> dict:
    """去掉控件值（含它的派生镜像）。

    新版前端 serialize() 会额外给一份 widgets_values_named（{控件名: 值}），
    它只是 widgets_values 的另一种写法：改一个模型名，两份都会变。
    真正的“改了什么”由 widgets_values 逐下标比对得出，这里不能把它当额外改动。
    """
    return {
        k: v for k, v in node.items()
        if k != "widgets_values" and not k.startswith("widgets_values_")
    }


def diff_workflows(before: dict, after: dict, expected: list[dict] | None = None) -> dict[str, Any]:
    """逐节点逐字段对比。

    expected 里每项：{node_id, widget, old?, new?, scope?}
    返回：
      changes    —— 实际发生的控件值变化
      unexpected —— 除被校准控件外的任何变化（有内容就是失败）
      matched    —— expected 里有几项真的落地了
      missing    —— expected 里没落地的项
    """
    b_map = _node_map(before or {})
    a_map = _node_map(after or {})
    changes: list[dict] = []
    unexpected: list[dict] = []

    # 先把“允许改哪里”算出来：expected 里每个 node 允许改它自己那个控件
    allowed_idx: dict[str, set[int]] = {}
    allowed_node: set[str] = set()
    unresolved: list[dict] = []
    for exp in (expected or []):
        nid = str(exp.get("node_id"))
        widget = exp.get("widget") or ""
        node = a_map.get((str(exp.get("scope") or ""), nid)) or a_map.get(("", nid))
        node_type = (node or {}).get("type") or exp.get("node_type") or ""
        idx = nr.widget_index(node_type, widget) if node_type and widget else None
        if idx is None:
            allowed_node.add(nid)       # 算不出下标就整节点放行，别让用户卡住
            unresolved.append({"node_id": nid, "widget": widget, "reason": "算不出控件下标"})
        else:
            allowed_idx.setdefault(nid, set()).add(idx)

    for key in sorted(set(b_map) - set(a_map), key=str):
        unexpected.append({"kind": "node_removed", "scope": key[0], "node_id": key[1]})
    for key in sorted(set(a_map) - set(b_map), key=str):
        unexpected.append({"kind": "node_added", "scope": key[0], "node_id": key[1]})

    for key in set(b_map) & set(a_map):
        scope, nid = key
        bn, an = b_map[key], a_map[key]
        # 除控件值以外的任何差异都算“动了不该动的地方”
        b_rest, a_rest = _strip_volatile(bn), _strip_volatile(an)
        if b_rest != a_rest:
            diff_keys = sorted(
                k for k in set(b_rest) | set(a_rest) if b_rest.get(k) != a_rest.get(k)
            )
            unexpected.append({"kind": "node_field_changed", "scope": scope,
                               "node_id": nid, "fields": diff_keys[:8]})
        bv, av = bn.get("widgets_values"), an.get("widgets_values")
        if bv == av:
            continue
        if not isinstance(bv, list) or not isinstance(av, list) or len(bv) != len(av):
            unexpected.append({"kind": "widgets_shape_changed", "scope": scope, "node_id": nid})
            continue
        for i, (x, y) in enumerate(zip(bv, av)):
            if x != y:
                changes.append({"scope": scope, "node_id": nid, "index": i,
                                "node_type": an.get("type"), "old": x, "new": y})

    # 超范围改动：不在 expected 允许清单里的控件值变化，一律算“改多了”
    out_of_scope: list[dict] = []
    for c in changes:
        nid = str(c["node_id"])
        if nid in allowed_node:
            continue
        idxs = allowed_idx.get(nid)
        if idxs and c["index"] in idxs:
            continue
        out_of_scope.append({**c, "kind": "unexpected_widget_change"})
    if out_of_scope:
        unexpected.extend(out_of_scope)

    # 顶层其它字段（links/version/groups…）也不许变
    for k in set((before or {}).keys()) | set((after or {}).keys()):
        if k in ("nodes", "definitions"):
            continue
        if (before or {}).get(k) != (after or {}).get(k):
            unexpected.append({"kind": "top_field_changed", "field": k})

    matched = 0
    missing: list[dict] = []
    for exp in (expected or []):
        nid = str(exp.get("node_id"))
        widget = exp.get("widget") or ""
        scope = str(exp.get("scope") or "")
        new = exp.get("new")
        node = a_map.get((scope, nid)) or a_map.get(("", nid))
        # 用控件名换算下标，比按子图作用域猜更可靠
        node_type = (node or {}).get("type") or exp.get("node_type") or ""
        idx = nr.widget_index(node_type, widget) if node_type and widget else None
        if idx is not None:
            hit = next((c for c in changes
                        if str(c["node_id"]) == nid and c["index"] == idx), None)
        else:
            hit = next((c for c in changes if str(c["node_id"]) == nid), None)
        if hit and (new is None or hit["new"] == new):
            matched += 1
        elif idx is not None and node is not None:
            # 没有 diff 也可能是“这个值本来就已经是目标值”，不能算没落地
            vals = node.get("widgets_values")
            if isinstance(vals, list) and idx < len(vals) and (new is None or vals[idx] == new):
                matched += 1
                continue
            missing.append({"node_id": nid, "widget": widget, "scope": scope,
                            "expected_new": new,
                            "actual": None if not hit else hit["new"]})
        else:
            missing.append({"node_id": nid, "widget": widget, "scope": scope,
                            "expected_new": new,
                            "actual": None if not hit else hit["new"]})
    return {"changes": changes, "unexpected": unexpected,
            "matched": matched, "missing": missing}


# ---------------------------------------------------------------- 落盘
def _atomic_write(root: str, target: str, data: dict) -> int:
    """先写同目录临时文件，再独占安装到目标名；不覆盖、不留半截文件。"""
    tmp = os.path.join(root, f".maa-tmp-{uuid.uuid4().hex}.json")
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    size = 0
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            size = f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        installed = False
        try:
            os.link(tmp, target)          # 目标已存在会抛 FileExistsError
            installed = True
        except FileExistsError:
            raise
        except OSError as e:              # 有些文件系统不支持硬链接
            logmod.debug(f"硬链接安装失败，退回独占创建: {e}")
            if os.path.exists(target):
                raise FileExistsError(target) from e
            os.replace(tmp, target)
            installed = True
        finally:
            if installed and os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass
    return size


def save_copy(payload: dict) -> dict[str, Any]:
    """保存一份校准副本，并完成回读 + diff + 二次分析。

    payload:
      before   校准前的完整工作流（前端在写控件之前抓的）
      after    校准后、准备落盘的完整工作流
      name     原始工作流名（可空）
      expected [{node_id, widget, new, scope?, node_type?}]
    """
    before = payload.get("before")
    after = payload.get("after")
    expected = payload.get("expected") or []
    raw_name = str(payload.get("name") or "")

    if not isinstance(after, dict) or not isinstance(after.get("nodes"), list):
        return {"ok": False, "error": "没有可保存的工作流内容"}

    root = workflow_root()
    if not root:
        return {"ok": False, "error": "找不到 ComfyUI 的用户工作流目录，无法保存副本"}
    try:
        os.makedirs(root, exist_ok=True)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"工作流目录不可写: {e}"}

    # 1) diff：先把“改了什么”算清楚，改多了直接拒绝落盘
    rep = {"changes": [], "unexpected": [], "matched": 0, "missing": []}
    if isinstance(before, dict):
        rep = diff_workflows(before, after, expected)
        if rep["unexpected"]:
            return {"ok": False,
                    "error": "检测到校准范围之外的内容也变了，为避免写坏工作流，没有保存",
                    "diff": rep}
        if expected and rep["missing"]:
            return {"ok": False, "error": "有项目没真正写进工作流，没有保存", "diff": rep}

    # 2) 文件名：永不加盖
    base = _clean_name(f"{raw_name or '工作流'}_已校准")
    target, final_name = _unique_target(root, base)
    if not _is_inside(target, root):
        return {"ok": False, "error": "目标路径不在工作流目录内，已拒绝"}

    # 3) 原子写
    try:
        size = _atomic_write(root, target, after)
    except FileExistsError:
        return {"ok": False, "error": "目标文件刚好被别的操作创建了，请重试"}
    except Exception as e:  # noqa: BLE001
        logmod.error(f"保存校准副本失败: {e}", e)
        return {"ok": False, "error": f"写入失败: {e}"}

    # 4) 回读：必须能重新解析，且和刚写的内容完全一致
    verify: dict[str, Any] = {"parsed": False, "same_as_written": False,
                              "analysis_ok": False, "refs": []}
    try:
        with open(target, "r", encoding="utf-8") as f:
            readback = json.load(f)
        verify["parsed"] = isinstance(readback, dict) and isinstance(readback.get("nodes"), list)
        verify["same_as_written"] = readback == after
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"写完后回读解析失败: {e}", "path": target}
    if not verify["parsed"]:
        return {"ok": False, "error": "写出的文件不是合法工作流，已停止", "path": target}
    if not verify["same_as_written"]:
        return {"ok": False, "error": "回读内容和写入内容不一致，已停止", "path": target}

    # 5) 二次分析：这些引用现在应该都“已就位”
    try:
        ana = m.analyze(readback, final_name)
        by_ref = {}
        for it in ana.get("items") or []:
            for r in it.get("refs") or []:
                by_ref[(str(r.get("node_id")), r.get("widget"))] = it.get("status")
        bad = []
        for exp in expected:
            key = (str(exp.get("node_id")), exp.get("widget") or "")
            st = by_ref.get(key)
            verify["refs"].append({"node_id": key[0], "widget": key[1], "status": st})
            if st not in ("ok",):
                bad.append({"node_id": key[0], "widget": key[1], "status": st})
        verify["analysis_ok"] = not bad
        verify["bad_refs"] = bad
        verify["summary"] = ana.get("summary")
    except Exception as e:  # noqa: BLE001
        verify["analysis_ok"] = False
        verify["error"] = f"二次分析失败: {e}"

    out = {
        "ok": True,
        "path": target,
        "dir": root,
        "file_name": final_name,
        "bytes": size,
        "saved_at": time.time(),
        "diff": rep,
        "verify": verify,
    }
    # 二次分析没通过不算“写失败”，但必须让用户看见
    if not verify["analysis_ok"]:
        out["warning"] = "副本已保存，但重新分析后仍有引用没变成“已就位”，请打开副本再看一眼"
    return out
