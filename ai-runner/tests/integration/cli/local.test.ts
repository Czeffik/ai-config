import type { EffectSlot } from "../../../src/domain/coordination/effects.js";
import {
  worktreeCustodyKeys,
  type WorktreeCustodian,
} from "../../../src/domain/coordination/identity.js";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as sqlite from "node:sqlite";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { expect, it } from "vitest";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";
import { interruptedCommit } from "../../fixtures/cli/interrupted-commit.js";
import {
  taskWorkspace,
  saveTask,
  recordReview,
  approveTaskViaCli,
  approvedPrerequisite,
  replanRecoveredTask,
  saveSuccessor,
  approveSuccessor,
} from "../../fixtures/cli/task.js";

it("runs both model previews without a store or Python", () => {
  const fixture = cliWorkspace();
  try {
    for (const provider of ["openai", "anthropic"]) {
      const model = fixture.cli([
        "models",
        "deliver-task",
        "--provider",
        provider,
      ]);
      expect(model.code).toBe(0);
      expect(model.data).toMatchObject({ provider, roles: expect.any(Array) });
      const preview = fixture.cli(
        ["models", "deliver-task", "--provider", provider],
        undefined,
        false,
      );
      expect(preview.code).toBe(0);
      expect(preview.stdout).toContain(
        "Live delivery requires an independently reviewed, owner-approved plan and a verified local runtime for OpenAI Codex.",
      );
    }
    expect(existsSync(fixture.store)).toBe(false);
  } finally {
    fixture.dispose();
  }
});

it(
  "requires a released independent review and explicit owner approval for the exact saved plan",
  { timeout: 10_000 },
  () => {
    // given: an owner starts a run and saves a supported draft
    using fixture = taskWorkspace();
    const { cli, repository } = fixture;
    expect(
      cli(["start", "task", "--repo", repository, "--authorize"]).code,
    ).toBe(0);
    expect(
      cli(["save-plan", "task", "--authorize"], fixture.draft({ version: 2 }))
        .code,
    ).toBe(2);
    const draft = cli(["save-plan", "task", "--authorize"], fixture.draft());
    expect(draft.code).toBe(0);
    const ref = draft.data.planRef as string;

    const review = [
      "plan-review",
      "task",
      "--ref",
      ref,
      "--receipt",
      "review-1",
      "--authorize",
    ];
    const approve = ["approve", "task", "--ref", ref];
    // when: the review receipt is absent or still owned by an active writer
    // then: review and approval remain blocked
    expect(cli(review).code).toBe(1);
    expect(cli([...approve, "--authorize"]).code).toBe(1);
    recordReview(fixture, ref, "review-1", "independent-reviewer", () => {
      expect(cli(review).code).toBe(1);
      expect(cli(["resume", "task"]).data).toMatchObject({
        planRef: ref,
        activeSupervisor: true,
      });
    });

    // when: the independent receipt is available and the owner explicitly approves
    // then: a fresh command restores the approved plan without any sessions
    expect(cli(review).data).toMatchObject({
      kind: "reviewed",
      planRef: ref,
    });
    expect(cli(approve).stderr).toContain("[unauthorized]");
    expect(cli([...approve, "--authorize"]).data).toMatchObject({
      kind: "approved",
      planRef: ref,
    });
    expect(cli(["resume", "task"]).data).toMatchObject({
      planStatus: "approved",
      activeSupervisor: false,
      sessionsStarted: 0,
    });
  },
);

