import { lstatSync } from "node:fs";
import { it, expect } from "vitest";
import { retiredFixture } from "../../fixtures/cli/retired.js";

const branchId = "task-01234567-89ab-4cde-89ab-0123456789ab";
const java = [
  "local --preview",
  "local --preview --repo REPO --task Counter --context team",
  "local --repo REPO --task Counter --accept-credit-risk",
  "local --repo REPO --task Counter --branch feature/add-amount --accept-credit-risk",
  "local-status",
  "local-status " + branchId,
  "local-recover " + branchId,
  "local-resume " + branchId + " --authorize --accept-credit-risk",
  "local-integrate " + branchId,
];

it.for(java)(
  "refuses %s before touching the checkout, client or store",
  (command, { onTestFinished }) => {
    // given: a Git checkout, disposable default home and existing private store
    const f = retiredFixture(onTestFinished);
    const args = command.split(" ").map((a) => (a === "REPO" ? f.repo : a));
    const before = f.snapshot();
    for (const custom of [true, false])
      for (const json of [true, false]) {
        // when: a previously supported invocation reaches the public launcher
        const result = f.launch(args, json, custom);
        // then: only a usage diagnostic, even with full former authorization
        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toMatch(/^ai-runner \[usage\] Unknown command/);
        expect(f.snapshot()).toEqual(before);
      }
  },
);

it("advertises task commands and both offline model providers without retired options", ({
  onTestFinished,
}) => {
  // given: no login, subprocess or store access
  const f = retiredFixture(onTestFinished);
  const before = f.snapshot();
  // when: requesting either form of help
  const help = f.launch(["--help"], false, false);
  const json = f.launch(["-h"], true, true);
  // then: both describe the same supported surface
  expect(help.status).toBe(0);
  expect(JSON.parse(json.stdout).usage).toBe(help.stdout);
  expect(help.stdout).toContain("task status ID");
  expect(help.stdout).not.toMatch(
    /^ +local\b|--branch|--accept-credit-risk|--context|--settings/m,
  );
  for (const provider of ["openai", "anthropic"]) {
    const models = f.launch(
      ["models", "deliver-task", "--provider", provider],
      true,
      false,
    );
    expect(models.status).toBe(0);
    expect(JSON.parse(models.stdout).provider).toBe(provider);
  }
  expect(f.snapshot()).toEqual(before);
});

it.for(["absent", "switched"] as const)(
  "refuses task creation under a %s local account",
  (account, { onTestFinished }) => {
    // given: no authenticated real UID or a different effective UID
    const f = retiredFixture(onTestFinished);
    const before = f.snapshot();
    // when: requesting an otherwise valid recipe
    const result = f.launch(["task", "init"], true, true, account);
    // then: reject before invoking Git or writing to the project
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[unauthorized]");
    expect(f.snapshot()).toEqual(before);
  },
);

it("ships no separate demonstration launcher", () => {
  // given: the public launcher directory
  const bin = new URL("../../../../bin/", import.meta.url);
  // when: checking even for a dangling entry
  const entry = lstatSync(new URL("ai-runner-demo", bin), {
    throwIfNoEntry: false,
  });
  // then: only the supported workflow is available
  expect(entry).toBeUndefined();
});
