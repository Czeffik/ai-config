import { z } from "zod";
import { freeze, isCredential, type DeepReadonly } from "./contract-values.js";
import {
  runtimeInstallManifest,
  type RuntimeInstallManifest,
} from "./runtime-contracts.js";

const version = z.literal(1);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const releaseVersion = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);
const count = z.number().int().safe().nonnegative();
const limit = count.positive();

function isPathSegment(segment: string): boolean {
  return segment !== "" && segment !== "." && segment !== "..";
}

const assetPath = z
  .string()
  .regex(/^[A-Za-z0-9._/@+-]+$/)
  .refine(
    (path) => path.split("/").every(isPathSegment) && !isCredential(path),
  );
const absolutePath = z
  .string()
  .refine(
    (path) =>
      path === "/" ||
      (path.startsWith("/") &&
        path.normalize("NFC") === path &&
        path.slice(1).split("/").every(isPathSegment) &&
        [...path].every((c) => c >= " " && c !== "\x7f" && c !== "\\") &&
        !isCredential(path)),
  );
const fileIdentity = z.strictObject({
  device: z.string().regex(/^(0|[1-9][0-9]*)$/),
  inode: z.string().regex(/^[1-9][0-9]*$/),
});
const platform = z.strictObject({
  host: z.enum(["darwin/arm64", "darwin/amd64", "linux/arm64", "linux/amd64"]),
  role: z.enum(["linux/arm64", "linux/amd64"]),
  nodeVersion: releaseVersion,
});
const localSpecifier = z.string().refine((specifier) => {
  const match = /^(?:\.\/|(?:\.\.\/)+)(.+)$/.exec(specifier);
  return match !== null && isAssetPath(match[1]);
});
function isAssetPath(value: unknown): boolean {
  return assetPath.safeParse(value).success;
}

const closure = z
  .array(
    z.strictObject({
      path: assetPath,
      imports: z.array(
        z.discriminatedUnion("kind", [
          z.strictObject({
            kind: z.literal("local"),
            specifier: localSpecifier,
            path: assetPath,
          }),
          z.strictObject({
            kind: z.literal("node-builtin"),
            specifier: z
              .string()
              .regex(/^node:[a-z_][a-z0-9_]*(?:\/[a-z_][a-z0-9_]*)*$/),
          }),
        ]),
      ),
    }),
  )
  .min(1);

const reviewedAsset = z.strictObject({
  path: assetPath,
  digest,
  mode: z.enum(["0400", "0500"]),
  sizeBytes: count,
});

const nativeAssets = z.strictObject({
  sdk: assetPath,
  cli: assetPath,
  image: assetPath,
});

/** Decode separately from the candidate. A trusted catalog reader authenticates this record. */
export const runtimeReleaseAuthority = z
  .strictObject({
    version,
    packageDigest: digest,
    assets: z.array(reviewedAsset).min(1),
    limits: z.strictObject({
      maxItems: limit,
      maxItemBytes: limit,
      maxTotalBytes: limit,
      maxObservationMs: limit,
    }),
    platform,
    closure,
    nativeAssets,
  })
  .transform(freeze);
export type RuntimeReleaseAuthority = z.infer<typeof runtimeReleaseAuthority>;

const span = z.strictObject({ startedAtMs: count, observedAtMs: count });
const authorityObservation = z.strictObject({
  record: runtimeReleaseAuthority,
  span,
});
const stat = z.strictObject({
  kind: z.enum(["directory", "regular", "symlink", "special"]),
  canonicalPath: absolutePath,
  ownerId: count,
  mode: z.string().regex(/^[0-7]{4}$/),
  identity: fileIdentity,
});
const absoluteDirectory = stat.extend({ path: absolutePath });
const relativeDirectory = stat.extend({ path: assetPath });
const observedFile = stat.extend({
  path: assetPath,
  sizeBytes: count,
  digest,
  linkCount: limit,
});
const custody = z.strictObject({
  ownerId: count,
  span,
  ancestors: z.array(absoluteDirectory).min(1),
  protectedRoots: z.strictObject({
    repositories: z.array(absolutePath),
    worktrees: z.array(absolutePath),
    projections: z.array(absolutePath),
    stores: z.array(absolutePath),
    sources: z.array(absolutePath),
  }),
});
const inventory = z.strictObject({
  span,
  root: absoluteDirectory,
  directories: z.array(relativeDirectory),
  files: z.array(observedFile),
  manifest: runtimeInstallManifest,
  closure,
  platform,
  nativeRuntime: runtimeInstallManifest.unwrap().shape.nativeRuntime,
  nativeAssets,
});
const destination = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("missing"), path: absolutePath, span }),
  z.strictObject({ kind: z.literal("unknown"), path: absolutePath, span }),
  z.strictObject({ kind: z.literal("present"), inventory }),
]);
const command = z.strictObject({
  version,
  packageDigest: digest,
  installRoot: absolutePath,
});
const authorityInput = z.object({ authority: authorityObservation });
const observations = z.object({ nowMs: count, custody, destination });
const sourceInput = z.object({ source: inventory.nullish() });

