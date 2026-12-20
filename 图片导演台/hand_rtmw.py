# -*- coding: utf-8 -*-
"""hand_rtmw.py —— RTMW-X 手部关键点（**图像证据源**，与 SAM3D 解算结果互证）

为什么需要它
------------
2026-11-04 E0 审计实测（226 例同尺度归一化后）：

    SAM 3D Body 自带 21 点  齐备率 97% / 98%，但**是解算出来的，不是看到的**
                            与 RTMW-X 掌心差：中位 0.25 掌长、P90 0.70 掌长
                            → 中位尚可，尾部就是产品里「手放错位置」的来源

    MediaPipe               覆盖率仅 55% / 62%，近一半手detect不到

    RTMW-X                  覆盖率 94% / 96%，与 MediaPipe 都检到时
                            span 相对差中位 4.0%、腕点差中位 4.1~4.7px
                            → 一致性好、覆盖率高，且本地已有权重

所以分工：
    SAM3D  → 提供 3D（j3dHands），负责深度
    RTMW-X → 提供**真实检测到的 2D 位置**，负责「手到底在哪」
    MediaPipe → 保留作第三份旁证与歧义检测器（hand_mp.py，不动）

本文件只做「检测 + 配对 + 可信度报告」，不覆盖 `hands`，不改任何现有字段，
只往上加 `handsRT` / `handArb`。模型缺失或推理失败 → 返回空，链路行为
与 2026-11-03 完全一致。

坐标
----
· `pts`   ：原图像素（内部已按 scale 还原），与 `hands` 同框
· `score` ：RTMW 每点置信度（0~1）
· 左右手：RTMW 输出 COCO-WholeBody 语义（91:112 = left_hand，112:133 = right_hand），
          但**照片可能是镜像/自拍**，所以不做假设，一律用掌心距离与 SAM3D 交叉验证，
          发生互换时如实记 `flip=True` 并降低置信度。
"""
from __future__ import annotations

import os

import numpy as np

from . import buchi_data

# 与 hand_mp.py 保持同一套掌部锚点定义
ANCHORS = (0, 5, 9, 13, 17)

# RTMW COCO-WholeBody 133 点索引
IDX_LHAND = (91, 112)     # [91, 112)
IDX_RHAND = (112, 133)    # [112, 133)

# 覆盖率门限：单手里点数够，才算这只手可用。
#
# ⚠️ 分数尺度：rtmlib 的 RTMPose 返回的是 `get_simcc_maximum()` 的**峰值**，
# 不是概率、也没归一化（实测 450×595 图上成功案例 mean 8.2~9.15）。
# 2026-11-04 用 231 例实测分布定标：
#     可用手   mean 8.20 ~ 9.15
#     失败手   mean 1.15 ~ 4.73   （rtmw_x/out/roi_rescue.json、roi_ext.json）
# 取 5.5 作分界，两侧都留余量。这个值**不要按 0~1 概率去理解**。
HAND_MIN_SCORE = 5.5
HAND_MIN_PTS = 12

# 掌长 / 人体高度 的合理区间（人体工学：腕→中指MCP 约 8~9cm，身高 170cm → 约 0.05）
# 超出这个区间说明检到的「手」尺度不对（多半是检到别人的手或误检），降级处理。
PALM_R_MIN = 0.025
PALM_R_MAX = 0.095

# 与 SAM3D 掌心差 / 掌长 超过这个 → 认为两者在说不同的手（或至少位置冲突）
CONFLICT_RATIO = 0.50

_pose = None
_load_err = None
_loaded_dev = None


def model_path():
    return buchi_data.resolve("models", "rtmw-x_384x288.onnx", legacy="models")


def _device():
    # 默认 CPU：SAM3D 已占显存，RTMW 单图 CPU 约 0.1~0.3s，不值得为它冒 OOM 风险。
    return os.environ.get("BUCHI_RTMW_DEVICE", "cpu")


def available():
    """模型在 + 依赖在 → True。缺任何一样都只是「这项能力不可用」，不能让整条流程失败。"""
    global _load_err
    if _pose is not None:
        return True
    if not os.path.exists(model_path()):
        _load_err = "缺模型文件 %s" % model_path()
        return False
    try:
        import rtmlib  # noqa: F401,PLC0415
        import onnxruntime  # noqa: F401,PLC0415
    except Exception as e:  # noqa: BLE001
        _load_err = "缺依赖（%s）" % str(e)[:60]
        return False
    return True


