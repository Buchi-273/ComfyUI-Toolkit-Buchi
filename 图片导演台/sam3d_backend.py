# -*- coding: utf-8 -*-
"""
sam3d_backend.py —— 「照片 → 姿态骨架」识别后端（SAM 3D Body）
================================================================

干什么
------
把一张真人照片里每个人的 **18 个身体关键点 + 左右手各 21 点**（像素坐标，
直接能喂 `nodes.py::render_openpose()`）解出来；**另外附带真 3D 关节**，
让前端可以「3D 直驱」人偶，不必再从 2D 反推。

引擎是哪来的
------------
ComfyUI **0.42 起核心内置**（本机 0.43.0 实测可用）：
  `comfy_extras/nodes_sam3d_body.py` —— `SAM3DBody_Loader` / `SAM3DBody_Predict`
  `comfy_extras/sam3d_body/`        —— 光栅化、导出、OpenPose 打包
本文件**直接调用这两个类**，不复制模型加载逻辑（防版本漂移），
也不自己写 MHR70→OpenPose 的索引映射（用核心 `openpose_render_keypoints`）。

权重
----
`ComfyUI/models/detection/sam_3d_body_dinov3_bf16.safetensors`（2.83GB）
或 `…_int8_convrot.safetensors`（约 1.4GB，省显存）。
本文件**不下载、不打包**，找不到就报中文错误并告诉你放哪。

多人怎么办
----------
⚠️ 核心 `SAM3DBody_Predict` 的硬特性（源码可查）：
**不给 bbox / track 时，它把整个画幅当成一个人**。
所以多人必须由外部给框 —— 这里用 `person_detect.py`（yolox，纯 CPU，本机已有）。

坐标系转换（3D 直驱的地基，改之前先读这段）
------------------------------------------
SAM3D 的 `pred_keypoints_3d` 是 **相机系、Y 向下、单位米**（见
`openpose_render_keypoints` 的 docstring："camera frame (Y-down)"），
投影公式是 `screen = f * (X,Z) / Z + 画幅中心`，即 **+Z 指向屏幕里**。

人偶（`engine.mjs` 的 `BONES`）是 **Y 向上、+Z 朝镜头**、+X = 人偶自己的左边。
两者关系：`doll = (x, -y, -z)`。这是个纯旋转（det = +1，相当于绕 X 轴转 180°），
不是镜像 —— 所以左右手不会互换。**改动这个映射会让所有人偶左右反掉。**

`j3d` 输出时再减去「髋中点」，做成**根节点相对坐标**，前端解出来的就是纯关节角，
不含人物在画面里的平移。人物站哪儿是导演台自己的事。

⚠️ SAM3D **没有逐点置信度**（核心 `_pack_dwpose_134` 对有限值一律写 1.0）。
所以这里自己造一个：**出画超过 8% 画幅的点置 0**。
理由：出画的关节是模型"猜"的（它是生成式模型，永远会给你一个值），
画成骨架点会让人以为看到了实际观测。这条判据不如 DWPose 的真实置信度，
但比"全部当有效"诚实。
"""

from __future__ import annotations

import math
import os
import threading
import traceback

import numpy as np

from . import person_detect
from . import hand_mp
from . import hand_rtmw


# ═══════════════ 0. 常量 ═══════════════

#: 权重文件名，按优先级挑（bf16 精度最好，int8 省显存）。
MODEL_PREFER = (
    "sam_3d_body_dinov3_bf16.safetensors",
    "sam_3d_body_dinov3_int8_convrot.safetensors",
)

#: 照片超过这个边长就先缩一下再送模型，纯粹为了内存/速度。
#: SAM3D 内部本来就按固定分辨率推理，缩到 2400 不损失精度；
#: 关键点坐标会按同一个比例还原回原图。
MAX_SIDE = 2400

#: 一张图最多解几个人（多出来的丢，免得一张合影跑十分钟）。
MAX_PEOPLE = 4

#: 出画多少比例就判这个点无效（见文件头）。
OUT_MARGIN = 0.08

#: 是否跑手部细化。人偶没有手指自由度，细化出来的只有手指姿态，
#: 对导演台没用，却要多花一倍时间与显存 → 默认关。
RUN_HAND_REFINEMENT = False


class Sam3dError(RuntimeError):
    """识别不可用 / 识别失败。消息是给界面直接显示的中文。"""


# ═══════════════ 1. 模型定位与加载 ═══════════════