export type RuntimeInstallRequest = DeepReadonly<z.infer<typeof command>>;
/** Readers supply canonical paths, physical identities and a complete capture under these bounds. */
export type RuntimeInstallEvidence = DeepReadonly<
  z.infer<typeof authorityInput> &
    z.infer<typeof observations> &
    z.infer<typeof sourceInput>
>;

type Checks = z.infer<typeof observations>;
type Inventory = z.infer<typeof inventory>;
type Stat = z.infer<typeof stat>;
type Span = z.infer<typeof span>;
// Match the runner's other pure digest consumers. The caller supplies SHA-256 over UTF-8.
type Sha256 = (canonical: string) => string;

type Rejection =
  | "invalid-command"
  | "invalid-authority"
  | "invalid-observations"
  | "stale-evidence"
  | "unsafe-install-root"
  | "release-mismatch"
  | "destination-missing"
  | "unknown-destination"
  | "unverified-source"
  | "unsafe-inventory"
  | "inventory-mismatch"
  | "closure-mismatch"
  | "platform-mismatch"
  | "limits-exceeded"
  | "invalid-digest";

function reject(reason: Rejection) {
  return freeze({ kind: "rejected" as const, reason });
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((key) => [key, fields[key]]),
    );
  });
}

function contentDigest(encoded: string, sha256: Sha256): string | undefined {
  const value = sha256(encoded);
  return /^[a-f0-9]{64}$/.test(value) ? `sha256:${value}` : undefined;
}

/** Canonical identity of a strictly decoded manifest, omitting only its own digest. */
export function canonicalRuntimeInstallManifest(
  manifest: RuntimeInstallManifest,
): string {
  const { packageDigest: _self, ...content } = manifest;
  return canonical(content);
}

function validateInstallInput(raw: unknown, evidence: unknown) {
  const request = command.safeParse(raw);
  if (!request.success) return reject("invalid-command");
  const approved = authorityInput.safeParse(evidence);
  if (!approved.success) return reject("invalid-authority");
  const actual = observations.safeParse(evidence);
  if (!actual.success) return reject("invalid-observations");
  return {
    kind: "input" as const,
    request: request.data,
    authority: approved.data.authority,
    checks: actual.data,
  };
}

function validateSourceInput(evidence: unknown) {
  const parsed = sourceInput.safeParse(evidence);
  if (!parsed.success) return reject("invalid-observations");
  return parsed.data.source
    ? { kind: "source" as const, inventory: parsed.data.source }
    : reject("unverified-source");
}

function isCurrent(
  span: Span,
  nowMs: number,
  maxObservationMs: number,
): boolean {
  return (
    span.startedAtMs <= span.observedAtMs &&
    span.observedAtMs <= nowMs &&
    nowMs - span.startedAtMs <= maxObservationMs
  );
}

function isWithin(path: string, parent: string): boolean {
  return (
    path === parent || path.startsWith(parent === "/" ? "/" : parent + "/")
  );
}

function pathAncestors(path: string): string[] {
  const ancestors = ["/"];
  if (path === "/") return ancestors;
  let prefix = "";
  for (const part of path.slice(1).split("/")) {
    prefix += "/" + part;
    ancestors.push(prefix);
  }
  return ancestors;
}

function distinctIdentities(entries: readonly Stat[]): boolean {
  return (
    new Set(
      entries.map(({ identity }) => `${identity.device}:${identity.inode}`),
    ).size === entries.length
  );
}

