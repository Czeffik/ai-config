"""Enforce runner dependency direction without importing runner modules."""

import ast
from graphlib import CycleError, TopologicalSorter
from pathlib import Path
import sys
import unittest


RUNNER = Path(__file__).resolve().parent.parent
# Test suites are consumers of the runner, not production components. The
# participant stub is a fixture executed as a separate simulated client.
NON_RUNNER_DIRS = {"functional", "integration", "unit", "__pycache__"}
NON_RUNNER_FILES = {"participant_stub.py"}
LAYERS = {"domain", "interfaces", "infrastructure"}
# Entrypoint scripts compose adapters and intentionally live at runner root.
ENTRYPOINTS = {"account_usage", "decision_matrix", "evaluate", "grading", "matrix", "run"}
# Domain calculations may use the standard library, but effectful modules
# belong in infrastructure. datetime and pathlib are not banned wholesale:
# their value types can be used without performing an external operation.
EFFECT_MODULES = {"subprocess", "socket", "urllib", "http", "sqlite3", "shutil", "tempfile", "fcntl", "os"}
EFFECT_CALLS = {"open", "print", "input", "exec", "eval", "__import__", "breakpoint"}


def inventory(root):
    modules = {}
    for path in root.rglob("*.py"):
        parts = path.relative_to(root).parts
        if parts[0] in NON_RUNNER_DIRS or path.name in NON_RUNNER_FILES or path.name.startswith("test_"):
            continue
        name_parts = list(path.relative_to(root).with_suffix("").parts)
        if name_parts[-1] == "__init__":
            name_parts.pop()
        if name_parts:
            modules[".".join(name_parts)] = path
    return modules


def imports_for(name, path, modules):
    """Resolve imports to existing runner modules, retaining external roots."""
    package = name if path.name == "__init__.py" else name.rpartition(".")[0]
    result = set()
    for node in ast.walk(ast.parse(path.read_text(), filename=str(path))):
        if isinstance(node, ast.Import):
            candidates = [alias.name for alias in node.names]
            required = candidates
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                parts = package.split(".") if package else []
                if node.level > len(parts):
                    raise ValueError(f"{path}:{node.lineno}: relative import outside runner")
                base = ".".join(parts[:len(parts) - node.level + 1] + ([node.module] if node.module else []))
            else:
                base = node.module or ""
            candidates = [base] + [f"{base}.{alias.name}" if base else alias.name for alias in node.names if alias.name != "*"]
            required = [base] if node.module else []
        else:
            continue
        for candidate in required:
            if candidate.split(".")[0] in LAYERS and candidate not in modules:
                result.add(f"<unresolved:{candidate}>")
        for candidate in candidates:
            if not candidate:
                continue
            # Importing a dotted name also executes its package initializers.
            parts = candidate.split(".")
            matches = [".".join(parts[:i]) for i in range(1, len(parts) + 1) if ".".join(parts[:i]) in modules]
            if matches:
                result.update(matches)
            elif candidate.split(".")[0] not in {"domain", "interfaces", "infrastructure"}:
                result.add(candidate)
    return result


class ArchitectureLayersTests(unittest.TestCase):
    def test_runner_dependencies_and_placement(self):
        modules = inventory(RUNNER)
        self.assertTrue(modules, "runner inventory is empty")
        graph = {}
        errors = []
        for name, path in sorted(modules.items()):
            layer = name.split(".")[0]
            if layer not in LAYERS and name not in ENTRYPOINTS:
                errors.append(f"{name}: runner module is outside an architecture layer")
            imports = imports_for(name, path, modules)
            graph[name] = (imports & modules.keys()) - {name}
            for dependency in sorted(imports):
                if dependency.startswith("<unresolved:"):
                    errors.append(f"{name}: {dependency}")
            if layer in LAYERS:
                for dependency in sorted(imports):
                    if dependency in ENTRYPOINTS:
                        errors.append(f"{name}: layer imports entrypoint {dependency}")
            if layer == "domain":
                for dependency in sorted(imports):
                    if dependency.startswith("<unresolved:"):
                        continue
                    root = dependency.split(".")[0]
                    if root in {"interfaces", "infrastructure"} or (root not in LAYERS and root not in sys.stdlib_module_names):
                        errors.append(f"{name}: domain imports {dependency}")
                    if root in EFFECT_MODULES:
                        errors.append(f"{name}: domain imports effect adapter {dependency}")
                tree = ast.parse(path.read_text(), filename=str(path))
                for node in ast.walk(tree):
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in EFFECT_CALLS:
                        errors.append(f"{name}:{node.lineno}: domain calls {node.func.id}")
            if layer == "infrastructure":
                for dependency in sorted(imports):
                    if dependency.split(".")[0] == "interfaces":
                        errors.append(f"{name}: infrastructure imports interface {dependency}")
        try:
            tuple(TopologicalSorter(graph).static_order())
        except CycleError as error:
            errors.append(f"runner import cycle: {' -> '.join(error.args[1])}")
        self.assertFalse(errors, "\n" + "\n".join(errors))