def status():
    if available():
        return "ok"
    return _load_err or "不可用"


def _get():
    global _pose, _load_err, _loaded_dev
    if _pose is not None:
        return _pose
    try:
        from rtmlib import RTMPose  # noqa: PLC0415
    except Exception as e:  # noqa: BLE001
        _load_err = "rtmlib 导入失败（%s）" % str(e)[:60]
        return None
    dev = _device()
    try:
        _pose = RTMPose(onnx_model=model_path(), model_input_size=(288, 384),
                        backend="onnxruntime", device=dev)
        _loaded_dev = dev
    except Exception as e:  # noqa: BLE001
        _load_err = "RTMW 加载失败（%s）" % str(e)[:60]
        _pose = None
    return _pose


def detect(img_bgr, bboxes=None):
    """整图检测（内部按人框做 ROI 缩放，比裁图稳）。

    @param img_bgr  推理图（BGR）
    @param bboxes   [[x1,y1,x2,y2], ...]，与 img_bgr 同尺度；None/空 → 用整图
    @returns [[{l:{...}, r:{...}}, ...] 按人排序]   不可用/失败 → []
    """
    if not available():
        return []
    p = _get()
    if p is None:
        return []
    h, w = img_bgr.shape[:2]
    if bboxes is None or len(bboxes) == 0:
        bboxes = np.array([[0, 0, w - 1, h - 1]], dtype=float)
    else:
        bboxes = np.asarray(bboxes, dtype=float).reshape(-1, 4)
    try:
        kp, sc = p(img_bgr, bboxes)
    except Exception as e:  # noqa: BLE001
        global _load_err
        _load_err = "RTMW 推理失败（%s）" % str(e)[:60]
        return []
    kp = np.asarray(kp, dtype=float)
    sc = np.asarray(sc, dtype=float)
    if kp.ndim != 3 or kp.shape[1] < 133:
        return []
    out = []
    for i in range(kp.shape[0]):
        out.append({
            "l": _one_hand(kp[i], sc[i], IDX_LHAND),
            "r": _one_hand(kp[i], sc[i], IDX_RHAND),
        })
    return out


def _one_hand(kp, sc, span):
    a, b = span
    pts = kp[a:b]
    s = sc[a:b]
    keep = s >= HAND_MIN_SCORE
    n_ok = int(keep.sum())
    ok = bool(n_ok >= HAND_MIN_PTS and float(s.mean()) >= HAND_MIN_SCORE)
    palm = 0.0
    if ok:
        palm = float(np.linalg.norm(pts[9] - pts[0]))
    return {
        "pts": [[round(float(q[0]), 2), round(float(q[1]), 2)] for q in pts],
        "score": [round(float(v), 3) for v in s],
        "n_ok": n_ok,
        "mean": round(float(s.mean()), 3),
        "palm": round(palm, 2),
        "ok": ok,
    }


def _palm_anchor(pts21):
    """5 个掌部锚点的坐标数组（与 hand_mp 同口径）。"""
    return np.array([[pts21[i][0], pts21[i][1]] for i in ANCHORS], dtype=float)


def _palm_len(pts21):
    return float(np.linalg.norm(np.array(pts21[9][:2]) - np.array(pts21[0][:2])))


def _other(side):
    return "r" if side == "l" else "l"