it(
  "previews only the approved assignment and backs up the unchanged checkpoint",
  { timeout: 10_000 },
  async () => {
    // given: a reviewed and approved task on the initial main tip
    using fixture = taskWorkspace();
    const { cli, git } = fixture;
    const ref = await approvedPrerequisite(fixture);
    const before = cli(["resume", "task"]).data;
    expect(before).toMatchObject({
      planStatus: "approved",
      activeSupervisor: false,
      sessionsStarted: 0,
    });

    // when: the owner previews assignments and attempts execution without a runtime
    // then: only the named scope is eligible and neither live attempt starts
    expect(
      cli(["assign", "task", "--preview", "--ref", ref]).data,
    ).toMatchObject({
      kind: "preview",
      cardId: "card-1",
      planRef: ref,
      head: fixture.head,
    });
    expect(
      cli(["assign", "task", "other", "--preview", "--ref", ref]).code,
    ).toBe(1);
    expect(
      cli(["execute", "task", "--ref", ref, "--live", "--authorize"]).stderr,
    ).toContain("[preflight]");
    expect(
      cli([
        "execute",
        "task",
        "--ref",
        ref,
        "--resume",
        "--live",
        "--authorize",
      ]).stderr,
    ).toContain("[preflight]");
    expect(cli(["resume", "task"]).data).toEqual(before);

    // when: the owner backs up and reopens the store
    // then: fresh JSON and plain reads preserve the checkpoint and main branch
    expect(cli(["backup", "--to", fixture.backup, "--authorize"]).code).toBe(0);
    expect(
      cli(["resume", "task"], undefined, true, fixture.backup).data,
    ).toEqual(before);
    expect(cli(["status", "task"], undefined, false).stdout).toContain(
      `Plan ${ref} (approved)`,
    );
    using backup = openSqliteRunner(fixture.backup);
    expect(backup.readRun("task")).toMatchObject({
      phase: "implementing",
      sessionsStarted: 0,
    });
    expect(git("branch", "--list")).toBe("* main");

    // when: the branch exists or main has moved
    // then: the same approval cannot authorize either operation
    git("branch", "codex/cli-fixture", fixture.head);
    expect(cli(["assign", "task", "--preview", "--ref", ref]).stderr).toContain(
      "[git-state]",
    );
    git("branch", "-D", "codex/cli-fixture");
    git("commit", "--allow-empty", "-m", "Move main");
    expect(
      cli(["execute", "task", "--ref", ref, "--live", "--authorize"]).stderr,
    ).toContain("[git-state]");
  },
);

it("keeps reads observational and requires an exact generation and explicit owner decision", () => {
  const fixture = cliWorkspace();
  try {
    const { cli, repository, store } = fixture;
    expect(cli(["list"]).data).toMatchObject({ runs: [] });
    expect(existsSync(store)).toBe(false);
    expect(cli(["start", "task", "--repo", repository]).code).toBe(1);
    expect(
      cli(["start", "task", "--repo", repository, "--authorize"]).code,
    ).toBe(0);
    const ask = [
      "ask",
      "task",
      "question",
      "--consequence",
      "Output varies",
      "--recommendation",
      "Use one result",
      "--authorize",
    ];
    const decide = [
      "decide",
      "task",
      "question",
      "--answer",
      "Use one result",
      "--kind",
      "clarification",
      "--authorize",
    ];
    expect(cli(ask).code).toBe(0);
    expect(cli([...decide, "--generation", "1"]).code).toBe(0);
    expect(cli(ask).code).toBe(0);
    expect(cli([...decide, "--generation", "1"]).code).toBe(1);
    expect(cli(["resume", "task"]).data.questions).toMatchObject([
      { id: "question", generation: 2 },
    ]);
    expect(cli([...decide, "--generation", "2"]).code).toBe(0);
  } finally {
    fixture.dispose();
  }
});

it.each(["stopped", "active"])(
  "denies legacy evidence in plain and JSON mode with %s supervision",
  { timeout: 10_000 },
  (supervision) => {
    // given: a private saved draft and the selected supervisor state
    using fixture = taskWorkspace();
    const { cli, git, store, repository } = fixture;
    const ref = saveTask(fixture);
    const bogus = [
      ["check", "task", "card-1", fixture.head, "pass"],
      ["review", "task", "card-1", fixture.head, fixture.operator, "passed"],
      ["verify", "task", fixture.head, "passed"],
      ["ready", "task", fixture.head, "Looks ready"],
      ["record", "task"],
      ["accept", "task", fixture.head, "authorized"],
      ["plan-review", "task", ref, "someone", "passed"],
      ["approve", "task", ref, "I approve"],
      ["register-claim", "task", "worker", "card-1", repository],
      ["worker", "task", "worker", repository],
      ["release-claim", "task", "worker", "stopped"],
      ["resolve-question", "task", "q", "arbitrary text"],
      ["execute", "task", "--live", "--codex"],
    ];

    using db = openSqliteRunner(store);
    if (supervision === "active")
      expect(db.claimSupervisor("task", null)).not.toBeNull();
    const before = cli(["status", "task"]).data;
    // when: the owner presents each legacy form through both output modes
    // then: no command succeeds or emits trusted data
    for (const args of bogus)
      for (const json of [false, true]) {
        const result = cli(args, undefined, json);
        expect(result.code, args[0]).not.toBe(0);
        expect(result.data).toBeUndefined();
      }

    // and: a new process sees the original draft with no extra events or branches
    expect(cli(["status", "task"]).data).toEqual(before);
    expect(db.events("task")).toHaveLength(1);
    expect(git("branch", "--list")).toBe("* main");
  },
);

