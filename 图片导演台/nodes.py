# -*- coding: utf-8 -*-
"""
nodes.py —— 「不吃谢谢😊-图像导演台」节点本体
=================================================

对外只有一个节点：

`ImageDirectorBuchi` —— 导演台主节点。把**前端算好的 2D 关键点**画成标准
OpenPose 骨架图，并输出姿态 JSON。

2026-11-20 第97轮 WP1 曾经把识别整条链拆掉过（image_in / 识别兜底 / detect_pose 路由）。
2026-11-30 需求 1 起恢复：照片接 image_in，节点内部直接识别并输出姿势骨架图。

为什么主节点不让后端自己算
--------------------------
导演台浮层里看到的人偶，和最终出图的骨架图，必须逐像素对得上
（用户在画幅框里看到手在哪，出图的手就得在哪）。
所以 3D → 2D 的投影只在浮层里算一次，后端只按坐标画线画点。
两边各算一遍的话，只要相机模型有一点点差异就会错位，而且很难发现。

配色与顺序
----------
完全照 CMU OpenPose（ControlNet 的 openpose 预处理器用的那套）：
18 个身体点 + 左右手各 21 个点，左右肢体不同颜色。
下面的常量必须与 `web/ui/pose_export.mjs` **一字不差**，改一边就得改另一边。
"""

import json
import os
import re

import numpy as np
import torch
from PIL import Image, ImageDraw

try:  # 包内导入（工具箱加载时的正常路径）
    from . import buchi_data
except ImportError:  # pragma: no cover  单测里按顶层模块导入
    import buchi_data

CATEGORY = "Image-Director-Buchi"

# ═══════════ 与前端 pose_export.js 严格对齐的常量 ═══════════

#: 身体连线。下标对应 18 个身体点，与 OpenPose 的 limbSeq 一致。
LIMB_18 = [
    [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7],
    [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13],
    [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
]

#: OpenPose 标准 18 色。左右肢体用不同颜色是有意的 ——
#: ControlNet 靠颜色区分左右，画成同色会让左右手容易认错。
COLOR_18 = [
    [255, 0, 0], [255, 85, 0],
    [255, 170, 0], [255, 255, 0], [170, 255, 0],
    [85, 255, 0], [0, 255, 0], [0, 255, 85],
    [0, 255, 170], [0, 255, 255], [0, 170, 255],
    [0, 85, 255], [0, 0, 255], [85, 0, 255],
    [170, 0, 255], [255, 0, 255], [255, 0, 170], [255, 0, 85],
]

#: 手部 21 点：0 腕，1-4 拇指，5-8 食指，9-12 中指，13-16 无名指，17-20 小指。
HAND_EDGE_21 = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [0, 9], [9, 10], [10, 11], [11, 12],
    [0, 13], [13, 14], [14, 15], [15, 16],
    [0, 17], [17, 18], [18, 19], [19, 20],
]

#: 五指各一个颜色，同一根手指的 4 段共用。
HAND_COLORS = [
    [255, 80, 80],    # 拇指
    [255, 190, 60],   # 食指
    [120, 220, 120],  # 中指
    [90, 190, 255],   # 无名指
    [200, 130, 255],  # 小指
]

#: 线宽 / 关节点半径，单位像素。OpenPose 官方就是固定像素、不随分辨率缩放。
STICK_W = 4
JOINT_R = 4
HAND_STICK_W = 3
HAND_JOINT_R = 3


def _placeholder(w=64, h=64):
    """没有姿态数据时的占位（全黑），避免返回 None 把下游节点弄炸。"""
    return torch.zeros((1, max(8, h), max(8, w), 3), dtype=torch.float32)


def _on(p):
    """这个点有效吗。约定 [x, y, conf]，conf <= 0 表示没取到。"""
    try:
        return float(p[2]) > 0.0
    except Exception:
        return False


def _draw_body(dr, body, W, H):
    """18 个身体点 + 17 条骨架线。"""
    for i, (a, b) in enumerate(LIMB_18):
        pa, pb = body[a], body[b]
        if not (_on(pa) and _on(pb)):
            continue
        dr.line([pa[0], pa[1], pb[0], pb[1]],
                fill=tuple(COLOR_18[i]), width=STICK_W)
    for i, p in enumerate(body):
        if not _on(p):
            continue
        x, y = p[0], p[1]
        r = JOINT_R
        dr.ellipse([x - r, y - r, x + r, y + r], fill=tuple(COLOR_18[i]))


