import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { freeze } from "../../domain/contracts.js";

type DirectoryIdentity = Readonly<{ device: string; inode: string }>;

export interface CodexArtifactIntent {
  readonly runId: string;
  readonly planRef: string;
  readonly reservationId: string;
  readonly assignmentId: string;
  readonly attemptId: string;
  readonly sessionId: string;
  readonly directory: string;
  readonly parent: Readonly<{ directory: string; identity: DirectoryIdentity }>;
}

export interface CodexArtifacts extends CodexArtifactIntent {
  readonly identity: DirectoryIdentity | null;
}

type Attempt = Omit<CodexArtifactIntent, "directory" | "parent">;

async function privateDirectory(path: string) {
  const stat = await lstat(path, { bigint: true });
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o077n) !== 0n ||
    stat.uid !== BigInt(process.getuid?.() ?? -1)
  ) {
    throw new Error("Unverified private artifact directory");
  }
  return { device: stat.dev.toString(), inode: stat.ino.toString() };
}

function matches(actual: DirectoryIdentity, expected: DirectoryIdentity) {
  return actual.device === expected.device && actual.inode === expected.inode;
}

export async function planArtifactHome(
  root: string,
  attempt: Attempt,
): Promise<CodexArtifactIntent> {
  const directory = await realpath(root);
  const identity = await privateDirectory(directory);
  return freeze({
    ...attempt,
    directory: join(directory, `runner-codex-${randomUUID()}`),
    parent: { directory, identity },
  });
}

async function currentParent(intent: CodexArtifactIntent) {
  const parent = intent.parent.directory;
  return (
    dirname(intent.directory) === parent &&
    /^runner-codex-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
      basename(intent.directory),
    ) &&
    (await realpath(parent)) === parent &&
    matches(await privateDirectory(parent), intent.parent.identity)
  );
}

export async function createArtifactHome(
  intent: CodexArtifactIntent,
): Promise<CodexArtifacts> {
  if (!(await currentParent(intent)))
    throw new Error("Artifact parent changed");
  // Exclusive creation under the trusted private parent. The intent is
  // already durable for a live attempt. Never adopt an existing entry.
  await mkdir(intent.directory, { mode: 0o700 });
  return freeze({
    ...intent,
    identity: await privateDirectory(intent.directory),
  });
}

export async function ownsArtifactHome(artifacts: CodexArtifacts) {
  try {
    return (
      artifacts.identity !== null &&
      (await currentParent(artifacts)) &&
      matches(await privateDirectory(artifacts.directory), artifacts.identity)
    );
  } catch {
    return false;
  }
}

export async function removeArtifactHome(
  artifacts: CodexArtifacts,
): Promise<boolean> {
  try {
    if (!(await ownsArtifactHome(artifacts))) return false;
    await rm(artifacts.directory, { recursive: true });
    return true;
  } catch {
    return false;
  }
}
