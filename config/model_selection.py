"""Resolve model and effort settings from supplied configuration and run facts."""

from dataclasses import dataclass, replace
from types import MappingProxyType
from typing import Mapping, Optional, Union


DEFAULT_GROUPS = ("coordinator", "worker", "reviewer")
EFFORTS = ("default", "low", "medium", "high")
DEFAULT_CLIENTS = MappingProxyType({"openai": "codex", "anthropic": "claude"})


@dataclass(frozen=True)
class RoleOverride:
    role: str
    tier: Optional[str] = None
    effort: Optional[str] = None
    model: Optional[str] = None


@dataclass(frozen=True)
class TeamSelection:
    config: Mapping
    provider: str
    skill: Optional[str] = None
    client: Optional[str] = None
    roles: tuple[str, ...] = ()
    overrides: tuple[RoleOverride, ...] = ()
    authority_skill: Optional[str] = None
    scope_matches: bool = False
    session_model: Optional[str] = None
    specialists: tuple[str, ...] = ()


@dataclass(frozen=True)
class TierSelection:
    config: Mapping
    provider: str
    tier: str
    client: Optional[str] = None
    effort: Optional[str] = None


@dataclass(frozen=True)
class SelectionRejected:
    message: str


@dataclass(frozen=True)
class RoleAssignment:
    role: str
    tier: Optional[str]
    model: Optional[str]
    effort: Optional[str]
    tier_source: str
    effort_source: str
    model_state: str
    portable_effort: Optional[str]


@dataclass(frozen=True)
class TeamResolved:
    mode: str
    configured: tuple[RoleAssignment, ...]
    recommendation: Optional[tuple[RoleAssignment, ...]]
    recommendation_scope: Optional[str]
    status: str

    @property
    def selected(self) -> Optional[tuple[RoleAssignment, ...]]:
        """Return the team that can be used without a further selection decision."""
        if self.status == "configured":
            return self.configured
        if self.status == "recommended":
            return self.recommendation
        return None


@dataclass(frozen=True)
class TierResolved:
    tier: str
    model: str
    effort: Optional[str]
    effort_source: str
    portable_effort: Optional[str]


@dataclass(frozen=True)
class _Setting:
    value: str
    source: str


class _InvalidSelection(ValueError):
    """Stop resolution and report a rejected command at the public boundary."""


def _object(parent, key, path):
    value = parent.get(key, {})
    if not isinstance(value, Mapping):
        raise _InvalidSelection(f"{path} must be an object")
    return value


def _text(value, path):
    if not isinstance(value, str) or not value.strip():
        raise _InvalidSelection(f"{path} must be a nonempty string")
    return value


def _tiers(config, provider):
    if not isinstance(config, Mapping):
        raise _InvalidSelection("Model configuration must be an object")
    providers = _object(config, "providers", "providers")
    if provider not in providers:
        raise _InvalidSelection(f"Unknown provider {provider!r}")
    return _object(providers, provider, f"providers.{provider}")


def _model_entry(tiers, provider, tier):
    if tier not in tiers:
        raise _InvalidSelection(f"Unknown tier {tier!r} for provider {provider!r}")
    path = f"providers.{provider}.{tier}"
    value = tiers[tier]
    if isinstance(value, str):
        return _text(value, path), None
    mapping = _object(tiers, tier, path)
    effort_path = f"{path}.effort"
    effort = _Setting(_text(mapping["effort"], effort_path), effort_path) if "effort" in mapping else None
    return _text(mapping.get("model"), f"{path}.model"), effort


def _mapped_effort(config, provider, client, setting):
    if setting is None or setting.value == "default":
        return None
    if setting.value not in EFFORTS:
        raise _InvalidSelection(f"Unknown effort {setting.value!r} at {setting.source}")
    if "efforts" not in config:
        # External configurations written before client mappings used portable values directly.
        return setting.value
    client = client or DEFAULT_CLIENTS.get(provider)
    efforts = _object(config, "efforts", "efforts")
    supported = _object(efforts, provider, f"efforts.{provider}")
    mappings = _object(supported, client, f"efforts.{provider}.{client}") if client else {}
    if setting.value not in mappings:
        raise _InvalidSelection(
            f"Unsupported effort {setting.value!r} for provider {provider!r} and client {client!r}")
    path = f"efforts.{provider}.{client}.{setting.value}"
    mapped = _text(mappings[setting.value], path)
    if any(character.isspace() for character in mapped):
        raise _InvalidSelection(f"{path} must be a client effort identifier")
    return mapped


