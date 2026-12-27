import { describe, expect, it, vi } from "vitest";
import {
  canonicalJvmProvisionAuthority,
  canonicalJvmProvisionPins,
  canonicalJvmUpstreamMap,
  jvmProvisionAuthority,
  jvmUpstreamMap,
  prepareJvmSourceBlobs,
  type JvmProvisionAuthority,
  type JvmUpstreamMap,
} from "../../../src/domain/delivery/jvm-provision.js";
import { canonicalJvmProvision } from "../../../src/domain/delivery/jvm-selection.js";
import { jvmProvisionManifest } from "../../../src/domain/jvm-contracts.js";
import {
  jvmDigest,
  jvmProvisionManifestFixture,
} from "../../fixtures/jvm-contracts.js";
import { sha256 } from "./jvm-selection-fixture.js";

type Fixture<T> = T extends object
  ? { -readonly [K in keyof T]: Fixture<T[K]> }
  : T;

const digest = (value: string) => `sha256:${sha256(value)}`;
const mavenRoot = "https://repo.maven.apache.org/maven2/";
const releaseRoot = "https://downloads.vendor.com/releases/";
const inputRevision = "a".repeat(40);
const planRef = jvmDigest("b");

function fixture() {
  const manifest = jvmProvisionManifestFixture();
  manifest.origins.push(releaseRoot);
  for (const item of manifest.inventory.slice(2)) {
    item.origin = `${releaseRoot}${item.id}/${item.version}/archive.tar`;
  }
  manifest.inventory.push({
    id: "local-seed",
    version: "1.0",
    kind: "cache-seed",
    path: "cache/seed.tar",
    digest: jvmDigest("f"),
    origin: `${releaseRoot}provenance/seed`,
    requires: ["app-core", "gradle"],
  });
  const parsed = jvmProvisionManifest.parse(manifest);
  const upstreams: Fixture<JvmUpstreamMap> = {
    kind: "jvm-upstream-map",
    version: 1,
    repositories: [
      { id: "central", kind: "maven", root: mavenRoot },
      {
        id: "vendor",
        kind: "release",
        root: releaseRoot,
        layout: { kind: "name-version-directory" },
      },
    ],
    items: parsed.inventory.map(({ origin, requires, ...rest }, index) => {
      const item = { ...rest, requires: [...requires] };
      if (index < 2) {
        return {
          ...item,
          source: {
            kind: "maven",
            repositoryId: "central",
            artifactPath: origin.slice(mavenRoot.length),
            coordinates: {
              group: "org.example",
              artifact: index === 0 ? "engine" : "core",
              version: item.version,
              extension: "jar",
            },
            bytes: 11 + index,
          },
        };
      }
      if (item.kind === "cache-seed") {
        return {
          ...item,
          source: {
            kind: "derived",
            repositoryId: "vendor",
            artifactPath: "provenance/seed",
          },
        };
      }
      return {
        ...item,
        source: {
          kind: "release",
          repositoryId: "vendor",
          artifactPath: origin.slice(releaseRoot.length),
          release: {
            name: item.id,
            version: item.version,
            asset: "archive.tar",
          },
          bytes: 11 + index,
        },
      };
    }),
  };
  const command = { mode: "preview", planRef, inputRevision, manifest };
  manifest.pins.dependencySnapshotDigest = digest(
    canonicalJvmProvision(parsed),
  );
  const approval: Fixture<JvmProvisionAuthority> = {
    kind: "jvm-provision-authority",
    version: 1,
    planRef,
    inputRevision,
    snapshotDigest: manifest.pins.dependencySnapshotDigest,
    sourcePinsDigest: digest(canonicalJvmProvisionPins(parsed.pins)),
    upstreamMapVersion: 1,
    upstreamMapDigest: digest(canonicalJvmUpstreamMap(upstreams)),
    inventoryIds: manifest.inventory.map(({ id }) => id),
    sourceRoots: [...manifest.origins],
    limits: {
      maxItems: 6,
      maxBlobBytes: 15,
      maxTotalBytes: 65,
      maxSeconds: 30,
    },
  };
  const { dependencySnapshotDigest: _, ...pins } = manifest.pins;
  const project = {
    inputRevision,
    pins: structuredClone(pins),
    inputs: structuredClone(manifest.inputs),
  };
  const present = upstreams.items.flatMap(({ digest, source }) =>
    source.kind === "derived"
      ? []
      : [
          {
            kind: "present",
            digest,
            observedDigest: digest,
            bytes: source.bytes,
          },
        ],
  );
  const missing = present.map(({ digest }) => ({ kind: "missing", digest }));
  const trusted = { approval, upstreams, project, blobs: missing };
  return { command, trusted, present, missing };
}

