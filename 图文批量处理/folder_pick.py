# -*- coding: utf-8 -*-
"""
folder_pick.py
==============
在**独立子进程**里弹系统选择窗口（文件夹 / 文件），返回用户选中的路径。

对外只有一个 pick()，失败一律返回 {"ok": False, "error": "看得懂的中文"}，
绝不抛异常、绝不让前端卡住。

为什么用子进程：见 folder_pick_worker.py 顶部说明（避免 tkinter 卡住
ComfyUI 的 asyncio 事件循环）。
"""

import json
import os
import subprocess
import sys
import threading

_WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "folder_pick_worker.py")

# 同一时间只允许一个弹窗，否则连点两次会弹出两个框，用户分不清
_PICK_LOCK = threading.Lock()

# 默认超时（秒）。用户慢慢翻盘也不至于等太久。
DEFAULT_TIMEOUT = 300


def pick(mode="dir", title="请选择", initial="", filetypes=None, timeout=DEFAULT_TIMEOUT):
    """
    弹出系统选择窗口。

    mode      : "dir"（选文件夹）/ "files"（多选文件）/ "save"（另存为）
    title     : 窗口标题（中文）
    initial   : 打开时定位到的目录
    filetypes : [("文本文件", "*.txt"), ...]，仅 mode="files" 用
    返回      : {"ok": bool, "paths": [...], "error": "...", "canceled": bool}
    """
    exe = sys.executable
    if not exe or not os.path.isfile(exe):
        return {"ok": False, "paths": [], "canceled": False,
                "error": "找不到 Python 解释器，无法弹出系统选择窗口。可以改用「手填路径」。"}
    if not os.path.isfile(_WORKER):
        return {"ok": False, "paths": [], "canceled": False,
                "error": "选择窗口的辅助脚本缺失（folder_pick_worker.py）。"}

    req = {
        "mode": mode,
        "title": title,
        "initial": initial,
        "filetypes": filetypes or [],
    }

    if not _PICK_LOCK.acquire(blocking=False):
        return {"ok": False, "paths": [], "canceled": False,
                "error": "已经有一个选择窗口开着，请先在那边选完。"}

    try:
        proc = subprocess.run(
            [exe, _WORKER],
            input=json.dumps(req, ensure_ascii=False).encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            # 不弹黑框
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "paths": [], "canceled": False,
                "error": "选择窗口等待超时（%d 秒）。可以再点一次，或改用手填路径。" % timeout}
    except Exception as e:                       # noqa: BLE001
        return {"ok": False, "paths": [], "canceled": False,
                "error": "打开选择窗口失败：%s: %s" % (type(e).__name__, e)}
    finally:
        try:
            _PICK_LOCK.release()
        except Exception:
            pass

    raw = (proc.stdout or b"").decode("utf-8", errors="replace").strip()
    if not raw:
        err = (proc.stderr or b"").decode("utf-8", errors="replace").strip()
        if err:
            return {"ok": False, "paths": [], "canceled": False,
                    "error": "选择窗口没有返回结果（%s）。可以改用手填路径。" % err.splitlines()[-1][:120]}
        return {"ok": False, "paths": [], "canceled": False,
                "error": "选择窗口没有返回结果，可能被系统拦截了。"}

    try:
        data = json.loads(raw)
    except Exception:
        return {"ok": False, "paths": [], "canceled": False,
                "error": "选择窗口返回的内容无法识别。"}

    paths = [p for p in (data.get("paths") or []) if p]
    ok = bool(data.get("ok")) and bool(paths)
    return {
        "ok": ok,
        "paths": paths,
        "canceled": (not ok) and not data.get("error"),
        "error": str(data.get("error") or ""),
    }
