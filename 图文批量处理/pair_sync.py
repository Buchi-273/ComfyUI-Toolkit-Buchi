# -*- coding: utf-8 -*-
"""
pair_sync.py
============
「图片批量加载」与「文本批量处理」的**按序号配对输出**（批量出图）支持。

引擎侧的事实（已核实本机 ComfyUI 源码，不是推测）
--------------------------------------------------
1. ``execution.py`` 的 ``merge_result_data``：节点若声明
   ``OUTPUT_IS_LIST = (True, ...)``，它返回的列表**不会被包一层**，
   而是原样当作"一串数据"往下送。
2. ``execution.py`` 的 ``_async_map_node_over_list``：下游节点收到的多个入参
   若都是列表，会按 ``max_len_input`` 逐个下标执行；
   取元素用 ``slice_dict`` —— ``v[i if len(v) > i else -1]``，
   也就是**第 i 次执行取每个列表的第 i 个元素**，短的列表会**重复最后一个**。
   → 所以「图1配文1、图2配文2」是引擎按序号自动完成的，插件不用额外做配对。
3. 官方类型文档 ``comfy/comfy_types/node_typing.py`` 原话：
   "Connected nodes that do not implement `INPUT_IS_LIST` will be executed
    once for every item in the list."

两个节点都声明 ``INPUT_IS_LIST = True``
--------------------------------------
这样它们**永远只被调用一次**，入参全是"列表"。好处是结果可预测：
不会因为上游恰好也输出一串，就被引擎执行 N 次、把结果乘成 N×N。

本模块只负责两件事
------------------
1. ``one()`` / ``join_text()`` / ``picked()``：
   入参解包 与「勾选优先」的口径 —— 两个节点必须**完全一致**，
   否则一边算了 3 张、另一边算了 5 条，配对就错位了。
2. ``peer_limit()``：数量不一致时**按少的来**。
   两个节点各自通过隐藏入参 ``prompt``（本次提交的完整工作流）
   去看对方节点的 ``cards_json``，算出对方要输出几条，然后各自截断到较小的那个。
   这样不需要前端配合、也不怕用户改完卡片后直接点 ComfyUI 顶部的「运行」。

注意：ComfyUI 引擎本身**不会**因为两边数量不一致而报错（短的列表会被重复用），
所以"按少的来"必须我们自己实现，否则会出现"图3 被用了 3 次"这种莫名结果。
"""

import json

NODE_IMAGE = "TXTBuchiImageBatch"   # 节点3 图片批量加载
NODE_TEXT = "TXTBuchiTextBatch"     # 节点1 文本批量处理


def one(v, default=None):
    """
    取"第一个"。``INPUT_IS_LIST = True`` 时所有入参都是列表，用它解包；
    直接调用/单测里传的标量则原样返回，两种调用方式行为一致。
    """
    if isinstance(v, (list, tuple)):
        return v[0] if len(v) else default
    return default if v is None else v


def join_text(v):
    """
    STRING 入参解包。列表就按空行拼起来 —— 反推 / 拆分 TXT 的场景下，
    上游给了好几段文本时"拼接"才不会丢内容（取第一条会静默丢数据）。
    """
    if isinstance(v, (list, tuple)):
        parts = [str(x).strip() for x in v if str(x or "").strip()]
        return "\n\n".join(parts)
    return "" if v is None else str(v)


def picked(cards):
    """
    2026-11-23 用户改规则：严格按勾选，取消「一条都没勾就是全部」。
      · 有勾选 -> 只算勾选的（保持原顺序）；
      · 全没勾 -> 只有 1 张卡时才默认选中（单张兜底），多张则一张都不跑。

    前端 C.pickCards() 必须和这里口径一致：只要有一边用了别的口径，
    「第 i 个」对上的就不是同一张图。
    """
    cards = list(cards or [])
    sel = [c for c in cards if isinstance(c, dict) and c.get("selected")]
    if sel:
        return sel
    return cards if len(cards) == 1 else []