function reviseReviewedSnapshot(f: ReturnType<typeof fixture>) {
  const { manifest } = f.command;
  const { approval, upstreams } = f.trusted;
  manifest.pins.dependencySnapshotDigest = digest(
    canonicalJvmProvision(jvmProvisionManifest.parse(manifest)),
  );
  approval.snapshotDigest = manifest.pins.dependencySnapshotDigest;
  approval.upstreamMapDigest = digest(canonicalJvmUpstreamMap(upstreams));
}

function versionDirectoryFixture(assetDirectory = "binaries") {
  const f = fixture();
  const root = "https://downloads.vendor.com/temurin/releases/";
  const item = f.command.manifest.inventory[2]!;
  const reviewed = f.trusted.upstreams.items[2]!;
  const { source } = reviewed;
  if (source.kind !== "release") throw new Error("Expected release artifact");
  f.trusted.upstreams.repositories.push({
    id: "temurin-releases",
    kind: "release",
    root,
    layout: {
      kind: "version-directory",
      releaseName: "temurin",
      versionPrefix: "jdk-",
      assetDirectory,
    },
  });
  f.command.manifest.origins.push(root);
  f.trusted.approval.sourceRoots.push(root);
  const path = `jdk-${item.version}/${assetDirectory}/archive.tar`;
  item.origin = root + path;
  source.repositoryId = "temurin-releases";
  source.artifactPath = path;
  reviseReviewedSnapshot(f);
  return { ...f, jdkUrl: item.origin, jdkRelease: source.release };
}

