# -*- coding: utf-8 -*-
"""hand_mp.py —— MediaPipe 手部关键点（只管「手指怎么弯」，不管「手在哪里」）

为什么单独成一个模块
--------------------
2026-11-03 实测：SAM 3D Body 的 21 点手部关键点**判不出逐指动作**。
判据 `seglen = |mcp→tip| / |mcp→pip|`（同一根手指自身两段长度比，与尺度、
旋转无关）：

    「比V」右手（中指伸、无名指蜷）
        现有 21 点：中指 1.82 / 无名指 2.05  → 判反
        MediaPipe： 中指 2.02 / 无名指 0.91  → 判对（差 1.11）

原因是蜷指时子模型的点会塌缩到掌心，指节结构没了。MediaPipe 在这个指标上
有 3 倍动态范围（world 指节内角 P5~P95：食指 99.6°~173.3°）。

分工（硬边界，不是建议）
------------------------
    MediaPipe  → 指节角、五指弯不弯          ← 本文件
    现有 21 点 → 腕点、掌长、掌宽、掌向、位置  ← 一律不动

⚠️ **MediaPipe 的腕点不得覆盖人体骨架腕点。** 实测两套腕点差（除掌长）
中位 0.17、P90 0.33；同一只手上这个差还会到 0.44（「辣妹V」右手 —— 而那只手
MediaPipe 判得最准）。所以这个差**不代表谁错**，只代表两个检测器各自的定位
噪声。腕点偏差只用来粗筛「是不是同一只手」，不能拿来判手指可不可信。

坐标
----
· `pts`   ：原图像素（调用方给的缩放已还原）
· `world` ：米，MediaPipe 的**局部手部坐标系**（手掌几何中心为原点）。
            只用来算指节角 —— 它是估计值，不是标定测量。
"""
from __future__ import annotations

import os

import numpy as np

from . import buchi_data

# 与 web/ui/hand_fit.mjs 的 HAND_PTS 同定义（OpenPose 21 点，不可改）
JOINTS = {
    "thumb":  (1, 2, 3, 4),    # CMC → MCP → IP → TIP
    "index":  (5, 6, 7, 8),    # MCP → PIP → DIP → TIP
    "middle": (9, 10, 11, 12),
    "ring":   (13, 14, 15, 16),
    "pinky":  (17, 18, 19, 20),
}
TIPS = (4, 8, 12, 16, 20)

# 掌部锚点：腕 + 四个掌指关节。配对用它们，比单看腕点稳得多
# （腕点是最容易被遮挡/定义差异影响的一个点）。
ANCHORS = (0, 5, 9, 13, 17)

# 配对粗筛：掌部锚点平均差 / 掌长 超过这个就当「MediaPipe 没检到这只手」。
# 实测同一只手这个量在 0.25 以内；把另一只手贴上来的样本都在 1.0 以上。
PAIR_MAX = 0.55

# 歧义判据：同一侧第二近的 MP 手代价若在最近者这个倍数以内，就认为分不清、拒绝配对。
AMBIG_RATIO = 1.25

_landmarker = None
_load_err = None


def model_path():
    return buchi_data.resolve("models", "hand_landmarker.task", legacy="models")


def available():
    """装了 mediapipe 且模型在 → True。缺任何一样都只是「这项能力不可用」，
    不能让整个识别流程失败（降级回只用现有 21 点，行为与 2026-11-02 一致）。"""
    global _load_err
    if _landmarker is not None:
        return True
    try:
        import mediapipe as mp                                  # noqa: F401,PLC0415
    except Exception as e:                                       # noqa: BLE001
        _load_err = "没装 mediapipe（%s）" % str(e)[:60]
        return False
    if not os.path.exists(model_path()):
        _load_err = "缺模型文件 %s" % model_path()
        return False
    return True


def status():
    """给前端/日志看的一句话。"""
    if available():
        return "ok"
    return _load_err or "不可用"


def _get():
    global _landmarker, _load_err
    if _landmarker is not None:
        return _landmarker
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    base = mp_python.BaseOptions(model_asset_path=model_path())
    opt = vision.HandLandmarkerOptions(
        base_options=base,
        num_hands=4,                 # 一张图最多两只手，留 4 是为了让去重逻辑有冗余
        min_hand_detection_confidence=0.3,
        min_hand_presence_confidence=0.3,
        running_mode=vision.RunningMode.IMAGE,
    )
    _landmarker = vision.HandLandmarker.create_from_options(opt)
    return _landmarker


