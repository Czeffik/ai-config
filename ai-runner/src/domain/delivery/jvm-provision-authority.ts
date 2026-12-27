import { z } from "zod";
import { containsCredential, freeze } from "../contract-values.js";
import type { JvmProvisionManifest } from "../jvm-contracts.js";

export const jvmProvisionDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const jvmInputRevision = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/#()[\]$-]*$/);
const token = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_+-]*(?:\.[A-Za-z0-9_+-]+)*$/);
const exactVersion = token.refine(
  (value) =>
    /^[0-9]/.test(value) &&
    !/(?:^|[._+-])(?:snapshot|latest|release|integration)(?:$|[._+-])/i.test(
      value,
    ),
);
const artifactPath = z
  .string()
  .max(1024)
  .regex(/^[A-Za-z0-9._+~/-]+$/)
  .refine((value) => value.split("/").every(canonicalSegment));
const inventoryPath = artifactPath.refine(
  (value) => value.length <= 512 && /^[A-Za-z0-9._/-]+$/.test(value),
);
export const jvmProjectInput = z.strictObject({
  path: inventoryPath,
  digest: jvmProvisionDigest,
});

function canonicalSegment(value: string): boolean {
  return (
    value.length > 0 && !value.endsWith(".") && value.toLowerCase() !== ".git"
  );
}

function isCanonicalSourceRoot(value: string): boolean {
  if (
    !/^https:\/\/[a-z0-9.:-]+\/(?:[A-Za-z0-9._+~/-]+\/)?$/.test(value) ||
    !URL.canParse(value)
  )
    return false;
  const url = new URL(value);
  const dnsName =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  return (
    url.href === value &&
    dnsName.test(url.hostname) &&
    !/\.(?:localhost|local|test|invalid|example)$/.test(url.hostname) &&
    url.pathname
      .slice(1, -1)
      .split("/")
      .every((part) => url.pathname === "/" || canonicalSegment(part))
  );
}

const sourceRoot = z.string().max(1024).refine(isCanonicalSourceRoot);
const positiveInteger = z.int().positive();
const ids = z
  .array(id)
  .refine((values) => new Set(values).size === values.length);
const roots = z
  .array(sourceRoot)
  .min(1)
  .refine((values) => new Set(values).size === values.length);

export const jvmProvisionAuthority = z
  .strictObject({
    kind: z.literal("jvm-provision-authority"),
    version: z.literal(1),
    planRef: jvmProvisionDigest,
    inputRevision: jvmInputRevision,
    snapshotDigest: jvmProvisionDigest,
    sourcePinsDigest: jvmProvisionDigest,
    upstreamMapVersion: z.literal(1),
    upstreamMapDigest: jvmProvisionDigest,
    inventoryIds: ids.refine((values) => values.length > 0),
    sourceRoots: roots,
    limits: z.strictObject({
      maxItems: positiveInteger,
      maxBlobBytes: positiveInteger,
      maxTotalBytes: positiveInteger,
      maxSeconds: positiveInteger,
    }),
  })
  .transform(freeze);
export type JvmProvisionAuthority = z.infer<typeof jvmProvisionAuthority>;

