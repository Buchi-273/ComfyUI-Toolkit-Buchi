# -*- coding: utf-8 -*-
"""
watermark.py
============
插件水印的**权威副本**。

为什么要放在后端(V15 加固 A/B)
------------------------------
之前文案硬编码在前端 JS 里,谁都能直接改掉。现在:
  - 文案与校验值只存在本文件(后端),前端只负责显示后端下发的内容;
  - 每次取水印都会重新计算哈希并与内置期望值比对,任何一处被改动都会
    被判定为"校验失败",并在**服务端日志**和**前端控制台**同时报警(B);
  - 前端还会用后端下发的期望值再独立复算一次(双保险)。

必须诚实说明:只要对方拥有本机文件权限,他/她同样可以改这个 Python 文件,
或者干脆删掉整个插件目录。**本地水印无法做到 100% 不可篡改**,
它的作用是"改动一定会被发现并暴露",而不是"技术上不可能被改"。
"""

# 固定文案(唯一权威副本;如需更改请同步更新 WATERMARK_DJB2)
WATERMARK_TEXT = "插件更新关注抖音66953312173"

# WATERMARK_TEXT 的 UTF-8 djb2 哈希(纯 JS 侧也用同一算法复算)
WATERMARK_DJB2 = 0x81B1B73F


def djb2(text):
    """与前端完全一致的 djb2 实现(对 UTF-8 字节计算)。"""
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
    """
    给前端的返回内容。前端用 expect_hash 复算 received 文本,
    两者对不上就显示"校验失败"。
    """
    ok, actual, expect = verify()
    return {
        "text": WATERMARK_TEXT,
        "expect_hash": "0x%08x" % expect,
        "actual_hash": "0x%08x" % actual,
        "ok": bool(ok),
    }


def loud_selfcheck():
    """导入时自检:文案被动过就在服务端日志里醒目报警(B)。"""
    ok, actual, expect = verify()
    if ok:
        print("[H3 Smart LoRA] 水印自检通过: %s (%s)" % (WATERMARK_TEXT, "0x%08x" % actual))
    else:
        print("!" * 68)
        print("[H3 Smart LoRA] !!!! 水印自检失败 !!!!")
        print("[H3 Smart LoRA] !!!! 期望 %s / 实际 %s —— 本插件文件被修改过 !!!!"
              % ("0x%08x" % expect, "0x%08x" % actual))
        print("[H3 Smart LoRA] !!!! 请勿使用来源不明的副本 !!!!")
        print("!" * 68)
    return ok
