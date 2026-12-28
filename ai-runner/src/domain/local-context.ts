import {
  containsCredential,
  freeze,
  type DeepReadonly,
} from "./contract-values.js";
import {
  canonicalContext,
  contextDigest,
  LocalContextRefusal,
  localContextRoles,
  localContextVersions,
  localGuidanceLimits,
  refuse,
  utf8Bytes,
  type LocalContextCommand,
  type LocalContextRequestFacts,
  type LocalGuidanceDocument,
  type LocalProjectContext,
  type LocalSha256,
} from "./local-context-facts.js";
import {
  baselineGuidance,
  distributionGuidance,
  narrowedPaths,
  publishGuidanceSources,
  teamGuidance,
  validateProject,
  verifyDistribution,
} from "./local-context-guidance.js";
import { localProfileDecisions } from "./local-context-map.js";
import { localContextSettings } from "./local-context-settings.js";
import type { Request, Role } from "./local.js";

export {
  localContextRoles,
  localContextVersions,
  localGuidanceLimits,
} from "./local-context-facts.js";
export type {
  LocalContextCommand,
  LocalContextMode,
  LocalContextRejection,
  LocalContextRequestFacts,
  LocalGuidanceDirective,
  LocalGuidanceDocument,
  LocalProjectContext,
  LocalRequestedSettings,
  LocalScopeObligation,
  LocalSha256,
  LocalTeamSelection,
} from "./local-context-facts.js";
export { localDistributionSources } from "./local-context-map.js";

const policy = freeze({
  version: localContextVersions.policy,
  collaboration: "direct",
  provider: "openai",
  client: "codex",
  login: "chatgpt",
  sandbox: "read-only",
  approval: "never",
  web: "disabled",
  automaticProjectDocuments: 0,
  userConfig: "ignored",
  ephemeral: true,
  workingDirectory: "temporary",
  gitRepositoryCheck: "skipped",
  response: "existing-role-schema",
  disabledFeatures: [
    "shell_tool",
    "apps",
    "plugins",
    "multi_agent",
    "multi_agent_v2",
    "image_generation",
  ],
  commitsAvailable: false,
  owners: {
    runner: [
      "scope-and-schema-validation",
      "input-separation",
      "independent-review",
      "approved-edits",
      "java-check",
      "review-priorities",
      "test-and-integrity-evidence",
    ],
    operator: ["mode-and-team-selection", "edit-approval"],
  },
  excludedSettings: [
    "user-settings",
    "project-execution-settings",
    "session-history",
    "account-and-environment",
    "other-providers-and-specialists",
  ],
});

const strategies = { baseline: baselineGuidance, team: teamGuidance } as const;
const scopeByRole = {
  analyst: "all-permitted",
  planner: "all-permitted",
  planReviewer: "all-permitted",
  implementer: "assignment",
  codeReviewer: "candidate",
  corrector: "correction",
} as const satisfies Record<Role, string>;

function validateContextCommand(command: LocalContextCommand) {
  const {
    explicit,
    preference,
    expectedDigest,
    selection,
    recommendationScope,
    project,
    task,
    image,
    limits,
    maxTemplateBytes = {},
  } = command;
  if (
    (explicit !== undefined && !Object.hasOwn(strategies, explicit)) ||
    (preference !== undefined && !Object.hasOwn(strategies, preference)) ||
    (selection !== undefined &&
      selection !== "configured" &&
      selection !== "recommended") ||
    (recommendationScope !== undefined &&
      (selection === "configured" ||
        !recommendationScope.trim() ||
        utf8Bytes(recommendationScope) > 1024)) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(project.head) ||
    (expectedDigest !== undefined &&
      !/^sha256:[a-f0-9]{64}$/.test(expectedDigest)) ||
    !task.trim() ||
    !image.trim() ||
    utf8Bytes(image) > 512 ||
    Object.entries(limits).some(
      ([key, value]) =>
        !/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(key) ||
        !Number.isSafeInteger(value) ||
        value < 0,
    ) ||
    Object.entries(maxTemplateBytes).some(
      ([role, value]) =>
        !localContextRoles.some((known) => role === known) ||
        !Number.isSafeInteger(value) ||
        value < 0,
    )
  )
    refuse("invalid-context");
  if (containsCredential({ task, image, limits })) refuse("unsafe-context");
  return validateProject(project);
}