def resolve_tier(command: TierSelection) -> Union[TierResolved, SelectionRejected]:
    """Resolve a concrete tier for evaluation or another direct tier selection."""
    try:
        tiers = _tiers(command.config, command.provider)
        model, effort = _model_entry(tiers, command.provider, command.tier)
        if command.effort is not None:
            effort = _Setting(command.effort, "request.effort")
        mapped = _mapped_effort(command.config, command.provider, command.client, effort)
        return TierResolved(command.tier, model, mapped, effort.source if effort else "client default",
                            effort.value if effort else None)
    except _InvalidSelection as error:
        return SelectionRejected(str(error))


def _named(mapping, key, path):
    if key in mapping:
        return _object(mapping, key, f"{path}.{key}")
    raise _InvalidSelection(f"Unknown skill {key!r}")


def _role_key(mapping, skill, role):
    if skill == "research-topic" and role == "researcher" and role not in mapping:
        return "language_researcher"
    return role


def _role_entries(mapping, skill, role, path):
    key = _role_key(mapping, skill, role)
    return _entries(mapping, key, path)


def _entries(mapping, key, path):
    return ((mapping[key], f"{path}.{key}"),) if key in mapping else ()


def _field(entry, path, field):
    if isinstance(entry, str):
        return _Setting(_text(entry, path), path) if field == "tier" else None
    if not isinstance(entry, Mapping) or not entry or set(entry) - {"tier", "effort"}:
        raise _InvalidSelection(f"{path} must specify a tier, an effort or both")
    if field in entry:
        return _Setting(_text(entry[field], f"{path}.{field}"), f"{path}.{field}")
    return None


def _alias_setting(tier, field, defaults, tiers, aliases):
    if tier.value in aliases:
        raise _InvalidSelection(f"Cyclic default alias {tier.value!r} at {tier.source}")
    entries = defaults(tier.value)
    setting = _first_setting(entries, field, defaults, tiers, in_defaults=True, aliases=(*aliases, tier.value))
    if setting is None and field == "tier" and (not entries or tier.value in tiers):
        return tier
    return setting


def _first_setting(entries, field, defaults, tiers, *, in_defaults=False, aliases=()):
    effort_aliases = []
    for entry, path in entries:
        tier = _field(entry, path, "tier")
        # Legacy role lookups use defaults first, then interpret a default's value as a provider tier.
        is_alias = tier and tier.value in DEFAULT_GROUPS and not (in_defaults and tier.value in tiers)
        if field == "tier":
            setting = _alias_setting(tier, field, defaults, tiers, aliases) if is_alias else tier
        else:
            setting = _field(entry, path, "effort")
            if is_alias:
                effort_aliases.append(tier)
        if setting:
            return setting
    # Aliases can supply default effort only after every direct effort at this level.
    for tier in effort_aliases:
        setting = _alias_setting(tier, field, defaults, tiers, aliases)
        if setting:
            return setting
    return None


def _default_group(role, specialists):
    if role in specialists or role == "source_reviewer":
        return "reviewer"
    return role if role in ("coordinator", "reviewer") else "worker"


