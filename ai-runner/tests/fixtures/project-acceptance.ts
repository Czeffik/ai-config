// Literal acceptance data from the Orders brief and canonical sources at base.
// Derive expected sources and fragments from the brief and standalone text.
const paths = ["src/orders.ts", "test/orders.test.ts"] as const;
const subjects = ["code", "domain", "design"] as const;

function inline(source: string, fragment: string) {
  return {
    source: `distribution:${source}`,
    delivery: "inline",
    fragment,
  } as const;
}

function reference(source: string, fragment: string) {
  return {
    source: `distribution:${source}`,
    delivery: "reference",
    fragment,
  } as const;
}

const common = [
  inline(
    "rules/collaboration.md#working-mode",
    "A clear request settles goal and scope.",
  ),
  inline(
    "rules/collaboration.md#decisions-and-delivery",
    "Agreed requirements govern business behavior.",
  ),
  inline(
    "rules/collaboration.md#rules-for-the-task",
    "Other links are references.",
  ),
];
const reviewScope = reference(
  "rules/review-scope.md#review-scope-and-timing",
  "Assess each artifact separately.",
);
const planningRequirements = [
  reference(
    "rules/requirements.md#intent-and-constraints",
    "Separate outcomes and behavior from technical constraints and implementation.",
  ),
  inline(
    "rules/requirements.md#clear-verifiable-descriptions",
    "State observable behavior, conditions, boundaries, limits, failures and checkable acceptance criteria.",
  ),
  reference(
    "rules/requirements.md#readiness-for-implementation",
    "Leave routine choices within the plan to implementers.",
  ),
  reference(
    "skills/define-task/references/task-plan.md#task-card",
    "Give each card a descriptive action title and one independently checkable change.",
  ),
];
const deliveryPlanning = inline(
  "skills/deliver-task/SKILL.md#plan-or-resume",
  "Ask for decisions and wait before advancing dependent work.",
);
const rootPlanning = [
  inline(
    "skills/define-task/SKILL.md#choose-the-scope-and-depth",
    "Establish the outcome, exclusions, constraints, affected systems and stage to plan.",
  ),
  reference(
    "skills/define-task/SKILL.md#resolve-decisions-that-affect-the-plan",
    "Keep proposals and open questions separate.",
  ),
  reference(
    "skills/define-task/SKILL.md#order-tasks-within-each-agreed-stage",
    "Turn its outcome into cards with one independently checkable change each.",
  ),
  reference(
    "rules/requirements.md#shared-requirements",
    "Recording a proposal grants no approval.",
  ),
];
const ordersWork = [
  inline(
    "rules/architecture.md#application-and-component-architecture",
    "**Domain** makes decisions. **Infrastructure** performs external operations.",
  ),
  reference(
    "rules/architecture.md#shared-principles",
    "Explain boundary and communication tradeoffs against actual constraints.",
  ),
  reference(
    "rules/architecture.md#domain",
    "Apply the same rules to every entry path.",
  ),
  reference(
    "rules/architecture.md#command-to-event",
    "Every business operation, including a read, takes one command and returns exactly one outcome event.",
  ),
  reference(
    "rules/engineering.md#clients-resources-and-dependencies",
    "Scope singletons to one application or process lifetime within a distributed deployment.",
  ),
  reference(
    "rules/engineering.md#time-resilience-and-load",
    "Base retries and recovery on agreed conditions for safe repetition.",
  ),
  reference(
    "rules/engineering.md#logging-and-observability",
    "Keep technical logging and telemetry dependencies outside the domain.",
  ),
  reference(
    "rules/clean-code.md#readability",
    "Make normal, alternative and failure paths explicit.",
  ),
  reference(
    "rules/clean-code.md#responsibilities-and-boundaries",
    "Encapsulate invariants.",
  ),
  reference(
    "rules/clean-code.md#state-and-side-effects",
    "Never disguise writes, remote calls or transitions as lookups or calculations.",
  ),
  reference(
    "rules/clean-code.md#abstractions-and-patterns",
    "Keep simpler code when complexity buys no required benefit.",
  ),
  inline(
    "rules/testing.md#testing",
    "Cover all agreed business rules, scenarios, relevant input classes and boundaries.",
  ),
  reference(
    "rules/testing.md#scenario-structure",
    "Keep scenario-specific values and expected outcomes explicit in each test.",
  ),
  reference(
    "rules/testing.md#architecture-tests",
    "Check adapter placement and reject dependency cycles.",
  ),
  reference(
    "rules/testing.md#domain-unit-tests",
    "Cover successes, reads, rejections, validation boundaries, authorization and valid or prohibited transitions.",
  ),
];
const author = [
  inline(
    "skills/implement-change/SKILL.md#validate-and-prepare-execution",
    "Reuse the scope, exclusions, contracts, scenarios, task order, ownership, approvals and completed reviews.",
  ),
  inline(
    "skills/implement-change/references/implement-one-assignment.md#implement-one-assignment",
    "Never weaken a scenario to make it pass.",
  ),
];
const independentReview = [
  reference(
    "rules/review.md#one-reviewer-applicable-criteria",
    "Trace behavior and acceptance to authoritative sources.",
  ),
  inline(
    "rules/review.md#independence-and-evidence",
    "Reviewers never edit the artifact. The author owns corrections.",
  ),
  inline(
    "rules/review.md#findings-and-severity",
    "Give location or behavior, trigger, consequence, evidence and governing requirement or rule.",
  ),
];
const correction = inline(
  "rules/review.md#corrections-and-completion",
  "The author checks each finding against evidence and agreement, fixes valid issues in scope and records evidence for rejections.",
);
const detail = inline(
  "skills/define-task/references/plan-one-service.md#draft-one-service-refinement",
  "Keep agreed boundaries, dependencies and existing execution evidence intact.",
);
const planCheck = inline(
  "skills/define-task/references/task-plan.md#check-the-plan",
  "Can each task pass its own acceptance checks using only its declared prerequisites?",
);
const codeCheck = inline(
  "skills/implement-change/SKILL.md#review-verify-and-commit",
  "Inspect every returned diff against the scenarios, boundaries, readability and maintainability.",
);
const commit = inline(
  "rules/commits.md#atomic-commits",
  "Check the staged diff before committing. Include only changes for that purpose.",
);
const outsideOrders = [
  "distribution:rules/architecture.md#infrastructure",
  "distribution:rules/testing-adapters.md#adapter-integration-tests",
  "distribution:rules/testing-flows.md#component-complete-business-flows",
  "distribution:rules/system-architecture.md#aws",
  "distribution:rules/documentation.md#documentation",
  "distribution:skills/implement-change/SKILL.md#dispatch-ready-assignments",
];
const authorKeys = author.map((expected) => expected.source);
const reviewerKeys = independentReview.map((expected) => expected.source);
const rootKeys = rootPlanning.map((expected) => expected.source);
const model = { model: "gpt-6.2-sol", effort: "high" } as const;

