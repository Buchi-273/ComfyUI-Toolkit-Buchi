# -*- coding: utf-8 -*-
"""
folder_pick_worker.py
=====================
**独立子进程**里跑的系统选择窗口（文件夹 / 文件）。

为什么不直接在 ComfyUI 进程里弹
-------------------------------
ComfyUI 的 HTTP 接口跑在 asyncio 事件循环里。tkinter 是阻塞式的，
直接在请求处理函数里创建窗口会把整个事件循环卡住（前端转圈、队列停摆）。
所以这里用**独立子进程**弹窗：

    ComfyUI 线程  --subprocess-->  本脚本（tkinter）  --stdout(JSON)-->  ComfyUI 线程

对使用者来说体验完全一样（照样弹系统窗口、照样鼠标点），
但 ComfyUI 自己不会卡。

参数通过 **标准输入** 以 JSON 传入（不走 argv）——
Windows 下 argv 传中文会经过系统 ANSI 代码页，容易乱码，stdin 用 UTF-8 最稳。
"""

import json
import os
import sys


def _read_req():
    try:
        raw = sys.stdin.buffer.read()
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))
    except Exception:
        return {}


def _emit(obj):
    try:
        sys.stdout.buffer.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))
        sys.stdout.buffer.flush()
    except Exception:
        pass


def main():
    req = _read_req()
    mode = str(req.get("mode") or "dir")          # dir | files
    title = str(req.get("title") or "请选择")
    initial = str(req.get("initial") or "")
    filetypes = req.get("filetypes") or []

    result = {"ok": False, "paths": [], "error": ""}

    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        # 尽量浮到最前面，免得被 ComfyUI 窗口挡住找不到
        try:
            root.attributes("-topmost", True)
        except Exception:
            pass
        root.update()

        init_dir = initial if initial and os.path.isdir(initial) else None

        if mode == "dir":
            picked = filedialog.askdirectory(
                title=title, initialdir=init_dir, mustexist=True,
            )
            paths = [picked] if picked else []
        elif mode == "files":
            ft = []
            for item in filetypes:
                try:
                    ft.append((str(item[0]), str(item[1])))
                except Exception:
                    continue
            if not ft:
                ft = [("所有文件", "*.*")]
            picked = filedialog.askopenfilenames(
                title=title, initialdir=init_dir, filetypes=ft,
            )
            # tkinter 在 Windows 上返回的是 "a.txt b.txt" 这样的一整串
            if isinstance(picked, str):
                picked = root.tk.splitlist(picked)
            paths = [p for p in list(picked or []) if p]
        elif mode == "save":
            picked = filedialog.asksaveasfilename(
                title=title, initialdir=init_dir,
                defaultextension=".txt",
                filetypes=[("文本文件", "*.txt"), ("所有文件", "*.*")],
            )
            paths = [picked] if picked else []
        else:
            result["error"] = "未知的弹窗类型：%s" % mode

        try:
            root.destroy()
        except Exception:
            pass

        result["paths"] = [str(p) for p in paths]
        result["ok"] = len(paths) > 0

    except Exception as e:                       # noqa: BLE001
        result["error"] = "%s: %s" % (type(e).__name__, e)
        result["ok"] = False

    _emit(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
