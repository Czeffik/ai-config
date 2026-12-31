import { z } from "zod";
import { containsCredential } from "./contract-values.js";

export const subjects = z.enum([
  "code",
  "domain",
  "design",
  "entry-point",
  "adapter",
  "complete-flow",
  "deployed",
  "system",
  "cloud",
  "documents",
  "diagrams",
  "decision-record",
]);
export type Subject = z.infer<typeof subjects>;
export const phases = {
  planning: [
    "planner",
    "Draft the root plan, acceptance checks, dependencies and unresolved decisions. Leave approval to the operator.",
  ],
  detailing: [
    "planner",
    "Refine only the supplied step and its verification. Preserve the plan's criteria, dependencies, declared subjects and exact paths.",
  ],
  "plan-review": [
    "planReviewer",
    "Independently assess the proposed plan, scope, feasibility and evidence needed for each criterion. Block incomplete subject declarations for the proposed paths. Report findings without editing.",
  ],
  implementing: [
    "implementer",
    "Make the bounded change and its tests against the plan. Preserve existing assertions.",
  ],
  correcting: [
    "corrector",
    "Address the supplied failure on the candidate. Keep earlier assertions and identify every check to repeat.",
  ],
  "code-review": [
    "codeReviewer",
    "Independently verify each scenario against the corrected change and check evidence, including coverage of the prior assertions. Report remaining findings without editing.",
  ],
  committing: [
    "runner",
    "Inspect the proposed paths, exact staged change, check and review evidence and commit message. Only the runner may perform Git operations.",
  ],
} as const;
export type GuidancePhase = keyof typeof phases;
const work: readonly GuidancePhase[] = [
  "planning",
  "detailing",
  "plan-review",
  "implementing",
  "correcting",
  "code-review",
];
const audiences = {
  all: [...work, "committing"],
  work,
  author: ["implementing", "correcting"],
  planAndAuthor: [
    "planning",
    "detailing",
    "plan-review",
    "implementing",
    "correcting",
  ],
  revision: ["planning", "correcting"],
  review: ["plan-review", "code-review"],
  plan: ["planning", "detailing", "plan-review"],
  planner: ["planning", "detailing"],
  commitPolicy: [
    "planning",
    "detailing",
    "plan-review",
    "code-review",
    "committing",
  ],
} satisfies Record<string, readonly GuidancePhase[]>;
type Audience = keyof typeof audiences | GuidancePhase;
type Condition = Subject | "integration" | "setup" | "boundaries" | "flow";

export function guidanceScope(subjects: readonly Subject[]) {
  const scope = new Set<Condition>(subjects);
  if (scope.has("cloud")) scope.add("system");
  if (scope.has("decision-record") || scope.has("diagrams"))
    scope.add("documents");
  if (scope.has("entry-point") || scope.has("adapter"))
    scope.add("integration");
  if (scope.has("complete-flow") || scope.has("deployed")) scope.add("flow");
  if (scope.has("integration") || scope.has("flow")) scope.add("setup");
  if (scope.has("domain") || scope.has("setup")) scope.add("code");
  if (scope.has("integration") || scope.has("system") || scope.has("diagrams"))
    scope.add("design");
  if (scope.has("design") || scope.has("code")) scope.add("boundaries");
  return scope as ReadonlySet<Condition>;
}

function applies(audience: Audience, phase: GuidancePhase): boolean {
  if (Object.hasOwn(phases, audience)) return audience === phase;
  const members: readonly GuidancePhase[] =
    audiences[audience as keyof typeof audiences];
  return members.includes(phase);
}

type Selection = readonly [
  source: string,
  audience: Audience,
  delivery: "inline" | "reference",
  condition?: Condition | undefined,
  imports?: "none" | "declared",
];

function block(
  source: string,
  audience: Audience,
  delivery: Selection[2],
  condition?: Condition,
  imports: "none" | "declared" = "none",
): Selection {
  return [source, audience, delivery, condition, imports];
}

