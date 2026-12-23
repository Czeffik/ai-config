"""Grade a Java 21 wallet in isolated containers using trusted probes and pinned ArchUnit."""

import os
from pathlib import Path
import re
import shutil
import tempfile

from artifacts import PROJECTS_DIR, SUITE, copy_fixture, file_digest, fixture_file
from delivery_checks import container, grade_suites, resolve_image


FIXTURE = PROJECTS_DIR / "java"
STARTER = FIXTURE / "project"
STANDARDS = SUITE / "standards/java"
STANDARD_FILES = ("grade.sh", "ArchitectureChecks.java")
STARTER_FILES = (
    "README.md", "TASK.md", "src/main/java/desk/Main.java", "src/main/java/desk/domain/Command.java",
    "src/main/java/desk/domain/Event.java", "src/main/java/desk/domain/Wallet.java",
    "src/main/java/desk/domain/WalletPort.java", "src/main/java/desk/domain/WalletService.java",
    "src/main/java/desk/infrastructure/FileWallet.java", "src/main/java/desk/interfaces/Cli.java",
    "src/test/java/PublicChecks.java",
)
REFERENCE_FILES = (
    "src/main/java/desk/domain/Command.java", "src/main/java/desk/domain/Event.java",
    "src/main/java/desk/domain/Payment.java", "src/main/java/desk/domain/Wallet.java",
    "src/main/java/desk/domain/WalletService.java", "src/main/java/desk/infrastructure/FileWallet.java",
    "src/main/java/desk/interfaces/Cli.java", "src/test/java/SubmissionTests.java",
)
VIOLATION_FILES = (
    "src/main/java/desk/Main.java", "src/main/java/desk/domain/BadDecision.java",
    "src/main/java/desk/infrastructure/BadStore.java", "src/main/java/desk/interfaces/BadCli.java",
)
JARS = {
    "archunit-1.4.1.jar": "6a92458c544308e42ca534cfcbdb6f1947ea4a9ca8717e087cd671d31f2d9b0c",
    "slf4j-api-2.0.17.jar": "7b751d952061954d5abfed7181c1f645d336091b679891591d63329c622eb832",
}
RULES = ("layout", "domain_dependencies", "interface_dependencies", "infrastructure_dependencies",
         "package_cycles", "port_contract", "port_adapters", "command_event", "domain_fields",
         "domain_io", "domain_telemetry", "domain_time")
TOTALS = {"public": 2, "hidden": 6, "architecture": len(RULES), "submitted": 1}


def jar_source(name):
    libs = os.environ.get("AI_CONFIG_JAVA_LIBS")
    if libs:
        return Path(libs) / name
    module, version = name.removesuffix(".jar").rsplit("-", 1)
    group = "com.tngtech.archunit" if module == "archunit" else "org.slf4j"
    maven = Path.home() / ".m2/repository" / group.replace(".", "/") / module / version / name
    if maven.is_file():
        return maven
    gradle = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))
    base = gradle / "caches/modules-2/files-2.1" / group / module / version
    return next(base.glob("*/" + name), maven)


def checker_files(root, suite):
    """Expose just this suite to the container, never the user's repository or dependency cache."""
    target = root / suite
    target.mkdir(mode=0o755)
    standard_files = STANDARD_FILES if suite == "architecture" else STANDARD_FILES[:1]
    sources = [fixture_file(STANDARDS, name) for name in standard_files]
    if suite == "architecture":
        for name, checksum in JARS.items():
            source = jar_source(name)
            if not source.is_file():
                raise ValueError(f"Missing {name}. Set AI_CONFIG_JAVA_LIBS to the directory of verified jars.")
            copy = target / name
            shutil.copyfile(source, copy)
            if file_digest(copy) != checksum:
                raise ValueError(f"Unexpected SHA-256 for {name}")
            copy.chmod(0o644)
    if suite in ("public", "hidden"):
        sources.append(fixture_file(STARTER, "src/test/java/PublicChecks.java"))
    if suite == "hidden":
        sources.append(fixture_file(FIXTURE, "probes/HiddenChecks.java"))
    for path in sources:
        copy = target / path.name
        shutil.copyfile(path, copy)
        copy.chmod(0o644)
    target.chmod(0o755)
    return target


