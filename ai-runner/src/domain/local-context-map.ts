import { refuse, type LocalScopeObligation } from "./local-context-facts.js";
import type { Role } from "./local.js";

// This allowlist is also the adapter's input inventory. Update the reviewed
// map and its content pin together when package guidance changes.
export const localDistributionSources = [
  "clients/codex/agents/implementer.toml",
  "clients/codex/agents/planner.toml",
  "clients/codex/agents/reviewer.toml",
  "clients/codex/profiles/development.config.toml",
  "clients/codex/profiles/research.config.toml",
  "clients/codex/profiles/review.config.toml",
  "config/README.md",
  "config/agent-tiers.md",
  "config/models.schema.json",
  "rules/architecture.md",
  "rules/clean-code.md",
  "rules/collaboration.md",
  "rules/documentation.md",
  "rules/engineering.md",
  "rules/requirements.md",
  "rules/review-scope.md",
  "rules/review.md",
  "rules/system-architecture.md",
  "rules/testing-adapters.md",
  "rules/testing-flows.md",
  "rules/testing-setup.md",
  "rules/testing.md",
  "skills/define-task/SKILL.md",
  "skills/define-task/agents/openai.yaml",
  "skills/define-task/references/plan-one-service.md",
  "skills/define-task/references/task-plan.md",
  "skills/deliver-task/SKILL.md",
  "skills/deliver-task/agents/openai.yaml",
  "skills/implement-change/SKILL.md",
  "skills/implement-change/agents/openai.yaml",
  "skills/implement-change/references/implement-one-assignment.md",
] as const;

// SHA-256 of JSON.stringify(localDistributionSources.map(path => [path, originalText])).
export const localDistributionMapDigest =
  "sha256:c31ed9387813bf372f3637f6a5b61e1f150a61715df50132a23af4f7ed4a4175";

export const localProfileDecisions = {
  development: {
    workflowUse: "reference",
    sandbox_mode: {
      declared: "workspace-write",
      effective: "read-only",
      disposition: "overridden",
    },
    approval_policy: {
      declared: "on-request",
      effective: "never",
      disposition: "overridden",
    },
    web_search: {
      declared: null,
      effective: "disabled",
      disposition: "inherited-setting-disabled",
    },
  },
  review: {
    workflowUse: "reference",
    sandbox_mode: {
      declared: "read-only",
      effective: "read-only",
      disposition: "compatible",
    },
    approval_policy: {
      declared: "on-request",
      effective: "never",
      disposition: "overridden",
    },
    web_search: {
      declared: "cached",
      effective: "disabled",
      disposition: "overridden",
    },
  },
  research: {
    workflowUse: "excluded",
    sandbox_mode: {
      declared: "read-only",
      effective: "read-only",
      disposition: "outside-workflow",
    },
    approval_policy: {
      declared: "on-request",
      effective: "never",
      disposition: "outside-workflow",
    },
    web_search: {
      declared: "live",
      effective: "disabled",
      disposition: "outside-workflow",
    },
  },
} as const;

export type ScopeConditions = Readonly<{
  obligations: ReadonlySet<LocalScopeObligation>;
  readme: boolean;
}>;

type SourcePath = (typeof localDistributionSources)[number];
type Excerpt = Readonly<{ from: string; through?: string }>;
export type PackageSection = Readonly<{
  path: SourcePath;
  section: string;
  excerpt?: readonly Excerpt[];
  condition?:
    | "entry-point-or-adapter"
    | "complete-flow"
    | "integration-or-flow"
    | "durability"
    | "readme";
}>;

