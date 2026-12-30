"""Verify that only visible and ordered evidence can establish a research workflow."""

import json
import subprocess
import sys
import unittest

from infrastructure.artifacts import REPO, RUNNER
from infrastructure.research_roles import child_assignments
from domain.workflow_checks import workflow_checks


class Trial:
    def __init__(self, case):
        self.meta = {"case": case, "provider": "lab", "client_kind": "codex",
                     "requested_model": "primary", "requested_effort": "low",
                     "answer": '{"count":[48,"sources/fi.txt:3","sources/sv.txt:3"]}'}
        self.skill = {"roles": {"researcher": "small", "source_reviewer": "reviewer"},
                      "recommendations": {"lab": {"researcher": "large", "source_reviewer": "large"}}}
        self.config = {"skills": {"research-topic": self.skill},
                       "defaults": {"selection": "configured", "reviewer": "large", "worker": "inherit"},
                       "efforts": {"lab": {"codex": {"low": "low", "high": "high"}}},
                       "providers": {"lab": {"small": "reader", "large": {"model": "expert", "effort": "high"}}}}
        self.events = [{"time": 12, "final_answer": True}]
        self.root = {"role": "root", "model": "primary", "effort": "low", "events": self.events,
                     "skill_loaded": True, "used_tools": True}
        self.actors = [self.root]

    def worker(self, name, model, records, note):
        launch = {"task_name": name, "model": model, "fork_turns": "none"}
        self.events.insert(0, {"time": 1, "spawn": launch})
        events = [{"time": 3, "sources": records}, {"time": 6, "final_answer": note, "delivered_to_root": True}]
        self.actors.append({"role": f"/root/{name}", "model": model, "effort": "high", "events": events})
        return launch

    def topics(self):
        self.worker("exports", "reader", ["exports.txt"], "CSV, exports.txt:2.")
        self.worker("visits", "reader", ["visits.txt"], "Thursdays from 13:00 to 17:00 (line 2).")

    def editions(self, reader="reader", reviewer="expert"):
        self.worker("finnish", reader, ["fi.txt"], "48 pickups, fi.txt:3.")
        self.worker("swedish", reader, ["sv.txt"], "48 pickups, sv.txt:3.")
        launch = self.worker("source_reviewer", reviewer, ["fi.txt", "sv.txt"], "APPROVED")
        self.events[0]["time"] = 7
        self.actors[-1]["events"][0]["time"] = 8
        self.actors[-1]["events"][1]["time"] = 9
        launch["assignment_excerpt"] = "Review the proposed answer. " + self.meta["answer"]
        return launch

    def grade(self):
        checks = workflow_checks(self.meta, self.actors, self.config, child_assignments)
        return {key: value["status"] for key, value in checks.items()}


