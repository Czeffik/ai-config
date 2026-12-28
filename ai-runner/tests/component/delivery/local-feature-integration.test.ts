import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type TestContext } from "vitest";
import { counterFeature } from "../../fixtures/cli/local-feature.js";
import { runFeature } from "../../../src/infrastructure/config/local-feature.js";
import { integrateFeature } from "../../../src/infrastructure/config/local-feature-integration.js";
import type { IntegrationPair } from "../../../src/domain/local-feature-integration.js";

async function ready(ctx: TestContext) {
  const f = counterFeature(ctx);
  const outcome = await runFeature(f.input, {
    ask: f.ask,
    approve: async () => true,
    notice: () => {},
  });
  expect(outcome.kind).toBe("ready");
  const { taskId: id, ref, directory, worktree } = outcome.feature;
  const feature = f.git("rev-parse", ref);
  const main = f.git("rev-parse", "main");
  const tree = f.git("rev-parse", feature + "^{tree}");
  const preview = () => f.cli(["local-integrate", id]);
  const journal = () => readFileSync(join(directory, "journal.json"), "utf8");
  const run = (
    exclusive: () => Promise<boolean>,
    confirm: (pair: IntegrationPair) => Promise<IntegrationPair | null>,
  ) => integrateFeature(f.store, id, { show: () => {}, exclusive, confirm });
  return {
    ...f,
    id,
    ref,
    worktree,
    feature,
    main,
    tree,
    preview,
    journal,
    run,
  };
}

const scenario = test.skipIf(!process.env.AI_RUNNER_LOCAL_JDK);
scenario(
  "requires a released main and fresh separate consent for exactly one fast-forward",
  { timeout: 90000 },
  async (ctx) => {
    // given: an independently verified feature and a checked out main
    const f = await ready(ctx);
    const before = f.primary();
    const initial = f.journal();
    const busy = f.preview();
    expect(busy.data).toMatchObject({
      kind: "local-integration",
      result: "blocked",
      reason: "main-in-use",
      main: f.main,
      feature: f.feature,
      tree: f.tree,
      ref: f.ref,
    });
    expect(busy.data.diff).toContain("CounterTest.java");
    expect(f.primary()).toEqual(before);
    f.git("switch", "-c", "personal");
    writeFileSync(join(f.repository, "private.note"), "retain\n");
    const user = f.primary();
    const noTerminal = f.preview();
    expect(noTerminal.data).toMatchObject({
      result: "preview",
      main: f.main,
      feature: f.feature,
    });
    const yes = async () => true;
    // when: either the maintenance window or exact consent is absent or mismatched
    expect(
      (
        await f.run(
          async () => false,
          async () => {
            throw Error("Unexpected pair prompt");
          },
        )
      ).data.result,
    ).toBe("declined");
    expect((await f.run(yes, async () => null)).data.result).toBe("declined");
    expect(
      (
        await f.run(yes, async (pair) => ({
          ...pair,
          version: pair.version + 1,
        }))
      ).data.result,
    ).toBe("declined");
    expect(f.primary()).toEqual(user);
    expect(f.journal()).toEqual(initial);
    // when: the isolated test owner grants exactly the inspected pair
    let confirmations = 0;
    const result = await f.run(yes, async (pair) => {
      expect(pair).toMatchObject({
        main: f.main,
        feature: f.feature,
        tree: f.tree,
        featureRef: f.ref,
        taskId: f.id,
      });
      await expect(f.run(yes, async () => null)).rejects.toThrow();
      confirmations++;
      return pair;
    });
    // then: one fast-forward and no other user checkout effects
    console.log(
      JSON.stringify({
        start: f.main,
        feature: f.feature,
        tree: f.tree,
        after: f.git("rev-parse", "main"),
        confirmations,
      }),
    );
    expect(confirmations).toBe(1);
    expect(result.data).toMatchObject({
      result: "integrated",
      main: f.feature,
      feature: f.feature,
      tree: f.tree,
    });
    expect(f.primary()).toEqual({ ...user, main: f.feature });
    expect(f.git("rev-parse", f.ref)).toBe(f.feature);
    expect(f.git("rev-parse", "main^{tree}")).toBe(f.tree);
    const settled = f.journal();
    expect(f.cli(["local-status", f.id]).data.tasks[0]).toMatchObject({
      phase: "integrated",
      pending: [],
      integrated: true,
    });
    expect(f.preview().code).toBe(1);
    expect(f.journal()).toEqual(settled);
    // when: the retained approval no longer proves the maintenance window
    const { hash } =
      await import("../../../src/infrastructure/config/repository.js");
    const { state } = JSON.parse(settled);
    const missing = structuredClone(state);
    missing.recorded = [];
    const file = join(f.store + "-local", f.id, "journal.json");
    const bytes = JSON.stringify({
      state: missing,
      digest: hash(JSON.stringify(missing)),
    });
    writeFileSync(file, bytes);
    expect(f.cli(["local-status", f.id]).data.tasks[0]).toMatchObject({
      integrated: false,
      verified: false,
      pending: expect.arrayContaining(["recovery"]),
    });
    expect(readFileSync(file, "utf8")).toBe(bytes);
    state.integration.consent.exclusive = false;
    writeFileSync(
      join(f.store + "-local", f.id, "journal.json"),
      JSON.stringify({ state, digest: hash(JSON.stringify(state)) }),
    );
    // then: inspection holds the contradictory record without moving either ref
    expect(f.cli(["local-status", f.id]).data.tasks[0].integrated).toBe(false);
    expect(
      f
        .git("reflog", "show", "--format=%gs", "main")
        .split("\n")
        .filter((x) => x.includes("ai-runner")),
    ).toHaveLength(1);
  },
);

