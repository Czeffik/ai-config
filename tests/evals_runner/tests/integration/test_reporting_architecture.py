"""Check reporting dependency direction and cycles without importing reporting modules."""

import ast
from graphlib import TopologicalSorter
from pathlib import Path
import unittest


RUNNER = Path(__file__).resolve().parents[2] / "src"
DOMAIN_DEPENDENCIES = {
    "domain.experiment_report": {"domain.pricing"},
    "domain.wallet_trends": {"domain.java_checks", "domain.trials"},
}
ADAPTER_IMPORTS = {
    "infrastructure.artifacts": {"hashlib", "pathlib", "shutil"},
    "evaluate": {"interfaces.experiment", "subprocess", "sys", "pathlib"},
    "interfaces.experiment_markdown": {"html", "math", "re", "domain.experiment_grades", "domain.experiment_report"},
    "interfaces.wallet_charts": {"collections", "datetime", "decimal", "html", "math",
                                 "domain.java_checks", "domain.wallet_trends"},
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