#: ⚠️ 必须是 RLock，不能是 Lock。
#: `estimate()` 持锁期间会调 `_predict() → _ensure()`，而 `_ensure()` 自己也要加同一把锁 ——
#: 普通 Lock 不可重入，会把自己锁死（2026-10-30 实测：进程 100% 空转、GPU 0%、
#: 日志停在推理前一行，查了很久）。改成可重入锁后一次跑通。
_lock = threading.RLock()         # 推理串行（GPU 一次只跑一个）
_patcher = None
_model_file = None
_status_cache = None


def _detection_files():
    """当前 ComfyUI 在 `models/detection` 下看到的文件列表。"""
    import folder_paths                                             # noqa: PLC0415
    return list(folder_paths.get_filename_list("detection") or [])


def find_model():
    """→ 权重文件名（不是全路径，核心 Loader 收的是名字）。找不到抛 Sam3dError。"""
    try:
        files = _detection_files()
    except Exception as e:                                          # noqa: BLE001
        raise Sam3dError("读不到 ComfyUI 的 models/detection 目录：%s" % e)

    for want in MODEL_PREFER:
        if want in files:
            return want
    hits = [f for f in files if "sam_3d_body" in f.lower() or "sam3d_body" in f.lower()]
    if hits:
        return hits[0]

    raise Sam3dError(
        "没找到 SAM 3D Body 的权重。需要把下面任意一个文件放进：\n"
        "  ComfyUI\\models\\detection\\\n"
        "  · %s（2.83GB，精度最好，推荐）\n"
        "  · %s（约 1.4GB，省显存）\n"
        "下载：ModelScope 或 HuggingFace 的 Comfy-Org/sam-3d-body\n"
        "自检：GET /buchi_director/status；安装说明见 README「模型要求与安装」\n"
        "现在这个目录里是：%s"
        % (MODEL_PREFER[0], MODEL_PREFER[1], "、".join(files) if files else "（空）")
    )


def _core_modules():
    """导入核心的两个类。失败时给一句人话（不是 stderr 一串栈）。"""
    try:
        from comfy_extras.nodes_sam3d_body import (                 # noqa: PLC0415
            SAM3DBody_Loader, SAM3DBody_Predict,
        )
    except Exception as e:                                          # noqa: BLE001
        raise Sam3dError(
            "这个 ComfyUI 里没有内置 SAM 3D Body（需要 0.42 以上）。\n"
            "升级 ComfyUI 后重启即可，本插件不需要装额外依赖。\n"
            "原始错误：%s" % e
        )
    return SAM3DBody_Loader, SAM3DBody_Predict


def _ensure():
    """确保模型加载好。全局只加载一次，之后由 ComfyUI 的显存管理负责换进换出。"""
    global _patcher, _model_file
    if _patcher is not None:
        return _patcher
    with _lock:
        if _patcher is not None:
            return _patcher
        Loader, _ = _core_modules()
        name = find_model()
        try:
            out = Loader.execute(name)
        except Exception as e:                                      # noqa: BLE001
            raise Sam3dError("加载 SAM 3D Body 权重失败（%s）：%s" % (name, e))
        _patcher = out.result[0] if hasattr(out, "result") else out
        _model_file = name
        print("[图像导演台] SAM 3D Body 权重已加载：%s" % name)
    return _patcher


def unload():
    """把缓存的模型引用丢掉（下次用会重新加载）。给「释放显存」留的口子。"""
    global _patcher, _model_file
    with _lock:
        _patcher = None
        _model_file = None


def _detection_dir():
    """权重该放哪：跟着当前 ComfyUI 的 models_dir 走，不写死任何机器路径。"""
    try:
        import folder_paths  # noqa: PLC0415
        base = getattr(folder_paths, "models_dir", None)
        if base:
            return os.path.join(base, "detection")
    except Exception:  # noqa: BLE001
        pass
    return "<ComfyUI>/models/detection"


