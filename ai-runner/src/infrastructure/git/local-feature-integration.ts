import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { same, snapshot } from "../../domain/coordination/identity.js";
import {
  directory,
  identity,
  inside,
  readRegular,
  requireFiles,
  requireGit,
  stat,
} from "./files.js";
import {
  bindLink,
  type LocalFeatureBinding,
} from "./local-feature-repository.js";
import { filesAtCommit, inspectCommit } from "./objects.js";
import { gitRef, oid, text, type GitSession } from "./repository.js";

const main = "refs/heads/main";
const operations = new Set([
  "AUTO_MERGE",
  "CHERRY_PICK_HEAD",
  "MERGE_AUTOSTASH",
  "MERGE_HEAD",
  "MERGE_MODE",
  "MERGE_MSG",
  "MERGE_RR",
  "REBASE_HEAD",
  "REVERT_HEAD",
  "SQUASH_MSG",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
]);

function fingerprint(bytes: Buffer) {
  return {
    size: bytes.length,
    digest: createHash("sha256").update(bytes).digest("hex"),
  };
}

function fileEvidence(path: string) {
  const physical = identity(path);
  const bytes = readRegular(path).bytes;
  requireGit(same(physical, identity(path)), "Git metadata was replaced");
  return { bytes, evidence: { physical, ...fingerprint(bytes) } };
}

function directoryEvidence(path: string) {
  const { dev, ino, birthtimeMs, mtimeMs, ctimeMs } = directory(path);
  return { dev, ino, birthtimeMs, mtimeMs, ctimeMs };
}

function folded(value: string) {
  return value.normalize("NFC").toLowerCase();
}

function unique(values: readonly string[]) {
  return new Set(values.map(folded)).size === values.length;
}

function readPointer(path: string, prefix: string, expected: string) {
  const { bytes, evidence } = fileEvidence(path);
  const value = text(bytes);
  const pointer = value.slice(prefix.length, -1);
  requireGit(
    value.startsWith(prefix) &&
      value.endsWith("\n") &&
      pointer.length > 0 &&
      !/[\r\n\0]/u.test(pointer) &&
      resolve(dirname(path), pointer) === expected,
    "Git worktree registration points to a different directory",
  );
  return evidence;
}

function verifyPrimary(binding: LocalFeatureBinding) {
  const { repository, common, physical, ref } = binding.baseline;
  requireGit(
    ref === main &&
      common === join(repository, ".git") &&
      physical[0]?.path === common,
    "Integration requires the original primary repository",
  );
  for (const entry of physical) {
    directory(entry.path);
    requireGit(
      same(identity(entry.path), entry.physical),
      "Primary Git directory or one of its ancestors was replaced",
    );
  }
}

function verifyProtectedRefStorage(common: string, ref: string) {
  let parent = common;
  const parts = ref.split("/");
  for (const [index, part] of parts.entries()) {
    const aliases = readdirSync(parent).filter(
      (name) => folded(name) === folded(part),
    );
    requireGit(
      aliases.length <= 1 && (aliases.length === 0 || aliases[0] === part),
      "Protected Git ref path is ambiguous",
    );
    requireGit(
      !stat(join(parent, `${part}.lock`)),
      "Protected Git ref is locked",
    );
    if (!aliases.length) return;
    parent = join(parent, part);
    if (index === parts.length - 1) readRegular(parent);
    else directory(parent);
  }
}

function registeredWorktree(
  git: GitSession,
  binding: LocalFeatureBinding,
  entry: ReturnType<GitSession["worktrees"]>[number],
) {
  const { common, repository } = binding.baseline;
  requireGit(entry.head && !entry.locked, "Locked or unknown Git worktree");
  directory(entry.path);
  const primary = entry.path === repository;
  const head = oid(entry.head);
  const ref = entry.ref ?? null;
  let admin = common;
  let link = null;
  if (!primary) {
    const pointer = join(entry.path, ".git");
    const reference = text(readRegular(pointer).bytes);
    admin = resolve(entry.path, reference.slice("gitdir: ".length, -1));
    requireGit(
      dirname(admin) === join(common, "worktrees"),
      "Foreign or unknown linked Git admin directory",
    );
    directory(admin);
    link = {
      pointer: readPointer(pointer, "gitdir: ", admin),
      reverse: readPointer(join(admin, "gitdir"), "", pointer),
      common: readPointer(join(admin, "commondir"), "", common),
      admin: directoryEvidence(admin),
    };
  }
  requireGit(
    !readdirSync(admin).some(
      (name) =>
        operations.has(name) ||
        name.startsWith("BISECT_") ||
        name.endsWith(".lock") ||
        name === "locked" ||
        name === "config.worktree",
    ),
    "Unresolved Git worktree operation, lock or configuration",
  );
  const actual = fileEvidence(join(admin, "HEAD"));
  requireGit(
    text(actual.bytes) === (ref === null ? `${head}\n` : `ref: ${ref}\n`) &&
      (ref === null ||
        (ref.startsWith("refs/heads/") && git.ref(ref) === head)),
    "Git worktree HEAD disagrees with its registration",
  );
  const index = join(admin, "index");
  return {
    path: entry.path,
    physical: identity(entry.path),
    ref,
    head,
    headFile: actual.evidence,
    admin,
    link,
    locked: entry.locked,
    index: primary ? fileEvidence(index).evidence : null,
  };
}

