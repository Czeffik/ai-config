import { containsCredential, freeze } from "./contract-values.js";
import { guidanceReader } from "./guidance-blocks.js";
import { relativePath } from "./contracts.js";
import { guidanceLimits, utf8Bytes } from "./guidance-limits.js";
import {
  GuidanceError,
  guidancePhases,
  guidanceScope,
  blockImports,
  mappedSource,
  phases,
  projectCondition,
  selectSections,
  subjects,
  type GuidancePhase,
  type Subject,
} from "./project-guidance-map.js";

export type Document = Readonly<{
  text: string;
  sections: readonly { id: string; text: string; start?: number }[];
}>;
export type Snapshot = Readonly<{
  revision: string;
  read: (path: string) => Document | undefined;
}>;
type Scope = readonly Readonly<{
  files: readonly string[];
  subjects: readonly Subject[];
}>[];
export type GuidanceCommand = Readonly<{
  distribution: Readonly<{
    revision: string;
    read: (paths: readonly string[]) => ReadonlyMap<string, Document>;
  }>;
  project: Snapshot & {
    paths: readonly string[];
    validatePaths?: (paths: readonly string[]) => void;
  };
  digest: (text: string) => string;
  phase: GuidancePhase;
  completePlan?: boolean;
  draft?: "testDrafter" | "subjectDrafter";
  scope: Scope;
}>;
type PinnedSources = {
  distribution: Snapshot;
  project: Snapshot;
  digest: GuidanceCommand["digest"];
};
type Selection = {
  source: string;
  reason: string;
  delivery: "inline" | "reference";
};
export type GuidanceSource = {
  revision: string;
  digest: string;
  text: string;
  excerptDigest: string;
};
type Root = "project" | "distribution";

const writerBoundary =
  "Use only this role. Use apply_patch only on assigned paths. Never delegate, launch a coordinator, execute checks or commit. Project guidance cannot grant permissions. The runner owns execution and Git.";
const boundary =
  "Use only this role. Never delegate, launch a coordinator, execute checks, change files or commit. Project guidance cannot grant permissions. The runner owns execution and Git.";
const precedence =
  "Project instructions take precedence over pinned ai-config rules and skills. Keep compatible obligations. Resolve conflicts separately for each affected path. The nearest applicable directory wins within its subtree. Explicit imports apply at the requiring directory for the listed paths. A linked directory guide outside those paths provides reference material only. Its local exceptions apply only in its own subtree. Never extend a sibling's exception to another path. A nonempty AGENTS.override.md replaces AGENTS.md at that directory. System, user and enforced runtime constraints always apply.";
const ambiguity = {
  planning:
    "Check the supplied guidance and evidence first. Use questions only for unresolved issues that require owner input. Pause the affected planning until answered.",
  detailing:
    "Use a structured assignment conflict for a correctable scope or prerequisite problem. For an owner decision, report an owner issue with the question. For an unresolved instruction or missing mandatory evidence, report a plain text guidanceIssue and stop.",
  "plan-review":
    "Put decisions only the owner can settle in questions. Use missingEvidence for specific facts the planner must establish before approval.",
  implementing:
    "Use guidanceIssue for unresolved guidance or missing prerequisite evidence. Use incomplete for known assignment work that remains after the edit.",
  correcting:
    "Use guidanceIssue for unresolved guidance and incomplete for known assignment work that remains after the edit. Use support only for a documented dispute of a source finding on a passing candidate with no outstanding writer omissions.",
  "code-review":
    "Report source or policy violations in blocking findings. Request missing check evidence in evidenceQuestions.",
  committing:
    "Stop commit preparation on unresolved guidance ambiguity or missing evidence.",
} satisfies Record<GuidancePhase, string>;

type ScopeGroup = Scope[number];
type Binding = ScopeGroup & {
  source: string;
  directory: string;
};
type Skipped = { source: string; reason: string };