function hasSafeInstallRoot(
  installRoot: string,
  custody: Checks["custody"],
): boolean {
  const { ownerId, ancestors, protectedRoots } = custody;
  if (installRoot === "/" || !distinctIdentities(ancestors)) return false;
  const paths = pathAncestors(installRoot);
  if (
    paths.length !== ancestors.length ||
    ancestors.some((entry, index) => {
      const mode = Number.parseInt(entry.mode, 8);
      return (
        entry.path !== paths[index] ||
        entry.canonicalPath !== entry.path ||
        entry.kind !== "directory" ||
        (entry.ownerId !== 0 && entry.ownerId !== ownerId) ||
        (mode & 0o7022) !== 0 ||
        (mode & 0o100) === 0
      );
    })
  )
    return false;
  const root = ancestors.at(-1);
  if (!root || !isPrivateDirectory(root, installRoot, ownerId)) return false;
  const selected = installRoot.toLowerCase();
  return Object.values(protectedRoots)
    .flat()
    .every((path) => {
      const protectedPath = path.toLowerCase();
      return (
        !isWithin(selected, protectedPath) && !isWithin(protectedPath, selected)
      );
    });
}

type InstallInput = Extract<
  ReturnType<typeof validateInstallInput>,
  { kind: "input" }
>;

function basicReleaseRejection(input: InstallInput) {
  const { request, authority, checks } = input;
  const limits = authority.record.limits;
  if (request.packageDigest !== authority.record.packageDigest)
    return reject("release-mismatch");
  if (
    !isCurrent(authority.span, checks.nowMs, limits.maxObservationMs) ||
    !isCurrent(checks.custody.span, checks.nowMs, limits.maxObservationMs)
  )
    return reject("stale-evidence");
  if (!hasSafeInstallRoot(request.installRoot, checks.custody))
    return reject("unsafe-install-root");
  if (!withinInventoryLimits(authority.record.assets, limits))
    return reject("limits-exceeded");
}

function withinInventoryLimits(
  files: readonly { sizeBytes: number }[],
  limits: RuntimeReleaseAuthority["limits"],
): boolean {
  if (files.length > limits.maxItems) return false;
  let remaining = limits.maxTotalBytes;
  for (const { sizeBytes } of files) {
    if (sizeBytes > limits.maxItemBytes || sizeBytes > remaining) return false;
    remaining -= sizeBytes;
  }
  return true;
}

function expectedDirectories(paths: readonly { path: string }[]): Set<string> {
  const directories = new Set<string>();
  for (const { path } of paths) {
    for (
      let split = path.lastIndexOf("/");
      split >= 0;
      split = path.lastIndexOf("/", split - 1)
    )
      directories.add(path.slice(0, split));
  }
  return directories;
}

function distinctPaths(entries: readonly string[]): boolean {
  return (
    new Set(entries.map((path) => path.toLowerCase())).size === entries.length
  );
}

function matchesManifest(
  manifest: RuntimeInstallManifest,
  authority: RuntimeReleaseAuthority,
): boolean {
  const catalog = new Map(authority.assets.map((asset) => [asset.path, asset]));
  const { sdk, cli, image } = authority.nativeAssets;
  const nativeCli = catalog.get(cli);
  return (
    distinctPaths([sdk, cli, image]) &&
    catalog.has(sdk) &&
    catalog.has(image) &&
    nativeCli?.mode === "0500" &&
    nativeCli.digest === manifest.nativeRuntime.cliDigest &&
    authority.assets.length === manifest.assets.length &&
    distinctPaths([
      ...catalog.keys(),
      ...expectedDirectories(authority.assets),
    ]) &&
    authority.assets.length === catalog.size &&
    manifest.assets.every(({ path, mode, digest }) => {
      const reviewed = catalog.get(path);
      return reviewed?.mode === mode && reviewed.digest === digest;
    })
  );
}

function isPrivateDirectory(
  entry: Stat,
  path: string,
  ownerId: number,
): boolean {
  return (
    entry.kind === "directory" &&
    entry.canonicalPath === path &&
    entry.ownerId === ownerId &&
    (entry.mode === "0500" || entry.mode === "0700")
  );
}

