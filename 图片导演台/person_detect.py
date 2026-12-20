# -*- coding: utf-8 -*-
"""
person_detect.py —— 「这张图里有几个人、各在哪」的人体框检测
================================================================

干什么
------
给 `sam3d_backend.py` 提供人体框（bounding box）。**只做检测，不做姿态。**

为什么单独一个文件
------------------
SAM 3D Body 有个硬特性（核心 `SAM3DBody_Predict` 源码可查）：
**不给 bbox 时它把整个画幅当成一个人**，多个人挤在一张图里就会糊成一个。
所以"找出每个人在哪"这一步绕不过去，必须有个检测器。

为什么用 yolox 而不是 DWPose
----------------------------
DWPose 是**两段式**：YOLOX 负责找人，`dw-ll_ucoco_384` 负责解关键点。
这次改造把后半段（DWPose 姿态模型）整个删掉换成 SAM 3D Body，
但前半段 YOLOX 跟 DWPose 没有关系 —— 它是通用的 COCO 人体检测器，
本机早就有（`models/yolox_l.onnx`，207MB），纯 CPU 跑，一张 100ms 级。
所以留着它，不新增任何下载。

模型位置
--------
`<插件>/models/yolox_l.onnx`。找不到就抛 `PersonDetectError`，消息里写明找过哪些目录。

⚠️ 以下三个坑是实测踩出来的，**照抄别改**
----------------------------------------
1. **yolox 的输出是「未解码」的原始头输出** —— 不是像素坐标，是「格子相对偏移 + log 尺度」：
       cx = (tx + gx) * stride      cy = (ty + gy) * stride
       w  = exp(tw) * stride        h  = exp(th) * stride
   格子顺序 `[stride8 80×80] + [stride16 40×40] + [stride32 20×20] = 8400`，行主序。
   直接当像素用会得到一堆 5×9 的小框（实测踩过）。
   旁证：同一个物体相邻格子的 tx 会互补（gx=6,tx=0.80 与 gx=7,tx=-0.19 解出同一个中心）。

2. **归一化用 mmcv 的 BGR 均值方差，全程不要转 RGB** —— mmpose 是 BGR 训练/推理的：
       mean = [123.675, 116.28, 103.53]   std = [58.395, 57.12, 57.375]
   （顺序就是 BGR）转成 RGB 再减，颜色通道错位，框会系统性偏移。

3. **卡通 / 插画检不到人是正常的** —— yolox 只在 COCO 真人照片上训过。
   这时返回空列表，上层应当退回「整幅画当一个人」让 SAM3D 自己去试。
"""

from __future__ import annotations

import os
import threading

import numpy as np
from PIL import Image

from . import buchi_data

try:
    import cv2
except Exception:                                    # noqa: BLE001
    cv2 = None

try:
    import onnxruntime as ort
except Exception:                                    # noqa: BLE001
    ort = None


# ═══════════════ 0. 常量 ═══════════════

DET_SIZE = 640
DET_STRIDES = (8, 16, 32)
DET_NAME = "yolox_l.onnx"

#: mmcv/mmpose 归一化常数，**BGR 顺序**，别转 RGB（见文件头坑 2）。
MEAN = np.array([123.675, 116.28, 103.53], dtype=np.float32)
STD = np.array([58.395, 57.12, 57.375], dtype=np.float32)

SCORE_THR = 0.30
NMS_THR = 0.45
TOPK = 8
#: 太小的框没意义（像素）。
MIN_BOX = 8


class PersonDetectError(RuntimeError):
    """检测不可用 / 检测失败。消息是给界面直接显示的中文。"""


# ═══════════════ 1. 模型定位 ═══════════════

def _candidate_dirs():
    """按优先级列出可能放模型的目录。只用本机已有文件，不联网下载。"""
    here = os.path.dirname(os.path.abspath(__file__))
    out = [
        os.path.join(buchi_data.data_dir(), "models"),                  # 用户数据目录（现行）
        os.path.join(here, "models"),                                   # 插件自带（迁移前的老位置）
        os.path.join(os.path.dirname(here), "ComfyUI-Pose-Station-Buchi", "models"),   # 旧插件（仅兼容）
    ]
    try:
        import folder_paths                                             # noqa: PLC0415
        base = getattr(folder_paths, "models_dir", None)
        if base:
            out.append(os.path.join(base, "dwpose"))
    except Exception:                                                   # noqa: BLE001
        pass
    out.append(os.path.join(here, "..", "..", "models", "dwpose"))
    return [os.path.normpath(p) for p in out]