def _install_info():
    """给第三方用户的模型清单（只读描述，不下载、不打包）。

    2026-11-30 发布前补：原来只有出错时才在函数里口述一句放哪，
    普通用户装完根本不知道要先备模型。现在 status 接口直接给出完整清单。
    """
    data_root = os.environ.get("BUCHI_TOOLKIT_DATA_ROOT") or ""
    helper_dir = (os.path.join(data_root, "image_director_buchi", "models")
                  if data_root else "<数据根>/image_director_buchi/models")
    return {
        "comfyui_min": "0.42（核心内置 SAM3DBody_Loader / SAM3DBody_Predict）",
        "required": [
            {"file": MODEL_PREFER[0], "size": "约 2.83GB", "dir": _detection_dir(),
             "role": "SAM 3D Body 主权重，精度最好"},
            {"file": MODEL_PREFER[1], "size": "约 1.4GB", "dir": _detection_dir(),
             "role": "同一权重的 int8 版本，省显存；与上者二选一"},
        ],
        "sam3d_source": "ModelScope 或 HuggingFace 的 Comfy-Org/sam-3d-body（按文件名搜索）",
        "helper_models": [
            {"file": "yolox_l.onnx", "size": "约 207MB", "dir": helper_dir,
             "role": "必装：人体框检测。沿用你现有 ComfyUI / 姿态插件里的同名文件；"
                     "工具箱不自动下载，缺失时姿势识别会失败并列出找过的目录"},
            {"file": "rtmw-x_384x288.onnx", "dir": helper_dir,
             "role": "可选：手部图像证据。缺失只降级，不阻断主流程"},
            {"file": "hand_landmarker.task", "dir": helper_dir,
             "role": "可选：MediaPipe 逐指识别。缺失只降级，不阻断主流程"},
        ],
        "optional_deps": "onnxruntime 是 yolox_l.onnx 人体框检测的运行依赖（缺了识别失败，但仍不影响插件加载）；rtmlib / mediapipe 仅供可选增强",
        "check": "启动日志看「姿势识别就绪 / 姿势识别不可用」，"
                 "或浏览器访问 GET /buchi_director/status",
        "policy": "工具箱不下载、不打包任何模型权重；请自行获取后放到上列目录",
    }


def _helper_status():
    """必装辅助模型的实时状态。**不缓存**：用户中途补模型后立刻反映。

    实测（2026-11-30 阶段3/4）：主权重齐全但缺 yolox_l.onnx 时，
    旧 status 报 ok:true，而 /buchi_director/detect_pose 直接 500。
    """
    out = {"ok": False, "required": ["yolox_l.onnx"],
           "optional": ["rtmw-x_384x288.onnx", "hand_landmarker.task"],
           "missing_required": [], "present": {}, "dirs": [],
           "onnxruntime": person_detect.ort is not None}
    try:
        dirs = person_detect._candidate_dirs()
    except Exception:                                          # noqa: BLE001
        dirs = []
    out["dirs"] = dirs
    for name in out["required"] + out["optional"]:
        hit = next((d for d in dirs if os.path.isfile(os.path.join(d, name))), None)
        out["present"][name] = bool(hit)
        if hit and name in out["required"]:
            out["detected_at"] = hit
    out["missing_required"] = [n for n in out["required"]
                               if not out["present"].get(n)]
    out["ok"] = (not out["missing_required"]) and out["onnxruntime"]
    return out


def status():
    """给界面看的可用性探针。**每次真实探测，不加载权重**。

    2026-11-30 阶段5：去掉进程级永久缓存。实测发现两类误报：
      · 启动时缺权重 → 缓存 ok:false，用户中途补齐后仍显示不可用；
      · 权重齐全但缺 yolox_l.onnx → 报「就绪」，detect_pose 却 500。
    现在 ok = 核心模块 + 主权重 + 必装辅助模型都真的可用；
    core_ok 保留旧语义（只看核心与主权重），旧前端不会坏。
    """
    install = _install_info()
    helpers = _helper_status()
    for h in install.get("helper_models", []):
        h["present"] = bool(helpers["present"].get(h["file"]))
    out = {"ok": False, "core_ok": False, "engine": "sam3d_body",
           "file": None, "loaded": _patcher is not None,
           "install": install, "helpers": helpers, "reason": ""}
    try:
        _core_modules()
    except Sam3dError as e:
        out["reason"] = str(e)
        return out
    try:
        out["file"] = find_model()
        out["core_ok"] = True
    except Sam3dError as e:
        out["reason"] = str(e)
        return out
    if not helpers["ok"]:
        bits = []
        if helpers["missing_required"]:
            bits.append("缺必装模型：" + "、".join(helpers["missing_required"]))
        if not helpers["onnxruntime"]:
            bits.append("Python 环境缺 onnxruntime（人体框检测需要）")
        out["reason"] = (
            "主权重已就绪，但姿势识别仍不可用：%s。\n"
            "放到下列任一目录即可（放好后无需重启，再查一次本接口）：\n%s"
            % ("；".join(bits), "\n".join("  · " + d for d in helpers["dirs"])))
        return out
    out["ok"] = True
    return out


# ═══════════════ 2. 推理 ═══════════════

def _to_tensor(img_rgb):
    """(H,W,3) uint8 RGB → (1,H,W,3) float32 0..1（ComfyUI 的 IMAGE 约定）。"""
    import torch                                                    # noqa: PLC0415
    x = img_rgb.astype(np.float32) / 255.0
    return torch.from_numpy(np.ascontiguousarray(x))[None]


