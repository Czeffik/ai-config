import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";

function protectedEntry(path: string, executable: boolean) {
  const item = lstatSync(path);
  return (
    item.uid === 0 &&
    (item.mode & 0o022) === 0 &&
    (executable
      ? item.isFile() && (item.mode & 0o001) !== 0
      : item.isDirectory())
  );
}

export function isSystemTool(path: string) {
  if (
    !isAbsolute(path) ||
    basename(path) !== "git" ||
    realpathSync(path) !== path ||
    !protectedEntry(path, true)
  )
    return false;
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    if (!protectedEntry(parent, false)) return false;
    if (parent === "/") return true;
  }
}

// On macOS /usr/bin/git dispatches through the developer tool launcher on
// every invocation. Resolve its system selection once per CLI process.
function selectGit() {
  const launcher = realpathSync("/usr/bin/git");
  if (process.platform !== "darwin") return launcher;
  try {
    const candidate = execFileSync("/usr/bin/xcrun", ["--find", "git"], {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 1_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (isSystemTool(candidate)) return candidate;
  } catch {
    // A missing or unverified tool leaves the original launcher in charge.
  }
  return launcher;
}

let selected: string | undefined;
export function systemGit() {
  return (selected ??= selectGit());
}
