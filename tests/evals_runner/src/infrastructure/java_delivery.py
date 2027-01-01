"""Grade a Java 21 wallet in isolated containers using trusted probes and pinned ArchUnit."""

import os
from pathlib import Path
import shutil
import tempfile

from infrastructure.artifacts import PROJECTS_DIR, SUITE, copy_fixture, file_digest, fixture_file
from infrastructure.delivery_checks import container, grade_suites, resolve_image
from domain.java_checks import REPLAY_SUITES, RULES, TOTALS, WRITE_SUITE, rules_from, scenarios_from, verdict
from domain.replay_checks import receipt
from domain.write_checks import receipt as write_receipt


FIXTURE = PROJECTS_DIR / "java"
STARTER = FIXTURE / "project"
STANDARDS = SUITE / "standards/java"
OBSERVER_FILES = ("WalletReplay.java", "java")
STANDARD_FILES = ("grade.sh", "ArchitectureChecks.java", *OBSERVER_FILES, "ReplayChecks.java", "WriteFailureChecks.java")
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
    standard_files = ["grade.sh"]
    if suite == "architecture":
        standard_files.append("ArchitectureChecks.java")
    if suite in REPLAY_SUITES:
        standard_files.extend((*OBSERVER_FILES, "ReplayChecks.java"))
    if suite == WRITE_SUITE:
        standard_files.extend((*OBSERVER_FILES, "WriteFailureChecks.java"))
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
        copy.chmod(0o755 if path.name == "java" else 0o644)
    target.chmod(0o755)
    return target


def check_command(suite):
    return ["/bin/sh", "/checks/grade.sh", suite]


def run_checks(snapshot, image, directory, suites=TOTALS, *, record_commands=False, expected_tools=None):
    exits = {}
    changed_tools = set()
    with tempfile.TemporaryDirectory() as temp:
        def run(docker, project, pinned, suite):
            tools = checker_files(Path(temp).resolve(), suite)
            if expected_tools is not None:
                changed_tools.update(path.name for path in tools.iterdir()
                                     if file_digest(path) != expected_tools.get(path.name))
                if changed_tools:
                    raise ValueError("Grader tools changed before execution")
            entrypoint, *args = check_command(suite)
            code, output = container(docker, project, pinned, entrypoint, args, tools=tools)
            exits[suite] = code
            return code, output

        results = grade_suites(snapshot, image, directory, suites, run, verdict)
    if changed_tools:
        raise ValueError("Wallet grader tools drifted during staging")
    if record_commands:
        for name, result in results.items():
            result.update(command=check_command(name), exit_code=exits.get(name))
    architecture = results.get("architecture")
    if architecture and architecture["status"] in ("pass", "fail"):
        architecture["rules"] = rules_from((directory / architecture["log"]).read_text())
    hidden = results.get("hidden")
    if hidden and exits.get("hidden") in (0, 1, 2) and hidden["status"] != "error":
        hidden["scenarios"] = scenarios_from((directory / hidden["log"]).read_text())
    for suite in REPLAY_SUITES:
        if suite in results and suite in exits:
            row = results[suite]
            row.update(receipt(exits[suite], (directory / row["log"]).read_text()))
    if WRITE_SUITE in results and WRITE_SUITE in exits:
        row = results[WRITE_SUITE]
        row.update(write_receipt(exits[WRITE_SUITE], (directory / row["log"]).read_text()))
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
        expected = {"public": ("pass", 2), "hidden": ("pass", TOTALS["hidden"]), "architecture": ("pass", len(RULES)),
                    "submitted": ("reported", 1)}
        require_checks("reference", solution, pinned, root / "good", expected)
        # Remove only the refund invariant. Other corruption and write-failure checks must stay green.
        wallet = solution / "src/main/java/desk/domain/Wallet.java"
        original = wallet.read_text()
        wallet.write_text(original.replace(" || largestPayment > credit", ""))
        damaged = require_checks("impossible refund", solution, pinned, root / "damaged",
                                 {"hidden": ("fail", TOTALS["hidden"] - 1)})
        if damaged["hidden"]["scenarios"]["impossible_refund"] != "fail":
            raise ValueError("The missing credit invariant escaped the refund check")
        wallet.write_text(original)
        # Preserve every CLI outcome but introduce a forbidden domain-to-storage dependency.
        leak = solution / "src/main/java/desk/domain/StorageLeak.java"
        leak.write_text("package desk.domain; record StorageLeak(desk.infrastructure.FileWallet store) {}\n")
        mutated = require_checks("storage leak", solution, pinned, root / "leak", {
            "public": ("pass", 2), "hidden": ("pass", TOTALS["hidden"]), "architecture": ("fail", len(RULES) - 2)})
        failures = {name for name, value in mutated["architecture"]["rules"].items() if value == "fail"}
        if failures != {"domain_dependencies", "package_cycles"}:
            raise ValueError(f"Unexpected storage leak findings {failures}")
    return 0