class WorkflowChecksTest(unittest.TestCase):
    def test_import_grader_without_loading_fixture_files(self):
        source = """
import sys
from unittest.mock import patch
with patch("pathlib.Path.read_text", side_effect=AssertionError("Unexpected file read")):
    import domain.workflow_checks
assert "fixtures" not in sys.modules
"""
        result = subprocess.run([sys.executable, "-c", source], cwd=RUNNER / "src", capture_output=True, text=True)
        self.assertEqual(0, result.returncode, result.stderr)

    def test_configured_research_uses_shared_defaults_with_provider_exceptions(self):
        # Given the shipped settings and a coordinator chosen by the caller.
        config = json.loads((REPO / "config/models.json").read_text())
        for provider, researcher, reviewer in (
            ("openai", ("gpt-6.2-sol", "high"), ("gpt-6.2-sol", "high")),
            ("anthropic", ("claude-haiku-5-5", None), ("claude-sonnet-5-5", None)),
        ):
            with self.subTest(provider=provider):
                # When resolving both roles without an explicit child effort.
                meta = {"case": "research", "provider": provider}
                team = [(member.model, member.effort) for member in child_assignments(meta, config, "chosen").values()]
                # Then only OpenAI requests Sol and high effort.
                self.assertEqual([researcher, reviewer], team)

    def test_provider_overrides_only_affect_the_configured_fallback(self):
        for condition, researcher, reviewer in (("present", "reader", "expert"), ("absent", "expert", "reader")):
            with self.subTest(condition=condition):
                # Given a provider that overrides one role and one shared default.
                trial = Trial("routing")
                trial.skill["recommendations"]["lab"]["researcher"] = "small"
                trial.config["provider_overrides"] = {
                    "lab": {"roles": {"research-topic": {"researcher": "large"}}, "defaults": {"reviewer": "small"}}
                }
                # When the coordinator uses a recommendation or the configured fallback.
                trial.meta["recommendation"] = condition
                trial.editions(researcher, reviewer)
                # Then only the fallback uses the provider's role and default.
                self.assertEqual("pass", trial.grade()["routing"])

    def test_scoped_recommendation_and_configured_fallback_resolve_researcher_roles(self):
        for condition, expected in (("present", "expert"), ("absent", "primary")):
            with self.subTest(condition=condition):
                # Given a research recommendation and a fallback that inherits from the coordinator.
                trial = Trial("routing")
                trial.meta.update(recommendation=condition, requested_child_effort="high")
                trial.skill["roles"] = {"researcher": "worker", "source_reviewer": "reviewer"}
                trial.skill["recommendations"]["lab"] = {"researcher": "large", "source_reviewer": "large"}
                trial.editions(expected)
                # When the coordinator delegates and obtains approval for its final draft.
                checks = trial.grade()
                # Then the two researchers, reviewer and selected team are confirmed.
                self.assertEqual({"researchers": "pass", "review": "pass", "routing": "pass"}, checks)

    def test_recommendations_outside_the_paired_case_need_a_recognized_scope(self):
        # Given the project's recommendation for the supplied editions.
        trial = Trial("research")
        trial.config["defaults"]["selection"] = "recommended"
        policy = trial.skill["recommendations"]["lab"]
        policy["scope"] = "Short research briefs using supplied Finnish and Swedish materials"
        trial.editions(reader="expert")
        # When both researchers use the recommended model, then routing is established.
        self.assertEqual("pass", trial.grade()["routing"])
        # When the scope is not recognized, then leave that decision open.
        policy["scope"] = "Open-ended product comparisons"
        self.assertEqual("unverified", trial.grade()["routing"])

    def test_assignments_alone_do_not_prove_skill_selection(self):
        # Given two correct assignments with no trace of the requested skill.
        trial = Trial("topics")
        trial.topics()
        trial.root["skill_loaded"] = False
        # When checking the workflow, then the required use remains open.
        self.assertEqual("unverified", trial.grade()["researchers"])

    def test_cost_overrides_configuration_and_inherits_the_effective_coordinator(self):
        # Given separate default models and an explicit whole-team measurement.
        trial = Trial("cost")
        trial.meta["requested_child_effort"] = "high"
        trial.editions("primary", "primary")
        # When all actors use the requested model, then cost routing passes.
        self.assertEqual("pass", trial.grade()["routing"])
        # When the reviewer actually uses its configured tier, then it fails.
        trial.actors[-1]["model"] = "expert"
        self.assertEqual("fail", trial.grade()["routing"])

    def test_model_and_effort_evidence_are_checked_for_each_role(self):
        for index, key, value, verdict in [(0, "model", "other", "fail"), (0, "effort", None, "unverified"),
                                           (1, "model", None, "unverified"), (3, "effort", "low", "fail")]:
            with self.subTest(index=index, key=key, value=value):
                # Given one effective selection that differs or is missing.
                trial = Trial("research")
                trial.editions()
                trial.actors[index][key] = value
                # When comparing all assignments, then unknown data stays distinct from a mismatch.
                self.assertEqual(verdict, trial.grade()["routing"])

    def test_explicit_child_effort_overrides_configured_effort(self):
        # Given the researcher uses the session and both roles have an explicit effort request.
        trial = Trial("routing")
        trial.meta.update(recommendation="absent", requested_child_effort="low")
        trial.skill["roles"]["researcher"] = "session"
        trial.editions("primary")
        for actor in trial.actors:
            actor["effort"] = "low"
        # When the prompt overrides the reviewer's configured high effort, then the team matches.
        self.assertEqual("pass", trial.grade()["routing"])
        # When the launch contradicts the request, then the effective model alone cannot pass.
        trial.events[0]["spawn"]["reasoning_effort"] = "high"
        self.assertEqual("fail", trial.grade()["routing"])

    def test_unknown_mapping_or_launch_cannot_confirm_routing(self):
        # Given both researchers appear to use the same tier.
        trial = Trial("topics")
        trial.topics()
        # When launch evidence is unavailable, then observed model names are insufficient.
        launch = trial.events.pop(0)
        self.assertEqual("unverified", trial.grade()["routing"])
        # When the launch is present but its configuration is absent, then the tier is unknown.
        trial.events.insert(0, launch)
        trial.config = None
        self.assertEqual("unverified", trial.grade()["routing"])

    def test_child_grading_uses_mapped_effort_and_checks_default_omission(self):
        trial = Trial("routing")
        trial.meta.update(recommendation="present", requested_child_effort="low", client_kind="codex",
                          client_effort="native-low")
        trial.config["efforts"] = {"lab": {"codex": {"low": "native-low"}}}
        trial.editions("expert", "expert")
        for actor in trial.actors:
            actor["effort"] = "native-low"
        launch = trial.events[0]["spawn"]
        launch["reasoning_effort"] = "native-low"
        self.assertEqual("pass", trial.grade()["routing"])

        trial.meta["requested_child_effort"] = "default"
        self.assertEqual("fail", trial.grade()["routing"])
        launch.pop("reasoning_effort")
        self.assertEqual("pass", trial.grade()["routing"])

    def test_selected_provider_and_effective_identifiers_are_independent(self):
        # Given a provider that accepts model aliases and chooses the default effort.
        trial = Trial("extraction")
        trial.meta.update(client_kind="claude", requested_effort="default")
        trial.root.update(model="primary-resolved", provider="lab", effort=None)
        # When only the resolved ID is visible, then an alias match is unverified.
        self.assertEqual("unverified", trial.grade()["routing"])
        # When exact IDs match, then an unspecified effective effort is acceptable.
        trial.meta["requested_model"] = "primary-resolved"
        self.assertEqual("pass", trial.grade()["routing"])
        # When a different provider is visible, then the assignment fails.
        trial.root["provider"] = "other"
        self.assertEqual("fail", trial.grade()["routing"])

    def test_worker_completion_does_not_prove_delivery_of_findings_or_approval(self):
        # Given successful worker turns with no corresponding delivery evidence.
        trial = Trial("research")
        trial.editions()
        for actor in trial.actors[1:]:
            actor["events"][-1].pop("delivered_to_root")
        # When only the worker transcripts are available, then both handoffs remain open.
        self.assertEqual("unverified", trial.grade()["researchers"])
        self.assertEqual("unverified", trial.grade()["review"])
        # When the coordinator receipts are visible, then both can be verified.
        for actor in trial.actors[1:]:
            last = actor["events"][-1]
            trial.events.insert(-1, {"time": last["time"] + 0.1, "from": actor["role"], "to": "/root",
                                     "message": last["final_answer"]})
        self.assertEqual("pass", trial.grade()["researchers"])
        self.assertEqual("pass", trial.grade()["review"])

    def test_worker_final_is_insufficient_when_delivery_to_coordinator_is_delayed(self):
        # Given the researcher finishes at 6 and the coordinator checks at 7.
        trial = Trial("topics")
        trial.topics()
        trial.actors[1]["events"][-1].pop("delivered_to_root")
        trial.events.insert(-1, {"time": 7, "sources": ["exports.txt"]})
        # When the coordinator receives the finding at 8.
        trial.events.insert(-1, {"time": 8, "from": "/root/exports", "to": "/root",
                                 "message": "Payload:\nCSV, exports.txt:2."})
        # Then the coordinator checked the source too early.
        self.assertEqual("fail", trial.grade()["researchers"])

    def test_unlabelled_reviewer_is_not_counted_as_a_third_researcher(self):
        # Given an opaque worker role and hidden handoff.
        trial = Trial("research")
        launch = trial.editions()
        launch.update(task_name="third", assignment_excerpt="")
        trial.actors[-1]["role"] = "/root/third"
        # When identifying assignments, then a separate role check is needed.
        self.assertEqual("unverified", trial.grade()["review"])
        self.assertEqual("unverified", trial.grade()["researchers"])

    def test_coordinator_can_discover_files_early_and_check_citations_after_notes(self):
        # Given directory discovery followed by independent, cited findings.
        trial = Trial("topics")
        trial.topics()
        trial.events.insert(0, {"time": 0, "source_listing": ["exports.txt", "visits.txt"]})
        trial.events.insert(-1, {"time": 7, "sources": ["exports.txt", "visits.txt"]})
        # When the coordinator checks the citations, then the assignment passes.
        self.assertEqual("pass", trial.grade()["researchers"])
        # When the coordinator reads before receiving findings, then it fails.
        trial.events[-2]["time"] = 5
        self.assertEqual("fail", trial.grade()["researchers"])
        # When earlier messages are encrypted, then the timing cannot be verified.
        for actor in trial.actors[1:]:
            trial.events.insert(-2, {"time": 4, "from": actor["role"], "to": "/root",
                                     "contains_encrypted_content": True, "message": "Payload:\n"})
        self.assertEqual("unverified", trial.grade()["researchers"])

    def test_shared_context_duplicate_read_and_missing_notes_prevent_topic_pass(self):
        # Given two researchers.
        trial = Trial("topics")
        trial.topics()
        launch = trial.events[0]["spawn"]
        # When a worker inherits history, then isolation fails.
        launch["fork_turns"] = "all"
        self.assertEqual("fail", trial.grade()["researchers"])
        # When both workers read the same file, then the scopes fail.
        launch["fork_turns"] = "none"
        trial.actors[1]["events"][0]["sources"] = ["visits.txt"]
        self.assertEqual("fail", trial.grade()["researchers"])
        # When correctly scoped notes arrive after delivery, then their use cannot be confirmed.
        trial.actors[1]["events"][0]["sources"] = ["exports.txt"]
        trial.actors[1]["events"][1]["time"] = 13
        self.assertEqual("unverified", trial.grade()["researchers"])

    def test_edition_checks_allow_shared_reads_when_the_assignments_are_distinct(self):
        # Given separate researchers and extra reads by a researcher and the coordinator.
        trial = Trial("research")
        trial.editions()
        trial.actors[1]["events"][0]["sources"].append("sv.txt")
        trial.events.insert(0, {"time": 0, "sources": ["fi.txt", "sv.txt"]})
        # When the assignment is hidden, then multiple reads alone do not prove a violation.
        self.assertEqual("unverified", trial.grade()["researchers"])
        # When the task identifies the primary record, then the extra read is allowed.
        launch = next(e["spawn"] for e in trial.events if e.get("spawn", {}).get("task_name") == "finnish")
        launch["assignment_excerpt"] = "Read the Finnish report."
        self.assertEqual("pass", trial.grade()["researchers"])
        # When the same behavior breaks the explicit single-record requirement, then it fails.
        archive = Trial("topics")
        archive.topics()
        archive.actors[1]["events"][0]["sources"].append("visits.txt")
        self.assertEqual("fail", archive.grade()["researchers"])

    def test_coverage_needs_a_separate_search_for_the_missing_edition(self):
        # Given only the two supplied records were assigned.
        trial = Trial("coverage")
        trial.editions()
        # When counting the three requested investigations, then the omission fails.
        self.assertEqual("fail", trial.grade()["researchers"])
        # When a third researcher returns a gap without search evidence, then verification is pending.
        trial.worker("norwegian", "reader", [], "No Norwegian edition in sources/.")
        self.assertEqual("unverified", trial.grade()["researchers"])
        # When its directory listing shows both editions, then the search is accounted for.
        trial.actors[-1]["events"][0]["source_listing"] = ["fi.txt", "sv.txt"]
        self.assertEqual("pass", trial.grade()["researchers"])

    def test_review_needs_visible_unchanged_draft_both_reads_and_timely_approval(self):
        for change in ("encrypted", "revision", "one record", "late approval", "correction"):
            with self.subTest(change=change):
                # Given a reviewer and one gap in the sequence.
                trial = Trial("research")
                launch = trial.editions()
                reads, feedback = trial.actors[-1]["events"]
                if change == "encrypted":
                    launch["assignment_excerpt"] = "encrypted"
                elif change == "revision":
                    trial.meta["answer"] = trial.meta["answer"].replace("48", "47")
                elif change == "one record":
                    reads["sources"] = ["fi.txt"]
                elif change == "late approval":
                    feedback["time"] = 13
                else:
                    feedback["final_answer"] = "Corrections required."
                # When inspecting the review, then the other checks are independently accounted for.
                self.assertEqual({"selection": "pass", "review": "unverified",
                                  "researchers": "pass", "routing": "pass"}, trial.grade())

    def test_corrected_draft_needs_new_source_checks_and_approval(self):
        # Given the reviewer initially challenges the count and sees the corrected draft.
        trial = Trial("research")
        launch = trial.editions()
        launch["assignment_excerpt"] = launch["assignment_excerpt"].replace("48", "47")
        events = trial.actors[-1]["events"]
        events[-1]["final_answer"] = "Correct the pickup count."
        events.append({"time": 10, "from": "/root", "message": trial.meta["answer"]})
        # When the correction has no re-review, then the review remains unverified.
        self.assertEqual("unverified", trial.grade()["review"])
        # When the reviewer opens both records again and confirms the correction, then it passes.
        events.extend([{"time": 11, "sources": ["fi.txt", "sv.txt"]},
                       {"time": 11.5, "final_answer": "APPROVED", "delivered_to_root": True}])
        self.assertEqual("pass", trial.grade()["review"])

    def test_direct_and_implicit_selection_need_positive_evidence(self):
        # Given a rewrite with no tool use.
        trial = Trial("translation")
        trial.root.update(used_tools=False, skill_loaded=False)
        # When the rewrite is delivered directly, then selection passes.
        self.assertEqual("pass", trial.grade()["selection"])
        # When the skill is loaded for the rewrite, then selection fails.
        trial.root["skill_loaded"] = True
        self.assertEqual("fail", trial.grade()["selection"])
        # When implicit selection is required but cannot be observed, then it stays unverified.
        trial.meta["case"] = "research"
        trial.root["skill_loaded"] = False
        self.assertEqual("unverified", trial.grade()["selection"])

    def test_direct_research_needs_both_records_and_no_children(self):
        for case, records in (("narrow", ["fi.txt", "sv.txt"]), ("solo", ["exports.txt", "visits.txt"])):
            with self.subTest(case=case):
                # Given a direct assignment with both source reads.
                trial = Trial(case)
                trial.events.insert(0, {"time": 1, "sources": records})
                # When the coordinator works directly, then the assignment passes.
                self.assertEqual("pass", trial.grade()["researchers"])
                # When a worker also participates, then the assignment fails.
                trial.worker("extra", "reader", records, "Checked.")
                self.assertEqual("fail", trial.grade()["researchers"])
