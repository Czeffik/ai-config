import { expect, it, vi } from "vitest";
import { decideEffect } from "../../../src/domain/coordination/effects.js";
import {
  decodeConflictRoleResult,
  prepareConflictRole,
  type ConflictDecisionSubject,
} from "../../../src/interfaces/conflict-role/index.js";
import { conflictStartFixture } from "./fixtures.js";

// Each invocation creates its own spies. Clearing all mocks when a sibling
// starts would erase calls that this test still needs to verify after an await.
vi.setConfig({ clearMocks: false });

const instructions =
  "---\nname: resolve-conflict\ndisable-model-invocation: true\n---\nResolution procedure";
const foreignCommit = "8".repeat(40);
const noDecisions = async (subject: ConflictDecisionSubject) => ({
  kind: "verified" as const,
  subject,
  clarifications: [],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function subject() {
  const { command, state, source, approval } = conflictStartFixture();
  const decision = decideEffect(command, state, source);
  expect(decision.kind).toBe("eligible");
  const current = {
    slot: { reservation: state.reservation, state: "executing" as const },
    sync: approval.binding,
    packet: approval.packet,
    conflictChain: state.conflictChain,
    source,
  };
  return { decision, approval, current };
}

type Request = Extract<
  Awaited<ReturnType<typeof prepareConflictRole>>,
  { kind: "prepared" }
>["request"];

function proposal(request: Request, commit: string) {
  return JSON.stringify({
    result: {
      version: 1,
      source: "resolve-conflict",
      binding: request.input.binding,
      kind: "proposal",
      compatibility: "compatible",
      mainCommits: [commit],
      rationale: "Preserve the audited behavior",
      edits: [
        {
          path: "src/current.ts",
          operation: "replace",
          content: "keep both\n",
        },
      ],
    },
  });
}

it("uses the approved history after both the owner and procedure reads yield", async () => {
  // given: an authorized F8a start and caller-owned history
  const { decision, approval, current } = subject();
  const commit = approval.packet.mainTip;
  const approved = { commit, summary: "Pinned main" };
  const history = [{ ...approved }];
  const ownerRead = deferred<void>();
  const procedureStarted = deferred<void>();
  const procedureRead = deferred<string>();
  const read = vi.fn(async (scope: ConflictDecisionSubject) => {
    await ownerRead.promise;
    return noDecisions(scope);
  });
  const load = vi.fn(async () => {
    procedureStarted.resolve();
    return procedureRead.promise;
  });
  // when: records are replaced during both reads
  const preparation = prepareConflictRole(decision, history, load, read);
  history[0] = { commit: foreignCommit, summary: "Foreign during owner read" };
  ownerRead.resolve();
  await procedureStarted.promise;
  history[0] = {
    commit: foreignCommit,
    summary: "Foreign during procedure read",
  };
  procedureRead.resolve(instructions);
  const prepared = await preparation;
  if (prepared.kind !== "prepared") throw Error(prepared.kind);
  // then: only the verified original history and affected owner scope survive
  expect(read).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      owner: approval.owner,
      sync: approval.binding,
      cardIds: ["card-1"],
      files: ["src/current.ts"],
    }),
  );
  const { request } = prepared;
  expect(request.input.mainHistory).toEqual([approved]);
  expect(Object.isFrozen(request.input.mainHistory[0])).toBe(true);
  expect(request.prompt).toContain(JSON.stringify(approved));
  expect(request.prompt).not.toContain(foreignCommit);
  expect(
    decodeConflictRoleResult(request, current, proposal(request, commit)).kind,
  ).toBe("proposal");
  expect(
    decodeConflictRoleResult(
      request,
      current,
      proposal(request, foreignCommit),
    ),
  ).toMatchObject({ kind: "rejected", reason: "unknown-main-source" });
});

it("captures each caller-owned history value once and rejects unreadable or incomplete history before lookup", async () => {
  // given: supplied history with getters and an independently approved main commit
  const { decision, approval } = subject();
  const commit = approval.packet.mainTip;
  const readCommit = vi
    .fn()
    .mockReturnValueOnce(commit)
    .mockReturnValue(foreignCommit);
  const readSummary = vi
    .fn()
    .mockReturnValueOnce("Pinned main")
    .mockReturnValue("Replaced summary");
  const history = [
    {
      get commit() {
        return readCommit();
      },
      get summary() {
        return readSummary();
      },
    },
  ];
  const read = vi.fn(noDecisions);
  const load = vi.fn(async () => instructions);
  // when: reading history immediately with the trusted lookup
  const prepared = await prepareConflictRole(decision, history, load, read);
  // then: validation and rendering read the same values only once
  expect(prepared).toMatchObject({
    kind: "prepared",
    request: { input: { mainHistory: [{ commit, summary: "Pinned main" }] } },
  });
  expect(readCommit).toHaveBeenCalledTimes(1);
  expect(readSummary).toHaveBeenCalledTimes(1);
  read.mockClear();
  load.mockClear();
  // when: inputs are malformed or do not cover the exact F8a history
  const sparse: { commit: string; summary: string }[] = [];
  sparse.length = 1;
  for (const invalid of [
    [{ commit, summary: "  " }],
    [{ commit: foreignCommit, summary: "Unknown main" }],
    [
      {
        get commit(): string {
          throw Error("unreadable");
        },
        summary: "Unknown main",
      },
    ],
    sparse,
  ]) {
    // then: the role is rejected before consulting either port
    await expect(
      prepareConflictRole(decision, invalid, load, read),
    ).resolves.toEqual({ kind: "rejected", reason: "main-history-unverified" });
  }
  expect(read).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

it("rechecks citations against independently observed history even if prepared history is replaced", async () => {
  // given: the exact current reservation and a legitimate prepared request
  const { decision, approval, current } = subject();
  const commit = approval.packet.mainTip;
  const prepared = await prepareConflictRole(
    decision,
    [{ commit, summary: "Pinned main" }],
    async () => instructions,
    noDecisions,
  );
  if (prepared.kind !== "prepared") throw Error(prepared.kind);
  const { request } = prepared;
  // when: a caller substitutes a stale or malformed allowlist but keeps the real reservation
  for (const mainHistory of [
    [{ commit: foreignCommit, summary: "Smuggled commit" }],
    [{ commit, summary: "  " }],
    [],
  ]) {
    const forged = { ...request, input: { ...request.input, mainHistory } };
    // then: neither the foreign citation nor an otherwise known citation can use that request
    for (const cited of [foreignCommit, commit]) {
      expect(
        decodeConflictRoleResult(forged, current, proposal(forged, cited)),
      ).toMatchObject({ kind: "rejected" });
    }
  }
  expect(
    decodeConflictRoleResult(request, current, proposal(request, commit)).kind,
  ).toBe("proposal");
});