def _draw_hand(dr, pts):
    """一只手 21 点。同一根手指共用颜色，指根那段压在后面画，看起来更像手。"""
    if not pts or len(pts) < 21:
        return
    for i, (a, b) in enumerate(HAND_EDGE_21):
        pa, pb = pts[a], pts[b]
        if not (_on(pa) and _on(pb)):
            continue
        c = tuple(HAND_COLORS[i // 4])
        dr.line([pa[0], pa[1], pb[0], pb[1]], fill=c, width=HAND_STICK_W)
    for i, p in enumerate(pts):
        if not _on(p):
            continue
        x, y = p[0], p[1]
        r = HAND_JOINT_R
        c = tuple(HAND_COLORS[max(0, (i - 1) // 4)]) if i > 0 else (255, 255, 255)
        dr.ellipse([x - r, y - r, x + r, y + r], fill=c)


def _hand_behind_face(person, side, pts_2d):
    """若 3D 深度表明手明显位于头部后方（>10cm）且 2D 投影与脸部区域重叠，
    返回 True —— OpenPose 无深度缓冲，硬画会把头后的手糊在五官上。"""
    j3d = person.get("j3d") or []
    body = person.get("body") or []
    wr_idx = 7 if side == "l" else 4
    if len(j3d) <= max(0, wr_idx) or len(body) < 18 or not pts_2d:
        return False
    nose3, wr3 = j3d[0], j3d[wr_idx]
    if not (nose3 and wr3 and len(nose3) >= 3 and len(wr3) >= 3):
        return False
    # 人偶系 +Z 朝镜头：z_nose - z_wrist > 0.10m 表示手腕在鼻子后方 10cm 以上
    if (float(nose3[2]) - float(wr3[2])) <= 0.10:
        return False
    face_pts = [body[i] for i in (0, 14, 15, 16, 17) if i < len(body) and _on(body[i])]
    if len(face_pts) < 2:
        return False
    fx = [float(p[0]) for p in face_pts]
    fy = [float(p[1]) for p in face_pts]
    fcx = sum(fx) / len(fx)
    fcy = sum(fy) / len(fy)
    fr = max(max(fx) - min(fx), max(fy) - min(fy)) * 0.85
    if fr <= 1.0:
        return False
    # 手部有效点中有任意点落进脸部框（略放大容差），判定为遮脸
    valid_h = [p for p in pts_2d if len(p) >= 2 and (len(p) < 3 or _on(p))]
    if not valid_h:
        return False
    hit_face = sum(1 for p in valid_h if abs(float(p[0]) - fcx) <= fr and abs(float(p[1]) - fcy) <= fr * 1.15)
    return hit_face >= 3


def render_openpose(pose_data, W, H):
    """
    把前端的姿态数据画成 OpenPose 骨架图。

    pose_data 结构（由 web/ui/pose_export.js 产出）::

        {
          "w": 832, "h": 1216,             # 前端算关键点时用的画幅
          "people": [
            {"name": "人物 1",
             "body":  [[x, y, conf] × 18],
             "hands": {"l": [[x, y, conf] × 21] | null,
                       "r": [[x, y, conf] × 21] | null}},
            ...
          ]
        }
    """
    img = Image.new("RGB", (W, H), (0, 0, 0))
    dr = ImageDraw.Draw(img)

    # 关键点是在「某个画幅」里算的，输出画幅可能跟它不一样。这时**统一比例缩放 + 居中**：
    #
    #   · 两个画幅一样（三维导演台的常态：节点上的 frame_w/h 一直跟着数据走）
    #     → k=1、不偏移，和以前逐像素一致；
    #   · 画幅不一样时（例如把照片识别的骨架按出图画幅出图），
    #     以前是 x/y 各算各的缩放系数，**会把人的比例拉歪** ——
    #     横图塞进竖画幅，人会被压扁一半。现在按「装得下」等比缩，
    #     形状永远不变形，代价只是画幅多出来的地方留黑边。
    #     这正是节点上 frame_w 的 tooltip 承诺过的行为（「人还是对的，只是大一点小一点」）。
    src_w = float(pose_data.get("w") or W) or float(W)
    src_h = float(pose_data.get("h") or H) or float(H)
    k = min(W / src_w, H / src_h)
    ox = (W - src_w * k) / 2.0
    oy = (H - src_h * k) / 2.0
    sx = sy = k

    for person in (pose_data.get("people") or []):
        body = []
        for p in (person.get("body") or []):
            if _on(p):
                body.append([float(p[0]) * sx + ox, float(p[1]) * sy + oy, float(p[2])])
            else:
                body.append([0, 0, 0])
        while len(body) < 18:
            body.append([0, 0, 0])
        _draw_body(dr, body[:18], W, H)

        hands = person.get("hands") or {}
        hands_mp = person.get("handsMP") or {}
        for side in ("l", "r"):
            # 优先采信几何自洽的 MediaPipe 21 点（比 SAM3D 蜷指稳得多，如比V/嘘/捧脸）
            mp_info = hands_mp.get(side)
            mp_pts = mp_info.get("pts") if (isinstance(mp_info, dict) and mp_info.get("ok") and mp_info.get("pts")) else None
            if mp_pts and len(mp_pts) >= 21:
                pts = [[float(q[0]), float(q[1]), 1.0] for q in mp_pts[:21]]
            else:
                pts = hands.get(side)
            if not pts:
                continue
            # 头后遮挡手：不盖五官（如 r000 发丝飘扬 / r180 跪立抱头）
            if _hand_behind_face(person, side, pts):
                continue
            fixed = []
            for p in pts:
                if _on(p):
                    fixed.append([float(p[0]) * sx + ox, float(p[1]) * sy + oy, float(p[2])])
                else:
                    fixed.append([0, 0, 0])
            _draw_hand(dr, fixed)

    return img


def _as_shots(d):
    """把任意姿态数据统一成「方案数组」。

    两种格式都要认，因为老工作流里存的是单份：

        {"w":…, "h":…, "people":[…]}          老格式 = 一个方案
        [{"w":…, "people":[…]}, {…}, …]        新格式 = 多个方案（批量）

    返回 [] 表示"这份数据里没有任何人"，交由调用方走下一级来源。
    坏项（不是 dict、没有 people）静默剔掉 —— 批量时宁可少画一张，
    也别让整条队列因为一张脏数据停住。
    """
    if isinstance(d, list):
        return [x for x in d if isinstance(x, dict) and x.get("people")]
    if isinstance(d, dict) and d.get("people"):
        return [d]
    return []


def _to_tensor(img):
    """PIL(RGB) → IMAGE 张量 [1, H, W, 3]，float32 0~1。"""
    arr = np.asarray(img).astype(np.float32) / 255.0
    return torch.from_numpy(arr)[None, ...]


# ═══════════ 节点内识别（2026-11-30 需求 1） ═══════════
#
# 「接一张照片 → 直接出姿势骨架图」。走 sam3d_backend.estimate()，
# 和浮层那条 detect_pose 路由**同一个函数**，所以两条路识别出来的结构完全一致
# （people[]: body / hands / j3d / handsMP / handsRT / handArb），
# render_openpose 只认 body 和 hands，多出来的字段它自己会忽略。
#
# 为什么不在这里另写一套推理：显存锁（sam3d_backend._lock）、模型懒加载、
# 手部三源互证（MediaPipe / RTMW / SAM3D）全在那个模块里，重写一遍必然分叉。

def _tensor_to_pil(img):
    """IMAGE 张量 → PIL(RGB)。认 [B,H,W,C] 和 [H,W,C] 两种，float 0~1。"""
    t = img
    if hasattr(t, "dim") and t.dim() == 4:
        t = t[0]                                    # 批量进来只认第一张
    arr = t.detach().cpu().numpy() if hasattr(t, "detach") else np.asarray(t)
    arr = np.clip(arr * 255.0, 0, 255).round().astype(np.uint8)
    if arr.ndim == 2:                               # 灰度图补成三通道
        arr = np.stack([arr] * 3, axis=-1)
    elif arr.shape[-1] == 4:                        # 带 alpha 的丢掉 alpha
        arr = arr[:, :, :3]
    return Image.fromarray(arr, "RGB")


def _detect_from_image(img):
    """IMAGE 张量 → 姿态数据（与 pose_in 同结构）。失败由调用方兜。"""
    from . import sam3d_backend                  # 延迟导入：没装依赖也不影响摆姿势
    # fov=0 → 让后端按 EXIF / 对角焦距默认值自己定（张量没有元数据，会落到 default）
    return sam3d_backend.estimate(_tensor_to_pil(img), fov=0.0)


# ═══════════ 人偶图（第 4 个输出） ═══════════
#
# 2026-10-30 用户：「输出改下，改成人偶图和骨骼图两个输出，骨骼图用于
# OpenPose ControlNet，人偶图给图像内容的模型」。
#
# 骨骼图是后端画的（按前端算好的 2D 关键点连线）；**人偶图后端画不出来** ——
# 人偶的网格 / 蒙皮 / 材质全在 three.js 那侧，搬过来等于重写一遍渲染器，
# 而且必然和界面上看到的不一致。所以由前端按出图机位渲好，
# POST 到 /buchi_director/save_doll 落盘，卡片 data 里只记文件名，
# 这里按名字读回来。
#
# 为什么不塞进 widget：一张 832×1216 的 PNG 转 base64 是 1MB 量级，
# 写进 pose_json 会让工作流 JSON 直接爆掉（存两张就卡）。存文件名则只是一个短字符串。
DOLL_SUBDIR = "_buchi_doll"


def _doll_dir():
    """人偶图的落盘目录（ComfyUI/input/_buchi_doll）。拿不到 input 目录就返回 None。"""
    try:
        import folder_paths
        base = folder_paths.get_input_directory()
    except Exception:                                   # noqa: BLE001
        return None
    if not base:
        return None
    return os.path.join(base, DOLL_SUBDIR)


def _load_doll(name, W, H):
    """读回一张人偶图 → IMAGE 张量 [1,H,W,3]；读不到返回 None（调用方退化）。

    任何异常都咽掉：换机器、清过 input 目录、文件被改名都会走到这里。
    出一张次一点的图，好过让整个队列因为这个挂掉。
    """
    if not name:
        return None
    d = _doll_dir()
    if not d:
        return None
    p = os.path.join(d, os.path.basename(str(name)))
    if not os.path.isfile(p):
        return None
    try:
        im = Image.open(p).convert("RGB")
        if im.size != (W, H):
            # 2026-10-31：**等比缩放 + 居中填充**，不要直接 resize。
            # 直接 resize 是硬拉伸：一张 3:4 的人偶图塞进 9:16 画幅，人会被拉得又瘦又长，
            # 下游模型照着画，出图就跟着变形。宁可两边留一圈底色（和渲染时同一个深灰），
            # 至少比例是真的。节点画幅被改过、老素材画幅对不上时都会走到这里。
            k = min(W / im.width, H / im.height)
            nw, nh = max(1, round(im.width * k)), max(1, round(im.height * k))
            canvas = Image.new("RGB", (W, H), (43, 46, 54))
            canvas.paste(im.resize((nw, nh), Image.LANCZOS), ((W - nw) // 2, (H - nh) // 2))
            im = canvas
        return _to_tensor(im)
    except Exception as e:                              # noqa: BLE001
        print("[图像导演台] 人偶图读不出来（%s）：%s —— 这一张退回骨骼图" % (p, e))
        return None


class ImageDirectorBuchi:
    """图像导演台。摆姿势 → 出骨架图 + 姿态数据。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # label 只改**显示名**，键名仍是 frame_w / frame_h ——
                # 工作流里存的是键名和位置，改名不会动老档（2026-10-31 改中文）。
                "frame_w": ("INT", {
                    "default": 832, "min": 64, "max": 4096, "step": 8,
                    "label": "画幅宽度",
                    "tooltip": "出图画幅宽度。要和导演台里选的画幅一致，"
                               "否则骨架会按比例缩放（人还是对的，只是大一点小一点）。",
                }),
                "frame_h": ("INT", {
                    "default": 1216, "min": 64, "max": 4096, "step": 8,
                    "label": "画幅高度",
                    "tooltip": "出图画幅高度。",
                }),
            },
            "optional": {
                # 2026-11-20 第97轮 WP1 曾经删掉 image_in 输入口（职责拆分）；
                # 2026-11-30 需求 1 恢复，见下面 optional 末尾的 image_in。
                "pose_in": ("STRING", {
                    # forceInput：让它长成一个**输入口**，不是一个待填的文本框。
                    # 节点外识别好的姿态 JSON 从这里传入（其它插件、外部生成器）。
                    "forceInput": True,
                    "tooltip": "可选，也是本节点唯一的姿势输入口。\n"
                               "接任何输出姿态 JSON 的节点（姿势识别请放在节点外做）：\n"
                               "① 导演台里还没摆过姿势时，直接拿它出图"
                               "（不开界面就能跑通整条工作流）；\n"
                               "② 打开导演台时它会长成一张只读场景卡，点它只是切到这张出图\n"
                               "   （不会改你手上正在摆的人偶姿势）。\n"
                               "导演台里摆好并存进方案之后，导演台自己那份优先，"
                               "这条线不会把摆好的姿势顶掉。",
                }),
                "pose_json": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）姿态关键点数据，由导演台界面自动维护，不用手改。",
                }),
                "scenes_json": ("STRING", {
                    "default": "[]", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）场景卡片数据，由节点上的卡片区自动维护，不用手改。",
                }),
                "active_index": ("INT", {
                    "default": 0, "min": 0, "max": 99999, "step": 1,
                    "tooltip": "（内部字段）保留字段，当前未使用。",
                }),
                "scene_name": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）当前场景名，跟着卡片走。",
                }),
                "fov_y": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 179.0, "step": 0.5,
                    "label": "垂直视角°",
                    "tooltip": "（保留字段）原图垂直视角°，仅供老工作流兼容。\n"
                               "2026-11-20 起节点不再读取/识别图片，姿势识别在节点外完成，"
                               "识别时若需视角请在外部识别节点里设置。此字段当前不参与出图。",
                }),
                # ⚠ 新控件一律加在**最后**：ComfyUI 的 widgets_values 是按位置序列化的，
                # 插在中间会把老工作流里 fov_y 的值顶到别的字段上。
                "card_size": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）卡片区卡片尺寸，由卡片区右下角手柄拖动写入，不用手改。\n"
                               "格式「素材边长x方案宽」，空 = 默认 56x132。",
                }),
                # 2026-11-30 需求 1：照片识别回到节点内。
                # 2026-11-20 第 97 轮 WP1 把这个口和下面的 detect_pose 路由一起拆掉过，
                # 现在按「识别图片姿势→直接输出姿势骨架图」恢复。
                #
                # ⚠️ 必须加在 optional 的**最末尾**：ComfyUI 的输入槽位按声明顺序编号，
                # 插在中间会把老工作流里 pose_in 的连线顶到别的槽上（和上面 card_size
                # 那条「新控件一律加在最后」是同一个理由）。
                "image_in": ("IMAGE", {
                    "tooltip": "接一张照片，节点内部直接识别成姿态并输出姿势骨架图。\n"
                               "来源优先级：导演台里摆好的姿势 > 这个口接入的图片 > pose_in。\n"
                               "人偶图这一路没有对应的渲染结果，会退回骨架图（不报错）。\n"
                               "不接图、也没有任何姿势数据时输出黑图占位。",
                }),
            },
        }

    # 2026-10-31 用户要求：输出只留两张图。
    # 「姿态数据」（STRING）和「数量」（INT）两个口删掉 —— 用户原话
    # 「输出的这个姿态数据和数量这俩不要」。
    # 姿态数据仍可通过 pose_in 输入接上游；本节点不再往外吐 JSON。
    RETURN_TYPES = ("IMAGE", "IMAGE")
    RETURN_NAMES = ("姿态骨架图", "人偶图")
    FUNCTION = "run"
    CATEGORY = CATEGORY
    DESCRIPTION = ("三维人物姿态导演台。摆好姿势后输出两张图："
                   "「姿态骨架图」是 OpenPose 18 点（直接接 ControlNet），"
                   "「人偶图」是同一姿势的三维皮偶人渲染（给看得懂画面的模型，"
                   "比如千问这类图像编辑，骨架它读不懂）。\n"
                   "姿势来源三选一：导演台里手摆（含 233 张姿势卡）、"
                   "照片接 image_in 让节点自己识别、外部识别结果接 pose_in。\n\n"
                   "⚠ 批量出图：卡片区勾了几张，两个输出都是几路 batch，"
                   "下游的 batch_size 请自己设成一样多，否则会静默只用第一张。\n\n"
                   "⚠ 人偶图是保存方案卡时由前端渲好落盘的（input/_buchi_doll/）。"
                   "换机器或清过 input 目录时读不到文件，那一张会退回骨骼图，不报错。"
                   "走 image_in 识别路线时没有对应的人偶渲染，人偶图同样退回骨骼图。")

    def run(self, frame_w, frame_h, pose_json="",
            scenes_json="[]", active_index=0, scene_name="", pose_in="",
            fov_y=0.0, card_size="", image_in=None):
        # 画幅兜底：早期版本的默认值是 0，老工作流里存的就是 0 —— 直接拿去
        # 画图会出 0×0 的空图（用户 2026-10-11 在节点上看到「宽高 = 0」）。
        # 这里把 0 / 非法 / 越界的值修回 INPUT_TYPES 的默认，并夹在控件声明的
        # 范围里（64~4096）。前端 onConfigure 也会修，但后端再兜一层：
        # 工作流可能是别处存进来、迁移没跑过的。
        def _clamp_frame(v, dflt):
            try:
                n = int(v)
            except (TypeError, ValueError):
                return dflt
            return min(max(n, 64), 4096)

        W = _clamp_frame(frame_w, 832)
        H = _clamp_frame(frame_h, 1216)

        # 姿态数据有三个来源，优先级是明确的（2026-11-30 需求 1 起）：
        #
        #   ① pose_json —— 导演台界面里摆好、勾了「加入输出」的那份。
        #      它是用户**显式动作**的产物，永远优先。
        #   ② image_in  —— 节点上接进来的照片，在这里就地识别。
        #      用户接了图就是想看这张图的姿势，所以它压过 pose_in。
        #   ③ pose_in   —— 节点外识别好的姿态 JSON（任何输出姿态数据的节点）。
        #
        # 三级都拿不到才出黑图 —— 那时是真的没人告诉它该摆什么姿势。

        def _from_json(raw, tag):
            """解析一份姿态 JSON。坏数据静默跳过，不打断其它来源。"""
            if not raw:
                return []
            try:
                return _as_shots(json.loads(raw))
            except Exception as e:                   # noqa: BLE001
                print("[图像导演台] %s解析失败：%s" % (tag, e))
                return []

        shots, origin = [], ""

        # ① 导演台里摆好的姿势
        shots = _from_json(pose_json, "导演台里摆好的姿势")
        if shots:
            origin = "导演台里摆好的姿势"

        # ② 接进来的图片，节点内识别
        if not shots and image_in is not None:
            try:
                shots = _as_shots(_detect_from_image(image_in))
                if shots:
                    origin = "节点上接入的图片（已自动识别）"
                else:
                    print("[图像导演台] 这张图里没识别到人 —— 换一张，或在导演台里手摆。")
            except Exception as e:                   # noqa: BLE001
                # 识别失败绝不能把整条队列打断：退回下一级来源，最后出占位图。
                print("[图像导演台] 图片识别失败（%s）：%s"
                      % (type(e).__name__, str(e)[:200]))

        # ③ 外部连进来的姿态 JSON
        if not shots:
            shots = _from_json(pose_in, "上游连过来的姿态数据")
            if shots:
                origin = "上游连过来的姿态数据"

        if not shots:
            print("[图像导演台] 还没有姿态数据 —— 三选一：\n"
                  "  · 点节点上的「打开导演台」摆个姿势（或点一张场景卡片）\n"
                  "  · 把照片接到 image_in 口，节点会自己识别\n"
                  "  · 把节点外识别好的姿态 JSON 接到 pose_in 口")
            return (_placeholder(W, H), _placeholder(W, H))

        # 用的是别处来的数据就说明一声 —— 否则用户会纳闷
        # 「我明明没摆过姿势，怎么出图了」。
        if origin != "导演台里摆好的姿势":
            print("[图像导演台] 用%s出图（%d 个方案）。这条路线只出 2D 骨架图；"
                  "要人偶图或可编辑姿势，请打开导演台摆好再勾「加入输出」。"
                  % (origin, len(shots)))

        # 画幅以节点上的控件为准（关键点会按比例缩放到这个尺寸）。
        # 勾了几张方案就画几张，拼成一个 batch 一起往下游送。
        imgs = [render_openpose(s, W, H) for s in shots]
        # 人偶图（第 4 个输出）：和骨架图**逐张对齐**，勾几张就是几路。
        # 缺文件就把这一张的骨架图顶上去 —— 下游拿到的东西至少还有内容，
        # 不会因为「缓存没了」整条链路崩掉。
        dolls = []
        miss = 0
        for i, s in enumerate(shots):
            d = _load_doll(s.get("dollPng") if isinstance(s, dict) else None, W, H)
            if d is None:
                miss += 1
                d = _to_tensor(imgs[i])
            dolls.append(d)
        if miss:
            print("[图像导演台] %d/%d 张人偶图没找到（保存方案时没渲出来，或者 "
                  "input/_buchi_doll 被清了）—— 这几张退回骨骼图。" % (miss, len(dolls)))
        doll_batch = dolls[0] if len(dolls) == 1 else torch.cat(dolls, dim=0)
        if len(imgs) == 1:
            batch = _to_tensor(imgs[0])
        else:
            batch = torch.cat([_to_tensor(im) for im in imgs], dim=0)
            print("[图像导演台] 批量出图 %d 张骨架图。"
                  "下游的 batch_size 要设成一样多，否则会静默只用第一张。" % len(imgs))

        return (batch, doll_batch)


# ═══════════════════════════════════════════════════════════════════
#  HTTP 路由：给导演台浮层用
# ═══════════════════════════════════════════════════════════════════
# 2026-11-30 需求 1：识别能力已恢复，两条路并存 ——
#   节点侧 image_in（跑工作流时自动识别） + 下面这条 detect_pose 路由（浮层里点一下）。
#   2026-11-20 第97轮 WP1 曾经把两条都拆掉过，现已加回。
#
# 为什么走 HTTP 而不是做成节点
# ---------------------------
# 识别是「点开导演台时顺手做的事」，不是工作流里的一步。做成节点的话
# 用户得手动连线、单独跑一次、再把结果搬回卡片里，反而更绕。
# 所以前端把图发过来、这里跑完直接把关键点还回去，用户点一下就看到结果。
#
# ⚠️ SAM 3D Body 推理**不能**在事件循环里直接跑 —— 它会调 `load_models_gpu`
# 做几十秒的显存搬运与换页，直接把整个 ComfyUI 界面冻住。所以走线程池。
# 前端也刻意**一张图一个请求**，这样进度条是自然推进的，不用额外做服务端进度推送。

def _register_routes():
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception as e:                                 # noqa: BLE001
        print("[图像导演台] 没能注册路由（不影响节点本身）：%s" % e)
        return

    if not getattr(PromptServer, "instance", None):
        return
    routes = PromptServer.instance.routes

    # ── 前端资源：**必须 no-store** ───────────────────────────────────
    # 为什么不用 ComfyUI 自带的 /extensions：
    #   那边只回 `Etag` + `Last-Modified`，**没有 Cache-Control**。浏览器对这个组合
    #   会走「启发式缓存」—— 在 (now − Last-Modified) × 10% 的时长内**根本不发请求**，
    #   于是改了 .mjs 用户刷新也看不到。
    #   2026-10-31 两次都被它坑：「人偶换石膏了但看着没换」「底部图库要真人图却还是
    #   三维渲染图」。实测 /extensions 下的 app.mjs 响应头确实没有 no-store，
    #   而 .js 有 —— 所以只有 .mjs 这一族会卡住。
    # 这里自己发一份，一律 no-store；顺带把 .mjs 的 MIME 写死
    #   （Windows 上 mimetypes 猜不出 .mjs，回 octet-stream 时 ES module 会直接拒载）。
    _UI_ROOT = os.path.realpath(
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "ui"))
    _MIME = {
        ".mjs": "text/javascript; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".bin": "application/octet-stream",
        ".woff2": "font/woff2",
    }

    @routes.get("/buchi_director/ui/{tail:.*}")
    async def _ui_static(request):
        tail = (request.match_info.get("tail") or "").lstrip("/")
        path = os.path.realpath(os.path.join(_UI_ROOT, tail.replace("/", os.sep)))
        # 目录穿越护栏：解析后必须仍在 web/ui 之内
        if not (path == _UI_ROOT or path.startswith(_UI_ROOT + os.sep)):
            raise web.HTTPForbidden()
        if not os.path.isfile(path):
            raise web.HTTPNotFound()
        with open(path, "rb") as f:
            body = f.read()
        return web.Response(body=body, headers={
            "Content-Type": _MIME.get(os.path.splitext(path)[1].lower(),
                                      "application/octet-stream"),
            "Cache-Control": "no-store, no-cache, must-revalidate",
        })

    try:
        import asyncio
        import base64
        import traceback

        from . import sam3d_backend
    except Exception as e:                                 # noqa: BLE001
        print("[图像导演台] 没能注册识别路由（不影响节点本身）：%s" % e)
        return

    @routes.get("/buchi_director/status")
    async def _status(request):                            # noqa: ARG001
        return web.json_response(sam3d_backend.status())

    # ═══════════ 动作库「替换」：覆盖值单独存盘（2026-11-03）═══════════
    # 为什么不直接改 web/ui/gallery_poses.mjs：
    #   那个文件由 build_gallery_233.mjs 自动生成，文件头写着「自动产出，勿手改」，
    #   下次重新识别 233 张会整段重写，用户的改动会被无声冲掉。
    # 所以覆盖值单独存 data/gallery_overrides.json，前端启动时合并进内存的图库数组。
    # 原卡数据永远留在 gallery_poses.mjs 里 ⇒ 「还原原厂」只是删掉这条覆盖。
    _GAL_OV = buchi_data.resolve("data", "gallery_overrides.json", legacy="data")

    def _gal_read():
        """读覆盖表。文件不存在 / 坏了 / 结构不对 → 一律当空表，绝不让 UI 起不来。"""
        try:
            with open(_GAL_OV, "r", encoding="utf-8") as f:
                d = json.load(f)
            if isinstance(d, dict) and isinstance(d.get("items"), dict):
                return d
        except FileNotFoundError:
            pass
        except Exception as e:                             # noqa: BLE001
            print("[图像导演台] 覆盖表读取失败（按空表处理）：%s" % e)
        return {"version": 1, "items": {}}

    @routes.get("/buchi_director/gallery_override")
    async def _gal_get(request):                           # noqa: ARG001
        d = _gal_read()
        return web.json_response({"ok": True, "version": d.get("version", 1),
                                  "updated": d.get("updated", ""),
                                  "items": d["items"]})

    @routes.post("/buchi_director/gallery_override")
    async def _gal_post(request):
        """写入 / 删除一条覆盖。

        body: {"id": 卡id, "item": {...}}  → 覆盖（整套：动作+镜头）
              {"id": 卡id, "delete": true} → 还原原厂（删这条覆盖）
        """
        import glob as _glob
        import shutil as _shutil
        import time as _time
        try:
            body = await request.json()
        except Exception:                                  # noqa: BLE001
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)

        cid = str(body.get("id") or "").strip()
        if not cid:
            return web.json_response({"ok": False, "error": "缺少卡 id"}, status=400)
        if len(cid) > 120:
            return web.json_response({"ok": False, "error": "卡 id 太长"}, status=400)

        d = _gal_read()
        items = d["items"]
        deleted = bool(body.get("delete"))
        if deleted:
            items.pop(cid, None)
        else:
            it = body.get("item")
            if not isinstance(it, dict):
                return web.json_response({"ok": False, "error": "item 必须是对象"}, status=400)
            it = dict(it)
            it["at"] = _time.strftime("%Y-%m-%d %H:%M:%S")
            items[cid] = it
        d["version"] = 1
        d["updated"] = _time.strftime("%Y-%m-%d %H:%M:%S")

        try:
            os.makedirs(os.path.dirname(_GAL_OV), exist_ok=True)
            # 改之前先备份（只留最近 8 份，别把盘塞满）
            if os.path.isfile(_GAL_OV):
                try:
                    _shutil.copy2(_GAL_OV, _GAL_OV + ".bak-" + _time.strftime("%Y%m%d%H%M%S"))
                    for old in sorted(_glob.glob(_GAL_OV + ".bak-*"))[:-8]:
                        os.remove(old)
                except Exception:                          # noqa: BLE001
                    pass
            # 原子写：先写 .tmp 再 replace，中途崩不会留下半个 json
            tmp = _GAL_OV + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(d, f, ensure_ascii=False, indent=1)
            os.replace(tmp, _GAL_OV)
        except Exception as e:                             # noqa: BLE001
            return web.json_response({"ok": False, "error": "写入失败：%s" % e}, status=500)

        print("[图像导演台] 动作库%s：%s（现共 %d 条覆盖）"
              % ("还原" if deleted else "替换", cid, len(items)))
        return web.json_response({"ok": True, "id": cid, "deleted": deleted,
                                  "count": len(items), "updated": d["updated"]})

    # ── 库管理（2026-11-03）─────────────────────────────────────────────
    # 「库管理」要改的东西**不能写回 gallery_poses.mjs / data.mjs** ——
    # 这两个文件一个由 build_gallery_233.mjs 自动生成、一个是手写数据表，
    # 下次重跑识别会整段重写，用户改的名字和分类会被无声冲掉。
    # 所以元数据（改名 / 改分类 / 删除标记 / 新建的卡 / 分类改名）单独存
    # data/library.json；卡片的动作内容覆盖仍然走 gallery_overrides.json。
    # 「还原原厂」= 两个文件里该卡对应的条目都删掉，源数据本来就没动过。
    _LIB_META = buchi_data.resolve("data", "library.json", legacy="data")
    def _lib_read():
        """读库元数据。文件缺失 / 坏了 / 结构不对 → 一律当空表，绝不让 UI 起不来。"""
        d = None
        try:
            with open(_LIB_META, "r", encoding="utf-8") as f:
                d = json.load(f)
        except FileNotFoundError:
            pass
        except Exception as e:                             # noqa: BLE001
            print("[图像导演台] 库元数据读取失败（按空表处理）：%s" % e)
        if not isinstance(d, dict):
            d = {}
        out = {"version": 1, "updated": d.get("updated", ""), "cards": {},
               "cats": {"action": {}, "camera": {}},
               "extra": {"action": [], "camera": []},
               "custom": {"action": [], "camera": []}}
        if isinstance(d.get("cards"), dict):
            out["cards"] = d["cards"]
        for seg in ("cats",):
            src = d.get(seg)
            if isinstance(src, dict):
                for k in ("action", "camera"):
                    if isinstance(src.get(k), dict):
                        out[seg][k] = src[k]
        for seg in ("extra", "custom"):
            src = d.get(seg)
            if isinstance(src, dict):
                for k in ("action", "camera"):
                    if isinstance(src.get(k), list):
                        out[seg][k] = src[k]
        return out

    def _lib_write(d):
        import glob as _glob
        import shutil as _shutil
        import time as _time
        d["version"] = 1
        d["updated"] = _time.strftime("%Y-%m-%d %H:%M:%S")
        os.makedirs(os.path.dirname(_LIB_META), exist_ok=True)
        if os.path.isfile(_LIB_META):
            try:
                _shutil.copy2(_LIB_META, _LIB_META + ".bak-" + _time.strftime("%Y%m%d%H%M%S"))
                for old in sorted(_glob.glob(_LIB_META + ".bak-*"))[:-8]:
                    os.remove(old)
            except Exception:                              # noqa: BLE001
                pass
        tmp = _LIB_META + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        os.replace(tmp, _LIB_META)

    def _short(v, n):
        """限长字符串，去首尾空白；不是字符串就返回 None（当没传）。"""
        if not isinstance(v, str):
            return None
        return v.strip()[:n]

    @routes.get("/buchi_director/library")
    async def _lib_get(request):                           # noqa: ARG001
        d = _lib_read()
        return web.json_response({"ok": True, **d})

    @routes.post("/buchi_director/library")
    async def _lib_post(request):
        """库管理的全部写操作都走这一个口子（一次一 op，都返回整份文档）。

        {"op":"card","id":…,"patch":{"name":…,"g":…,"del":…}}  改名 / 改分类 / 软删
        {"op":"reset","id":…,"gal":true}                       还原原厂（连动作覆盖一起清）
        {"op":"catRename","lib":"action","from":…,"to":…}      分类改名
        {"op":"catNew","lib":"action","name":…}                新建分类
        {"op":"catDel","lib":"action","name":…}                删分类（只删空的）
        {"op":"customAdd","lib":"action","item":{…}}           当前状态存为新卡
        {"op":"customDel","lib":"action","id":…}               删掉自己新建的卡
        """
        import time as _time
        try:
            body = await request.json()
        except Exception:                                  # noqa: BLE001
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"ok": False, "error": "请求体必须是对象"}, status=400)

        op = _short(body.get("op"), 20) or ""
        lib = _short(body.get("lib"), 10) or "action"
        if lib not in ("action", "camera"):
            return web.json_response({"ok": False, "error": "lib 只能是 action / camera"}, status=400)

        d = _lib_read()
        cid = _short(body.get("id"), 120) or ""

        if op == "card":
            if not cid:
                return web.json_response({"ok": False, "error": "缺少卡 id"}, status=400)
            patch = body.get("patch")
            if not isinstance(patch, dict):
                return web.json_response({"ok": False, "error": "patch 必须是对象"}, status=400)
            cur = d["cards"].get(cid) or {}
            changed = False
            if "name" in patch:
                nm = _short(patch.get("name"), 60)
                if nm == "":
                    cur.pop("name", None)
                elif nm:
                    cur["name"] = nm
                changed = True
            if "g" in patch:
                g = _short(patch.get("g"), 40)
                if g == "":
                    cur.pop("g", None)
                elif g:
                    cur["g"] = g
                changed = True
            if "del" in patch:
                if patch.get("del"):
                    cur["del"] = True
                else:
                    cur.pop("del", None)
                changed = True
            if changed:
                cur["at"] = _time.strftime("%Y-%m-%d %H:%M:%S")
            if cur:
                d["cards"][cid] = cur
            else:
                d["cards"].pop(cid, None)          # 三项都清空 = 这条卡回到原厂

        elif op == "reset":
            if not cid:
                return web.json_response({"ok": False, "error": "缺少卡 id"}, status=400)
            d["cards"].pop(cid, None)
            if body.get("gal"):
                g = _gal_read()
                if cid in g["items"]:
                    del g["items"][cid]
                    g["updated"] = _time.strftime("%Y-%m-%d %H:%M:%S")
                    try:
                        os.makedirs(os.path.dirname(_GAL_OV), exist_ok=True)
                        tmp = _GAL_OV + ".tmp"
                        with open(tmp, "w", encoding="utf-8") as f:
                            json.dump(g, f, ensure_ascii=False, indent=1)
                        os.replace(tmp, _GAL_OV)
                    except Exception as e:                 # noqa: BLE001
                        return web.json_response({"ok": False,
                                                  "error": "动作覆盖清理失败：%s" % e}, status=500)

        elif op == "catRename":
            src = _short(body.get("from"), 40) or ""
            dst = _short(body.get("to"), 40) or ""
            if not src or not dst:
                return web.json_response({"ok": False, "error": "分类名不能为空"}, status=400)
            if dst in d["cats"][lib].values() or (
                    dst in d["cats"][lib] and d["cats"][lib][dst] == src):
                return web.json_response({"ok": False, "error": "已经有同名分类了"}, status=400)
            # 链式改名要落到**最初的名字**上，否则「站姿→A→B」只会记住 A→B，
            # 卡片上写着的还是「站姿」，改完没反应。
            root = src
            for k, v in d["cats"][lib].items():
                if v == src:
                    root = k
                    break
            d["cats"][lib][root] = dst
            # 用户新建的分类也要跟着改名
            ex = d["extra"][lib]
            if src in ex:
                ex[ex.index(src)] = dst
            for k in [k for k, v in d["cats"][lib].items() if v == dst and k != root]:
                del d["cats"][lib][k]

        elif op == "catNew":
            nm = _short(body.get("name"), 40) or ""
            if not nm:
                return web.json_response({"ok": False, "error": "分类名不能为空"}, status=400)
            if nm in d["extra"][lib] or nm in d["cats"][lib] or nm in d["cats"][lib].values():
                return web.json_response({"ok": False, "error": "已经有同名分类了"}, status=400)
            d["extra"][lib].append(nm)

        elif op == "catDel":
            nm = _short(body.get("name"), 40) or ""
            d["extra"][lib] = [x for x in d["extra"][lib] if x != nm]
            # 不能真删键：内置分类（站姿/坐姿/景别…）的名字写在 data.mjs 里，
            # 后端删了它下次刷新又冒出来。改成留一个空串标记 = 「用户隐藏了这个分类」，
            # 前端 applyLibraryMeta 见到空串就从分类条里拿掉。
            root = nm
            for k, v in d["cats"][lib].items():
                if v == nm:
                    root = k
                    break
            d["cats"][lib][root] = ""

        elif op == "setData":
            if not cid:
                return web.json_response({"ok": False, "error": "缺少卡 id"}, status=400)
            it = body.get("item")
            if not isinstance(it, dict):
                return web.json_response({"ok": False, "error": "item 必须是对象"}, status=400)
            cur = d["cards"].get(cid) or {}
            cur["data"] = it
            cur["at"] = _time.strftime("%Y-%m-%d %H:%M:%S")
            d["cards"][cid] = cur

        elif op == "customAdd":
            it = body.get("item")
            if not isinstance(it, dict):
                return web.json_response({"ok": False, "error": "item 必须是对象"}, status=400)
            it = dict(it)
            # 带 id 的 = 更新已有自建卡（替换内容，名字/分类/创建时间保持）
            old = _short(it.get("id"), 40) or ""
            arr = d["custom"][lib]
            k = next((i for i, x in enumerate(arr) if x.get("id") == old), -1) if old else -1
            if k >= 0:
                keep = {kk: arr[k][kk] for kk in ("id", "n", "g", "at") if kk in arr[k]}
                arr[k] = {**it, **keep}
                cid = old
            else:
                it.pop("id", None)
                it["id"] = "u%d" % int(_time.time() * 1000)
                it["at"] = _time.strftime("%Y-%m-%d %H:%M:%S")
                arr.append(it)
                cid = it["id"]

        elif op == "customDel":
            if not cid:
                return web.json_response({"ok": False, "error": "缺少卡 id"}, status=400)
            before = len(d["custom"][lib])
            d["custom"][lib] = [x for x in d["custom"][lib] if x.get("id") != cid]
            if len(d["custom"][lib]) == before:
                return web.json_response({"ok": False, "error": "没有这张自定义卡"}, status=404)

        else:
            return web.json_response({"ok": False, "error": "不认识的 op：%s" % op}, status=400)

        try:
            _lib_write(d)
        except Exception as e:                             # noqa: BLE001
            return web.json_response({"ok": False, "error": "写入失败：%s" % e}, status=500)
        print("[图像导演台] 库管理 %s：%s（卡元数据 %d 条 / 自建 %d 条）"
              % (op, cid or lib, len(d["cards"]),
                 len(d["custom"]["action"]) + len(d["custom"]["camera"])))
        return web.json_response({"ok": True, "id": cid, **d})

    @routes.post("/buchi_director/save_doll")
    async def _save_doll(request):
        """前端渲好的人偶图落盘 → input/_buchi_doll/<name>.png。

        为什么落 input 而不是 temp：temp 会被 ComfyUI 定期清理，
        而这些文件是**工作流的一部分**（重跑队列时要靠它出图），清掉就退化。
        名字由前端按内容哈希算好，同一个姿势永远同名 ⇒ 不会无限增长。
        """
        try:
            body = await request.json()
        except Exception:                                  # noqa: BLE001
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)

        raw = body.get("png") or ""
        if isinstance(raw, str) and raw.startswith("data:"):     # 容忍 data URL 前缀
            raw = raw.split(",", 1)[-1]
        if not raw:
            return web.json_response({"ok": False, "error": "没有收到图片数据"}, status=400)

        name = os.path.basename(str(body.get("name") or ""))
        name = re.sub(r"[^A-Za-z0-9_.-]", "", name) or "doll"
        if not name.lower().endswith(".png"):
            name += ".png"

        try:
            buf = base64.b64decode(raw, validate=False)
        except Exception as e:                             # noqa: BLE001
            return web.json_response({"ok": False, "error": "base64 解不开：%s" % e}, status=400)

        d = _doll_dir()
        if not d:
            return web.json_response({"ok": False, "error": "找不到 ComfyUI 的 input 目录"}, status=500)

        try:
            os.makedirs(d, exist_ok=True)
            # 先写 .part 再 rename：队列那边可能同时在读旧文件，
            # 直接写会读到半个 PNG（PIL 会抛 "image file is truncated"）。
            path = os.path.join(d, name)
            tmp = path + ".part"
            with open(tmp, "wb") as f:
                f.write(buf)
            os.replace(tmp, path)
        except Exception as e:                             # noqa: BLE001
            traceback.print_exc()
            return web.json_response({"ok": False, "error": "写文件失败：%s" % e}, status=500)

        return web.json_response({"ok": True, "name": name, "bytes": len(buf)})

    # ═══════════ 照片 → 姿态（2026-11-30 需求 1 恢复） ═══════════
    # 2026-11-20 第 97 轮 WP1 拆掉过这条路，现在连着节点的 image_in 输入口一起加回来。
    # 和 run() 里的 image_in 识别走**同一个** sam3d_backend.estimate()，
    # 所以浮层识别出来的结构和节点内部识别出来的完全一样。
    #
    # 为什么还留这条 HTTP 路由（节点已经有 image_in 了）：
    #   浮层里的「读取上游图片 / 重新识别」需要**一张一张**地把图发给后端并立刻看到
    #   缩略图，那不是一个工作流步骤。做成节点的话用户得连线、单独跑、再搬回来。
    #
    # ⚠️ SAM 3D Body 推理会调 load_models_gpu 做几十秒显存搬运，**不能**在事件循环里
    # 直接跑（会把整个 ComfyUI 界面冻住），所以丢线程池；前端也刻意一张图一个请求。

    @routes.post("/buchi_director/detect_pose")
    async def _detect_pose(request):
        """body: {"image": base64, "name":…, "src":…, "fov": 0}
        → {"ok": true, "pose": {"w","h","people":[…]}}
        """
        try:
            body = await request.json()
        except Exception:                                  # noqa: BLE001
            return web.json_response({"ok": False, "error": "请求体不是合法 JSON"}, status=400)

        raw = body.get("image") or ""
        if isinstance(raw, str) and raw.startswith("data:"):    # 容忍 data URL 前缀
            raw = raw.split(",", 1)[-1]
        if not raw:
            return web.json_response({"ok": False, "error": "没有收到图片数据"}, status=400)

        try:
            buf = base64.b64decode(raw, validate=False)
        except Exception as e:                             # noqa: BLE001
            return web.json_response({"ok": False, "error": "base64 解不开：%s" % e}, status=400)
        if not buf:
            return web.json_response({"ok": False, "error": "图片是空的"}, status=400)

        try:
            fov = float(body.get("fov") or 0.0)
        except (TypeError, ValueError):
            fov = 0.0

        # 传**原始字节**而不是 PIL：后端要靠 EXIF 反解焦距，PIL 重编码会把 EXIF 丢掉。
        loop = asyncio.get_running_loop()
        try:
            det = await loop.run_in_executor(
                None, lambda: sam3d_backend.estimate(buf, fov=fov))
        except Exception as e:                             # noqa: BLE001
            traceback.print_exc()
            return web.json_response(
                {"ok": False, "error": "识别失败：%s: %s" % (type(e).__name__, str(e)[:160])},
                status=500)

        n = len((det or {}).get("people") or [])
        print("[图像导演台] 识别完成：%s（%d 人）"
              % (body.get("src") or body.get("name") or "图片", n))
        return web.json_response({"ok": True, "pose": det})

    print("[图像导演台] 路由已就绪（含文档静态资源 / 库管理 / save_doll / detect_pose）")


_register_routes()