function prepare(command: LocalContextCommand, sha256: LocalSha256) {
  const layout = validateContextCommand(command);
  const {
    explicit,
    preference,
    project,
    expectedDigest,
    maxTemplateBytes = {},
  } = command;
  const mode = explicit ?? preference ?? "baseline";
  const selectionSource =
    explicit !== undefined
      ? "explicit"
      : preference !== undefined
        ? "preference"
        : "default";
  const models = localContextSettings(command);
  const inventory =
    mode === "team" ? distributionGuidance(command.distribution) : [];
  const allPaths = [...project.paths].sort();
  const guidance = localContextRoles.map((role) => {
    const templateBytes = maxTemplateBytes[role] ?? 0;
    if (templateBytes > localGuidanceLimits.instructionBytes)
      refuse("instruction-limit");
    return [
      role,
      strategies[mode](role, inventory, project, allPaths, templateBytes, true),
    ] as const;
  });

  // Hash only after the inputs to every role have passed validation, including
  // roles that the workflow may never reach after a declined plan.
  const mappedPackage =
    mode === "team" ? verifyDistribution(inventory, sha256) : null;
  const sourceMapDigest = mappedPackage?.digest ?? null;
  const modelsDigest = contextDigest(canonicalContext(command.models), sha256);
  const distributionDigest = contextDigest(
    canonicalContext({ sourceMapDigest, modelsDigest }),
    sha256,
  );
  const policyDigest = contextDigest(canonicalContext(policy), sha256);
  const rolePreviews = guidance.map(
    ([role, { prefix, sources, skipped, ...metadata }]) =>
      [
        role,
        {
          ...metadata,
          sources: publishGuidanceSources(sources, sha256),
          skipped: publishGuidanceSources(skipped, sha256),
          ...models.byRole[role],
          scope: scopeByRole[role],
          maxTemplateBytes: maxTemplateBytes[role] ?? 0,
          projectionDigest: contextDigest(prefix, sha256),
          actualModel: null,
          actualEffort: null,
        },
      ] as const,
  );
  const roles = Object.fromEntries(rolePreviews) as Record<
    Role,
    (typeof rolePreviews)[number][1]
  >;
  const release = {
    commitsAvailable: policy.commitsAvailable,
    required: project.taskRequirements?.commits === true,
    walletIntegrityRequirementAvailable:
      project.taskRequirements?.retainPreviousFileOnWriteFailure === true,
    walletIntegrityVerified: null,
  };
  const limits = {
    guidance: localGuidanceLimits,
    experiment: { ...command.limits },
  };
  const identity = {
    version: localContextVersions.manifest,
    sourceMapVersion: localContextVersions.sourceMap,
    templateVersion: localContextVersions.templates,
    mode,
    layout,
    distributionDigest,
    policyDigest,
    projectHead: project.head,
    modelSelection: models.modelSelection,
    roles,
    release,
    limits,
  };
  const variantDigest = contextDigest(
    canonicalContext({
      ...identity,
      task: command.task,
      image: command.image,
      paths: allPaths,
      obligations: [...(project.obligations ?? [])].sort((a, b) => {
        const x = `${a.path}:${a.kind}`,
          y = `${b.path}:${b.kind}`;
        return x < y ? -1 : x > y ? 1 : 0;
      }),
    }),
    sha256,
  );
  if (expectedDigest !== undefined && expectedDigest !== variantDigest)
    refuse("variant-mismatch");

  return freeze({
    kind: "prepared" as const,
    preview: {
      ...identity,
      selectionSource,
      variantDigest,
      policy,
      distributionSources: mappedPackage?.sources ?? [],
      coverage:
        mode === "team"
          ? ("project-and-package-guidance" as const)
          : ("original-workflow" as const),
      profiles: mode === "team" ? localProfileDecisions : null,
    },
    snapshot: structuredClone({
      inventory,
      project:
        mode === "team"
          ? project
          : { head: project.head, paths: project.paths },
      prefixes: Object.fromEntries(
        guidance.map(([role, { prefix }]) => [role, prefix]),
      ) as Record<Role, string>,
    }),
  });
}