export const ordersAcceptance = {
  base: "becaccdc48ca816cce10f866ff6950196095de16",
  paths,
  subjects,
  plan: {
    summary: "Let a clerk find an order by number.",
    criteria: [
      "Preserve every prior assertion in the Orders suite.",
      "With orders 17 and 23 stored, looking up 23 returns order 23.",
      "With only order 17 stored, looking up 23 returns no order.",
    ],
    questions: [],
    steps: [
      {
        id: "lookup",
        title:
          "Look up orders by number so clerks can retrieve a specific order",
        dependsOn: [],
        files: paths,
        approach:
          "Extend the in-memory lookup and keep existing order behavior.",
        tests:
          "Compare the prior assertions with the base. Independently verify each scenario with fresh state and a separate assertion for the expected result.",
      },
    ],
  },
  correction:
    "The missing-number check returned order 17. Correct the lookup, keep the assertion and repeat both scenarios and the original suite.",
  scenarios: {
    found: { stored: [17, 23], lookup: 23, expected: 23 },
    absent: { stored: [17], lookup: 23, expected: null },
  },
  policy: {
    requiredArgs: [
      "exec",
      "--ignore-user-config",
      "--ephemeral",
      "--skip-git-repo-check",
      "--json",
      "--output-schema",
      "-",
    ],
    configuration: [
      'default_permissions="runner-role"',
      'approval_policy="never"',
      'web_search="disabled"',
      'agents={"enabled"=false}',
      "mcp_servers={}",
      'shell_environment_policy={"inherit"="none","set"={"PATH"="/usr/bin:/bin"}}',
      "project_doc_max_bytes=0",
      "allow_login_shell=false",
    ],
    disabledFeatures: [
      "apps",
      "hooks",
      "config_tools",
      "request_permissions_tool",
      "system_proxy_fallback",
      "memories",
      "multi_agent",
      "multi_agent_v2",
      "plugins",
      "image_generation",
      "shell_snapshot",
      "skill_mcp_dependency_install",
      "shell_tool",
      "view_image",
      "goals",
      "code_mode",
      "code_mode_host",
      "browser_use",
      "daemon_auto_start",
      "daemon_updates",
      "statsig_gates",
      "incremental_tools",
      "incremental_exec_tools",
      "incremental_tools_legacy",
      "defer_async_user_messaging",
      "send_message_to_user_async",
      "default_mode_request_user_input",
    ],
    enabledFeatures: ["skip_host_skill_discovery"],
    forbiddenFlags: [
      "--sandbox",
      "--full-auto",
      "--dangerously-bypass-approvals-and-sandbox",
      "--profile",
    ],
    permissionProfile: "runner-role",
    filesystem: {
      ":root": "deny",
      ":minimal": "read",
      ":slash_tmp": "deny",
      ":tmpdir": "deny",
    },
    cwdAccess: "read",
    cwdTrust: "untrusted",
    networkEnabled: false,
    preview: {
      permission: "read-only except scoped implementer and corrector",
      isolation: "separate role snapshot",
      hostChecks: "disabled; trusted offline containers only",
      network: false,
      delegation: false,
      operatorApproval: "required",
      gitOwner: "runner",
    },
    promptExclusions: [
      "Act as planning coordinator.",
      "Give each small change to a fresh `implementer`.",
      "Before standalone execution resolve `skills.implement-change.roles`",
    ],
  },
  initialPlanning: {
    role: "planner",
    paths: [],
    subjects: [],
    choice: model,
    schemaRequired: ["summary", "criteria", "questions", "steps"],
    stepSchemaRequired: [
      "id",
      "title",
      "dependsOn",
      "files",
      "approach",
      "tests",
      "scope",
    ],
    sources: [
      ...common,
      commit,
      deliveryPlanning,
      ...rootPlanning,
      ...planningRequirements,
      reviewScope,
      correction,
    ],
    exclusions: [
      ...outsideOrders,
      ...authorKeys,
      ...reviewerKeys,
      detail.source,
      planCheck.source,
      codeCheck.source,
      ...ordersWork.map((expected) => expected.source),
    ],
  },
  phases: {
    planning: {
      role: "planner",
      paths,
      subjects,
      choice: model,
      schemaRequired: ["summary", "criteria", "questions", "steps"],
      stepSchemaRequired: [
        "id",
        "title",
        "dependsOn",
        "files",
        "approach",
        "tests",
        "scope",
      ],
      sources: [
        ...common,
        commit,
        deliveryPlanning,
        ...rootPlanning,
        ...planningRequirements,
        reviewScope,
        correction,
        ...ordersWork,
      ],
      exclusions: [
        ...outsideOrders,
        ...authorKeys,
        ...reviewerKeys,
        detail.source,
        planCheck.source,
        codeCheck.source,
      ],
    },
    detailing: {
      role: "detailPlanner",
      paths,
      subjects,
      choice: model,
      schemaRequired: ["approach", "tests", "guidanceIssue"],
      sources: [
        ...common,
        commit,
        deliveryPlanning,
        detail,
        ...planningRequirements,
        reviewScope,
        ...ordersWork,
      ],
      exclusions: [
        ...outsideOrders,
        ...authorKeys,
        ...reviewerKeys,
        ...rootKeys,
        planCheck.source,
        codeCheck.source,
      ],
    },
    "plan-review": {
      role: "planReviewer",
      paths,
      subjects,
      choice: model,
      schemaRequired: [
        "summary",
        "blocking",
        "risks",
        "questions",
        "missingEvidence",
        "advice",
      ],
      sources: [
        ...common,
        commit,
        planCheck,
        ...planningRequirements,
        reviewScope,
        ...independentReview,
        ...ordersWork,
      ],
      exclusions: [
        ...outsideOrders,
        ...authorKeys,
        ...rootKeys,
        deliveryPlanning.source,
        detail.source,
        codeCheck.source,
      ],
    },
    implementing: {
      role: "implementer",
      paths,
      subjects,
      choice: model,
      schemaRequired: ["guidanceIssue", "incomplete", "summary"],
      sources: [...common, reviewScope, ...author, ...ordersWork],
      exclusions: [
        ...outsideOrders,
        ...reviewerKeys,
        ...rootKeys,
        deliveryPlanning.source,
        detail.source,
        correction.source,
        planCheck.source,
        codeCheck.source,
        commit.source,
      ],
    },
    correcting: {
      role: "corrector",
      paths,
      subjects,
      choice: model,
      schemaRequired: ["guidanceIssue", "incomplete", "summary", "support"],
      sources: [...common, reviewScope, ...author, correction, ...ordersWork],
      exclusions: [
        ...outsideOrders,
        ...reviewerKeys,
        ...rootKeys,
        deliveryPlanning.source,
        detail.source,
        planCheck.source,
        codeCheck.source,
        commit.source,
      ],
    },
    "code-review": {
      role: "finalReviewer",
      paths,
      subjects,
      choice: model,
      schemaRequired: [
        "summary",
        "blocking",
        "risks",
        "evidenceQuestions",
        "subjectIssue",
      ],
      sources: [
        ...common,
        commit,
        reviewScope,
        ...independentReview,
        codeCheck,
        ...ordersWork,
      ],
      exclusions: [
        ...outsideOrders,
        ...authorKeys,
        ...rootKeys,
        deliveryPlanning.source,
        detail.source,
        planCheck.source,
      ],
    },
    committing: {
      role: "runner",
      paths,
      subjects,
      choice: null,
      schemaRequired: [],
      sources: [...common, commit],
      exclusions: [
        ...outsideOrders,
        ...authorKeys,
        ...reviewerKeys,
        ...rootKeys,
        deliveryPlanning.source,
        detail.source,
        planCheck.source,
        codeCheck.source,
        ...ordersWork.map((expected) => expected.source),
      ],
    },
  },
} as const;
