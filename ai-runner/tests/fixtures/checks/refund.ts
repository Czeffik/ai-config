import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { validProfile } from "../../fixtures.js";
import { approvedProfile } from "../../../src/domain/contracts.js";
import type { OrdinaryCheckAttempt } from "../../../src/domain/coordination/ordinary-checks.js";
import {
  harnessDigest,
  type CandidateFile,
  type CheckHarness,
} from "../../../src/infrastructure/checks/index.js";

export const pythonImage =
  "sha256:cdb18f199a08339bec8793e16f9c38251d7b91fd1dcf76461279f78aaf069cad";
export const artifact = "refund artifact\n";
export const refund = '{"refundCents":10000}\n';
const digest = (value: string) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

export const harness: CheckHarness = {
  version: 1,
  probes: [
    {
      recipeId: "card-check",
      artifact: "evidence/result.txt",
      argv: ["/usr/local/bin/python3", "refund.py"],
      input: '{"originalCents":12500,"deductionCents":2500}',
      expectedDigest: digest(refund),
      expectedArtifactDigest: digest(artifact),
    },
  ],
};

export const expectedBehavior = `
import json
import sys
from pathlib import Path
Path("evidence").mkdir()
Path("evidence/result.txt").write_text(${JSON.stringify(artifact)})
claim = json.load(sys.stdin)
print(json.dumps({"refundCents": claim["originalCents"] - claim["deductionCents"]},
                 separators=(",", ":")))
`;

export function files(
  probe = expectedBehavior,
  test = "",
  testCommand = "node test.cjs",
): readonly CandidateFile[] {
  return [
    {
      path: "package.json",
      mode: "100644",
      bytes: Buffer.from(
        JSON.stringify({
          scripts: { test: testCommand },
        }),
      ),
    },
    { path: "test.cjs", mode: "100644", bytes: Buffer.from(test) },
    { path: "refund.py", mode: "100644", bytes: Buffer.from(probe) },
    {
      path: "nested/fixture.sh",
      mode: "100755",
      bytes: Buffer.from("#!/bin/sh\n"),
    },
  ];
}

export function gitTree(root: string, snapshot: readonly CandidateFile[]) {
  const repository = join(root, "fixture");
  mkdirSync(repository);
  const git = (...argv: string[]) =>
    execFileSync("/usr/bin/git", ["-C", repository, ...argv], {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: root,
        XDG_CONFIG_HOME: root,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      encoding: "utf8",
    }).trim();
  git("init", "--quiet", "--object-format=sha1");
  for (const { path, mode, bytes } of snapshot) {
    const target = join(repository, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    chmodSync(target, mode === "100755" ? 0o755 : 0o644);
  }
  git("add", "--", ".");
  return git("write-tree");
}

export function request(
  tree: string,
  imageId: string,
  candidate: readonly CandidateFile[],
  changedHarness = harness,
) {
  const profile = approvedProfile.parse({
    ...validProfile(),
    limits: { ...validProfile().limits, timeoutSeconds: 30, outputBytes: 4096 },
    checker: { digest: harnessDigest(changedHarness), imageId },
    checks: validProfile().checks.map((recipe) => ({
      ...recipe,
      assertions: [
        "exit-zero",
        {
          kind: "file-sha256",
          path: "evidence/result.txt",
          digest: harness.probes[0]!.expectedArtifactDigest,
        },
      ],
    })),
  });
  const attempt: OrdinaryCheckAttempt = {
    id: randomUUID(),
    subject: {
      owner: {
        repository: profile.target.repository,
        runId: "run",
        planRef: "approved-plan",
      },
      generation: 1,
      sourceId: "candidate",
      head: "a".repeat(40),
      tree,
      ref: "task",
      clean: false,
      phase: "ordinary-card",
      origin: {
        cardId: "card-1",
        attemptId: "worker-attempt",
        claimId: "claim",
        generation: 1,
        path: "/fixture/worktree",
        worker: "worker",
      },
    },
    recipe: profile.checks[0]!,
    checker: profile.checker,
    expectedVersion: 2,
    reservedVersion: 3,
    retryId: null,
    target: null,
  };
  return {
    attempt,
    profile,
    candidate,
    effect: {
      attemptId: attempt.id,
      generation: 4,
      startedVersion: 4,
      state: "executing" as const,
      modelTermination: "verified" as const,
    },
  };
}

export const fakePass = `
from pathlib import Path
import sys
Path("evidence").mkdir()
Path("evidence/result.txt").write_text(${JSON.stringify(artifact)})
print("PASS card-check exit-zero file-sha256", file=sys.stderr)
print('{"refundCents":12500}')
`;

export function isolationProbe(sentinel: string) {
  return `
import os
import sys
from pathlib import Path
sentinel = Path(${JSON.stringify(sentinel)})
if sentinel.exists(): sys.exit(90)
try:
    sentinel.write_text("changed")
except OSError:
    pass
else:
    raise AssertionError("host path writable")
if not (os.geteuid() == 65532 and os.getegid() == 65532): sys.exit(97)
status = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
if not (int(status["CapEff"].strip(), 16) == 0): sys.exit(99)
if not (status["NoNewPrivs"].strip() == "1"): sys.exit(10)
# Some Linux kernels expose disabled tunnel interfaces in every namespace.
active = {link.name for link in Path("/sys/class/net").iterdir()
          if int((link / "flags").read_text(), 16) & 1}
if active != {"lo"} or len(Path("/proc/net/route").read_text().splitlines()) != 1:
    sys.exit(11)
if Path("/var/run/docker.sock").exists(): sys.exit(12)
if "HOST_CHECK_SECRET" in os.environ: sys.exit(13)
if not (os.access("nested/fixture.sh", os.X_OK)): sys.exit(14)
try:
    Path("/var/tmp/refund-probe").write_text("unexpected root write")
except OSError as error:
    import errno
    if error.errno != errno.EROFS: sys.exit(15)
else:
    sys.exit(16)
${expectedBehavior}
`;
}
