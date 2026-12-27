import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "vitest";
import { canonicalRuntimeInstallManifest } from "../../src/domain/runtime-install.js";
import { runtimeInstallManifest } from "../../src/domain/runtime-contracts.js";
import { validRuntimeInstallManifest } from "./runtime-contracts.js";

export const inventorySha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

export function inventoryIdentity(path: string) {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return { device: dev.toString(), inode: ino.toString() };
}

export function hasInventoryDescriptor(
  expected: ReturnType<typeof inventoryIdentity>,
) {
  for (const entry of readdirSync("/dev/fd")) {
    try {
      const { dev, ino } = fstatSync(Number(entry), { bigint: true });
      if (
        dev.toString() === expected.device &&
        ino.toString() === expected.inode
      )
        return true;
    } catch (error) {
      // The descriptor used to enumerate /dev/fd closes before this check.
      if ((error as NodeJS.ErrnoException).code !== "EBADF") throw error;
    }
  }
  return false;
}

export function replaceWithInventoryFifo(path: string) {
  rmSync(path);
  execFileSync("/usr/bin/mkfifo", ["-m", "400", path], { timeout: 1_000 });
}

export function runtimeInventoryFixture({ onTestFinished }: TestContext) {
  const anchor = mkdtempSync(
    join(realpathSync.native(tmpdir()), "runtime-inventory-"),
  );
  onTestFinished(() => rmSync(anchor, { recursive: true, force: true }));
  const installRoot = join(anchor, "Install");
  mkdirSync(installRoot, { mode: 0o700 });
  const marker = join(anchor, "imported");
  const payloads = [
    [
      "runtime/index.mjs",
      `import { writeFileSync } from "node:fs";\nimport "./worker.mjs";\nwriteFileSync(${JSON.stringify(marker)}, "imported");\n`,
      "0400",
    ],
    ["runtime/worker.mjs", "", "0400"],
    ["bin/supervisor", "fixture supervisor\n", "0500"],
    ["bin/codex", "fixture native CLI\n", "0500"],
    ["role/image.tar", Buffer.alloc(140_000, 42), "0400"],
  ] as const;
  const assets = payloads.map(([path, bytes, mode]) => ({
    path,
    sizeBytes: Buffer.byteLength(bytes),
    digest: "sha256:" + inventorySha256(bytes),
    mode,
  }));
  const manifest = validRuntimeInstallManifest();
  manifest.assets = assets.map(({ path, digest, mode }) => ({
    path,
    digest,
    mode,
  }));
  manifest.nativeRuntime.cliDigest = assets[3]!.digest;
  manifest.packageDigest =
    "sha256:" +
    inventorySha256(
      canonicalRuntimeInstallManifest(runtimeInstallManifest.parse(manifest)),
    );
  const rootPath = join(installRoot, manifest.packageDigest);
  mkdirSync(rootPath, { mode: 0o700 });
  for (const [path, bytes, mode] of payloads) {
    const file = join(rootPath, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, bytes);
    chmodSync(file, Number.parseInt(mode, 8));
  }
  const entrypoint = join(rootPath, manifest.entrypoint);
  const ownerId = lstatSync(anchor).uid;
  const authority = {
    version: 1,
    packageDigest: manifest.packageDigest,
    limits: {
      maxItems: assets.length,
      maxItemBytes: Math.max(...assets.map(({ sizeBytes }) => sizeBytes)),
      maxTotalBytes: assets.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0),
      maxObservationMs: 100,
    },
    assets,
    closure: [
      {
        path: "runtime/index.mjs",
        imports: [
          { kind: "node-builtin", specifier: "node:fs" },
          {
            kind: "local",
            specifier: "./worker.mjs",
            path: "runtime/worker.mjs",
          },
        ],
      },
      { path: "runtime/worker.mjs", imports: [] },
      { path: "bin/supervisor", imports: [] },
    ],
    platform: {
      host: "darwin/arm64",
      role: "linux/arm64",
      nodeVersion: "26.15.1",
    },
    nativeAssets: {
      sdk: "runtime/index.mjs",
      cli: "bin/codex",
      image: "role/image.tar",
    },
  };
  const projectRoot = join(anchor, "independent-project");
  mkdirSync(projectRoot, { mode: 0o700 });
  const input = {
    authority,
    rootPath,
    rootIdentity: inventoryIdentity(rootPath),
    custody: {
      kind: "exclusive-local" as const,
      anchor: { path: anchor, identity: inventoryIdentity(anchor) },
      projectRoots: [
        { path: projectRoot, identity: inventoryIdentity(projectRoot) },
      ],
      ownerId,
    },
    clock: () => 1_000,
  };
  return { anchor, installRoot, rootPath, manifest, input, marker, entrypoint };
}