def detect(img_bgr):
    """整图检测（不裁手部框 —— 实测整图喂进去就够，裁框反而容易丢手腕）。

    @returns [{pts:[[x,y]×21] 像素, world:[[x,y,z]×21] 米, handedness, score}]
             未装 mediapipe / 没检到 → []
    """
    if not available():
        return []
    import cv2
    import mediapipe as mp

    H, W = img_bgr.shape[:2]
    rgb = np.ascontiguousarray(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB))
    res = _get().detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))

    out = []
    for i, lms in enumerate(res.hand_landmarks or []):
        pts = [[float(lm.x * W), float(lm.y * H)] for lm in lms]
        wl = res.hand_world_landmarks[i] if res.hand_world_landmarks else []
        world = [[float(q.x), float(q.y), float(q.z)] for q in wl]
        lab, sc = "", 0.0
        if res.handedness and i < len(res.handedness) and res.handedness[i]:
            c = res.handedness[i][0]
            lab, sc = str(c.category_name), float(c.score)
        out.append({"pts": pts, "world": world, "handedness": lab, "score": sc})
    return _dedup(out)


def _dedup(mps):
    """同一只手会被检两遍（4 手模式下常见）。按腕点-掌长的相对距离去重，留 score 高的。"""
    keep = []
    for m in sorted(mps, key=lambda x: -x["score"]):
        p0 = m["pts"][0]
        palm = float(np.hypot(m["pts"][9][0] - p0[0], m["pts"][9][1] - p0[1])) or 1.0
        if all(np.hypot(p0[0] - k["pts"][0][0], p0[1] - k["pts"][0][1]) > 0.15 * palm
               for k in keep):
            keep.append(m)
    return keep


def _selfcheck(world):
    """MediaPipe 自己的几何自洽性 —— 门控要用它，不是用「和现有 21 点差多少」。

    为什么不用腕点差不做门控：实测反例就在库子里。「辣妹V」右手腕点差 0.436
    掌长（最差档），但那只手 MediaPipe 判得最准（中指 2.02 / 无名指 0.91，
    叠图人工核过）。反过来「双手合十」腕点差只有 0.045 却没什么手指信息。
    腕点差和手指质量**不相关**，拿它做门控会把最准的样本砍掉。

    @returns {palm_ratio, min_seg, ok}
    """
    if len(world) < 21:
        return {"palm_ratio": None, "min_seg": None, "ok": False}
    w = np.asarray(world, dtype=float)
    palm = float(np.linalg.norm(w[9] - w[0]))
    width = float(np.linalg.norm(w[5] - w[17]))
    segs = []
    for ch in JOINTS.values():
        for a, b in zip(ch[:-1], ch[1:]):
            segs.append(float(np.linalg.norm(w[b] - w[a])))
    min_seg = min(segs) if segs else None
    ratio = width / palm if palm > 1e-6 else None
    # 人手掌宽/掌长 ≈ 0.55~0.85（world 系是估计值，放宽到 0.35~1.20）
    ok = bool(palm > 1e-4 and ratio is not None and 0.35 <= ratio <= 1.20
              and min_seg is not None and min_seg > 0.002)
    return {"palm_ratio": None if ratio is None else round(ratio, 3),
            "min_seg": None if min_seg is None else round(min_seg, 4),
            "ok": ok}


def _angles(world):
    """每指 MCP / PIP / DIP 内角（度，180 = 伸直，越小越弯）。拇指只有 MCP / IP。

    这里只输出**原始角度**，不做归一化 —— 归一化要跟人偶骨骼的最大屈曲角对齐，
    放在前端（`hand_fit.mjs`）做，改了不用重启 ComfyUI。
    """
    w = np.asarray(world, dtype=float)
    out = {}
    for k, ch in JOINTS.items():
        idx = list(ch)
        if k == "thumb":
            out[k] = {"mcp": _inner(w, idx[0], idx[1], idx[2]),
                      "ip": _inner(w, idx[1], idx[2], idx[3])}
        else:
            out[k] = {"mcp": _inner(w, 0, idx[0], idx[1]),
                      "pip": _inner(w, idx[0], idx[1], idx[2]),
                      "dip": _inner(w, idx[1], idx[2], idx[3])}
    return out


