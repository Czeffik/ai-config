import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  advanceIntegration,
  inspectIntegration,
  observeIntegration,
} from "../../../src/infrastructure/git/local-feature-integration.js";
import {
  featureRepository,
  featureScope,
} from "../../fixtures/git/local-feature.js";

const main = "refs/heads/main";
const writer = "integration-fixture-writer";

function integrationFixture(onTestFinished: (dispose: () => void) => void) {
  const fixture = featureRepository();
  onTestFinished(fixture.dispose);
  const binding = fixture.create();
  const adapter = fixture.adapter();
  const edits = fixture.edit();
  const candidate = adapter.prepare(binding, fixture.head, edits, featureScope);
  const intent = adapter.intent(binding, candidate, {
    name: "ai-runner",
    email: "local-feature@ai-runner.invalid",
    timestamp: 1_767_225_600,
    message: "Add and validate counter behavior",
  });
  const result = adapter.commit(intent, edits, featureScope);
  fixture.git("switch", "-c", "operator");
  return {
    ...fixture,
    binding,
    feature: result.head,
    tree: result.tree,
    observe: () => observeIntegration(fixture.session(), binding),
    advance: (
      before: ReturnType<typeof observeIntegration>,
      verify = () => {},
      checkGuard?: () => void,
    ) =>
      advanceIntegration(
        fixture.session(),
        binding,
        before,
        writer,
        verify,
        checkGuard,
      ),
    inspect: (before: ReturnType<typeof observeIntegration>) =>
      inspectIntegration(fixture.session(), binding, before, writer),
  };
}

it.for(["other branch", "detached"])(
  "fast-forwards exactly once and preserves the %s primary",
  (primary, { onTestFinished }) => {
    // Given: the owned feature is ready and the operator has released main.
    const f = integrationFixture(onTestFinished);
    if (primary === "detached") f.git("switch", "--detach", f.head);
    const file = join(f.repository, "src/file");
    const extra = join(f.repository, "private.ignored");
    const head = join(f.gitCommonDirectory, "HEAD");
    const index = join(f.gitCommonDirectory, "index");
    const featureLog = join(f.gitCommonDirectory, "logs", f.ref);
    writeFileSync(file, "operator staged edit\n");
    f.git("add", "src/file");
    writeFileSync(file, "operator unstaged edit\n");
    writeFileSync(extra, "retain operator data\n");
    const original = [head, index, file, extra, featureLog].map((path) =>
      readFileSync(path),
    );
    const before = f.observe();
    expect(before).toMatchObject({
      main: f.head,
      feature: f.feature,
      tree: f.tree,
      mainFree: true,
      descendant: true,
    });
    expect(f.inspect(before)).toMatchObject({
      main: f.head,
      writerMatches: false,
    });

    // When: the owner confirms the exact observed pair under writer custody.
    let verified = 0;
    const persisted = JSON.parse(JSON.stringify(before)) as typeof before;
    expect(f.advance(persisted, () => verified++)).toEqual({
      main: f.feature,
      feature: f.feature,
      tree: f.tree,
      writerMatches: true,
      mainFree: true,
    });

    // Then: ordinary Git and reopened inspection agree, with only main advanced.
    expect(verified).toBe(1);
    expect(f.git("rev-parse", main, f.ref)).toBe(`${f.feature}\n${f.feature}`);
    expect(f.git("rev-list", "--count", `${f.head}..${main}`)).toBe("1");
    expect(f.git("rev-parse", `${main}^{tree}`)).toBe(f.tree);
    expect(f.inspect(persisted).writerMatches).toBe(true);
    expect(() => f.advance(persisted)).toThrow();
    expect(f.git("reflog", "-1", "--format=%gs", main)).toContain(writer);
    expect(
      [head, index, file, extra, featureLog].map((path) => readFileSync(path)),
    ).toEqual(original);
    expect(f.gitAt(f.path, "status", "--porcelain", "--ignored")).toBe("");
  },
);

