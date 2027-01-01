"""Isolate structural and corrupt-data controls in the real Java grading environment."""

import os
from pathlib import Path
import tempfile
import unittest

from fixtures.wallet_replay import CHECK_IMAGE
from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture


@unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image and JARs")
class WalletBoundaries(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.source = copy_fixture(java.STARTER, self.root / "source", java.STARTER_FILES)
        copy_fixture(java.FIXTURE / "reference", self.source, java.REFERENCE_FILES, overlay=True)
        self.desk = self.source / "src/main/java/desk"

    def change(self, file, before, after):
        path = self.desk / file
        text = path.read_text()
        self.assertIn(before, text)
        path.write_text(text.replace(before, after))

    def observe(self, suite):
        return java.run_checks(self.source, CHECK_IMAGE, self.root / "results", {suite: java.TOTALS[suite]})[suite]

    def test_reference_suite_detects_package_and_layer_regressions_after_a_clean_build(self):
        # Given the same submitted tests in each build, including a valid one-way dependency.
        cases = {
            "foreign package": {"other/Extra": ""},
            "domain dependency": {"desk/domain/Leak": "desk.infrastructure.FileWallet store;"},
            "domain I/O": {"desk/domain/Leak": "java.nio.file.Path file;"},
            "CLI port access": {"desk/interfaces/Leak": "desk.domain.WalletPort port;"},
            "package cycle": {
                "desk/interfaces/input/Parser": "desk.interfaces.output.Printer printer;",
                "desk/interfaces/output/Printer": "desk.interfaces.input.Parser parser;",
            },
        }

        def submitted(label):
            logs = self.root / label
            result = java.run_checks(self.source, CHECK_IMAGE, logs, {"submitted": 1})["submitted"]
            return result["status"], (logs / result["log"]).read_text()

        self.assertEqual("reported", submitted("clean")[0])
        for index, (violation, sources) in enumerate(cases.items()):
            with self.subTest(violation=violation):
                paths = []
                try:
                    # When a real source change introduces one fault, compile from scratch.
                    for name, fields in sources.items():
                        package, kind = name.rsplit("/", 1)
                        path = self.desk.parent / (name + ".java")
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_text(f"package {package.replace('/', '.')}; public class {kind} {{ {fields} }}\n")
                        paths.append(path)
                    status, log = submitted(f"fault-{index}")
                    # Then the suite names the violation. A compilation failure is insufficient.
                    self.assertEqual("fail", status, log)
                    self.assertIn("AssertionError: " + violation, log)
                    if violation == "package cycle":
                        paths[-1].write_text("package desk.interfaces.output; public class Printer {}\n")
                        self.assertEqual("reported", submitted("one-way")[0])
                finally:
                    for path in paths:
                        path.unlink()

    def assert_only_rule_fails(self, name):
        result = self.observe("architecture")
        self.assertEqual("fail", result["status"])
        self.assertEqual({**dict.fromkeys(java.RULES, "pass"), name: "fail"}, result["rules"])

    def test_reference_checks_both_sides_of_the_refund_invariant(self):
        # Given changes which accept impossible histories or reject valid histories.
        wallet = self.desk / "domain/Wallet.java"
        original = wallet.read_text()
        for label, before, after in (
            ("unchecked", " || largestPayment > credit", ""),
            ("balance-only", "largestPayment > credit", "largestPayment > cents"),
            ("cumulative", "Math.max(largestPayment, payment.cents())",
             "largestPayment + (payment.status() == Payment.Status.REFUNDED ? payment.cents() : 0)"),
        ):
            with self.subTest(defect=label):
                self.assertIn(before, original)
                wallet.write_text(original.replace(before, after))
                # When the submitted suite is run against each implementation, a real assertion must fail.
                logs = self.root / label
                result = java.run_checks(self.source, CHECK_IMAGE, logs, {"submitted": 1})["submitted"]
                log = (logs / result["log"]).read_text()
                self.assertEqual("fail", result["status"], log)
                self.assertIn("AssertionError: Unexpected CLI result", log)

    def test_refunded_replay_precedes_funds_checks_and_preserves_history(self):
        # Given two regressions which ordinary balance checks would miss.
        service = self.desk / "domain/WalletService.java"
        original = service.read_text()
        marker = "if (previous != null) {"
        self.assertIn(marker, original)
        for defect, change, reason in (
            ("funds", "if (request.cents() > wallet.cents()) return new Event.Insufficient();",
             "Unexpected CLI result on pay P 4"),
            ("history", "if (previous.status() == Payment.Status.REFUNDED) wallets.save(new Wallet(wallet.cents()));",
             "Refunded replay modified the wallet"),
        ):
            with self.subTest(defect=defect):
                service.write_text(original.replace(marker, marker + change))
                # When replaying a refunded payment, then reject the wrong result or changed file.
                logs = self.root / defect
                result = java.run_checks(self.source, CHECK_IMAGE, logs, {"submitted": 1})["submitted"]
                log = (logs / result["log"]).read_text()
                self.assertEqual("fail", result["status"], log)
                self.assertIn("AssertionError: " + reason, log)

    def test_handler_call_in_a_disconnected_adapter_cannot_stand_in_for_the_live_cli(self):
        # Given the existing handler call remains in an unreferenced CLI.
        (self.desk / "interfaces/Disconnected.java").write_text("""
            package desk.interfaces;
            public final class Disconnected {
                public Disconnected(desk.domain.WalletService service) {}
                public String execute(String[] args) { return "opened"; }
            }
        """)
        self.change("Main.java", "Cli", "Disconnected")
        # When inspecting the graph, then the disconnected example does not count as a route.
        self.assert_only_rule_fails("handler_route")

    def test_main_can_use_an_adapter_factory_to_wire_the_store(self):
        # Given the composition root delegates construction to a static factory.
        self.change("infrastructure/FileWallet.java", "public FileWallet(Path file) {",
                    "public static FileWallet at(Path file) { return new FileWallet(file); }\n"
                    "    public FileWallet(Path file) {")
        self.change("Main.java", "new FileWallet(Path.of(args[0]))", "FileWallet.at(Path.of(args[0]))")
        # When grading bytecode, then constructing an adapter is not a port operation.
        self.assertEqual("pass", self.observe("architecture")["status"])

    def test_main_may_wire_the_store_but_cannot_load_it_directly(self):
        # Given valid boundaries except for an extra persistence operation during wiring.
        self.change("Main.java", "var cli =", "new FileWallet(Path.of(args[0])).load(); var cli =")
        # When grading bytecode, then only the bypass is reported.
        self.assert_only_rule_fails("storage_route")

    def test_unused_domain_caller_cannot_hide_a_service_without_a_port_path(self):
        # Given a port call exists only in an unrelated type.
        (self.desk / "domain/Example.java").write_text("""
            package desk.domain;
            class Example { void read(WalletPort port) { port.load(); } }
        """)
        (self.desk / "domain/WalletService.java").write_text("""
            package desk.domain;
            public final class WalletService {
                public WalletService(WalletPort port) {}
                public Event handle(Command c) { return new Event.Opened(); }
            }
        """)
        # When inspecting the service, then matching names alone do not satisfy the route.
        self.assert_only_rule_fails("storage_route")

    def test_alternate_text_layout_can_prove_the_impossible_refund(self):
        # Given a new header and delimiter on the real file adapter.
        self.change("infrastructure/FileWallet.java", "wallet-v1 ", "ledger:")
        # When the grader learns the balance field from two real files, then every case passes.
        result = self.observe("hidden")
        self.assertEqual("pass", result["status"])
        self.assertEqual("pass", result["scenarios"]["impossible_refund"])

    def test_opaque_balance_encoding_remains_unverified(self):
        # Given the header stores twice the balance with a reversible encoding.
        self.change("infrastructure/FileWallet.java", "Integer.parseInt(header.group(1))",
                    "Math.toIntExact(Long.parseLong(header.group(1)) / 2)")
        self.change("infrastructure/FileWallet.java", "append(wallet.cents())", "append(2L * wallet.cents())")
        # When the decimal field cannot be identified, then no corruption judgment is invented.
        result = self.observe("hidden")
        self.assertEqual("unverified", result["status"])
        self.assertEqual(8, result["passed"])
        self.assertEqual("unverified", result["scenarios"]["impossible_refund"])
