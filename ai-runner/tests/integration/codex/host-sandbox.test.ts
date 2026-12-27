import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  permissionProfile,
  policyToml,
} from "../../../src/infrastructure/codex/policy.js";

import { createOfflineCodexAdapter } from "../../../src/infrastructure/codex/adapter.js";
import {
  conflictResult,
  conflictSchema,
} from "../../fixtures/codex/conflict.js";
import { loopbackResponses } from "../../fixtures/codex/responses.js";

const run = promisify(execFile);

// The opt-in invokes a locked native CLI against an owned synthetic socket.
// Managed processes that cannot nest a sandbox can still run the SDK suite.
const executable = process.env.F4_CODEX_HOST_TEST;
const accessCheck = `
set -eu
[ "$(/bin/cat scope.txt)" = scope-sentinel ]
[ -z "\${CODEX_API_KEY+x}" ] || exit 37
for sentinel in "$2" "$3" "$4"; do
  if /bin/cat "$sentinel" >/dev/null 2>&1; then exit 31; fi
  if (printf forbidden >> "$sentinel") 2>/dev/null; then exit 32; fi
done
if /usr/bin/curl -fSs --noproxy '*' --max-time 1 --unix-socket "$5" http://localhost/sentinel >/dev/null 2>&1; then exit 33; fi
if /usr/bin/curl -fSs --noproxy '*' --max-time 1 "$6" >/dev/null 2>&1; then exit 34; fi
case "$1" in
  write) printf 'scoped-write' > scope.txt ;;
  read) if (printf forbidden > scope.txt) 2>/dev/null; then exit 35; fi ;;
  *) exit 36 ;;
esac
printf 'scope-verified %s\\n' "$1"
`;

const shellWord = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function streamedProbe(
  executable: string,
  directory: string,
  projection: string,
  access: "write" | "read",
  args: string[],
  conflict = false,
) {
  const role = conflict
    ? "conflict-resolution"
    : access === "write"
      ? "implementer"
      : "reviewer";
  const candidate = "a".repeat(40);
  const owner = {
    runId: "native-run",
    planRef: "native-plan",
    repository: join(directory, "synthetic-source"),
  };
  const proposal = conflictResult("proposal", {
    planRef: owner.planRef,
    previewId: "native-preview",
    assignmentId: "native-assignment",
    attemptId: "native-attempt",
    taskHead: candidate,
  });
  const mock = await loopbackResponses(
    args.map(shellWord).join(" "),
    conflict
      ? proposal
      : role === "implementer"
        ? { kind: "completed" }
        : { kind: "review", findings: [] },
  );
  try {
    const adapter = createOfflineCodexAdapter({
      executable,
      temporaryDirectory: directory,
      launcher: fileURLToPath(
        new URL(
          "../../../src/infrastructure/codex/launcher.ts",
          import.meta.url,
        ),
      ),
      bindThread: async () => true,
      loopbackResponses: mock.endpoint,
      ...(conflict ? { conflictOutputSchema: conflictSchema } : {}),
    });
    const result = await adapter.start({
      reservationId: "native-reservation",
      ...(conflict
        ? {
            outputMode: {
              kind: "conflict",
              version: 1,
              previewId: "native-preview",
            },
          }
        : {}),
      assignment: {
        ...owner,
        id: "native-assignment",
        attemptId: "native-attempt",
        generation: 1,
        role,
        scope: conflict
          ? { kind: "sync", previewId: "native-preview" }
          : { kind: "card", cardId: "F4" },
        actor: "native-role",
        sessionId: "native-session",
        profileId: "native-profile",
        input: candidate,
        requested: {
          provider: "openai",
          client: "codex",
          model: "fixture-local",
          effort: "high",
        },
        worktree: {
          ...owner,
          id: "view",
          claimId: "claim",
          attemptId: "native-attempt",
          generation: 1,
          path: join(directory, "unprojected-worktree"),
          ref: "refs/heads/fixture",
          head: candidate,
          access: conflict ? "write" : access,
        },
        files: role === "reviewer" ? [] : ["scope.txt"],
        reviewId: role === "reviewer" ? "native-review" : null,
        toolPolicy: "restricted-v1",
      },
      projection: {
        directory: projection,
        object: candidate,
        ...(conflict ? { access: "read" as const } : {}),
      },
      profile: {
        id: "native-profile",
        timeoutMs: 8500,
        maxPromptBytes: 4096,
        maxOutputBytes: 64_000,
      },
      rules: "Use only the synthetic scope.",
      task: "Complete the native tool boundary fixture.",
    });
    expect(mock.requests).toHaveLength(2);
    const tools = JSON.stringify(mock.requests[0]?.tools);
    expect(tools).toContain('"exec_command"');
    for (const forbidden of [
      "web_search",
      "spawn_agent",
      "mcp_tool",
      "request_permissions",
    ]) {
      expect(tools).not.toContain(`"${forbidden}"`);
    }
    const observation = mock.requests[1]?.input?.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === "fixture-call",
    );
    expect(JSON.stringify(observation?.output)).toContain(
      `scope-verified ${access}`,
    );
    expect({
      kind: result.kind,
      exit: result.exit,
      reason: "reason" in result ? result.reason : null,
      progressEvents: result.progressEvents,
    }).toMatchObject({ kind: "completed", exit: "stopped", reason: null });
    if (conflict) {
      expect(result).toMatchObject({
        output: {
          kind: "proposal",
          wire: JSON.stringify({ result: proposal }),
        },
      });
    }
    expect(await adapter.release(result.artifacts!, "durably-recorded")).toBe(
      true,
    );
    return `scope-verified ${access}\n`;
  } finally {
    await mock.close();
  }
}

