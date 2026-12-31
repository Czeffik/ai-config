import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const darwinBinaries = {
  arm64: {
    path: "../../../node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex",
    sha256: "80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c",
  },
  x64: {
    path: "../../../node_modules/@openai/codex-darwin-x64/vendor/x86_64-apple-darwin/bin/codex",
    sha256: "7ce6b3eb5897d4606b5640a6ebafd35ff8dc991108843feff05ce29abb081eaa",
  },
} as const;

export async function pinnedTaskCodex(): Promise<string | null> {
  const architecture = process.arch;
  if (
    process.platform !== "darwin" ||
    (architecture !== "arm64" && architecture !== "x64")
  )
    return null;
  const { path, sha256 } = darwinBinaries[architecture];
  const nativeExecutable = fileURLToPath(new URL(path, import.meta.url));
  try {
    if ((await realpath(nativeExecutable)) !== nativeExecutable) return null;
    const uid = process.getuid?.();
    const executable = await lstat(nativeExecutable);
    if (
      !executable.isFile() ||
      executable.nlink !== 1 ||
      (executable.uid !== uid && executable.uid !== 0) ||
      (executable.mode & 0o022) !== 0 ||
      (executable.mode & 0o100) === 0
    )
      return null;
    for (let path = dirname(nativeExecutable); ; path = dirname(path)) {
      const directory = await lstat(path);
      if (
        !directory.isDirectory() ||
        (directory.uid !== uid && directory.uid !== 0) ||
        ((directory.mode & 0o022) !== 0 && (directory.mode & 0o1000) === 0)
      )
        return null;
      if (dirname(path) === path) break;
    }
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(nativeExecutable))
      digest.update(chunk);
    return digest.digest("hex") === sha256 ? nativeExecutable : null;
  } catch {
    return null;
  }
}

function taskSandboxAvailable(env: NodeJS.ProcessEnv): boolean {
  const result = spawnSync(
    "/usr/bin/sandbox-exec",
    ["-p", "(version 1) (allow default)", "/usr/bin/true"],
    { env, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
  );
  return (
    result.status === 0 && result.signal === null && result.error === undefined
  );
}

const chatGptAuth = z.object({
  auth_mode: z.literal("chatgpt"),
  tokens: z.object({
    id_token: z.string().min(1),
    access_token: z.string().min(1),
    account_id: z.string().min(1).optional(),
  }),
  last_refresh: z.string().min(1),
});

function decodeTaskAuth(encoded: string) {
  return chatGptAuth.parse(JSON.parse(encoded));
}

function privateLoginFile(entry: Stats) {
  return (
    entry.isFile() &&
    entry.nlink === 1 &&
    entry.uid === process.getuid?.() &&
    (entry.mode & 0o077) === 0 &&
    entry.size > 0 &&
    entry.size <= 64 * 1024
  );
}

async function taskAuthPath() {
  const source = join(await realpath(homedir()), ".codex/auth.json");
  if ((await realpath(source)) !== source)
    throw Error("Unverified Codex login source.");
  const parent = await lstat(dirname(source));
  if (
    !parent.isDirectory() ||
    parent.uid !== process.getuid?.() ||
    (parent.mode & 0o022) !== 0 ||
    !privateLoginFile(await lstat(source))
  ) {
    throw Error("Unverified Codex login file.");
  }
  return source;
}

export async function taskLogin(): Promise<boolean> {
  const source = await taskAuthPath().catch(() => undefined);
  return source !== undefined && (await pinnedTaskCodex()) !== null;
}

async function scopedTaskAuth(source: string) {
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const entry = await input.stat();
    if (!privateLoginFile(entry)) throw Error("Unverified Codex login file.");
    const scoped = decodeTaskAuth(await input.readFile("utf8"));
    // The isolated turn may use the current authorization but cannot refresh
    // the operator's login. The provider will safely decline an expired token.
    return { ...scoped, tokens: { ...scoped.tokens, refresh_token: "" } };
  } finally {
    await input.close();
  }
}

export async function nativeTaskLaunch(scratch: string) {
  const source = await taskAuthPath();
  const executable = await pinnedTaskCodex();
  if (!executable) return null;
  const HOME = join(scratch, "home");
  const CODEX_HOME = join(HOME, ".codex");
  const TMPDIR = join(scratch, "tmp");
  const env = { HOME, CODEX_HOME, TMPDIR, PATH: "/usr/bin:/bin" };
  await Promise.all([
    mkdir(CODEX_HOME, { recursive: true, mode: 0o700 }),
    mkdir(TMPDIR, { mode: 0o700 }),
  ]);
  if (!taskSandboxAvailable(env)) return null;
  const authPath = join(CODEX_HOME, "auth.json");
  await writeFile(authPath, JSON.stringify(await scopedTaskAuth(source)), {
    flag: "wx",
    mode: 0o600,
  });
  return { executable, env, authPath };
}