it("refuses an unfamiliar owner and schema instead of falling back", () => {
  const fixture = cliWorkspace();
  try {
    const { cli, repository, store, head } = fixture;
    {
      using db = openSqliteRunner(store);
      expect(
        db.registerRun({
          runId: "foreign",
          repository,
          head,
          owner: "someone-else",
          revision: 0,
          history: [],
          questions: [],
        }),
      ).toBe("recorded");
    }
    expect(cli(["status", "foreign"]).stderr).toContain("[unauthorized]");
    expect(cli(["status", "fore"]).stderr).toContain("[not-found]");
    expect(cli(["list"]).data).toMatchObject({ runs: [] });
    const { Database } = sqlite as typeof sqlite & {
      Database: typeof sqlite.DatabaseSync;
    };
    {
      const db = new Database(join(store, "runner.sqlite"));
      try {
        db.exec("PRAGMA user_version=9");
      } finally {
        db.close();
      }
    }
    expect(cli(["list"]).stderr).toContain("[store]");
  } finally {
    fixture.dispose();
  }
});

it.each([
  ["empty SQLite", "VACUUM"],
  [
    "legacy SQLite",
    "CREATE TABLE runs (id TEXT); INSERT INTO runs VALUES ('original')",
  ],
  [
    "wrong application",
    "PRAGMA application_id = 42; PRAGMA user_version = 1; VACUUM",
  ],
  [
    "wrong schema version",
    "PRAGMA application_id = 1095324238; PRAGMA user_version = 9; VACUUM",
  ],
  [
    "foreign schema",
    "PRAGMA application_id = 1095324238; PRAGMA user_version = 1; CREATE TABLE foreign_data (id TEXT)",
  ],
])("preserves an existing %s file on reads and attempted writes", (_, sql) => {
  const { cli, repository, store, dispose } = cliWorkspace();
  try {
    mkdirSync(store, { mode: 0o700 });
    const path = join(store, "runner.sqlite");
    const { Database } = sqlite as typeof sqlite & {
      Database: typeof sqlite.DatabaseSync;
    };
    {
      const db = new Database(path);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
    }
    chmodSync(path, 0o600);
    const original = readFileSync(path);
    expect(original.length).toBeGreaterThan(100);
    for (const command of [
      ["status", "unrecognized"],
      ["resume", "unrecognized"],
      ["execute", "unrecognized", "--preview"],
      ["start", "task", "--repo", repository, "--authorize"],
      ["save-plan", "task", "--authorize"],
    ]) {
      const result = cli(command);
      expect(readFileSync(path).equals(original), command.join(" ")).toBe(true);
      expect(readdirSync(store)).toEqual(["runner.sqlite"]);
      expect(result.stderr).toContain("[store]");
    }
  } finally {
    dispose();
  }
});