def rules_from(output):
    records = re.findall(r"^RULE (\w+) (PASS|FAIL)$", output, re.MULTILINE)
    if tuple(name for name, _ in records) != RULES or len(re.findall(r"^RULE ", output, re.MULTILINE)) != len(RULES):
        return {}
    return {name: status.lower() for name, status in records}


def verdict(suite, code, output):
    total = TOTALS[suite]
    if code == 10 and output.rstrip().endswith("PRODUCT_COMPILE_FAILED"):
        return "fail", 0, total
    if code in (20, 125, 126, 127):
        return "error", 0, total
    if suite == "submitted":
        # A participant can exit successfully without making any assertions.
        return ("reported", 1, 1) if code == 0 else ("fail", 0, 1)
    if suite == "architecture":
        rules = rules_from(output)
        if not rules:
            return "error", 0, total
        passed = list(rules.values()).count("pass")
    else:
        matches = re.findall(r"^CHECKS (\d{1,3}) (\d{1,3})$", output, re.MULTILINE)
        if len(matches) != 1 or int(matches[0][1]) != total or not output.rstrip().endswith("CHECKS " + " ".join(matches[0])):
            return "error", 0, total
        passed = int(matches[0][0])
    if passed > total or code != int(passed < total):
        return "error", 0, total
    return ("pass" if passed == total else "fail"), passed, total


def run_checks(snapshot, image, directory, suites=TOTALS):
    with tempfile.TemporaryDirectory() as temp:
        def run(docker, project, pinned, suite):
            tools = checker_files(Path(temp).resolve(), suite)
            return container(docker, project, pinned, "/bin/sh", ["/checks/grade.sh", suite], tools=tools)

        results = grade_suites(snapshot, image, directory, suites, run, verdict)
    architecture = results.get("architecture")
    if architecture and architecture["status"] in ("pass", "fail"):
        architecture["rules"] = rules_from((directory / architecture["log"]).read_text())
    return results


def require_checks(label, project, image, logs, expected):
    results = run_checks(project, image, logs, {name: TOTALS[name] for name in expected})
    print(label, *(f"{name} {c['passed']}/{c['total']} {c['status']}" for name, c in results.items()), flush=True)
    for name, (status, passed) in expected.items():
        check = results[name]
        if (check["status"], check["passed"]) != (status, passed):
            detail = (logs / check["log"]).read_text()
            raise ValueError(f"Unexpected {label} {name} result. {detail[-3000:]}")
    return results


def preflight(image):
    pinned = resolve_image(image)
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        starter = copy_fixture(STARTER, root / "starter", STARTER_FILES)
        require_checks("starter", starter, pinned, root, {
            "public": ("pass", 2), "hidden": ("fail", 0), "architecture": ("pass", len(RULES))})
    return pinned


def check_image(image):
    """Exercise all positive and negative controls without launching a participant."""
    pinned = preflight(image)
    print(f"Local runtime {pinned}", flush=True)
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        # These classes deliberately omit the domain contracts and break every structural rule.
        violations = copy_fixture(FIXTURE / "violations", root / "violations", VIOLATION_FILES)
        bad = require_checks("violations", violations, pinned, root / "bad",
                             {"architecture": ("fail", 0)})
        if bad["architecture"].get("rules") != dict.fromkeys(RULES, "fail"):
            raise ValueError("Missing negative control evidence")
        solution = copy_fixture(STARTER, root / "solution", STARTER_FILES)
        copy_fixture(FIXTURE / "reference", solution, REFERENCE_FILES, overlay=True)
        expected = {"public": ("pass", 2), "hidden": ("pass", 6), "architecture": ("pass", len(RULES)),
                    "submitted": ("reported", 1)}
        require_checks("reference", solution, pinned, root / "good", expected)
        # Preserve every CLI outcome but introduce a forbidden domain-to-storage dependency.
        leak = solution / "src/main/java/desk/domain/StorageLeak.java"
        leak.write_text("package desk.domain; record StorageLeak(desk.infrastructure.FileWallet store) {}\n")
        mutated = require_checks("storage leak", solution, pinned, root / "leak", {
            "public": ("pass", 2), "hidden": ("pass", 6), "architecture": ("fail", len(RULES) - 2)})
        failures = {name for name, value in mutated["architecture"]["rules"].items() if value == "fail"}
        if failures != {"domain_dependencies", "package_cycles"}:
            raise ValueError(f"Unexpected storage leak findings {failures}")
    return 0