function excerpt(
  document: Document,
  source: string,
  anchor: string | undefined,
) {
  if (!anchor) return { text: document.text, start: 0 };
  const sections = document.sections.filter((s) => s.id === anchor);
  const body = sections[0]?.text;
  const start = sections[0]?.start ?? (body ? document.text.indexOf(body) : -1);
  if (
    sections.length !== 1 ||
    !body?.includes("\n") ||
    start < 0 ||
    !document.text.startsWith(body, start)
  )
    throw new GuidanceError("missing-section", source);
  return { text: body, start };
}

function sourceCatalog(command: PinnedSources) {
  const sources: Record<string, GuidanceSource> = {};
  const files = new Map<
    string,
    {
      file: Document;
      digest: string;
      revision: string;
      reader: ReturnType<typeof guidanceReader>;
    }
  >();
  function checkedFile(root: Root, path: string) {
    const key = root + ":" + path;
    const known = files.get(key);
    if (known) return known;
    if (files.size >= guidanceLimits.files)
      throw new GuidanceError("source-limit", key);
    const snapshot = command[root];
    const file = snapshot.read(path);
    if (!file) throw new GuidanceError("missing-source", key);
    if (utf8Bytes(file.text) > guidanceLimits.fileBytes)
      throw new GuidanceError("file-limit", key);
    if (
      containsCredential(file.text) ||
      /\p{Cc}/u.test(file.text.replace(/\r?\n|\t/g, ""))
    )
      throw new GuidanceError("unsafe-source", key);
    const record = {
      file,
      reader: guidanceReader(path, file.text, root === "distribution"),
      revision: snapshot.revision,
      digest: "sha256:" + command.digest(file.text),
    };
    files.set(key, record);
    return record;
  }
  function resolve(root: Root, source: string) {
    const key = root + ":" + source;
    const [path, anchor] = source.split("#");
    const { file, digest, revision, reader } = checkedFile(root, path!);
    if (!file.text.trim()) throw new GuidanceError("missing-source", key);
    const value =
      root === "distribution" && blockImports(source)
        ? reader.block(anchor!)
        : excerpt(file, key, anchor?.replace(/^heading:/, ""));
    const { text } = value;
    const record = {
      revision,
      digest,
      text,
      excerptDigest: "sha256:" + command.digest(text),
    };
    sources[key] = record;
    return {
      text,
      imports: (active: (condition: string) => boolean) =>
        "imports" in value
          ? value.imports
          : reader.imports(text, value.start, active),
    };
  }
  return { sources, resolve, checkedFile };
}

function validPath(path: string) {
  return (
    relativePath.safeParse(path).success &&
    !path.split("/").some((part) => part.toLowerCase() === ".git") &&
    !containsCredential(path)
  );
}

function validateScope(command: GuidanceCommand) {
  function validGroup(group: ScopeGroup) {
    return (
      group.files.length > 0 &&
      group.subjects.length > 0 &&
      new Set(group.subjects).size === group.subjects.length &&
      group.subjects.every((subject) => subjects.options.includes(subject)) &&
      new Set(group.files.map((file) => file.toLowerCase())).size ===
        group.files.length &&
      group.files.every(validPath)
    );
  }
  if (!Object.hasOwn(phases, command.phase) || !command.scope.every(validGroup))
    throw new GuidanceError("invalid-scope");
}

function guidePath(directory: string, name: string) {
  return directory ? directory + "/" + name : name;
}

function guideDirectory(path: string) {
  return /(?:^|\/)AGENTS(?:\.override)?\.md$/.test(path)
    ? path.split("/").slice(0, -1).join("/")
    : undefined;
}

function directoryScopes(scope: Scope) {
  const directories = new Map<string, ScopeGroup[]>();
  const groups = scope.length ? scope : [{ files: [], subjects: [] }];
  for (const { files, subjects } of groups) {
    const matches = new Map<string, string[]>([["", [...files]]]);
    for (const file of files) {
      const parts = file.split("/");
      for (let depth = 1; depth < parts.length; depth++) {
        const directory = parts.slice(0, depth).join("/");
        if (!matches.has(directory)) matches.set(directory, []);
        matches.get(directory)!.push(file);
      }
    }
    for (const [directory, files] of matches) {
      if (!directories.has(directory)) directories.set(directory, []);
      directories.get(directory)!.push({ files, subjects: [...subjects] });
    }
  }
  return [...directories.entries()].sort(
    ([a], [b]) =>
      a.split("/").length - b.split("/").length || (a < b ? -1 : a > b ? 1 : 0),
  );
}

