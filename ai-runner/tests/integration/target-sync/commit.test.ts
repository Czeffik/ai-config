import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalTargetSync } from "../../../src/infrastructure/target-sync/git.js";
import {
  reconcileTargetSync,
  startTargetSync,
} from "../../../src/interfaces/target-sync/commit.js";
import {
  refEffectHold,
  type EffectIntent,
} from "../../../src/domain/coordination/effects.js";
import {
  refWriter,
  writerDeadline,
} from "../../fixtures/target-sync/ref-writer.js";
import { createWorkspace } from "../../fixtures/workspace.js";
import { reviewedCleanSync } from "../../fixtures/target-sync/stage.js";
import {
  decideSyncCommit,
  recordSyncHead,
} from "../../../src/domain/conflicts/sync.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { writeCommit } from "../../../src/infrastructure/git/objects.js";
import { GitSession } from "../../../src/infrastructure/git/repository.js";
import { syncRoots } from "./fixtures.js";

type Step = EffectIntent["expected"];

async function ready(roots: string[]) {
  const context = await reviewedCleanSync(roots);
  const { fixture, git, integration, binding, owner, commit } = context;
  const { reservation, expected } = commit;
  const { update } = reservation.target;
  const authority = {
    owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 150,
  };
  let facts: Step = {
    version: reservation.expectedVersion + 1,
    reservation,
    authority,
    state: "reserved",
    slot: { reservation, state: "reserved" },
    sync: binding,
    checkerHold: null,
    refHold: refEffectHold(reservation, "reserved"),
    stageCheckGate: expected.stageCheckGate,
  };
  let starts = 0;
  let writes = 0;
  let beforeReturn = () => {};
  type Stored = NonNullable<Parameters<typeof recordSyncHead>[1]["sync"]>;
  type Observation = NonNullable<
    Parameters<typeof recordSyncHead>[1]["observed"]
  >;
  let receipt: Stored["receipt"] = null;
  let observed: Observation | null = null;
  const status = (state: Step["state"]): Stored["status"] =>
    receipt ? "recorded" : state === "observed" ? "executing" : state;
  const ports = {
    git,
    now: () => 10,
    readEffect: () => facts,
    effects: {
      digest: () => "unused",
      integration: () => null,
      async apply(intent: EffectIntent) {
        const before =
          facts.state === "reserved" && intent.next === "verified-absent"
            ? { ...facts, observation: intent.observation }
            : facts;
        if (!same(intent.expected, before)) return "conflict" as const;
        facts = {
          ...before,
          version: facts.version + 1,
          state: intent.next,
          slot: { reservation, state: intent.next },
          refHold: intent.refHold ?? null,
        };
        if (intent.disposition === "start") {
          starts++;
          beforeReturn();
        }
        return "recorded" as const;
      },
    },
    writerStopped: () => true,
    observeEffect(observation: NonNullable<EffectIntent["observation"]>) {
      facts = { ...facts, observation };
      return "recorded" as const;
    },
    observeCommit(_: string, observation: Observation) {
      if (observed) return "conflict" as const;
      observed = observation;
      return "recorded" as const;
    },
    readSync: (): Stored => ({
      intent: commit,
      status: status(facts.state),
      receipt,
    }),
    head: {
      async apply(
        intent: Parameters<Parameters<typeof recordSyncHead>[2]["apply"]>[0],
      ) {
        if (
          receipt ||
          facts.state !== "observed" ||
          !same(intent.observation, observed)
        )
          return "conflict" as const;
        receipt = intent.receipt;
        facts = { ...facts, version: facts.version + 1 };
        writes++;
        return "recorded" as const;
      },
    },
  };
  const command = {
    kind: "start" as const,
    observation: null,
    authority,
    reservation,
    now: 10,
    expectedVersion: facts.version,
  };
  return {
    ...fixture,
    integration,
    commitInput: context.commitInput,
    gitSource: fixture.git,
    update,
    ports,
    command,
    starts: () => starts,
    writes: () => writes,
    beforeReturn(callback: typeof beforeReturn) {
      beforeReturn = callback;
    },
  };
}

