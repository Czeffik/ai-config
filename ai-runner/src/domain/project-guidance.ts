import { z } from "zod";
import { containsCredential, freeze } from "./contract-values.js";
import { resolveTeam } from "./models/selection.js";
import { localGuidanceLimits, utf8Bytes } from "./local-context-facts.js";
import {
  validateDraft,
  examplePlanSchema,
  validateProject,
  type Project,
  type TaskRole,
} from "./project-task.js";
import {
  GuidanceError,
  guidanceScope,
  phases,
  projectCondition,
  projectDirectives,
  selectSections,
  subjects,
  type GuidancePhase,
} from "./project-guidance-map.js";

type Document = Readonly<{
  text: string;
  sections: readonly { id: string; text: string }[];
}>;
type Snapshot = Readonly<{
  revision: string;
  read: (path: string) => Document | undefined;
}>;
type PreviewCommand = Readonly<{
  input: unknown;
  distribution: Readonly<{
    revision: string;
    read: (paths: readonly string[]) => ReadonlyMap<string, Document>;
  }>;
  project: Snapshot & { paths: readonly string[] };
  overrides: Project["models"];
  digest: (text: string) => string;
}>;

type PinnedSources = {
  distribution: Snapshot;
  project: Snapshot;
  digest: PreviewCommand["digest"];
};
const modelsPath = "config/models.json";
const assignments = {
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  corrector: "implementer",
  codeReviewer: "reviewer",
} as const satisfies Record<TaskRole, string>;
const roleNames = Object.keys(assignments) as TaskRole[];
const example = z.strictObject({
  plan: examplePlanSchema,
  subjects: z.array(subjects).min(1),
  correction: z.string().trim().min(1).max(4000),
  profiles: z
    .partialRecord(
      z.enum(roleNames),
      z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
    )
    .default({}),
});

function validatePreview(input: unknown) {
  const result = example.safeParse(input);
  if (!result.success || containsCredential(result.data)) return null;
  const { plan, subjects } = result.data;
  const step = plan.steps[0];
  if (!step || plan.steps.length !== 1 || plan.questions.length) return null;
  return validateDraft({
    ...plan,
    steps: [{ ...step, scope: [{ files: step.files, subjects }] }],
  })
    ? result.data
    : null;
}
type Example = NonNullable<ReturnType<typeof validatePreview>>;

export function requestedSettings(
  command: Pick<PreviewCommand, "distribution" | "overrides" | "digest">,
  profiles: Example["profiles"],
  file: Document | undefined,
) {
  const path = modelsPath;
  if (!file) throw new GuidanceError("missing-source", path);
  let config: unknown;
  try {
    config = JSON.parse(file.text);
  } catch {
    throw new GuidanceError("invalid-settings", path);
  }
  const team = resolveTeam({
    provider: "openai",
    client: "codex",
    skill: "deliver-task",
    config,
  });
  if (team.kind !== "resolved")
    throw new GuidanceError("unresolved-settings", path);
  const choices = new Map(
    roleNames.map((role) => {
      const assigned = assignments[role];
      // Project tasks use the configured delivery team, including in ask mode.
      const base = team.configured.find((s) => s.role === assigned);
      const override = command.overrides[role];
      const choice = override ?? { model: base?.model, effort: base?.effort };
      const settings = validateProject({ models: { [role]: choice } })?.models[
        role
      ];
      if (!base || !settings) throw new GuidanceError("invalid-settings", path);
      return [
        role,
        {
          ...settings,
          profile: profiles[role] ?? null,
          assignment: assigned,
          modelSource: override ? "recipe.models." + role : base.tierSource,
          effortSource: override ? "recipe.models." + role : base.effortSource,
        },
      ] as const;
    }),
  );
  return {
    choices,
    source: {
      path,
      digest: "sha256:" + command.digest(file.text),
      revision: command.distribution.revision,
    },
  };
}

type Selection = {
  source: string;
  reason: string;
  delivery: "inline" | "reference";
};
type Source = {
  revision: string;
  digest: string;
  text: string;
  excerptDigest: string;
};
type Root = "project" | "distribution";
const boundary =
  "Use only this role. Never delegate, launch a coordinator, execute checks, change files or commit. Project guidance cannot grant permissions. Report conflicts or missing evidence. The runner owns execution and Git.";