const locator = { repositoryId: id, artifactPath };
const releaseLayout = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("name-version-directory") }),
  z.strictObject({
    kind: z.literal("version-directory"),
    releaseName: token,
    versionPrefix: z
      .string()
      .max(64)
      .regex(/^[A-Za-z][A-Za-z_-]*$/)
      .optional(),
    assetDirectory: artifactPath.optional(),
  }),
  z.strictObject({
    kind: z.literal("versioned-filename"),
    assetSeparator: z.enum(["-", "."]),
  }),
]);
const repository = z.discriminatedUnion("kind", [
  z.strictObject({ id, kind: z.literal("maven"), root: sourceRoot }),
  z.strictObject({
    id,
    kind: z.literal("release"),
    root: sourceRoot,
    layout: releaseLayout,
  }),
]);
const release = z.strictObject({
  name: token,
  version: exactVersion,
  asset: token,
});
const reviewedItem = z.strictObject({
  id,
  kind: z.enum([
    "jdk",
    "build-tool",
    "wrapper",
    "plugin",
    "test-engine",
    "dependency",
    "metadata",
    "image-base",
    "service-fixture",
    "cache-seed",
    "compose-parser",
  ]),
  path: inventoryPath,
  version: exactVersion,
  digest: jvmProvisionDigest,
  requires: ids,
  source: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("maven"),
      ...locator,
      bytes: positiveInteger,
      coordinates: z.strictObject({
        group: z
          .string()
          .max(256)
          .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/),
        artifact: token,
        version: exactVersion,
        classifier: token.optional(),
        extension: token,
      }),
    }),
    z.strictObject({
      kind: z.literal("release"),
      ...locator,
      bytes: positiveInteger,
      release,
    }),
    z.strictObject({ kind: z.literal("derived"), ...locator }),
  ]),
});

export const jvmUpstreamMap = z
  .strictObject({
    kind: z.literal("jvm-upstream-map"),
    version: z.literal(1),
    repositories: z.array(repository).min(1),
    items: z.array(reviewedItem).min(1),
  })
  .transform(freeze);
export type JvmUpstreamMap = z.infer<typeof jvmUpstreamMap>;

export function validateJvmProvisionAuthority(
  rawApproval: unknown,
  rawUpstreams: unknown,
) {
  const approval = jvmProvisionAuthority.safeParse(rawApproval);
  const upstreams = jvmUpstreamMap.safeParse(rawUpstreams);
  if (
    !approval.success ||
    !upstreams.success ||
    containsCredential(approval.data) ||
    containsCredential(upstreams.data)
  )
    return undefined;
  return { approval: approval.data, upstreams: upstreams.data };
}

export function canonicalJvmProvisionRecord(record: object): string {
  return JSON.stringify(record, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => compareText(a, b)),
    );
  });
}

export function canonicalJvmProvisionAuthority(
  record: JvmProvisionAuthority,
): string {
  return canonicalJvmProvisionRecord(record);
}

export function canonicalJvmUpstreamMap(record: JvmUpstreamMap): string {
  return canonicalJvmProvisionRecord(record);
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a === b ? 0 : 1;
}

/** Each path has one spelling. An ancestor directory cannot also be a file. */
export function hasDistinctJvmPaths(paths: readonly string[]): boolean {
  const seen = new Map<string, { spelling: string; file: boolean }>();
  for (const path of paths) {
    const segments = path.split("/");
    let prefix = "";
    for (const [index, segment] of segments.entries()) {
      prefix = index === 0 ? segment : `${prefix}/${segment}`;
      const key = prefix.toLowerCase();
      const file = index === segments.length - 1;
      const prior = seen.get(key);
      if (prior && (prior.spelling !== prefix || prior.file || file))
        return false;
      seen.set(key, { spelling: prefix, file });
    }
  }
  return true;
}

function sameSet(
  expected: readonly string[],
  actual: readonly string[],
): boolean {
  const values = new Set(actual);
  return (
    values.size === actual.length &&
    expected.length === actual.length &&
    expected.every((value) => values.has(value))
  );
}

type Item = JvmUpstreamMap["items"][number];
type Candidate = JvmProvisionManifest["inventory"][number];
type Repository = JvmUpstreamMap["repositories"][number];

type ReviewedBlob = {
  id: string;
  digest: string;
  bytes: number;
  repositoryId: string;
  artifactPath: string;
  url: string;
};

function matchesInventory(
  item: Item,
  candidate: Candidate,
  url: string,
): boolean {
  return (
    item.kind === candidate.kind &&
    item.path === candidate.path &&
    item.version === candidate.version &&
    item.digest === candidate.digest &&
    url === candidate.origin &&
    item.requires.length === candidate.requires.length &&
    item.requires.every(
      (dependency, index) => dependency === candidate.requires[index],
    )
  );
}

