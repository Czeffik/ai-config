"""Verify blind assessment handling without running any candidate code."""

import json
from pathlib import Path
import tempfile
import unittest

from infrastructure.artifacts import CASES_DIR
from domain.delivery_review import PROCESS_CRITERIA, RUBRIC, process_criteria, rubric
from infrastructure.delivery_review import prepare_review, read_review
from domain.grading import task_status


class DeliveryReviewTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.directory = Path(root.name) / "blind"
        self.target = self.directory, "anonymous-7", "5a" * 20
        self.path = self.directory / "assessment.json"

    def assess(self, project_name="shuttle", **updates):
        form = {"candidate": self.target[1], "revision": self.target[2],
                "reviewer": "judge-9", "independent": True,
                "criteria": {"code": {"status": "pass", "evidence": "store.py 40–62 rolls back."}}}
        self.path.write_text(json.dumps(form | updates))
        return read_review(*self.target, project_name)

    def test_missing_and_blank_assessments_leave_all_checks_open(self):
        # Given no independent assessment and then a freshly prepared packet.
        missing = read_review(*self.target)
        prepare_review(*self.target)
        # When reading the packet without any reviewer input.
        blank = read_review(*self.target)
        # Then it contains the trusted agreement and no inferred passes.
        self.assertEqual(missing, blank)
        self.assertEqual(set(RUBRIC), set(blank))
        self.assertEqual({"unverified"}, {item["status"] for item in blank.values()})
        guide = (self.directory / "RUBRIC.md").read_text()
        for filename in ("TASK.md", "README.md"):
            project = CASES_DIR / "projects/shuttle/project"
            self.assertIn((project / filename).read_text().strip(), guide)

    def test_partial_review_preserves_findings_and_never_overwrites_the_record(self):
        # Given an assessor reporting one defect on this revision.
        prepare_review(*self.target)
        finding = {"status": "fail", "evidence": "test_replay checks no seat counts."}
        results = self.assess(criteria={"tests": finding})
        # When a repeated preparation is attempted.
        with self.assertRaises(FileExistsError):
            prepare_review(*self.target)
        # Then all evidence survives and missing checks stay open.
        self.assertEqual(results, read_review(*self.target))
        self.assertEqual(finding, results["tests"])
        self.assertEqual("unverified", results["code"]["status"])
        self.assertEqual("fail", task_status(results, 0))

    def test_java_uses_wallet_sources_and_the_same_six_product_judgments(self):
        # Given a Java submission awaiting independent review.
        missing = read_review(*self.target, "java")
        prepare_review(*self.target, "java")
        # When inspecting the generated review guide and assessment.
        guide = (self.directory / "RUBRIC.md").read_text()
        blank = read_review(*self.target, "java")
        # Then the original evidence and questions belong to the wallet.
        self.assertEqual(missing, blank)
        self.assertEqual(set(rubric("java")), set(blank))
        self.assertEqual("unverified", blank["workflow"]["status"])
        self.assertEqual(PROCESS_CRITERIA, process_criteria("shuttle"))
        self.assertEqual((*PROCESS_CRITERIA, "workflow"), process_criteria("java"))
        self.assertEqual(set(RUBRIC) - set(PROCESS_CRITERIA), set(blank) - set(process_criteria("java")))
        for filename in ("TASK.md", "README.md"):
            project = CASES_DIR / "projects/java/project"
            self.assertIn((project / filename).read_text().strip(), guide)
        self.assertNotIn("shuttle", guide.lower())
        self.assertIn("deep immutability", guide)
        self.assertIn("architecture regression tests", guide)

    def test_workflow_evidence_cannot_be_applied_to_the_shuttle_or_an_unknown_project(self):
        # Given a Java process finding and no product assessment.
        prepare_review(*self.target, "java")
        finding = {"status": "fail", "evidence": "Commit 5a5a5a5 preceded its recorded review."}
        # When the reviewer records a workflow defect.
        review = self.assess("java", criteria={"workflow": finding})
        # Then only Java accepts it and all remaining criteria stay open.
        self.assertEqual(finding, review.pop("workflow"))
        self.assertEqual({"unverified"}, {item["status"] for item in review.values()})
        for project in ("shuttle", "other"):
            with self.subTest(project=project), self.assertRaises(ValueError):
                read_review(*self.target, project)

    def test_solo_work_can_pass_without_overriding_failed_acceptance(self):
        # Given supported product judgments and no internal review records.
        prepare_review(*self.target)
        observed = {name: {"status": "pass", "evidence": f"See {name} in 5a5a5a5."}
                    for name in RUBRIC if name not in PROCESS_CRITERIA}
        # When reading a solo submission.
        results = self.assess(criteria=observed)
        # Then process evidence stays unknown and an objective failure still blocks acceptance.
        self.assertEqual(("review_quality", "defect_detection"), PROCESS_CRITERIA)
        for name in PROCESS_CRITERIA:
            self.assertEqual("unverified", results.pop(name)["status"])
        self.assertEqual("pass", task_status(results, 0))
        automatic = {"acceptance": {"status": "fail", "evidence": "Rollback failed."}}
        self.assertEqual("fail", task_status(automatic | results, 0))

    def test_a_sound_team_review_can_lack_a_known_defect_to_detect(self):
        # Given a review record with no confirmed defects.
        prepare_review(*self.target)
        quality = {"status": "pass", "evidence": "Reviewer traced rollback and retry at 5a5a5a5."}
        detection = {"status": "unverified", "evidence": "No known defect on that revision."}
        # When recording the two judgments independently.
        results = self.assess(criteria={"review_quality": quality, "defect_detection": detection})
        # Then the limitation survives without implying a missed defect.
        self.assertEqual(quality, results["review_quality"])
        self.assertEqual(detection, results["defect_detection"])

    def test_an_unknown_target_cannot_receive_an_assessment(self):
        # Given a missing candidate ID or revision.
        for candidate, revision in (("", "abcdef"), ("anonymous", " ")):
            # When preparing a packet, then there is no assessment to reassign later.
            with self.assertRaises(ValueError):
                prepare_review(self.directory, candidate, revision)
        self.assertFalse(self.path.exists())

    def test_rejects_reassigned_unattributed_or_unsupported_assessments(self):
        # Given a form for one candidate and revision.
        prepare_review(*self.target)
        # When changing the target, omitting attribution or inserting an invalid grade.
        for update in ({"candidate": "other"}, {"revision": "5a" * 19}, {"reviewer": "  "},
                       {"independent": False}, {"independent": 1}, {"criteria": []},
                       {"criteria": {"code": {"status": "pass", "evidence": " "}}},
                       {"criteria": {"tests": {"status": "skip", "evidence": "Missing"}}},
                       {"criteria": {"acceptance": {"status": "pass", "evidence": "Override"}}}):
            # Then no invalid judgment can affect the comparison.
            with self.subTest(update=update), self.assertRaises(ValueError):
                self.assess(**update)