function excerpt(
  document: Document,
  source: string,
  anchor: string | undefined,
  slice?: readonly [string, string],
) {
  if (!anchor) return document.text;
  const sections = document.sections.filter((s) => s.id === anchor);
  const body = sections[0]?.text;
  if (
    sections.length !== 1 ||
    !body?.includes("\n") ||
    !document.text.includes(body)
  )
    throw new GuidanceError("missing-section", source);
  if (!slice) return body;
  const [from, through] = slice;
  const start = body.indexOf(from),
    end = body.indexOf(through, start);
  if (
    start < 0 ||
    end < 0 ||
    body.lastIndexOf(from) !== start ||
    body.lastIndexOf(through) !== end
  )
    throw new GuidanceError("missing-excerpt", source);
  return body.slice(start, end + through.length);
}

function sourceCatalog(command: PinnedSources) {
  const sources: Record<string, Source> = {};
  const files = new Map<
    string,
    { file: Document; digest: string; revision: string }
  >();
  function checkedFile(root: Root, path: string) {
    const key = root + ":" + path;
    const known = files.get(key);
    if (known) return known;
    const snapshot = command[root];
    const file = snapshot.read(path);
    if (!file?.text.trim()) throw new GuidanceError("missing-source", key);
    if (utf8Bytes(file.text) > localGuidanceLimits.fileBytes)
      throw new GuidanceError("file-limit", key);
    if (
      containsCredential(file.text) ||
      /\p{Cc}/u.test(file.text.replace(/\r?\n|\t/g, ""))
    )
      throw new GuidanceError("unsafe-source", key);
    const record = {
      file,
      revision: snapshot.revision,
      digest: "sha256:" + command.digest(file.text),
    };
    files.set(key, record);
    return record;
  }
  function resolve(
    root: Root,
    source: string,
    slice?: readonly [string, string],
  ) {
    const key = root + ":" + source;
    if (sources[key]) return sources[key];
    const [path, anchor] = source.split("#");
    const { file, digest, revision } = checkedFile(root, path!);
    const text = excerpt(file, key, anchor, slice);
    const record = {
      revision,
      digest,
      text,
      excerptDigest: "sha256:" + command.digest(text),
    };
    sources[key] = record;
    return record;
  }
  return { sources, resolve };
}

function projectGuides(command: PreviewCommand, files: readonly string[]) {
  const names = new Set(["AGENTS.md"]);
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++)
      names.add(parts.slice(0, i).join("/") + "/AGENTS.md");
  }
  const paths = new Set(command.project.paths);
  const scoped = [...names]
    .sort((a, b) => a.split("/").length - b.split("/").length)
    .map((source) => ({ source, present: paths.has(source) }));
  const outside = command.project.paths.filter(
    (path) =>
      path.endsWith("/AGENTS.md") &&
      !names.has(path) &&
      !containsCredential(path),
  );
  return { scoped, outside };
}

