"""Check reporting dependency direction and cycles without importing reporting modules."""

import ast
from graphlib import TopologicalSorter
from pathlib import Path
import unittest


RUNNER = Path(__file__).resolve().parent
DOMAIN_DEPENDENCIES = {
    "metric_fields": set(),
    "measurements": {"metric_fields"},
    "report_data": {"measurements", "metric_fields"},
    "report_pages": {"measurements", "metric_fields"},
    "workflow_score": set(),
}
ADAPTER_IMPORTS = {
    "artifacts": {"hashlib", "json", "pathlib", "shutil"},
    "decision_collection": {"benchmark", "decision_inputs", "matrix_checkpoint", "participant"},
    "decision_inputs": {"artifacts", "benchmark", "dataclasses", "fact_checks", "hashlib", "json",
                        "participant", "subprocess"},
    "decision_publication": {
        "account_usage", "benchmark", "datetime", "decimal", "decision_inputs", "fact_checks",
        "matrix_checkpoint", "matrix_run", "measurements", "metric_fields", "participant", "pathlib", "re",
    },
    "delivery_publication": {
        "artifacts", "clients", "datetime", "decimal", "decision_publication", "delivery_report",
        "delivery_review", "fact_checks", "grading", "hashlib", "json", "measurements", "metric_fields",
        "pathlib", "re", "research_roles", "snapshots", "workflow_checks",
    },
    "evaluate": {
        "argparse", "artifacts", "decision_collection", "decision_inputs", "decision_matrix",
        "decision_publication", "delivery", "fact_checks", "json", "matrix_checkpoint", "measurements",
        "model_settings",
        "os", "participant", "pathlib", "report_store", "subprocess", "sys", "tempfile", "trends", "uuid",
        "workflow_import", "workflow_prepare",
    },
    "matrix_checkpoint": {
        "artifacts", "contextlib", "datetime", "decision_inputs", "fact_checks", "fcntl", "itertools", "json",
        "participant", "pathlib", "re", "stat", "subprocess", "tempfile", "uuid",
    },
    "matrix_run": {
        "account_usage", "collections", "concurrent.futures", "datetime", "decimal", "decision_inputs", "fact_checks",
        "matrix_checkpoint", "participant", "subprocess", "time",
    },
    "report_store": {
        "artifacts", "contextlib", "fcntl", "measurements", "os", "pathlib",
        "report_data", "report_pages", "subprocess", "tempfile",
    },
    "workflow_import": {
        "datetime", "decimal", "delivery_checks", "hashlib", "json", "measurements", "metric_fields",
        "pathlib", "re", "runpy", "subprocess", "tempfile", "workflow_prepare", "workflow_score",
    },
    "workflow_prepare": {
        "artifacts", "hashlib", "json", "model_settings", "os", "pathlib", "re", "runtime_inputs",
        "shutil", "subprocess", "tempfile",
    },
}
PURE_STDLIB = {
    "__future__", "collections", "collections.abc", "dataclasses", "datetime",
    "decimal", "enum", "fractions", "functools", "hashlib", "itertools", "json", "math",
    "operator", "re", "statistics", "types", "typing",
}
EXTERNAL_CALLS = {"__import__", "breakpoint", "eval", "exec", "input", "open", "print"}


def imports_in(nodes):
    imports = {alias.name for node in nodes if isinstance(node, ast.Import) for alias in node.names}
    imports.update("." * node.level + (node.module or "") for node in nodes if isinstance(node, ast.ImportFrom))
    return imports


class ReportingArchitectureTests(unittest.TestCase):
    def test_imports_and_dependencies_follow_reporting_boundaries(self):
        permitted = {module: PURE_STDLIB | dependencies for module, dependencies in DOMAIN_DEPENDENCIES.items()}
        permitted.update(ADAPTER_IMPORTS)
        project_modules = {
            path.stem: path for path in RUNNER.glob("*.py") if not path.stem.startswith("test_")
        }
        graph = {}
        for module, source in project_modules.items():
            tree = ast.parse(source.read_text(), filename=str(source))
            nodes = list(ast.walk(tree))
            imports = imports_in(nodes)
            calls = {node.func.id for node in nodes if isinstance(node, ast.Call)
                     and isinstance(node.func, ast.Name)}
            graph[module] = imports & project_modules.keys()
            if module in permitted:
                with self.subTest(module=module):
                    self.assertLessEqual(imports, permitted[module])
                    if module in DOMAIN_DEPENDENCIES:
                        self.assertFalse(calls & EXTERNAL_CALLS)

        tuple(TopologicalSorter(graph).static_order())
