# -*- coding: utf-8 -*-
"""
node_image_batch.py
===================
节点3「不吃谢谢😊-图片批量加载」

双向节点
--------
作为**输入端**：可以接上游产出的图片（「输入图片」口），也可以点「运行前端」
只跑本节点前面的工作流，把产出的图收进卡片框；还可以手动添加 / 拖拽。
作为**输出端**：把卡片里的图**逐张**往下送（输出图片 / 遮罩 / 图片文件名）。

关键设计
--------
- 输出**永远逐张**：由 card_index 决定输出卡片里的第几张。
  于是「图片文件名」永远是单个名字，卡号、导出命名永远对得上。
- card_index / cards_json 都是**输入**，值一变 ComfyUI 就会重新执行，
  不会出现"卡片换了图但下游还是旧图"的缓存问题。
- collect=True（前端「运行前端」按钮临时打开）：本次执行收到的上游图片
  落盘 + 写进收集缓存，前端执行完再拉走显示。
"""

import os
import time

import torch

from . import card_store
from . import image_tools as it
from . import pair_sync
from . import server_routes as routes

CATEGORY = "batch-Buchi"

# 「配对」口的专用类型 —— 必须与 node_text_batch.PAIR_TYPE 完全一致。
# 用专用类型（而不是 STRING）是为了让 ComfyUI 的连线校验只允许
# 「文本批量处理.配对 -> 图片批量加载.配对」这一种接法，不会被误接到普通文本口。
PAIR_TYPE = "TB_PAIR"

# 会话级"最近收过的图"指纹（2026-10-12）。
# 去重本来只看 cards_json，但批量循环里前端来不及把新收的卡片同步回
# cards_json，下一轮提交时同一张图会被当新图重复收、重复落盘。
# 服务端存储（collect_fps）被前端取走后也会空，所以再加这一层进程内兜底：
# 本进程收过的 fp 都记着，重启 ComfyUI 才清空。
#
# ⚠ 2026-10-14 改成**按节点分开记**。原来是一个全局集合：任何一个节点收过的图，
#   别处再收到同一张也一并被当"重复"跳过。逐张处理时这正好会坏事 —— 一条链上
#   "同一张像素"完全可能连着经过两个「图片批量加载」（上一级透传下来的就是它），
#   结果第二个节点一张都收不到、卡片框永远空着（用户报的"207 / 218 收不到图"）。
#   按节点分袋后，"跨轮次的兜底去重"照旧生效，只是不再跨节点互相挡。
_SEEN_FPS = {}          # {节点 id: {fp: True}}
_SEEN_FPS_MAX = 2000    # 每个节点最多记多少张


def _seen_fps_of(node_id):
    """某个节点"本进程收过的"内容指纹（跨轮次去重兜底用）。"""
    return set((_SEEN_FPS.get(str(node_id)) or {}).keys())


