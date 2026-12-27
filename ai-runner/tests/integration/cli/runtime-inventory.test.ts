import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { verifyRuntimeInstall } from "../../../src/domain/runtime-install.js";
import { readRuntimeInventory } from "../../../src/infrastructure/config/runtime-inventory.js";
import {
  hasInventoryDescriptor,
  inventoryIdentity,
  inventorySha256,
  replaceWithInventoryFifo,
  runtimeInventoryFixture,
} from "../../fixtures/runtime-inventory.js";

const unavailable = { kind: "unavailable" };

it("measures the complete physical release and joins only with separate verification facts", (context) => {
  // Given an independent catalog, private root and payload that would leave a marker if loaded
  const { input, marker, installRoot, manifest } =
    runtimeInventoryFixture(context);
  const expectedFiles = [...input.authority.assets].sort((a, b) =>
    a.path < b.path ? -1 : 1,
  );
  let tick = 980;
  // When reading physical observations and verifying with separate synthetic platform and closure facts
  const inventory = readRuntimeInventory({ ...input, clock: () => tick++ });
  if (inventory.kind !== "observed")
    throw new Error("expected physical inventory");
  const ancestors = [];
  for (let path = installRoot; ; path = dirname(path)) {
    const insideFixture =
      path === input.custody.anchor.path || path === installRoot;
    ancestors.unshift({
      path,
      canonicalPath: path,
      kind: "directory",
      ownerId: insideFixture ? input.custody.ownerId : 0,
      mode: insideFixture ? "0700" : "0755",
      identity: insideFixture
        ? inventoryIdentity(path)
        : { device: "0", inode: String(ancestors.length + 1) },
    });
    if (path === "/") break;
  }
  const { kind: _observed, ...physical } = inventory;
  const result = verifyRuntimeInstall(
    { version: 1, packageDigest: manifest.packageDigest, installRoot },
    {
      nowMs: tick,
      authority: { record: input.authority, span: inventory.span },
      custody: {
        ancestors,
        ownerId: input.custody.ownerId,
        span: inventory.span,
        protectedRoots: {
          repositories: [],
          worktrees: [],
          projections: [],
          stores: [],
          sources: [],
        },
      },
      destination: {
        kind: "present",
        inventory: {
          ...physical,
          manifest,
          closure: [
            { path: "bin/supervisor", imports: [] },
            { path: "runtime/worker.mjs", imports: [] },
            {
              path: "runtime/index.mjs",
              imports: [
                {
                  kind: "local",
                  specifier: "./worker.mjs",
                  path: "runtime/worker.mjs",
                },
                { kind: "node-builtin", specifier: "node:fs" },
              ],
            },
          ],
          platform: {
            host: "darwin/arm64",
            role: "linux/arm64",
            nodeVersion: "26.15.1",
          },
          nativeRuntime: {
            sdkVersion: "0.180.0",
            cliVersion: "0.180.0",
            cliDigest: "sha256:" + inventorySha256("fixture native CLI\n"),
            imageId: "sha256:" + "2".repeat(64),
          },
          nativeAssets: {
            sdk: "runtime/index.mjs",
            cli: "bin/codex",
            image: "role/image.tar",
          },
        },
      },
    },
    inventorySha256,
  );
  // Then every actual entry is reported in order, frozen and verified without execution
  expect(inventory).toEqual({
    kind: "observed",
    span: { startedAtMs: 980, observedAtMs: tick - 1 },
    root: {
      path: input.rootPath,
      canonicalPath: input.rootPath,
      ownerId: input.custody.ownerId,
      kind: "directory",
      mode: "0700",
      identity: input.rootIdentity,
    },
    directories: ["bin", "role", "runtime"].map((path) => ({
      path,
      canonicalPath: join(input.rootPath, path),
      ownerId: input.custody.ownerId,
      kind: "directory",
      mode: "0700",
      identity: inventoryIdentity(join(input.rootPath, path)),
    })),
    files: expectedFiles.map((asset) => ({
      ...asset,
      canonicalPath: join(input.rootPath, asset.path),
      ownerId: input.custody.ownerId,
      kind: "regular",
      linkCount: 1,
      identity: inventoryIdentity(join(input.rootPath, asset.path)),
    })),
  });
  expect(Object.isFrozen(inventory)).toBe(true);
  expect(Object.isFrozen(inventory.files)).toBe(true);
  expect(Object.isFrozen(inventory.files[0]?.identity)).toBe(true);
  expect(result.kind).toBe("verified");
  expect(existsSync(marker)).toBe(false);
});

