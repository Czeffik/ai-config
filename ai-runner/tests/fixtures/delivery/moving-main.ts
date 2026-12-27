import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { refundWorkspace } from "./refund.js";

type LedgerEntry = { pid: number; name?: string };

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

function running({ pid }: LedgerEntry) {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw new Error("Invalid checker fixture PID");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

export function movingMainWorkspace(options: {
  image: string;
  docker: string;
  socket: string;
  phase: "pre-sync" | "post-sync";
  passed: boolean;
  taskRef: string | null;
}) {
  if (!isAbsolute(options.docker))
    throw new Error(
      "Moving-main fixture requires an absolute Docker executable",
    );
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "runner-sync-"));
  const executable = join(directory, "docker");
  const settings = join(directory, "settings.json");
  const ledger = join(directory, "checker.jsonl");
  const closed = join(directory, "closed");
  const countdown = join(directory, "countdown");
  const dockerConfig = join(directory, "docker-config");

  let workspace: ReturnType<typeof refundWorkspace> | undefined;
  try {
    writeFileSync(ledger, "", { mode: 0o600 });
    mkdirSync(dockerConfig, { mode: 0o700 });
    workspace = refundWorkspace({
      image: options.image,
      docker: executable,
      socket: options.socket,
      scenario: "sync-clean",
    });
    writeFileSync(
      settings,
      JSON.stringify({
        countdown,
        closed,
        ledger,
        docker: options.docker,
        repository: workspace.repository,
        fixtureHome: directory,
        checkPhase: options.passed ? "probe" : "submitted",
        taskRef: options.taskRef,
      }),
      { mode: 0o600 },
    );
    const shim = fileURLToPath(
      new URL("./moving-main-docker.mjs", import.meta.url),
    );
    writeFileSync(
      executable,
      `#!/bin/sh\nexec ${[process.execPath, shim, settings].map(quote).join(" ")} "$@"\n`,
      { mode: 0o700 },
    );
  } catch (error) {
    workspace?.dispose();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }

  const fixture = workspace;
  const entries = () =>
    readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line): LedgerEntry => JSON.parse(line));
  const invokeDocker = (...args: string[]) =>
    execFileSync(
      options.docker,
      ["--host", `unix://${options.socket}`, "--config", dockerConfig, ...args],
      {
        cwd: directory,
        env: { HOME: directory, PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 5000,
        killSignal: "SIGKILL",
      },
    ).trim();

  return {
    ...fixture,
    armMovement: () =>
      writeFileSync(countdown, options.phase === "pre-sync" ? "1" : "2", {
        mode: 0o600,
        flag: "wx",
      }),
    dispose: async () => {
      // No new invocation may act after teardown begins. Join recorded work
      // before inspecting the daemon or removing its local fixture state.
      writeFileSync(closed, "");
      const deadline = performance.now() + 6000;
      while (entries().some(running)) {
        if (performance.now() >= deadline)
          throw new Error(
            `Checker process still active. Fixture kept at ${directory}`,
          );
        await delay(20);
      }
      const names = new Set(
        entries().flatMap(({ name }) => (name ? [name] : [])),
      );
      if (names.size > 0) {
        try {
          const remaining = invokeDocker(
            "container",
            "ls",
            "--all",
            "--filter",
            `name=^/?(${[...names].join("|")})$`,
            "--format",
            "{{.Names}}",
          );
          if (remaining)
            throw new Error(`Remaining check containers: ${remaining}`);
        } catch (error) {
          throw new Error(
            `Container absence unconfirmed. Fixture kept at ${directory}`,
            { cause: error },
          );
        }
      }
      fixture.dispose();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