def _seen_fp_add(node_id, fp):
    fp = str(fp or "")
    if not fp:
        return
    bag = _SEEN_FPS.setdefault(str(node_id), {})
    bag[fp] = True
    if len(bag) > _SEEN_FPS_MAX:
        for k in list(bag.keys())[: _SEEN_FPS_MAX // 2]:
            bag.pop(k, None)


def seen_fps_reset(node_id, fps):
    """
    把某个节点"本进程收过的指纹"**重置**成给定的一批。

    为什么需要它（2026-10-14）：``_SEEN_FPS`` 是"本进程收过的都记着"，卡片被
    删掉之后那个指纹**还留在里面** —— 于是"删掉一张再点运行前端，把这张单独
    收回来"永远收不回来（被当重复跳过了）。前端每次点「运行前端」之前，用**当前
    卡片框里的指纹**重新对齐一次，删掉的图就被"忘掉"了。

    只在**开跑前**调一次：跑起来之后 ``_SEEN_FPS`` 照旧自己累积，批量循环里
    "前端来不及同步卡片"的那层兜底去重不受影响。
    """
    bag = _SEEN_FPS.setdefault(str(node_id), {})
    bag.clear()
    for fp in (fps or []):
        s = str(fp or "")
        if s:
            bag[s] = True


def _placeholder_image():
    """没图时的占位（1×64×64×3 全黑），避免返回 None 让下游炸掉。"""
    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


# ---------------------------------------------------------------------------
# UI 输出（2026-10-14 补）
# ---------------------------------------------------------------------------
# 「媒体资产 → 已生成」和「任务历史」里那张缩略图，**都来自"任务记录里节点上报的
# UI 输出"** —— 前端走的是 services/jobOutputCache（job.outputs.images），
# **既不读 assets 数据库，也不按目录扫**。
#
# 换句话说：图存在 input 还是 output、有没有开 --enable-assets，都不影响这两处；
# 只有"节点有没有把产出的图连同文件名/目录类型报给 ComfyUI"才决定看不看得见。
# 官方 PreviewImage 之所以"不保存也能在资产库里看到"，就是因为它返回了 ui.images
# （type="temp"）。本节点以前只 return 三个值、没有 ui，所以：
#   · 媒体资产「已生成」里找不到 → 用户 2026-10-14 报的
#   · 任务历史条目没有缩略图
# 下面这两个小工具负责把"这次落盘的图"包成 ComfyUI 认识的 ui 结构。
# ---------------------------------------------------------------------------
def _ui_images(entries):
    """
    把 ``[(绝对路径, 文件名), ...]`` 转成 ``ui.images`` 的条目列表。

    目录类型（input / temp / output）按文件实际落在哪儿推断 —— 前端要靠这个
    去 /view 取图（type 传错就取不到）。
    """
    bases = []
    for getter, kind in ((getattr(it, "input_dir", None), "input"),
                         (getattr(it, "temp_dir", None), "temp"),
                         (getattr(it, "output_dir", None), "output")):
        if getter is None:
            continue
        try:
            bases.append((os.path.abspath(getter()), kind))
        except Exception:                              # noqa: BLE001
            pass

    out = []
    for path, name in (entries or []):
        try:
            p = os.path.abspath(str(path or ""))
            if not p or not os.path.isfile(p):
                continue
            for base, kind in bases:
                if p != base and not p.startswith(base + os.sep):
                    continue
                sub = os.path.dirname(os.path.relpath(p, base)).replace("\\", "/")
                out.append({
                    "filename": str(name or os.path.basename(p)),
                    "subfolder": "" if sub in ("", ".") else sub,
                    "type": kind,
                })
                break
        except Exception:                              # noqa: BLE001
            pass
    return out


def _card_entries(cards):
    """把卡片列表转成 ``[(路径, 文件名), ...]``（给 _ui_images 用）。"""
    return [(c.get("path"), c.get("name"))
            for c in (cards or []) if isinstance(c, dict)]


def _with_ui(result, entries):
    """
    有图就把返回值包成 ``{"ui": {"images": [...]}, "result": (...)}``；
    没图（占位图 / 空跑）维持原来的三元组 —— 不上报，免得多出一堆占位图记录。
    """
    imgs = _ui_images(entries)
    if not imgs:
        return result
    return {"ui": {"images": imgs}, "result": result}


def _placeholder_mask():
    return torch.zeros((1, 64, 64), dtype=torch.float32)


def _tensor_fp(t):
    """
    给一张 IMAGE 张量算**内容指纹**（同一张图永远得到同一串，不同图基本不会撞）。

    用途：自动收图时判断"这张上游图卡片框里是不是已经有了"。
    和"文件 md5"不同 —— 这个在**存盘前**就能算，所以能在写文件之前就跳过重复，
    不会白存一堆一模一样的文件。
    """
    try:
        import hashlib
        a = t.detach().to(torch.float32).contiguous().cpu().numpy()
        return hashlib.md5(a.tobytes()).hexdigest()
    except Exception:
        return ""


def _stack(tensors):
    """
    把一串 IMAGE 张量合成一个 batch（收集模式用）。
    尺寸不一致时退化成第一张 —— 收集模式只是"把上游的图收下来"，
    不该因为上游产出尺寸混杂就把整条链打断。
    """
    tensors = [t for t in (tensors or []) if t is not None]
    if not tensors:
        return _placeholder_image()
    if len(tensors) == 1:
        return tensors[0]
    try:
        return torch.cat(tensors, dim=0)
    except Exception:
        print("[batch-Buchi 图片] 上游产出的图片尺寸不一致，收集时只保留第一张。")
        return tensors[0]


def _load_image_tensor(path):
    """
    读磁盘上的图片 -> (IMAGE tensor[1,H,W,3], MASK tensor[1,H,W])。
    有 alpha 就用 1-alpha 当遮罩，没有 alpha 就是**全黑（全 0）**。失败返回 (None, None)。

    ⚠️ 2026-10-12 修正：没有 alpha 的分支原来给的是**全白（全 1）**，这是错的。
    必须严格对齐 ComfyUI 官方的遮罩约定（nodes.py 的 LoadImage）：
        · 有 alpha -> 1 - alpha
        · 没有 alpha -> torch.zeros  ← 官方是全 0，不是全 1
    用户踩到的坑（反馈"卡片里图的没了 / 识别不到原图"）就是这条：
    卡片是**不带 alpha 的 RGB 图** -> 遮罩输出全白 1 ->（102 那条链上的）
    JoinImageWithAlpha 内部做 `alpha = 1 - mask` -> 整张图变成**全透明** ->
    下游再一合成，RGB 也被抹成 0 -> 最后收下来的就是一张**纯黑 + 全透明**的图，
    看着就是"卡片是空的"。素材本身没问题，是这里把 alpha 链断了。
    而带 alpha（哪怕 alpha 全是 255）的图走的是 `1 - alpha` = 0，结果正确 ——
    所以这个 bug 只在"原图是没有透明通道的 JPG/RGB PNG"时发作，很难自己撞出来。
    """
    try:
        import numpy as np
        from PIL import Image, ImageOps
    except Exception:
        return None, None

    try:
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)

            alpha = None
            if has_alpha:
                rgba = im.convert("RGBA")
                alpha = np.asarray(rgba.split()[-1]).astype("float32") / 255.0
                rgb = rgba.convert("RGB")
            else:
                rgb = im.convert("RGB")

            arr = np.asarray(rgb).astype("float32") / 255.0
    except Exception:
        return None, None

    try:
        image = torch.from_numpy(arr)[None, ...]
        h, w = arr.shape[0], arr.shape[1]
        if alpha is not None:
            mask = torch.from_numpy((1.0 - alpha).astype("float32"))[None, ...]
        else:
            # 与官方 LoadImage 一致：没有 alpha 就是全 0（"没有要抠的地方"）
            mask = torch.zeros((1, h, w), dtype=torch.float32)
        return image, mask
    except Exception:
        return None, None