function hasSafeInventory(
  inventory: Inventory,
  ownerId: number,
  ancestors: Checks["custody"]["ancestors"],
): boolean {
  const { root, directories, files } = inventory;
  return (
    root.path !== "/" &&
    isPrivateDirectory(root, root.path, ownerId) &&
    distinctIdentities([...ancestors, root, ...directories, ...files]) &&
    distinctPaths([...directories, ...files].map(({ path }) => path)) &&
    directories.every((entry) =>
      isPrivateDirectory(entry, root.path + "/" + entry.path, ownerId),
    ) &&
    files.every(
      (entry) =>
        entry.canonicalPath === root.path + "/" + entry.path &&
        entry.ownerId === ownerId &&
        entry.kind === "regular" &&
        entry.linkCount === 1 &&
        (entry.mode === "0400" || entry.mode === "0500"),
    )
  );
}

function matchesInventory(
  inventory: Inventory,
  authority: RuntimeReleaseAuthority,
): boolean {
  const dirs = expectedDirectories(authority.assets);
  const files = new Map(inventory.files.map((file) => [file.path, file]));
  return (
    dirs.size === inventory.directories.length &&
    inventory.directories.every(({ path }) => dirs.has(path)) &&
    authority.assets.length === inventory.files.length &&
    authority.assets.every(({ path, sizeBytes, digest, mode }) => {
      const actual = files.get(path);
      return (
        actual?.sizeBytes === sizeBytes &&
        actual.digest === digest &&
        actual.mode === mode
      );
    })
  );
}

function matchesLocalImport(
  from: string,
  specifier: string,
  target: string,
): boolean {
  const base = from.split("/").slice(0, -1);
  if (specifier.startsWith("./"))
    return [...base, specifier.slice(2)].join("/") === target;
  let remaining = specifier;
  while (remaining.startsWith("../")) {
    if (!base.length) return false;
    base.pop();
    remaining = remaining.slice(3);
  }
  return [...base, remaining].join("/") === target;
}

function sortBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const first = key(a);
    const second = key(b);
    return first < second ? -1 : first > second ? 1 : 0;
  });
}

function normalizedClosure(closure: RuntimeReleaseAuthority["closure"]) {
  return sortBy(closure, ({ path }) => path).map(({ path, imports }) => ({
    path,
    imports: sortBy(imports, ({ specifier }) => specifier),
  }));
}

function matchesClosure(
  inventory: Inventory,
  authority: RuntimeReleaseAuthority,
): boolean {
  const reviewed = new Map(
    authority.closure.map((entry) => [entry.path, entry.imports]),
  );
  if (
    reviewed.size !== authority.closure.length ||
    canonical(normalizedClosure(authority.closure)) !==
      canonical(normalizedClosure(inventory.closure))
  )
    return false;
  const paths = new Set(authority.assets.map(({ path }) => path));
  const pending = [
    inventory.manifest.entrypoint,
    inventory.manifest.supervisor,
  ];
  const visited = new Set<string>();
  for (let index = 0; index < pending.length; index++) {
    const path = pending[index]!;
    if (visited.has(path)) continue;
    const imports = reviewed.get(path);
    if (
      !paths.has(path) ||
      !imports ||
      new Set(imports.map(({ specifier }) => specifier)).size !== imports.length
    )
      return false;
    visited.add(path);
    for (const entry of imports) {
      if (entry.kind === "node-builtin") continue;
      if (!matchesLocalImport(path, entry.specifier, entry.path)) return false;
      pending.push(entry.path);
    }
  }
  return visited.size === reviewed.size;
}