def _inner(w, a, b, c):
    v1, v2 = w[a] - w[b], w[c] - w[b]
    n1, n2 = float(np.linalg.norm(v1)), float(np.linalg.norm(v2))
    if n1 < 1e-9 or n2 < 1e-9:
        return None
    cos = float(np.dot(v1, v2) / (n1 * n2))
    return round(float(np.degrees(np.arccos(max(-1.0, min(1.0, cos))))), 1)


def attach(item, mps, scale, used=None):
    """把 MediaPipe 结果配到契约里的 people[i] 上，写 `item["handsMP"]`。

    @param item  已含 `hands`（现有 2D 21 点，原图像素 + conf）的那个人
    @param mps   detect() 的返回值（坐标是**推理图**像素）
    @param scale 推理图 / 原图 的缩放（坐标要除回去，才能和 `hands` 同框比较）
    @param used  跨人物共享的「已分配」下标集合，多人时防止两只人物抢同一只手
    """
    hands = item.get("hands") or {}
    # 统一到原图像素 —— GPT 评审特别强调过：不能拿各自裁剪区的坐标比
    #
    # 配对代价**不用单看腕点**：腕点是最容易被遮挡/定义差异影响的一个点。
    # 实测「辣妹V」右手腕点差 0.54 掌长（按腕点判会被砍掉），但 5 个掌部锚点
    # （0/5/9/13/17）的平均差只有 0.2 上下 —— 那确实是同一只手。
    # 所以代价 = 掌部锚点平均距离 / 掌长；腕点差只作为诊断量输出。
    cand = []
    for side in ("l", "r"):
        h = hands.get(side)
        if not (h and len(h) == 21):
            continue
        cur = np.array([h[i][:2] for i in ANCHORS], dtype=float)
        palm = float(np.hypot(h[9][0] - h[0][0], h[9][1] - h[0][1]))
        if palm < 1e-6:
            continue
        for j, m in enumerate(mps):
            mp = np.array([m["pts"][i] for i in ANCHORS], dtype=float) / scale
            d = np.linalg.norm(mp - cur, axis=1) / palm          # 5 个锚点各自的差
            ew = float(d[0])
            # 腕点权重 0.5，四个掌指关节各 1.0 —— 腕点是最不稳的那个点（2026-11-03 实测
            # 腕点差中位 0.17 掌长，而同一只手的四个 MCP 只要 0.05~0.10）。
            cost = float((0.5 * d[0] + d[1:].sum()) / 4.5)
            cand.append((cost, side, j, palm, ew))
    cand.sort(key=lambda t: t[0])

    # 歧义检查：两只 MediaPipe 手到同一个现有手的代价如果很接近，说明模型分不清
    # 哪只是哪只 —— 这时候宁可拒绝配对，也不要瞎挑一个（GPT 评审要求）。
    best_of = {}
    for cost, side, j, _palm, _ew in cand:
        best_of.setdefault((side, j), cost)
    alt = {}
    for side in ("l", "r"):
        costs = sorted(c for (c, sd, _j, _p, _e) in cand if sd == side)
        alt[side] = costs

    used_mp = used if used is not None else set()
    used_side = set()
    out = {}
    for cost, side, j, palm, ew in cand:
        if side in used_side or j in used_mp or cost > PAIR_MAX:
            continue
        # 同一侧有另一只 MP 手的代价在 1.25 倍以内 → 歧义，不配
        cs = alt.get(side) or []
        if len(cs) > 1 and cs[1] <= max(cost, 1e-6) * AMBIG_RATIO:
            out.setdefault("_ambiguous", []).append(side)
            continue
        used_side.add(side)
        used_mp.add(j)
        m = mps[j]
        sc = _selfcheck(m["world"])
        out[side] = {
            "e_w": round(ew, 3),          # 腕点差（诊断用，不参与门控）
            "pair_cost": round(cost, 3),  # 掌部锚点差（真实配对依据）
            "handedness": m["handedness"],
            "score": round(m["score"], 3),
            # 坐标全部还原到原图像素
            "pts": [[round(q[0] / scale, 2), round(q[1] / scale, 2)] for q in m["pts"]],
            "world": [[round(c, 5) for c in q] for q in m["world"]],
            "angles": _angles(m["world"]) if len(m["world"]) == 21 else None,
            "palm_ratio": sc["palm_ratio"],
            "min_seg": sc["min_seg"],
            "ok": sc["ok"],
        }
    out.pop("_ambiguous", None)
    if out:
        item["handsMP"] = out
    return len(out)