it("starts exactly one checked ref effect and recovers the exact two-parent commit from a new adapter", async () => {
  // given: current stage gate and a durably reserved task-side update
  using owned = syncRoots();
  const fixture = await ready(owned.roots);
  const { integration, signature, ports, update, command } = fixture;

  // when: simulating restart after the physical update and redelivering the attempt
  const first = await startTargetSync(command, integration, signature, ports);
  const duplicate = await startTargetSync(
    command,
    integration,
    signature,
    ports,
  );
  const fresh = new LocalTargetSync(fixture.options);
  const observed = fresh.inspect(integration, ports.readEffect().slot!);
  const reconciled = await reconcileTargetSync(
    command.reservation.id,
    integration,
    { ...ports, git: fresh },
  );
  const replay = await reconcileTargetSync(
    command.reservation.id,
    integration,
    { ...ports, git: fresh },
  );

  // then: only the task ref moved, the index is clean and recovery does not write
  expect(first).toMatchObject({ kind: "executed" });
  expect(duplicate.kind).not.toBe("executed");
  expect(fixture.starts()).toBe(1);
  expect(fixture.writes()).toBe(1);
  expect(reconciled).toMatchObject({
    kind: "recorded",
    receipt: {
      head: update.commit,
      candidate: update.tree,
      parents: update.parents,
      reviewId: "independent-sync-review",
      checkReceiptIds: ["stage-pass"],
    },
  });
  if (reconciled.kind !== "recorded") throw Error(reconciled.kind);
  expect(replay).toMatchObject({
    kind: "duplicate",
    receipt: reconciled.receipt,
  });
  expect(fixture.gitSource("show", "-s", "--format=%P", integration.ref)).toBe(
    update.parents.join(" "),
  );
  expect(fixture.gitSource("rev-parse", "main")).toBe(fixture.binding.mainTip);
  expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
  expect(observed).toMatchObject({
    status: "observed",
    observation: {
      tree: update.tree,
      commit: update.commit,
      parents: update.parents,
    },
  });
  expect(fixture.gitSource("rev-parse", integration.ref)).toBe(update.commit);
}, 10_000);

it("records the original stopped update after local main advances", async () => {
  // given: the authorized writer installed the two-parent commit
  using owned = syncRoots();
  const fixture = await ready(owned.roots);
  const { integration, signature, ports, update, command } = fixture;
  const started = await startTargetSync(command, integration, signature, ports);
  expect(started.kind).toBe("executed");

  // when: main moves before reconciliation and the original writer is confirmed stopped
  const later = fixture.moveMain();
  const git = new LocalTargetSync(fixture.options);
  const reconcile = (writerStopped: boolean) =>
    reconcileTargetSync(command.reservation.id, integration, {
      ...ports,
      git,
      writerStopped: () => writerStopped,
    });
  expect((await reconcile(false)).kind).toBe("paused");
  const recorded = await reconcile(true);

  // then: only the exact old parent pair is recorded and replay returns the same receipt
  expect(recorded).toMatchObject({
    kind: "recorded",
    receipt: { head: update.commit, parents: update.parents },
  });
  if (recorded.kind !== "recorded") throw Error(recorded.kind);
  expect(await reconcile(true)).toMatchObject({
    kind: "duplicate",
    receipt: recorded.receipt,
  });
  expect(fixture.writes()).toBe(1);
  expect(fixture.gitSource("rev-parse", "main")).toBe(later);
  expect(fixture.gitSource("rev-parse", integration.ref)).toBe(update.commit);
}, 10_000);