def attach(item, rt, scale):
    """把 RTMW 结果配到 `item` 上，写 `handsRT` 与 `handArb`。**不碰任何现有字段。**

    @param item 已含 `hands`（SAM3D 的 2D 21 点）的那个人
    @param rt   detect() 返回的该人的 {"l":…, "r":…}（坐标是推理图像素）
    @param scale 推理图 / 原图 缩放
    @returns 写入了多少只手（0/1/2）
    """
    # 还原到原图像素
    for side in ("l", "r"):
        h = rt.get(side)
        if not h:
            continue
        h["pts"] = [[round(q[0] / scale, 2), round(q[1] / scale, 2)] for q in h["pts"]]
        h["palm"] = round(h.get("palm", 0.0) / scale, 2)

    hands = item.get("hands") or {}
    arb = {s: {"state": "no_image_evidence", "side_used": None, "flip": False,
               "ratio": None, "conflict": False, "palm_bad": False} for s in ("l", "r")}
    out = {}

    # 人体高度（原图像素），用来校验检到的「手」尺度是否合理。
    # 用 body 可见点的 y 跨度 —— 粗略但够用，**只做旁证不做硬门控**
    # （特写镜头下手离镜头近、palm 偏大是正常的，不能因此判死）。
    bh = 0.0
    body = item.get("body") or []
    ys = [p[1] for p in body if p and len(p) > 2 and p[2] > 0.05]
    if len(ys) >= 2:
        bh = float(max(ys) - min(ys))

    # ---- 第一步：算 (SAM3D 侧, RTMW 侧) 的配对代价矩阵 ----
    cost = {}
    for ss in ("l", "r"):
        sam = hands.get(ss)
        if not (sam and len(sam) == 21):
            continue
        sam_pl = _palm_len(sam)
        if sam_pl < 1e-6:
            continue
        sam_a = _palm_anchor(sam)
        for rs in ("l", "r"):
            h = rt.get(rs)
            if not (h and h["ok"]):
                continue
            ra = _palm_anchor(h["pts"])
            cost[(ss, rs)] = float(np.linalg.norm(ra - sam_a, axis=1).mean()) / sam_pl

    rt_ok = {s: bool((rt.get(s) or {}).get("ok")) for s in ("l", "r")}

    # ---- 第二步：同侧优先，逐侧分配 ----
    # 一只 RTMW 手只能被一个 SAM3D 手用掉（2026-11-04 实测漏掉这条会让
    # 「单肩下沉」这种只检到一只手的情况，把那只右手同时配给左右两侧）。
    used_rt = set()
    assign = {}
    for ss in ("l", "r"):
        k = (ss, ss)
        if k in cost:
            assign[ss] = (ss, cost[k])
            used_rt.add(ss)

    # ---- 第三步：镜像翻转 —— 严格条件，宁可不翻 ----
    # 只有同时满足才翻：① 两只 RTMW 手都检到（说明是整幅镜像，不是只手遮挡）
    # ② 同侧都没配上或都超阈值 ③ 对侧代价都在阈值内
    flip_pair = (rt_ok["l"] and rt_ok["r"]
                 and all((s, s) not in cost or cost[(s, s)] > CONFLICT_RATIO for s in ("l", "r"))
                 and all((s, _other(s)) in cost and cost[(s, _other(s))] <= CONFLICT_RATIO
                         for s in ("l", "r")))
    if flip_pair:
        assign = {s: (_other(s), cost[(s, _other(s))]) for s in ("l", "r")}
        used_rt = {"l", "r"}

    # ---- 第四步：落结果 ----
    for side in ("l", "r"):
        sam = hands.get(side)
        res = arb[side]

        if not (sam and len(sam) == 21):
            # SAM3D 这只手没有 → 只能直接采信同侧 RTMW（不跨侧）
            if rt_ok[side]:
                res.update(state="rtmw_only", side_used=side)
                out[side] = rt[side]
            else:
                res["state"] = "unknown"
            continue

        if side not in assign:
            # 没有可用的 RTMW 手 → 保持 SAM3D，如实标注无图像证据
            res["state"] = "no_image_evidence" if not any(rt_ok.values()) else "rt_side_missing"
            continue

        used, d = assign[side]
        # 尺度旁证：掌长偏**小**说明点塌缩了（检出但结构没了）→ 否决；
        # 掌长偏大只是特写/近景（手离镜头近），不能否决，只降置信。
        tiny = False
        if bh > 1 and rt[used].get("palm", 0) > 0:
            pr = rt[used]["palm"] / bh
            if pr > PALM_R_MAX:
                res["palm_bad"] = True
            elif pr < PALM_R_MIN:
                res["palm_bad"] = True
                tiny = True
        res.update(side_used=used, flip=(used != side), ratio=round(d, 3))
        if d <= CONFLICT_RATIO and not tiny:
            res["state"] = "agree"
        else:
            res["state"] = "conflict"
            res["conflict"] = True
        out[side] = rt[used]

    # 只为「可用」的手写字段，保持结构干净
    clean = {s: v for s, v in out.items() if v}
    if clean:
        item["handsRT"] = clean
        item["handArb"] = arb
    elif arb:
        item["handArb"] = arb
    return len(clean)


def summary():
    """给日志/前端看的一句话。"""
    if not available():
        return "RTMW 不可用：%s" % status()
    return "RTMW ok (device=%s)" % (_loaded_dev or _device())