def order_by_pair(cards):
    """
    按**配对键**（card["pair"]）排序，让两边的"第 i 个"真正指向成对的那两张。

    各种配对方式（依次 / 序号 / 名字 / 随机）在前端勾选联动时就把配对结果写进了
    卡片的 pair 键 —— 后端不用区分是哪种方式，只要两边用**同一套排序**，
    序号自然就对齐了。

    排序规则：
      · 有配对键的排前面，按键值升序（key 是数字就按数值，否则按字符串）；
      · 没有配对键的排后面，保持原来的先后。

    配对键全空时（= 用户没走联动、直接在画布上勾选的老用法）本函数是恒等操作，
    行为与以前完全一致。
    """
    items = list(cards or [])

    def sort_key(idx_card):
        i, c = idx_card
        p = str((c or {}).get("pair") or "").strip() if isinstance(c, dict) else ""
        if not p:
            return (1, "", i)                     # 无键：排后面，按原序
        try:
            return (0, "%012d" % int(p), i)       # 纯数字：按数值（补零保证字典序也对）
        except Exception:
            return (0, p, i)                      # 非数字：按字符串

    return [c for _, c in sorted(enumerate(items), key=sort_key)]


# ---------------------------------------------------------------------------
# 匹配方式（2026-10-09 新增，2026-10-10 定稿为 5 项）
# ---------------------------------------------------------------------------
# 原来是「批量配对输出」一个勾选框，现在是「匹配方式」下拉，5 个选项：
#
#   seq       依次匹配    —— 两边各自按顺序逐个对齐（第 1 张配第 1 条），数量不一致按少的来
#   number    序号匹配    —— 按卡片编号 #N 对齐（图 #3 只配文 #3），缺号的跳过
#   name      名字匹配    —— 名字一样的才配（去掉扩展名、忽略大小写）
#   random    随机匹配    —— 谁多就以谁为主，逐个去随机配另一边（可重复使用）
#   none      不匹配      —— 老行为：只输出一条（勾选框关着的等价物）
#
# 2026-10-10 的下线 / 改名：
#   · 老值 "index"（当时的「序号匹配」）规则就是"按顺序逐个"，已由 "seq" 承接 ——
#     前端读取时会把它换算成 seq，老工作流出图顺序不变，只是下拉里的名字换了；
#   · img_text（图+N文）/ text_img（N图+1文）两项下线（用户认为没用），也降到 seq。
#
# ★ **后端不校验 mode**（见 parse_plan：只解析 ids 列表）——
#   这些"顺序"全都由**前端算好后写进「配对计划」**，后端只管照着计划取卡片。
#   所以 MODES 只是给前端 / 文档对齐用的清单，新增方式**不需要**动后端逻辑。
MODE_SEQ = "seq"
MODE_NUMBER = "number"
MODE_NAME = "name"
MODE_RANDOM = "random"
MODE_NONE = "none"

MODES = (MODE_SEQ, MODE_NUMBER, MODE_NAME, MODE_RANDOM, MODE_NONE)


def parse_plan(raw):
    """
    解析前端写下的「配对计划」，返回**卡片 id 的有序列表**（允许重复）。

    计划里存的是"本节点这次按什么顺序输出卡片"，格式二选一都认：

        {"mode": "img_text", "ids": ["c1", "c1", "c2"]}
        ["c1", "c1", "c2"]

    拿不到 / 格式不对 -> 返回空列表，调用方自动回退到老排序（order_by_pair）。
    """
    if not raw:
        return []
    data = raw
    if isinstance(raw, (str, bytes)):
        try:
            data = json.loads(raw)
        except Exception:
            return []
    if isinstance(data, dict):
        data = data.get("ids")
    if not isinstance(data, (list, tuple)):
        return []
    out = []
    for x in data:
        s = str(x or "").strip()
        if s:
            out.append(s)
    return out