it("passes transaction words in ordinary arguments to Git unchanged", () => {
  // given: a private writer with shell metacharacters in its path and arguments
  const deadline = writerDeadline();
  const fixture = createWorkspace("writer ' $& (test) ", () => ({}));
  try {
    const checkpoint = join(fixture.root, "ref-writer-checkpoint");
    const writer = refWriter(fixture.root, "/usr/bin/git", {
      deadline,
      interruption: "after-prepare",
      checkpoint,
    });
    const args = [
      "rev-parse",
      "--sq-quote",
      "update-ref",
      "--stdin",
      "a ' $HOME *",
      "",
      "two\nlines",
    ];
    const options = {
      cwd: fixture.root,
      env: {
        HOME: fixture.root,
        TMPDIR: fixture.root,
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      timeout: 5000,
      stdio: "pipe" as const,
    };
    // when: these words are data for a read-only command
    const output = execFileSync(writer, args, options);
    // then: Git sees the original argument boundaries and the writer does not run
    expect(output).toEqual(execFileSync("/usr/bin/git", args, options));
    expect(existsSync(checkpoint)).toBe(false);
  } finally {
    fixture.dispose();
  }
});

it.each(["after-prepare", "after-cas", "move-main", "replay"] as const)(
  "reaps stalled Git at %s without claiming a completed transaction",
  (step) => {
    // given: a writer that ignores graceful termination at the selected boundary
    const deadline = writerDeadline(800);
    const fixture = createWorkspace("stalled-writer-", () => ({}));
    try {
      const checkpoint = join(fixture.root, "checkpoint");
      const git = join(fixture.root, "git");
      writeFileSync(
        git,
        `#!/bin/sh
if [ "$STEP" = replay ] && [ "$1" != update-ref ]; then exit 0; fi
trap '' TERM
echo $$ > pid
exec /bin/sleep 1.8
`,
        { mode: 0o700 },
      );
      const writer = refWriter(fixture.root, git, {
        deadline,
        checkpoint,
        ...(step === "move-main" || step === "replay"
          ? {
              common: fixture.root,
              before: "a",
              after: "b",
              taskPath: fixture.root,
              changeTask: false,
            }
          : { interruption: step }),
      });

      // when: the private transaction runs out of time
      const started = performance.now();
      const result = spawnSync(
        writer,
        ["update-ref", "--create-reflog", "-m", "fixture", "--stdin"],
        {
          cwd: fixture.root,
          env: { HOME: fixture.root, PATH: "/usr/bin:/bin", STEP: step },
          input: "prepare\ncommit\n",
          timeout: 3000,
          killSignal: "SIGKILL",
        },
      );

      // then: the wrapper reports expiry only after Git has stopped
      expect(performance.now() - started).toBeLessThan(1800);
      expect(result.status).toBe(124);
      expect(existsSync(checkpoint)).toBe(false);
      const pid = Number(readFileSync(join(fixture.root, "pid"), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
    } finally {
      fixture.dispose();
    }
  },
);

it.each(["before-writer", "after-prepare", "after-cas"] as const)(
  "recovers only the original writer's ref update after interruption at %s",
  async (interruption) => {
    const deadline = writerDeadline();
    // given: an exact reserved commit and a stoppage at a selected writer boundary
    using owned = syncRoots();
    const fixture = await ready(owned.roots);
    const { integration, options, ports, update, command, signature } = fixture;
    writeCommit(new GitSession(options), { update, signature });
    const refs = fixture.gitSource("for-each-ref", "--format=%(refname)");
    let git = ports.git;
    if (interruption === "before-writer") {
      fixture.beforeReturn(() => {
        throw Error("Interrupted after durable admission");
      });
    } else {
      const executable = refWriter(fixture.root, options.executable, {
        deadline,
        interruption,
        checkpoint: join(fixture.root, "ref-writer-checkpoint"),
      });
      git = new LocalTargetSync({ ...options, executable });
    }

    // when: a stopped writer is followed by an exact external task ref change
    // if the original writer did not commit
    const start = await startTargetSync(command, integration, signature, {
      ...ports,
      git,
    });
    const wrote = interruption === "after-cas";
    expect(start.kind).toBe("paused");
    expect(ports.readEffect().state).toBe("executing");
    expect(fixture.gitSource("rev-parse", integration.ref)).toBe(
      wrote ? update.commit : fixture.binding.taskHead,
    );
    if (interruption !== "before-writer")
      expect(
        readFileSync(join(fixture.root, "ref-writer-checkpoint"), "utf8"),
      ).toBe(interruption);
    if (!wrote) {
      fixture.gitAt(
        integration.path,
        "read-tree",
        "--reset",
        "-u",
        update.tree,
      );
      fixture.gitAt(
        integration.path,
        "update-ref",
        "--no-deref",
        "-m",
        "External task ref change",
        integration.ref,
        update.commit,
        fixture.binding.taskHead,
      );
    }
    const fresh = new LocalTargetSync(options);
    const recover = () =>
      reconcileTargetSync(command.reservation.id, integration, {
        ...ports,
        git: fresh,
      });
    const first = await recover();
    const second = await recover();

    // then: only the authorized completed CAS can produce one durable receipt
    expect(first.kind).toBe(wrote ? "recorded" : "paused");
    expect(second.kind).toBe(wrote ? "duplicate" : "paused");
    expect(fixture.writes()).toBe(wrote ? 1 : 0);
    expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
    expect(fixture.gitSource("rev-parse", integration.ref)).toBe(update.commit);
    expect(fixture.gitSource("rev-parse", "main")).toBe(
      fixture.binding.mainTip,
    );
    expect(fixture.gitSource("for-each-ref", "--format=%(refname)")).toBe(refs);
  },
  10_000,
);

it("withholds the receipt when the original linked checkout is replaced at the same path", async () => {
  // given: the authorized writer completed its exact transaction
  using owned = syncRoots();
  const fixture = await ready(owned.roots);
  const { command, integration, signature, ports, options, update } = fixture;
  expect(
    (await startTargetSync(command, integration, signature, ports)).kind,
  ).toBe("executed");

  // when: the same path and Git metadata point to a different clean checkout
  const original = join(fixture.root, "original-task-worktree");
  renameSync(integration.path, original);
  cpSync(original, integration.path, { recursive: true });
  const fresh = new LocalTargetSync(options);
  expect(fixture.gitAt(integration.path, "rev-parse", "HEAD")).toBe(
    update.commit,
  );
  expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
  const recovered = await reconcileTargetSync(
    command.reservation.id,
    integration,
    { ...ports, git: fresh },
  );

  // then: the CAS only proves the update in its original physical checkout
  expect(recovered.kind).toBe("paused");
  expect(fixture.writes()).toBe(0);
}, 10_000);

it("does not touch the task ref when main moves during review or during durable effect admission", async () => {
  for (const timing of ["before-start", "during-start"]) {
    // given: reviewed evidence for an older main
    using owned = syncRoots();
    const fixture = await ready(owned.roots);
    let later: string;
    if (timing === "before-start") later = fixture.moveMain();
    else
      fixture.beforeReturn(() => {
        later = fixture.moveMain();
      });

    // when: applying the reviewed start against the new main
    const result = await startTargetSync(
      fixture.command,
      fixture.integration,
      fixture.signature,
      fixture.ports,
    );

    // then: neither branch is written by the adapter, and the task checkout stays clean
    expect(result.kind).toBe(
      timing === "before-start" ? "verified-absent" : "stopped-absent",
    );
    expect(fixture.starts()).toBe(timing === "before-start" ? 0 : 1);
    expect(fixture.gitSource("rev-parse", "main")).toBe(later!);
    expect(fixture.gitSource("rev-parse", fixture.integration.ref)).toBe(
      fixture.binding.taskHead,
    );
    expect(
      fixture.gitAt(fixture.integration.path, "status", "--porcelain"),
    ).toBe("");
  }
}, 10_000);

it.each([
  "forward",
  "dirty",
  "rewritten",
  "other Git failure",
  "forward again after rejection",
  "rewritten after rejection",
  "rewritten before rejection, merged later",
])(
  "settles only a verified forward main compare failure at the Git transaction (%s)",
  async (scenario) => {
    const changeTask = scenario === "dirty";
    const deadline = writerDeadline();
    // given: a writer that advances fixture main only when Git reaches update-ref
    using owned = syncRoots();
    const fixture = await ready(owned.roots);
    const { integration, binding, options, ports } = fixture;
    const tree = fixture.gitSource("rev-parse", "main^{tree}");
    const later = fixture.gitSource(
      "commit-tree",
      tree,
      ...(scenario === "rewritten" ||
      scenario === "rewritten before rejection, merged later"
        ? []
        : ["-p", binding.mainTip]),
      "-m",
      "Interleaved main update",
    );
    const afterRejectionParents = {
      "forward again after rejection": [later],
      "rewritten after rejection": [binding.mainTip],
      "rewritten before rejection, merged later": [binding.mainTip, later],
    } as Record<string, string[]>;
    const parents = afterRejectionParents[scenario];
    const afterRejection = parents
      ? fixture.gitSource(
          "commit-tree",
          tree,
          ...parents.flatMap((parent) => ["-p", parent]),
          "-m",
          "Change main after the exact Git compare rejection",
        )
      : null;
    const checkpoint = join(fixture.root, "ref-writer-checkpoint");
    const executable = refWriter(fixture.root, options.executable, {
      deadline,
      checkpoint,
      common: options.gitCommonDirectory,
      before: binding.mainTip,
      after: later,
      taskPath: integration.path,
      changeTask,
      genericFailure: scenario === "other Git failure",
      afterRejection,
    });
    const git = new LocalTargetSync({ ...options, executable });

    // when: preview evidence expires after the exact candidate has been staged
    const result = await startTargetSync(
      fixture.command,
      integration,
      fixture.signature,
      { ...ports, git },
    );

    // then: only the fixture's external main movement occurred
    expect(readFileSync(checkpoint, "utf8")).toBe(
      scenario === "other Git failure" ? "generic-failure" : "replayed",
    );
    expect(result.kind).toBe(
      scenario === "forward" || scenario === "forward again after rejection"
        ? "stopped-absent"
        : "paused",
    );
    expect(fixture.gitSource("rev-parse", "main")).toBe(
      afterRejection ?? later,
    );
    expect(fixture.gitSource("rev-parse", integration.ref)).toBe(
      binding.taskHead,
    );
    const inspection = git.inspect(integration, ports.readEffect().slot!);
    if (changeTask) {
      expect(inspection.status).toBe("unknown");
      const unfamiliar = join(integration.path, "unfamiliar");
      expect(readFileSync(unfamiliar, "utf8")).toBe("keep this edit\n");
      const fresh = new LocalTargetSync(options);
      expect(
        fresh.restoreUnapplied(integration, ports.readEffect().slot!).status,
      ).toBe("unknown");
      // The test owns this edit and clears it before exercising an explicit resume.
      rmSync(unfamiliar);
      const notStopped = await reconcileTargetSync(
        fixture.command.reservation.id,
        integration,
        { ...ports, git: fresh, writerStopped: () => false },
      );
      expect(notStopped.kind).toBe("paused");
      expect(fresh.inspect(integration, ports.readEffect().slot!).status).toBe(
        "unknown",
      );
      const resumed = await reconcileTargetSync(
        fixture.command.reservation.id,
        integration,
        { ...ports, git: fresh },
      );
      expect(resumed.kind).toBe("verified-absent");
      expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
    } else {
      expect(inspection.status).toBe("absent");
      expect(fixture.gitAt(integration.path, "status", "--porcelain")).toBe("");
    }
  },
  10_000,
);

it("refuses a missing independent review or a substituted check receipt before any Git effect", async () => {
  // given: independently produced evidence for an exact tree
  using owned = syncRoots();
  const fixture = await ready(owned.roots);
  const { command, facts, source } = fixture.commitInput;

  // when: supplying only a review ID or a check lookup that cannot verify its receipt
  const unreviewed = decideSyncCommit(
    command,
    { ...facts, review: null },
    source,
  );
  const unchecked = decideSyncCommit(command, facts, {
    ...source,
    syncCheck: () => null,
  });

  // then: authorization does not exist and no task or main ref changes
  expect(unreviewed.kind).not.toBe("eligible");
  expect(unchecked.kind).not.toBe("eligible");
  expect(fixture.starts()).toBe(0);
  expect(fixture.gitSource("rev-parse", fixture.integration.ref)).toBe(
    fixture.binding.taskHead,
  );
  expect(fixture.gitSource("rev-parse", "main")).toBe(fixture.binding.mainTip);
}, 10_000);