def find_model():
    """→ 检测模型路径；找不到就抛 PersonDetectError（消息里带上找过哪些目录）。"""
    tried = []
    for d in _candidate_dirs():
        p = os.path.join(d, DET_NAME)
        tried.append(d)
        if os.path.isfile(p):
            return p
    raise PersonDetectError(
        "没找到人体框检测模型 %s（约 207MB）。\n"
        "放进以下任意一个目录即可（建议用用户数据目录，卸载代码不丢）：\n%s\n"
        "获取方式见 README「模型要求与安装」：沿用现有 ComfyUI / 姿态插件里的同名文件，"
        "工具箱不自动下载、不打包模型。\n自检：GET /buchi_director/status"
        % (DET_NAME, "\n".join("  · " + t for t in tried))
    )


# ═══════════════ 2. 会话（懒加载 + 加锁） ═══════════════

_lock = threading.Lock()
_det = None
_status_cache = None


def _build_grid():
    """检测头的格子先算好，热路径里不再重复构造。"""
    gx, gy, st = [], [], []
    for s in DET_STRIDES:
        n = DET_SIZE // s
        yy, xx = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        gx.append(xx.reshape(-1))
        gy.append(yy.reshape(-1))
        st.append(np.full(n * n, s, dtype=np.float32))
    return (np.concatenate(gx).astype(np.float32),
            np.concatenate(gy).astype(np.float32),
            np.concatenate(st))


_GX, _GY, _GS = _build_grid()


def _ensure():
    """确保模型加载好。全局只加载一次，之后常驻内存。"""
    global _det
    if _det is not None:
        return
    if ort is None:
        raise PersonDetectError("这个 Python 环境里没有 onnxruntime，用不了人体框检测。"
                                "在 ComfyUI 的 Python 里执行：python -m pip install onnxruntime")
    path = find_model()
    with _lock:
        if _det is None:
            so = ort.SessionOptions()
            so.log_severity_level = 3                        # 静音 onnxruntime 的 INFO
            so.intra_op_num_threads = 0
            try:
                _det = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
            except Exception as e:                           # noqa: BLE001
                raise PersonDetectError("加载人体框检测模型失败（%s）：%s"
                                        % (os.path.basename(path), e))


def status():
    """给界面看的可用性探针。不加载模型（那要几秒），只检查文件在不在。"""
    global _status_cache
    if _status_cache is not None:
        return _status_cache
    if ort is None:
        _status_cache = {"ok": False, "reason": "没装 onnxruntime"}
        return _status_cache
    try:
        p = find_model()
        _status_cache = {"ok": True, "det": p, "det_mb": round(os.path.getsize(p) / 1048576, 1)}
    except PersonDetectError as e:
        _status_cache = {"ok": False, "reason": str(e)}
    return _status_cache


# ═══════════════ 3. 图像小工具（cv2 有则用，没有就用 PIL） ═══════════════

def resize(img_bgr, w, h):
    w, h = max(1, int(w)), max(1, int(h))
    if cv2 is not None:
        return cv2.resize(img_bgr, (w, h), interpolation=cv2.INTER_LINEAR)
    return np.array(Image.fromarray(img_bgr).resize((w, h), Image.BILINEAR))


def load_bgr(data):
    """bytes / 路径 / PIL / ndarray → BGR uint8 ndarray（H,W,3）。"""
    if isinstance(data, np.ndarray):
        img = data
    elif isinstance(data, Image.Image):
        img = np.array(data.convert("RGB"))[:, :, ::-1]
    elif isinstance(data, (bytes, bytearray)):
        import io
        img = np.array(Image.open(io.BytesIO(bytes(data))).convert("RGB"))[:, :, ::-1]
    else:
        img = np.array(Image.open(data).convert("RGB"))[:, :, ::-1]

    if img.ndim == 2:
        img = np.stack([img] * 3, axis=2)
    if img.shape[2] == 4:
        img = img[:, :, :3]
    if img.dtype != np.uint8:
        img = np.clip(img, 0, 255).astype(np.uint8)
    return np.ascontiguousarray(img)