def _bbox_dicts(boxes):
    """[[x1,y1,x2,y2,score]] → SAM3D 要的 [{'x','y','width','height',…}]。"""
    return [{"x": b[0], "y": b[1], "width": max(1.0, b[2] - b[0]),
             "height": max(1.0, b[3] - b[1]), "label": "person", "score": b[4]}
            for b in boxes]


def _quiet_progress_hook():
    """临时把全局进度 hook 换成「遇到无 prompt 上下文就静默」的包装版，返回还原函数。

    ⚠️ 这是实测踩出来的坑（2026-10-30，真实 ComfyUI 0.43.0 环境）：
    核心的 `run_batched_frames` 会建 `comfy.utils.ProgressBar`，而 ProgressBar 在
    `__init__` 里从模块全局 `PROGRESS_BAR_HOOK` 拷一份出来；main.py 装的那个 hook
    会读 `PromptServer.instance.last_prompt_id` / `last_node_id` —— 这两个属性
    **只有真的在跑队列任务时才存在**（main.py 的 prompt worker 里才赋值）。
    我们从 HTTP 路由直接调 `execute()`，没有 prompt 上下文，于是：
        推理跑完了 16.6s → 更新进度条 → AttributeError → 整个结果被丢掉。

    为什么不直接设 None：那样同时进行的**真任务**会一起丢进度。
    包装版只吞掉这一个 AttributeError（attr 不存在 ⇒ 不在 prompt 里），
    真任务有属性，进度照常发。
    """
    from comfy import utils as comfy_utils                          # noqa: PLC0415

    orig = comfy_utils.PROGRESS_BAR_HOOK

    def guarded(*args, **kwargs):
        if orig is None:
            return None
        try:
            return orig(*args, **kwargs)
        except AttributeError:
            return None

    comfy_utils.PROGRESS_BAR_HOOK = guarded

    def restore():
        comfy_utils.PROGRESS_BAR_HOOK = orig

    return restore


def _norm_fov(v):
    """FOV 入参归一：**垂直视角、角度制、0 = 未知**。

    为什么是垂直：核心 `cam_int_from_fov()` 的文档就是这么写的（"vertical FOV
    in degrees"，x/y 两轴用同一个焦距），和 MoGe-2 的约定一致。传水平视角进来
    会系统性地偏大（3:4 图差 30% 量级），所以这里只认垂直。

    为什么 0 要留着、不换成某个「看起来完整」的数字：
    `cam_int_from_fov()` 收到 <=0 会返回 None，核心退回 `prepare_batch` 的
    对角焦距默认值（900×1200 → focal=1500 → 垂直 43.6°）。这是**「不知道」的
    诚实表达**，不是错误值 —— 一旦我们在这里填 43.6，下游就再也分不清
    「用户填的」和「猜的」了。所以 0 原样往下传，只在返回里标明来源。

    返回 (fov_deg, source)。source ∈ {"input", "default"}。
    """
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0, "default"
    if not (f == f) or f in (float("inf"), float("-inf")):     # NaN / inf
        return 0.0, "default"
    if f <= 0.0:
        return 0.0, "default"
    # 120° 以上不可能是人像照，多半是把水平视角或者弧度填进来了；夹住而不是报错，
    # 让识别至少还能跑，同时日志里看得出来被夹过。
    return (179.0 if f > 179.0 else f), "input"


# ═══════════════ EXIF：原图真实焦段（2026-11-03） ═══════════════
#
# 为什么走 EXIF：这是唯一「零成本且准」的 fov 来源。手机/相机照片的
# `FocalLengthIn35mmFilm` 直接就是 35mm 等效焦距，换算误差 <1°。
# 而 SAM 3D Body 自己只有「一个 fov」可调，猜不出来（实测 fov 0→60°
# 最大关节位移 0.04~0.08m，且骨长随 fov **单调**漂移、没有极值点，
# 所以「靠骨长自洽性反解 fov」在数学上不成立 —— 这条路已经试过并否掉）。
#
# 语义边界：EXIF 只填 `fov_y=0`（不知道）那一格。用户手填了非 0 就一律用
# 用户的值 —— 手填的格子**不许**被静默改掉。

_EXIF_FL_35MM = 41989       # FocalLengthIn35mmFilm
_EXIF_FOCAL = 37386         # FocalLength
_EXIF_PLANE_X = 41486       # FocalPlaneXResolution
_EXIF_PLANE_Y = 41487       # FocalPlaneYResolution
_EXIF_UNIT = 41488          # FocalPlaneResolutionUnit: 2=inch 3=cm 4=mm 5=um
_EXIF_ORIENT = 274

