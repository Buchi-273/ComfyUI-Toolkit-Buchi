# -*- coding: utf-8 -*-
"""功能 → 模型自动匹配。

解析优先级（高 → 低）：
1. 用户手动覆盖：config/settings.json 的 skill_models[skill_id]（控制台里手工换过且记住了）
2. Skill 自带推荐：SKILL.md frontmatter 的 recommended_model（进 _extra）
3. 注册表匹配：registries/model_match.json 按 task_types 匹配
4. 全局模型：settings.json 的 model（跟随模型服务页设置）

只做「选模型」的决策，不发起任何网络请求；模型可用性由调用方自查。
"""
import json
import os

_MATCH_FILE = "model_match.json"


def _load_table(registries_dir):
    path = os.path.join(registries_dir, _MATCH_FILE)
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


def _looks_vision(model_name, hints):
    low = (model_name or "").lower()
    return any(h.lower() in low for h in (hints or []))


def resolve(registries_dir, skill, cfg):
    """给定 skill info（registry.get 的返回）与全局配置，返回：
    {model, source, note, vision_needed, vision_ok, model_vision}
    source ∈ manual / skill / auto / global
    - vision_needed：该 Skill 是否需要看图
    - model_vision：解析出的模型是否被视为具备视觉能力
    - vision_ok：vision_needed 为 False 时恒 True；否则等于 model_vision 或全局 vision_capability
    model 可能为空串（连全局都没配）。
    """
    table = _load_table(registries_dir)
    hints = table.get("vision_model_hints") or []
    matches = table.get("matches") or []
    skill_models = cfg.get("skill_models") if isinstance(cfg.get("skill_models"), dict) else {}

    input_types = skill.get("input_types") or []
    task_types = skill.get("task_types") or []
    vision_needed = "image" in input_types

    override = skill_models.get(skill.get("id") or "")
    if isinstance(override, dict) and override.get("model"):
        model = str(override["model"])
        vision = bool(override.get("vision")) or _looks_vision(model, hints)
        return {"model": model, "source": "manual", "note": "用户手动指定（已记住）",
                "vision_needed": vision_needed, "model_vision": vision,
                "vision_ok": (not vision_needed) or vision}

    rec = (skill.get("_extra") or {}).get("recommended_model") \
        or skill.get("recommended_model")
    if rec:
        rec = str(rec)
        vision = _looks_vision(rec, hints)
        return {"model": rec, "source": "skill", "note": "Skill 自带推荐模型",
                "vision_needed": vision_needed, "model_vision": vision,
                "vision_ok": (not vision_needed) or vision}

    for m in matches:
        if m.get("task_type") in task_types and m.get("model"):
            vision = bool(m.get("vision")) or _looks_vision(m.get("model"), hints)
            return {"model": str(m["model"]), "source": "auto",
                    "note": m.get("note") or "按任务类型自动匹配",
                    "vision_needed": vision_needed, "model_vision": vision,
                    "vision_ok": (not vision_needed) or vision}

    model = str(cfg.get("model") or "")
    vision = _looks_vision(model, hints)
    return {"model": model, "source": "global",
            "note": "跟随全局模型（模型服务页设置）",
            "vision_needed": vision_needed, "model_vision": vision,
            "vision_ok": (not vision_needed) or bool(cfg.get("vision_capability")) or vision}