function registrationEvidence(git: GitSession, binding: LocalFeatureBinding) {
  const { common, repository } = binding.baseline;
  const root = join(common, "worktrees");
  const registry = stat(root) ? directoryEvidence(root) : null;
  const entries = git.worktrees();
  requireGit(
    entries.some(({ path }) => path === repository) &&
      unique(entries.map(({ path }) => path)) &&
      unique(entries.flatMap(({ ref }) => (ref === undefined ? [] : [ref]))),
    "Git worktree registrations are ambiguous",
  );
  const registrations = entries.map((entry) =>
    registeredWorktree(git, binding, entry),
  );
  const listed = registrations
    .filter(({ admin }) => admin !== common)
    .map(({ admin }) => admin)
    .sort();
  const actual = registry
    ? readdirSync(root)
        .map((name) => join(root, name))
        .sort()
    : [];
  requireGit(
    same(listed, actual) &&
      same(registry, stat(root) ? directoryEvidence(root) : null) &&
      same(entries, git.worktrees()),
    "Git worktree registrations changed or contain an unknown admin directory",
  );
  return { registry, registrations };
}

function featureTree(
  git: GitSession,
  binding: LocalFeatureBinding,
  feature: string,
) {
  git.verifyOwnedPath(binding.path);
  const link = git.linked(binding.path, binding.ref);
  requireGit(
    link.head === feature &&
      same(bindLink(binding.baseline, link).physical, binding.physical) &&
      binding.directories.every(
        (entry) =>
          inside(entry.path, binding.path) &&
          directory(entry.path) &&
          same(identity(entry.path), entry.physical),
      ),
    "Owned feature checkout or its source directory was replaced",
  );
  const { tree, files } = filesAtCommit(git, feature, link);
  requireGit(
    inspectCommit(git, feature).tree === tree,
    "Feature commit does not contain its exact observed tree",
  );
  requireFiles(binding.path, files, true);
  return tree;
}

function reflogBytes(common: string, ref: string) {
  let parent = common;
  const parts = ref.split("/");
  const leaf = parts.pop()!;
  for (const name of ["logs", ...parts]) {
    parent = join(parent, name);
    if (!stat(parent)) return null;
    directory(parent);
  }
  const path = join(parent, leaf);
  return stat(path) ? readRegular(path).bytes : null;
}

function observe(git: GitSession, binding: LocalFeatureBinding) {
  verifyPrimary(binding);
  gitRef(binding.ref);
  requireGit(
    binding.ref.startsWith("refs/heads/ai-runner/"),
    "Integration requires a reserved local feature ref",
  );
  const { common } = binding.baseline;
  verifyProtectedRefStorage(common, main);
  verifyProtectedRefStorage(common, binding.ref);
  const mainTip = git.ref(main);
  const feature = git.ref(binding.ref);
  requireGit(mainTip && feature, "Integration requires both direct local refs");
  inspectCommit(git, mainTip);
  const tree = featureTree(git, binding, feature);
  const descendant =
    mainTip !== feature &&
    git.operate(["merge-base", "--is-ancestor", mainTip, feature], {
      statuses: [0, 1],
    }).status === 0;
  const automatic = git.operate(
    ["config", "--local", "--bool", "--get", "core.logAllRefUpdates"],
    { statuses: [0, 1] },
  );
  // This adapter verifies a non-bare primary repository, where Git defaults
  // to creating branch reflogs. Disabled creation still appends to existing logs.
  const automaticReflogs =
    automatic.status === 1 || text(automatic.bytes) === "true\n";
  const reflog = reflogBytes(common, main);
  const featureReflog = reflogBytes(common, binding.ref);
  requireGit(
    automaticReflogs || (reflog !== null && featureReflog !== null),
    "Both compared Git refs require reflog coverage",
  );
  const { registry, registrations } = registrationEvidence(git, binding);
  return {
    observation: snapshot({
      main: mainTip,
      feature,
      tree,
      mainFree: registrations.every(
        ({ ref }) => ref === null || folded(ref) !== main,
      ),
      descendant,
      automaticReflogs,
      mainReflog: reflog === null ? null : fingerprint(reflog),
      featureReflog: featureReflog === null ? null : fingerprint(featureReflog),
      registry,
      registrations,
    }),
    reflog,
  };
}