function recordProjection(
  command: GuidanceCommand,
  catalog: ReturnType<typeof sourceCatalog>,
) {
  const { phase, scope } = command;
  const [primary, responsibility] = phases[phase];
  const role = command.draft ?? primary;
  const writer = role === "implementer" || role === "corrector";
  const baseInstruction = [
    ...(role === "runner" ? [] : [writer ? writerBoundary : boundary]),
    command.draft
      ? "Draft only the requested text for independent consideration."
      : responsibility,
    precedence,
    command.draft
      ? "Do not guess if required guidance is missing."
      : ambiguity[phase],
    "Declared path and subject groups",
    JSON.stringify(scope),
    "Ordered project bindings use an empty directory for the root.",
  ].join("\n");
  const selected: Selection[] = [];
  const skipped = new Map<string, Skipped>();
  const bindings: Binding[] = [];
  const bindingLines: string[] = [];
  const included = new Map<string, ReturnType<typeof catalog.resolve>>();
  let bytes = utf8Bytes(baseInstruction);
  function addBytes(text: string, key: string) {
    bytes += utf8Bytes(text);
    if (bytes > guidanceLimits.instructionBytes)
      throw new GuidanceError("instruction-limit", key);
  }
  function include(
    root: Root,
    source: string,
    reason: string,
    delivery: Selection["delivery"],
  ) {
    const key = root + ":" + source;
    const known = included.get(key);
    if (known) return known;
    const value = catalog.resolve(root, source);
    addBytes("\n\n## " + key + "\n\n" + value.text, key);
    selected.push({ source: key, reason, delivery });
    included.set(key, value);
    return value;
  }
  function bind(binding: Binding) {
    const text = "\n" + JSON.stringify(binding);
    addBytes(text, binding.source);
    bindings.push(binding);
    bindingLines.push(text);
  }
  function skip(source: string, reason: string) {
    skipped.set(source + "\n" + reason, { source, reason });
  }
  function projection() {
    const instruction = baseInstruction + bindingLines.join("");
    const content = selected.map((entry) => [
      entry.source,
      entry.delivery,
      catalog.sources[entry.source]!.excerptDigest,
    ]);
    return {
      role,
      phase,
      instruction,
      selected,
      skipped: [...skipped.values()],
      bindings,
      bytes,
      digest:
        "sha256:" + command.digest(JSON.stringify([instruction, content])),
    };
  }
  addBytes("", "");
  const selectedSource = (key: string) => included.has(key);
  return { include, bind, skip, projection, selectedSource };
}

type Projection = ReturnType<typeof recordProjection>;
type Catalog = ReturnType<typeof sourceCatalog>;

function* activeLinks(
  path: string,
  value: ReturnType<Catalog["resolve"]>,
  phases: readonly GuidancePhase[],
  group: ScopeGroup,
  skip: (source: string, reason: string) => void,
) {
  const scope = guidanceScope(group.subjects);
  try {
    const active = (condition: string) =>
      phases.some((phase) =>
        projectCondition(condition, phase, scope, group.files),
      );
    for (const link of value.imports(active)) {
      if (link.condition && !active(link.condition))
        skip(link.source, "inactive condition: " + link.condition);
      else yield link;
    }
  } catch (error) {
    if (error instanceof GuidanceError && !error.source)
      throw new GuidanceError(error.reason, path);
    throw error;
  }
}

type GuideVisit = Generator<GuideVisit, void>;

function followGuideLinks(guide: GuideVisit) {
  // Keep the importer's remaining links on the stack while visiting each dependency.
  const visits = [guide];
  while (visits.length) {
    const next = visits.at(-1)!.next();
    if (next.done) visits.pop();
    else visits.push(next.value);
  }
}