function verifyInventory(
  request: RuntimeInstallRequest,
  checks: Checks,
  authority: RuntimeReleaseAuthority,
  inventory: Inventory,
  ownerId: number,
  sha256: Sha256,
) {
  const { manifest } = inventory;
  if (
    !isCurrent(inventory.span, checks.nowMs, authority.limits.maxObservationMs)
  )
    return reject("stale-evidence");
  if (!withinInventoryLimits(inventory.files, authority.limits))
    return reject("limits-exceeded");
  const calculated = contentDigest(
    canonicalRuntimeInstallManifest(manifest),
    sha256,
  );
  if (!calculated) return reject("invalid-digest");
  if (
    manifest.packageDigest !== request.packageDigest ||
    calculated !== request.packageDigest ||
    !matchesManifest(manifest, authority)
  )
    return reject("release-mismatch");
  if (!hasSafeInventory(inventory, ownerId, checks.custody.ancestors))
    return reject("unsafe-inventory");
  if (!matchesInventory(inventory, authority))
    return reject("inventory-mismatch");
  if (!matchesClosure(inventory, authority)) return reject("closure-mismatch");
  if (
    canonical(inventory.platform) !== canonical(authority.platform) ||
    canonical(inventory.nativeRuntime) !== canonical(manifest.nativeRuntime) ||
    canonical(inventory.nativeAssets) !== canonical(authority.nativeAssets)
  )
    return reject("platform-mismatch");

  const authorityDigest = contentDigest(canonical(authority), sha256);
  const inventoryDigest = contentDigest(
    canonical({
      root: inventory.root,
      directories: sortBy(inventory.directories, ({ path }) => path),
      files: sortBy(inventory.files, ({ path }) => path),
    }),
    sha256,
  );
  if (!authorityDigest || !inventoryDigest) return reject("invalid-digest");
  return freeze({
    kind: "verified" as const,
    release: {
      packageDigest: request.packageDigest,
      path: request.installRoot + "/" + request.packageDigest,
      observedPath: inventory.root.path,
      authorityDigest,
      inventoryDigest,
      entrypoint: manifest.entrypoint,
      supervisor: manifest.supervisor,
      platform: inventory.platform,
      nativeRuntime: inventory.nativeRuntime,
      nativeAssets: inventory.nativeAssets,
    },
  });
}

function inspectRuntimeInstall(
  input: InstallInput,
  evidence: unknown,
  operation: "preview" | "verify",
  sha256: Sha256,
) {
  const refusal = basicReleaseRejection(input);
  if (refusal) return refusal;
  const { request, authority, checks } = input;
  const path = request.installRoot + "/" + request.packageDigest;
  const { destination, custody } = checks;
  if (destination.kind === "unknown") return reject("unknown-destination");
  if (destination.kind === "present") {
    if (destination.inventory.root.path !== path)
      return reject("unknown-destination");
    return verifyInventory(
      request,
      checks,
      authority.record,
      destination.inventory,
      custody.ownerId,
      sha256,
    );
  }
  if (destination.path !== path) return reject("unknown-destination");
  if (
    !isCurrent(
      destination.span,
      checks.nowMs,
      authority.record.limits.maxObservationMs,
    )
  )
    return reject("stale-evidence");
  if (operation === "verify") return reject("destination-missing");
  if (custody.ancestors.at(-1)?.mode !== "0700")
    return reject("unsafe-install-root");

  const source = validateSourceInput(evidence);
  if (source.kind === "rejected") return source;
  const ownerId = source.inventory.root.ownerId;
  if (
    !custody.protectedRoots.sources.some((root) =>
      isWithin(source.inventory.root.path, root),
    ) ||
    (ownerId !== 0 && ownerId !== custody.ownerId)
  )
    return reject("unverified-source");
  return verifyInventory(
    request,
    checks,
    authority.record,
    source.inventory,
    ownerId,
    sha256,
  );
}

/** Evidence comes from trusted catalog and observation readers. Recheck it under the publication guard. */
export function previewRuntimeInstall(
  raw: unknown,
  evidence: unknown,
  sha256: Sha256,
) {
  const current = validateInstallInput(raw, evidence);
  if (current.kind === "rejected") return current;
  const result = inspectRuntimeInstall(current, evidence, "preview", sha256);
  if (result.kind === "rejected") return result;
  const { release } = result;
  const disposition =
    current.checks.destination.kind === "present" ? "existing" : "new";
  const { ownerId, ancestors, protectedRoots } = current.checks.custody;
  const previewId = contentDigest(
    canonical({
      version: 1,
      disposition,
      release,
      ownerId,
      ancestors,
      protectedRoots: Object.fromEntries(
        Object.entries(protectedRoots).map(([kind, paths]) => [
          kind,
          [...paths].sort(),
        ]),
      ),
    }),
    sha256,
  );
  if (!previewId) return reject("invalid-digest");
  return freeze({
    kind: "previewed" as const,
    disposition,
    previewId,
    release,
  });
}

/** Verify an existing release using fresh, independent observations and the exact selected package. */
export function verifyRuntimeInstall(
  raw: unknown,
  evidence: unknown,
  sha256: Sha256,
) {
  const current = validateInstallInput(raw, evidence);
  if (current.kind === "rejected") return current;
  return inspectRuntimeInstall(current, evidence, "verify", sha256);
}