function releaseArtifactPath(
  { name, version, asset }: z.infer<typeof release>,
  layout: z.infer<typeof releaseLayout>,
): string | undefined {
  switch (layout.kind) {
    case "name-version-directory":
      return `${name}/${version}/${asset}`;
    case "version-directory": {
      if (name !== layout.releaseName) return undefined;
      const directory = `${layout.versionPrefix ?? ""}${version}`;
      return layout.assetDirectory
        ? `${directory}/${layout.assetDirectory}/${asset}`
        : `${directory}/${asset}`;
    }
    case "versioned-filename":
      return `${name}-${version}${layout.assetSeparator}${asset}`;
  }
}

function hasRollingReleaseComponent(path: string): boolean {
  const alias =
    /^(?:latest|current|stable|snapshot|snapshots|nightly|rolling|next|edge|head|main|master|trunk)(?:[._+-]|$)/i;
  return path.split("/").some((part) => alias.test(part));
}

function exactUpstreamIdentity(
  item: Item,
  repository: Repository,
): string | undefined {
  const { source } = item;
  if (source.kind === "derived" || item.kind === "cache-seed") return undefined;
  if (source.kind === "release") {
    const { name, version, asset } = source.release;
    if (
      repository.kind !== "release" ||
      version !== item.version ||
      source.artifactPath !==
        releaseArtifactPath(source.release, repository.layout) ||
      hasRollingReleaseComponent(source.artifactPath)
    )
      return undefined;
    return `release:${name}:${version}:${asset}`;
  }
  if (repository.kind !== "maven") return undefined;
  const { group, artifact, version, classifier, extension } =
    source.coordinates;
  const filename = `${artifact}-${version}${classifier ? `-${classifier}` : ""}.${extension}`;
  const expectedPath = `${group.replaceAll(".", "/")}/${artifact}/${version}/${filename}`;
  if (version !== item.version || source.artifactPath !== expectedPath)
    return undefined;
  return `maven:${group}:${artifact}:${version}:${classifier ?? ""}:${extension}`;
}

export function verifyReviewedJvmSources(
  manifest: JvmProvisionManifest,
  approval: JvmProvisionAuthority,
  upstreams: JvmUpstreamMap,
): ReviewedBlob[] | undefined {
  const candidates = new Map(manifest.inventory.map((item) => [item.id, item]));
  const repositories = new Map(
    upstreams.repositories.map((repo) => [repo.id, repo]),
  );
  if (
    !sameSet(approval.inventoryIds, [...candidates.keys()]) ||
    !sameSet(
      approval.inventoryIds,
      upstreams.items.map(({ id }) => id),
    ) ||
    !sameSet(approval.sourceRoots, manifest.origins) ||
    !sameSet(
      approval.sourceRoots,
      upstreams.repositories.map(({ root }) => root),
    ) ||
    repositories.size !== upstreams.repositories.length ||
    upstreams.repositories.some(
      (repo) =>
        repo.kind === "release" &&
        hasRollingReleaseComponent(new URL(repo.root).pathname),
    ) ||
    !hasDistinctJvmPaths(manifest.inventory.map(({ path }) => path))
  )
    return undefined;

  const urls: string[] = [];
  const identities = new Set<string>();
  const sources: ReviewedBlob[] = [];
  for (const item of upstreams.items) {
    const { source } = item;
    const candidate = candidates.get(item.id);
    const repository = repositories.get(source.repositoryId);
    if (!candidate || !repository) return undefined;
    const url = repository.root + source.artifactPath;
    if (!matchesInventory(item, candidate, url)) return undefined;
    urls.push(url.slice("https://".length));
    if (source.kind === "derived") continue;
    const identity = exactUpstreamIdentity(item, repository)?.toLowerCase();
    if (!identity || identities.has(identity)) return undefined;
    identities.add(identity);
    sources.push({
      id: item.id,
      digest: item.digest,
      bytes: source.bytes,
      repositoryId: repository.id,
      artifactPath: source.artifactPath,
      url,
    });
  }
  return hasDistinctJvmPaths(urls) ? sources : undefined;
}
