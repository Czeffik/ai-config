"""Resolve model, effort and authority independently of the installed configuration."""

from dataclasses import FrozenInstanceError, replace
import json
import unittest

from domain.model_selection import (
    RoleOverride, SelectionRejected, TeamSelection, TierSelection, resolve_team, resolve_tier,
)
from fixtures.team_settings import team_settings


def by_role(team):
    return {member.role: member for member in team}


class ModelSelectionTest(unittest.TestCase):
    def test_model_and_effort_traverse_the_precedence_chain_independently(self):
        # Given a provider-specific tier, a shared role effort, and defaults for both fields.
        config = team_settings()
        config["efforts"] = {"openai": {"codex": {"low": "minimal", "medium": "balanced", "high": "deep"}}}
        config["defaults"]["worker"] = {"tier": "advanced", "effort": "high"}
        config["provider_overrides"]["openai"] = {
            "defaults": {"worker": {"effort": "medium"}},
            "roles": {"deliver-task": {"implementer": {"tier": "lightweight"}}},
        }
        config["skills"]["deliver-task"]["roles"]["implementer"] = {"tier": "standard", "effort": "low"}
        command = TeamSelection(config, "openai", "deliver-task", roles=("implementer",))
        # When a model stays configured and a shared role specifies effort.
        member, = resolve_team(command).selected
        # Then the provider tier wins while the shared effort is mapped for the selected client.
        self.assertEqual((member.model, member.portable_effort, member.effort), ("small", "low", "minimal"))
        self.assertEqual(member.tier_source, "provider_overrides.openai.roles.deliver-task.implementer.tier")
        self.assertEqual(member.effort_source, "skills.deliver-task.roles.implementer.effort")
        # When provider and shared role assignments instead supply tier and effort respectively.
        config["provider_overrides"]["openai"]["roles"]["deliver-task"]["implementer"] = {"effort": "medium"}
        config["skills"]["deliver-task"]["roles"]["implementer"] = "standard"
        member, = resolve_team(command).selected
        # Then shared tier and provider role effort win independently.
        self.assertEqual((member.model, member.effort), ("regular", "balanced"))
        # When an explicit tier overrides the provider tier and explicit default overrides effort.
        explicit = RoleOverride("implementer", tier="frontier", effort="default")
        member, = resolve_team(replace(command, overrides=(explicit,))).selected
        # Then tier effort and the client mapping are bypassed.
        self.assertEqual((member.model, member.portable_effort, member.effort), ("lead", "default", None))
        self.assertEqual(member.effort_source, "request.implementer.effort")
        # When only the model is requested explicitly, then the provider role still controls effort.
        member, = resolve_team(replace(command, overrides=(RoleOverride("implementer", model="selected"),))).selected
        self.assertEqual((member.model, member.effort), ("selected", "balanced"))
        self.assertEqual(member.tier_source, "request.implementer.model")

    def test_alias_reads_provider_and_shared_default_fields_independently(self):
        # Given a worker alias and a provider default overriding just its tier.
        config = team_settings()
        config["defaults"]["worker"] = {"tier": "advanced", "effort": "low"}
        config["provider_overrides"]["openai"] = {"defaults": {"worker": {"tier": "lightweight"}}}
        command = TeamSelection(config, "openai", "define-task", roles=("planner",))
        # When resolving the planner's alias.
        member, = resolve_team(command).selected
        # Then the selected tier and effort retain their distinct default sources.
        self.assertEqual((member.model, member.effort), ("small", "low"))
        self.assertEqual(member.tier_source, "provider_overrides.openai.defaults.worker.tier")
        self.assertEqual(member.effort_source, "defaults.worker.effort")
        # When the provider overrides just the default effort, then the shared tier is preserved.
        config["provider_overrides"]["openai"]["defaults"]["worker"] = {"effort": "medium"}
        member, = resolve_team(command).selected
        self.assertEqual((member.model, member.effort), ("large", "medium"))

    def test_tier_names_can_match_default_groups(self):
        # Given direct provider tiers whose names also name optional default groups.
        config = {
            "efforts": {"lab": {"codex": {"low": "low", "high": "high"}}},
            "providers": {"lab": {
                "coordinator": "lead", "worker": {"model": "builder", "effort": "high"}, "reviewer": "expert",
            }},
            "skills": {"deliver-task": {"roles": {
                "coordinator": "coordinator", "implementer": "worker", "reviewer": "reviewer",
            }}},
        }
        command = TeamSelection(config, "lab", "deliver-task", client="codex")
        # When the defaults are absent, then the names resolve as direct tiers.
        team = by_role(resolve_team(command).selected)
        self.assertEqual([(member.tier, member.model) for member in team.values()],
                         [("coordinator", "lead"), ("worker", "builder"), ("reviewer", "expert")])
        self.assertEqual(team["implementer"].effort, "high")
        # When a default references a same-named tier, then it resolves to that tier.
        config["defaults"] = {"worker": "worker", "coordinator": "worker"}
        team = by_role(resolve_team(command).selected)
        self.assertEqual((team["coordinator"].tier, team["coordinator"].model), ("worker", "builder"))
        self.assertEqual((team["implementer"].model, team["implementer"].effort), ("builder", "high"))
        self.assertEqual(team["reviewer"].model, "expert")
        # When a default references a differently named tier that also names a default,
        # then that tier is selected, while role aliases still start from the effective defaults.
        config["providers"]["lab"]["standard"] = "different"
        config["defaults"] = {"worker": "reviewer", "reviewer": {"tier": "standard", "effort": "low"}}
        team = by_role(resolve_team(command).selected)
        self.assertEqual((team["implementer"].tier, team["implementer"].model, team["implementer"].effort),
                         ("reviewer", "expert", None))
        self.assertEqual((team["reviewer"].tier, team["reviewer"].model, team["reviewer"].effort),
                         ("standard", "different", "low"))
        # When an intermediate default names no concrete tier, then it can still refer to another default.
        del config["providers"]["lab"]["reviewer"]
        team = by_role(resolve_team(command).selected)
        self.assertEqual((team["implementer"].tier, team["implementer"].model, team["implementer"].effort),
                         ("standard", "different", "low"))

    def test_role_effort_takes_priority_over_default_effort_reached_through_alias(self):
        # Given higher tier-only aliases, a shared role effort, and a different worker default effort.
        config = team_settings()
        config["defaults"]["worker"] = {"tier": "advanced", "effort": "high"}
        config["skills"]["deliver-task"]["roles"]["implementer"] = {"effort": "low"}
        config["provider_overrides"]["openai"] = {"roles": {"deliver-task": {"implementer": "worker"}}}
        command = TeamSelection(config, "openai", "deliver-task", roles=("implementer",))
        # When the provider role or the user requests the alias.
        for overrides in ((), (RoleOverride("implementer", tier="worker"),)):
            with self.subTest(overrides=overrides):
                member, = resolve_team(replace(command, overrides=overrides)).selected
                # Then the tier follows the alias and the effort follows the shared role.
                self.assertEqual((member.model, member.effort), ("large", "low"))
                self.assertEqual(member.effort_source, "skills.deliver-task.roles.implementer.effort")
        # When the user requests a tier alias, then the provider role effort also stays in force.
        config["provider_overrides"]["openai"]["roles"]["deliver-task"]["implementer"] = {"effort": "medium"}
        member, = resolve_team(replace(command, overrides=(RoleOverride("implementer", tier="worker"),))).selected
        self.assertEqual((member.model, member.effort), ("large", "medium"))

    def test_requested_specialists_use_own_settings_or_reviewer_default(self):
        # Given an explicit specialist setting that does not request the specialist.
        config = team_settings()
        config["defaults"]["selection"] = "ask"
        config["review_specialists"]["architecture"] = {"tier": "standard", "effort": "low"}
        command = TeamSelection(config, "openai", roles=("eval-runner",))
        # When selecting an evaluation worker, then the specialist is absent.
        worker, = resolve_team(command).selected
        self.assertEqual((worker.role, worker.model), ("eval-runner", "large"))
        # When two specialists are requested.
        result = resolve_team(replace(command, specialists=("architecture", "testing")))
        team = by_role(result.selected)
        # Then one uses its settings and the other falls back to the reviewer defaults.
        self.assertEqual((team["architecture"].model, team["architecture"].effort), ("regular", "low"))
        self.assertEqual((team["testing"].model, team["testing"].effort), ("large", "high"))
        self.assertEqual(team["testing"].tier_source, "defaults.reviewer.tier")
        self.assertEqual(team["testing"].effort_source, "defaults.reviewer.effort")

    def test_delivery_roles_stay_authoritative_for_nested_work(self):
        # Given divergent standalone and delivery settings for planning, implementation and review.
        config = team_settings()
        config["provider_overrides"]["openai"] = {"roles": {"deliver-task": {"reviewer": {"effort": "high"}}}}
        for skill, role in (("define-task", "planner"), ("implement-change", "implementer"),
                            ("implement-change", "reviewer")):
            with self.subTest(role=role):
                config["skills"][skill]["roles"][role] = {"tier": "lightweight", "effort": "low"}
                config["skills"]["deliver-task"]["roles"][role] = {"tier": "standard", "effort": "medium"}
                command = TeamSelection(config, "openai", skill, roles=(role,))
                # When selecting standalone and nested assignments.
                standalone, = resolve_team(command).selected
                nested, = resolve_team(replace(command, authority_skill="deliver-task")).selected
                # Then both fields follow the authoritative role map with its provider override.
                self.assertEqual((standalone.model, standalone.effort), ("small", "low"))
                self.assertEqual(nested.model, "regular")
                self.assertEqual(nested.effort, "high" if role == "reviewer" else "medium")

    def test_conflict_allows_an_explicit_role_selection_before_approval(self):
        # Given a separately chosen specialist for this delivery assignment.
        command = TeamSelection(team_settings(), "openai", "resolve-conflict", authority_skill="deliver-task",
                                overrides=(RoleOverride("implementer", model="fixture-specialist", effort="low"),))
        # When mapping the explicitly chosen model and effort.
        specialist, = resolve_team(command).selected
        # Then the explicit choice is preserved for the approval to bind.
        self.assertEqual((specialist.role, specialist.model, specialist.effort),
                         ("implementer", "fixture-specialist", "low"))

    def test_inherit_uses_the_effective_coordinator_model_without_copying_effort(self):
        # Given a worker inheriting from a coordinator explicitly changed by the user.
        config = team_settings()
        command = TeamSelection(config, "anthropic", "define-task", roles=("planner",),
                                session_model="startup", overrides=(RoleOverride("coordinator", model="effective"),))
        # When only the worker is selected.
        planner, = resolve_team(command).selected
        # Then its model derives from the coordinator and effort remains the client's.
        self.assertEqual((planner.model, planner.model_state, planner.effort), ("effective", "inherit", None))

    def test_ask_offers_both_teams_without_selecting_one_and_honors_user_effort(self):
        # Given an ask-mode research run and an explicit choice covering the researcher in either team.
        config = team_settings()
        config["defaults"]["selection"] = "ask"
        command = TeamSelection(config, "openai", "research-topic", scope_matches=True,
                                overrides=(RoleOverride("researcher", effort="low"),))
        # When resolving the team choices.
        result = resolve_team(command)
        # Then the configured and recommended teams both honor the request and a choice is still needed.
        self.assertEqual(result.status, "ask")
        self.assertIsNone(result.selected)
        configured = by_role(result.configured)["researcher"]
        recommended = by_role(result.recommendation)["researcher"]
        self.assertEqual((configured.model, configured.effort), ("large", "low"))
        self.assertEqual((recommended.model, recommended.effort), ("regular", "low"))
        self.assertIsNone(resolve_team(replace(command, scope_matches=False)).recommendation)

    def test_recommendation_and_research_role_use_an_external_provider(self):
        # Given an external configuration with a provider override and a scoped recommendation.
        config = {
            "defaults": {"selection": "recommended", "reviewer": "large"},
            "providers": {"lab": {"small": "reader", "large": {"model": "expert", "effort": "high"}}},
            "efforts": {"lab": {"codex": {"high": "native-high"}}},
            "provider_overrides": {"lab": {"roles": {"research-topic": {"researcher": "large"}}}},
            "skills": {"research-topic": {
                "roles": {"researcher": "small", "source_reviewer": "reviewer"},
                "recommendations": {"lab": {"scope": "Fixture scope", "researcher": "small",
                                             "source_reviewer": "large"}},
            }},
        }
        command = TeamSelection(config, "lab", "research-topic", client="codex", scope_matches=True)
        # When choosing the scoped recommendation in the evaluation fixture.
        result = resolve_team(command)
        # Then provider overrides affect the configured alternative only.
        self.assertEqual(by_role(result.configured)["researcher"].model, "expert")
        self.assertEqual(by_role(result.selected)["researcher"].model, "reader")
        reviewer = by_role(result.selected)["source_reviewer"]
        self.assertEqual((reviewer.effort, reviewer.effort_source), ("native-high", "providers.lab.large.effort"))
        # When the recommended tier is unknown, then the selection is rejected.
        config["skills"]["research-topic"]["recommendations"]["lab"]["researcher"] = "unknown"
        self.assertEqual(resolve_team(command), SelectionRejected("Unknown tier 'unknown' for provider 'lab'"))

    def test_researcher_settings_are_looked_up_under_the_requested_name(self):
        # Given a differently named role in each settings map.
        config = team_settings()
        config["defaults"]["selection"] = "recommended"
        skill = config["skills"]["research-topic"]
        skill["roles"] = {"language_researcher": "lightweight"}
        skill["recommendations"]["openai"] = {"coordinator": "standard", "language_researcher": "lightweight"}
        config["provider_overrides"]["openai"] = {
            "roles": {"research-topic": {"language_researcher": "lightweight"}},
        }
        # When requesting the researcher in both teams.
        result = resolve_team(TeamSelection(config, "openai", "research-topic", roles=("researcher",),
                                            scope_matches=True))
        # Then the worker default governs the researcher in both teams.
        for (member,) in (result.configured, result.recommendation):
            self.assertEqual((member.role, member.tier, member.tier_source),
                             ("researcher", "advanced", "defaults.worker.tier"))

    def test_portable_effort_requires_an_explicit_provider_client_mapping(self):
        # Given both providers' tiers with no effort mappings.
        config = {"providers": team_settings()["providers"], "defaults": {"worker": "advanced"}}
        for provider in ("openai", "anthropic"):
            with self.subTest(provider=provider):
                team = TeamSelection(config, provider, roles=("worker",))
                tier = TierSelection(config, provider, "advanced")
                for effort in (None, "default", "low"):
                    with self.subTest(effort=effort):
                        # When selecting a team member or a tier with the same effort.
                        selected = resolve_team(replace(team, overrides=(RoleOverride("worker", effort=effort),)))
                        direct = resolve_tier(replace(tier, effort=effort))
                        # Then the client default resolves but a portable effort requires a mapping.
                        if effort == "low":
                            for rejected in (selected, direct):
                                self.assertIsInstance(rejected, SelectionRejected)
                                self.assertIn("Unsupported effort", rejected.message)
                        else:
                            member, = selected.configured
                            for assignment in (member, direct):
                                self.assertIsNone(assignment.effort)
                                self.assertEqual(assignment.portable_effort, effort)

    def test_requested_effort_is_validated_against_provider_and_client(self):
        # Given a tier with medium effort and a provider/client pair supporting only low.
        config = team_settings()
        config["efforts"] = {"openai": {"other": {"low": "light"}}}
        command = TierSelection(config, "openai", "standard", effort="low")
        # When checking three ways to select the tier.
        mapped = resolve_tier(replace(command, client="other"))
        # Then mapped effort, omitted effort, unknown effort, and unsupported effort are distinct outcomes.
        self.assertEqual(mapped.effort, "light")
        self.assertIsNone(resolve_tier(replace(command, effort="default")).effort)
        for rejected, error in ((command, "Unsupported effort"),
                                (replace(command, client="other", effort=None), "Unsupported effort"),
                                (replace(command, effort="typo"), "Unknown effort")):
            with self.subTest(rejected=rejected):
                outcome = resolve_tier(rejected)
                self.assertIsInstance(outcome, SelectionRejected)
                self.assertIn(error, outcome.message)
        # When a supported mapping supplies an invalid identifier, then resolution rejects it.
        config["efforts"]["openai"]["other"]["low"] = "two words"
        outcome = resolve_tier(replace(command, client="other"))
        self.assertIsInstance(outcome, SelectionRejected)
        self.assertIn("must be a client effort identifier", outcome.message)

    def test_invalid_assignments_reject_before_returning_a_team(self):
        # Given several distinct invalid requests or activated configuration errors.
        config = team_settings()
        command = TeamSelection(config, "openai", "deliver-task", roles=("implementer",))
        scenarios = (
            (replace(command, provider="typo"), "Unknown provider"),
            (replace(command, skill="typo"), "Unknown skill"),
            (replace(command, authority_skill="typo"), "Unknown skill"),
            (replace(command, overrides=(RoleOverride("implementer", tier="typo"),)), "Unknown tier"),
            (replace(command, overrides=(RoleOverride("implementer", model="a", tier="standard"),)), "Choose one model"),
            (replace(command, overrides=(RoleOverride("typo", model="a"),)), "No assignment requested"),
            (replace(command, overrides=(RoleOverride("implementer"), RoleOverride("implementer"))), "Duplicate override"),
        )
        # When resolving, then each invalid selection yields one rejection.
        for invalid, error in scenarios:
            with self.subTest(error=error):
                outcome = resolve_team(invalid)
                self.assertIsInstance(outcome, SelectionRejected)
                self.assertIn(error, outcome.message)
        # When an effective default loops or a role includes a misspelled field, then resolution rejects it.
        config["defaults"]["worker"] = "reviewer"
        config["defaults"]["reviewer"] = "worker"
        self.assertIn("Cyclic default alias", resolve_team(command).message)
        config["skills"]["deliver-task"]["roles"]["implementer"] = {"effrot": "low"}
        self.assertIn("must specify", resolve_team(command).message)

    def test_resolution_keeps_input_settings_and_outcomes_intact(self):
        # Given the original configuration and a copy of its serialized contents.
        config = team_settings()
        original = json.dumps(config, sort_keys=True)
        command = TeamSelection(config, "openai", "deliver-task", overrides=(RoleOverride("planner", effort="default"),))
        # When resolving repeatedly.
        outcome = resolve_team(command)
        # Then results are repeatable and immutable and the supplied data is unchanged.
        self.assertEqual(resolve_team(command), outcome)
        self.assertEqual(json.dumps(config, sort_keys=True), original)
        with self.assertRaises(FrozenInstanceError):
            outcome.configured[0].effort = "low"