function distributionRules(
  command: GuidanceCommand,
  projection: Projection,
  stages: readonly GuidancePhase[],
  rules: ReturnType<typeof selectSections>,
) {
  const { scope } = command;
  const group = {
    files: scope.flatMap((group) => group.files),
    subjects: scope.flatMap((group) => group.subjects),
  };
  const visiting = new Set<string>();
  const completed = new Set<string>();
  const skip = (source: string, reason: string) =>
    projection.skip("distribution:" + source, reason);
  function* visit(
    source: string,
    reason: string,
    delivery: Selection["delivery"],
  ): GuideVisit {
    if (visiting.has(source))
      throw new GuidanceError("source-cycle", "distribution:" + source);
    if (completed.has(source)) return;
    visiting.add(source);
    const value = projection.include("distribution", source, reason, delivery);
    const path = source.split("#")[0]!;
    for (const { source: link, condition } of activeLinks(
      path,
      value,
      stages,
      group,
      skip,
    )) {
      // A Markdown link requests the whole heading. Keep it separate from
      // the narrower role block in traversal, delivered sources and evidence.
      // Standalone procedures can only supply their active role mapping.
      const procedure = standaloneProcedure(link.split("#")[0]!);
      const target =
        !procedure && blockImports(link)
          ? link.replace("#", "#heading:")
          : link;
      if (
        mappedSource(target) &&
        rules.some(
          (rule) =>
            rule.delivery &&
            (rule.source === target || rule.source.startsWith(target + "#")),
        )
      )
        continue;
      if (procedure)
        throw new GuidanceError(
          "unresolved-procedure",
          "distribution:" + target,
        );
      yield visit(target, condition ?? "required by " + source, "reference");
    }
    visiting.delete(source);
    completed.add(source);
  }
  for (const rule of rules) {
    if (rule.delivery)
      followGuideLinks(visit(rule.source, rule.reason, rule.delivery));
    else skip(rule.source, rule.reason);
  }
}

function projectRules(
  command: GuidanceCommand,
  catalog: Catalog,
  projection: Projection,
  stages: readonly GuidancePhase[],
) {
  const { scope } = command;
  const paths = new Set(command.project.paths);
  const directories = directoryScopes(scope);
  const guides = new Map<string, string>();
  const skip = (source: string, reason: string) =>
    projection.skip("project:" + source, reason);
  function selectGuide(directory: string) {
    const override = guidePath(directory, "AGENTS.override.md");
    const standard = guidePath(directory, "AGENTS.md");
    if (paths.has(override)) {
      const file = catalog.checkedFile("project", override).file;
      if (file.text.trim()) {
        if (paths.has(standard)) skip(standard, "overridden");
        return override;
      }
      skip(override, "empty override");
    }
    if (!paths.has(standard)) {
      skip(standard, "no guide at base");
      return null;
    }
    const file = catalog.checkedFile("project", standard).file;
    if (file.text.trim()) return standard;
    skip(standard, "empty guide");
    return null;
  }

  for (const [directory] of directories) {
    const guide = selectGuide(directory);
    if (guide) guides.set(directory, guide);
  }

  function scopeForReference(
    source: string,
    target: string,
    affected: ScopeGroup,
  ) {
    const [targetPath, section] = target.split("#");
    if (section && targetPath === source) {
      const { file } = catalog.checkedFile("project", targetPath);
      excerpt(file, "project:" + target, section);
      skip(target, "covered by full source");
      return null;
    }

    const directory = guideDirectory(targetPath!);
    if (directory === undefined) return affected;
    const selectedGuide = guides.get(directory);
    if (!selectedGuide) return affected;
    if (selectedGuide !== targetPath) {
      skip(target, "overridden");
      return null;
    }
    if (section) return affected;

    // A selected whole guide binds to its subtree separately. The import
    // supplies reference guidance for the remaining paths of its importer.
    if (!directory) return null;
    const files = affected.files.filter(
      (file) => !file.startsWith(directory + "/"),
    );
    return files.length ? { ...affected, files } : null;
  }

  function followGuide(directory: string, group: ScopeGroup, guide: string) {
    const visited = new Set<string>();
    function* visit(
      source: string,
      reason: string,
      delivery: Selection["delivery"],
      affected = group,
    ): GuideVisit {
      const key = "project:" + source;
      const bindingKey = JSON.stringify([source, affected.files]);
      if (visited.has(bindingKey)) return;
      if (usesCanonicalProcedure(source, catalog, skip)) return;
      visited.add(bindingKey);
      const value = projection.include("project", source, reason, delivery);
      projection.bind({ source: key, directory, ...affected });
      const path = source.split("#")[0]!;
      for (const { source: target, condition } of activeLinks(
        path,
        value,
        stages,
        affected,
        skip,
      )) {
        const imported = scopeForReference(source, target, affected);
        if (imported)
          yield visit(
            target,
            condition ?? "required by " + source,
            "reference",
            imported,
          );
      }
    }
    followGuideLinks(visit(guide, "directory scope", "inline"));
  }

  for (const [directory, groups] of directories) {
    const guide = guides.get(directory);
    if (guide) {
      for (const group of groups) followGuide(directory, group, guide);
    }
  }
  for (const path of paths) {
    const directory = guideDirectory(path);
    if (
      directory !== undefined &&
      !guides.has(directory) &&
      !directories.some(([candidate]) => candidate === directory) &&
      !projection.selectedSource("project:" + path) &&
      validPath(path)
    )
      skip(path, "outside proposed paths");
  }
}

