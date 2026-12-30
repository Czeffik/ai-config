"""Describe matrix settings and recovery guidance from supplied checkpoint data."""

from itertools import product
import re

from domain.benchmark import nonempty
from domain.decision_publication import EFFORTS, TIERS
from domain.model_settings import require_distinct_efforts


MODES = {
    "quick": (TIERS[:2], ("low",)),
    "screening": (TIERS, ("low",)),
    "full": (TIERS, EFFORTS),
}


def validate_selection(saved, *, require_complete):
    if saved["provider"] != "openai":
        raise ValueError("Unsupported decision matrix protocol")
    if saved.get("mode") not in (*MODES, "custom"):
        raise ValueError("Invalid recorded matrix mode")
    models, efforts = saved["models"], saved["efforts"]
    if (not isinstance(models, dict) or not models or not set(models) <= set(TIERS)
            or not all(map(nonempty, models.values())) or not isinstance(efforts, list)
            or not efforts or len(efforts) != len(set(efforts)) or not set(efforts) <= set(EFFORTS)):
        raise ValueError("Invalid recorded tiers or efforts")
    mapped = saved.get("effort_map")
    if (not isinstance(mapped, dict) or set(mapped) != set(efforts)
            or not all(map(nonempty, mapped.values()))):
        raise ValueError("Invalid recorded client efforts")
    require_distinct_efforts(mapped)
    if require_complete and len(saved.get("batch_sha256", [])) != len(models) * len(efforts):
        raise ValueError("Incomplete decision matrix")


def settings(selection):
    mapped = selection["effort_map"]
    return product(selection["models"].items(), (mapped[effort] for effort in selection["efforts"]))


def recovery(context):
    original = context.get("source_revision", context.get("revision", ""))
    suffix = f" {original}" if re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", original) else ""
    message = f"Use the original revision{suffix} to resume."
    if context.get("revision") == "local preview":
        message += " Restore any original draft inputs for the preview."
    return message


def _archive_slot(name):
    match = re.fullmatch(r"interrupted-([0-9]{3})-[a-f0-9]{32}", name)
    if not match:
        raise ValueError("Invalid retry archive identifier")
    return match[1]