function details(
  rule: string,
  condition: Condition,
  ...headings: string[]
): Selection[] {
  return headings.map((heading) => [
    "rules/" + rule + ".md#" + heading,
    "work",
    "reference",
    condition,
  ]);
}
const sections: readonly Selection[] = [
  ["rules/collaboration.md#working-mode", "all", "inline"],
  ["rules/collaboration.md#decisions-and-delivery", "all", "inline"],
  block("rules/collaboration.md#rules-for-the-task", "all", "inline"),
  block("skills/deliver-task/SKILL.md#plan-or-resume", "planner", "inline"),
  block(
    "skills/define-task/SKILL.md#choose-the-scope-and-depth",
    "planning",
    "inline",
  ),
  block(
    "skills/define-task/SKILL.md#resolve-decisions-that-affect-the-plan",
    "planning",
    "reference",
  ),
  block(
    "skills/define-task/references/plan-one-service.md#draft-one-service-refinement",
    "detailing",
    "inline",
  ),
  [
    "skills/define-task/SKILL.md#order-tasks-within-each-agreed-stage",
    "planning",
    "reference",
  ],
  ["skills/define-task/references/task-plan.md#task-card", "plan", "reference"],
  block(
    "skills/define-task/references/task-plan.md#check-the-plan",
    "plan-review",
    "inline",
  ),
  ["rules/requirements.md#intent-and-constraints", "plan", "reference"],
  ["rules/requirements.md#clear-verifiable-descriptions", "plan", "inline"],
  ["rules/requirements.md#readiness-for-implementation", "plan", "reference"],
  ["rules/requirements.md#shared-requirements", "planning", "reference"],
  block(
    "skills/implement-change/SKILL.md#validate-and-prepare-execution",
    "author",
    "inline",
  ),
  block(
    "skills/implement-change/references/implement-one-assignment.md#implement-one-assignment",
    "author",
    "inline",
  ),
  block(
    "skills/implement-change/SKILL.md#dispatch-ready-assignments",
    "planAndAuthor",
    "reference",
    "integration",
  ),
  block(
    "skills/implement-change/SKILL.md#review-verify-and-commit",
    "code-review",
    "inline",
  ),
  block(
    "rules/review-scope.md#review-scope-and-timing",
    "work",
    "reference",
    undefined,
    "declared",
  ),
  block(
    "rules/review.md#one-reviewer-applicable-criteria",
    "review",
    "reference",
    undefined,
    "declared",
  ),
  block("rules/review.md#independence-and-evidence", "review", "inline"),
  ["rules/review.md#findings-and-severity", "review", "inline"],
  block("rules/review.md#corrections-and-completion", "revision", "inline"),
  ["rules/commits.md#atomic-commits", "commitPolicy", "inline"],
  [
    "rules/architecture.md#application-and-component-architecture",
    "work",
    "inline",
    "boundaries",
  ],
  ["rules/architecture.md#shared-principles", "work", "reference", "design"],
  ["rules/architecture.md#domain", "work", "reference", "domain"],
  ["rules/architecture.md#command-to-event", "work", "reference", "domain"],
  ["rules/architecture.md#interfaces", "work", "reference", "entry-point"],
  ["rules/architecture.md#infrastructure", "work", "reference", "adapter"],
  ...details(
    "engineering",
    "design",
    "clients-resources-and-dependencies",
    "time-resilience-and-load",
    "logging-and-observability",
  ),
  ...details(
    "system-architecture",
    "system",
    "system-architecture",
    "delivery-and-recovery",
  ),
  ...details("system-architecture", "cloud", "aws"),
  ...details(
    "architecture-diagrams",
    "diagrams",
    "architecture-diagrams",
    "presentation-and-maintenance",
  ),
  ...details(
    "clean-code",
    "code",
    "readability",
    "responsibilities-and-boundaries",
    "state-and-side-effects",
    "abstractions-and-patterns",
  ),
  block("rules/testing.md#testing", "work", "inline", "code"),
  ...details("testing", "code", "scenario-structure", "architecture-tests"),
  ...details("testing", "domain", "domain-unit-tests"),
  ...details("testing-adapters", "integration", "adapter-integration-tests"),
  ...details("testing-adapters", "entry-point", "interfaces-integration-tests"),
  ...details("testing-adapters", "adapter", "infrastructure-integration-tests"),
  ...details(
    "testing-flows",
    "flow",
    "complete-flows-and-deployed-verification",
  ),
  ...details(
    "testing-flows",
    "complete-flow",
    "component-complete-business-flows",
  ),
  ...details(
    "testing-flows",
    "deployed",
    "reusing-component-tests-across-environments",
  ),
  ...details("testing-setup", "setup", "integration-and-component-test-setup"),
  ["rules/documentation.md#documentation", "work", "inline", "documents"],
  ...details(
    "documentation",
    "documents",
    "entry-points-and-organization",
    "purpose-and-design-context",
    "commands-examples-and-accuracy",
    "maintenance-and-decision-records",
  ),
  ...details(
    "decision-records",
    "decision-record",
    "architecture-decision-records",
  ),
];