scenario(
  "refuses a real main checkout and changed refs between preview and consent",
  { timeout: 90000 },
  async (ctx) => {
    // given: an eligible preview and a clean personal branch
    const f = await ready(ctx);
    f.git("switch", "-c", "personal");
    const initial = f.journal();
    const yes = async () => true;
    // when: a different checkout acquires main during confirmation
    const path = join(f.root, "other");
    await expect(
      f.run(yes, async (pair) => {
        f.git("worktree", "add", path, "main");
        return pair;
      }),
    ).rejects.toThrow();
    // then: no runner movement, no removal or authority persisted
    expect(f.git("-C", path, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
    expect(f.git("rev-parse", "main")).toBe(f.main);
    expect(f.journal()).toEqual(initial);
    f.git("-C", path, "switch", "--detach");
    // when: another writer advances main with a conflicting edit during confirmation
    await expect(
      f.run(yes, async (pair) => {
        f.git("-C", path, "switch", "main");
        writeFileSync(join(path, "src/Counter.java"), "class Counter {}\n");
        f.git(
          "-C",
          path,
          "commit",
          "-am",
          "Preserve an independent conflicting change",
        );
        f.git("-C", path, "switch", "--detach");
        return pair;
      }),
    ).rejects.toThrow();
    // then: the runner does not restore main or merge with the competing edit
    expect(f.git("rev-parse", "main")).toBe(
      f.git("-C", path, "rev-parse", "HEAD"),
    );
    expect(f.preview().data.reason).toBe("main-moved");
    expect(f.git("rev-parse", f.ref)).toBe(f.feature);
    expect(f.journal()).toEqual(initial);
  },
);

scenario(
  "reconciles an interrupted fast-forward once with exact writer evidence",
  { timeout: 90000 },
  async (ctx) => {
    // given: a test-only grant for a disposable checked pair
    const { spawnSync } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const { homedir } = await import("node:os");
    const f = await ready(ctx);
    f.git("switch", "-c", "personal");
    const user = f.primary();
    const pair = {
      taskId: f.id,
      repository: f.repository,
      main: f.main,
      feature: f.feature,
      tree: f.tree,
      featureRef: f.ref,
      version: JSON.parse(f.journal()).state.version,
    };
    const processPath = fileURLToPath(
      new URL(
        "../../fixtures/cli/local-feature-integration-process.mjs",
        import.meta.url,
      ),
    );
    // when: the process dies after the actual Git transaction
    const run = spawnSync(process.execPath, [processPath], {
      cwd: f.root,
      input: JSON.stringify(pair),
      env: {
        HOME: homedir(),
        TMPDIR: f.root,
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      encoding: "utf8",
      timeout: 60000,
    });
    expect(run.signal, run.stderr).toBe("SIGKILL");
    expect(f.primary()).toEqual({ ...user, main: f.feature });
    const before = f.git("reflog", "show", "main");
    const record = JSON.parse(f.journal()).state;
    console.log(
      JSON.stringify({ interrupted: pair, after: f.git("rev-parse", "main") }),
    );
    expect(record.phase).toBe("integrating");
    const result = f.cli(["local-recover", f.id]);
    // then: only the confirmed observation is persisted, without retrying the update
    expect(result.code, result.stderr).toBe(0);
    expect(result.data).toMatchObject({
      result: "integrated",
      task: { phase: "integrated", pending: [] },
    });
    const settled = f.journal();
    expect(f.cli(["local-recover", f.id]).code).toBe(0);
    expect(f.journal()).toEqual(settled);
    expect(f.git("reflog", "show", "main")).toBe(before);
    expect(f.primary()).toEqual({ ...user, main: f.feature });
  },
);

scenario(
  "refuses a stale feature or lost ownership while retaining the user's checkout",
  { timeout: 65000 },
  async (ctx) => {
    // given: an eligible task
    const { renameSync } = await import("node:fs");
    const f = await ready(ctx);
    f.git("switch", "-c", "personal");
    const user = f.primary();
    const saved = f.journal();
    // when: the feature changes during confirmation
    await expect(
      f.run(
        async () => true,
        async (pair) => {
          f.git("update-ref", f.ref, f.main, f.feature);
          return pair;
        },
      ),
    ).rejects.toThrow();
    expect(f.primary()).toEqual(user);
    expect(f.git("rev-parse", f.ref)).toBe(f.main);
    f.git("update-ref", f.ref, f.feature, f.main);
    // when: the feature moves away and back to the exact same tip during consent
    await expect(
      f.run(
        async () => true,
        async (pair) => {
          f.git("update-ref", f.ref, f.main, f.feature);
          f.git("update-ref", f.ref, f.feature, f.main);
          return pair;
        },
      ),
    ).rejects.toThrow();
    expect(f.primary()).toEqual(user);
    expect(f.journal()).toBe(saved);
    // when: the reservation is no longer present
    const record = join(
      f.repository,
      ".git",
      "ai-runner-local",
      f.id + ".json",
    );
    renameSync(record, record + ".lost");
    // then: neither loss can advance main or authorize a later retry
    expect(f.preview().code).toBe(1);
    expect(f.journal()).toBe(saved);
    expect(f.primary()).toEqual(user);
  },
);

scenario(
  "blocks an outstanding cumulative finding and an incomplete check before consent",
  { timeout: 45000 },
  async (ctx) => {
    // given: an incomplete or contradictory private journal retaining its original object IDs
    const { hash } =
      await import("../../../src/infrastructure/config/repository.js");
    const f = await ready(ctx);
    f.git("switch", "-c", "personal");
    const user = f.primary();
    const initial = f.journal();
    const journal = join(f.store + "-local", f.id, "journal.json");
    for (const problem of [
      "finding",
      "missing-check",
      "null-reopened",
      "missing-reopened",
      "stale-assignment",
      "missing-recorded",
    ]) {
      const { state } = JSON.parse(initial);
      if (problem === "finding")
        state.reviews[0].review.findings.push({
          location: "src/Counter.java",
          priority: "must-fix",
          issue: "Missing validation",
          fix: "Validate the amount.",
        });
      else if (problem === "missing-check") state.attempts[0].check = null;
      else if (problem === "null-reopened") state.reopened = null;
      else if (problem === "stale-assignment")
        state.assignment = { taskId: "amount", fixOf: null };
      else if (problem === "missing-recorded") state.recorded = [];
      else delete state.reopened;
      const changed = JSON.stringify({
        state,
        digest: hash(JSON.stringify(state)),
      });
      writeFileSync(journal, changed);
      expect(f.cli(["local-status", f.id]).data.tasks[0].verified).toBe(false);
      // when: requesting an interactive integration
      let prompts = 0;
      const result = f.run(
        async () => {
          prompts++;
          return false;
        },
        async () => null,
      );
      // then: a missing prerequisite cannot reach either confirmation
      if (problem === "finding")
        expect((await result).data.result).toBe("blocked");
      else
        await expect(result).rejects.toMatchObject({
          category: "recovery-required",
        });
      expect(prompts).toBe(0);
      expect(f.primary()).toEqual(user);
      expect(f.journal()).toBe(changed);
    }
  },
);
