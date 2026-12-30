"""Check the model settings supplied by the checkout and the resolver import boundary."""

import ast
from dataclasses import replace
from pathlib import Path
import unittest

import domain.model_selection as selection
from domain.model_selection import TeamSelection, TierSelection, resolve_team, resolve_tier
from infrastructure.model_settings import load_config


def by_role(team):
    return {member.role: member for member in team}


class ShippedModelsTest(unittest.TestCase):
    def test_shipped_openai_team_and_evaluation_tier_keep_current_models_and_efforts(self):
        # Given the shipped OpenAI settings.
        config = load_config()
        # When selecting a configured delivery team and the single-agent baseline tier.
        team = by_role(resolve_team(TeamSelection(config, "openai", "deliver-task")).selected)
        baseline = resolve_tier(TierSelection(config, "openai", "standard"))
        advanced = resolve_tier(TierSelection(config, "openai", "advanced"))
        # Then Astra keeps client effort, Sol high applies to the team roles, and Terra stays medium.
        self.assertEqual((team["coordinator"].model, team["coordinator"].effort), ("gpt-6.3-astra", None))
        for role in ("planner", "implementer", "reviewer"):
            self.assertEqual((team[role].model, team[role].effort), ("gpt-6.2-sol", "high"))
        self.assertEqual((baseline.model, baseline.effort), ("gpt-6.1-terra", "medium"))
        self.assertEqual(team["coordinator"].effort_source, "client default")
        self.assertEqual(team["planner"].effort_source, "defaults.worker.effort")
        self.assertEqual(team["implementer"].effort_source, "defaults.worker.effort")
        self.assertEqual(team["reviewer"].effort_source, "defaults.reviewer.effort")
        self.assertEqual((advanced.model, advanced.effort), ("gpt-6.2-sol", None))

    def test_shipped_anthropic_session_inherit_and_role_overrides(self):
        # Given the shipped Anthropic configuration and an available session model.
        config = load_config()
        command = TeamSelection(config, "anthropic", "deliver-task", session_model="active-model")
        # When selecting the delivery team and the standalone implementation team.
        team = by_role(resolve_team(command).selected)
        implementation = by_role(resolve_team(replace(command, skill="implement-change")).selected)
        # Then the runtime directives differ from explicit overrides and regular model assignments.
        self.assertEqual((team["coordinator"].model_state, team["coordinator"].model), ("session", "active-model"))
        self.assertEqual((team["planner"].model_state, team["planner"].model), ("inherit", "active-model"))
        self.assertEqual(team["implementer"].model, "claude-haiku-5-5")
        self.assertEqual(team["reviewer"].model, "claude-sonnet-5-5")
        self.assertEqual(implementation["coordinator"].model, "claude-opus-5-5")
        for role, group in (("planner", "worker"), ("implementer", "worker"), ("reviewer", "reviewer")):
            with self.subTest(role=role):
                self.assertIsNone(team[role].effort)
                self.assertEqual(team[role].portable_effort, "default")
                self.assertEqual(team[role].effort_source,
                                 f"provider_overrides.anthropic.defaults.{group}.effort")
        # When no session facts are supplied, then both runtime-dependent values remain unresolved.
        offline = by_role(resolve_team(replace(command, session_model=None)).selected)
        self.assertIsNone(offline["coordinator"].model)
        self.assertIsNone(offline["planner"].model)

    def test_conflict_uses_delivery_implementer_settings_for_both_providers(self):
        # Given separate standalone discovery and a bounded delivery assignment.
        config = load_config()
        for provider in ("openai", "anthropic"):
            with self.subTest(provider=provider):
                delivery = TeamSelection(config, provider, "deliver-task", roles=("implementer",))
                conflict = replace(delivery, skill="resolve-conflict", roles=())
                # When resolving standalone and nested assignments without launching a client.
                standalone, = resolve_team(replace(conflict, session_model="offline-session")).selected
                nested, = resolve_team(replace(conflict, authority_skill="deliver-task")).selected
                expected, = resolve_team(delivery).selected
                # Then the nested resolver follows the exact approved delivery role.
                self.assertEqual(standalone.role, "implementer")
                self.assertEqual(nested, expected)

    def test_recommendation_requires_scope_match_and_conserves_current_teams(self):
        # Given research recommendations in the shipped settings.
        config = load_config()
        config["defaults"]["selection"] = "recommended"
        command = TeamSelection(config, "openai", "research-topic")
        # When the supplied run is outside that scope or uses another provider.
        for mismatch in (command, replace(command, provider="anthropic", scope_matches=True)):
            with self.subTest(provider=mismatch.provider):
                result = resolve_team(mismatch)
                # Then the configured alternative is present and dispatch awaits an actual choice.
                self.assertEqual(result.status, "recommendation_unavailable")
                self.assertIsNone(result.recommendation)
                self.assertIsNone(result.selected)
                self.assertTrue(result.configured)
        # When the supplied provider and scope match.
        result = resolve_team(replace(command, scope_matches=True))
        # Then the saved Terra medium recommendation applies to each role.
        self.assertEqual(result.status, "recommended")
        for member in result.selected:
            with self.subTest(role=member.role):
                self.assertEqual((member.model, member.effort), ("gpt-6.1-terra", "medium"))
                self.assertEqual(member.effort_source,
                                 f"skills.research-topic.recommendations.openai.{member.role}.effort")
        self.assertEqual(result.recommendation_scope, config["skills"]["research-topic"]["recommendations"]["openai"]["scope"])

    def test_model_selection_depends_only_on_pure_standard_library_helpers(self):
        self.assertEqual("domain.model_selection", selection.__name__)
        tree = ast.parse(Path(selection.__file__).read_text())
        imported = {alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        imported.update(node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom))
        self.assertLessEqual(imported, {"dataclasses", "types", "typing"})
        direct_calls = {node.func.id for node in ast.walk(tree)
                        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)}
        self.assertFalse({"open", "exec", "eval", "__import__", "input", "print"} & direct_calls)