it.for(["primary", "linked"])(
  "refuses main already checked out in the %s worktree",
  (location, { onTestFinished }) => {
    // Given: main remains checked out somewhere in this repository.
    const f = integrationFixture(onTestFinished);
    if (location === "primary") f.git("switch", "main");
    else f.git("worktree", "add", join(f.worktreeRoot, "foreign"), "main");

    // When: the adapter previews the pair and an update is attempted.
    const before = f.observe();
    expect(before.mainFree).toBe(false);
    expect(() => f.advance(before)).toThrow();

    // Then: both tips remain where ordinary Git observed them.
    expect(f.git("rev-parse", main, f.ref)).toBe(`${f.head}\n${f.feature}`);
  },
);

it.for([
  "primary switch",
  "new linked main checkout",
  "new detached worktree",
  "foreign lock",
  "foreign operation",
  "primary index",
  "owned pointer replacement",
  "dirty feature",
  "feature ref",
  "main ref",
  "symbolic main",
])(
  "rechecks %s at the intent barrier and leaves the refs in their observed state",
  (change, { onTestFinished }) => {
    // Given: an approved pair and an unrelated detached registration.
    const f = integrationFixture(onTestFinished);
    const foreign = join(f.worktreeRoot, "foreign");
    f.git("worktree", "add", "--detach", foreign, f.head);
    const before = f.observe();

    // When: another Git action occurs after preview, at the guarded boundary.
    let observedMain = f.head;
    let observedFeature = f.feature;
    let barrierReached = false;
    expect(() =>
      f.advance(before, () => {
        if (change === "primary switch") f.git("switch", "main");
        if (change === "new linked main checkout")
          f.git("worktree", "add", join(f.worktreeRoot, "main"), "main");
        if (change === "new detached worktree")
          f.git(
            "worktree",
            "add",
            "--detach",
            join(f.worktreeRoot, "new"),
            f.head,
          );
        if (change === "foreign lock") f.git("worktree", "lock", foreign);
        if (change === "foreign operation") {
          const admin = f.gitAt(foreign, "rev-parse", "--absolute-git-dir");
          writeFileSync(join(admin, "CHERRY_PICK_HEAD"), `${f.head}\n`);
        }
        if (change === "primary index") {
          writeFileSync(
            join(f.repository, "src/file"),
            "staged during consent\n",
          );
          f.git("add", "src/file");
        }
        if (change === "owned pointer replacement") {
          const pointer = join(f.path, ".git");
          renameSync(pointer, join(f.root, "old-pointer"));
          writeFileSync(pointer, readFileSync(join(f.root, "old-pointer")));
        }
        if (change === "dirty feature")
          writeFileSync(join(f.path, "src/file"), "unexpected change\n");
        if (change === "feature ref") {
          f.gitAt(f.path, "commit", "--allow-empty", "-m", "Different feature");
          observedFeature = f.git("rev-parse", f.ref);
        }
        if (change === "main ref") {
          f.git("update-ref", main, f.feature, f.head);
          observedMain = f.feature;
        }
        if (change === "symbolic main")
          f.git("symbolic-ref", main, "refs/heads/operator");
        barrierReached = true;
      }),
    ).toThrow();

    // Then: the adapter applies no ref update of its own.
    expect(barrierReached).toBe(true);
    expect(f.git("rev-parse", main, f.ref)).toBe(
      `${observedMain}\n${observedFeature}`,
    );
    expect(f.git("reflog", "-1", "--format=%gs", main)).not.toContain(writer);
    if (change === "symbolic main")
      expect(f.git("symbolic-ref", main)).toBe("refs/heads/operator");
  },
);

it("preserves conflicting main history when it diverges", ({
  onTestFinished,
}) => {
  // Given: main already contains an independent edit to the same file.
  const f = integrationFixture(onTestFinished);
  writeFileSync(
    join(f.repository, "src/file"),
    "conflicting operator change\n",
  );
  f.git("commit", "-am", "Operator change");
  const conflicting = f.git("rev-parse", "HEAD");
  f.git("update-ref", main, conflicting, f.head);

  // When: the adapter observes and rejects a divergent pair.
  const before = f.observe();
  expect(before).toMatchObject({ main: conflicting, descendant: false });
  expect(() => f.advance(before)).toThrow();

  // Then: no merge or fast-forward changes either side.
  expect(f.git("rev-parse", main, f.ref)).toBe(`${conflicting}\n${f.feature}`);
});

