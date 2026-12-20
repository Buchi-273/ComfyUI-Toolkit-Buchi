# -*- coding: utf-8 -*-
"""执行日志：logs/executions.json（追加 + 截断）。

- 只记元信息与错误，不落用户全文（防敏感内容堆积）、不落密钥；
- 能区分 成功 / 失败；最近使用列表从这里读。
"""
import json
import os
import threading
import time

_lock = threading.Lock()
MAX_ENTRIES = 500


class ExecutionLog(object):
    def __init__(self, log_file):
        self.log_file = log_file

    def _read(self):
        try:
            with open(self.log_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list):
                return data
        except (OSError, ValueError):
            pass
        return []

    def _write(self, entries):
        os.makedirs(os.path.dirname(self.log_file), exist_ok=True)
        tmp = self.log_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(entries, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.log_file)

    def append(self, skill_id, ok, ms, error=None, service="", model="", text_len=0, source="console"):
        """source: console | node | test"""
        entry = {
            "time": time.strftime("%Y-%m-%d %H:%M:%S"),
            "ts": time.time(),
            "skill": skill_id or "(未指定)",
            "ok": bool(ok),
            "ms": int(ms) if ms else None,
            "error": error or None,
            "service": service,
            "model": model,
            "text_len": int(text_len),
            "source": source,
        }
        with _lock:
            entries = self._read()
            entries.append(entry)
            if len(entries) > MAX_ENTRIES:
                entries = entries[-MAX_ENTRIES:]
            try:
                self._write(entries)
            except OSError:
                pass  # 日志失败不影响执行结果

    def recent(self, limit=50, status="all"):
        """status: all | ok | fail。最新在前。"""
        entries = self._read()
        if status == "ok":
            entries = [e for e in entries if e.get("ok")]
        elif status == "fail":
            entries = [e for e in entries if not e.get("ok")]
        return list(reversed(entries[-int(limit):]))

    def clear(self):
        with _lock:
            try:
                self._write([])
            except OSError as e:
                return "日志清空失败：%s"
        return None

    def stats(self):
        entries = self._read()
        ok = sum(1 for e in entries if e.get("ok"))
        return {"total": len(entries), "ok": ok, "fail": len(entries) - ok}