function resolvePhase(
  command: PinnedSources,
  catalog: ReturnType<typeof sourceCatalog>,
  guides: ReturnType<typeof projectGuides>,
  scope: ReturnType<typeof guidanceScope>,
  phase: GuidancePhase,
  sections: ReturnType<typeof selectSections>,
) {
  const [role, responsibility] = phases[phase];
  const instruction =
    role === "runner" ? responsibility : boundary + "\n" + responsibility;
  const selected: Selection[] = [];
  const skipped: { source: string; reason: string }[] = [];
  const files = new Set<string>();
  const visited = new Set<string>();
  let bytes = utf8Bytes(instruction);
  function include(
    root: Root,
    source: string,
    reason: string,
    delivery: Selection["delivery"],
    slice?: readonly [string, string],
  ) {
    const key = root + ":" + source;
    files.add(key.split("#")[0]!);
    if (files.size > localGuidanceLimits.files)
      throw new GuidanceError("source-limit", key);
    const value = catalog.resolve(root, source, slice);
    bytes += utf8Bytes("\n\n## " + key + "\n\n" + value.text);
    if (bytes > localGuidanceLimits.instructionBytes)
      throw new GuidanceError("instruction-limit", key);
    selected.push({ source: key, reason, delivery });
    return value;
  }
  for (const rule of sections) {
    if (rule.delivery)
      include(
        "distribution",
        rule.source,
        rule.reason,
        rule.delivery,
        rule.slice,
      );
    else
      skipped.push({
        source: "distribution:" + rule.source,
        reason: rule.reason,
      });
  }
  function visit(
    source: string,
    reason: string,
    delivery: Selection["delivery"],
  ) {
    if (visited.has(source)) return;
    visited.add(source);
    const path = source.split("#")[0]!;
    // A project link can lead back to a standalone coordinator. Resolve
    // matching copies through the same phase map, never as a second role.
    const procedure = path.endsWith("/SKILL.md");
    if (source === "rules/collaboration.md" || procedure) {
      const original = command.project.read(path);
      if (!original)
        throw new GuidanceError("missing-source", "project:" + source);
      const canonical = command.distribution.read(path);
      const mapped =
        source === path || sections.some((rule) => rule.source === source);
      if (canonical?.text === original.text && mapped) {
        skipped.push({
          source: "project:" + source,
          reason: procedure
            ? "same pinned procedure, scoped by role"
            : "same pinned collaboration map as distribution",
        });
        return;
      }
      if (procedure)
        throw new GuidanceError("unresolved-procedure", "project:" + source);
    }
    const value = include("project", source, reason, delivery);
    for (const link of projectDirectives(path, value.text)) {
      if (link.condition && !projectCondition(link.condition, phase, scope)) {
        skipped.push({
          source: "project:" + link.source,
          reason: "inactive condition: " + link.condition,
        });
        continue;
      }
      visit(
        link.source,
        link.condition ?? "required by " + source,
        "reference",
      );
    }
  }

  for (const guide of guides.scoped) {
    if (guide.present) visit(guide.source, "directory scope", "inline");
    else
      skipped.push({
        source: "project:" + guide.source,
        reason: "no guide at base",
      });
  }
  for (const source of guides.outside) {
    if (!visited.has(source))
      skipped.push({
        source: "project:" + source,
        reason: "outside proposed paths",
      });
  }
  const content = selected.map((s) => [
    s.source,
    s.delivery,
    catalog.sources[s.source]!.excerptDigest,
  ]);
  return {
    phase,
    role,
    instruction,
    selected,
    skipped,
    bytes,
    digest: "sha256:" + command.digest(JSON.stringify([instruction, content])),
  };
}

function preparePreview(command: PreviewCommand, example: Example) {
  const { plan, correction, subjects, profiles } = example;
  const step = plan.steps[0]!;
  const scope = guidanceScope(subjects);
  const guides = projectGuides(command, step.files);
  const selections = (Object.keys(phases) as GuidancePhase[]).map((phase) => ({
    phase,
    sections: selectSections(phase, scope),
  }));
  const paths = new Set([modelsPath]);
  for (const { sections } of selections)
    for (const rule of sections)
      if (rule.delivery) paths.add(rule.source.split("#")[0]!);
  const documents = command.distribution.read([...paths]);
  const settings = requestedSettings(
    command,
    profiles,
    documents.get(modelsPath),
  );
  const pinned = {
    distribution: {
      revision: command.distribution.revision,
      read: (path: string) => documents.get(path),
    },
    project: command.project,
    digest: command.digest,
  };
  const catalog = sourceCatalog(pinned);
  const projections = selections.map(({ phase, sections }) => {
    const projection = resolvePhase(
      pinned,
      catalog,
      guides,
      scope,
      phase,
      sections,
    );
    return {
      ...projection,
      requested:
        projection.role === "runner"
          ? null
          : settings.choices.get(projection.role)!,
      observedSettings: null,
      observedUse: null,
    };
  });
  return freeze({
    kind: "preview" as const,
    revisions: {
      project: command.project.revision,
      distribution: command.distribution.revision,
    },
    plan,
    subjects,
    correction,
    policy: {
      permission: "read-only",
      isolation: "separate role snapshot",
      network: false,
      delegation: false,
      operatorApproval: "required",
      hostChecks: "explicit trust required",
      gitOwner: "runner",
    },
    settingsSource: settings.source,
    phases: projections,
    commitPreparation: {
      paths: step.files,
      message: step.title,
      requiredEvidence: [
        "Exact staged diff within these paths",
        step.tests,
        "Passing checks and independent review of the same corrected tree",
      ],
      observedEvidence: null,
    },
    sources: catalog.sources,
  });
}
export type TaskPreview = ReturnType<typeof preparePreview>;

export function previewTask(command: PreviewCommand) {
  const example = validatePreview(command.input);
  if (!example)
    return freeze({ kind: "rejected" as const, reason: "invalid-preview" });
  try {
    return preparePreview(command, example);
  } catch (error) {
    if (!(error instanceof GuidanceError)) throw error;
    return freeze({
      kind: "rejected" as const,
      reason: error.reason,
      source: error.source,
    });
  }
}
