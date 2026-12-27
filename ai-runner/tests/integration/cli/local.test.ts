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
import { beforeAll, expect, it } from "vitest";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";

beforeAll(buildCli, 25_000);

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
  "restores an independently reviewed, explicitly approved plan and prepares an assignment without launch",
  { timeout: 30_000 },
  () => {
    const fixture = cliWorkspace();
    try {
      const { cli, git, store, repository } = fixture;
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
      expect(
        cli([
          "plan-review",
          "task",
          "--ref",
          ref,
          "--receipt",
          "review-1",
          "--authorize",
        ]).code,
      ).toBe(1);
      expect(cli(["approve", "task", "--ref", ref, "--authorize"]).code).toBe(
        1,
      );
      {
        using db = openSqliteRunner(store);
        const supervisor = db.claimSupervisor("task", null);
        expect(supervisor).not.toBeNull();
        expect(
          db.run(supervisor!).recordPlanReview({
            id: "review-1",
            runId: "task",
            planRef: ref,
            author: fixture.operator,
            reviewer: "independent-reviewer",
            passed: true,
          }),
        ).toBe("recorded");
        expect(
          cli([
            "plan-review",
            "task",
            "--ref",
            ref,
            "--receipt",
            "review-1",
            "--authorize",
          ]).code,
        ).toBe(1);
        expect(cli(["resume", "task"]).data).toMatchObject({
          planRef: ref,
          activeSupervisor: true,
        });
        using raw = openStorage(store);
        expect(
          raw.write((tx) => {
            tx.expect("supervisor", ["task"], supervisor);
            tx.delete("supervisor", ["task"]);
          }),
        ).toBe("recorded");
      }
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
      expect(cli(review).data).toMatchObject({
        kind: "reviewed",
        planRef: ref,
      });
      expect(cli(approve).stderr).toContain("[unauthorized]");
      expect(cli([...approve, "--authorize"]).data).toMatchObject({
        kind: "approved",
        planRef: ref,
      });
      const before = cli(["resume", "task"]).data;
      expect(before).toMatchObject({
        planStatus: "approved",
        activeSupervisor: false,
        sessionsStarted: 0,
      });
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
      expect(cli(["backup", "--to", fixture.backup, "--authorize"]).code).toBe(
        0,
      );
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
      git("branch", "codex/cli-fixture", fixture.head);
      expect(
        cli(["assign", "task", "--preview", "--ref", ref]).stderr,
      ).toContain("[git-state]");
      git("branch", "-D", "codex/cli-fixture");
      git("commit", "--allow-empty", "-m", "Move main");
      expect(
        cli(["execute", "task", "--ref", ref, "--live", "--authorize"]).stderr,
      ).toContain("[git-state]");
    } finally {
      fixture.dispose();
    }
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

it(
  "denies legacy evidence and leaves the same records with active and stopped supervision",
  { timeout: 30_000 },
  () => {
    const fixture = cliWorkspace();
    try {
      const { cli, git, store, repository } = fixture;
      expect(
        cli(["start", "task", "--repo", repository, "--authorize"]).code,
      ).toBe(0);
      const ref = cli(["save-plan", "task", "--authorize"], fixture.draft())
        .data.planRef as string;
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
      for (const active of [false, true]) {
        if (active) expect(db.claimSupervisor("task", null)).not.toBeNull();
        const before = cli(["status", "task"]).data;
        for (const args of bogus)
          for (const json of [false, true]) {
            const result = cli(args, undefined, json);
            expect(result.code, args[0]).not.toBe(0);
            expect(result.data).toBeUndefined();
          }
        expect(cli(["status", "task"]).data).toEqual(before);
        expect(db.events("task")).toHaveLength(1);
        expect(git("branch", "--list")).toBe("* main");
      }
    } finally {
      fixture.dispose();
    }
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
  "recovers an independently observed commit after its CLI writer dies and prepares the successor",
  { timeout: 60_000 },
  async () => {
    const { interruptedCommit } =
      await import("../../fixtures/cli/interrupted-commit.js");
    const fixture = cliWorkspace();
    try {
      const { cli, git, store, repository } = fixture;
      expect(
        cli(["start", "task", "--repo", repository, "--authorize"]).code,
      ).toBe(0);
      const ref = cli(["save-plan", "task", "--authorize"], fixture.draft())
        .data.planRef as string;
      {
        using db = openSqliteRunner(store);
        const supervisor = db.claimSupervisor("task", null)!;
        expect(
          db.run(supervisor).recordPlanReview({
            id: "review-1",
            runId: "task",
            planRef: ref,
            author: fixture.operator,
            reviewer: "independent-reviewer",
            passed: true,
          }),
        ).toBe("recorded");
        using raw = openStorage(store);
        expect(
          raw.write((tx) => {
            tx.expect("supervisor", ["task"], supervisor);
            tx.delete("supervisor", ["task"]);
          }),
        ).toBe("recorded");
      }
      expect(
        cli([
          "plan-review",
          "task",
          "--ref",
          ref,
          "--receipt",
          "review-1",
          "--authorize",
        ]).code,
      ).toBe(0);
      expect(cli(["approve", "task", "--ref", ref, "--authorize"]).code).toBe(
        0,
      );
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
      expect(
        cli([
          "replan",
          "task",
          "--ref",
          ref,
          "--reason",
          "Owner changed requirements",
          "--authorize",
        ]).code,
      ).toBe(0);
      const save = ["save-plan", "task", "--ref", ref, "--authorize"];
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
      const change = cli(save, fixture.draft());
      expect(change.stderr).toBe("");
      const successor = change.data.planRef as string;
      {
        using db = openSqliteRunner(store);
        const supervisor = db.claimSupervisor("task", null)!;
        expect(
          db.run(supervisor).recordPlanReview({
            id: "review-2",
            runId: "task",
            planRef: successor,
            author: fixture.operator,
            reviewer: "another-reviewer",
            passed: true,
          }),
        ).toBe("recorded");
        using raw = openStorage(store);
        expect(
          raw.write((tx) => {
            tx.expect("supervisor", ["task"], supervisor);
            tx.delete("supervisor", ["task"]);
          }),
        ).toBe("recorded");
      }
      const review = [
        "plan-review",
        "task",
        "--ref",
        successor,
        "--receipt",
        "review-2",
        "--authorize",
      ];
      git("commit", "--allow-empty", "-m", "Move main before successor review");
      expect(cli(review).stderr).toContain("[git-state]");
      git("reset", "--hard", fixture.head);
      const refs = git("for-each-ref", "--format=%(refname) %(objectname)");
      const worktrees = git("worktree", "list", "--porcelain");
      const index = git("-C", pending.path, "ls-files", "--stage");
      expect(cli(review).code).toBe(0);
      expect(
        cli(["approve", "task", "--ref", successor, "--authorize"]).code,
      ).toBe(0);
      expect(cli(["resume", "task"]).data).toMatchObject({
        planStatus: "approved",
        revision: 2,
        head: pending.commit,
        sessionsStarted: 2,
      });
      const execute = ["execute", "task", "--preview", "--ref", successor];
      const assign = ["assign", "task", "--preview", "--ref", successor];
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
      git(
        "commit",
        "--allow-empty",
        "-m",
        "Move main before successor preview",
      );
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
        expect(
          raw.write((tx) => tx.put("worktree-custody", key, custody)),
        ).toBe("recorded");
      }
      expect(cli(execute).code).toBe(0);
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
      expect(cli(["status", "task"]).data).toMatchObject({
        sessionsStarted: 2,
        activeSupervisor: false,
      });
      expect(git("for-each-ref", "--format=%(refname) %(objectname)")).toBe(
        refs,
      );
      expect(git("worktree", "list", "--porcelain")).toBe(worktrees);
      expect(git("-C", pending.path, "ls-files", "--stage")).toBe(index);
      expect(git("-C", pending.path, "rev-parse", "HEAD")).toBe(pending.commit);
      expect(git("rev-parse", "refs/heads/main")).toBe(fixture.head);
    } finally {
      fixture.dispose();
    }
  },
);