export function guidancePhases(
  phase: GuidancePhase,
  completePlan?: boolean,
): GuidancePhase[] {
  if (completePlan && phase === "plan-review")
    return [phase, "planning", "detailing"];
  return completePlan && phase === "planning" ? [phase, "detailing"] : [phase];
}

export function selectSections(
  phase: GuidancePhase,
  scope: ReturnType<typeof guidanceScope>,
  completePlan?: boolean,
) {
  const stages = guidancePhases(phase, completePlan);
  return sections.map(([source, audience, delivery, condition]) => {
    if (!stages.some((stage) => applies(audience, stage)))
      return { source, reason: "outside phase: " + audience };
    if (condition && !scope.has(condition))
      return { source, reason: "outside scope: " + condition };
    const reviewReference =
      phase === "plan-review" && !applies(audience, phase);
    return {
      source,
      delivery: reviewReference ? ("reference" as const) : delivery,
      reason: condition ?? audience,
    };
  });
}

const blocks = new Map(
  sections.flatMap(([source, , , , imports]) =>
    imports ? [[source, imports] as const] : [],
  ),
);

export function blockImports(source: string) {
  return blocks.get(source);
}

export function mappedSource(source: string) {
  return sections.some(
    ([entry]) => entry === source || entry.startsWith(source + "#"),
  );
}

export class GuidanceError extends Error {
  constructor(
    readonly reason: string,
    readonly source?: string,
  ) {
    super(reason);
  }
}

export function projectCondition(
  condition: string,
  phase: GuidancePhase,
  scope: ReturnType<typeof guidanceScope>,
  files: readonly string[] = [],
) {
  const work = applies("work", phase);
  switch (condition) {
    case "with a full checkout":
      return false;
    case "local java experiment":
      // This feature condition comes from the launcher project's guide.
      // It refers to the experiment's modules, irrespective of file extension.
      return files.some((path) =>
        /^(?:documentation\/local-java-|ai-runner\/(?:src\/(?:domain|infrastructure\/config)\/local(?:[.-])|tests\/(?:integration\/cli|unit)\/local(?:[.-])))/.test(
          path,
        ),
      );
    case "dependency checks":
      return files.some((path) => path.startsWith("ai-runner/scripts/"));
    case "requirements, acceptance criteria or plans":
    case "requirements":
      return applies("plan", phase);
    case "code (including scripts)":
    case "code":
      return work && scope.has("code");
    case "design or technical mechanisms":
    case "architecture":
      return work && scope.has("design");
    case "service contracts, data ownership, consistency, delivery guarantees, recovery or cloud choices":
      return work && scope.has("system");
    case "maintained documents":
      return work && scope.has("documents");
    case "committing":
      // The title is drafted with the plan. Both reviewers need project
      // commit constraints to flag an unresolved mismatch before Git.
      return applies("commitPolicy", phase);
    case "git repository changes":
      return true;
    case "before implementing decisions or handing off work, and for requested reviews":
      return work;
    case "review":
      return applies("review", phase);
    case "entry points or external integrations":
    case "entry-point-or-adapter":
      return work && scope.has("integration");
    case "complete business flows or deployed checks":
      return work && (scope.has("complete-flow") || scope.has("deployed"));
    default:
      if (Object.hasOwn(phases, condition)) return phase === condition;
      if (subjects.options.some((s) => s === condition))
        return work && scope.has(condition as Subject);
      throw new GuidanceError("unknown-condition");
  }
}