const inconsistentTrees: readonly [
  string,
  (fixture: ReturnType<typeof runtimeInventoryFixture>) => void,
][] = [
  [
    "an extra file",
    ({ rootPath }) =>
      writeFileSync(join(rootPath, "unexpected"), "", { mode: 0o400 }),
  ],
  [
    "an extra directory",
    ({ rootPath }) => mkdirSync(join(rootPath, "unexpected"), { mode: 0o700 }),
  ],
  ["a missing file", ({ entrypoint }) => rmSync(entrypoint)],
  [
    "a missing directory",
    ({ rootPath }) => rmSync(join(rootPath, "role"), { recursive: true }),
  ],
  [
    "a duplicate hard link",
    ({ anchor, entrypoint }) => linkSync(entrypoint, join(anchor, "hard-link")),
  ],
  [
    "a named pipe at an asset path",
    ({ entrypoint }) => replaceWithInventoryFifo(entrypoint),
  ],
  [
    "a symbolic file",
    ({ anchor, entrypoint }) => {
      const target = join(anchor, "file");
      renameSync(entrypoint, target);
      symlinkSync(target, entrypoint);
    },
  ],
  [
    "a symbolic directory",
    ({ anchor, rootPath }) => {
      const target = join(anchor, "directory");
      const directory = join(rootPath, "runtime");
      renameSync(directory, target);
      symlinkSync(target, directory);
    },
  ],
  [
    "an alternate asset spelling",
    ({ entrypoint }) =>
      renameSync(entrypoint, join(dirname(entrypoint), "Index.mjs")),
  ],
  ["a bad file mode", ({ entrypoint }) => chmodSync(entrypoint, 0o600)],
  [
    "a bad directory mode",
    ({ entrypoint }) => chmodSync(dirname(entrypoint), 0o750),
  ],
  ["a bad ancestor mode", ({ installRoot }) => chmodSync(installRoot, 0o720)],
  [
    "an unexpected size",
    ({ entrypoint }) => {
      rmSync(entrypoint);
      writeFileSync(entrypoint, "extra bytes", { mode: 0o400 });
    },
  ],
  [
    "the wrong digest at the expected size",
    ({ entrypoint }) => {
      const bytes = readFileSync(entrypoint);
      bytes[0] = 0;
      rmSync(entrypoint);
      writeFileSync(entrypoint, bytes, { mode: 0o400 });
    },
  ],
];
for (const [problem, change] of inconsistentTrees) {
  it(`refuses a release with ${problem}`, (context) => {
    // Given a private physical tree with one inconsistency
    const fixture = runtimeInventoryFixture(context);
    change(fixture);
    // When observing the release
    const result = readRuntimeInventory(fixture.input);
    // Then no partial facts or error paths are returned
    expect(result).toEqual(unavailable);
  });
}

it("refuses an identically populated root when its physical identity changes", (context) => {
  // Given a replacement directory holding the previous contents
  const { input, rootPath, anchor } = runtimeInventoryFixture(context);
  const previous = join(anchor, "previous");
  renameSync(rootPath, previous);
  mkdirSync(rootPath, { mode: 0o700 });
  for (const entry of readdirSync(previous))
    renameSync(join(previous, entry), join(rootPath, entry));
  // When reading with the original independently held identity
  const result = readRuntimeInventory(input);
  // Then the replacement cannot supply physical evidence
  expect(result).toEqual(unavailable);
});

