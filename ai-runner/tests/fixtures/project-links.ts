import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const symlinkPath = "legacy-link";
export const symlinkTarget = "missing/target";
export const gitlinkPath = "vendor/sdk";
export const gitlinkHead = "1".repeat(40);

export function commitProjectLinks(
  repo: string,
  git: (...args: string[]) => string,
) {
  symlinkSync(symlinkTarget, join(repo, symlinkPath));
  writeFileSync(
    join(repo, ".gitmodules"),
    `[submodule "sdk"]\npath = ${gitlinkPath}\nurl = ../missing-repository\n`,
  );
  git("add", "--", symlinkPath, ".gitmodules");
  // A gitlink points into a separate repository. The fixture has no checkout,
  // remote or local object for it.
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${gitlinkHead},${gitlinkPath}`,
  );
  git(
    "-c",
    "user.name=Project Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Add committed links",
  );
}