describe("JVM source blob preview and verification", () => {
  it("binds a deterministic, immutable preview to the reviewed snapshot and source scope", () => {
    // given: an approved mixed inventory and two locally verified objects
    const f = fixture();
    const blobs = [...f.present.slice(0, 2), ...f.missing.slice(2)];
    const trusted = { ...f.trusted, blobs };
    const before = structuredClone({ command: f.command, trusted });

    // when: order of independent object observations differs across previews
    const outcome = prepareJvmSourceBlobs(f.command, trusted, sha256);
    const replay = prepareJvmSourceBlobs(
      f.command,
      { ...trusted, blobs: [...blobs].reverse() },
      sha256,
    );

    // then: only unique missing source bytes are listed and evidence is deeply frozen
    expect(outcome).toMatchObject({
      kind: "previewed",
      authorityDigest: digest(canonicalJvmProvisionAuthority(trusted.approval)),
      snapshotDigest: trusted.approval.snapshotDigest,
      inputRevision,
      missingBytes: 42,
      missingBlobs: [
        {
          digest: jvmDigest("0"),
          bytes: 13,
          url: `${releaseRoot}temurin/27.0.1+2/archive.tar`,
        },
        { digest: jvmDigest("1"), bytes: 14 },
        { digest: jvmDigest("d"), bytes: 15 },
      ],
    });
    expect(outcome).toEqual(replay);
    expect(outcome.kind).toBe("previewed");
    if (outcome.kind !== "previewed") return;
    expect(outcome.collection).toHaveLength(5);
    expect(
      outcome.collection.find(({ digest }) => digest === jvmDigest("e")),
    ).toMatchObject({
      bytes: 11,
      url: `${mavenRoot}org/example/engine/6.1.3/engine-6.1.3.jar`,
    });
    expect(Object.isFrozen(outcome)).toBe(true);
    expect(Object.isFrozen(outcome.collection)).toBe(true);
    expect(Object.isFrozen(outcome.missingBlobs[0]?.inventoryIds)).toBe(true);
    expect({ command: f.command, trusted }).toEqual(before);
    expect(Object.isFrozen(trusted.approval)).toBe(false);
  });

  it("verifies a complete source collection and refuses a missing object in verify mode", () => {
    // given: the same approved collection with complete or incomplete observations
    const f = fixture();
    const command = { ...f.command, mode: "verify" };

    // when: verification receives those independent observations
    const verified = prepareJvmSourceBlobs(
      command,
      { ...f.trusted, blobs: f.present },
      sha256,
    );
    const incomplete = prepareJvmSourceBlobs(command, f.trusted, sha256);

    // then: verification requires every source object without asserting the derived cache exists
    expect(verified).toMatchObject({
      kind: "verified",
      inputRevision,
      totalBytes: 65,
    });
    expect(incomplete).toEqual({
      kind: "rejected",
      reason: "incomplete-collection",
    });
  });

  it("keeps exact Maven classifiers and extensions and deduplicates identical source bytes", () => {
    // given: two independently reviewed coordinates served as the same object
    const f = fixture();
    const [engine, core] = f.command.manifest.inventory;
    const reviewed = f.trusted.upstreams.items[1]!;
    if (reviewed.source.kind !== "maven")
      throw new Error("Expected Maven coordinate");
    const artifactPath =
      "org/example/core/1.2.3/core-1.2.3-linux-x86_64.tar.gz";
    Object.assign(core!, {
      digest: engine!.digest,
      origin: mavenRoot + artifactPath,
    });
    reviewed.digest = engine!.digest;
    reviewed.source = {
      ...reviewed.source,
      artifactPath,
      coordinates: {
        ...reviewed.source.coordinates,
        classifier: "linux-x86_64",
        extension: "tar.gz",
      },
      bytes: 11,
    };
    f.trusted.blobs.splice(1, 1);
    reviseReviewedSnapshot(f);

    // when: the missing collection is previewed once
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the approved source chosen for the duplicate is deterministic
    expect(outcome).toMatchObject({
      kind: "previewed",
      missingBytes: 53,
      missingBlobs: expect.arrayContaining([
        {
          digest: engine!.digest,
          bytes: 11,
          repositoryId: "central",
          artifactPath,
          url: mavenRoot + artifactPath,
          inventoryIds: ["app-core", "app-engine"],
        },
      ]),
    });
  });

  it("rejects conflicting lengths for a repeated content digest", () => {
    // given: two reviewed coordinates agree on the content digest and disagree on size
    const f = fixture();
    const shared = f.command.manifest.inventory[0]!.digest;
    f.command.manifest.inventory[1]!.digest = shared;
    f.trusted.upstreams.items[1]!.digest = shared;
    f.trusted.blobs.splice(1, 1);
    reviseReviewedSnapshot(f);

    // when: a collection would deduplicate the two claims
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: conflicting content evidence rejects
    expect(outcome).toEqual({ kind: "rejected", reason: "inventory-mismatch" });
  });

  it("validates strict immutable versioned provenance records separately from the manifest", () => {
    // given: reviewed authority and upstream facts
    const { approval, upstreams } = fixture().trusted;

    // when: the reader decodes them or receives extra fields or an unsupported version
    const decodedApproval = jvmProvisionAuthority.parse(approval);
    const decodedUpstreams = jvmUpstreamMap.parse(upstreams);
    const extra = jvmProvisionAuthority.safeParse({
      ...approval,
      authorizedFetch: true,
    });
    const future = jvmUpstreamMap.safeParse({ ...upstreams, version: 2 });

    // then: decoding preserves stable canonical identity and freezes nested records
    expect(canonicalJvmProvisionAuthority(decodedApproval)).toBe(
      canonicalJvmProvisionAuthority(approval),
    );
    expect(canonicalJvmUpstreamMap(decodedUpstreams)).toBe(
      canonicalJvmUpstreamMap(upstreams),
    );
    expect(Object.isFrozen(decodedApproval.limits)).toBe(true);
    expect(Object.isFrozen(decodedUpstreams.items[0]!.source)).toBe(true);
    expect(extra.success).toBe(false);
    expect(future.success).toBe(false);
  });

  it("rejects a request for an effect without hashing or touching trusted facts", () => {
    // given: a caller attempting to turn a preview into a fetch request
    const f = fixture();
    const hash = vi.fn(sha256);
    const readApproval = vi.fn(() => f.trusted.approval);
    const callerFacts = {
      ...f.trusted,
      get approval() {
        return readApproval();
      },
    };

    // when: the unsupported mode reaches the decision
    const outcome = prepareJvmSourceBlobs(
      { ...f.command, mode: "fetch" },
      callerFacts,
      hash,
    );

    // then: validation refuses the command before calling collaborators
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-command" });
    expect(readApproval).not.toHaveBeenCalled();
    expect(hash).not.toHaveBeenCalled();
  });

  it("rejects internally consistent but unapproved manifest changes", () => {
    // given: an edited manifest that supplies its own recomputed digest
    const f = fixture();
    f.command.manifest.inventory[0]!.version = "6.2.0";
    f.command.manifest.pins.dependencySnapshotDigest = digest(
      canonicalJvmProvision(jvmProvisionManifest.parse(f.command.manifest)),
    );

    // when: the trusted approval still refers to the previous snapshot
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the claim cannot establish the approved identity
    expect(outcome).toEqual({ kind: "rejected", reason: "snapshot-mismatch" });
  });

  it.each([
    ["absent authority", { approval: undefined }, "invalid-authority"],
    ["untrusted map", { upstreams: undefined }, "invalid-authority"],
    ["absent object facts", { blobs: undefined }, "invalid-blob-observation"],
    ["absent project facts", { project: undefined }, "stale-inputs"],
  ])("fails closed with %s", (_label, change, reason) => {
    // given: the claimed manifest and a missing trusted input
    const f = fixture();

    // when: planning uses those available facts
    const outcome = prepareJvmSourceBlobs(
      f.command,
      { ...f.trusted, ...change },
      sha256,
    );

    // then: the missing fact cannot yield a preview
    expect(outcome).toEqual({ kind: "rejected", reason });
  });

  it("rejects foreign plan and revision before hashing or inspecting later observations", () => {
    // given: a foreign command and independent local approval
    const f = fixture();
    const hash = vi.fn(sha256);

    // when: plan or input revision changes on the claim
    const foreign = prepareJvmSourceBlobs(
      { ...f.command, planRef: jvmDigest("a") },
      f.trusted,
      hash,
    );
    const stale = prepareJvmSourceBlobs(
      { ...f.command, inputRevision: "b".repeat(40) },
      f.trusted,
      hash,
    );

    // then: both reject before any downstream call
    expect(foreign).toEqual({ kind: "rejected", reason: "approval-mismatch" });
    expect(stale).toEqual(foreign);
    expect(hash).not.toHaveBeenCalled();
  });

  it("rejects a swapped independently shaped upstream map", () => {
    // given: the reviewed source release moves after approval
    const f = fixture();
    f.trusted.upstreams.items.reverse();

    // when: the upstream map is supplied against the original digest
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the identity of the complete map must match
    expect(outcome).toEqual({
      kind: "rejected",
      reason: "upstream-map-mismatch",
    });
  });

  it.each([
    [
      "new descriptor",
      (f) => {
        f.trusted.project.inputs.push({
          path: "child/pom.xml",
          digest: jvmDigest("b"),
        });
      },
      "stale-inputs",
    ],
    [
      "changed descriptor",
      (f) => {
        f.trusted.project.inputs[0]!.digest = jvmDigest("a");
      },
      "stale-inputs",
    ],
    [
      "changed input revision",
      (f) => {
        f.trusted.project.inputRevision = "b".repeat(40);
      },
      "stale-inputs",
    ],
    [
      "different platform",
      (f) => {
        Object.assign(f.trusted.project.pins, { platform: "linux/arm64" });
      },
      "pins-mismatch",
    ],
    [
      "different JDK distribution",
      (f) => {
        f.trusted.project.pins.jdk.distributionDigest = jvmDigest("a");
      },
      "pins-mismatch",
    ],
    [
      "different tool distribution",
      (f) => {
        f.trusted.project.pins.buildTool.distributionDigest = jvmDigest("a");
      },
      "pins-mismatch",
    ],
    [
      "different checker image",
      (f) => {
        f.trusted.project.pins.imageId = jvmDigest("f");
      },
      "pins-mismatch",
    ],
    [
      "different harness",
      (f) => {
        f.trusted.project.pins.harnessDigest = jvmDigest("a");
      },
      "pins-mismatch",
    ],
    [
      "different fixture image",
      (f) => {
        f.trusted.project.pins.fixtures[0]!.imageId = jvmDigest("a");
      },
      "pins-mismatch",
    ],
    [
      "different approved pins",
      (f) => {
        f.trusted.approval.sourcePinsDigest = jvmDigest("a");
      },
      "pins-mismatch",
    ],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void, string][])(
    "rejects %s",
    (_label, change, reason) => {
      // given: one drifted independently observed input or pin
      const f = fixture();
      change(f);

      // when: the same snapshot is requested
      const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

      // then: preparation stops before producing a plan
      expect(outcome).toEqual({ kind: "rejected", reason });
    },
  );

  it.each([
    "https://repo.maven.apache.org.evil.com/maven2/",
    "https://repo.maven.apache.org/maven2-sibling/",
    "https://user@repo.maven.apache.org/maven2/",
    "https://repo.maven.apache.org/maven2/../maven2/",
    "https://repo.maven.apache.org/maven2/%2f/",
    "https://repo.maven.apache.org/maven2/\\",
    "https://repo.maven.apache.org/maven2/?new=1",
    "https://repo.maven.apache.org/maven2/#metadata",
    "https://repo.maven.apache.org:443/maven2/",
    "https://repo.maven.apache.org/maven2//",
    "https://repo.maven.apache.org/maven2",
    "https://127.0.0.1/maven2/",
    "https://mirror.localhost/maven2/",
  ])("rejects a forged or ambiguous repository root %s", (root) => {
    // given: a map supplying an unapproved or noncanonical root
    const f = fixture();
    f.trusted.upstreams.repositories[0]!.root = root;
    f.trusted.approval.upstreamMapDigest = digest(
      canonicalJvmUpstreamMap(f.trusted.upstreams),
    );

    // when: planning compares provenance against the independently approved roots
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the root does not authorize an artifact location
    expect(outcome).toMatchObject({
      kind: "rejected",
      reason: expect.stringMatching(/invalid-authority|inventory-mismatch/),
    });
  });

  it.each([
    [
      "missing classification",
      (f) => {
        f.trusted.upstreams.items.pop();
      },
    ],
    [
      "overlapping classification",
      (f) => {
        f.trusted.upstreams.items[5] = f.trusted.upstreams.items[0]!;
      },
    ],
    [
      "incomplete approved scope",
      (f) => {
        f.trusted.approval.inventoryIds.pop();
      },
    ],
    [
      "different inventory path",
      (f) => {
        f.trusted.upstreams.items[0]!.path = "cache/other.jar";
      },
    ],
    [
      "different dependency record",
      (f) => {
        f.trusted.upstreams.items[0]!.requires = [];
      },
    ],
    [
      "different checksum",
      (f) => {
        f.trusted.upstreams.items[0]!.digest = jvmDigest("a");
      },
    ],
    [
      "different artifact location",
      (f) => {
        f.trusted.upstreams.items[0]!.source.artifactPath =
          "org/example/elsewhere.jar";
      },
    ],
    [
      "different Maven release",
      (f) => {
        const { source } = f.trusted.upstreams.items[0]!;
        if (source.kind === "maven") source.coordinates.version = "7.0.0";
      },
    ],
    [
      "dynamic Maven release",
      (f) => {
        const { source } = f.trusted.upstreams.items[0]!;
        if (source.kind === "maven")
          source.coordinates.version = "6.1.3-SNAPSHOT";
      },
    ],
    [
      "different non-Maven release",
      (f) => {
        const { source } = f.trusted.upstreams.items[2]!;
        if (source.kind === "release") source.release.version = "27.0.0";
      },
    ],
    [
      "wrong repository type",
      (f) => {
        f.trusted.upstreams.repositories[0]!.kind = "release";
      },
    ],
    [
      "cache marked as fetched",
      (f) => {
        const { source } = f.trusted.upstreams.items[2]!;
        f.trusted.upstreams.items[5]!.source = source;
      },
    ],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])(
    "rejects %s",
    (_label, change) => {
      // given: a separately hashed upstream map that contradicts the sealed manifest or scope
      const f = fixture();
      change(f);
      f.trusted.approval.upstreamMapDigest = digest(
        canonicalJvmUpstreamMap(f.trusted.upstreams),
      );

      // when: planning reconciles both records
      const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

      // then: an inconsistent source claim cannot enter the collection
      expect(outcome).toMatchObject({
        kind: "rejected",
        reason: expect.stringMatching(/invalid-authority|inventory-mismatch/),
      });
    },
  );

  it("derives a release path from a reviewed version directory", () => {
    // given: the Temurin repository layout pins its product and version tag format
    const f = versionDirectoryFixture();

    // when: preparation derives the exact versioned release location
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: it lists the release beneath the reviewed base and tagged directory
    expect(outcome).toMatchObject({
      kind: "previewed",
      missingBlobs: expect.arrayContaining([
        expect.objectContaining({
          url: "https://downloads.vendor.com/temurin/releases/jdk-27.0.1+2/binaries/archive.tar",
        }),
      ]),
    });
  });

  it("derives release locations using a reviewed versioned filename layout", () => {
    // given: the source repository embeds product and version in each filename
    const f = fixture();
    f.trusted.upstreams.repositories[1] = {
      id: "vendor",
      kind: "release",
      root: releaseRoot,
      layout: { kind: "versioned-filename", assetSeparator: "-" },
    };
    const paths = [
      "temurin-27.0.1+2-archive.tar",
      "gradle-9.8.0-archive.tar",
      "database-17.2-archive.tar",
    ];
    for (const [index, path] of paths.entries()) {
      f.command.manifest.inventory[index + 2]!.origin = releaseRoot + path;
      f.trusted.upstreams.items[index + 2]!.source.artifactPath = path;
    }
    reviseReviewedSnapshot(f);

    // when: preparation derives the reviewed fixture, tool and JDK locations
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the approved repository layout selects the exact reviewed version and asset
    expect(outcome).toMatchObject({
      kind: "previewed",
      missingBlobs: expect.arrayContaining(
        paths.map((path) =>
          expect.objectContaining({ url: releaseRoot + path }),
        ),
      ),
    });
  });

  it("rejects a freshly sealed different product at the same versioned release URL", () => {
    // given: the repository layout admits the reviewed Temurin release
    const f = versionDirectoryFixture();
    const original = prepareJvmSourceBlobs(f.command, f.trusted, sha256);
    expect(original).toMatchObject({
      kind: "previewed",
      missingBlobs: expect.arrayContaining([
        expect.objectContaining({ url: f.jdkUrl }),
      ]),
    });

    // when: the reviewed map is resealed with a different product and the same artifact
    f.jdkRelease.name = "another-jdk";
    f.trusted.approval.upstreamMapDigest = digest(
      canonicalJvmUpstreamMap(f.trusted.upstreams),
    );
    const renamed = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: the reviewed repository's release name fixes the product identity
    expect(renamed).toEqual({ kind: "rejected", reason: "inventory-mismatch" });
  });

  it("rejects a rolling asset directory even inside a version-tagged layout", () => {
    // given: the layout and artifact path both include a rolling directory
    const f = versionDirectoryFixture("latest");

    // when: preparation checks the exact release locations
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: a versioned segment cannot legitimize a rolling locator
    expect(outcome).toEqual({ kind: "rejected", reason: "inventory-mismatch" });
  });

  it.each([
    "temurin/latest/archive.tar",
    "temurin/27.0.1+1/archive.tar",
    "another-jdk/27.0.1+2/archive.tar",
  ])("rejects a freshly sealed wrong release path %s", (artifactPath) => {
    // given: the valid plan, map and manifest now agree on the wrong locator
    const f = fixture();
    f.command.manifest.inventory[2]!.origin = releaseRoot + artifactPath;
    f.trusted.upstreams.items[2]!.source.artifactPath = artifactPath;
    reviseReviewedSnapshot(f);

    // when: preparation checks the exact reviewed release coordinates
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: matching seals cannot establish the coordinate-to-path relation
    expect(outcome).toEqual({ kind: "rejected", reason: "inventory-mismatch" });
  });

  it.each(["latest", "CURRENT", "stable"])(
    "rejects a freshly sealed release base containing the %s alias",
    (alias) => {
      // given: a rolling base appears in all reviewed and observed records
      const f = fixture();
      const root = `${releaseRoot}${alias}/download/`;
      f.command.manifest.origins[1] = root;
      f.trusted.approval.sourceRoots[1] = root;
      f.trusted.upstreams.repositories[1]!.root = root;
      for (const item of f.command.manifest.inventory.slice(2)) {
        item.origin = root + item.origin.slice(releaseRoot.length);
      }
      reviseReviewedSnapshot(f);

      // when: the reviewed release inventory is previewed
      const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

      // then: even correctly versioned relative paths cannot admit the alias
      expect(outcome).toEqual({
        kind: "rejected",
        reason: "inventory-mismatch",
      });
    },
  );

  it("rejects different scoped entries pointing to the same release asset", () => {
    // given: separate inventory IDs and paths claim one remote release asset
    const f = fixture();
    const origin = f.command.manifest.inventory[2]!.origin;
    f.command.manifest.inventory[3]!.origin = origin;
    f.trusted.upstreams.items[3]!.source.artifactPath = origin.slice(
      releaseRoot.length,
    );
    const { source } = f.trusted.upstreams.items[3]!;
    if (source.kind !== "release") throw new Error("Expected release artifact");
    source.release.name = "different-release";
    reviseReviewedSnapshot(f);

    // when: the two authorized records are compared as artifact locations
    const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // then: aliases cannot support conflicting version or content claims
    expect(outcome).toEqual({ kind: "rejected", reason: "inventory-mismatch" });
  });

  it.each(["CACHE/core.jar", "cache", "cache/engine.jar/child"])(
    "rejects inventory aliases and file-directory collisions at %s",
    (path) => {
      // given: the manifest and map agree on colliding or aliasing inventory paths
      const f = fixture();
      f.command.manifest.inventory[1]!.path = path;
      f.trusted.upstreams.items[1]!.path = path;
      reviseReviewedSnapshot(f);

      // when: a source collection is requested
      const outcome = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

      // then: path custody fails before any plan can be reused
      expect(outcome).toEqual({
        kind: "rejected",
        reason: "inventory-mismatch",
      });
    },
  );

  it.each([
    ["item count", { maxItems: 5 }, "limits-exceeded"],
    ["single blob size", { maxBlobBytes: 14 }, "limits-exceeded"],
    ["total byte size", { maxTotalBytes: 64 }, "limits-exceeded"],
    ["zero seconds", { maxSeconds: 0 }, "invalid-authority"],
    ["unbounded seconds", { maxSeconds: Infinity }, "invalid-authority"],
    ["fractional byte size", { maxBlobBytes: 1.5 }, "invalid-authority"],
  ])(
    "enforces the approved %s limit even with every blob present",
    (_label, limit, reason) => {
      // given: a complete collection and a bound that cannot authorize it
      const f = fixture();
      Object.assign(f.trusted.approval.limits, limit);

      // when: a preview checks its scope
      const outcome = prepareJvmSourceBlobs(
        f.command,
        { ...f.trusted, blobs: f.present },
        sha256,
      );

      // then: no oversized or unbounded plan is returned
      expect(outcome).toEqual({ kind: "rejected", reason });
    },
  );

  it.each([
    [
      "different digest",
      { kind: "present", observedDigest: jvmDigest("a"), bytes: 11 },
      "blob-mismatch",
    ],
    [
      "different byte count",
      { kind: "present", observedDigest: jvmDigest("e"), bytes: 12 },
      "blob-mismatch",
    ],
    ["unknown custody", { kind: "unverifiable" }, "blob-mismatch"],
    [
      "unexpected object",
      { kind: "missing", digest: jvmDigest("a") },
      "invalid-blob-observation",
    ],
    [
      "duplicate object",
      { kind: "missing", digest: jvmDigest("6") },
      "invalid-blob-observation",
    ],
  ])("holds %s without replanning it as missing", (_label, change, reason) => {
    // given: an independent observation of drift or an inconsistent inventory
    const f = fixture();
    const blobs = [{ ...f.missing[0]!, ...change }, ...f.missing.slice(1)];

    // when: that collection is previewed
    const outcome = prepareJvmSourceBlobs(
      f.command,
      { ...f.trusted, blobs },
      sha256,
    );

    // then: no replacement or new fetch is implied
    expect(outcome).toEqual({ kind: "rejected", reason });
  });

  it("rejects a partial set of observations even if all supplied objects passed", () => {
    // given: one reviewed source object was omitted by the observer
    const f = fixture();

    // when: planning sees only the passing subset
    const outcome = prepareJvmSourceBlobs(
      f.command,
      { ...f.trusted, blobs: f.present.slice(1) },
      sha256,
    );

    // then: silence is distinct from confirmed absence
    expect(outcome).toEqual({
      kind: "rejected",
      reason: "invalid-blob-observation",
    });
  });

  it("binds the missing set and all approved limits to the exact preview", () => {
    // given: two valid collections with different missing facts and a reapproval with new time limit
    const f = fixture();
    const original = prepareJvmSourceBlobs(f.command, f.trusted, sha256);

    // when: an object becomes available or the owner approves new limits
    const warmer = prepareJvmSourceBlobs(
      f.command,
      { ...f.trusted, blobs: [f.present[0], ...f.missing.slice(1)] },
      sha256,
    );
    const reapproved = prepareJvmSourceBlobs(
      f.command,
      {
        ...f.trusted,
        approval: {
          ...f.trusted.approval,
          limits: { ...f.trusted.approval.limits, maxSeconds: 31 },
        },
      },
      sha256,
    );

    // then: each requires a separate binding for later authorization
    expect(original.kind).toBe("previewed");
    expect(warmer.kind).toBe("previewed");
    expect(reapproved.kind).toBe("previewed");
    if (
      original.kind !== "previewed" ||
      warmer.kind !== "previewed" ||
      reapproved.kind !== "previewed"
    )
      return;
    expect(
      new Set([
        original.previewDigest,
        warmer.previewDigest,
        reapproved.previewDigest,
      ]).size,
    ).toBe(3);
  });
});