def _guess_upstream_filename(prompt, node_id):
    """
    尽量从上游节点里抠出「图片原始文件名」。
    最靠谱的是上游是官方 LoadImage（它的 image 参数就是原始文件名）；
    其它情况退化成"节点类型+时间戳"，绝不报错。
    """
    try:
        if not isinstance(prompt, dict) or not node_id:
            return ""
        node = prompt.get(str(node_id)) or {}
        ins = node.get("inputs") or {}
        # 「输入图片」是 2026-10-13 起的新名字；老工作流 / 直连 API 可能还是 image_in
        src = ins.get("输入图片")
        if src is None:
            src = ins.get("image_in")
        if not (isinstance(src, (list, tuple)) and len(src) == 2):
            return ""
        up = prompt.get(str(src[0])) or {}
        up_inputs = up.get("inputs") or {}
        cls = str(up.get("class_type") or "")

        # 官方 LoadImage：inputs.image 就是文件名
        if cls == "LoadImage":
            v = up_inputs.get("image")
            if isinstance(v, str) and v:
                return v

        # 通用启发式：在参数里找长得像文件名的字符串
        for key in ("image", "filename", "file", "path", "file_name", "name"):
            v = up_inputs.get(key)
            if isinstance(v, str) and v and os.path.splitext(v)[1].lower() in it.IMAGE_EXTS:
                return os.path.basename(v)
        return ""
    except Exception:
        return ""