def order_by_plan(cards, ids):
    """
    按**配对计划**取卡片：照 ids 的顺序取，**同一张取几次都行**（笛卡尔积靠它）。

    计划里找不到的 id 直接跳过 —— 卡片可能刚被用户删掉，不该因此整条链报错。
    计划为空时返回空列表，调用方负责回退老逻辑。
    """
    ids = list(ids or [])
    if not ids:
        return []
    index = {}
    for c in (cards or []):
        if isinstance(c, dict):
            index.setdefault(str(c.get("id") or ""), c)
    out = []
    for i in ids:
        c = index.get(str(i))
        if c is not None:
            out.append(c)
    return out


def peer_plan_len(prompt, pair_node_id, other_class):
    """
    看"配对的另一个节点"这次的配对计划有多长（= 它要输出几条）。

    返回 ``None`` 表示"没有可用计划"（没配对 / 没开 / 老工作流没写计划），
    调用方这时回退到老口径（按卡片数算）。返回 0 / 正整数就是计划长度。
    """
    if not prompt or not pair_node_id:
        return None
    try:
        node = prompt.get(str(pair_node_id))
    except Exception:
        return None
    if not isinstance(node, dict):
        return None
    if str(node.get("class_type") or "") != str(other_class):
        return None
    ins = node.get("inputs")
    if not isinstance(ins, dict):
        return None
    if not bool(ins.get("batch_pair")):
        return None
    ids = parse_plan(ins.get("pair_plan") or "")
    if not ids:
        return None
    return len(ids)


def peer_state(prompt, pair_node_id, other_class):
    """
    看"配对的另一个节点"在**本次提交**里打算输出几条。

    返回 ``(条数 或 None, 对方是否开着批量配对)``：
    - 拿不到对方（没配 / 不在本次 prompt 里）→ ``(None, False)``
    - 对方没开「批量配对输出」          → ``(None, False)``（调用方负责提醒）
    - 对方开着                           → ``(对方的卡片条数, True)``
    """
    if not prompt or not pair_node_id:
        return None, False
    try:
        node = prompt.get(str(pair_node_id))
    except Exception:
        return None, False
    if not isinstance(node, dict):
        return None, False
    if str(node.get("class_type") or "") != str(other_class):
        return None, False

    ins = node.get("inputs")
    if not isinstance(ins, dict):
        return None, False
    if not bool(ins.get("batch_pair")):
        return None, False

    from . import card_store
    cards = card_store.parse_cards(ins.get("cards_json") or "[]")
    return len(picked(cards)), True


