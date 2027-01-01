"""Run the public experiment protocol against disposable projects and local clients only."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from domain.trials import digest
from fixtures.wallet_definition import authored, workflow_config
from infrastructure.artifacts import REPO, RUNNER, SUITE


class ExperimentCLI(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.config = workflow_config()
        self.config["rounds"] = 1
        self.path = self.home / "experiment.json"
        self.run_dir = self.home / "private"
        self.env = {"HOME": str(self.home), "PATH": str(self.home), "TMPDIR": str(self.home)}
        (self.home / "git").symlink_to(shutil.which("git"))
        for command in ("codex", "ai-runner"):
            stub = self.home / command
            stub.write_text(f"#!/bin/sh\necho unexpected >> '{self.home}/client.log'\nexit 1\n")
            stub.chmod(0o700)

    def cli(self, *args, status=0, umask=-1):
        self.path.write_text(json.dumps(authored(self.config)))
        result = subprocess.run([sys.executable, "-B", RUNNER / "evaluate.py", *args], cwd=self.home,
                                text=True, capture_output=True, timeout=900, env=self.env, umask=umask)
        self.assertFalse((self.home / "client.log").exists())
        if status is None:
            self.assertNotEqual(0, result.returncode)
            self.assertEqual("", result.stdout)
            return result.stderr
        self.assertEqual(status, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def offline(self, status=0):
        plan = self.cli("preview", self.path)
        return self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"], status=status)

    def docker_failure(self):
        stub = self.home / "docker"
        stub.write_text(f"#!{sys.executable}\n" + """
import sys
if "context" in sys.argv:
    print("unix:///fixture.sock")
elif "inspect" in sys.argv:
    print(sys.argv[-1])
else:
    sys.exit(125)