it("refuses even a compatible advance from a main other than the pinned base", ({
  onTestFinished,
}) => {
  // Given: main moved to a strict ancestor of the current feature.
  const f = integrationFixture(onTestFinished);
  f.git("update-ref", main, f.feature, f.head);
  f.gitAt(f.path, "commit", "--allow-empty", "-m", "Separate increment");
  const before = f.observe();

  // When: the new pair is previewed, ancestry is insufficient to resume.
  expect(before).toMatchObject({ main: f.feature, descendant: true });
  expect(() => f.advance(before)).toThrow();

  // Then: main still points to the earlier compatible commit.
  expect(f.git("rev-parse", main)).toBe(f.feature);
});

it("propagates failure to verify the guarded intent before writing", ({
  onTestFinished,
}) => {
  // Given: a pair which remains eligible in Git.
  const f = integrationFixture(onTestFinished);
  const before = f.observe();

  // When: the caller cannot confirm the durable writer and exact evidence.
  expect(() =>
    f.advance(before, () => {
      throw new Error("Intent verification failed");
    }),
  ).toThrow("Intent verification failed");

  // Then: later inspection sees the original pair and no applied effect.
  expect(f.inspect(before)).toMatchObject({
    main: f.head,
    writerMatches: false,
  });
});

it.for(["foreign write", "lost reflog"])(
  "cannot prove a matching main after %s",
  (change, { onTestFinished }) => {
    // Given: the intended pair and either a foreign effect or lost writer proof.
    const f = integrationFixture(onTestFinished);
    const before = f.observe();
    if (change === "foreign write")
      f.git("update-ref", "-m", "manual update", main, f.feature, f.head);
    else {
      f.advance(before);
      unlinkSync(join(f.gitCommonDirectory, "logs", main));
    }

    // When: interrupted execution is inspected without another write.
    const observed = f.inspect(before);

    // Then: matching object IDs alone cannot attribute the advance.
    expect(observed).toMatchObject({
      main: f.feature,
      writerMatches: false,
    });
    expect(f.git("rev-parse", main)).toBe(f.feature);
  },
);

it("does not describe a rewound effect as absent", ({ onTestFinished }) => {
  // Given: an applied integration which the operator subsequently rewound.
  const f = integrationFixture(onTestFinished);
  const before = f.observe();
  f.advance(before);
  f.git("update-ref", "-m", "manual rewind", main, f.head, f.feature);

  // When: the earlier effect is inspected again.
  expect(() => f.inspect(before)).toThrow();

  // Then: inspection preserves the operator's selected tip.
  expect(f.git("rev-parse", main)).toBe(f.head);
});

it("creates writer proof when main has no reflog", ({ onTestFinished }) => {
  // Given: default reflog creation is enabled and main has no existing log.
  const f = integrationFixture(onTestFinished);
  f.git("config", "--unset", "core.logAllRefUpdates");
  unlinkSync(join(f.gitCommonDirectory, "logs", main));
  const before = f.observe();
  expect(before.mainReflog).toBe(null);

  // When: the owner confirms this pair.
  expect(f.advance(before).writerMatches).toBe(true);

  // Then: the transaction explicitly creates proof for exactly one update.
  expect(f.git("reflog", "--format=%gs", main)).toContain(writer);
  expect(f.git("reflog", "--format=%gs", main).split("\n")).toHaveLength(1);
});

it("refuses a lost repository guard immediately before the ref transaction", ({
  onTestFinished,
}) => {
  // Given: Git observations and the durable intent still match.
  const f = integrationFixture(onTestFinished);
  const before = f.observe();

  // When: the final guard validation detects loss of custody.
  expect(() =>
    f.advance(
      before,
      () => {},
      () => {
        throw new Error("Repository guard lost");
      },
    ),
  ).toThrow("Repository guard lost");

  // Then: the main and feature refs remain unchanged.
  expect(f.git("rev-parse", main, f.ref)).toBe(`${f.head}\n${f.feature}`);
  expect(f.inspect(before).writerMatches).toBe(false);
});

