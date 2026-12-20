# -*- coding: utf-8 -*-
"""
watermark.py —— 插件水印的**权威副本**（后端）。

与 batch-Buchi / Smart-Buchi 同一套机制：
- 文案与校验值只存在本文件；前端只负责显示 + 复算哈希；
- 任何一处被改动都会被判定"校验失败"，服务端日志与前端同时报警。

必须诚实说明：本地水印无法做到 100% 不可篡改，
它的作用是"改动一定会被发现并暴露"。
"""

# 固定文案（唯一权威副本；如需更改请同步更新 WATERMARK_DJB2）
WATERMARK_TEXT = "🔒 插件更新关注抖音66953312173"

# WATERMARK_TEXT 的 UTF-8 djb2 哈希（纯 JS 侧也用同一算法复算）
WATERMARK_DJB2 = 0x90AE33F4


def djb2(text):
    """与前端完全一致的 djb2 实现（对 UTF-8 字节计算）。"""
    data = text.encode("utf-8")
    h = 5381
    for b in data:
        h = ((((h << 5) + h) & 0xFFFFFFFF) + b) & 0xFFFFFFFF
    return h


def verify(text=None):
    """校验文案。返回 (是否通过, 实际哈希, 期望哈希)。"""
    t = WATERMARK_TEXT if text is None else str(text)
    return djb2(t) == WATERMARK_DJB2, djb2(t), WATERMARK_DJB2


def payload():
    """给前端的返回内容。前端用 expect_hash 复算 received 文本。"""
    ok, actual, expect = verify()
    return {
        "text": WATERMARK_TEXT,
        "expect_hash": "0x%08x" % expect,
        "actual_hash": "0x%08x" % actual,
        "ok": bool(ok),
    }


def loud_selfcheck():
    """导入时自检：文案被动过就在服务端日志里醒目报警。"""
    ok, actual, expect = verify()
    if ok:
        print("[Buchi Skill Director] 水印自检通过: %s (%s)" % (WATERMARK_TEXT, "0x%08x" % actual))
    else:
        print("!" * 68)
        print("[Buchi Skill Director] !!!! 水印自检失败 !!!!")
        print("[Buchi Skill Director] !!!! 期望 %s / 实际 %s —— 本插件文件被修改过 !!!!"
              % ("0x%08x" % expect, "0x%08x" % actual))
        print("[Buchi Skill Director] !!!! 请勿使用来源不明的副本 !!!!")
        print("!" * 68)
    return ok