it("requires a canonical release path, a separate anchor and an excluded project path", (context) => {
  // Given the actual path and inputs with missing, aliased or disallowed custody
  const { input, anchor, installRoot } = runtimeInventoryFixture(context);
  const wrongIdentity = { device: "0", inode: "1" };
  const { custody, ...withoutCustody } = input;
  // When observing with each invalid input
  const results = [
    { ...input, rootPath: input.rootPath + "/" },
    { ...input, rootPath: input.rootPath.replace("/Install/", "/install/") },
    { ...input, rootPath: join(anchor, "missing") },
    { ...input, rootPath: anchor, rootIdentity: custody.anchor.identity },
    { ...input, custody: { ...custody, ownerId: custody.ownerId + 1 } },
    {
      ...input,
      custody: {
        ...custody,
        anchor: { path: anchor, identity: wrongIdentity },
      },
    },
    {
      ...input,
      custody: {
        ...custody,
        projectRoots: [
          { path: installRoot, identity: inventoryIdentity(installRoot) },
        ],
      },
    },
    { ...withoutCustody, custody: undefined },
  ].map(readRuntimeInventory);
  // Then none supplies evidence or a verdict of absence
  expect(results).toEqual(Array(results.length).fill(unavailable));
});

it("refuses direct and ancestral project aliases that resolve into the release", (context) => {
  // Given lexically disjoint paths that alias the installation directory or its contents
  const { input, anchor, installRoot, rootPath } =
    runtimeInventoryFixture(context);
  const alias = join(anchor, "project-alias");
  symlinkSync(installRoot, alias);
  // When the reader checks the exclusions before observing the release
  const results = [
    { path: alias, identity: inventoryIdentity(installRoot) },
    {
      path: join(alias, rootPath.slice(installRoot.length + 1)),
      identity: input.rootIdentity,
    },
  ].map((project) =>
    readRuntimeInventory({
      ...input,
      custody: { ...input.custody, projectRoots: [project] },
    }),
  );
  // Then neither aliased boundary can supply an observation
  expect(results.map(({ kind }) => kind)).toEqual([
    "unavailable",
    "unavailable",
  ]);
});

it("refuses absent or replaced project boundaries", (context) => {
  // Given a held project identity whose path disappears or points to a new directory
  const { input, anchor } = runtimeInventoryFixture(context);
  const project = input.custody.projectRoots[0]!;
  renameSync(project.path, join(anchor, "previous-project"));
  // When each unverified state is read
  const missing = readRuntimeInventory(input);
  mkdirSync(project.path, { mode: 0o700 });
  const replaced = readRuntimeInventory(input);
  // Then neither state is evidence that the project can be excluded
  expect([missing.kind, replaced.kind]).toEqual(["unavailable", "unavailable"]);
});

it("refuses project boundary drift during asset observation", (context) => {
  // Given a canonical excluded project and a real descriptor for an asset
  const { input, entrypoint } = runtimeInventoryFixture(context);
  const project = input.custody.projectRoots[0]!;
  const asset = inventoryIdentity(entrypoint);
  let changed = false;
  // When its metadata changes after the initial project boundary check
  const result = readRuntimeInventory({
    ...input,
    clock: () => {
      if (!changed && hasInventoryDescriptor(asset)) {
        chmodSync(project.path, 0o750);
        changed = true;
      }
      return 1_000;
    },
  });
  // Then the late project boundary check refuses the observation
  expect(changed).toBe(true);
  expect(result.kind).toBe("unavailable");
});