export type PreparedLocalContext = ReturnType<typeof prepare>;
export type LocalContextPreview = PreparedLocalContext["preview"];

export function prepareLocalContext(
  command: LocalContextCommand,
  sha256: LocalSha256,
) {
  try {
    return prepare(command, sha256);
  } catch (error) {
    if (error instanceof LocalContextRefusal) return error.outcome;
    throw error;
  }
}

type RoleInput = Pick<Request, "role" | "taskId" | "schema" | "prompt">;

function applyProjection(
  { preview, snapshot }: PreparedLocalContext,
  request: RoleInput,
  facts: LocalContextRequestFacts,
  sha256: LocalSha256,
) {
  const role = request.role;
  if (!Object.hasOwn(preview.roles, role)) refuse("role-not-prepared");
  if (facts.observedHead !== preview.projectHead) refuse("stale-project");
  if (!Number.isSafeInteger(facts.attempt) || facts.attempt < 1)
    refuse("invalid-context");

  const full = preview.roles[role];
  const paths =
    facts.paths === undefined
      ? undefined
      : narrowedPaths(snapshot.project, facts.paths);
  if ((full.scope === "all-permitted") !== (paths === undefined))
    refuse("invalid-scope");
  const templateBytes = facts.templateBytes ?? full.maxTemplateBytes;
  if (!Number.isSafeInteger(templateBytes) || templateBytes < 0)
    refuse("invalid-context");
  if (templateBytes > localGuidanceLimits.instructionBytes)
    refuse("instruction-limit");
  if (full.maxTemplateBytes > 0 && templateBytes > full.maxTemplateBytes)
    refuse("instruction-limit");

  const narrowed =
    preview.mode === "team" && paths !== undefined
      ? teamGuidance(
          role,
          snapshot.inventory as readonly LocalGuidanceDocument[],
          snapshot.project as LocalProjectContext,
          paths,
          templateBytes,
        )
      : undefined;
  const prefix = narrowed?.prefix ?? snapshot.prefixes[role];
  const instructionBytes = narrowed?.instructionBytes ?? full.instructionBytes;
  if (instructionBytes + templateBytes > localGuidanceLimits.instructionBytes)
    refuse("instruction-limit");
  const projected = {
    role,
    taskId: request.taskId,
    schema: request.schema,
    prompt: prefix + request.prompt,
  };
  if (containsCredential(projected)) refuse("unsafe-request");

  return freeze({
    kind: "ready" as const,
    request: structuredClone(projected),
    attempt: facts.attempt,
    requested: full.requested,
    actualModel: null,
    actualEffort: null,
    policyDigest: preview.policyDigest,
    variantDigest: preview.variantDigest,
    projectionDigest: narrowed
      ? contextDigest(prefix, sha256)
      : full.projectionDigest,
    sources: narrowed
      ? publishGuidanceSources(narrowed.sources, sha256)
      : full.sources,
    requirements: narrowed?.requirements ?? full.requirements,
    instructionBytes,
    templateBytes,
    promptBytes: utf8Bytes(projected.prompt),
  });
}

export function prepareLocalContextRequest(
  prepared: PreparedLocalContext,
  request: RoleInput,
  facts: LocalContextRequestFacts,
  sha256: LocalSha256,
):
  | ReturnType<typeof applyProjection>
  | DeepReadonly<LocalContextRefusal["outcome"]> {
  try {
    return applyProjection(prepared, request, facts, sha256);
  } catch (error) {
    if (error instanceof LocalContextRefusal) return error.outcome;
    throw error;
  }
}
