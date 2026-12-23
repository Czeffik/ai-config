"""Validate settings used in matched evaluation grids."""


def require_distinct_efforts(mapped):
    if len(set(mapped.values())) != len(mapped):
        raise ValueError("Selected effort levels must map to distinct Codex efforts")