it("refuses invalid catalogs and byte or item budgets before opening any tree descriptor", (context) => {
  // Given strict-invalid, colliding and over-budget authority records
  const { input } = runtimeInventoryFixture(context);
  const { authority } = input;
  const { limits } = authority;
  const before = readdirSync("/dev/fd").length;
  const catalogs = [
    { ...authority, unknown: true },
    { ...authority, assets: [{ ...authority.assets[0]!, path: "../outside" }] },
    { ...authority, assets: [authority.assets[0], authority.assets[0]] },
    {
      ...authority,
      assets: [
        ...authority.assets.slice(0, -1),
        { ...authority.assets[0]!, path: "Runtime/extra" },
      ],
    },
    {
      ...authority,
      assets: [
        ...authority.assets.slice(0, -1),
        { ...authority.assets[0]!, path: "runtime" },
      ],
    },
    { ...authority, limits: { ...limits, maxItems: limits.maxItems - 1 } },
    {
      ...authority,
      limits: { ...limits, maxItemBytes: limits.maxItemBytes - 1 },
    },
    {
      ...authority,
      limits: { ...limits, maxTotalBytes: limits.maxTotalBytes - 1 },
    },
  ];
  // When each catalog is submitted
  let maxOpen = before;
  const results = catalogs.map((catalog) =>
    readRuntimeInventory({
      ...input,
      authority: catalog,
      clock: () => {
        maxOpen = Math.max(maxOpen, readdirSync("/dev/fd").length);
        return 1_000;
      },
    }),
  );
  // Then no observation or open tree handle is seen
  expect(results).toEqual(Array(catalogs.length).fill(unavailable));
  expect(maxOpen).toBe(before);
});

it("refuses a changed ancestor even when the expected release inode survives", (context) => {
  // Given a real directory handle observed while a private ancestor changes
  const { input, installRoot } = runtimeInventoryFixture(context);
  const before = readdirSync("/dev/fd").length;
  let changed = false;
  // When the captured path is scanned
  const result = readRuntimeInventory({
    ...input,
    clock: () => {
      if (!changed && readdirSync("/dev/fd").length > before) {
        chmodSync(installRoot, 0o710);
        changed = true;
      }
      return 1_000;
    },
  });
  // Then the final ancestry recheck rejects the drift and releases the handle
  expect(changed).toBe(true);
  expect(result).toEqual(unavailable);
  expect(readdirSync("/dev/fd")).toHaveLength(before);
});

it("bounds the entire observation and releases a directory handle on expiry", (context) => {
  // Given a trusted clock that expires during real enumeration
  const { input } = runtimeInventoryFixture(context);
  const before = readdirSync("/dev/fd").length;
  let expired = false;
  // When an open tree handle uses up the allowed observation interval
  const result = readRuntimeInventory({
    ...input,
    clock: () => {
      expired ||= readdirSync("/dev/fd").length > before;
      return expired ? 1_101 : 1_000;
    },
  });
  // Then the observation is unavailable and there is no leaked directory handle
  expect(expired).toBe(true);
  expect(result).toEqual(unavailable);
  expect(readdirSync("/dev/fd")).toHaveLength(before);
});

it("releases a file descriptor when the clock expires during a bounded read", (context) => {
  // Given a multi-chunk asset and a clock that expires on its second read checkpoint
  const { input, rootPath } = runtimeInventoryFixture(context);
  const image = inventoryIdentity(join(rootPath, "role/image.tar"));
  let reading = 0;
  // When the reader reaches the next chunk after seeing a live descriptor
  const result = readRuntimeInventory({
    ...input,
    clock: () => {
      if (hasInventoryDescriptor(image)) reading++;
      return reading === 2 ? 1_101 : 1_000;
    },
  });
  // Then it stops the scan without leaking the file handle or returning facts
  expect(reading).toBe(2);
  expect(result).toEqual(unavailable);
  expect(hasInventoryDescriptor(image)).toBe(false);
});

it("refuses a file whose content metadata changes while its descriptor is held", (context) => {
  // Given writable test custody and a still-open file with reviewed bytes
  const { input, entrypoint } = runtimeInventoryFixture(context);
  const entrypointIdentity = inventoryIdentity(entrypoint);
  let changed = false;
  // When a permission change occurs after the immediate descriptor stat
  const result = readRuntimeInventory({
    ...input,
    clock: () => {
      if (!changed && hasInventoryDescriptor(entrypointIdentity)) {
        chmodSync(entrypoint, 0o500);
        changed = true;
      }
      return 1_000;
    },
  });
  // Then the measured bytes cannot hide the metadata drift
  expect(changed).toBe(true);
  expect(result).toEqual(unavailable);
  expect(hasInventoryDescriptor(entrypointIdentity)).toBe(false);
});