it.each([
  ["version", "PRAGMA user_version=9"],
  ["schema", "CREATE TABLE foreign_table (id TEXT)"],
])(
  "preserves incompatible %s recorded only in committed WAL during write admission",
  (_, sql) => {
    const { cli, repository, store, dispose } = cliWorkspace();
    try {
      expect(
        cli(["start", "task", "--repo", repository, "--authorize"]).code,
      ).toBe(0);
      const path = join(store, "runner.sqlite");
      const interruption = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { Database } from 'node:sqlite'; const db = new Database(process.argv[1]); db.exec(process.argv[2]); process.exit(0);`,
          path,
          sql,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(interruption.status, interruption.stderr).toBe(0);
      const original = readFileSync(path);
      expect(original.readUInt32BE(60)).toBe(1);
      const journal = readFileSync(`${path}-wal`);
      const names = readdirSync(store);
      for (const command of [
        ["status", "task"],
        ["start", "second", "--repo", repository, "--authorize"],
      ]) {
        const denied = cli(command);
        expect(readFileSync(path).equals(original), command.join(" ")).toBe(
          true,
        );
        expect(readFileSync(`${path}-wal`).equals(journal)).toBe(true);
        expect(readdirSync(store)).toEqual(names);
        expect(denied.stderr).toContain("[store]");
      }
    } finally {
      dispose();
    }
  },
);

it("reads committed live WAL through status, resume and preview without persisting changes", () => {
  const { cli, repository, store, draft, dispose } = cliWorkspace();
  try {
    expect(cli(["resume", "task"]).code).toBe(1);
    expect(cli(["start", "task", "--repo", repository]).code).toBe(1);
    expect(existsSync(store)).toBe(false);
    expect(
      cli(["start", "task", "--repo", repository, "--authorize"]).code,
    ).toBe(0);
    using writer = openStorage(store);
    const path = join(store, "runner.sqlite");
    const original = readFileSync(path);
    const ref = cli(["save-plan", "task", "--authorize"], draft()).data
      .planRef as string;
    expect(ref).toMatch(/^sha256:/);
    expect(readFileSync(path).equals(original)).toBe(true);
    const wal = readFileSync(`${path}-wal`);
    expect(wal.length).toBeGreaterThan(0);
    for (const command of [
      ["status", "task"],
      ["resume", "task"],
      ["execute", "task", "--preview"],
    ]) {
      expect(cli(command).data).toMatchObject({
        planRef: ref,
        planStatus: "draft",
      });
      expect(readFileSync(path).equals(original)).toBe(true);
      expect(readFileSync(`${path}-wal`).equals(wal)).toBe(true);
    }
    expect(writer.read((tx) => tx.all("event", ["task"]))).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("clears only the inspected stopped writer before a plan exists", () => {
  const { cli, store, repository, draft, dispose } = cliWorkspace();
  try {
    expect(
      cli(["start", "task", "--repo", repository, "--authorize"]).code,
    ).toBe(0);
    using raw = openStorage(store);
    const supervisor = { runId: "task", token: "revision-zero-writer" };
    const record = (pid: number) =>
      raw.write((tx) => {
        tx.put("supervisor", ["task"], supervisor);
        tx.put("cli-supervisor", ["task"], { supervisor, pid });
      });
    expect(record(process.pid)).toBe("recorded");
    const command = ["reconcile", "task", "--effect", "supervisor"];
    expect(cli([...command, "--inspect"]).data).toMatchObject({
      status: "active-or-unknown",
      planRef: null,
      observation: null,
    });
    expect(record(2147483647)).toBe("recorded");
    const inspection = cli([...command, "--inspect"]).data;
    expect(inspection).toMatchObject({
      status: "stopped",
      planRef: null,
      observation: expect.stringMatching(/^sha256:/),
    });
    const decision = [
      ...command,
      "--observation",
      inspection.observation,
      "--authorize",
    ];
    expect(cli([...decision, "--ref", "sha256:foreign"]).code).toBe(1);
    expect(cli(["execute", "task", "--preview"]).data.planRef).toBeNull();
    expect(cli(decision).data).toMatchObject({
      kind: "reconciled",
      planRef: null,
    });
    const ref = cli(["save-plan", "task", "--authorize"], draft()).data
      .planRef as string;
    expect(ref).toMatch(/^sha256:/);
    expect(record(2147483647)).toBe("recorded");
    expect(cli(decision).stderr).toContain("[usage]");
    expect(cli([...decision, "--ref", ref]).stderr).toContain(
      "[recovery-required]",
    );
    expect(cli(["resume", "task"]).data.activeSupervisor).toBe(true);
  } finally {
    dispose();
  }
});

it("reconciles an independently stopped local writer without repeating a Git effect", () => {
  const fixture = cliWorkspace();
  try {
    const { cli, store, repository } = fixture;
    expect(
      cli(["start", "task", "--repo", repository, "--authorize"]).code,
    ).toBe(0);
    const ref = cli(["save-plan", "task", "--authorize"], fixture.draft()).data
      .planRef as string;
    using raw = openStorage(store);
    const supervisor = {
      runId: "task",
      token: "disposable-previous-supervisor",
    };
    raw.write((tx) => {
      tx.insert("supervisor", ["task"], supervisor);
      tx.insert("cli-supervisor", ["task"], { supervisor, pid: 2147483647 });
    });
    const command = [
      "reconcile",
      "task",
      "--ref",
      ref,
      "--effect",
      "supervisor",
    ];
    const inspection = cli([...command, "--inspect"]);
    expect(inspection.data).toMatchObject({
      status: "stopped",
      observation: expect.stringMatching(/^sha256:/),
    });
    expect(
      cli([...command, "--observation", "sha256:wrong", "--authorize"]).code,
    ).toBe(1);
    expect(cli(["resume", "task"]).data.activeSupervisor).toBe(true);
    expect(
      cli([
        ...command,
        "--observation",
        inspection.data.observation,
        "--authorize",
      ]).data,
    ).toMatchObject({ kind: "reconciled", effect: "supervisor" });
    expect(cli(["resume", "task"]).data.activeSupervisor).toBe(false);
    expect(cli(["resume", "task"]).data.eventCount).toBe(2);
    expect(
      cli([
        ...command,
        "--observation",
        inspection.data.observation,
        "--authorize",
      ]).code,
    ).toBe(1);
  } finally {
    fixture.dispose();
  }
});

it(
  "recovers only the observed commit after its writer dies and competing custody clears",
  { timeout: 10_000 },
  () => {
    // given: a checked commit observation for an approved task
    using fixture = taskWorkspace();
    const { cli, git, store } = fixture;
    const ref = approveTaskViaCli(fixture);
    const pending = interruptedCommit(fixture, ref);
    const command = [
      "reconcile",
      "task",
      "--ref",
      ref,
      "--effect",
      pending.effectId,
    ];
    expect(cli([...command, "--inspect"]).stderr).toContain(
      "[recovery-required]",
    );
    expect(pending.prepare()).toBe("recorded");
    const inspection = cli([...command, "--inspect"]);
    expect(inspection.stderr).toBe("");
    expect(inspection.data).toMatchObject({
      status: "observed",
      observed: {
        commit: pending.commit,
        tree: pending.tree,
        parents: [fixture.head],
      },
    });
    const decision = [
      ...command,
      "--observation",
      inspection.data.observation,
      "--authorize",
    ];

    // when: the checkout moves, then the authorized writer dies after taking custody
    // then: the stale observation is denied and a fresh inspection identifies the stopped writer
    git(
      "-C",
      pending.path,
      "commit",
      "--allow-empty",
      "-m",
      "Unexpected external change",
    );
    expect(cli(decision).code).toBe(1);
    git("-C", pending.path, "reset", "--hard", pending.commit);
    const preload = new URL(
      "../../fixtures/cli/stop-after-owner-claim.mjs",
      import.meta.url,
    );
    expect(cli(decision, undefined, true, store, preload).signal).toBe(
      "SIGKILL",
    );
    const supervisorInspection = [
      "reconcile",
      "task",
      "--ref",
      ref,
      "--effect",
      "supervisor",
      "--inspect",
    ];
    expect(cli(supervisorInspection).data).toMatchObject({
      status: "stopped",
      observation: null,
      outstanding: [pending.effectId],
    });
    expect(cli(decision).code).toBe(1);
    const retryInspection = cli([...command, "--inspect"]).data;
    expect(retryInspection).toMatchObject({
      writerStatus: "stopped",
      observation: expect.stringMatching(/^sha256:/),
    });
    expect(retryInspection.observation).not.toBe(inspection.data.observation);
    const retry = [
      ...command,
      "--observation",
      retryInspection.observation,
      "--authorize",
    ];

    // when: another process is active or an unrelated effect is outstanding
    // then: neither inspection nor retry changes the original supervisor or its effects
    {
      using raw = openStorage(store);
      const writer = raw.read((tx) =>
        tx.get<{ supervisor: unknown; pid: number }>("cli-supervisor", [
          "task",
        ]),
      )!;
      expect(
        raw.write((tx) =>
          tx.put("cli-supervisor", ["task"], { ...writer, pid: process.pid }),
        ),
      ).toBe("recorded");
      expect(cli([...command, "--inspect"]).data).toMatchObject({
        writerStatus: "active-or-unknown",
        observation: null,
      });
      expect(cli(retry).code).toBe(1);
      expect(raw.read((tx) => tx.get("supervisor", ["task"]))).toEqual(
        writer.supervisor,
      );
      expect(
        raw.write((tx) => {
          tx.put("cli-supervisor", ["task"], writer);
          const slot = tx.get<EffectSlot>("effect", [pending.effectId])!;
          tx.insert("effect", ["unrelated-reservation"], {
            ...slot,
            state: "uncertain",
            reservation: { ...slot.reservation, id: "unrelated-reservation" },
          });
        }),
      ).toBe("recorded");
      expect(cli([...command, "--inspect"]).data).toMatchObject({
        outstanding: ["unrelated-reservation"],
        observation: null,
      });
      expect(cli(retry).code).toBe(1);
      expect(raw.read((tx) => tx.get("supervisor", ["task"]))).toEqual(
        writer.supervisor,
      );
      expect(
        raw.read((tx) =>
          tx.get<EffectSlot>("effect", ["unrelated-reservation"]),
        )?.state,
      ).toBe("uncertain");
      expect(
        raw.write((tx) => tx.delete("effect", ["unrelated-reservation"])),
      ).toBe("recorded");
    }

    // when: the right observation is retried after both holds clear
    // then: only the original commit is recorded, with the old session count and main tip
    expect(cli(retry).data).toMatchObject({
      kind: "recorded",
      commit: pending.commit,
    });
    expect(cli(decision).code).toBe(1);
    expect(cli(["resume", "task"]).data).toMatchObject({
      head: pending.commit,
      sessionsStarted: 2,
    });
    expect(git("-C", pending.path, "rev-parse", "HEAD")).toBe(pending.commit);
    expect(git("rev-parse", "refs/heads/main")).toBe(fixture.head);
  },
);

it(
  "requires fresh main, scope, review and approval before previewing a recovered successor",
  { timeout: 10_000 },
  async () => {
    // given: the owner replans after recovery of a previously observed commit
    using fixture = taskWorkspace();
    const { cli, git } = fixture;
    const { ref, pending, save } = await replanRecoveredTask(fixture);
    // when: the proposed tip or task branch is stale
    // then: the CLI refuses both drafts
    expect(
      cli(save, fixture.draft({ mainTip: "b".repeat(40) })).stderr,
    ).toContain("[git-state]");
    const wrongBranch = JSON.parse(fixture.draft());
    wrongBranch.profile.target.branch = "codex/foreign";
    git("branch", "codex/foreign", pending.commit);
    expect(cli(save, JSON.stringify(wrongBranch)).stderr).toContain(
      "[git-state]",
    );
    git("branch", "-D", "codex/foreign");

    const { successor, review } = saveSuccessor(fixture, save);
    // when: main moves before review
    // then: even the real replacement receipt is refused
    git("commit", "--allow-empty", "-m", "Move main before successor review");
    expect(cli(review).stderr).toContain("[git-state]");
    git("reset", "--hard", fixture.head);

    // when: the owner reviews and approves the exact successor
    // then: previews retain its recovered HEAD and the old approval is stale
    const { execute, assign, expectUnchanged } = approveSuccessor(
      fixture,
      pending,
      successor,
      review,
    );
    expect(cli(["resume", "task"]).data).toMatchObject({
      planStatus: "approved",
      revision: 2,
      head: pending.commit,
      sessionsStarted: 2,
    });
    for (const preview of [execute, assign]) {
      const prepared = cli(preview);
      expect(prepared.stderr).toBe("");
      expect(prepared.data).toMatchObject({
        kind: "preview",
        planRef: successor,
        head: pending.commit,
        cardId: "card-1",
        sessionsStarted: 2,
      });
    }
    expect(
      cli([
        "execute",
        "task",
        "--ref",
        successor,
        "--resume",
        "--live",
        "--authorize",
      ]).stderr,
    ).toContain("[preflight]");
    expect(
      cli(["execute", "task", "--preview", "--ref", ref]).stderr,
    ).toContain("[conflict]");

    expectUnchanged(2);
  },
);

it(
  "rejects successor previews on moved refs or unrelated checkout edits",
  { timeout: 10_000 },
  async () => {
    // given: a newly approved plan retaining the recovered checkout
    using fixture = taskWorkspace();
    const { cli, git } = fixture;
    const { pending, save } = await replanRecoveredTask(fixture);
    const { successor, review } = saveSuccessor(fixture, save);
    const { execute, assign, expectUnchanged } = approveSuccessor(
      fixture,
      pending,
      successor,
      review,
    );
    // when: main moves, the task moves or unrelated bytes appear
    // then: both preview modes refuse each change without damaging the checkout
    git("commit", "--allow-empty", "-m", "Move main before successor preview");
    for (const preview of [execute, assign])
      expect(cli(preview).stderr).toContain("[git-state]");
    git("reset", "--hard", fixture.head);
    git(
      "-C",
      pending.path,
      "commit",
      "--allow-empty",
      "-m",
      "Move owned worktree ref",
    );
    for (const preview of [execute, assign])
      expect(cli(preview).stderr).toContain("[git-state]");
    git("-C", pending.path, "reset", "--hard", pending.commit);
    const stray = join(pending.path, "unrelated.txt");
    writeFileSync(stray, "Preserve unrelated changes\n");
    for (const preview of [execute, assign])
      expect(cli(preview).stderr).toContain("[git-state]");
    expect(readFileSync(stray, "utf8")).toBe("Preserve unrelated changes\n");
    unlinkSync(stray);

    expectUnchanged(2);
  },
);

it(
  "admits renewed custody only at the exact recovered HEAD and successor identity",
  { timeout: 10_000 },
  async () => {
    // given: a reapproved successor and the original physical checkout
    using fixture = taskWorkspace();
    const { cli, store, repository } = fixture;
    const { ref, pending, save } = await replanRecoveredTask(fixture);
    const { successor, review } = saveSuccessor(fixture, save);
    const { execute, assign, expectUnchanged } = approveSuccessor(
      fixture,
      pending,
      successor,
      review,
    );
    // when: the physical checkout has uncertain custody
    // then: both preview modes refuse it until its custody is restored
    {
      using raw = openStorage(store);
      const key = ["worktree-path", pending.path];
      const custody = raw.read((tx) =>
        tx.get<WorktreeCustodian>("worktree-custody", key),
      )!;
      expect(
        raw.write((tx) =>
          tx.put("worktree-custody", key, { ...custody, state: "uncertain" }),
        ),
      ).toBe("recorded");
      for (const preview of [execute, assign])
        expect(cli(preview).stderr).toContain("[git-state]");
      expect(raw.write((tx) => tx.put("worktree-custody", key, custody))).toBe(
        "recorded",
      );
    }
    expect(cli(execute).code).toBe(0);

    // when: a renewal names a foreign plan or another HEAD
    // then: only the exact renewal succeeds and leaves the original links intact
    {
      using raw = openStorage(store);
      const common = join(repository, ".git");
      const pathKey = ["worktree-path", pending.path];
      const original = raw.read((tx) =>
        tx.get<WorktreeCustodian>("worktree-custody", pathKey),
      )!;
      const originalLinks = raw.read((tx) => tx.get("links", ["task", ref]));
      const renewed = {
        ...original.worktree,
        planRef: successor,
        head: pending.commit,
      };
      // Model the trusted F5a renewal transaction. It retains the same physical checkout and generation.
      const replaceCustody = (planRef: string, head = pending.commit) =>
        raw.write((tx) => {
          const worktree = { ...renewed, planRef, head };
          tx.put("worktree", [worktree.id], worktree);
          for (const key of worktreeCustodyKeys(worktree, common))
            tx.put("worktree-custody", key, { ...original, worktree });
        });
      expect(replaceCustody("unrecognized-plan")).toBe("recorded");
      expect(cli(execute).stderr).toContain("[git-state]");
      expect(replaceCustody(successor, fixture.head)).toBe("recorded");
      expect(cli(execute).stderr).toContain("[git-state]");
      expect(replaceCustody(successor)).toBe("recorded");
      for (const preview of [execute, assign])
        expect(cli(preview).data).toMatchObject({
          kind: "preview",
          planRef: successor,
          head: pending.commit,
          sessionsStarted: 2,
        });
      expect(raw.read((tx) => tx.get("links", ["task", ref]))).toEqual(
        originalLinks,
      );
      expect(
        raw.read((tx) => tx.get("execution-head", ["task", successor])),
      ).toBeNull();
    }

    expectUnchanged(2);
  },
);