""")
        stub.chmod(0o700)

    def test_linked_worktree_permissions_are_checked_before_the_first_standalone_attempt(self):
        # Given a mixed matrix starting with a standalone participant and a private destination parent.
        parent = self.home / "series"
        parent.mkdir(mode=0o700)
        plan = self.cli("preview", self.path)
        self.assertEqual("plain", plan["matrix"][0]["variant"])
        args = ("run", self.path, parent / "run", "--offline", "--expect", plan["plan_sha256"])

        # When Git checks out owner-only files.
        error = self.cli(*args, status=None, umask=0o077)

        # Then the batch stops before any attempt and removes the probe.
        self.assertIn("0600", error)
        self.assertIn("0644", error)
        self.assertIn("umask 022", error)
        self.assertEqual([], list(parent.iterdir()))

        # And the same plan under the normal mask reaches the next prerequisite.
        self.assertIn("Build the current checkout", self.cli(*args, status=None, umask=0o022))
        self.assertEqual([], list(parent.iterdir()))

    def test_task_matrix_requires_the_current_built_launcher_before_any_attempt(self):
        plan = self.cli("preview", self.path)
        self.assertIsNone(plan["task_runtime"]["launcher"])
        error = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"], status=None)
        self.assertIn("Build the current checkout", error)
        self.assertFalse(self.run_dir.exists())
        self.config["settings"]["service_tier"] = "standard"
        self.assertIn("unforced default service tier", self.cli("preview", self.path, status=None))
        self.config["variants"] = self.config["variants"][:2]
        self.assertIsNone(self.cli("preview", self.path)["task_runtime"])

    def test_old_checkpoint_and_bad_checksum_are_rejected_without_writes(self):
        self.run_dir.mkdir(mode=0o700)
        path = self.run_dir / "experiment.json"
        report = self.run_dir / "report.json"
        report.write_bytes(b"previous report")
        for data, error in (({}, "Unsupported experiment checkpoint protocol"),
                            ({"protocol": "experiment-v1"}, "Experiment checkpoint changed")):
            path.write_text(json.dumps({"data": data, "sha256": digest(data) if not data else "0" * 64}))
            original = path.read_bytes()
            for flags in ([], ["--regrade"]):
                with self.subTest(error=error, flags=flags):
                    self.assertIn(error, self.cli("collect", self.run_dir, *flags, status=None))
                    self.assertEqual(original, path.read_bytes())
                    self.assertEqual(b"previous report", report.read_bytes())
                    self.assertEqual({"experiment.json", "report.json"}, {entry.name for entry in self.run_dir.iterdir()})

    def test_model_and_effort_comparisons_keep_other_settings_matched(self):
        self.docker_failure()
        for factor, other in (("model", "gpt-6.2-sol"), ("effort", "high")):
            with self.subTest(factor=factor):
                self.run_dir = self.home / factor
                self.config.update(factor=factor, variants=[
                    {"name": "base", "adapter": "plain", "value": self.config["settings"][factor]},
                    {"name": "other", "adapter": "plain", "value": other},
                ])
                report = self.offline(status=2)
                self.assertEqual([factor], list(report["plan"]["differences"]))
                left, right = report["attempts"]
                for key in ("provider", "model", "effort"):
                    values = (left["requested"][key], right["requested"][key])
                    self.assertEqual(key == factor, values[0] != values[1])
                    self.assertEqual(values, (left["sessions"][0]["observed"][key],
                                              right["sessions"][0]["observed"][key]))
                self.assertEqual("default", right["requested"]["service_tier"])
                self.assertEqual("standard", right["sessions"][0]["observed"]["service_tier"])
                self.assertEqual(0, right["usage"]["settings_mismatches"])
                self.assertEqual(left["capture"]["snapshot_sha256"], right["capture"]["snapshot_sha256"])

    def test_explicit_mode_and_fresh_fingerprint_are_required_before_dispatch(self):
        # Given a plan with no permission to spend.
        plan = self.cli("preview", self.path)
        self.config["rounds"] = 2
        # When arguments are missing, ambiguous or stale, then no run directory or clients are created.
        for flags in [(), ("--live",), ("--offline", "--live"), ("--live", "--expect", plan["plan_sha256"]),
                      ("--offline", "--expect", plan["plan_sha256"]), ("--liv",), ("--offline", "--publish")]:
            with self.subTest(flags=flags):
                self.cli("run", self.path, self.run_dir, *flags, status=None)
                self.assertFalse(self.run_dir.exists())

    def test_live_standalone_rejects_temporary_locations_before_starting_any_client(self):
        # Given a fresh preview and an alternate path to the temporary directory.
        self.config["variants"] = self.config["variants"][1:2]
        plan = self.cli("preview", self.path)
        alias = self.home / "alias"
        alias.symlink_to("/tmp")
        for parent in (Path("/tmp"), Path("/tmp").resolve(), alias, Path("/PRIVATE/TMP")):
            if not parent.exists() or not parent.samefile("/tmp"):
                continue
            with self.subTest(parent=parent):
                # When requesting that location, then reject the overlap before creating evidence or dispatching.
                destination = parent / self.home.name / "live"
                error = self.cli("run", self.path, destination, "--live", "--isolated-host",
                                 "--expect", plan["plan_sha256"], status=None)
                self.assertIn("outside /tmp", error)
                self.assertFalse(destination.exists())

    def test_access_reports_require_a_failed_read_and_never_advance_to_approval_or_retry(self):
        # Given identical claims from a rules participant without a shell call and a skills planner with a denial.
        self.docker_failure()
        self.config.update(variants=self.config["variants"][1:3], retry={"limit": 1, "on": ["error"]},
                           fixtures={"r1-1": "access-reported", "r1-2": "read-denied"})
        # When both clients exit successfully.
        report = self.offline()
        reported, denied = report["attempts"]
        # Then only the failed read establishes an environment error. Neither answer is a handoff.
        self.assertEqual("reported-access-concern", reported["workflow"]["stop"])
        self.assertIn("without a recorded root shell command", reported["gaps"][0])
        self.assertEqual("environment-error", denied["workflow"]["stop"])
        self.assertEqual("planning", denied["workflow"]["stage"])
        self.assertFalse((self.run_dir / "r1-2/approval.json").exists())
        self.assertFalse((self.run_dir / "r1-2/implementation").exists())
        for row in (reported, denied):
            self.assertEqual("completed", row["workflow"]["client_stop"])
            self.assertFalse(row["workflow"]["handoff_present"])
            self.assertTrue(row["usage_complete"])
            self.assertEqual("unchanged", row["capture"]["state"])
            self.assertIsNone(row["product"])
            self.assertEqual("fail", row["release"]["gates"]["workflow"])
        self.assertEqual(report, self.cli("collect", self.run_dir))

    def test_originals_retries_and_unavailable_grades_replay_without_any_client(self):
        # Given one stopped attempt, a clean retry and a dirty delivery with missing accounting.
        self.docker_failure()
        self.config.update(rounds=2, variants=self.config["variants"][:2],
                           retry={"limit": 1, "on": ["no-output"]},
                           fixtures={"r1-1": "no-output", "r1-2": "dirty", "r2-1": "incomplete", "r2-2": "mismatch"})
        # When the local grader fails, then retain every observation and exclude incomparable usage.
        report = self.offline(status=2)
        self.assertEqual(["r1-1", "r1-1-retry1", "r1-2", "r2-1", "r2-2"], report["realized_order"])
        empty, retry, dirty, incomplete, mismatch = report["attempts"]
        self.assertEqual("unchanged", empty["capture"]["state"])
        self.assertEqual("no-output", empty["workflow"]["stop"])
        self.assertIsNone(empty["product"])
        self.assertEqual(empty["id"], retry["retry_of"])
        self.assertEqual("unverified", retry["product"]["status"])
        self.assertTrue(retry["capture"]["clean"])
        self.assertFalse(dirty["capture"]["clean"])
        self.assertEqual(dirty["product"], retry["product"])
        self.assertIsNone(incomplete["usage"]["cost_usd"])
        self.assertEqual(1, mismatch["usage"]["settings_mismatches"])
        self.assertIsNone(report["summary"]["plain"]["cost_usd"])
        # And replay needs no Docker or Git and cannot silently accept an altered candidate packet.
        markdown = (self.run_dir / "report.md").read_bytes()
        self.env["PATH"] = "/nonexistent"
        self.assertEqual(report, self.cli("collect", self.run_dir, status=2))
        self.assertEqual(markdown, (self.run_dir / "report.md").read_bytes())
        handoff = self.run_dir / retry["id"] / "candidate/handoff.txt"
        handoff.write_text("Another delivery")
        self.assertIn("handoff changed", self.cli("collect", self.run_dir, status=None))

    def test_timeout_preserves_patch_and_tampering_blocks_grading(self):
        # Given an actual stalled process and a changed public oracle.
        self.docker_failure()
        self.config.update(variants=self.config["variants"][:2], fixtures={"r1-1": "timeout", "r1-2": "tampered"})
        self.config["budgets"]["call_seconds"] = 5
        # When the harness stops the process group and freezes both candidates.
        stopped, tampered = self.offline(status=2)["attempts"]
        # Then the patch and failed workflow remain separate from invalid inputs.
        self.assertEqual("timeout", stopped["workflow"]["stop"])
        self.assertEqual("delivered", stopped["capture"]["state"])
        self.assertEqual("fail", stopped["release"]["gates"]["workflow"])
        self.assertEqual("invalid", tampered["capture"]["state"])
        self.assertIsNone(tampered["product"])

    def test_standalone_revision_and_private_ledger_survive_collection(self):
        # Given an operator-assisted skills attempt with the existing human policy.
        self.docker_failure()
        self.config.update(variants=self.config["variants"][2:3], fixtures={"r1-1": "question"},
                           operator={"responder": "wallet-operator", "max_revisions": 1})
        # When the synthetic operator answers and the human fixture approves the reviewed revision.
        result = self.offline(status=2)
        row, = result["attempts"]
        directory = self.run_dir / row["id"]
        path = directory / "decisions.json"
        ledger = json.loads(path.read_text())
        # Then the original answer survives and only the revised version is approved.
        self.assertEqual("completed", row["workflow"]["stop"])
        self.assertEqual(7, row["usage"]["calls"])
        original_event, _, reviewed_event, _ = row["dialogue"]["events"]
        self.assertEqual((2, 5), (original_event["starts"], reviewed_event["starts"]))
        self.assertEqual(("0.000262", "0.000655"), (original_event["cost_usd"], reviewed_event["cost_usd"]))
        self.assertEqual(1, ledger["version"])
        self.assertEqual("wallet-operator", ledger["responder"])
        question, answer, review, approval = ledger["events"]
        self.assertEqual("needs_decision", question["state"])
        self.assertEqual(question["ref"], answer["ref"])
        self.assertIn("TASK.md", answer["source"])
        self.assertIn(answer["answer"], (directory / "planning-2/prompt.txt").read_text())
        self.assertNotIn(answer["answer"], (directory / "planning/prompt.txt").read_text())
        self.assertNotIn(answer["answer"], json.dumps(result))
        self.assertNotEqual(review["ref"], question["ref"])
        self.assertEqual(review["ref"], approval["ref"])
        self.assertEqual("human", approval["actor"])
        self.assertEqual(result, self.cli("collect", self.run_dir, status=2))
        path.write_text("{}")
        self.assertIn("ledger changed", self.cli("collect", self.run_dir, status=None))

    def test_wrong_live_operator_identity_is_rejected_before_launch(self):
        # Given a frozen responder, when a different actor is supplied, then no run starts.
        self.config.update(variants=self.config["variants"][2:3],
                           operator={"responder": "wallet-operator", "max_revisions": 1})
        self.config["approval"]["skills_plan"] = "delegated"
        plan = self.cli("preview", self.path)
        error = self.cli("run", self.path, self.run_dir, "--live", "--expect", plan["plan_sha256"],
                         "--operator", "another", "--isolated-host", status=None)
        self.assertIn("configured --operator", error)
        self.assertFalse(self.run_dir.exists())

    def real_docker(self):
        if checker := os.environ.get("AI_WALLET_TASK_CHECK_IMAGE"):
            self.config["environment"]["task_image"] = checker
        # The production runner locates the trusted host socket independently of HOME.
        # The external grader uses this disposable caller's explicitly selected local endpoint.
        self.env.update({key: os.environ[key] for key in ("DOCKER_HOST", "AI_CONFIG_JAVA_LIBS")
                         if key in os.environ})
        self.env["PATH"] = str(self.home) + os.pathsep + os.environ["PATH"]

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images, JARs and built task CLI")
    def test_operator_decision_is_reused_and_reviewed_in_the_same_two_originals(self):
        # Given the same business question in skills and the native task workflow.
        self.real_docker()
        self.config.update(variants=self.config["variants"][2:4], fixtures={"r1-1": "question", "r1-2": "question"},
                           operator={"responder": "wallet-operator", "max_revisions": 1})
        self.config["approval"]["skills_plan"] = "delegated"
        # When both revise and deliver under their original limits.
        result = self.offline()
        skills, task = result["attempts"]
        # Then all launches count once and the private answer is shared without exposing it in reports.
        self.assertEqual(["r1-1", "r1-2"], result["realized_order"])
        self.assertEqual([7, 5], [row["usage"]["calls"] for row in (skills, task)])
        self.assertEqual(skills["capture"]["snapshot_sha256"], task["capture"]["snapshot_sha256"])
        self.assertEqual(skills["product"], task["product"])
        for row in (skills, task):
            self.assertEqual("pass", row["product"]["status"])
            self.assertEqual("unverified", row["release"]["status"])
            self.assertIsNotNone(row["usage"]["cost_usd"])
            self.assertEqual("completed", row["workflow"]["stop"])
            events = row["dialogue"]["events"]
            self.assertEqual(["needs_decision", "answered", "ready_for_approval", "approved"],
                             [event["state"] for event in events])
            self.assertEqual(row == task, events[1]["reused"])
            self.assertNotEqual(events[0]["ref"], events[2]["ref"])
            self.assertEqual(events[2]["ref"], events[3]["ref"])
            self.assertIn(events[2]["reviewer"], [session["session"] for session in row["sessions"]])
        report = json.loads((self.run_dir / "r1-2/task/report.stdout.json").read_text())
        self.assertEqual(2, report["revision"])
        self.assertEqual(1, len(report["instructions"]))
        self.assertIn("Return refunded without changing", report["instructions"][0])
        self.assertNotIn("Return refunded without changing", json.dumps(result))
        self.assertEqual(result, self.cli("collect", self.run_dir))

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images, JARs and built task CLI")
    def test_matched_reference_grades_task_roles_and_synthetic_acceptance(self):
        self.real_docker()
        self.config.update(retry={"limit": 1, "on": ["no-output"]}, fixtures={"r1-1": "no-output", "r1-2": "dirty"})
        self.config["variants"][0]["name"] = "parallel-label"
        self.config["variants"][4]["name"] = "plain-label"
        runtime = self.cli("preview", self.path)["task_runtime"]
        self.assertEqual(subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip(),
                         runtime["revision"])
        self.assertEqual(str(REPO / "bin/ai-runner"), runtime["launcher"])

        result = self.offline()
        empty, retry, dirty, skills, serial, parallel = result["attempts"]

        self.assertEqual("pass", retry["product"]["status"])
        self.assertEqual(5, skills["usage"]["calls"])
        for row in (dirty, skills, serial, parallel):
            self.assertEqual(retry["capture"]["snapshot_sha256"], row["capture"]["snapshot_sha256"])
            self.assertEqual(retry["product"], row["product"])
        for task in (serial, parallel):
            self.assertEqual("ready", task["workflow"]["stage"])
            self.assertEqual("unverified", task["release"]["status"])
            self.assertEqual(4, task["usage"]["calls"])
            self.assertEqual(124, task["usage"]["input"])
            self.assertEqual({"calls": 0, "overlap": None}, task["detail_activity"])
            self.assertIn("requested", task["usage"]["cost_settings"])
            self.assertTrue(all(session["observed"]["service_tier"] is None for session in task["sessions"]))
            evidence = self.run_dir / task["id"] / "task"
            launches = [json.loads(row) for row in (evidence / "wallet-roles.jsonl").read_text().splitlines()]
            self.assertEqual(["planner", "planReviewer", "implementer", "finalReviewer"], [r["role"] for r in launches])
            for launch in launches:
                self.assertEqual("gpt-6.1-terra", launch["model"])
                self.assertEqual("low", launch["effort"])
            checkpoints = [json.loads((evidence / f"{action}.stdout.json").read_text())
                           for action in ("plan", "reviewed", "approve", "execute", "report")]
            report = checkpoints[-1]
            self.assertTrue(Path(report["worktree"]).is_dir())
            self.assertEqual([["public"], ["submitted"]], [check["verifiedSuites"] for check in report["verification"]])
            self.assertEqual("delegated", report["approval"])
            settings = result["plan"]["variants"][task["variant"]]["task_settings"]
            for checkpoint in checkpoints:
                self.assertEqual(2, checkpoint["version"])
                self.assertEqual(settings["launcher"], checkpoint["launcher"])
                self.assertEqual(settings["project"], checkpoint["project"])
                self.assertEqual(settings["team"], checkpoint["team"])
                for key in ("plan", "ref", "review", "guidanceDigest"):
                    self.assertEqual(report[key], checkpoint[key])
            self.assertRegex(report["guidanceDigest"], r"^sha256:[0-9a-f]{64}$")
            self.assertEqual(["planning", "plan-review", "implementing", "code-review"],
                             [call["guidance"]["phase"] for call in report["calls"]])
            self.assertEqual(["runner"], [change["guidance"]["role"] for change in report["changes"]])
            for field in [call["guidance"] for call in report["calls"]] + [report["changes"][0]["guidance"]]:
                for key in ("templateDigest", "deliveredDigest"):
                    self.assertRegex(field[key], r"^sha256:[0-9a-f]{64}$")
        path = self.run_dir / retry["id"] / "assessment.json"
        form = json.loads(path.read_text())
        form.update(reviewer="synthetic assessor", independent=True)
        for criterion in form["criteria"].values():
            criterion.update(status="pass", evidence="Synthetic review of the exact control")
        path.write_text(json.dumps(form))
        self.env["PATH"] = "/nonexistent"
        approved = self.cli("collect", self.run_dir)
        summary = approved["summary"][empty["variant"]]
        self.assertEqual(1, summary["accepted"])
        self.assertEqual("0.000262", summary["cost_per_accepted_usd"])
        self.assertEqual(approved, json.loads((self.run_dir / "report.json").read_text()))
        self.assertEqual(approved, self.cli("collect", self.run_dir))
        self.assertIn("Previous grades preserved", self.cli("collect", self.run_dir, "--regrade", status=None))
        self.assertEqual(approved, self.cli("collect", self.run_dir))

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images, JARs and built task CLI")
    def test_matched_detail_parallelism_changes_overlap_for_the_same_two_step_plan(self):
        self.real_docker()
        self.config.update(factor="parallelism", variants=self.config["variants"][3:],
                           fixtures={"r1-1": "multi-step", "r1-2": "multi-step"})

        result = self.offline()
        serial, parallel = result["attempts"]

        self.assertEqual({"calls": 2, "overlap": False}, serial["detail_activity"])
        self.assertEqual({"calls": 2, "overlap": True}, parallel["detail_activity"])
        self.assertEqual(serial["capture"]["snapshot_sha256"], parallel["capture"]["snapshot_sha256"])
        self.assertEqual(serial["product"], parallel["product"])
        self.assertEqual("pass", serial["product"]["status"])
        plans = []
        for attempt in (serial, parallel):
            evidence = self.run_dir / attempt["id"] / "task"
            report = json.loads((evidence / "report.stdout.json").read_text())
            plans.append(report["plan"])
            launches = [json.loads(row) for row in (evidence / "wallet-roles.jsonl").read_text().splitlines()]
            details = [row for row in launches if row["role"] == "detailPlanner"]
            self.assertEqual({"wallet", "test-cleanup"}, {row["step"] for row in details})
            overlap = max(row["started_ns"] for row in details) < min(row["finished_ns"] for row in details)
            self.assertEqual(attempt["detail_activity"]["overlap"], overlap)
            self.assertEqual(2, report["committedSteps"])
        self.assertEqual(plans[0], plans[1])

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images, JARs and built task CLI")
    def test_native_terra_assignment_recovers_before_approval_in_both_schedules(self):
        # Given the rejected-open observation conflict in both detail schedules.
        self.real_docker()
        self.config.update(factor="parallelism", variants=self.config["variants"][3:],
                           fixtures={"r1-1": "terra-recovery", "r1-2": "terra-recovery"})

        # When the planner replaces the infeasible draft with the two-step reference fixture.
        serial, parallel = self.offline()["attempts"]

        # Then the evaluator admits only the revised review and both checked deliveries agree.
        self.assertEqual(serial["capture"]["snapshot_sha256"], parallel["capture"]["snapshot_sha256"])
        for attempt, widths in ((serial, [1, 1]), (parallel, [2])):
            task = self.run_dir / attempt["id"] / "task"
            reviewed = json.loads((task / "reviewed.stdout.json").read_text())
            final = json.loads((task / "report.stdout.json").read_text())
            batches = [row["evidence"] for row in reviewed["history"]
                       if row["event"] == "reserved" and row["evidence"]["pending"] == "detailPlanner"]
            self.assertEqual(widths * 2, [len(batch["roles"]) for batch in batches])
            self.assertEqual(["planner", "detailPlanner", "detailPlanner"] * 2 + ["planReviewer"],
                             [entry["role"] for entry in reviewed["calls"]])
            self.assertIn("Assignment conflict for step integration", reviewed["calls"][2]["error"])
            self.assertEqual({"wallet": reviewed["calls"][4]["sessionId"],
                              "test-cleanup": reviewed["calls"][5]["sessionId"]}, reviewed["detailSessions"])
            self.assertIsNone(reviewed["approval"])
            approvals = [row["evidence"]["ref"] for row in final["history"] if row["event"] == "approve"]
            self.assertEqual([reviewed["ref"]], approvals)
            self.assertNotEqual(batches[0]["ref"], reviewed["ref"])
            self.assertEqual(reviewed["ref"], final["ref"])
            self.assertEqual("delegated", final["approval"])
            self.assertEqual(2, final["committedSteps"])
            self.assertEqual(11, attempt["usage"]["calls"])
            self.assertEqual("pass", attempt["product"]["status"])

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images, JARs and built task CLI")
    def test_matched_planning_mode_preserves_plan_approval_and_delivery(self):
        # Given the same two-step fixture and fixed schedule.
        self.real_docker()
        detailed = self.config["variants"][4]
        single = dict(detailed, name="single", planning_mode="single")
        self.config.update(factor="planning_mode", variants=[detailed, single],
                           fixtures={"r1-1": "multi-step", "r1-2": "multi-step"})

        # When both modes complete the delivery.
        detailed_result, single_result = self.offline()["attempts"]

        # Then single mode removes only the detailing launches and preserves both verified commits.
        self.assertEqual([8, 6], [row["usage"]["calls"] for row in (detailed_result, single_result)])
        self.assertEqual(detailed_result["capture"]["snapshot_sha256"], single_result["capture"]["snapshot_sha256"])
        self.assertEqual(detailed_result["product"], single_result["product"])
        self.assertEqual("pass", single_result["product"]["status"])
        self.assertEqual({"calls": 0, "overlap": None}, single_result["detail_activity"])
        verified = []
        for result in (detailed_result, single_result):
            report = json.loads((self.run_dir / result["id"] / "task/report.stdout.json").read_text())
            self.assertEqual("delegated", report["approval"])
            self.assertEqual(2, report["committedSteps"])
            verified.append(report)
        self.assertEqual(verified[0]["plan"], verified[1]["plan"])
        self.assertEqual({}, verified[1]["detailSessions"])
        self.assertEqual("single", verified[1]["project"]["planningMode"])

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet images and built task CLI")
    def test_native_terra_detail_stops_do_not_approve_or_start_a_writer(self):
        # Given the two observed CLI test constraints in their respective detail schedules.
        self.real_docker()
        self.config.update(variants=self.config["variants"][3:],
                           fixtures={"r1-1": "terra-guidance-stop", "r1-2": "terra-assignment-stop"})

        # When the runner settles both attempts without delivering a candidate.
        result = self.offline()

        # Then the evaluator verifies each detailed stop from the journal.
        for row, kind in zip(result["attempts"], ("guidance", "assignment")):
            with self.subTest(kind=kind):
                self.assertEqual("blocked", row["workflow"]["stop"])
                self.assertEqual(kind, row["workflow"]["diagnosis"]["kind"])
                self.assertEqual(["integration"], row["workflow"]["diagnosis"]["steps"])
                self.assertEqual("unverified", row["capture"]["state"])
                self.assertIsNotNone(row["phase_usage"]["detailing"]["cached_input"])
                task = self.run_dir / row["id"] / "task"
                report = json.loads((task / "runner-blocked.stdout.json").read_text())
                self.assertEqual(["reserved", "detailPlanner", "stopped"],
                                 [event["event"] for event in report["history"][-3:]])
                self.assertEqual(report["base"], report["head"])
                self.assertEqual(0, report["committedSteps"])
                self.assertIsNone(report["approval"])
                self.assertFalse((task / "approve.stdout.json").exists())
                self.assertFalse((task / "execute.stdout.json").exists())
