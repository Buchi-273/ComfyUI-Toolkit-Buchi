# -*- coding: utf-8 -*-
"""配置管理：config/settings.json。

- API 密钥只存在配置文件里；对外（HTTP GET / 日志 / 异常）一律遮蔽；
- 「恢复默认」只重置本文件约定字段，绝不动用户 Skill / 日志 / 本地识别规则。
"""
import json
import os
import threading

_lock = threading.Lock()

DEFAULTS = {
    "service_type": "ollama",          # ollama | openai
    "base_url": "http://127.0.0.1:11434",
    "model": "",
    "api_key": "",
    "timeout": 30,
    "retries": 2,
    "context_length": 8192,
    "text_capability": True,
    "vision_capability": False,
    "max_output_tokens": 1024,
    "auto_start_service": True,   # Ollama 连不上时自动拉起服务（免手动点启动器）
    # 2026-11-30 发布前修复：程序/模型目录不再写死本机路径。
    # 留空 = 自动探测（环境变量 BUCHI_OLLAMA_EXE → PATH → 常见安装位置）。
    "ollama_executable": "",      # ollama 可执行文件绝对路径；留空自动探测
    "ollama_models_dir": "",      # OLLAMA_MODELS；留空用 Ollama 自己的默认
    "skill_models": {},           # 每 Skill 的模型覆盖 {skill_id: {model, vision}}；空 = 自动匹配
    "chunk_threshold_chars": 8000,  # 纯文本超过该字数自动分块逐块调用（0 = 关闭分块）
}

_MASK = "********"


def _config_path(config_dir):
    return os.path.join(config_dir, "settings.json")


def load(config_dir):
    """读配置，缺的字段用默认值补齐。返回完整 dict（含明文 key，仅供内部使用）。"""
    cfg = dict(DEFAULTS)
    path = _config_path(config_dir)
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            for k in DEFAULTS:
                if k in data:
                    cfg[k] = data[k]
    except (OSError, ValueError):
        pass
    # 类型矫正
    for k in ("timeout", "retries", "context_length", "max_output_tokens", "chunk_threshold_chars"):
        try:
            cfg[k] = int(cfg[k])
        except (TypeError, ValueError):
            cfg[k] = DEFAULTS[k]
    for k in ("text_capability", "vision_capability"):
        cfg[k] = bool(cfg[k])
    if not isinstance(cfg.get("skill_models"), dict):
        cfg["skill_models"] = {}
    return cfg


def save(config_dir, patch):
    """合并保存。只接受 DEFAULTS 里存在的键。返回 (cfg, error)。"""
    with _lock:
        cfg = load(config_dir)
        for k, v in (patch or {}).items():
            if k in DEFAULTS and k != "api_key" or k == "api_key":
                # api_key 传空串 = 清除；传掩码 = 保持不变
                if k == "api_key" and v == _MASK:
                    continue
                cfg[k] = v
        # 类型矫正
        for k in ("timeout", "retries", "context_length", "max_output_tokens", "chunk_threshold_chars"):
            try:
                cfg[k] = int(cfg[k])
            except (TypeError, ValueError):
                cfg[k] = DEFAULTS[k]
        if not isinstance(cfg.get("skill_models"), dict):
            cfg["skill_models"] = {}
        try:
            os.makedirs(config_dir, exist_ok=True)
            with open(_config_path(config_dir), "w", encoding="utf-8") as f:
                json.dump(cfg, f, ensure_ascii=False, indent=2)
            return cfg, None
        except OSError as e:
            return cfg, "配置写入失败：%s" % e


def masked(cfg):
    """对外展示用：密钥遮蔽。"""
    out = dict(cfg)
    key = out.get("api_key") or ""
    out["api_key"] = _MASK if key else ""
    out["api_key_set"] = bool(key)
    return out


def reset(config_dir):
    """恢复默认（只重置本文件字段）。"""
    with _lock:
        try:
            os.makedirs(config_dir, exist_ok=True)
            with open(_config_path(config_dir), "w", encoding="utf-8") as f:
                json.dump(dict(DEFAULTS), f, ensure_ascii=False, indent=2)
            return None
        except OSError as e:
            return "配置重置失败：%s" % e