_UNIT_MM = {2: 25.4, 3: 10.0, 4: 1.0, 5: 0.001}


def _exif_rat(v):
    """EXIF Rational → float。PIL 给的可能是 IFDRational、tuple 或数字。"""
    try:
        if isinstance(v, tuple) and len(v) == 2:
            return float(v[0]) / float(v[1] or 1)
        return float(v)
    except Exception:                                  # noqa: BLE001
        return 0.0


def exif_fov(src):
    """从图片 EXIF 推**垂直**视角。返回 `(fov_deg | None, kind, note)`。

    `src`：原始字节 / 路径 / PIL.Image 都行（和 `person_detect.load_bgr` 一致）。

    kind：
      · `"exif35"`    —— 35mm 等效焦距，最准，主流手机都有
      · `"exifplane"` —— 焦距 + 传感器像素密度，次准，部分单反/无反有
      · `""`          —— 读不到，让调用方退回「对角焦距默认」

    **任何异常都咽掉并返回空**：EXIF 是锦上添花，绝不能让识别因为它失败。

    一个容易错的点：`fov_y` 是相对**图像高度方向**的，不是相对传感器。
    竖拍（EXIF Orientation 6/8）时图像高对应传感器的**宽边 36mm**，
    用 24mm 会算出偏大的 fov（90° 竖拍会大 40% 量级）。
    """
    try:
        import io as _io

        from PIL import Image
        if isinstance(src, (bytes, bytearray)):
            im = Image.open(_io.BytesIO(bytes(src)))
        elif isinstance(src, Image.Image):
            im = src
        else:
            im = Image.open(src)
        W, H = im.size
        ex = im._getexif() or {}
        if not ex:                                     # PNG 的 eXIf chunk 不在 _getexif 里
            try:
                ex = dict(im.getexif() or {})
            except Exception:                          # noqa: BLE001
                ex = {}
        im.close()
    except Exception:                                  # noqa: BLE001
        return None, "", ""

    if not ex:
        return None, "", ""

    try:
        orient = int(ex.get(_EXIF_ORIENT, 1) or 1)
    except Exception:                                  # noqa: BLE001
        orient = 1
    rotated = orient in (5, 6, 7, 8)
    h_mm = 36.0 if rotated else 24.0                   # 图像高方向对应的传感器边长

    # ① 首选：35mm 等效焦距
    f35 = _exif_rat(ex.get(_EXIF_FL_35MM))
    if f35 > 1.0:
        fov = 2.0 * math.degrees(math.atan(h_mm / (2.0 * f35)))
        return round(fov, 2), "exif35", "35mm 等效焦距 %gmm" % round(f35, 1)

    # ② 次选：实际焦距 + 传感器像素密度
    fl = _exif_rat(ex.get(_EXIF_FOCAL))
    try:
        unit = int(ex.get(_EXIF_UNIT, 2) or 2)
    except Exception:                                  # noqa: BLE001
        unit = 2
    unit_mm = _UNIT_MM.get(unit)
    # 图像高方向对应传感器的哪条边，就取那条边的分辨率
    px_res = _exif_rat(ex.get(_EXIF_PLANE_X if rotated else _EXIF_PLANE_Y))
    if px_res <= 0:                                    # 只有 X 也凑合（手机两者相同）
        px_res = _exif_rat(ex.get(_EXIF_PLANE_X))
    if fl > 0.0 and px_res > 0.0 and unit_mm:
        fy_px = fl * px_res / unit_mm                  # 像素焦距（图像高方向）
        if fy_px > 1.0 and H > 0:
            fov = 2.0 * math.degrees(math.atan(H / (2.0 * fy_px)))
            if 0.0 < fov < 179.0:
                return (round(fov, 2), "exifplane",
                        "焦距 %gmm · 像素焦距 %.0fpx" % (round(fl, 2), fy_px))

    return None, "", ""


