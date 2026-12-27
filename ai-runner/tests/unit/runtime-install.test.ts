import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalRuntimeInstallManifest,
  previewRuntimeInstall,
  runtimeReleaseAuthority,
  verifyRuntimeInstall,
} from "../../src/domain/runtime-install.js";
import {
  runtimeDigest,
  validRuntimeInstallManifest,
} from "../fixtures/runtime-contracts.js";

import { runtimeInstallManifest } from "../../src/domain/runtime-contracts.js";

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

const installRoot = "/owner/runtime";
const sourceRoot = "/distributions/runtime";
const ownerId = 501;
const span = { startedAtMs: 980, observedAtMs: 990 };

function directory(path: string, inode: number, mode: string, uid = ownerId) {
  return {
    path,
    canonicalPath: path,
    ownerId: uid,
    identity: { device: "1", inode: String(inode) },
    kind: "directory",
    mode,
  };
}

function fixture() {
  const manifest = validRuntimeInstallManifest();
  manifest.assets.push(
    { path: "bin/codex", digest: runtimeDigest("1"), mode: "0500" },
    { path: "role/image.tar", digest: runtimeDigest("3"), mode: "0400" },
  );
  // This vector has recursively sorted keys and retains the declared asset order.
  const sorted = {
    assets: manifest.assets.map(({ digest, mode, path }) => ({
      digest,
      mode,
      path,
    })),
    compositionRoot: manifest.compositionRoot,
    entrypoint: manifest.entrypoint,
    nativeRuntime: {
      cliDigest: manifest.nativeRuntime.cliDigest,
      cliVersion: manifest.nativeRuntime.cliVersion,
      imageId: manifest.nativeRuntime.imageId,
      sdkVersion: manifest.nativeRuntime.sdkVersion,
    },
    supervisor: manifest.supervisor,
    version: manifest.version,
  };
  const manifestJson = JSON.stringify(sorted);
  manifest.packageDigest = "sha256:" + sha256(manifestJson);
  const releasePath = installRoot + "/" + manifest.packageDigest;
  const assets = manifest.assets.map((asset, index) => ({
    ...asset,
    sizeBytes: index + 10,
  }));
  const closure = [
    {
      path: "runtime/index.mjs",
      imports: [
        {
          kind: "local",
          specifier: "./worker.mjs",
          path: "runtime/worker.mjs",
        },
        { kind: "node-builtin", specifier: "node:crypto" },
      ],
    },
    { path: "runtime/worker.mjs", imports: [] },
    { path: "bin/supervisor", imports: [] },
  ];
  const platform = {
    host: "darwin/arm64",
    role: "linux/arm64",
    nodeVersion: "26.15.1",
  };
  const authority = {
    version: 1,
    packageDigest: manifest.packageDigest,
    limits: {
      maxItems: 5,
      maxItemBytes: 14,
      maxTotalBytes: 60,
      maxObservationMs: 20,
    },
    assets,
    closure,
    platform,
    nativeAssets: {
      sdk: "runtime/index.mjs",
      cli: "bin/codex",
      image: "role/image.tar",
    },
  };
  const inventory = (path: string, base: number) => ({
    manifest: structuredClone(manifest),
    span: { ...span },
    root: directory(path, base, "0500"),
    directories: ["bin", "role", "runtime"].map((relative, index) => ({
      ...directory(path + "/" + relative, base + 1 + index, "0500"),
      path: relative,
    })),
    files: assets.map((asset, index) => ({
      ...asset,
      canonicalPath: path + "/" + asset.path,
      kind: "regular",
      ownerId,
      identity: { device: "1", inode: String(base + 10 + index) },
      linkCount: 1,
    })),
    closure: structuredClone(closure),
    platform: { ...platform },
    nativeRuntime: { ...manifest.nativeRuntime },
    nativeAssets: { ...authority.nativeAssets },
  });
  const request = {
    version: 1,
    packageDigest: manifest.packageDigest,
    installRoot,
  };
  const evidence = {
    nowMs: 1000,
    authority: { span: { ...span }, record: authority },
    custody: {
      span: { ...span },
      ownerId,
      ancestors: [
        directory("/", 1, "0755", 0),
        directory("/owner", 2, "0711"),
        directory(installRoot, 3, "0700"),
      ],
      protectedRoots: {
        repositories: ["/repos/project"],
        worktrees: ["/jobs/worktree"],
        projections: ["/jobs/projection"],
        stores: ["/owner/store"],
        sources: [sourceRoot],
      },
    },
    source: inventory(sourceRoot, 100),
    destination: { kind: "missing", path: releasePath, span: { ...span } },
  };
  const destination = {
    kind: "present",
    inventory: inventory(releasePath, 200),
  };
  return { request, evidence, destination, manifest, manifestJson };
}