it.for(["main", "feature"])(
  "atomically rejects a %s ref change in the final transaction window",
  (side, { onTestFinished }) => {
    // Given: an eligible pair at the final registration observation.
    const f = integrationFixture(onTestFinished);
    const before = f.observe();
    let actualMain = f.head;
    let actualFeature = f.feature;

    // When: another writer changes one comparison input immediately before Git.
    expect(() =>
      f.advance(
        before,
        () => {},
        () => {
          if (side === "main") {
            f.git("commit", "--allow-empty", "-m", "Unrelated main");
            actualMain = f.git("rev-parse", "HEAD");
            f.git("update-ref", main, actualMain, f.head);
          } else {
            f.gitAt(
              f.path,
              "commit",
              "--allow-empty",
              "-m",
              "Different feature",
            );
            actualFeature = f.git("rev-parse", f.ref);
          }
        },
      ),
    ).toThrow("Git update-ref failed");

    // Then: the adapter's transaction changed neither ref and wrote no proof.
    expect(f.git("rev-parse", main, f.ref)).toBe(
      `${actualMain}\n${actualFeature}`,
    );
    expect(f.git("reflog", "-1", "--format=%gs", main)).not.toContain(writer);
  },
);

it("rejects a feature ref moved away and restored at the intent barrier", ({
  onTestFinished,
}) => {
  // Given: an approved main and feature pair with a clean owned checkout.
  const f = integrationFixture(onTestFinished);
  const before = f.observe();

  // When: another writer changes the feature tip and restores it before Git.
  expect(() =>
    f.advance(before, () => {
      f.git(
        "update-ref",
        "-m",
        "temporary feature move",
        f.ref,
        f.head,
        f.feature,
      );
      f.git(
        "update-ref",
        "-m",
        "restore feature tip",
        f.ref,
        f.feature,
        f.head,
      );
    }),
  ).toThrow();

  // Then: the matching feature tip cannot renew approval or move main.
  expect(f.git("rev-parse", main, f.ref)).toBe(`${f.head}\n${f.feature}`);
  expect(f.git("reflog", "-1", "--format=%gs", f.ref)).toBe(
    "restore feature tip",
  );
});

it("rejects recovery when the feature ref moved away and back after main advanced", ({
  onTestFinished,
}) => {
  // Given: the main advance occurred but its durable result has yet to settle.
  const f = integrationFixture(onTestFinished);
  const before = f.observe();
  expect(f.advance(before).writerMatches).toBe(true);
  f.git("update-ref", "-m", "temporary feature move", f.ref, f.head, f.feature);
  f.git("update-ref", "-m", "restore feature tip", f.ref, f.feature, f.head);

  // When: recovery inspects the saved intent using a fresh Git session.
  expect(() => f.inspect(before)).toThrow();

  // Then: the prior main effect and the restored feature remain available.
  expect(f.git("rev-parse", main, f.ref)).toBe(`${f.feature}\n${f.feature}`);
});

it.for(["main", "feature"])(
  "refuses integration without a %s log when automatic reflogs are disabled",
  (side, { onTestFinished }) => {
    // Given: a compared ref whose movements Git would leave unrecorded.
    const f = integrationFixture(onTestFinished);
    const before = f.observe();
    f.git("config", "core.logAllRefUpdates", "false");
    unlinkSync(
      join(f.gitCommonDirectory, "logs", side === "main" ? main : f.ref),
    );

    // When: Git observations are refreshed or the stale approval is used.
    expect(() => f.observe()).toThrow(
      "Both compared Git refs require reflog coverage",
    );
    expect(() => f.advance(before)).toThrow(
      "Both compared Git refs require reflog coverage",
    );

    // Then: no runner ref update takes place.
    expect(f.git("rev-parse", main, f.ref)).toBe(`${f.head}\n${f.feature}`);
  },
);
