"""Describe matrix settings and recovery guidance from supplied checkpoint data."""

from itertools import product
import re


def effort_map(selection):
    return selection.get("effort_map", {effort: effort for effort in selection["efforts"]})


def settings(selection):
    mapped = effort_map(selection)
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
