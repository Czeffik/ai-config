"""Check reporting dependency direction and cycles without importing reporting modules."""

import ast
from graphlib import TopologicalSorter
from pathlib import Path
import unittest


RUNNER = Path(__file__).resolve().parents[2] / "src"
DOMAIN_DEPENDENCIES = {
    "domain.metric_fields": set(),
    "domain.measurements": {"domain.metric_fields"},
    "domain.report_data": {"domain.measurements", "domain.metric_fields"},
    "interfaces.report_pages": {"domain.measurements", "domain.metric_fields"},
    "domain.workflow_score": set(),
}
ADAPTER_IMPORTS = {
    "infrastructure.artifacts": {"hashlib", "json", "pathlib", "shutil"},
    "infrastructure.decision_collection": {"domain.collection", "domain.benchmark", "infrastructure.decision_inputs", "infrastructure.matrix_checkpoint", "infrastructure.participant", "domain.trials"},
    "infrastructure.decision_inputs": {"infrastructure.artifacts", "domain.benchmark", "dataclasses", "domain.parsing", "hashlib", "json", "domain.trials",
                        "infrastructure.participant", "subprocess"},
    "infrastructure.decision_publication": {"domain.decision_publication",  "domain.trials",
        "domain.pricing", "domain.benchmark", "datetime", "decimal", "infrastructure.decision_inputs", "domain.parsing",
        "infrastructure.matrix_checkpoint", "infrastructure.matrix_run", "domain.measurements", "domain.metric_fields", "infrastructure.participant", "pathlib", "re",
    },
    "infrastructure.delivery_publication": {"domain.decision_publication",
        "infrastructure.artifacts", "infrastructure.clients", "domain.delivery_publication", "decimal", "infrastructure.decision_publication", "infrastructure.delivery_report",
        "domain.delivery_review", "infrastructure.delivery_review", "domain.parsing", "infrastructure.grading", "hashlib", "json", "domain.measurements", "domain.metric_fields",
        "pathlib", "re", "infrastructure.research_roles", "infrastructure.snapshots", "domain.workflow_checks",
    },
    "evaluate": {"interfaces.cli", "subprocess", "sys", "pathlib"},
    "interfaces.cli": {"interfaces.experiment", "interfaces.comparison", "domain.decision_publication",  "domain.trials",
        "argparse", "infrastructure.artifacts", "infrastructure.decision_collection", "infrastructure.decision_inputs", "interfaces.decision_matrix", "interfaces.report_pages", "infrastructure.cli_io",
        "infrastructure.decision_publication", "interfaces.delivery", "domain.parsing", "json", "domain.measurements", "domain.parsing",
        "infrastructure.decision_evaluation", "infrastructure.model_settings", "os", "pathlib", "infrastructure.report_store",
        "subprocess", "sys", "interfaces.trends", "infrastructure.workflow_import", "infrastructure.workflow_prepare",
    },
    "infrastructure.decision_evaluation": {"domain.matrix_checkpoint", "domain.decision_publication",  "domain.trials",
        "infrastructure.artifacts", "infrastructure.decision_collection", "infrastructure.decision_inputs", "infrastructure.decision_publication", "infrastructure.matrix_checkpoint",
        "infrastructure.participant", "pathlib", "infrastructure.report_store", "subprocess", "tempfile", "uuid",
    },
    "infrastructure.matrix_checkpoint": {"domain.matrix_checkpoint",  "domain.trials",
        "infrastructure.artifacts", "contextlib", "datetime", "infrastructure.decision_inputs", "domain.parsing", "fcntl", "itertools", "json",
        "infrastructure.participant", "pathlib", "re", "stat", "subprocess", "tempfile", "uuid",
    },
    "infrastructure.matrix_run": {"domain.matrix_checkpoint",  "domain.trials",
        "domain.pricing", "collections", "concurrent.futures", "datetime", "decimal", "infrastructure.decision_inputs", "domain.parsing",
        "infrastructure.matrix_checkpoint", "infrastructure.participant", "subprocess", "time", "domain.pricing",
    },
    "infrastructure.report_store": {
        "infrastructure.artifacts", "contextlib", "fcntl", "domain.measurements", "os", "pathlib",
        "domain.report_data", "interfaces.report_pages", "subprocess", "tempfile",
    },
    "infrastructure.workflow_import": {"domain.trials", "infrastructure.artifacts",
        "datetime", "decimal", "infrastructure.delivery_checks", "hashlib", "json", "domain.measurements", "domain.metric_fields",
        "os", "pathlib", "re", "runpy", "sqlite3", "subprocess", "tempfile", "infrastructure.workflow_prepare", "domain.workflow_score",
    },
    "infrastructure.workflow_prepare": {
        "infrastructure.artifacts", "domain.trials", "domain.workflow_prepare", "json", "infrastructure.legacy_runtime", "infrastructure.model_settings", "os", "pathlib", "re", "infrastructure.runtime_inputs",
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
    def test_domain_modules_depend_only_on_domain_and_pure_standard_library(self):
        domain = RUNNER / "domain"
        modules = {f"domain.{path.stem}" for path in domain.glob("*.py") if path.stem != "__init__"}
        graph = {}
        for path in domain.glob("*.py"):
            if path.stem == "__init__":
                continue
            name = f"domain.{path.stem}"
            nodes = list(ast.walk(ast.parse(path.read_text(), filename=str(path))))
            imports = imports_in(nodes)
            calls = {node.func.id for node in nodes if isinstance(node, ast.Call)
                     and isinstance(node.func, ast.Name)}
            with self.subTest(module=name):
                self.assertLessEqual(imports, PURE_STDLIB | modules)
                self.assertFalse(calls & EXTERNAL_CALLS)
            graph[name] = imports & modules
        tuple(TopologicalSorter(graph).static_order())

    def test_imports_and_dependencies_follow_reporting_boundaries(self):
        permitted = {module: PURE_STDLIB | dependencies for module, dependencies in DOMAIN_DEPENDENCIES.items()}
        permitted.update(ADAPTER_IMPORTS)
        project_modules = {
            ".".join(path.relative_to(RUNNER).with_suffix("").parts): path
            for path in RUNNER.rglob("*.py") if not path.stem.startswith("test_") and path.stem != "__init__"
        }
        project_modules["evaluate"] = RUNNER.parent / "evaluate.py"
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