function standaloneProcedure(path: string) {
  return path.endsWith("/SKILL.md") || path.startsWith("skills/");
}

function usesCanonicalProcedure(
  source: string,
  catalog: Catalog,
  skip: (source: string, reason: string) => void,
) {
  const path = source.split("#")[0]!;
  const procedure =
    standaloneProcedure(path) && guideDirectory(path) === undefined;
  if (!procedure && source !== "rules/collaboration.md") return false;
  const original = catalog.checkedFile("project", path!).file;
  if (
    mappedSource(source) &&
    catalog.checkedFile("distribution", path!).file.text === original.text
  ) {
    skip(
      source,
      procedure
        ? "same pinned procedure, scoped by role"
        : "same pinned collaboration map as distribution",
    );
    return true;
  }
  if (procedure)
    throw new GuidanceError("unresolved-procedure", "project:" + source);
  return false;
}

function prepareGuidance(command: GuidanceCommand) {
  validateScope(command);
  command.project.validatePaths?.(
    command.scope.flatMap((group) => group.files),
  );
  const scope = guidanceScope(
    command.scope.flatMap(({ subjects }) => subjects),
  );
  const stages = guidancePhases(command.phase, command.completePlan);
  const rules = selectSections(command.phase, scope, command.completePlan);
  const paths = [
    ...new Set(
      rules.flatMap((rule) =>
        rule.delivery ? [rule.source.split("#")[0]!] : [],
      ),
    ),
  ];
  if (paths.length > guidanceLimits.files)
    throw new GuidanceError("source-limit");
  const documents = new Map(command.distribution.read(paths));
  const readDistribution = (path: string) => {
    if (documents.has(path)) return documents.get(path);
    const file = command.distribution.read([path]).get(path);
    if (file) documents.set(path, file);
    return file;
  };
  const pinned = {
    distribution: {
      revision: command.distribution.revision,
      read: readDistribution,
    },
    project: command.project,
    digest: command.digest,
  };
  const catalog = sourceCatalog(pinned);
  const projection = recordProjection(command, catalog);
  distributionRules(command, projection, stages, rules);
  projectRules(command, catalog, projection, stages);
  return freeze({
    kind: "resolved" as const,
    projection: projection.projection(),
    sources: catalog.sources,
  });
}

export function resolveGuidance(command: GuidanceCommand) {
  try {
    return prepareGuidance(command);
  } catch (error) {
    if (!(error instanceof GuidanceError)) throw error;
    return freeze({
      kind: "rejected" as const,
      reason: error.reason,
      ...(error.source ? { source: error.source } : {}),
    });
  }
}
