"""Provide a fresh synthetic configuration for each model selection scenario."""


def team_settings():
    return {
        "defaults": {
            "coordinator": "frontier",
            "worker": {"tier": "advanced", "effort": "high"},
            "reviewer": {"tier": "advanced", "effort": "high"},
        },
        "providers": {
            "openai": {"frontier": "lead", "advanced": "large", "lightweight": "small",
                       "standard": {"model": "regular", "effort": "medium"}},
            "anthropic": {"advanced": "alternate"},
        },
        "efforts": {"openai": {"codex": {"low": "low", "medium": "medium", "high": "high"}}},
        "provider_overrides": {
            "anthropic": {"defaults": {"worker": {"tier": "inherit", "effort": "default"}}},
        },
        "review_specialists": {},
        "skills": {
            "deliver-task": {"roles": {"planner": "worker", "implementer": "worker", "reviewer": "reviewer"}},
            "define-task": {"roles": {"planner": "worker"}},
            "implement-change": {"roles": {}},
            "resolve-conflict": {"roles": {"implementer": "worker"}},
            "research-topic": {
                "roles": {"researcher": "worker"},
                "recommendations": {"openai": {"scope": "fixture", "researcher": "standard"}},
            },
        },
    }
