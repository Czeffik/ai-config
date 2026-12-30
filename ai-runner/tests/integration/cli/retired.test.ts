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

const digest = "a".repeat(64);
const ref = "sha256:" + digest;
const registered = [
  "identity",
  "list",
  "status example",
  "resume example",
  "compare example other",
  "plan example",
  "plan example inspect-draft",
  "evidence example receipt",
  "start example --repo REPO --authorize",
  "save-plan example --authorize",
  "plan-review example --ref REF --receipt review --authorize",
  "approve example --ref REF --authorize",
  "ask example question --consequence stop --recommendation wait --authorize",
  "decide example question --generation 1 --kind clarification --answer yes --authorize",
  "resolve-question example question --generation 1 --kind clarification --answer yes --ref REF --authorize",
  "replan example --ref REF --reason changed --authorize",
  "approve-baseline example --ref REF --completed one --authorize",
  "assign example one --ref REF --preview",
  "assign example one --ref REF --live --authorize",
  "execute example --preview",
  "execute example --ref REF --live --authorize",
  "execute example --ref REF --resume --live --authorize",
  "reconcile example --effect supervisor --inspect",
  "reconcile example --ref REF --effect effect --observation REF --authorize",
  "backup --to REPO/backup --authorize",
  "prices",
  "refresh-prices --authorize",
  "import-prices --date 2026-12-20 --digest DIGEST --authorize",
  "report example",
  "report example --role implementer",
  "export example --to REPO/report.json --authorize",
  "import-usage example --ref REF --file REPO/usage --binding REPO/binding --source external --digest DIGEST --authorize",
  "check example --ref REF --live --authorize",
  "review example --ref REF --live --authorize",
  "verify example --ref REF --live --authorize",
  "ready example --ref REF --authorize",
  "record example --ref REF --authorize",
  "accept example --ref REF --receipt verified --authorize",
  "fix example --ref REF --live --authorize",
];
const python = [
  "--codex start example brief",
  "--codex=1 start example brief",
  "init example brief",
  "worker example author REPO",
  "register-claim example author one REPO",
  "release-claim example author stopped",
  "report-question example question {}",
  "retry-question example question 2",
  "block example one reason",
  "unblock example one reason",
  "preflight example",
  "eligible example author",
  "claim example author one REPO",
];

it.for([...java, ...registered, ...python])(
  "refuses %s before touching the checkout, client or store",
  (command, { onTestFinished }) => {
    // given: a Git checkout, disposable default home and existing private store
    const f = retiredFixture(onTestFinished);
    const args = command
      .split(" ")
      .map((a) =>
        a.replace("REPO", f.repo).replace("REF", ref).replace("DIGEST", digest),
      );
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
  expect(
    [...help.stdout.matchAll(/\btask ([a-z]+)/g)].map(([, name]) => name),
  ).toEqual([
    "init",
    "doctor",
    "preview",
    "preview",
    "plan",
    "run",
    "revise",
    "approve",
    "execute",
    "resume",
    "status",
    "report",
    "list",
    "accept",
  ]);
  expect(help.stdout.match(/^  [a-z][a-z-]*/gm)?.map((s) => s.trim())).toEqual([
    ...Array<string>(11).fill("task"),
    "models",
  ]);
  expect(help.stdout).not.toMatch(
    /--authorize|--receipt|--resume|--preview|--repo|--digest|--codex/,
  );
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
    const plain = f.launch(
      ["models", "deliver-task", "--provider", provider],
      false,
      true,
    );
    expect(plain.status).toBe(0);
    expect(plain.stdout).toContain(
      "Configured preview for deliver-task (" + provider,
    );
    expect(plain.stdout).toContain("Effort source");
    expect(plain.stdout).not.toContain("Live delivery");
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