const common: readonly PackageSection[] = [
  { path: "rules/collaboration.md", section: "working-mode" },
  { path: "rules/collaboration.md", section: "decisions-and-delivery" },
  {
    path: "rules/architecture.md",
    section: "application-and-component-architecture",
  },
];
const java: readonly PackageSection[] = [
  { path: "rules/architecture.md", section: "domain" },
  { path: "rules/clean-code.md", section: "state-and-side-effects" },
  { path: "rules/testing.md", section: "architecture-tests" },
  { path: "rules/testing.md", section: "domain-unit-tests" },
  {
    path: "rules/engineering.md",
    section: "clients-resources-and-dependencies",
  },
  { path: "rules/engineering.md", section: "logging-and-observability" },
  {
    path: "rules/testing-adapters.md",
    section: "adapter-integration-tests",
    condition: "entry-point-or-adapter",
  },
  {
    path: "rules/testing-adapters.md",
    section: "infrastructure-integration-tests",
    condition: "entry-point-or-adapter",
  },
  {
    path: "rules/testing-adapters.md",
    section: "interfaces-integration-tests",
    condition: "entry-point-or-adapter",
  },
  {
    path: "rules/testing-flows.md",
    section: "component-complete-business-flows",
    condition: "complete-flow",
  },
  {
    path: "rules/testing-setup.md",
    section: "integration-and-component-test-setup",
    condition: "integration-or-flow",
  },
  {
    path: "rules/system-architecture.md",
    section: "delivery-and-recovery",
    condition: "durability",
  },
  {
    path: "rules/documentation.md",
    section: "commands-examples-and-accuracy",
    condition: "readme",
  },
];
const review: readonly PackageSection[] = [
  {
    path: "clients/codex/agents/reviewer.toml",
    section: "developer_instructions",
    excerpt: [
      {
        from: "Keep findings independent",
        through: "Do not delegate further.",
      },
    ],
  },
  {
    path: "rules/review-scope.md",
    section: "review-scope-and-timing",
    excerpt: [
      { from: "# Review scope and timing" },
      { from: "A public contract changes", through: "migrates." },
      { from: "Plausible business interpretations", through: "outcomes." },
      { from: "Incorrect behavior, design", through: "duplicate effects." },
      {
        from: "A plan assigns dependent tasks",
        through: "across implementers.",
      },
    ],
  },
  {
    path: "rules/review.md",
    section: "independence-and-evidence",
    excerpt: [
      { from: "## Independence and evidence" },
      { from: "Trace consequences through dependencies" },
      { from: "Distinguish observed failures" },
    ],
  },
  { path: "rules/review.md", section: "findings-and-severity" },
  {
    path: "rules/review.md",
    section: "corrections-and-completion",
    excerpt: [
      { from: "## Corrections and completion" },
      { from: "The author checks each finding" },
    ],
  },
];
const assignment: readonly PackageSection[] = [
  {
    path: "clients/codex/agents/implementer.toml",
    section: "developer_instructions",
    excerpt: [
      {
        from: "Work within the supplied contract",
        through: "Do not delegate further.",
      },
    ],
  },
  {
    path: "skills/implement-change/SKILL.md",
    section: "validate-and-prepare-execution",
    excerpt: [
      { from: "## Validate and prepare execution" },
      {
        from: "Check project instructions",
        through: "against the agreement.",
      },
    ],
  },
  {
    path: "skills/implement-change/references/implement-one-assignment.md",
    section: "implement-one-assignment",
    excerpt: [
      { from: "# Implement one assignment" },
      { from: "As a delegated worker", through: "to the coordinator." },
      { from: "Add or update", through: "at the affected levels." },
      {
        from: "Implement the smallest complete behavior",
        through: "adapter assignments.",
      },
      {
        from: "Never weaken a scenario to make it pass.",
      },
    ],
  },
];
const byRole: Readonly<Record<Role, readonly PackageSection[]>> = {
  analyst: [
    { path: "rules/requirements.md", section: "intent-and-constraints" },
  ],
  planner: [
    {
      path: "clients/codex/agents/planner.toml",
      section: "developer_instructions",
      excerpt: [
        {
          from: "return the draft, evidence",
          through: "Do not edit files or delegate.",
        },
      ],
    },
    {
      path: "skills/deliver-task/SKILL.md",
      section: "plan-or-resume",
      excerpt: [
        { from: "## Plan or resume" },
        {
          from: "Present requirements",
          through: "options, tradeoffs and risks.",
        },
      ],
    },
    {
      path: "skills/define-task/SKILL.md",
      section: "order-tasks-within-each-agreed-stage",
    },
    {
      path: "skills/define-task/references/plan-one-service.md",
      section: "draft-one-service-refinement",
      excerpt: [{ from: "Return a draft", through: "other services to join." }],
    },
    {
      path: "skills/define-task/references/task-plan.md",
      section: "task-card",
    },
    { path: "rules/requirements.md", section: "clear-verifiable-descriptions" },
  ],
  planReviewer: [
    {
      path: "skills/define-task/references/task-plan.md",
      section: "task-card",
      excerpt: [
        { from: "## Task card" },
        {
          from: "| Field | What the next agent needs |",
          through: "have actually finished. |",
        },
      ],
    },
    {
      path: "skills/define-task/references/task-plan.md",
      section: "check-the-plan",
      excerpt: [
        { from: "## Check the plan" },
        {
          from: "Can each task pass its own acceptance checks",
          through: "only its declared prerequisites?",
        },
      ],
    },
    { path: "rules/requirements.md", section: "clear-verifiable-descriptions" },
    ...review,
  ],
  implementer: assignment,
  codeReviewer: [
    ...review,
    {
      path: "skills/implement-change/SKILL.md",
      section: "review-verify-and-commit",
      excerpt: [
        { from: "## Review, verify and commit" },
        { from: "Inspect every returned diff", through: "maintainability." },
        { from: "Resolve findings with the author", through: "corrections." },
      ],
    },
  ],
  corrector: assignment,
};

