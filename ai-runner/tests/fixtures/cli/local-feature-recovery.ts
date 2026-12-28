import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type TestContext } from "vitest";
import type { TaskSummary } from "../../../src/interfaces/cli/local-feature.js";
import { counterSequence } from "./local-feature-sequence.js";

const processFixture = new URL(
  "./local-feature-recovery-process.mjs",
  import.meta.url,
);

type Interruption =
  "reserved" | "partial" | "linked" | "planner" | "staged" | "committed";

export function featureRecovery(context: TestContext) {
  const f = counterSequence(context);
  const branch = `ai-runner/${f.input.type}/${f.input.description}`;
  const ref = "refs/heads/" + branch;
  const traceFile = join(f.root, "recovery-trace");

  function run(
    command: Readonly<{
      interrupt?: Interruption;
      id?: string;
      accepted?: boolean;
      authorized?: boolean;
    }>,
  ) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(processFixture)],
      {
        cwd: f.root,
        env: {
          // The child's offline JDK adapter discovers the approved local Docker
          // socket here. Git, worktrees, journals and temporary files use f.root.
          HOME: homedir(),
          TMPDIR: f.root,
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
        input: JSON.stringify({
          input: f.input,
          plan: f.plan,
          increments: f.increments,
          accepted: true,
          authorized: true,
          ref,
          ...command,
        }),
        encoding: "utf8",
        timeout: 60_000,
        killSignal: "SIGKILL",
      },
    );
    if (result.error) throw result.error;
    return {
      code: result.status,
      signal: result.signal,
      stderr: result.stderr,
      data: result.stdout ? JSON.parse(result.stdout) : undefined,
    };
  }

  const cli = (args: string[]) =>
    f.cli(args, undefined, true, f.store, processFixture);
  const trace = () => readFileSync(traceFile, "utf8").trimEnd().split("\n");
  return {
    ...f,
    ref,
    branch,
    interrupt(point: Interruption) {
      const result = run({ interrupt: point });
      expect(result.signal, result.stderr).toBe("SIGKILL");
      expect(trace().at(-1)).toBe("stop:" + point);
    },
    resume(id: string, options?: { accepted?: boolean; authorized?: boolean }) {
      return run({ id, ...options });
    },
    status(id?: string): TaskSummary {
      const report = cli(id ? ["local-status", id] : ["local-status"]);
      expect(report.code, report.stderr).toBe(0);
      expect(report.data).toMatchObject({ kind: "local-tasks" });
      expect(report.data.tasks).toHaveLength(1);
      return report.data.tasks[0];
    },
    recover: (id: string) => cli(["local-recover", id]),
    unattendedResume: (id: string) =>
      cli(["local-resume", id, "--authorize", "--accept-credit-risk"]),
    trace,
    linkedStatus: (path: string) =>
      f.git(
        "-C",
        path,
        "--no-optional-locks",
        "status",
        "--porcelain",
        "--ignored",
      ),
  };
}