class TXTBuchiImageBatch:
    """图片批量加载 / 逐张输出。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                # 2026-10-13 用户要求：输入口改中文名（原来叫 image_in）。
                # ★ 输入口名就是接口 key（前端提交时拿它当键），所以 run() 的形参
                #   名字必须跟着改成同一个中文名，否则后端收不到这张图。
                #   老工作流存的是旧名 image_in，前端 migratePortNames() 会在
                #   打开工作流时就地把槽改名为「输入图片」（只改名、不动连线）。
                "输入图片": ("IMAGE", {
                    "tooltip": "可选。接前面产出图片的节点（任何输出 IMAGE 的节点）。"
                               "上游跑完，图会自动收进下面的卡片框里显示。不接也能用。",
                }),
                "cards_json": ("STRING", {
                    "default": "[]",
                    "multiline": False,
                    "dynamicPrompts": False,
                    "tooltip": "（内部字段）卡片数据，由插件界面自动维护，不用手改。",
                }),
                "card_index": ("INT", {
                    "default": 0, "min": 0, "max": 999999, "step": 1,
                    "tooltip": "（内部字段）输出卡片里的第几张（从 0 开始）。由插件界面的按钮自动设置。",
                }),
                "collect": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "（内部字段）打开后表示「只收图不输出」。由「运行前端」按钮临时打开。",
                }),
                "card_size": ("STRING", {
                    "default": "170x132", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）每张图片卡片的显示尺寸「宽x高」，"
                               "由界面拖动卡片右下角自动保存，不用手改。",
                }),
                "batch_pair": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "批量配对输出：打开后本节点不再只输出一张，而是把卡片里的图"
                               "**逐张串起来**往下送，下游会按序号自动跑多次。"
                               "和「文本批量处理」的同类开关一起用，就是"
                               "「图1配文1、图2配文2」的批量出图（点一次运行全跑完）。",
                }),
                "pair_node_id": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）配对的那个「文本批量处理」节点的 id，"
                               "由节点界面上的下拉框自动维护，不用手改。"
                               "用来把两边数量对齐（按少的来）。",
                }),
                "pair_plan": ("STRING", {
                    "default": "", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）配对计划：本次要按什么顺序输出卡片，"
                               "由插件界面按「匹配方式」自动算好，不用手改。"
                               "计划里同一张图允许出现多次（顺序完全由界面说了算）。",
                }),
                "save_local": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "保存 / 预览：勾上（界面显示【保存】）时，本节点收到的图会存成本地文件"
                               "（放在 ComfyUI 的 input 目录，电脑上能找到）；"
                               "不勾（界面显示【预览】，**默认**）就只在节点里预览，不产生正式文件"
                               "（图放在临时目录，重启 ComfyUI 后就没有了）。",
                }),
                "auto_collect": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "（内部字段）自动收图：打开时，只要上游给了图，"
                               "本次运行就会把新图收进卡片框（内容一样的自动跳过）。"
                               "由插件界面维护，不用手改。",
                }),
                # 2026-10-12 新增（内部字段，界面不显示）。
                # 逐张执行用：action="out_one" 时本次只输出 card_index 那一张，
                # 并强制关掉批量配对 —— 用户要求"一张跑完全流程再跑下一张"，
                # 绝不能把卡片里的图一次全串下去（那会把 N 份中间结果留在缓存里）。
                # 放在 optional 的**最后**：老工作流的 widgets_values 按顺序对位，
                # 新增项在末尾才不会让前面的值错位。
                "action": ("STRING", {
                    "default": "out", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "（内部字段）本次动作。out_one = 只输出 card_index 那一张"
                               "（逐张执行）。由插件界面自动设置，不用手改。",
                }),
                # 2026-10-13 改（用户定）：原来的「自动传递」勾选框，换成**两档传递方式**
                # + 一个独立的「应用全部」按键。用户原话：
                #   "应该是两档（逐张处理 / 逐段处理），然后旁边再有一个应用全部的按键，
                #    点击就是应用这个工作流里的全部图片批量节点，不点的话就是只影响这一个节点。"
                #
                #   逐张处理 = 一张图跑完「本节点前段 + 后段」再跑下一张（同时只留一份中间结果）
                #   逐段处理 = 所有图先跑完前段，再统一跑一遍后段（默认）
                #
                # 「应用全部」是**界面上的按键**，不是这里的取值：点了才会把这个值广播给
                # 工作流里所有的「图片批量加载」节点；不点就只影响自己。
                #
                # 后端**不参与判断**（跑哪一段完全由前端提交时的 partial_execution_targets
                # 决定），这里只是给界面一个存 / 取这个值的地方，顺便在 API 格式里留个记录。
                # 用 STRING 而不是下拉（COMBO）：老工作流这一格存的是布尔值，
                # 声明成下拉会触发一次没必要的取值校验，声明成字符串则怎么存都收得下。
                "forward_mode": ("STRING", {
                    "default": "逐段处理", "multiline": False, "dynamicPrompts": False,
                    "tooltip": "传递方式（内部字段，界面上用两档按钮显示）："
                               "逐张处理 = 一张图跑完前段 + 后段再跑下一张；"
                               "逐段处理 = 所有图先跑完前段，再统一跑一遍后段。",
                }),
                # ------------------------------------------------------------------
                # 2026-10-13 新增：连线即配对（用户定的新方案，取代原来的两个下拉）
                #
                #   「文本批量处理.配对」输出口 --连一根线--> 本节点的「配对」输入口
                #   连上 = 这两个节点配成一组；不连 = 不配对。
                #   一个文本节点的输出口可以同时接多个图片节点 —— 那它就是这组的
                #   「文本总控」：第 i 条提示词同时配每个图片节点的第 i 张。
                #
                # pair_in 用 forceInput：只出一个接线圆点，不生成原生输入框。
                # 它的**值**不参与任何逻辑（对端是谁由前端从连线直接读出来），
                # 存在的意义就是让 ComfyUI 允许你拉这根线。
                # ------------------------------------------------------------------
                # 2026-10-13 用户要求：这个口也改中文名 ——「配对批量文本」
                # （文本节点那边的口叫「配对批量图片」，一眼能看出谁给谁）。
                "配对批量文本": (PAIR_TYPE, {
                    "forceInput": True,
                    "tooltip": "把「文本批量处理」的「配对批量图片」口接到这里，"
                               "两个节点就配成一组（不接 = 不配对）。"
                               "一个文本节点可以同时接多个图片节点。",
                }),
                # 「图N」编号：本节点在它所属那一组里是「图几」。
                # 用途是让你对着下游节点（比如 sum_QwenImage2 的 media_1..media_16、
                # 提示词里的 <image1>/<image2>）对号入座 —— 编号本身不改变任何执行逻辑。
                # 同样放在 optional 的**最后**：老工作流的 widgets_values 按顺序对位，
                # 新增项在末尾才不会让前面的值错位。
                "pair_no": ("INT", {
                    "default": 0, "min": 0, "max": 100, "step": 1,
                    "tooltip": "（内部字段）本节点在多方组里是「图几」。"
                               "0 = 不参与；1~16 对应下游 media_N / <imageN>。"
                               "编号只是顺序标签，不改变执行逻辑。",
                }),
                # ------------------------------------------------------------------
                # 2026-10-13 新增（用户要求）：「自动流转」开关。
                #   勾上（默认）= 在前面点「运行后端」跑到本节点时**不停**，
                #                 继续往下游走（按「传递方式」两档决定后段怎么跑）；
                #   不勾        = 到本节点为止，不再往下走 ——
                #                 想继续就手动点本节点的「执行后端」。
                #
                # 后端**不参与判断**：跑到哪儿完全由前端提交时的
                # partial_execution_targets 决定（算法见 txt_buchi_common.js 的
                # C.runTargets —— 它会在关掉自动流转的图片节点上停住）。
                # 这里留个字段只是给界面存 / 取值，并在 API 格式里留个记录。
                # 放在 optional 的**最后**：老工作流的 widgets_values 按顺序对位，
                # 新增项在末尾才不会让前面的值错位。
                # ------------------------------------------------------------------
                "auto_flow": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "自动流转：勾上时，前面点「运行后端」跑到本节点会"
                               "**继续往下游走**；不勾就停在本节点"
                               "（想继续请手动点本节点的「执行后端」）。",
                }),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "prompt": "PROMPT",
            },
        }

    RETURN_TYPES = ("IMAGE", "MASK", "STRING")
    RETURN_NAMES = ("输出图片", "遮罩", "图片文件名")
    OUTPUT_TOOLTIPS = (
        "卡片里第 N 张图片（逐张输出）",
        "这一张的遮罩（有透明通道取 1-透明通道；没有透明通道就是全黑。与官方 LoadImage 口径一致）",
        "这一张的文件名（接给「文本批量处理」用，当卡片序号与导出文件名）",
    )
    FUNCTION = "run"
    CATEGORY = CATEGORY
    # 必须为 True：界面按钮用 partial_execution_targets 指向本节点，
    # ComfyUI 只把 "OUTPUT_NODE 且在 targets 里" 的节点当终点，
    # 一个都没有会直接报 "Prompt has no outputs"（按钮就没反应了）。
    OUTPUT_NODE = True
    # ↓↓↓ 批量配对输出用的两个声明（引擎机制见 pair_sync.py 顶部说明）↓↓↓
    # INPUT_IS_LIST：永远只被调用一次，入参全是列表。
    #   好处是结果可预测 —— 不会因为上游恰好也输出一串，就被引擎执行 N 次。
    # OUTPUT_IS_LIST：三个出口都当"一串数据"往下送。
    #   注意：声明之后 run() **必须返回真正的 Python 列表**。
    #   字符串会被 list.extend 拆成一个个字符（"abc" -> ['a','b','c']），
    #   张量会被按第 0 维拆开 —— 这是这套机制最容易踩的坑。
    #   batch_pair 关闭时返回长度为 1 的列表，行为和以前**完全一致**。
    INPUT_IS_LIST = True
    OUTPUT_IS_LIST = (True, True, True)
    DESCRIPTION = ("把自己的图片（或上游产出的图片）攒成卡片，逐张输出给下游。"
                   "支持添加图片 / 添加文件 / 拖拽图片和文件夹 / 运行前端收集 / 选中或批量执行后端。"
                   "打开「批量配对输出」后可与「文本批量处理」按序号一一配对，一次运行批量出图。")
    SEARCH_ALIASES = ["batch image", "image batch", "图片批量", "批量图片", "image list", "txt buchi image"]

    @classmethod
    def IS_CHANGED(cls, collect=False, action="out", **kwargs):
        # INPUT_IS_LIST=True 时 IS_CHANGED 收到的也是列表，必须先解包，
        # 否则 [False] 这个非空列表恒为真, 会让本节点**每次都被重跑**（缓存全失效）。
        if pair_sync.one(collect, False):
            return float("nan")
        # 「透传」必须每次都真跑：它要吐的是**这一轮刚收到的那张**，
        # 一旦被缓存复用，中间节点就会继续吐上一张（多级串联后段的老毛病）。
        if str(pair_sync.one(action, "out") or "out") == "pass":
            return float("nan")
        return ""

    def run(self, 输入图片=None, cards_json="[]", card_index=0, collect=False,
            card_size="170x132", batch_pair=False, pair_node_id="",
            pair_plan="", save_local=False, auto_collect=True,
            action="out", forward_mode="逐段处理", 配对批量文本=None, pair_no=0,
            auto_flow=True,
            image_in=None, pair_in=None, unique_id=None, prompt=None, **kwargs):
        # ------------------------------------------------------------------
        # 零、入参解包（INPUT_IS_LIST=True：所有入参都是列表）
        # ------------------------------------------------------------------
        # 「输入图片」是 2026-10-13 起的中文口名；老工作流 / 直连 API 可能还发
        # image_in（前端打开工作流时会就地改名，这里是最后一道兜底）。
        # 注意：这里**不**解包成单张 —— 上游一次可能给一批（B>1），
        # 交给 _collect_images 逐张拆才是对的。
        image_in = 输入图片 if 输入图片 is not None else image_in
        cards_json = pair_sync.one(cards_json, "[]")
        card_index = pair_sync.one(card_index, 0)
        collect = bool(pair_sync.one(collect, False))
        batch_pair = bool(pair_sync.one(batch_pair, False))
        pair_node_id = str(pair_sync.one(pair_node_id, "") or "")
        pair_plan = str(pair_sync.one(pair_plan, "") or "")
        # 默认「预览」（不落正式文件）：用户 2026-10-14 明确要求默认关闭保存。
        # 归一化时兜底也要用 False，否则老档 / API 缺这个字段时会又变回开启。
        save_local = bool(pair_sync.one(save_local, False))
        auto_collect = bool(pair_sync.one(auto_collect, True))
        action = str(pair_sync.one(action, "out") or "out")
        # 传递方式（2026-10-13，取代原来的 auto_forward 布尔）：
        # 老工作流这一格存的是 True / False，这里统一归一成字符串，
        # 免得旧档打开后取到的是个布尔、界面上高亮对不上。
        # 本节点自己不用它（跑哪一段由前端提交时的 partial_execution_targets 决定），
        # 归一只是为了 API 格式 / 日志里看到的是干净的两档值。
        _fm = pair_sync.one(forward_mode, "逐段处理")
        if isinstance(_fm, bool):
            forward_mode = "逐张处理" if _fm else "逐段处理"
        else:
            forward_mode = "逐张处理" if "逐张" in str(_fm or "") else "逐段处理"
        # 「自动流转」本节点自己**不用**（跑到哪由前端提交的 targets 决定，
        # 算法在 txt_buchi_common.js 的 C.runTargets 里）。这里只做一次归一，
        # 免得 API 格式 / 日志里看到的是个乱七八糟的值。
        auto_flow = bool(pair_sync.one(auto_flow, True))
        # pair_in 的值只用来"证明这根线存在"；是谁由前端连线的对端决定。
        try:
            pair_no = max(0, int(pair_sync.one(pair_no, 0) or 0))
        except (TypeError, ValueError):
            pair_no = 0
        unique_id = pair_sync.one(unique_id, None)
        prompt = pair_sync.one(prompt, None)

        cards = card_store.parse_cards(cards_json)
        # 「卡片框里已经有的图」的指纹 —— 自动收图时用它跳过重复
        # （跨轮次的兜底在 _collect_images 里再并两层，见那里的注释）
        known_fps = {str(c.get("fp") or "") for c in cards if c.get("fp")}
        # 「本轮新收到的图」—— 下面几条 return 分支的 ui 输出都报它
        # （见 _with_ui：媒体资产 / 任务历史靠 ui 才看得到图）
        new_cards = []

        # ------------------------------------------------------------------
        # 一、收集模式：只跑前段，把上游产出的图收进卡片框
        # ------------------------------------------------------------------
        if collect:
            new_cards, stacked, mask, _skip = self._collect_images(
                image_in, prompt, unique_id, save_local, known_fps=known_fps)
            if not new_cards:
                return ([stacked], [mask], [""])
            return _with_ui(
                ([stacked], [mask], new_cards[0]["name"]), _card_entries(new_cards))

        # ------------------------------------------------------------------
        # 二、自动收图：只要上游给了图（且没被"逐张执行循环"临时关掉），
        #     就把**卡片框里还没有的**新图收进来 —— 不管卡片框是不是空的，
        #     也**不管下面走哪条输出分支**。
        #
        #     ★ 这一段必须排在 batch_pair 判断**之前**。早先它写在"正常模式"里，
        #       结果「匹配方式」一开（≠不配对）就整个被绕过 —— 跑一百遍卡片框
        #       也收不到图，日志里只有"卡片框是空的，输出占位图"。
        #
        #     收图只影响卡片框和落盘，**不改变本次输出**：配对计划是运行前就
        #     算好的，本次照旧按它出图，新收的图留到下次运行用（前端拉走后会
        #     重算配对计划，所以下次真能用上）。
        # ------------------------------------------------------------------
        # ------------------------------------------------------------------
        # 一·五、逐张执行（一次只输出一张）—— 前端点「多选 / 全选」出图走这条。
        #        用户 2026-10-12 要求：一张跑完全流程再跑下一张，绝不把卡片里的图
        #        一次全串下去（那会把 N 份中间结果全留在缓存里，显存/内存一起涨）。
        #        做法：把 batch_pair 压成 False，落到下面的"正常模式"——
        #        只输出 cards[card_index] 那一张。前端逐张循环每轮改 card_index。
        # ------------------------------------------------------------------
        if action == "out_one":
            batch_pair = False

        had_cards = bool(cards)
        if auto_collect and image_in is not None:
            new_cards, _stacked, _mask, skip = self._collect_images(
                image_in, prompt, unique_id, save_local,
                quiet=True, known_fps=known_fps)
            if new_cards:
                print("[batch-Buchi 图片] 自动收下 %d 张新图（重复跳过 %d 张）。"
                      % (len(new_cards), skip))
                if not batch_pair and not had_cards:
                    # 不配对、且卡片框原本是空的：本次就输出刚收到的第 1 张
                    cards = card_store.parse_cards(card_store.dump_cards(new_cards))

        # ------------------------------------------------------------------
        # 二·五、透传（action == "pass"，2026-10-13 新增）
        #
        #   给"多级串联"用：TXT → 图1 → 图2 → 图3 这种链，后段逐张往后送时，
        #   中间那些「图片批量加载」要**把这一轮刚收到的图原样吐给下一级**。
        #
        #   不这么做的话（走下面的"按卡片输出"），一旦自动收图把卡片框填上，
        #   它吐的就变成 cards[card_index]（默认第 1 张）—— 从第 2 张起，
        #   下一级收到的永远是第 1 张。
        #
        #   注意放在自动收图**之后**：上面的 auto_collect 已经把这轮收到的图
        #   收进收集缓存了，所以中间节点照样"看得见"路过的每一张，只是输出口径
        #   改成透传。前端只会在"后段推送"期间临时把沿途节点切到 pass。
        # ------------------------------------------------------------------
        if action == "pass":
            img = pair_sync.one(image_in, None) if image_in is not None else None
            if img is None:
                # 这一轮没收到图（上游断了 / 第一轮还没出）：给占位图，别打断整条链
                return ([_placeholder_image()], [_placeholder_mask()], [""])
            mask = it.tensor_to_masks(img)
            return _with_ui(
                ([img], [mask if mask is not None else _placeholder_mask()], [""]),
                _card_entries(new_cards))

        # ------------------------------------------------------------------
        # 三、批量配对输出：把卡片里的图**逐张**串起来（引擎会按序号逐次执行下游）
        # ------------------------------------------------------------------
        if batch_pair:
            return self._run_batch(cards, prompt, pair_node_id, pair_plan)

        # ------------------------------------------------------------------
        # 四、正常模式：输出卡片里的第 card_index 张
        # ------------------------------------------------------------------
        # 卡片框还是空的（既没有卡片、上游也没给图）——不能抛错，否则会打断整条工作流
        if not cards:
            print("[batch-Buchi 图片] 卡片框是空的：先点「运行前端」收图，"
                  "或「添加图片 / 添加文件」。本次先输出占位图，不打断后面的节点。")
            if image_in is not None:
                img = pair_sync.one(image_in, None)
                mask = it.tensor_to_masks(img)
                if img is not None:
                    return _with_ui(
                        ([img], [mask if mask is not None else _placeholder_mask()], [""]),
                        _card_entries(new_cards))
            return ([_placeholder_image()], [_placeholder_mask()], [""])

        # ------------------------------------------------------------------
        # 四·五、全局运行兜底（2026-11-23）：点顶部「运行 / Queue」或 ▶ 走的是
        #   action="out"，前端**不做**逐张循环，card_index 常停在 0 → 永远输出
        #   原始卡片第 1 张，勾选被完全无视（用户两次踩坑：勾选第3、4张却出第1张）。
        #   这里让全局运行也按勾选取图：有勾选就在「勾选列表」里按 card_index 取
        #   （card_index=0 → 勾选的第 1 张）。
        #   ★ action="out_one" 是前端逐张循环，card_index 由前端逐轮精确指定，
        #     绝不能改道，否则逐张会错位。
        # ------------------------------------------------------------------
        pick_base = cards
        if str(action) == "out":
            _picked = pair_sync.picked(cards)
            if _picked:
                pick_base = _picked
                if len(_picked) != len(cards):
                    print("[batch-Buchi 图片] 全局运行：按勾选从 %d 张里取（未勾 %d 张被跳过）。"
                          % (len(_picked), len(cards) - len(_picked)))

        try:
            idx = int(card_index)
        except Exception:
            idx = 0
        if idx < 0:
            idx = 0
        if idx >= len(pick_base):
            print("[batch-Buchi 图片] 要输出第 %d 张，但可用卡片只有 %d 张，已自动改用最后一张。"
                  % (idx + 1, len(pick_base)))
            idx = len(pick_base) - 1

        image, mask, name = self._one_card(pick_base, idx)
        # 上报口径：优先报"本轮上游新给的图"（用户要的是"我这次生成出来的图"）；
        # 没有新图（纯粹输出卡片框里已有的图）才报本次输出的那一张 ——
        # 这样任务历史里至少能看到"这次跑了哪张"。
        entries = _card_entries(new_cards)
        if not entries:
            entries = [(pick_base[idx].get("path"), name)]
        return _with_ui(([image], [mask], [name]), entries)

    # ----------------------------------------------------------------------
    # 收图（「运行前端」收集模式 / 卡片空着自动收，都走这一条）
    # ----------------------------------------------------------------------
    def _collect_images(self, image_in, prompt, unique_id, save_local=False, quiet=False,
                        known_fps=None):
        """
        把上游送来的一串图落盘 + 记进收集缓存（前端随后拉走显示）。
        返回 ``(新卡片列表, 叠好的张量, 遮罩, 跳过的重复张数)``；没收到图时新卡片是空列表。

        save_local=False 时只落进**临时目录**（节点里还能预览，但不产生正式文件，
        重启 ComfyUI 后就没了）—— 对应界面上勾选框没勾、显示【预览】的情形。

        known_fps 是"卡片框里已经有内容的指纹"：同一张图（内容一模一样）不会重复收，
        也不会白存文件；**同一批内部不去重**（上游一次给三张一样的，就该收三张）。
        """
        ups = list(image_in) if isinstance(image_in, (list, tuple)) else (
            [] if image_in is None else [image_in]
        )
        ups = [t for t in ups if t is not None]
        if not ups:
            if not quiet:
                print("[batch-Buchi 图片] 收集模式下没有收到上游图片"
                      "（检查有没有把「图片输入」口连到产出图片的节点上）")
            return [], _placeholder_image(), _placeholder_mask(), 0

        known = {str(x) for x in (known_fps or []) if x}
        # 跨轮次去重兜底（2026-10-12）：批量循环里，前端来不及把新收的卡片
        # 同步回 cards_json，服务端缓存也可能刚被前端取走 —— 那时 cards_json
        # 派的 known_fps 是旧的，同一张图会被当新图重复收、重复落盘。
        # 这里再把「服务端缓存里现有的」和「本进程最近收过的」并进来。
        try:
            known |= routes.collect_fps(unique_id)
        except Exception:
            pass
        known |= _seen_fps_of(unique_id)
        base_name = _guess_upstream_filename(prompt, unique_id)
        if base_name:
            stem, ext = os.path.splitext(base_name)
        else:
            stem, ext = "上游图_%s" % time.strftime("%H%M%S"), ".png"
        ext = ext or ".png"

        # 「这张新图是拿哪张原图跑出来的」：顺本次 prompt 的连线往上找到最近的
        # 上游「图片批量加载」，按它**这一次的输出顺序**逐张记来源。
        # 拿不到就退回空 —— 前端会自动按序号配（老行为），不会因此报错。
        src_node_id, src_cards = "", []
        try:
            if prompt:
                src_node_id, src_cards = pair_sync.source_order(prompt, unique_id)
        except Exception:
            src_node_id, src_cards = "", []
        all_src = {}
        try:
            import json
            if prompt:
                all_src = pair_sync.all_sources(prompt, unique_id)
        except Exception:
            all_src = {}

        # 先把上游的图**逐张拆开**：一个张量自带 batch（B>1）时，每张单独算指纹，
        # 这样"删掉其中一张还能单独收回来"。
        # 每项都带上"在本次上游输出里的排号"（oi）—— 它就是对应来源卡片的序号。
        items = []
        for t in ups:
            try:
                b = int(t.shape[0]) if getattr(t, "dim", None) and t.dim() >= 4 else 1
            except Exception:
                b = 1
            if b > 1:
                for i in range(b):
                    sub = t[i:i + 1]
                    items.append((sub, _tensor_fp(sub), len(items)))
            else:
                items.append((t, _tensor_fp(t), len(items)))

        # 批内要去重的只有"卡片框里已经有的"，批内新图之间不互相比
        todo = [(t, fp, oi) for (t, fp, oi) in items if not (fp and fp in known)]
        skipped = len(items) - len(todo)
        if not todo:
            stacked = _stack(ups)
            mask = it.tensor_to_masks(stacked)
            if mask is None:
                mask = _placeholder_mask()
            return [], stacked, mask, skipped

        saved = []
        for k, (t, fp, oi) in enumerate(todo):
            # 多张时给文件名编号，避免互相覆盖
            tpl = "%s%s" % (stem, ext) if len(todo) == 1 else "%s-%d%s" % (stem, k + 1, ext)
            for path, name in it.save_image_tensor(t, tpl, save_local=save_local, prompt=prompt, extra_pnginfo=None, target_dir=it.upstream_output_dir()):
                saved.append((path, name, fp or it.file_fingerprint(path), oi))

        new_cards = []
        for path, name, fp, oi in saved:
            # 来源原图：本次上游输出里排第 oi 张的那个来源卡片。
            # 越界时留空 —— 但"来源只有 1 张"（正常模式，源节点本次只出一张）时
            # 一律归到那一张，这样即便一次收到多张也不会把来源记丢。
            if 0 <= oi < len(src_cards):
                src = src_cards[oi]
            elif len(src_cards) == 1:
                src = src_cards[0]
            else:
                src = {}
            new_cards.append({
                "id": card_store.new_id(),
                "index": 0,
                "name": name,
                "text": "",
                "source": "image",
                "path": path,
                "selected": False,
                "fp": fp,
                "src_id": str((src or {}).get("id") or ""),
                "src_name": str((src or {}).get("name") or ""),
                "src_node": str(src_node_id or ""),
                "src_mats": json.dumps({
                    k: str((v[oi] if 0 <= oi < len(v) else v[0]).get("id") or "")
                    for k, v in all_src.items() if v
                }, ensure_ascii=False) if all_src else "",
            })
        if new_cards:
            routes.collect_append(unique_id, new_cards)
            for c in new_cards:
                _seen_fp_add(unique_id, c.get("fp"))

        stacked = _stack(ups)
        mask = it.tensor_to_masks(stacked)
        if mask is None:
            mask = _placeholder_mask()
        return new_cards, stacked, mask, skipped

    # ----------------------------------------------------------------------
    # 批量配对输出
    # ----------------------------------------------------------------------
    def _run_batch(self, cards, prompt, pair_node_id, pair_plan=""):
        """把"这次该输出的卡片"全部读成张量，按顺序串起来往下送。"""
        # 优先按前端算好的**配对计划**取卡片 —— 计划里同一张图要出现好几次时，
        # 也只有计划表表达得了。
        # 没有计划（老工作流 / 没走联动）就回退到老口径：勾选优先 + 按配对键排序。
        ids = pair_sync.parse_plan(pair_plan)
        if ids:
            use = pair_sync.order_by_plan(cards, ids)
            if not use:
                print("[batch-Buchi 图片] 配对计划里的卡片一张都对不上了（可能刚被删掉），"
                      "已回退按当前卡片顺序输出。")
                use = pair_sync.order_by_pair(pair_sync.picked(cards))
        else:
            # 先"勾选优先"，再按配对键排序 —— 让两边的第 i 个真正指成对的那两张
            # （配对键是前端勾选联动时写上的；没联动过就是全空，排序是空操作）
            use = pair_sync.order_by_pair(pair_sync.picked(cards))

        if not use:
            print("[batch-Buchi 图片] 打开了「批量配对输出」，但卡片框是空的，本次输出占位图。")
            return ([_placeholder_image()], [_placeholder_mask()], [""])

        # 数量不一致 -> 按少的来（对方节点在本次 prompt 里的卡片数）
        keep = pair_sync.clamp(len(use), prompt, pair_node_id,
                               pair_sync.NODE_TEXT, tag="图比文本多，多余的不跑")
        if keep <= 0:
            return ([_placeholder_image()], [_placeholder_mask()], [""])
        use = use[:keep]

        images, masks, names = [], [], []
        for i, card in enumerate(use):
            path = str(card.get("path") or "")
            if not path or not os.path.isfile(path):
                raise ValueError(
                    "【图片批量加载】第 %d 张图片的文件找不到了：\n%s\n"
                    "（文件可能被移动、改名或删除。批量配对时只要有一张读不到就整体停下，"
                    "避免图片和文本错位。请在卡片上删掉它，或重新添加。）"
                    % (i + 1, path or "（没有记录路径）")
                )
            image, mask, name = self._one_card(use, i)
            images.append(image)
            masks.append(mask)
            names.append(name)

        print("[batch-Buchi 图片] 批量配对输出：%d 张（%s）"
              % (len(images), "、".join([n for n in names[:3]]) + ("…" if len(names) > 3 else "")))
        return _with_ui((images, masks, names), _card_entries(use))

    def _one_card(self, cards, idx):
        """读卡片里第 idx 张 -> (IMAGE[1,H,W,3], MASK[1,H,W], 文件名)。读不到就抛错。"""
        card = cards[idx]
        path = str(card.get("path") or "")

        if not path or not os.path.isfile(path):
            raise ValueError(
                "【图片批量加载】第 %d 张图片的文件找不到了：\n%s\n"
                "（文件可能被移动、改名或删除。请在卡片上删掉它，或重新添加。）"
                % (idx + 1, path or "（没有记录路径）")
            )

        image, mask = _load_image_tensor(path)
        if image is None:
            raise ValueError(
                "【图片批量加载】第 %d 张图片读不出来（可能不是有效图片）：\n%s" % (idx + 1, path)
            )

        name = str(card.get("name") or os.path.basename(path))
        return image, mask, name
