"""Small experiment inputs for tests without a participant or external repository."""

def example():
    return {
        "version": 1, "name": "sample",
        "tasks": [{"name": "edit", "prompt": "Deliver the requested change.",
                   "inputs": [{"name": "project", "type": "git", "source": "repo", "revision": "main"}],
                   "environment": {"network": False}}],
        "executors": [{"name": "work", "tasks": ["edit"], "factor": "workflow",
                       "settings": {"model": "gpt-6.1-terra", "effort": "low", "service_tier": "default"},
                       "variants": [{"name": "one", "adapter": "plain"}]}],
        "execution": {"budgets": {"attempt_seconds": 1800, "call_seconds": 1200, "task_calls": 20,
                                  "task_token_threshold": None},
                      "approval": {"task_plan": "delegated", "skills_plan": "delegated", "human_release": False},
                      "retry": {"limit": 0, "on": []}},
        "graders": [{"name": "check", "python": "check.py", "image": "sha256:" + "1" * 64,
                     "tasks": ["edit"], "evidence": "source", "required": True}],
        "reporting": {"layout": "summary", "metrics": ["acceptance", "tokens"]},
    }
