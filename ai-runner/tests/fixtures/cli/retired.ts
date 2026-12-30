import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectCli } from "../project-cli.js";

export function retiredFixture(cleanup: (dispose: () => void) => void) {
  const f = projectCli();
  cleanup(f.dispose);
  const store = join(f.root, "private");
  mkdirSync(store, { mode: 0o700 });
  writeFileSync(join(store, "existing"), "keep");
  const guard = join(f.home, "guard.cjs");
  // Catch even a transient login, Git, Docker or SQLite access. Keep the
  // disposable client and the filesystem snapshot as independent witnesses.
  writeFileSync(
    guard,
    `
const deny=()=>process.exit(78);
const cp=require("node:child_process");
cp.ChildProcess.prototype.spawn=deny;
for (const name of ["spawnSync","execSync","execFileSync"]) cp[name]=deny;
require("node:sqlite").DatabaseSync=class {constructor(){deny()}};
globalThis.fetch=deny;
require("node:net").Socket.prototype.connect=deny;
if(process.env.TEST_ACCOUNT==="absent") process.getuid=undefined;
if(process.env.TEST_ACCOUNT==="switched") process.geteuid=()=>process.getuid()+1;
require("node:module").syncBuiltinESMExports();
`,
  );
  function snapshot() {
    return readdirSync(f.root, { recursive: true, withFileTypes: true })
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        return [
          file,
          entry.isFile()
            ? createHash("sha256").update(readFileSync(file)).digest("hex")
            : null,
        ];
      })
      .sort();
  }
  function launch(
    args: string[],
    json: boolean,
    custom: boolean,
    account?: "absent" | "switched",
  ) {
    const result = spawnSync(
      resolve("../bin/ai-runner"),
      [
        ...(custom ? ["--home", store] : []),
        ...(json ? ["--json"] : []),
        ...args,
      ],
      {
        cwd: f.repo,
        env: {
          ...f.env,
          TEST_ACCOUNT: account,
          NODE_OPTIONS: "--require=" + JSON.stringify(guard),
        },
        input: "",
        encoding: "utf8",
        timeout: 4000,
      },
    );
    if (result.error) throw result.error;
    return result;
  }
  return { repo: f.repo, store, launch, snapshot };
}
