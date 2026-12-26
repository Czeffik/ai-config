import { expect } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { compete, type recoveryWorkspace } from "./workspace.js";

type Workspace = ReturnType<typeof recoveryWorkspace>;
type Response = ReturnType<Workspace["invoke"]>;
type Checkpoint = { kind: string; epochDigest: string };
type Verification = {
  runId: string;
  planRef: string;
  id: string;
  head: string;
  candidate: string;
};

const contention =
  "ai-runner [conflict] Foreground custody denied (active-supervisor).\n";

export function recoveryReads(
  fixture: Workspace,
  runId: string,
  planRef: string,
) {
  const read = (args: string[]) => {
    const result = fixture.cli(args);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    return result.data;
  };
  const stored = <T>(name: string, ...key: string[]) => {
    using db = openStorage(fixture.store, "read-only");
    return db.read((tx) => tx.get<T>(name, key));
  };
  return {
    owner: { runId, planRef },
    status: () => read(["status", runId]),
    inspect: (...flags: string[]) =>
      read(["reconcile", runId, "--ref", planRef, "--inspect", ...flags]),
    evidence: (receipt: string) => read(["evidence", runId, receipt]),
    report: () => read(["report", runId]),
    stored,
    checkpoint: () => stored<Checkpoint>("local-checkpoint", runId),
  };
}

export async function competeForRecovery(fixture: Workspace, resume: string[]) {
  const outcomes = await compete(fixture, resume);
  const responses = outcomes.filter(
    ({ code, signal, stderr }) =>
      !(code === 1 && signal === null && stderr === contention),
  );
  expect(responses.length, JSON.stringify(outcomes)).toBeGreaterThan(0);
  return responses;
}

export function expectNewEpoch(
  checkpoint: Checkpoint | null,
  previous?: string,
) {
  expect(checkpoint).toMatchObject({
    kind: "checkpointed",
    epochDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(checkpoint?.epochDigest).not.toBe(previous);
}

export function expectReadyResponses(
  responses: readonly Response[],
  verification: Verification,
  firstRound: boolean,
) {
  const { runId, planRef } = verification;
  for (const response of responses)
    expect(response).toMatchObject({
      code: 0,
      signal: null,
      stderr: "",
      data: { runId, planRef },
    });
  const delivery = responses.map(({ data }) => data.delivery);
  const waiting = { kind: "wait", reason: "human-acceptance" };
  if (firstRound) {
    const progress = { kind: "ready", verification };
    expect(delivery).toContainEqual(progress);
    for (const response of delivery) {
      if (response.kind === "ready") expect(response).toEqual(progress);
      else expect(response).toEqual(waiting);
    }
  } else {
    for (const response of delivery) expect(response).toEqual(waiting);
  }
}