export function relativeLink(from: string, target: string) {
  const [path, section] = target.split("#");
  const parts = from.split("/");
  if (path) {
    parts.pop();
    for (const segment of path.split("/")) {
      if (segment === ".") continue;
      if (!segment) throw new GuidanceError("invalid-link", from);
      if (segment === "..") {
        if (!parts.pop()) throw new GuidanceError("invalid-link", from);
      } else parts.push(segment);
    }
  }
  const source = parts.join("/");
  if (
    !target ||
    !/^(?:[a-zA-Z0-9._/-]*\.md)?(?:#[a-z0-9][a-z0-9_-]{0,127})?$/.test(
      target,
    ) ||
    containsCredential(target)
  )
    throw new GuidanceError("invalid-link", from);
  return section ? source + "#" + section : source;
}

export type GuidanceImport = Readonly<{ source: string; condition?: string }>;

export function projectDirectives(
  from: string,
  text: string | Iterable<string | GuidanceImport | { heading: string }>,
  active: (condition: string) => boolean = () => true,
) {
  const links: GuidanceImport[] = [];
  let fence: string | undefined;
  let sectionCondition: string | undefined;
  function enterSection(heading: string) {
    if (from === "ai-runner/AGENTS.md" && heading.startsWith("## "))
      sectionCondition =
        heading === "## Local Java experiment"
          ? "local java experiment"
          : undefined;
  }
  const lines = typeof text === "string" ? text.split(/\r?\n/) : text;
  for (const line of lines) {
    if (typeof line !== "string") {
      if ("heading" in line) enterSection(line.heading);
      else links.push(line);
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (
      marker &&
      (!fence || (marker[1]!.startsWith(fence) && !marker[2]!.trim()))
    ) {
      fence = fence ? undefined : marker[1];
      continue;
    }
    if (fence || /^(?: {4}| {0,3}\t)/.test(line)) continue;
    enterSection(line);
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)?.[1];
    const map = bullet && /^(.+?)\s+→\s*(.*)$/.exec(bullet);
    if (map && !/\]\([^)]*\)/.test(map[2]!))
      throw new GuidanceError("invalid-link", from);
    for (const sentence of (map ? map[2]! : (bullet ?? line)).split(
      /(?<=[.!?;])\s+/,
    )) {
      const directive =
        /^\s*(?:(?:With a full checkout|When independent review applies|For [^,]+),\s*)?(?:also |you must |must |please )?(?:read|follow|apply|use|check)\s+(?:the\s+)?(?:(?:applicable|root)\s+)?(?=\[)/i.exec(
          sentence,
        );
      if (!map && !directive) continue;
      const condition = map
        ? map[1]!.trim().toLowerCase()
        : /^With a full checkout,/i.test(sentence)
          ? "with a full checkout"
          : /^For changes to the Java experiment,/i.test(sentence)
            ? "local java experiment"
            : /^When independent review applies,/i.test(sentence)
              ? "review"
              : sectionCondition;
      const body = map ? sentence : sentence.slice(directive![0].length);
      let end = 0;
      for (const match of body.matchAll(/\[[^\]]+\]\(([^)]*)\)/g)) {
        const connector = body.slice(end, match.index);
        end = match.index + match[0].length;
        if (
          !map &&
          !/^\s*,?\s*(?:and\s+)?(?:(?:read|follow|apply|use|check)\s+)?(?:the\s+)?$/i.test(
            connector,
          )
        )
          break;
        const target = match[1]!;
        if (!map && !target.includes(".md") && !target.startsWith("#"))
          continue;
        const linkCondition =
          from === "ai-runner/AGENTS.md" && target === "scripts/AGENTS.md"
            ? "dependency checks"
            : condition;
        let source: string;
        try {
          source = relativeLink(from, target);
        } catch (error) {
          if (
            !(error instanceof GuidanceError) ||
            !linkCondition ||
            active(linkCondition)
          )
            throw error;
          // Never publish an unsafe target, even when its condition is inactive.
          source = from;
        }
        links.push({
          source,
          ...(linkCondition ? { condition: linkCondition } : {}),
        });
      }
    }
  }
  return links;
}