class _TeamResolver:
    def __init__(self, command):
        self.command = command
        config = command.config
        provider = command.provider
        self.tiers = _tiers(config, provider)
        skills = _object(config, "skills", "skills")
        requested = _named(skills, command.skill, "skills") if command.skill is not None else {}
        self.skill = command.authority_skill if command.authority_skill is not None else command.skill
        settings = _named(skills, self.skill, "skills") if self.skill is not None else {}
        self.shared_roles = _object(settings, "roles", f"skills.{self.skill}.roles")
        self.shared_defaults = _object(config, "defaults", "defaults")
        overrides = _object(config, "provider_overrides", "provider_overrides")
        self.provider_path = f"provider_overrides.{provider}"
        provider_settings = _object(overrides, provider, self.provider_path)
        self.provider_defaults = _object(provider_settings, "defaults", f"{self.provider_path}.defaults")
        provider_roles = _object(provider_settings, "roles", f"{self.provider_path}.roles")
        self.provider_roles_path = f"{self.provider_path}.roles.{self.skill}"
        self.provider_roles = _object(provider_roles, self.skill, self.provider_roles_path)
        self.specialists = _object(config, "review_specialists", "review_specialists")

        role_skill = command.skill if command.skill is not None else self.skill
        requested_roles = _object(requested, "roles", f"skills.{role_skill}.roles") if command.skill else self.shared_roles
        roles = command.roles or tuple(requested_roles) or DEFAULT_GROUPS
        self.roles = tuple(dict.fromkeys(self.canonical_role(role, role_skill)
                                         for role in (*roles, *command.specialists)))
        self.overrides = {}
        for override in command.overrides:
            role = self.canonical_role(override.role, role_skill)
            if role not in self.roles and role != "coordinator":
                raise _InvalidSelection(f"No assignment requested for role {role!r}")
            if role in self.overrides:
                raise _InvalidSelection(f"Duplicate override for role {role!r}")
            if override.model is not None and override.tier is not None:
                raise _InvalidSelection(f"Choose one model or tier for role {role!r}")
            self.overrides[role] = override

        self.recommendation_path = f"skills.{self.skill}.recommendations.{provider}"
        self.recommendation = {}
        self.scope = None
        self.mode = "configured"
        if self.skill is not None:
            self.mode = self.shared_defaults.get("selection", "configured")
        if self.mode not in ("configured", "recommended", "ask"):
            raise _InvalidSelection(f"Unknown selection mode {self.mode!r}")
        if self.mode != "configured":
            recommendations = _object(settings, "recommendations", f"skills.{self.skill}.recommendations")
            self.recommendation = _object(recommendations, provider, self.recommendation_path)
            if "scope" in self.recommendation:
                self.scope = _text(self.recommendation["scope"], f"{self.recommendation_path}.scope")

    @staticmethod
    def canonical_role(role, skill):
        if skill == "research-topic" and role == "language_researcher":
            return "researcher"
        return role

    def effective_default(self, group):
        return (_entries(self.provider_defaults, group, f"{self.provider_path}.defaults")
                + _entries(self.shared_defaults, group, "defaults"))

    def role_entries(self, role, use_recommendation):
        if role in self.command.specialists:
            return _entries(self.specialists, role, "review_specialists")
        if use_recommendation:
            recommendation = _role_entries(self.recommendation, self.skill, role, self.recommendation_path)
            if recommendation:
                return recommendation
        return (_role_entries(self.provider_roles, self.skill, role, self.provider_roles_path)
                + _role_entries(self.shared_roles, self.skill, role, f"skills.{self.skill}.roles"))

    def assignment(self, role, use_recommendation):
        override = self.overrides.get(role, RoleOverride(role))
        request = f"request.{role}"
        explicit = {field: value for field, value in (("tier", override.tier), ("effort", override.effort))
                    if value is not None}
        entries = (((explicit, request),) if explicit else ()) + self.role_entries(role, use_recommendation)
        defaults = self.effective_default(_default_group(role, self.command.specialists))
        model, legacy = None, None
        model_state = "model"
        if override.model is not None:
            model = _text(override.model, f"{request}.model")
            tier = None
            tier_source = f"{request}.model"
        else:
            setting = (_first_setting(entries, "tier", self.effective_default, self.tiers)
                       or _first_setting(defaults, "tier", self.effective_default, self.tiers, in_defaults=True))
            if setting is None and role == "coordinator" and self.command.session_model:
                setting = _Setting("session", "session")
            if setting is None:
                raise _InvalidSelection(f"No tier configured for role {role!r}")
            tier, tier_source = setting.value, setting.source
            if tier in ("session", "inherit"):
                model_state = tier
                model = self.command.session_model if tier == "session" or role == "coordinator" else None
            else:
                model, legacy = _model_entry(self.tiers, self.command.provider, tier)
        effort = (_first_setting(entries, "effort", self.effective_default, self.tiers)
                  or _first_setting(defaults, "effort", self.effective_default, self.tiers, in_defaults=True)
                  or legacy)
        mapped = _mapped_effort(self.command.config, self.command.provider, self.command.client, effort)
        return RoleAssignment(role, tier, model, mapped, tier_source, effort.source if effort else "client default",
                              model_state, effort.value if effort else None)

    def team(self, use_recommendation):
        team = tuple(self.assignment(role, use_recommendation) for role in self.roles)
        if not any(member.model_state == "inherit" and member.role != "coordinator" for member in team):
            return team
        coordinator = next((member for member in team if member.role == "coordinator"), None)
        if coordinator is None:
            coordinator = self.assignment("coordinator", use_recommendation)
        return tuple(replace(member, model=coordinator.model)
                     if member.model_state == "inherit" and member.role != "coordinator" else member for member in team)


def resolve_team(command: TeamSelection) -> Union[TeamResolved, SelectionRejected]:
    """Resolve configured and, where applicable, matching recommended assignments."""
    try:
        resolver = _TeamResolver(command)
        configured = resolver.team(use_recommendation=False)
        recommendation = None
        status = resolver.mode
        if resolver.mode != "configured":
            if command.scope_matches and any(key != "scope" for key in resolver.recommendation):
                recommendation = resolver.team(use_recommendation=True)
            elif resolver.mode == "recommended":
                status = "recommendation_unavailable"
        return TeamResolved(resolver.mode, configured, recommendation, resolver.scope, status)
    except _InvalidSelection as error:
        return SelectionRejected(str(error))