export function packageSections(role: Role) {
  return [...common, ...(role === "analyst" ? [] : java), ...byRole[role]];
}

export function includePackageSection(
  condition: PackageSection["condition"],
  scope: ScopeConditions,
) {
  switch (condition) {
    case undefined:
      return true;
    case "readme":
      return scope.readme;
    case "integration-or-flow":
      return (
        scope.obligations.has("entry-point-or-adapter") ||
        scope.obligations.has("complete-flow")
      );
    default:
      return scope.obligations.has(condition);
  }
}

export function projectCondition(
  condition: string,
  role: Role,
  scope: ScopeConditions,
) {
  const javaWork = role !== "analyst";
  switch (condition) {
    case "requirements, acceptance criteria or plans":
    case "requirements":
      return (
        role === "analyst" || role === "planner" || role === "planReviewer"
      );
    case "code (including scripts)":
    case "code":
      return javaWork;
    case "design or technical mechanisms":
    case "architecture":
      return true;
    case "service contracts, data ownership, consistency, delivery guarantees, recovery or cloud choices":
    case "durability":
      return javaWork && scope.obligations.has("durability");
    case "maintained documents":
    case "readme":
      return javaWork && scope.readme;
    case "git repository changes":
      return javaWork;
    case "before implementing decisions or handing off work, and for requested reviews":
    case "review":
      return javaWork;
    case "entry points or external integrations":
    case "entry-point-or-adapter":
      return javaWork && scope.obligations.has("entry-point-or-adapter");
    case "complete business flows or deployed checks":
    case "complete-flow":
      return javaWork && scope.obligations.has("complete-flow");
    default:
      refuse("unsupported-directive");
  }
}

export function packageExcerpt(
  text: string,
  excerpt: PackageSection["excerpt"],
) {
  if (!excerpt) return text;
  return excerpt
    .map(({ from, through }) => {
      const start = text.indexOf(from);
      if (start === -1 || text.indexOf(from, start + from.length) !== -1)
        refuse("unsupported-source-map");
      if (through === undefined) return text.slice(start).split(/\r?\n/, 1)[0]!;
      const end = text.indexOf(through, start);
      if (end === -1 || text.indexOf(through, end + through.length) !== -1)
        refuse("unsupported-source-map");
      return text.slice(start, end + through.length);
    })
    .join("\n\n");
}