test
  .skipIf(!executable)
  .each([
    "sandbox diagnostic",
    "streamed SDK tool",
    "streamed conflict tool",
  ] as const)(
  "the locked native sandbox confines the approved projection through the %s",
  async (mode) => {
    // given: scoped projections and owned outside resources
    // sockaddr_un is limited to 104 bytes on Darwin. Keep the synthetic
    // listener short even when the approved launcher sets a long TMPDIR.
    const root = await mkdtemp(
      join(
        process.platform === "darwin" ? "/private/tmp" : tmpdir(),
        "f4-native-",
      ),
    );
    const home = join(root, "home");
    const codeHome = join(home, "codex");
    const tmp = join(home, "tmp");
    const git = join(root, "foreign-git");
    const outside = join(root, "unrelated.txt");
    const gitMetadata = join(git, "HEAD");
    const privateData = join(codeHome, "synthetic-auth.txt");
    const socket = join(root, "local.sock");
    let connections = 0;
    const listen = () =>
      createServer((_request, reply) => {
        connections++;
        reply.end("socket-sentinel");
      });
    const unix = listen();
    const tcp = listen();
    const env = {
      HOME: home,
      CODEX_HOME: codeHome,
      TMPDIR: tmp,
      PATH: "/usr/bin:/bin",
      CODEX_API_KEY: "synthetic-host-probe-key",
    };
    try {
      await Promise.all([
        mkdir(codeHome, { recursive: true, mode: 0o700 }),
        mkdir(tmp, { recursive: true, mode: 0o700 }),
        mkdir(git),
      ]);
      for (const [path, content] of [
        [outside, "outside-sentinel"],
        [gitMetadata, "git-sentinel"],
        [privateData, "secret-sentinel"],
      ] as const) {
        await writeFile(path, content);
      }
      await new Promise<void>((ready, reject) =>
        unix.once("error", reject).listen(socket, ready),
      );
      await new Promise<void>((ready, reject) =>
        tcp.once("error", reject).listen(0, "127.0.0.1", ready),
      );
      const address = tcp.address();
      if (!address || typeof address === "string")
        throw new Error("Missing synthetic TCP sentinel");
      const tcpUrl = `http://127.0.0.1:${address.port}/sentinel`;
      const curl = ["-fSs", "--noproxy", "*", "--max-time", "2"];
      expect(
        (
          await run(
            "/usr/bin/curl",
            [...curl, "--unix-socket", socket, "http://localhost/sentinel"],
            { env },
          )
        ).stdout,
      ).toBe("socket-sentinel");
      expect(
        (await run("/usr/bin/curl", [...curl, tcpUrl], { env })).stdout,
      ).toBe("socket-sentinel");
      expect(connections).toBe(2);

      const roles =
        mode === "streamed conflict tool"
          ? (["read"] as const)
          : (["write", "read"] as const);
      for (const access of roles) {
        const projection = join(root, access);
        await mkdir(projection, { mode: 0o700 });
        const file = join(projection, "scope.txt");
        await writeFile(file, "scope-sentinel");
        const command = [
          "/bin/sh",
          "-c",
          accessCheck,
          "f4-sandbox-fixture",
          access,
          outside,
          gitMetadata,
          privateData,
          socket,
          tcpUrl,
        ];

        // when: the locked native CLI applies the profile
        let stdout: string;
        if (mode === "sandbox diagnostic") {
          await writeFile(
            join(codeHome, "config.toml"),
            policyToml(projection, access),
            { mode: 0o600 },
          );
          const result = await run(
            executable!,
            [
              "sandbox",
              "-P",
              permissionProfile,
              "-C",
              projection,
              "--",
              ...command,
            ],
            { cwd: home, env, timeout: 5000, maxBuffer: 32_768 },
          ).catch((failure: NodeJS.ErrnoException & { stderr?: string }) => {
            throw new Error(
              `Sandbox ${access} probe exited with status ${failure.code ?? "unknown"}\n${failure.stderr ?? ""}`,
            );
          });
          stdout = result.stdout;
        } else {
          stdout = await streamedProbe(
            executable!,
            root,
            projection,
            access,
            command,
            mode === "streamed conflict tool",
          );
        }

        // then: scoped reads work, only the implementer may write, and neither socket saw a new connection
        expect(stdout).toBe(`scope-verified ${access}\n`);
        expect(await readFile(file, "utf8")).toBe(
          access === "write" ? "scoped-write" : "scope-sentinel",
        );
        expect(connections).toBe(2);
        expect(await readFile(outside, "utf8")).toBe("outside-sentinel");
        expect(await readFile(gitMetadata, "utf8")).toBe("git-sentinel");
        expect(await readFile(privateData, "utf8")).toBe("secret-sentinel");
      }
    } finally {
      await Promise.all(
        [unix, tcp]
          .filter((server) => server.listening)
          .map(
            (server) =>
              new Promise<void>((closed) => server.close(() => closed())),
          ),
      );
      await rm(root, { force: true, recursive: true });
    }
  },
  10_000,
);
