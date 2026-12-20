-- ============================================================
-- ComfyUI Model Auto Adapter-Buchi · 本地索引数据库结构
-- 引擎：SQLite（WAL）
-- 说明：所有语句都是幂等的（IF NOT EXISTS），每次启动执行一遍即可。
-- ============================================================

CREATE TABLE IF NOT EXISTS meta (
    key         TEXT PRIMARY KEY,
    value       TEXT
);

-- ------------------------------------------------------------
-- 模型索引：记录扫描到的每一个模型文件
-- status: ok | missing | in_progress | suspicious
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS models (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    abs_path    TEXT    NOT NULL UNIQUE,
    norm_path   TEXT    NOT NULL,              -- 小写、正斜杠规范化路径（比对用，不展示）
    file_name   TEXT    NOT NULL,
    norm_name   TEXT    NOT NULL,              -- 小写文件名（检索用）
    ext         TEXT,
    size        INTEGER,
    mtime       REAL,
    category    TEXT,                          -- ComfyUI 模型类别，未注册目录为 NULL
    root        TEXT,                          -- 命中的扫描根目录
    rel_path    TEXT,                          -- 相对该类别根的路径
    sha256      TEXT,
    sha256_at   REAL,
    status      TEXT    DEFAULT 'ok',
    inode_key   TEXT,                          -- 设备号+inode，用于文件搬家后重新定位
    first_seen  REAL,
    last_seen   REAL
);

CREATE INDEX IF NOT EXISTS idx_models_norm_name ON models(norm_name);
CREATE INDEX IF NOT EXISTS idx_models_category  ON models(category);
CREATE INDEX IF NOT EXISTS idx_models_sha256    ON models(sha256);

-- ------------------------------------------------------------
-- 别名：工作流里写的名字 → 本地实际文件
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS aliases (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    alias           TEXT NOT NULL,
    category        TEXT,
    target_abs_path TEXT,
    created_at      REAL,
    UNIQUE(alias, category)
);

-- ------------------------------------------------------------
-- 用户确认过的映射：同类问题下次直接复用
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mappings (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    category        TEXT NOT NULL,
    workflow_value  TEXT NOT NULL,
    local_abs_path  TEXT NOT NULL,
    choice          TEXT,
    node_type       TEXT,
    confirmed       INTEGER DEFAULT 1,
    times_used      INTEGER DEFAULT 0,
    created_at      REAL,
    last_used       REAL,
    UNIQUE(category, workflow_value, local_abs_path)
);

-- ------------------------------------------------------------
-- 文件移动事务：每一次归位/撤销都留痕，可回溯
-- state: planned | copying | copied | installed | source_removed | done
--        | failed | cancelled | undone | interrupted
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS moves (
    tx_id           TEXT PRIMARY KEY,
    src_path        TEXT NOT NULL,
    dst_path        TEXT NOT NULL,
    size            INTEGER,
    sha256          TEXT,
    cross_device    INTEGER DEFAULT 0,
    state           TEXT NOT NULL,
    stage           TEXT,
    category        TEXT,
    workflow_value  TEXT,
    mode            TEXT DEFAULT 'copy',       -- copy（默认，保留源文件）| move（复制→校验→删源）
    src_existed     INTEGER DEFAULT 1,
    created_at      REAL,
    updated_at      REAL,
    undone_at       REAL,
    error           TEXT
);

CREATE INDEX IF NOT EXISTS idx_moves_state ON moves(state);
CREATE INDEX IF NOT EXISTS idx_moves_dst   ON moves(dst_path);

-- ------------------------------------------------------------
-- 适配历史：每次检测/校准/归位的结果快照
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS adaptations (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint     TEXT,
    workflow_name   TEXT,
    mode            TEXT,                      -- analyze | calibrate | relocate | undo
    summary_json    TEXT,
    created_at      REAL
);

CREATE INDEX IF NOT EXISTS idx_adapt_fp ON adaptations(fingerprint);

-- ------------------------------------------------------------
-- 错误日志（同时也会写 logs/ 文本日志）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS errors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          REAL,
    scope       TEXT,
    level       TEXT,
    message     TEXT,
    detail      TEXT
);

-- ------------------------------------------------------------
-- 扫描运行记录
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scan_runs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    started         REAL,
    finished        REAL,
    roots_json      TEXT,
    scanned         INTEGER,
    added           INTEGER,
    updated         INTEGER,
    removed         INTEGER,
    skipped         INTEGER,
    in_progress     INTEGER,
    errors_json     TEXT
);