describe("runtime release identity and preview", () => {
  it("uses the reviewed canonical package digest without modifying the v1 manifest", () => {
    // given: the reviewed vector and the same fields supplied in another order
    const { manifest, manifestJson } = fixture();
    const reordered = {
      ...manifest,
      packageDigest: runtimeDigest("0"),
      entrypoint: manifest.entrypoint,
      assets: manifest.assets.map(({ mode, path, digest }) => ({
        mode,
        path,
        digest,
      })),
    };
    // when: both are encoded
    // then: only the self digest is excluded, while array order is significant
    expect(
      canonicalRuntimeInstallManifest(runtimeInstallManifest.parse(manifest)),
    ).toBe(manifestJson);
    expect(
      canonicalRuntimeInstallManifest(runtimeInstallManifest.parse(reordered)),
    ).toBe(manifestJson);
    expect(
      canonicalRuntimeInstallManifest(
        runtimeInstallManifest.parse({
          ...manifest,
          assets: [...manifest.assets].reverse(),
        }),
      ),
    ).not.toBe(manifestJson);
  });

  it("previews a new release at the exact reviewed limits without authority or effects", () => {
    // given: independent catalog, private root, complete source and an absent destination
    const { request, evidence } = fixture();
    const original = structuredClone(evidence);
    const hash = vi.fn(sha256);
    const forbidden = vi.fn(() => {
      throw new Error("unexpected effect");
    });
    Object.defineProperty(evidence, "credentials", { get: forbidden });
    Object.defineProperty(evidence, "publish", { get: forbidden });
    // when: the runtime release is previewed
    const result = previewRuntimeInstall(request, evidence, hash);
    // then: it returns a frozen observational result and leaves supplied facts alone
    expect(result).toMatchObject({
      kind: "previewed",
      disposition: "new",
      previewId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      release: {
        packageDigest: request.packageDigest,
        path: evidence.destination.path,
        observedPath: sourceRoot,
      },
    });
    if (result.kind !== "previewed") throw new Error("expected preview");
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.release)).toBe(true);
    expect(Object.isFrozen(result.release.platform)).toBe(true);
    expect(evidence).toEqual(original);
    expect(Object.isFrozen(evidence.source.files[0])).toBe(false);
    expect(hash).toHaveBeenCalledWith(fixture().manifestJson);
    expect(forbidden).toHaveBeenCalledTimes(0);
  });

  it("binds the whole catalog, exact source and install custody into the preview", () => {
    // given: different approved limits, a different source inode and a new root inode
    const first = fixture();
    const record = fixture();
    record.evidence.authority.record.limits.maxTotalBytes++;
    const source = fixture();
    source.evidence.source.root.identity.inode = "900";
    const custody = fixture();
    custody.evidence.custody.ancestors[2]!.identity.inode = "901";
    const freshRead = fixture();
    freshRead.evidence.nowMs++;
    freshRead.evidence.source.span.startedAtMs++;
    freshRead.evidence.authority.span.startedAtMs++;
    freshRead.evidence.custody.span.startedAtMs++;
    freshRead.evidence.destination.span.startedAtMs++;
    // when: each matching observation is previewed
    const outcomes = [first, record, source, custody, freshRead].map(
      ({ request, evidence }) =>
        previewRuntimeInstall(request, evidence, sha256),
    );
    // then: changed evidence changes the preview identity and a fresh re-read can match it
    const keys = outcomes.map((outcome) => {
      if (outcome.kind !== "previewed") throw new Error("expected preview");
      return outcome.previewId;
    });
    expect(new Set(keys.slice(0, 4)).size).toBe(4);
    expect(keys[4]).toBe(keys[0]);
  });

  it("verifies and previews an identical installed release without inspecting source", () => {
    // given: a complete installed release and no available source bundle
    const { request, evidence, destination } = fixture();
    const forbidden = vi.fn(() => {
      throw new Error("unexpected source read");
    });
    const input = {
      ...evidence,
      destination,
      get source() {
        return forbidden();
      },
    };
    // when: the installed release is verified and previewed
    const verified = verifyRuntimeInstall(request, input, sha256);
    const preview = previewRuntimeInstall(request, input, sha256);
    // then: both report the same verified installed identity without a new install
    expect(verified).toMatchObject({
      kind: "verified",
      release: {
        path: evidence.destination.path,
        observedPath: evidence.destination.path,
      },
    });
    expect(preview).toMatchObject({
      kind: "previewed",
      disposition: "existing",
    });
    if (verified.kind !== "verified" || preview.kind !== "previewed")
      throw new Error("expected installed verification and preview");
    expect(preview.release).toEqual(verified.release);
    expect(forbidden).toHaveBeenCalledTimes(0);
  });

  it("verifies an installed release under a read-only private owner root", () => {
    // given: an installed release in a root the owner has made read-only
    const { request, evidence, destination } = fixture();
    evidence.custody.ancestors[2]!.mode = "0500";
    // when/then: reads succeed and a proposal that would need to stage there is rejected
    expect(
      verifyRuntimeInstall(request, { ...evidence, destination }, sha256),
    ).toMatchObject({
      kind: "verified",
    });
    expect(previewRuntimeInstall(request, evidence, sha256)).toEqual({
      kind: "rejected",
      reason: "unsafe-install-root",
    });
  });

  it("requires an independent authority before hashing or inspecting a release", () => {
    // given: a supplied manifest and custody without an authenticated catalog
    const { request, evidence } = fixture();
    const hash = vi.fn(sha256);
    // when/then: absence rejects before computing a release identity
    expect(
      previewRuntimeInstall(request, { ...evidence, authority: null }, hash),
    ).toEqual({
      kind: "rejected",
      reason: "invalid-authority",
    });
    expect(hash).toHaveBeenCalledTimes(0);
  });

  it("requires installed evidence for verification even when the source matches", () => {
    // given: the source matches and the destination is missing
    const { request, evidence } = fixture();
    // when/then: installed verification reports absence and preview reports a new release
    expect(verifyRuntimeInstall(request, evidence, sha256)).toEqual({
      kind: "rejected",
      reason: "destination-missing",
    });
    expect(
      previewRuntimeInstall(request, { ...evidence, source: null }, sha256),
    ).toEqual({
      kind: "rejected",
      reason: "unverified-source",
    });
  });

  it("strictly decodes the separate immutable authority record", () => {
    // given: a catalog known by the trusted reader
    const { record } = fixture().evidence.authority;
    // when: it is decoded
    const approved = runtimeReleaseAuthority.parse(record);
    // then: the full authority is immutable and unknown fields or versions reject
    expect(approved).toEqual(record);
    expect(Object.isFrozen(approved.assets[0])).toBe(true);
    expect(Object.isFrozen(approved.closure[0]?.imports[0])).toBe(true);
    expect(Object.isFrozen(approved.limits)).toBe(true);
    expect(
      runtimeReleaseAuthority.safeParse({ ...record, version: 2 }).success,
    ).toBe(false);
    expect(
      runtimeReleaseAuthority.safeParse({ ...record, credential: "unused" })
        .success,
    ).toBe(false);
  });

  it.each([
    ["zero item count", "maxItems", 0],
    ["unbounded item size", "maxItemBytes", Infinity],
    ["nonintegral byte bound", "maxTotalBytes", 1.5],
    ["unsafe duration", "maxObservationMs", Number.MAX_SAFE_INTEGER + 1],
  ] as const)(
    "rejects an invalid catalog limit for %s",
    (_description, key, value) => {
      // given: invalid review limits
      const { request, evidence } = fixture();
      evidence.authority.record.limits[key] = value;
      // when/then: the invalid authority cannot result in a preview
      expect(previewRuntimeInstall(request, evidence, sha256)).toEqual({
        kind: "rejected",
        reason: "invalid-authority",
      });
    },
  );

  it.each([
    ["maxItems", 4],
    ["maxItemBytes", 13],
    ["maxTotalBytes", 59],
  ] as const)("rejects an inventory over %s", (key, value) => {
    // given: the catalog inventory no longer fits an approved budget
    const { request, evidence } = fixture();
    evidence.authority.record.limits[key] = value;
    // when/then: no usable release identity is returned
    expect(previewRuntimeInstall(request, evidence, sha256)).toEqual({
      kind: "rejected",
      reason: "limits-exceeded",
    });
  });
});

