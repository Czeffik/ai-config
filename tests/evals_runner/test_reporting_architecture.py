"""Check reporting dependency direction and cycles without running domain modules."""

import ast
from graphlib import TopologicalSorter
from pathlib import Path
import unittest


RUNNER = Path(__file__).resolve().parent
DOMAIN_DEPENDENCIES = {
    "metric_fields": set(),
    "measurements": {"metric_fields"},
    "workflow_score": set(),
}
PURE_STDLIB = {
    "__future__", "collections", "collections.abc", "dataclasses", "datetime",
    "decimal", "enum", "fractions", "functools", "hashlib", "itertools", "math",
    "operator", "re", "statistics", "types", "typing",
}
EXTERNAL_CALLS = {"__import__", "breakpoint", "eval", "exec", "input", "open", "print"}


class ReportingArchitectureTests(unittest.TestCase):
    def test_domain_imports_and_dependencies_follow_reporting_boundaries(self):
        graph = {}
        for module, dependencies in DOMAIN_DEPENDENCIES.items():
            source = RUNNER / f"{module}.py"
            nodes = list(ast.walk(ast.parse(source.read_text(), filename=str(source))))
            imports = {alias.name for node in nodes if isinstance(node, ast.Import) for alias in node.names}
            imports.update("." * node.level + (node.module or "") for node in nodes
                           if isinstance(node, ast.ImportFrom))
            calls = {node.func.id for node in nodes if isinstance(node, ast.Call)
                     and isinstance(node.func, ast.Name)}
            graph[module] = imports & DOMAIN_DEPENDENCIES.keys()
            with self.subTest(module=module):
                self.assertLessEqual(imports, PURE_STDLIB | dependencies)
                self.assertFalse(calls & EXTERNAL_CALLS)

        tuple(TopologicalSorter(graph).static_order())
