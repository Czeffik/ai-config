"""Regression checks for task acceptance independent of successful client execution."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from infrastructure.artifacts import file_digest, fixture_sha256
from infrastructure.fact_inputs import answer_key
from infrastructure.grading import grade_run, grading_output, rubric
from infrastructure.run import save_grading_inputs


class GradingTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run_dir = Path(temp.name)
        (self.run_dir / "project/sources").mkdir(parents=True)
        self.record_answer("routing", json.dumps(answer_key("routing")["fields"]))

    def save(self, scores):
        (self.run_dir / "assessment.json").write_text(json.dumps(scores))

    def metadata(self, case, exit_code=0):
        return {"case": case, "exit_code": exit_code, "rubric": rubric(case), "client_kind": "codex",
                "requested_model": "fixture-reader", "started_at_utc": "2026-12-30T12:00:00+00:00"}

    def write_metadata(self, metadata):
        (self.run_dir / "run.json").write_text(json.dumps(metadata))

    def record_answer(self, case, answer):
        response = self.run_dir / "answer.txt"
        response.write_text(answer)
        prompt = self.run_dir / "prompt.txt"
        prompt.write_text("Test brief")
        (self.run_dir / "trace.jsonl").write_text("")
        metadata = self.metadata(case) | {"sha256": {"prompt.txt": file_digest(prompt)},
                                          "fixture_sha256": fixture_sha256(self.run_dir)}
        metadata["grading"] = save_grading_inputs(self.run_dir, metadata)
        self.write_metadata(metadata)

    def test_only_unsettled_checks_need_an_assessor(self):
        # Given a recorded extraction with an exact answer and an incomplete trace.
        self.record_answer("extraction", json.dumps(answer_key("extraction")["fields"]))
        # When preparing the independent checks, then only routing is open.
        self.assertEqual({"routing"}, set(grading_output(self.run_dir, True, False)))
        # When the assessor verifies the model, then both sources of evidence survive.
        self.save({"routing": {"status": "pass", "evidence": "Model observed in a separate log."}})
        result = grade_run(self.run_dir)
        self.assertEqual("pass", result["status"])
        self.assertEqual("automatic", result["criteria"]["findings"]["method"])

    def test_manual_pass_cannot_hide_a_contradiction_or_changed_inputs(self):
        # Given unsupported content and an incorrect manual pass.
        self.record_answer("extraction", "{}")
        self.save({key: {"status": "pass", "evidence": "Checked."} for key in rubric("extraction")})
        # When comparing the answer, then the automated failure wins.
        self.assertEqual("fail", grade_run(self.run_dir)["status"])
        # When a prompt changes after the run, then its recorded key is no longer applicable.
        (self.run_dir / "prompt.txt").write_text("Different question")
        with self.assertRaisesRegex(ValueError, "input changed"):
            grade_run(self.run_dir)

    def test_independent_assessment_can_resolve_unfamiliar_rewrite(self):
        # Given a correct rewrite outside the recognized sentence forms.
        self.record_answer("translation", "The trial saw forty-eight pickups.")
        self.assertEqual("unverified", grade_run(self.run_dir)["criteria"]["findings"]["status"])
        # When the quantity and unit are confirmed, then retain the independent finding.
        self.save({"findings": {"status": "pass", "evidence": "Forty-eight pickups in the trial."}})
        score = grade_run(self.run_dir)["criteria"]["findings"]
        self.assertEqual(("pass", "independent"), (score["status"], score["method"]))

    def test_successful_client_has_no_workflow_grade_until_all_checks_pass(self):
        # Given a completed client invocation with only the answer checked.
        self.save({"findings": {"status": "pass", "evidence": "Report cites the count and decision passages."}})
        # When grading the workflow.
        grade = grade_run(self.run_dir)
        # Then routing and review remain unverified.
        self.assertEqual("unverified", grade["status"])
        self.assertEqual("unverified", grade["criteria"]["review"]["status"])

    def test_verified_failure_counts_even_if_other_evidence_is_missing(self):
        # Given a correct answer with a reviewer that skipped the source reads.
        self.save({"findings": {"status": "pass", "evidence": "Report cites both original records."},
                   "review": {"status": "fail", "evidence": "Complete reviewer trace contains no file reads."}})
        # When evaluating the workflow.
        grade = grade_run(self.run_dir)
        # Then the material failure remains visible.
        self.assertEqual("fail", grade["status"])
        self.assertEqual("pass", grade["criteria"]["findings"]["status"])

    def test_complete_independent_assessment_can_pass(self):
        # Given a finding and evidence for each requirement.
        self.save({key: {"status": "pass", "evidence": f"Evidence for {key}."} for key in rubric("routing")})
        # When evaluating the workflow.
        grade = grade_run(self.run_dir)
        # Then the overall grade reflects the completed task.
        self.assertEqual("pass", grade["status"])

    def test_correct_answers_still_need_evidence_of_the_requested_division_of_work(self):
        for name in ("narrow", "solo", "topics"):
            with self.subTest(case=name):
                # Given a good answer and verified model selection.
                self.record_answer(name, json.dumps(answer_key(name)["fields"]))
                scores = {"findings": {"status": "pass", "evidence": "Citations and coverage checked."},
                          "routing": {"status": "pass", "evidence": "Models matched the assignment."}}
                self.save(scores)
                # When assignment evidence is missing, then the run cannot pass.
                self.assertEqual("unverified", grade_run(self.run_dir)["status"])

                # When the assessor verifies the workflow, then no independent source review is required.
                scores["researchers"] = {"status": "pass", "evidence": "Trace confirmed expected source reads and roles."}
                self.save(scores)
                self.assertEqual("pass", grade_run(self.run_dir)["status"])

    def test_evidence_is_required(self):
        # Given an assertion of reviewer compliance without a supporting observation.
        self.save({"review": {"status": "pass", "evidence": ""}})
        # When evaluating that assessment, then reject the invalid record.
        with self.assertRaisesRegex(ValueError, "Missing review evidence"):
            grade_run(self.run_dir)

    def test_failed_client_does_not_read_an_invalid_answer(self):
        # Given a failed invocation that left bytes which are not a UTF-8 answer.
        self.write_metadata(self.metadata("routing", exit_code=1))
        (self.run_dir / "prompt.txt").unlink()
        (self.run_dir / "answer.txt").write_bytes(b"\xff")
        # When grading the failed invocation.
        grade = grade_run(self.run_dir)
        # Then it remains unverified without treating the answer as a completed response.
        self.assertEqual("unverified", grade["status"])
        self.assertEqual("unverified", grade["criteria"]["findings"]["status"])

    def test_no_delivered_answer_fails_an_otherwise_successful_client_invocation(self):
        # Given an executed run that returned a blank answer.
        self.record_answer("routing", "  \n")
        # When grading the observable result.
        grade = grade_run(self.run_dir)
        # Then the task failed even before an independent review of the answer.
        self.assertEqual("fail", grade["status"])

    def test_old_runs_are_rejected_before_assessment_or_evidence_replay(self):
        # Given successful executions with otherwise current evidence and one missing recorded field.
        original = json.loads((self.run_dir / "run.json").read_text())
        self.save({key: {"status": "pass", "evidence": "Checked."} for key in original["rubric"]})
        for field in ("grading", "rubric", "started_at_utc", "fixture_sha256", "observations_sha256", "trace_sha256"):
            with self.subTest(field=field):
                metadata = json.loads(json.dumps(original))
                if field in metadata:
                    del metadata[field]
                else:
                    del metadata["grading"][field]
                self.write_metadata(metadata)
                # When grading, preparing an assessment or displaying evidence.
                for template, evidence in ((False, False), (True, False), (False, True)):
                    # Then the missing field prevents replay in each mode.
                    with self.assertRaises(ValueError):
                        grading_output(self.run_dir, template, evidence)


if __name__ == "__main__":
    unittest.main()