def _cam_report(H, W, fov, src=None, note=None):
    """把「这一轮到底用的什么内参」写进返回体，供前端展示/存档。

    `fov=0` 时核心走的是对角焦距兜底：`focal = sqrt(W² + H²)`，主点居中。
    这里把这套换算**照抄一遍**只为写报告，不参与推理 —— 推理用的内参由核心
    自己按同一个公式算，两者必然一致（实测 45° → 1448.528 对得上）。

    `src`：来源标签，`input` 用户手填 / `exif35`·`exifplane` 从 EXIF 读 /
    `default` 都不知道。传空则按 fov 是否 >0 推断（向后兼容旧调用）。
    """
    if fov > 0.0:
        focal = H / (2.0 * math.tan(math.radians(fov) / 2.0))
        fov_y = fov
        src = src or "input"
        if note is None:
            note = ("由调用方指定" if src == "input" else "由原图 EXIF 推算")
    else:
        focal = math.sqrt(W * W + H * H)
        fov_y = 2.0 * math.degrees(math.atan(H / (2.0 * focal)))
        src = "default"
    if src == "default":
        note = "按对角焦距兜底（原图真实焦段未知，且没有 EXIF）"
    return {
        "fov_y": round(fov_y, 2),          # 垂直视角，度
        "focal_px": round(focal, 2),       # 像素焦距（x/y 同值）
        # input = 用户手填；exif35/exifplane = 从原图 EXIF 读；default = 对角兜底
        "source": src,
        "note": note or ("由调用方指定" if src == "input" else "由原图 EXIF 推算"),
    }


def _predict(tensor, bboxes, fov=0.0):
    """跑一次前向，返回 mhr_pose_data。

    `fov`：垂直视角（度），0 = 未知、让核心用对角焦距兜底。见 `_norm_fov()`。
    """
    import torch                                                    # noqa: PLC0415
    _, Predict = _core_modules()
    patcher = _ensure()
    restore = _quiet_progress_hook()
    try:
        # ⚠️ 必须包 inference_mode。
        # ComfyUI 正常执行节点时，executor 在外面已经包了 `torch.inference_mode()`；
        # 我们是直接从 HTTP 路由调 `execute()`，没那层壳 —— 实测报
        # `Can't call numpy() on Tensor that requires grad`（核心内部会 .numpy()）。
        with torch.inference_mode():
            out = Predict.execute(
                sam3d_body_model=patcher,
                image=tensor,
                track_data=None,
                bboxes=bboxes,
                run_hand_refinement=bool(RUN_HAND_REFINEMENT),
                fov=float(fov),
                batch_size=8,
            )
    except Exception as e:                                          # noqa: BLE001
        # 给用户看的是短句，控制台留完整栈 —— 核心内部的报错经常只有一句
        # `'X' object has no attribute 'Y'`，不打栈根本不知道是谁抛的（实测踩过）。
        traceback.print_exc()
        raise Sam3dError("SAM 3D Body 推理失败：%s" % e)
    finally:
        restore()
    return out.result[0] if hasattr(out, "result") else out


# ═══════════════ 3. 结果 → 契约 ═══════════════

def _kp3d_doll(person, pose_data, H, W):
    """MHR → 人偶坐标系 3D 关节。

    返回 (body18, hands, hip_mid)：
      body18  (18,3) 米、Y-up、+Z 朝镜头、**尚未减根**
      hands   {'l': (21,3)|None, 'r': …}
      hip_mid (3,)   髋中点，用来把坐标挪成根相对
    """
    from comfy_extras.sam3d_body.export.glb_shared import (        # noqa: PLC0415
        openpose_render_keypoints,
    )

    def conv(a):
        """相机系(Y-down, +Z 入屏) → 人偶系(Y-up, +Z 朝镜头)。见文件头。"""
        if a is None:
            return None
        a = np.asarray(a, dtype=np.float32).copy()
        a[:, 1] *= -1.0
        a[:, 2] *= -1.0
        return a

    body = conv(openpose_render_keypoints(person, pose_data, "body", dim=3, H=H, W=W))
    if body is None:
        return None, None, None
    hands = {
        "l": conv(openpose_render_keypoints(person, pose_data, "hand_l", dim=3, H=H, W=W)),
        "r": conv(openpose_render_keypoints(person, pose_data, "hand_r", dim=3, H=H, W=W)),
    }
    hip_mid = (body[8] + body[11]) / 2.0           # 右髋 + 左髋
    return body - hip_mid[None, :], hands, hip_mid


def _kp2d(person, pose_data, H, W, scale):
    """MHR → 图像像素 18 点 + 双手 21 点（已还原到原图尺度）。

    ⚠️ 左右手不能直接用核心的 `_pack_dwpose_134`：它按「92=右手、113=左手」打包，
    与本插件/mmpose 的「91=左手」约定相反，照抄会**左右手互换**。
    这里显式按 hand_l / hand_r 取，不受它的槽位约定影响。
    """
    from comfy_extras.sam3d_body.export.glb_shared import (        # noqa: PLC0415
        openpose_render_keypoints,
    )

    def get(part):
        a = openpose_render_keypoints(person, pose_data, part, dim=2, H=H, W=W)
        if a is None:
            return None
        a = np.asarray(a, dtype=np.float32).copy()
        return a / scale if scale and scale != 1.0 else a

    return get("body"), {"l": get("hand_l"), "r": get("hand_r")}


