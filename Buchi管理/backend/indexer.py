# -*- coding: utf-8 -*-
"""
indexer.py
==========
SQLite 数据访问层。

要点：
  · 每个线程一条连接（threading.local），ComfyUI 是多线程环境，共用一条连接会炸。
  · WAL 模式 + busy_timeout，读写互不阻塞。
  · 启动做完整性检查；结构升级前先备份（E05）。
  · 所有对外方法都自带异常兜底：索引坏了也不能把 ComfyUI 拉下水（E03/E04）。
"""

import json
import os
import sqlite3
import threading
import time
from typing import Any, Iterable

from . import logger as logmod
from .config_manager import CONFIG
from .constants import (
    SCHEMA_VERSION,
    TX_INCOMPLETE_STATES,
)


def _norm(p: str) -> str:
    return os.path.normpath(os.path.abspath(p)).replace("\\", "/").lower()


class Indexer:
    def __init__(self) -> None:
        self._local = threading.local()
        self._lock = threading.Lock()
        self._ready = False
        self._last_error = ""

    # ---------------- 连接 ----------------
    def _schema_path(self) -> str:
        from .config_manager import plugin_dir  # 局部导入避免环

        return os.path.join(plugin_dir(), "database", "schema.sql")

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(CONFIG.db_path, timeout=30, check_same_thread=False)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA synchronous=NORMAL")
        con.execute("PRAGMA busy_timeout=30000")
        con.execute("PRAGMA foreign_keys=ON")
        return con

    @property
    def con(self) -> sqlite3.Connection:
        con = getattr(self._local, "con", None)
        if con is None:
            con = self._connect()
            self._local.con = con
        return con

    def close_thread_conn(self) -> None:
        con = getattr(self._local, "con", None)
        if con is not None:
            try:
                con.close()
            except Exception:  # noqa: BLE001
                pass
            self._local.con = None

    # ---------------- 初始化 ----------------
    def init_db(self) -> bool:
        """建库/建表/轻量迁移。返回是否可用。"""
        if self._ready:
            return True
        with self._lock:
            if self._ready:
                return True
            try:
                CONFIG.ensure_dirs()
                con = self.con
                # 完整性检查（E03）：损坏则尝试用备份恢复
                if os.path.isfile(CONFIG.db_path):
                    try:
                        row = con.execute("PRAGMA quick_check").fetchone()
                        ok = row and str(row[0]).lower() == "ok"
                    except Exception:  # noqa: BLE001
                        ok = False
                    if not ok:
                        self._last_error = "数据库完整性检查失败"
                        logmod.warn("索引数据库完整性检查失败，尝试恢复")
                        if not self._restore_from_backup():
                            logmod.warn("无可用备份，改为重建索引（历史映射会丢失）")
                            self._recreate()
                            con = self.con
                with open(self._schema_path(), "r", encoding="utf-8") as f:
                    con.executescript(f.read())
                con.commit()
                self._ensure_columns()
                ver = self._get_meta("schema_version")
                if ver is None:
                    self._set_meta("schema_version", str(SCHEMA_VERSION))
                elif int(ver) < SCHEMA_VERSION:
                    # 升级前备份，失败就中止迁移（E05）
                    bak = CONFIG.backup_db()
                    if not bak:
                        logmod.warn("数据库结构升级前备份失败，暂缓迁移")
                    else:
                        self._migrate(int(ver))
                self._ready = True
                return True
            except Exception as e:  # noqa: BLE001
                self._last_error = f"数据库初始化失败: {e}"
                logmod.error(self._last_error, e)
                return False

    def _ensure_columns(self) -> None:
        """只做加法式补列，不重建表（V2.0 阶段 2：moves.mode）。

        老库里的历史事务没有 mode，按 move 处理（那是当时真实的行为）。
        """
        try:
            cols = {r[1] for r in self.con.execute("PRAGMA table_info(moves)").fetchall()}
            if cols and "mode" not in cols:
                self.con.execute("ALTER TABLE moves ADD COLUMN mode TEXT DEFAULT 'move'")
                self.con.commit()
                logmod.info("索引库已补充 moves.mode 列（旧记录按 move 处理）")
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"补充 moves.mode 列失败: {e}")

    def _migrate(self, from_ver: int) -> None:
        # 当前只有 v1，占位给后续版本
        self._set_meta("schema_version", str(SCHEMA_VERSION))
        logmod.info(f"数据库结构已从 v{from_ver} 迁移到 v{SCHEMA_VERSION}")

    def _recreate(self) -> None:
        self.close_thread_conn()
        try:
            for suffix in ("", "-wal", "-shm"):
                p = CONFIG.db_path + suffix
                if os.path.isfile(p):
                    os.replace(p, p + ".corrupt-%d" % int(time.time()))
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"隔离损坏数据库失败: {e}")

    def _restore_from_backup(self) -> bool:
        try:
            bdir = CONFIG.backup_dir
            if not os.path.isdir(bdir):
                return False
            files = sorted(
                (os.path.join(bdir, f) for f in os.listdir(bdir) if f.endswith(".db")),
                key=os.path.getmtime,
                reverse=True,
            )
            for f in files:
                try:
                    con = sqlite3.connect(f)
                    ok = con.execute("PRAGMA quick_check").fetchone()
                    con.close()
                    if not ok or str(ok[0]).lower() != "ok":
                        continue
                    self.close_thread_conn()
                    for suffix in ("-wal", "-shm"):
                        p = CONFIG.db_path + suffix
                        if os.path.isfile(p):
                            os.remove(p)
                    import shutil

                    shutil.copy2(f, CONFIG.db_path)
                    logmod.info(f"已从备份恢复索引数据库: {os.path.basename(f)}")
                    return True
                except Exception:  # noqa: BLE001
                    continue
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"备份恢复失败: {e}")
        return False

    # ---------------- meta ----------------
    def _get_meta(self, key: str) -> str | None:
        try:
            row = self.con.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
            return row["value"] if row else None
        except Exception:  # noqa: BLE001
            return None

    def _set_meta(self, key: str, value: str) -> None:
        self.con.execute(
            "INSERT INTO meta(key,value) VALUES(?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
        self.con.commit()

    def get_meta(self, key: str) -> str | None:
        return self._get_meta(key)

    def set_meta(self, key: str, value: str) -> None:
        self._set_meta(key, value)

    # ---------------- 模型索引 ----------------
    def upsert_model(self, rec: dict[str, Any], now: float | None = None) -> str:
        """写入/更新一条模型记录。返回 'added' | 'updated' | 'same'。"""
        now = now or time.time()
        abs_path = os.path.abspath(rec["abs_path"])
        row = self.con.execute(
            "SELECT id,size,mtime,category,status FROM models WHERE abs_path=?", (abs_path,)
        ).fetchone()
        if row is None:
            self.con.execute(
                """INSERT INTO models(abs_path,norm_path,file_name,norm_name,ext,size,mtime,
                       category,root,rel_path,sha256,sha256_at,status,inode_key,first_seen,last_seen)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    abs_path,
                    _norm(abs_path),
                    rec.get("file_name") or os.path.basename(abs_path),
                    (rec.get("file_name") or os.path.basename(abs_path)).lower(),
                    rec.get("ext") or os.path.splitext(abs_path)[1].lower(),
                    int(rec.get("size") or 0),
                    float(rec.get("mtime") or 0.0),
                    rec.get("category"),
                    rec.get("root"),
                    rec.get("rel_path"),
                    rec.get("sha256"),
                    rec.get("sha256_at"),
                    rec.get("status") or "ok",
                    rec.get("inode_key"),
                    now,
                    now,
                ),
            )
            self.con.commit()
            return "added"

        same = (
            int(row["size"] or -1) == int(rec.get("size") or 0)
            and abs(float(row["mtime"] or -1) - float(rec.get("mtime") or 0.0)) < 0.001
            and (row["category"] or None) == (rec.get("category") or None)
            and (row["status"] or "ok") == (rec.get("status") or "ok")
        )
        if same:
            self.con.execute("UPDATE models SET last_seen=? WHERE id=?", (now, row["id"]))
            self.con.commit()
            return "same"

        # 大小或修改时间变了 → 旧的 SHA256 一定失效，必须丢掉（重复检测靠它判重）
        stale = (
            int(row["size"] or -1) != int(rec.get("size") or 0)
            or abs(float(row["mtime"] or -1) - float(rec.get("mtime") or 0.0)) >= 0.001
        )
        sha = rec.get("sha256")
        if sha is not None:
            sha_sql, sha_args = "sha256=?, sha256_at=?", (sha, now)
        elif stale:
            sha_sql, sha_args = "sha256=NULL, sha256_at=NULL", ()
        else:
            sha_sql, sha_args = "", ()

        sets = """file_name=?,norm_name=?,ext=?,size=?,mtime=?,category=?,
                   root=?,rel_path=?,status=?,inode_key=?,last_seen=?"""
        args = [
            rec.get("file_name") or os.path.basename(abs_path),
            (rec.get("file_name") or os.path.basename(abs_path)).lower(),
            rec.get("ext") or os.path.splitext(abs_path)[1].lower(),
            int(rec.get("size") or 0),
            float(rec.get("mtime") or 0.0),
            rec.get("category"),
            rec.get("root"),
            rec.get("rel_path"),
            rec.get("status") or "ok",
            rec.get("inode_key"),
            now,
        ]
        if sha_sql:
            sets += "," + sha_sql
            args.extend(sha_args)
        args.append(row["id"])
        self.con.execute("UPDATE models SET %s WHERE id=?" % sets, tuple(args))
        self.con.commit()
        return "updated"

    def mark_missing_before(self, scan_started: float, roots: Iterable[str] | None = None) -> int:
        """本次扫描没见到的记录标 missing（不删除，保留历史）。"""
        try:
            cur = self.con.execute(
                "UPDATE models SET status='missing' WHERE last_seen < ? AND status != 'missing'",
                (scan_started,),
            )
            self.con.commit()
            return cur.rowcount or 0
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"标记缺失模型失败: {e}")
            return 0

    def revive_model(self, abs_path: str) -> None:
        try:
            self.con.execute(
                "UPDATE models SET status='ok', last_seen=? WHERE abs_path=?",
                (time.time(), os.path.abspath(abs_path)),
            )
            self.con.commit()
        except Exception:  # noqa: BLE001
            pass

    # ---------------- 阶段 5：目录/文件消失后的结账 ----------------
    # 原则：只改 status，绝不删除记录、绝不碰磁盘上的文件。
    def _ids_under(self, roots: Iterable[str], scan_started: float | None,
                   statuses: tuple[str, ...]) -> list[int]:
        """找出落在这些根目录下、需要结账的记录 id。"""
        marks = ",".join("?" * len(statuses))
        sql = f"SELECT id, abs_path FROM models WHERE status IN ({marks})"
        args: list[Any] = list(statuses)
        if scan_started is not None:
            sql += " AND last_seen < ?"
            args.append(scan_started)
        try:
            rows = self.con.execute(sql, args).fetchall()
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"读取待结账记录失败: {e}")
            return []
        roots_n = [_norm(r) for r in roots if r]
        ids: list[int] = []
        for r in rows:
            p = _norm(r["abs_path"])
            for root in roots_n:
                if p == root or p.startswith(root + "/"):
                    ids.append(r["id"])
                    break
        return ids

    def _set_status_ids(self, ids: list[int], status: str) -> int:
        if not ids:
            return 0
        try:
            for i in range(0, len(ids), 500):
                chunk = ids[i:i + 500]
                self.con.execute(
                    "UPDATE models SET status=? WHERE id IN (%s)" % ",".join("?" * len(chunk)),
                    [status, *chunk],
                )
            self.con.commit()
            return len(ids)
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"写入 {status} 状态失败: {e}")
            return 0

    def mark_missing_under(self, roots: Iterable[str], scan_started: float) -> int:
        """只在“确实完整扫过”的目录里判缺失：本轮没见到的记录 → missing（记录保留）。"""
        ids = self._ids_under(roots, scan_started, ("ok", "suspicious", "lost_root"))
        return self._set_status_ids(ids, "missing")

    def mark_lost_root(self, roots: Iterable[str]) -> int:
        """目录已停用 / 不可访问（盘没挂、目录被删）：其下记录 → lost_root。

        不判“文件被删”，因为根本没能去看；记录一条都不删。
        """
        ids = self._ids_under(roots, None, ("ok", "suspicious", "missing"))
        return self._set_status_ids(ids, "lost_root")

    def lost_records(self, limit: int = 3000) -> list[dict]:
        """索引里“文件不在本机”的记录：missing（文件被删/移走）+ lost_root（目录不可用）。"""
        try:
            rows = self.con.execute(
                """SELECT abs_path,file_name,category,root,size,mtime,status,last_seen
                     FROM models WHERE status IN ('missing','lost_root')
                     ORDER BY status DESC, category, abs_path LIMIT ?""",
                (int(limit),),
            ).fetchall()
            return [dict(r) for r in rows]
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"读取失联记录失败: {e}")
            return []


    def get_model(self, abs_path: str) -> dict | None:
        try:
            row = self.con.execute(
                "SELECT * FROM models WHERE abs_path=?", (os.path.abspath(abs_path),)
            ).fetchone()
            return dict(row) if row else None
        except Exception:  # noqa: BLE001
            return None

    def find_by_name(self, file_name: str, category: str | None = None,
                     include_missing: bool = False) -> list[dict]:
        sql = "SELECT * FROM models WHERE norm_name=?"
        args: list[Any] = [file_name.lower()]
        if category:
            sql += " AND category=?"
            args.append(category)
        if not include_missing:
            sql += " AND status IN ('ok','suspicious')"
        sql += " ORDER BY size DESC"
        try:
            return [dict(r) for r in self.con.execute(sql, args).fetchall()]
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"按文件名检索失败: {e}")
            return []

    def find_by_names(self, names: Iterable[str]) -> dict[str, list[dict]]:
        """批量按文件名检索，返回 {小写名: [记录]}。"""
        out: dict[str, list[dict]] = {}
        uniq = sorted({n.lower() for n in names if n})
        if not uniq:
            return out
        try:
            # 分块，避免 SQL 变量上限
            for i in range(0, len(uniq), 400):
                chunk = uniq[i:i + 400]
                marks = ",".join("?" * len(chunk))
                rows = self.con.execute(
                    f"SELECT * FROM models WHERE norm_name IN ({marks}) "
                    f"AND status IN ('ok','suspicious')",
                    chunk,
                ).fetchall()
                for r in rows:
                    out.setdefault(r["norm_name"], []).append(dict(r))
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"批量检索失败: {e}")
        return out

    @staticmethod
    def _strip_user_tags(stem: str) -> str:
        """剥离用户给模型手动加的中文/括号/星标备注，保留核心主干名。"""
        import re
        s = str(stem or "").strip()
        s = re.sub(r"【[^】]*】|（[^）]*）|\[[^\]]*\]|\([^)]*\)", "", s)
        s = re.sub(r"[★☆⭐]+", "", s)
        s = re.sub(r"[\s_\-]+$", "", s).strip()
        return s.lower()

    def find_normalized(self, file_name: str, category: str | None = None) -> list[dict]:
        """去用户自定义标签后的精准匹配（严格校验：类别一致 + 后缀一致 + 主干名完全一致）。"""
        raw_stem, raw_ext = os.path.splitext(file_name)
        target_stem = self._strip_user_tags(raw_stem)
        target_ext = raw_ext.lower()
        if not target_stem:
            return []
        sql = "SELECT * FROM models WHERE status IN ('ok','suspicious')"
        args: list[Any] = []
        if category:
            sql += " AND category=?"
            args.append(category)
        try:
            rows = self.con.execute(sql, args).fetchall()
        except Exception:  # noqa: BLE001
            return []
        hits = []
        for r in rows:
            o_stem, o_ext = os.path.splitext(r["file_name"])
            if target_ext and o_ext.lower() != target_ext:
                continue
            if self._strip_user_tags(o_stem) == target_stem:
                d = dict(r)
                d["similarity"] = 1.0
                hits.append(d)
        hits.sort(key=lambda d: -int(d["size"] or 0))
        return hits

    def find_fuzzy(self, file_name: str, category: str | None = None,
                   threshold: float = 0.86, limit: int = 8) -> list[dict]:
        """相似名候选（只用于向用户提供选项，绝不自动采用）。"""
        import difflib

        raw_stem, raw_ext = os.path.splitext(file_name)
        stem = raw_stem.lower()
        norm_stem = self._strip_user_tags(raw_stem)
        target_ext = raw_ext.lower()
        sql = "SELECT * FROM models WHERE status IN ('ok','suspicious')"
        args: list[Any] = []
        if category:
            sql += " AND category=?"
            args.append(category)
        try:
            rows = self.con.execute(sql, args).fetchall()
        except Exception:  # noqa: BLE001
            return []
        scored = []
        for r in rows:
            o_stem, o_ext = os.path.splitext(r["file_name"])
            if target_ext and o_ext.lower() != target_ext:
                continue
            other = o_stem.lower()
            other_norm = self._strip_user_tags(o_stem)
            score = max(
                difflib.SequenceMatcher(None, stem, other).ratio(),
                difflib.SequenceMatcher(None, norm_stem, other_norm).ratio() if (norm_stem and other_norm) else 0.0,
            )
            if score >= threshold:
                d = dict(r)
                d["similarity"] = round(score, 4)
                scored.append(d)
        scored.sort(key=lambda d: (-d["similarity"], -int(d["size"] or 0)))
        return scored[:limit]

    def set_sha256(self, abs_path: str, sha: str) -> None:
        try:
            self.con.execute(
                "UPDATE models SET sha256=?, sha256_at=? WHERE abs_path=?",
                (sha, time.time(), os.path.abspath(abs_path)),
            )
            self.con.commit()
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"写入 SHA256 失败: {e}")

    def stats(self) -> dict[str, Any]:
        out: dict[str, Any] = {"total": 0, "by_category": {}, "missing": 0,
                               "lost_root": 0,
                               "in_progress": 0, "indexed_at": None, "db_size": 0}
        try:
            out["total"] = self.con.execute(
                "SELECT COUNT(*) c FROM models WHERE status IN ('ok','suspicious')"
            ).fetchone()["c"]
            out["missing"] = self.con.execute(
                "SELECT COUNT(*) c FROM models WHERE status='missing'"
            ).fetchone()["c"]
            out["lost_root"] = self.con.execute(
                "SELECT COUNT(*) c FROM models WHERE status='lost_root'"
            ).fetchone()["c"]
            out["in_progress"] = self.con.execute(
                "SELECT COUNT(*) c FROM models WHERE status='in_progress'"
            ).fetchone()["c"]
            for r in self.con.execute(
                "SELECT category, COUNT(*) c FROM models WHERE status IN ('ok','suspicious') "
                "GROUP BY category ORDER BY c DESC"
            ).fetchall():
                out["by_category"][r["category"] or "(未注册目录)"] = r["c"]
            out["indexed_at"] = self._get_meta("last_scan_finished")
            out["db_size"] = os.path.getsize(CONFIG.db_path) if os.path.isfile(CONFIG.db_path) else 0
        except Exception as e:  # noqa: BLE001
            out["error"] = str(e)
        return out

    def all_paths(self) -> set[str]:
        try:
            return {r["abs_path"] for r in self.con.execute("SELECT abs_path FROM models")}
        except Exception:  # noqa: BLE001
            return set()

    # ---------------- 映射 ----------------
    def get_mapping(self, category: str, workflow_value: str) -> dict | None:
        try:
            row = self.con.execute(
                "SELECT * FROM mappings WHERE category=? AND workflow_value=? "
                "AND confirmed=1 ORDER BY last_used DESC LIMIT 1",
                (category, workflow_value),
            ).fetchone()
            return dict(row) if row else None
        except Exception:  # noqa: BLE001
            return None

    def add_mapping(self, category: str, workflow_value: str, abs_path: str,
                    choice: str | None, node_type: str | None = None) -> None:
        now = time.time()
        try:
            self.con.execute(
                """INSERT INTO mappings(category,workflow_value,local_abs_path,choice,node_type,
                       confirmed,times_used,created_at,last_used)
                   VALUES(?,?,?,?,?,1,1,?,?)
                   ON CONFLICT(category,workflow_value,local_abs_path) DO UPDATE SET
                       choice=excluded.choice,
                       confirmed=1,
                       times_used=mappings.times_used+1,
                       last_used=excluded.last_used""",
                (category, workflow_value, os.path.abspath(abs_path), choice, node_type, now, now),
            )
            self.con.commit()
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"写入映射失败: {e}")

    # ---------------- 事务 ----------------
    def create_move(self, tx: dict[str, Any]) -> None:
        now = time.time()
        self.con.execute(
            """INSERT INTO moves(tx_id,src_path,dst_path,size,sha256,cross_device,state,stage,
                   category,workflow_value,src_existed,created_at,updated_at,error,mode)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                tx["tx_id"], tx["src_path"], tx["dst_path"], tx.get("size"),
                tx.get("sha256"), int(bool(tx.get("cross_device"))),
                tx.get("state") or "planned", tx.get("stage") or "plan",
                tx.get("category"), tx.get("workflow_value"),
                int(bool(tx.get("src_existed", True))), now, now, tx.get("error"),
                tx.get("mode") or "copy",
            ),
        )
        self.con.commit()

    def update_move(self, tx_id: str, **fields: Any) -> None:
        if not fields:
            return
        fields["updated_at"] = time.time()
        cols = ",".join(f"{k}=?" for k in fields)
        self.con.execute(
            f"UPDATE moves SET {cols} WHERE tx_id=?", (*fields.values(), tx_id)
        )
        self.con.commit()

    def get_move(self, tx_id: str) -> dict | None:
        try:
            row = self.con.execute("SELECT * FROM moves WHERE tx_id=?", (tx_id,)).fetchone()
            return dict(row) if row else None
        except Exception:  # noqa: BLE001
            return None

    def list_moves(self, limit: int = 50, states: Iterable[str] | None = None) -> list[dict]:
        sql = "SELECT * FROM moves"
        args: list[Any] = []
        if states:
            states = list(states)
            sql += " WHERE state IN (%s)" % ",".join("?" * len(states))
            args.extend(states)
        sql += " ORDER BY updated_at DESC LIMIT ?"
        args.append(limit)
        try:
            return [dict(r) for r in self.con.execute(sql, args).fetchall()]
        except Exception:  # noqa: BLE001
            return []

    def incomplete_moves(self) -> list[dict]:
        return self.list_moves(limit=200, states=TX_INCOMPLETE_STATES)

    # ---------------- 历史/错误 ----------------
    def record_adaptation(self, fingerprint: str, workflow_name: str, mode: str,
                          summary: dict[str, Any]) -> int:
        try:
            cur = self.con.execute(
                "INSERT INTO adaptations(fingerprint,workflow_name,mode,summary_json,created_at) "
                "VALUES(?,?,?,?,?)",
                (fingerprint, workflow_name, mode,
                 json.dumps(summary, ensure_ascii=False), time.time()),
            )
            # 只留最近 500 条：每次打开工作流都会记一条，不清理会无限长
            self.con.execute(
                "DELETE FROM adaptations WHERE id <= (SELECT MAX(id) FROM adaptations) - 500"
            )
            self.con.commit()
            return int(cur.lastrowid or 0)
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"写入适配历史失败: {e}")
            return 0

    def list_adaptations(self, limit: int = 20) -> list[dict]:
        try:
            return [
                dict(r)
                for r in self.con.execute(
                    "SELECT * FROM adaptations ORDER BY id DESC LIMIT ?", (limit,)
                ).fetchall()
            ]
        except Exception:  # noqa: BLE001
            return []

    def log_error(self, scope: str, message: str, detail: str = "",
                  level: str = "error") -> None:
        try:
            self.con.execute(
                "INSERT INTO errors(ts,scope,level,message,detail) VALUES(?,?,?,?,?)",
                (time.time(), scope, level, message, str(detail)[:4000]),
            )
            self.con.commit()
        except Exception:  # noqa: BLE001
            pass

    def record_scan(self, rec: dict[str, Any]) -> None:
        try:
            self.con.execute(
                """INSERT INTO scan_runs(started,finished,roots_json,scanned,added,updated,
                       removed,skipped,in_progress,errors_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (
                    rec.get("started"), rec.get("finished"),
                    json.dumps(rec.get("roots") or [], ensure_ascii=False),
                    rec.get("scanned", 0), rec.get("added", 0), rec.get("updated", 0),
                    rec.get("removed", 0), rec.get("skipped", 0),
                    rec.get("in_progress", 0),
                    json.dumps(rec.get("errors") or [], ensure_ascii=False),
                ),
            )
            self.con.commit()
            self.set_meta("last_scan_finished", str(rec.get("finished") or time.time()))
        except Exception as e:  # noqa: BLE001
            logmod.warn(f"写入扫描记录失败: {e}")


INDEX = Indexer()
