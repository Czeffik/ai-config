import { chmod, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createOfflineCodexAdapter,
  type ThreadBinding,
} from "../../../src/infrastructure/codex/adapter.js";
import {
  roleThreadAvailable,
  type PreparedRole,
  type RoleSettlement,
  type RoleThread,
} from "../../../src/interfaces/roles/index.js";
import { h1 } from "../../unit/delivery/fixtures.js";

const executableSource = new URL("./protocol.mjs", import.meta.url);

export async function runProtocol(
  prepared: PreparedRole,
  result: unknown,
  threadId = `thread-${prepared.request.assignment.attemptId}`,
) {
  const root = dirname(prepared.request.projection.directory);
  const executable = join(root, "codex-fixture");
  await writeFile(
    executable,
    `#!${process.execPath}\n${await readFile(executableSource, "utf8")}`,
  );
  await chmod(executable, 0o700);
  await writeFile(
    join(prepared.request.projection.directory, "fixture-response.json"),
    JSON.stringify({ thread: threadId, result }),
  );
  let binding: ThreadBinding | null = null;
  const adapter = createOfflineCodexAdapter({
    executable,
    temporaryDirectory: root,
    launcher: fileURLToPath(
      new URL("../../../src/infrastructure/codex/launcher.ts", import.meta.url),
    ),
    async bindThread(candidate) {
      if (
        candidate.outputMode?.kind === "conflict" ||
        !roleThreadAvailable(prepared, candidate as RoleThread)
      )
        return false;
      binding = candidate;
      return true;
    },
  });
  const sdk = await adapter.start(prepared.request);
  const prompt = sdk.artifacts
    ? (JSON.parse(
        await readFile(
          join(sdk.artifacts.directory, "codex", "role-prompt.json"),
          "utf8",
        ),
      ) as unknown)
    : null;
  return { sdk, prompt, binding: binding as RoleThread | null };
}

export function settled(
  prepared: PreparedRole,
  observed: Awaited<ReturnType<typeof runProtocol>>,
  candidateTree = h1,
): RoleSettlement {
  const { request, approval, reservation } = prepared;
  const a = request.assignment;
  const expectedVersion = reservation.expectedVersion + 2;
  const observationId = `observation-${a.attemptId}`;
  return {
    command: {
      assignment: a,
      expectedVersion,
      reservationId: reservation.id,
      observationId,
      transitionId: `transition-${a.attemptId}`,
      eventId: `event-${a.attemptId}`,
    },
    facts: {
      version: expectedVersion,
      role: { reservation, state: "executing" },
      previous: null,
    },
    sdk: observed.sdk,
    binding: observed.binding,
    priorThreads: prepared.priorThreads,
    ...(approval.kind === "ordinary-review"
      ? {
          ordinaryCheck: {
            run: { ...approval.expected.run, version: expectedVersion },
            gate: approval.expected.proof.gate,
          },
        }
      : {
          candidate: {
            observationId,
            assignmentId: a.id,
            reservationId: reservation.id,
            base: a.input,
            tree: candidateTree,
            changedPaths: ["src/refund.ts"],
          },
        }),
  };
}