def _valid(x, y, conf, W, H):
    """出画判无效（见文件头「置信度」那段）。"""
    if not np.isfinite(conf):
        return 0.0
    mx, my = W * OUT_MARGIN, H * OUT_MARGIN
    if x < -mx or x > W + mx or y < -my or y > H + my:
        return 0.0
    return 1.0


def _pack2d(xy, W, H):
    """(K,2) → [[x,y,conf] × K]，conf 由出画判定给。"""
    out = []
    for p in xy:
        x, y = float(p[0]), float(p[1])
        ok = bool(np.isfinite(x) and np.isfinite(y))
        c = _valid(x, y, 1.0 if ok else float("nan"), W, H) if ok else 0.0
        out.append([round(x, 2) if ok else 0.0, round(y, 2) if ok else 0.0, c])
    return out


def _hand_ok(pts):
    """少于 6 个有效点就当作没识别到 —— 免得画出半只鬼手（沿用旧口径）。"""
    if not pts:
        return None
    return pts if sum(1 for q in pts if q[2] > 0) >= 6 else None


def estimate(src, max_side=MAX_SIDE, max_people=MAX_PEOPLE, fov=0.0):
    """
    一张图 → 契约 dict。

    检测不到人**不算错**：返回 `people: []`（此时其实还会退回「整幅画当一个人」
    再试一次，所以真正空的概率很低 —— 卡通/插画才可能）。

    `fov`：**原图的垂直视角（度）**，0 = 未知。它只影响 SAM3D 预测深度与绝对
    尺度，不改姿势的骨方向；填错会让人偶的比例/前后关系慢慢跑偏（实测 0→60°
    最大关节位移 0.04~0.08m）。见 `_norm_fov()`。

    `fov=0` 时的来源顺序（2026-11-03 加 EXIF）：**EXIF → 对角焦距兜底**。
    用户手填非 0 一律用用户的值，EXIF 不参与、也不覆盖。

    返回（与旧 dwpose.estimate 完全同构，`model` 与 `j3d*` 是本引擎新增）::

        {"w": 宽, "h": 高, "model": "sam3d_body",
         "camera": {"fov_y", "focal_px", "source", "note"},   # 本轮实际用的内参
         "people": [{"name", "score", "box": [cx,cy,w,h],
                     "body": [[x,y,conf] × 18],
                     "hands": {"l": [[x,y,conf] × 21] | None, "r": …},
                     "j3d": [[x,y,z] × 18],            # 人偶坐标系、米、髋中为原点
                     "j3dHands": {"l": [[x,y,z] × 21] | None, "r": …},
                     "j3dHip": [x,y,z],                # 髋中在相机系的位置（米）
                     "handsMP": {"l": {...}, "r": …}}]}  # MediaPipe 逐指（可选）

    `handsMP` 只在装了 mediapipe 且检出时才出现，每只手含：
        e_w        腕点差 / 掌长（**只用来粗筛是不是同一只手**，不判手指可信度）
        handedness / score
        pts        21 点，**原图像素**（已按 scale 还原）
        world      21 点，米，MediaPipe 局部手部系 —— 只算角度用
        angles     每指 MCP/PIP/DIP 内角（度，180=伸直；拇指是 MCP/IP）
        palm_ratio 掌宽/掌长（自洽性）、min_seg 最短骨段（米）
        ok         几何自洽
    """
    fov, fov_src = _norm_fov(fov)
    fov_note = None
    if fov <= 0.0:
        # 不知道就用原图 EXIF 兜：读不到才返回 None，退回对角焦距默认。
        # 注意这里读的是**原始字节**（前端 fetch 原文件后 base64 过来的，
        # 没经过 canvas 重编码，EXIF 还在）。上游 tensor 那条路解不出 EXIF，
        # 会自然落到 default —— 这是对的，tensor 本来就没有元数据。
        ef, fov_src, fov_note = exif_fov(src)
        if ef:
            fov = ef
        else:
            fov_src = "default"

    img_bgr = person_detect.load_bgr(src)
    h0, w0 = img_bgr.shape[:2]

    scale = 1.0
    if max_side and max(h0, w0) > max_side:
        scale = max_side / float(max(h0, w0))
        img_bgr = person_detect.resize(img_bgr, round(w0 * scale), round(h0 * scale))
    H, W = img_bgr.shape[:2]
    img_rgb = np.ascontiguousarray(img_bgr[:, :, ::-1])

    # 1) 先找人体框。缺 yolox 模型或检不到 → 降级不传框，让 SAM3D 把整幅画当一个人跑。
    try:
        boxes = person_detect.detect_xyxy(img_bgr)
    except person_detect.PersonDetectError:
        boxes = []
    boxes = boxes[:max(1, int(max_people))]
    bboxes = _bbox_dicts(boxes) if boxes else None

    # 2) 推理（串行，GPU 一次一个）
    with _lock:
        tensor = _to_tensor(img_rgb)
        pose_data = _predict(tensor, bboxes, fov)

    # 内参报告按**原图**尺寸算：fov 与分辨率无关，焦距按比例换算回原图像素，
    # 这样前端拿到的 focal_px 可以直接和原图对照（推理用的是缩过的那份）。
    camera = _cam_report(h0, w0, fov, fov_src, fov_note)

    frames = (pose_data or {}).get("frames") or []
    persons = frames[0] if frames else []
    if not persons:
        return {"w": w0, "h": h0, "model": "sam3d_body",
                "camera": camera, "people": []}

    # 手部逐指动作由 MediaPipe 补（SAM3D 的 21 点判不出逐指，见 hand_mp.py 文件头）。
    # 在**推理图**上跑（快），坐标在 attach 里按 scale 还原到原图。
    # 没装 mediapipe / 缺模型 → 空列表，整条链路照旧（行为同 2026-11-02）。
    mps = hand_mp.detect(img_bgr)
    mp_used = set()

    # 手部**图像证据源**：RTMW-X 本地 ONNX（233 例实测覆盖 94%/96%，MediaPipe 仅 55%/62%）。
    # 与 SAM3D 的解算手部互证：位置一致 → 采信 SAM3D（它有 3D）；冲突 → 如实记冲突。
    # 只往 people[i] 加 handsRT / handArb，**不覆盖 hands 任何字段**。
    # 模型缺失 / 推理失败 → 空列表，整条链路行为与 2026-11-03 完全一致。
    rts = []
    try:
        rts = hand_rtmw.detect(
            img_bgr, [list(np.asarray(b).reshape(-1)[:4]) for b in boxes] if boxes else None)
    except Exception:                                            # noqa: BLE001
        rts = []

    people = []
    for i, person in enumerate(persons):
        body2d, hands2d = _kp2d(person, pose_data, H, W, scale)
        if body2d is None:
            continue
        body = _pack2d(body2d, w0, h0)
        hands = {s: _hand_ok(_pack2d(hands2d[s], w0, h0)) if hands2d[s] is not None else None
                 for s in ("l", "r")}
        j3d, j3d_hands, hip = _kp3d_doll(person, pose_data, H, W)

        b = person.get("bbox")
        if b is not None:
            x1, y1, x2, y2 = [float(t) / scale for t in np.asarray(b).reshape(4)[:4]]
            box = [round((x1 + x2) / 2, 1), round((y1 + y2) / 2, 1),
                   round(abs(x2 - x1), 1), round(abs(y2 - y1), 1)]
        elif i < len(boxes):
            box = [round(float(t), 1) for t in
                   ((boxes[i][0] + boxes[i][2]) / 2, (boxes[i][1] + boxes[i][3]) / 2,
                    boxes[i][2] - boxes[i][0], boxes[i][3] - boxes[i][1])]
        else:
            box = [round(w0 / 2, 1), round(h0 / 2, 1), float(w0), float(h0)]

        item = {
            "name": "人物 %d" % (i + 1),
            "score": round(float(boxes[i][4]) if i < len(boxes) else 1.0, 4),
            "box": box,
            "body": body,
            "hands": hands,
        }
        if j3d is not None:
            item["j3d"] = [[round(float(q[0]), 4), round(float(q[1]), 4), round(float(q[2]), 4)]
                           for q in j3d]
            item["j3dHands"] = {
                s: (None if j3d_hands.get(s) is None else
                    [[round(float(q[0]), 4), round(float(q[1]), 4), round(float(q[2]), 4)]
                     for q in j3d_hands[s]])
                for s in ("l", "r")
            }
            if hip is not None:
                item["j3dHip"] = [round(float(t), 4) for t in hip]
        # 逐指动作：只往上加 HandsMP，不碰上面任何一个字段
        if mps:
            hand_mp.attach(item, mps, scale, mp_used)
        # 手部图像证据：只加 handsRT / handArb，同样不碰任何现有字段
        if i < len(rts) and rts[i]:
            hand_rtmw.attach(item, rts[i], scale)
        people.append(item)

    return {"w": w0, "h": h0, "model": "sam3d_body",
            "camera": camera, "people": people}