def clamp(own_count, prompt, pair_node_id, other_class, tag):
    """
    数量不一致时**按少的来**。返回最终要输出的条数。

    口径优先用**对方的配对计划长度**（新版）：配对计划是前端算好的、
    两边一一对应的序号表，笛卡尔积（图+N文 / N图+1文）里"一张图出现多次"
    也能对得上。对方没有计划（老工作流 / 没联动过）时回退到老的"卡片数"口径。

    只在"对方也开着批量配对"时才截断 —— 对方没开的话它只输出 1 条，
    这时引擎会把这一条**广播**给我们所有的 N 条（N 张图全配同一条文本 /
    同一条文本全配同一张图），那是错的用法，这里打印一条明确提醒。
    """
    own_count = int(own_count or 0)

    # 一、新版口径：按对方的「配对计划」长度对齐
    plan_n = peer_plan_len(prompt, pair_node_id, other_class)
    if plan_n is not None:
        if plan_n == 0:
            print("[batch-Buchi 配对] 配对的节点这次不输出任何卡片，本次按 0 条处理。")
            return 0
        if plan_n != own_count:
            # 1 是"通配"：对方只有 1 条时，引擎会把它复用到我们每一条上
            #（slice_dict 对长度 1 的列表按下标取到 -1，即始终取那一条）。
            # 所以这里**不能**截断成 1 —— 那正是"1 条文本 + 3 张图只出 1 张"的根因。
            if plan_n == 1 and own_count > 1:
                print("[batch-Buchi 配对] 配对节点只有 1 条，自动复用到本节点的 %d 条上。"
                      % own_count)
                return own_count
            keep = min(own_count, plan_n)
            print("[batch-Buchi 配对] 数量不一致：本节点 %d 条、配对节点 %d 条，"
                  "按少的来 —— 本次只输出 %d 条（%s）。" % (own_count, plan_n, keep, tag))
            return keep
        return own_count

    # 二、老口径：按对方的「卡片数」对齐（没写计划时）
    peer, peer_on = peer_state(prompt, pair_node_id, other_class)

    if peer is None:
        if pair_node_id and not peer_on:
            print("[batch-Buchi 配对] 配对的节点（id=%s）没有打开「批量配对输出」。"
                  "本次只有本节点输出一串（%d 条），另一侧只给 1 条，"
                  "引擎会把那 1 条重复用在每一条上 —— 结果大概率不是你要的。"
                  "请把两个节点的「批量配对输出」都打开。"
                  % (pair_node_id, own_count))
        return own_count

    if peer == 0:
        print("[batch-Buchi 配对] 配对的节点一张卡片都没有，本次按 0 条输出。")
        return 0

    if peer != own_count:
        # 同上：对方只有 1 条时按"通配"处理，不截断
        if peer == 1 and own_count > 1:
            print("[batch-Buchi 配对] 配对节点只有 1 条卡片，自动复用到本节点的 %d 条上。"
                  % own_count)
            return own_count
        keep = min(own_count, peer)
        print("[batch-Buchi 配对] 数量不一致：本节点 %d 条、配对节点 %d 条，"
              "按少的来 —— 本次只输出 %d 条（%s）。"
              % (own_count, peer, keep, tag))
        return keep

    return own_count


# ---------------------------------------------------------------------------
# 收图时"记住这张新图是拿哪张原图跑出来的"（2026-10-10 新增）
# ---------------------------------------------------------------------------
# 背景：卡片框是**跨多次运行一直往后追加**的。全屏对比若按"第 N 张新图配第 N 张
# 原图"去配，只要某一侧多收/少收过图，序号就错开了，第一张都可能配错。
#
# 做法：收图那一刻，顺**本次提交的 prompt** 的连线往上找到最近的「图片批量加载」，
# 把它**这一次的输出顺序**算出来，按位置把来源卡片的 id / 名字记到新卡片上。
# 之后全屏对比就按这个记录找原图 —— 彻底不靠序号猜。
#
# 为什么顺序一定对得上：图片节点 OUTPUT_IS_LIST=True，引擎会把它返回的列表
# **按下标依次**展开给下游（见 execution.py 的 _async_map_node_over_list：
# for i in range(max_len_input): slice_dict(...)），所以收图的顺序 = 它输出的顺序。


def _link_source(v):
    """一个输入值若是连线 ``[节点id, 出口序号]`` -> 返回节点 id（字符串）；否则 None。"""
    if isinstance(v, (list, tuple)) and len(v) == 2:
        a, b = v[0], v[1]
        if isinstance(a, str) and isinstance(b, int) and not isinstance(b, bool):
            return a
    return None


def nearest_image_node(prompt, node_id):
    """
    顺本次提交的 prompt 连线**往上**（BFS），找最近的「图片批量加载」节点 id。

    找到第一个图片节点就返回（BFS 保证是离得最近的那个）；找不到返回 ""。
    起点自己不算 —— 收图的那个节点本身就是图片节点。
    """
    if not prompt or node_id is None:
        return ""
    try:
        start = str(node_id)
    except Exception:
        return ""
    seen = {start}
    queue = [start]
    while queue:
        cur = queue.pop(0)
        node = prompt.get(cur)
        if not isinstance(node, dict):
            continue
        ins = node.get("inputs")
        if not isinstance(ins, dict):
            continue
        _SKIP_PORTS = {
            "positive", "negative", "conditioning", "clip", "model",
            "反推", "文本处理", "图片反推提示词", "text_from_image",
            "文本批量加载", "TXT文本", "text_from_txt",
        }
        for k, v in ins.items():
            if str(k or "").lower() in _SKIP_PORTS or str(k or "") in _SKIP_PORTS:
                continue
            s = _link_source(v)
            if not s or s in seen:
                continue
            seen.add(s)
            up = prompt.get(s)
            if isinstance(up, dict) and str(up.get("class_type") or "") == NODE_IMAGE:
                return s
            queue.append(s)
    return ""


