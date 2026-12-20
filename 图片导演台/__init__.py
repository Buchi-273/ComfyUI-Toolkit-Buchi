# -*- coding: utf-8 -*-
"""
Image Director-Buchi（图像导演台）
=================================

定位
----
ComfyUI 人物姿态 / 动作 / 站位 / 镜头控制节点。给 AI 漫剧和分镜制作用：
摆好姿势 → 存成场景 → 输出 OpenPose 骨架图（可直接喂 ControlNet）+ 姿态 JSON。

对外只有一个节点
----------------
「不吃谢谢😊-图像导演台」。2026-11-20 第97轮 WP1 起职责拆分：
节点内只编辑自有 233 张姿势库、不读取也不识别上传图片；
姿势识别在节点外完成，识别结果从 pose_in 传入。
（2026-11-30 需求 1 起 image_in 输入口与 /buchi_director/detect_pose 路由已恢复，
  见 nodes.py；照片可接 image_in 由节点内部识别，也可由浮层路由识别后走 pose_in。）

代码分两块
----------
- 后端（本目录）：`nodes.py` —— 节点本体，把前端算好的 2D 关键点画成骨架图；
  `sam3d_backend.py` —— 识别引擎（SAM 3D Body，ComfyUI 0.42+ 核心内置）；
  `person_detect.py` —— 只负责「图里有几个人、各在哪」（yolox，纯 CPU）。
- 前端（`web/`）：节点上的卡片区 + 一个全屏「导演台」浮层。
  浮层里是三维人偶，可以拖关节摆姿势、套动作预设、调手部。

为什么关键点在前端算
--------------------
浮层里看到的人偶和最终出图的骨架必须**逐像素对得上**，否则「所见即所得」是假的。
所以 2D 投影只在浮层里算一次，后端只负责照着坐标画线画点 ——
前后端不可能算出两套不一样的结果。

安装位置
--------
工具箱二级目录：ComfyUI/custom_nodes/ComfyUI-Toolkit-Buchi/图片导演台/
中文目录名可改，插件 ID 与节点类型不变；不写死任何本机绝对路径。

只用 ComfyUI 已装好的依赖（torch / numpy / PIL）+ Python 标准库，
不装新包、不改系统环境、不改其它插件。
"""

from .nodes import ImageDirectorBuchi

NODE_CLASS_MAPPINGS = {
    "ImageDirectorBuchi": ImageDirectorBuchi,
}

# 菜单里显示的名字。统一「不吃谢谢😊-」前缀，和本机其它自研插件保持一致。
# 结尾带（Buchi）：节点搜索框里输入 buchi 或 不吃 都能搜到。
NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageDirectorBuchi": "不吃谢谢😊-图像导演台（Buchi）",
}

# 前端扩展目录。注意：JS 必须放在 web/js/ 子目录下，
# 放 web/ 根目录不会被前端的 /extensions 接口列出，扩展会静默不加载。
WEB_DIRECTORY = "./web"

# --------------------------------------------------------------------------- 启动自检
# 2026-11-30：模型不随包分发，不能让用户装完、点开姿势识别才发现用不了。
# 只做「文件在不在」的轻量探测（不加载 2.83GB 权重），启动日志直接给结论。
try:
    from . import sam3d_backend as _sam3d  # noqa: PLC0415
    _st = _sam3d.status()
    # flush=True：stdout 重定向到日志文件时是块缓冲，不刷新的话用户
    # 在 ComfyUI 进程运行期间根本看不到这行提示（实测踩到过）。
    if _st.get("ok"):
        print("[图像导演台] 姿势识别就绪：%s（已加载=%s）"
              % (_st.get("file"), _st.get("loaded")), flush=True)
    else:
        print("[图像导演台] ⚠ 姿势识别不可用：%s"
              % str(_st.get("reason", "未知原因")).splitlines()[0], flush=True)
        print("[图像导演台]   获取/安装/检测方式见 README「模型要求与安装」；"
              "自检接口 GET /buchi_director/status", flush=True)
except Exception as _e:  # noqa: BLE001  自检失败绝不影响节点加载
    print("[图像导演台] 姿势识别自检跳过：%s" % _e, flush=True)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