# ═══════════════ 4. 检测 ═══════════════

def _letterbox(img_bgr, size=DET_SIZE, pad=114.0):
    """等比缩到 size×size 之内、贴左上角、余下填灰。

    与「先补成正方形再缩放」数学上等价（缩放系数都是 size/max(H,W)），
    所以框换算回原图尺度只要除以 ratio 即可。
    """
    h, w = img_bgr.shape[:2]
    ratio = min(size / h, size / w)
    nw, nh = max(1, int(round(w * ratio))), max(1, int(round(h * ratio)))
    canvas = np.full((size, size, 3), pad, dtype=np.float32)
    canvas[:nh, :nw] = resize(img_bgr, nw, nh).astype(np.float32)
    return canvas.transpose(2, 0, 1)[None, ...], ratio


def _decode_boxes(out):
    """(8400, 85) 原始头输出 → (8400, 4) 的 cx,cy,w,h（640 输入尺度）。见文件头坑 1。"""
    cx = (out[:, 0] + _GX) * _GS
    cy = (out[:, 1] + _GY) * _GS
    bw = np.exp(np.clip(out[:, 2], -10.0, 10.0)) * _GS
    bh = np.exp(np.clip(out[:, 3], -10.0, 10.0)) * _GS
    return np.stack([cx, cy, bw, bh], axis=1).astype(np.float32)


def _nms(boxes, scores, thr=NMS_THR):
    """标准 NMS，boxes = cx,cy,w,h。纯 numpy（不引 torchvision）。"""
    order = scores.argsort()[::-1]
    keep = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        x1 = np.maximum(boxes[i, 0] - boxes[i, 2] / 2, boxes[rest, 0] - boxes[rest, 2] / 2)
        y1 = np.maximum(boxes[i, 1] - boxes[i, 3] / 2, boxes[rest, 1] - boxes[rest, 3] / 2)
        x2 = np.minimum(boxes[i, 0] + boxes[i, 2] / 2, boxes[rest, 0] + boxes[rest, 2] / 2)
        y2 = np.minimum(boxes[i, 1] + boxes[i, 3] / 2, boxes[rest, 1] + boxes[rest, 3] / 2)
        inter = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
        union = boxes[i, 2] * boxes[i, 3] + boxes[rest, 2] * boxes[rest, 3] - inter
        order = rest[inter / (union + 1e-9) <= thr]
    return keep


def detect(img_bgr):
    """→ [((cx, cy, w, h) 原图尺度, 分数)]，按分数降序，最多 TOPK 个。

    检不到人返回 `[]`（不是错误）。
    """
    _ensure()
    blob, ratio = _letterbox(img_bgr)
    out = _det.run(None, {_det.get_inputs()[0].name: blob})[0][0]
    score = out[:, 4] * out[:, 5]                    # obj ×「人」这一类
    m = score > SCORE_THR
    if not np.any(m):
        return []
    boxes = _decode_boxes(out)[m] / np.float32(ratio)      # 回到原图尺度
    sc = score[m]
    keep = _nms(boxes, sc)
    boxes, sc = boxes[keep], sc[keep]
    order = sc.argsort()[::-1][:TOPK]
    boxes, sc = boxes[order], sc[order]
    ok = (boxes[:, 2] > MIN_BOX) & (boxes[:, 3] > MIN_BOX)
    return [(boxes[i], float(sc[i])) for i in np.nonzero(ok)[0]]


def detect_xyxy(img_bgr):
    """→ [[x1, y1, x2, y2, score], …] 左上/右下像素坐标。给 SAM3D 的 bboxes 用。"""
    out = []
    for (cx, cy, bw, bh), sc in detect(img_bgr):
        out.append([float(cx - bw / 2), float(cy - bh / 2),
                    float(cx + bw / 2), float(cy + bh / 2), float(sc)])
    return out