export function observeIntegration(
  git: GitSession,
  binding: LocalFeatureBinding,
) {
  return observe(git, binding).observation;
}

type IntegrationObservation = ReturnType<typeof observeIntegration>;

function requireEligible(
  binding: LocalFeatureBinding,
  before: IntegrationObservation,
) {
  requireGit(
    before.main === binding.baseline.head &&
      before.mainFree &&
      before.descendant &&
      before.main !== before.feature,
    "Integration requires free, unchanged main and a strict feature descendant",
  );
}

function writerMessage(writerId: string) {
  requireGit(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(writerId),
    "Invalid integration writer identity",
  );
  return `ai-runner local integration writer ${writerId}`;
}

function exactWriter(
  reflog: Buffer | null,
  before: IntegrationObservation,
  message: string,
) {
  if (reflog === null) return false;
  const start = before.mainReflog?.size ?? 0;
  if (
    before.mainReflog !== null &&
    !same(fingerprint(reflog.subarray(0, start)), before.mainReflog)
  )
    return false;
  const entry = text(reflog.subarray(start));
  const newline = entry.indexOf("\n");
  const tab = entry.indexOf("\t");
  return (
    newline === entry.length - 1 &&
    tab > 81 &&
    entry.startsWith(`${before.main} ${before.feature} `) &&
    entry.slice(tab + 1, newline) === message
  );
}

/** Observe an interrupted update without touching a ref or checkout. */
export function inspectIntegration(
  git: GitSession,
  binding: LocalFeatureBinding,
  before: IntegrationObservation,
  writerId: string,
) {
  requireEligible(binding, before);
  const message = writerMessage(writerId);
  const { observation: observed, reflog } = observe(git, binding);
  requireGit(
    observed.feature === before.feature &&
      observed.tree === before.tree &&
      observed.mainFree &&
      observed.automaticReflogs === before.automaticReflogs &&
      same(observed.featureReflog, before.featureReflog) &&
      same(observed.registry, before.registry) &&
      same(observed.registrations, before.registrations) &&
      (observed.main === before.feature ||
        (observed.main === before.main &&
          same(observed.mainReflog, before.mainReflog))),
    "Integration observation is uncertain or the worktree registrations changed",
  );
  return snapshot({
    main: observed.main,
    feature: observed.feature,
    tree: observed.tree,
    writerMatches:
      observed.main === before.feature && exactWriter(reflog, before, message),
    mainFree: observed.mainFree,
  });
}

/** The caller must own the repository guard and verify the durable intent. */
export function advanceIntegration(
  git: GitSession,
  binding: LocalFeatureBinding,
  before: IntegrationObservation,
  writerId: string,
  verify: () => void,
  checkGuard?: () => void,
) {
  requireEligible(binding, before);
  const message = writerMessage(writerId);
  verify();
  requireGit(
    same(observeIntegration(git, binding), before),
    "Refs, feature checkout or registrations changed after integration preview",
  );
  // Ref locks protect both object comparisons, while the owner-maintained
  // pause protects the worktree registrations from independent Git writers.
  checkGuard?.();
  git.operate(["update-ref", "--create-reflog", "-m", message, "--stdin"], {
    input: Buffer.from(
      [
        "start",
        "option no-deref",
        `verify ${binding.ref} ${oid(before.feature)}`,
        "option no-deref",
        `update ${main} ${oid(before.feature)} ${oid(before.main)}`,
        "prepare",
        "commit",
        "",
      ].join("\n"),
    ),
  });
  const result = inspectIntegration(git, binding, before, writerId);
  requireGit(
    result.main === before.feature && result.writerMatches,
    "Main integration cannot be attributed to the reserved writer",
  );
  return result;
}