def source_order(prompt, node_id):
    """
    收图用：返回 ``(来源节点 id, 它本次真正要输出的卡片顺序列表)``。

    ★ 必须**严格对齐「图片批量加载」自己 run() 的两种输出口径**，否则收下来的图
      会在全屏对比时配错原图（用户 2026-10-10 反馈：后两张图都配成了第一张的原图）。

    源节点有两种输出模式（见 node_image_batch.run）：

      · 批配对模式（``batch_pair`` 打开）：
        ``_run_batch`` 返回**一整串**图（OUTPUT_IS_LIST=True，引擎会按下标逐个把
        它们送进下游那条链，于是本次就会产出 N 张）。顺序 = 配对计划
        （``pair_plan``），没计划才回退"勾选优先 + 按配对键排序"。
        → 收下来的第 k 张，正对这份列表的第 k 张。

      · 正常模式（``batch_pair`` 关着，默认）：
        run() 走"四、正常模式"，**只输出 ``cards[card_index]`` 这一张**
        （注意用的是**原始卡片顺序**，跟勾选 / 配对键排序都无关）。
        → 本次只会产出 1 张图，它的原图就是 ``cards[card_index]``。
          早先这里错在"一律取勾选+排序后的第 0 张"，所以只要 card_index≠0
          （或卡片有勾选），记下来的来源就永远指向第一张 —— 就是那个 bug。

    找不到上游图片节点 / 那边卡片是空的 -> ``("", [])``。
    """
    src = nearest_image_node(prompt, node_id)
    if not src:
        return "", []
    node = prompt.get(src) or {}
    ins = node.get("inputs")
    if not isinstance(ins, dict):
        return src, []
    from . import card_store
    cards = card_store.parse_cards(ins.get("cards_json") or "[]")
    if not cards:
        return src, []

    def _first(v, default=None):
        # prompt 是"接口格式"，正常是标量；万一被写成单元素列表也要认得出
        if isinstance(v, (list, tuple)):
            return v[0] if v else default
        return default if v is None else v

    # 一、批配对模式：源节点本次输出一整串（下游被引擎逐个执行）
    if bool(_first(ins.get("batch_pair"), False)):
        ids = parse_plan(ins.get("pair_plan") or "")
        if ids:
            use = order_by_plan(cards, ids)
            if use:
                return src, use
        return src, order_by_pair(picked(cards))

    # 二、正常模式：源节点本次**只输出 cards[card_index] 一张**（原始顺序）
    try:
        ci = int(_first(ins.get("card_index"), 0) or 0)
    except Exception:
        ci = 0
    if ci < 0:
        ci = 0
    if ci >= len(cards):
        ci = len(cards) - 1
    return src, [cards[ci]]


def all_sources(prompt, self_id):
    """2026-12-09：本次 prompt 里**所有**「图片批量加载」各自这次输出的卡片列表。
    返回 {节点id: [卡片...]}，收图时逐张记下，看图器多栏对比按它精确配原图。"""
    out = {}
    if not prompt:
        return out
    me = str(self_id)
    for nid, node in prompt.items():
        if str(nid) == me or not isinstance(node, dict):
            continue
        if str(node.get("class_type") or "") != NODE_IMAGE:
            continue
        try:
            fake = {"__q__": {"class_type": "_", "inputs": {"x": [str(nid), 0]}}}
            fake.update(prompt)
            _, cards = source_order(fake, "__q__")
            if cards:
                out[str(nid)] = cards
        except Exception:
            continue
    return out