type Fixture = ReturnType<typeof fixture>;
type Change = (data: Fixture) => void;

describe("runtime install decision rejections", () => {
  it.each<[string, string, Change]>([
    [
      "selected package differs from the catalog",
      "release-mismatch",
      ({ request }) => {
        request.packageDigest = runtimeDigest("9");
      },
    ],
    [
      "manifest digest is self-asserted",
      "release-mismatch",
      ({ evidence }) => {
        evidence.source.manifest.assets.reverse();
      },
    ],
    [
      "unreviewed manifest property",
      "invalid-observations",
      ({ evidence }) => {
        Object.assign(evidence.source.manifest, { activation: true });
      },
    ],
    [
      "catalog asset mode differs from the manifest",
      "release-mismatch",
      ({ evidence }) => {
        evidence.authority.record.assets[0]!.mode = "0500";
      },
    ],
    [
      "fresh evidence outside the capture window",
      "stale-evidence",
      ({ evidence }) => {
        evidence.nowMs++;
      },
    ],
    [
      "stale authority",
      "stale-evidence",
      ({ evidence }) => {
        evidence.authority.span.startedAtMs--;
      },
    ],
    [
      "stale root custody",
      "stale-evidence",
      ({ evidence }) => {
        evidence.custody.span.startedAtMs--;
      },
    ],
    [
      "stale destination absence",
      "stale-evidence",
      ({ evidence }) => {
        evidence.destination.span.startedAtMs--;
      },
    ],
    [
      "stale recorded bundle",
      "stale-evidence",
      ({ evidence }) => {
        evidence.source.span.startedAtMs--;
      },
    ],
    [
      "future observation",
      "stale-evidence",
      ({ evidence }) => {
        evidence.source.span.observedAtMs = evidence.nowMs + 1;
      },
    ],
    [
      "absolute but noncanonical request",
      "invalid-command",
      ({ request }) => {
        request.installRoot = "/owner/./runtime";
      },
    ],
    [
      "root directory aliases its canonical path",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ancestors[2]!.canonicalPath = "/other/runtime";
      },
    ],
    [
      "ancestor is not a real directory",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ancestors[1]!.kind = "symlink";
      },
    ],
    [
      "ancestor is writable by other users",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ancestors[1]!.mode = "1777";
      },
    ],
    [
      "root is shared",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ancestors[2]!.mode = "0755";
      },
    ],
    [
      "owner differs",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ownerId = 502;
      },
    ],
    [
      "ancestor evidence is incomplete",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.ancestors.splice(1, 1);
      },
    ],
    [
      "repository contains root",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.protectedRoots.repositories.push("/owner");
      },
    ],
    [
      "root overlaps a differently cased worktree",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.protectedRoots.worktrees.push("/OWNER/RUNTIME/sub");
      },
    ],
    [
      "root overlaps a projection",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.protectedRoots.projections.push(installRoot);
      },
    ],
    [
      "root overlaps store",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.protectedRoots.stores.push(installRoot);
      },
    ],
    [
      "root overlaps source",
      "unsafe-install-root",
      ({ evidence }) => {
        evidence.custody.protectedRoots.sources.push(installRoot);
      },
    ],
    [
      "destination is uncertain",
      "unknown-destination",
      ({ evidence }) => {
        evidence.destination.kind = "unknown";
      },
    ],
    [
      "destination absence observed at another path",
      "unknown-destination",
      ({ evidence }) => {
        evidence.destination.path += ".other";
      },
    ],
    [
      "source scope is unapproved",
      "unverified-source",
      ({ evidence }) => {
        evidence.custody.protectedRoots.sources = ["/elsewhere"];
      },
    ],
    [
      "source root is a symlink",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.root.kind = "symlink";
      },
    ],
    [
      "absolute observed file path escapes",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[0]!.canonicalPath = "/other/index.mjs";
      },
    ],
    [
      "duplicate observed path",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[1]!.path = evidence.source.files[0]!.path;
      },
    ],
    [
      "case collision",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[1]!.path = "runtime/INDEX.mjs";
        evidence.source.files[1]!.canonicalPath =
          sourceRoot + "/runtime/INDEX.mjs";
      },
    ],
    [
      "file and directory collide",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.directories[0]!.path = "bin/codex";
        evidence.source.directories[0]!.canonicalPath =
          sourceRoot + "/bin/codex";
      },
    ],
    [
      "unlisted directory is present",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.directories.push({
          ...directory(sourceRoot + "/extra", 180, "0700"),
          path: "extra",
        });
      },
    ],
    [
      "directory evidence is incomplete",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.directories.pop();
      },
    ],
    [
      "unlisted file replaces a reviewed path",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[1]!.path = "runtime/extra.mjs";
        evidence.source.files[1]!.canonicalPath =
          sourceRoot + "/runtime/extra.mjs";
      },
    ],
    [
      "missing file",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files.pop();
      },
    ],
    [
      "unlisted file appended",
      "limits-exceeded",
      ({ evidence }) => {
        evidence.source.files.push({
          ...evidence.source.files[0]!,
          path: "extra",
        });
      },
    ],
    [
      "executable mode changed",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[0]!.mode = "0500";
      },
    ],
    [
      "file is writable",
      "unsafe-inventory",
      ({ evidence }) => {
        Object.assign(evidence.source.files[0]!, { mode: "0600" });
      },
    ],
    [
      "file belongs to someone else",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[0]!.ownerId++;
      },
    ],
    [
      "file is a symlink",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[0]!.kind = "symlink";
      },
    ],
    [
      "file is special",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[0]!.kind = "special";
      },
    ],
    [
      "file has an alias",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[0]!.linkCount = 2;
      },
    ],
    [
      "same file identity under two names",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.files[1]!.identity = evidence.source.files[0]!.identity;
      },
    ],
    [
      "source root aliases selected custody",
      "unsafe-inventory",
      ({ evidence }) => {
        evidence.source.root.identity = evidence.custody.ancestors[2]!.identity;
      },
    ],
    [
      "file size drift",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[0]!.sizeBytes--;
      },
    ],
    [
      "file digest drift",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[1]!.digest = runtimeDigest("9");
      },
    ],
    [
      "native SDK digest drift",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[0]!.digest = runtimeDigest("8");
      },
    ],
    [
      "native CLI digest drift",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[3]!.digest = runtimeDigest("8");
      },
    ],
    [
      "image archive digest drift",
      "inventory-mismatch",
      ({ evidence }) => {
        evidence.source.files[4]!.digest = runtimeDigest("8");
      },
    ],
    [
      "different SDK version",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeRuntime.sdkVersion = "1.0.0";
      },
    ],
    [
      "different CLI version",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeRuntime.cliVersion = "1.0.0";
      },
    ],
    [
      "different native CLI digest",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeRuntime.cliDigest = runtimeDigest("9");
      },
    ],
    [
      "CLI resolved to a different file",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeAssets.cli = "bin/supervisor";
      },
    ],
    [
      "SDK resolved to a different file",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeAssets.sdk = "runtime/worker.mjs";
      },
    ],
    [
      "image resolved to a different file",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeAssets.image = "runtime/worker.mjs";
      },
    ],
    [
      "different image ID",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.nativeRuntime.imageId = runtimeDigest("9");
      },
    ],
    [
      "different host",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.platform.host = "darwin/amd64";
      },
    ],
    [
      "different role platform",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.platform.role = "linux/amd64";
      },
    ],
    [
      "different Node version",
      "platform-mismatch",
      ({ evidence }) => {
        evidence.source.platform.nodeVersion = "26.15.0";
      },
    ],
    [
      "closure differs from review",
      "closure-mismatch",
      ({ evidence }) => {
        evidence.source.closure[0]!.imports.pop();
      },
    ],
    [
      "closure references an unshipped file",
      "closure-mismatch",
      ({ evidence }) => {
        evidence.authority.record.closure[0]!.imports[0] = {
          kind: "local",
          specifier: "./missing.mjs",
          path: "runtime/missing.mjs",
        };
        evidence.source.closure = structuredClone(
          evidence.authority.record.closure,
        );
      },
    ],
    [
      "closure omits a root",
      "closure-mismatch",
      ({ evidence }) => {
        evidence.authority.record.closure.pop();
        evidence.source.closure.pop();
      },
    ],
    [
      "closure uses a package resolver",
      "invalid-authority",
      ({ evidence }) => {
        evidence.authority.record.closure[0]!.imports[0]!.specifier =
          "package/worker";
      },
    ],
    [
      "closure escapes the release",
      "closure-mismatch",
      ({ evidence }) => {
        evidence.authority.record.closure[0]!.imports[0]!.specifier =
          "../../worker.mjs";
      },
    ],
  ])("rejects %s", (_description, reason, change) => {
    // given: one changed request or independently observed fact
    const data = fixture();
    change(data);
    // when: the changed release is previewed
    const result = previewRuntimeInstall(data.request, data.evidence, sha256);
    // then: the decision returns only a frozen refusal
    expect(result).toEqual({ kind: "rejected", reason });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("does not replace a corrupt or differently owned existing release with a new one", () => {
    // given: a clean source with an existing corrupt destination
    const { request, evidence, destination } = fixture();
    destination.inventory.files[0]!.digest = runtimeDigest("9");
    const input = { ...evidence, destination };
    // when/then: verification and preview reject the existing content
    expect(verifyRuntimeInstall(request, input, sha256)).toEqual({
      kind: "rejected",
      reason: "inventory-mismatch",
    });
    expect(previewRuntimeInstall(request, input, sha256)).toEqual({
      kind: "rejected",
      reason: "inventory-mismatch",
    });
    // and: an unexpected owner independently blocks it
    destination.inventory.root.ownerId++;
    expect(previewRuntimeInstall(request, input, sha256)).toEqual({
      kind: "rejected",
      reason: "unsafe-inventory",
    });
  });
});
