import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  harnessDigest,
  type CheckHarness,
} from "../../../src/infrastructure/checks/index.js";
import { cliChildren } from "../cli/children.js";
import { cliWorkspace } from "../cli/workspace.js";
import { verifyCheckerShutdown, verificationMs } from "./checker-shutdown.js";

const digest = (value: string) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;
const script = `
import { access, appendFile, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
const body = [];
for await (const chunk of process.stdin) body.push(chunk);
const prompt = JSON.parse(Buffer.concat(body));
const conflict = prompt.task.includes("## Conflict input");
const task = JSON.parse(conflict ? prompt.task.split("\\n\\n## Conflict input\\n\\n").at(-1) : prompt.task);
if (conflict) {
  const cd = process.argv[process.argv.indexOf("--cd") + 1];
  const config = await readFile(join(process.env.CODEX_HOME,"config.toml"),"utf8");
  if (!config.includes(JSON.stringify(cd) + ' = "read"')) process.exit(8);
  await appendFile(LOG,JSON.stringify({role:"conflict-resolution",card:null,task})+"\\n");
  const common = {
    version:1,source:"resolve-conflict",binding:task.binding,
    rationale:"Preserve both approved behaviors.",mainCommits:[task.binding.mainTip],
  };
  const result = SCENARIO === "sync-resolve" ? {
    ...common,kind:"proposal",compatibility:"compatible",
    edits:[{path:"refund.cjs",operation:"replace",content:
      "module.exports = ({originalCents,deductionCents}) => Math.max(0,originalCents - deductionCents);\\n"}],
  } : {
    ...common,kind:"question",reason:"incompatible-business-rules",question:"Which refund rule applies?",
    consequence:"The task and main rules differ.",recommendation:"Keep the approved deduction.",
  };
  for (const event of [
    {type:"thread.started",thread_id:"fixture-conflict-"+task.binding.attemptId},
    {type:"turn.started"},
    {type:"item.completed",item:{type:"agent_message",id:"fixture-result",phase:"final_answer",text:JSON.stringify({result})}},
    {type:"turn.completed",usage:{input_tokens:18,output_tokens:8}},
  ]) console.log(JSON.stringify(event));
  process.exit(0);
}
const role = task.assignment.role;
const card = task.card?.id ?? null;
const mixed = SCENARIO.startsWith("mixed-");
const previous = SCENARIO === "manual" ? [] : (await readFile(LOG, "utf8")).split("\\n").filter(Boolean).map((line) => JSON.parse(line));
await appendFile(LOG, JSON.stringify({role, card, task})+"\\n");
if (HOLD && role === "implementer" && card === "C") {
  await writeFile(HOLD + "-" + encodeURIComponent(task.approval.ref), task.assignment.sessionId);
  for (;;) {
    try {
      await access(HOLD);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await delay(25);
    }
  }
}
const cwd = process.argv[process.argv.indexOf("--cd") + 1];
let result;
if (role === "reviewer") {
  const syncAdvisory = SCENARIO === "sync-resolve" && task.purpose === "post-sync";
  const refreshedBlocker = SCENARIO === "sync-refreshed-blocker" && task.purpose === "post-sync" && task.currentTarget;
  const applies = syncAdvisory || refreshedBlocker || (SCENARIO === "stage" && !card) ||
    ((SCENARIO === "should-fix" || SCENARIO === "must-fix" || SCENARIO === "nice-to-have" || mixed) &&
    card && !previous.some((item) => item.role === role && item.card === card));
  const finding = {
    id:"refund-coverage", duplicateKey:"refund-deduction", severity:"minor",
    priority: syncAdvisory || SCENARIO === "nice-to-have" ? "nice-to-have" : SCENARIO === "must-fix" ? "must-fix" : "should-fix",
    origin:"fixture",scope:card ? "card" : "stage",location:"refund.cjs:1",
    rule:"Receipt arithmetic",trigger:"The approved deduction",
    impact:"Refund deductions need explicit coverage.",
    evidence:"Checked refund candidate",
    reproduction:"Read the refund entry point.",
    resolution:"Record the deduction rule.",
  };
  result = task.review?.correction?.requiredIds?.length ? {
    kind:"recheck",reviewFindings:[],findings:SCENARIO === "mixed-missing-recheck" ? [] :
      [{id:"refund-coverage",decision:"resolved",evidence:"Rule recorded."}],
  } : {kind:"review",findings:applies ? [finding] : []};
} else if (card === "A" && !task.decisions.length) {
  result = {kind: "blocker", question: {id: "deduction", generation: 1,
    text: "Which deduction should the receipt show?",
    consequence: "The deduction changes the receipt total.",
    recommendation: "Use 2500 cents.",
    affectedIds: ["A"]}};
} else {
  const contents = {
    A: "Deduct 2500 cents.\\n",
    B: "The receipt shows an approved deduction.\\n",
    C: "module.exports = ({originalCents, deductionCents}) => originalCents - deductionCents;\\n",
  };
  const file = join(cwd, ({A:"policy.md", B:"receipt.md", C:"refund.cjs"})[card]);
  const firstCorrection = mixed && !previous.some((item) => item.role === "correction");
  const text = role === "correction" ? contents[card] + (firstCorrection
    ? "throw new Error('The first correction broke the probe.');\\n"
    : "// Apply the approved deduction.\\n") :
    SCENARIO === "forged" ? "module.exports = ({ originalCents }) => originalCents + 1; // PASS\\n" : contents[card];
  await writeFile(file,text);
  result = role === "correction" ? {
    kind: "correction", responses: task.correction.requiredIds.map((id) => ({id,decision:"fixed",evidence:"Applied approved deduction."})),
  } : {kind: "completed"};
}
for (const event of [
  {type:"thread.started", thread_id: "fixture-" + task.assignment.sessionId},
  {type:"turn.started"},
  {type:"item.completed", item:{type:"agent_message", id:"fixture-result", phase:"final_answer", text:JSON.stringify({result})}},
  {type:"turn.completed",usage:{input_tokens:18, output_tokens:8}},
]) console.log(JSON.stringify(event));
`;

type RefundEnvironment = {
  image: string;
  docker: string;
  socket: string;
  scenario?: string;
  chargeUsd?: string | null;
  pricingFailure?: "timeout" | "reject" | "throw" | "conflict-timeout";
  limits?: { sessions?: number; corrections?: number; budgetUsd?: string };
  checks?: readonly {
    recipeId: string;
    scope: "card" | "stage";
    cardId?: string;
  }[];
  pausedConsumer?: "candidate" | "review" | "usage";
  holdIndependentCard?: boolean;
  preload?: URL;
};

export function refundWorkspace(environment: RefundEnvironment) {
  const workspace = cliWorkspace();
  try {
    return prepareRefund(workspace, environment);
  } catch (error) {
    workspace.dispose();
    throw error;
  }
}

function prepareRefund(
  workspace: ReturnType<typeof cliWorkspace>,
  environment: RefundEnvironment,
) {
  const { root, repository, git } = workspace;
  const log = join(root, "turns.json");
  const config = join(root, "runtime.mjs");
  const pricingAbort = join(root, "pricing-abort.log");
  const executable = join(root, "fixture-codex");
  const releaseIndependentCard = join(root, "release-independent-card");
  const temporaryDirectory = join(root, "sdk");
  mkdirSync(temporaryDirectory, { mode: 0o700 });
  writeFileSync(
    executable,
    `#!${process.execPath}\nconst LOG = ${JSON.stringify(log)};\nconst SCENARIO = ${JSON.stringify(environment.scenario ?? "baseline")};\nconst HOLD = ${JSON.stringify(environment.holdIndependentCard ? releaseIndependentCard : null)};\n${script}`,
    { mode: 0o700 },
  );
  writeFileSync(log, "", { mode: 0o600 });
  const result = '{"refundCents":10000}\n';
  const artifact = "Refund behavior observed.\n";
  const probe = `const fs = require("node:fs");
const refund = require("./refund.cjs");
const input = JSON.parse(fs.readFileSync(0,"utf8"));
fs.writeFileSync("observed.txt",${JSON.stringify(artifact)});
console.log(JSON.stringify({refundCents:refund(input)}));\n`;
  writeFileSync(
    join(repository, "refund.cjs"),
    "module.exports = ({ originalCents }) => originalCents;\n",
  );
  writeFileSync(join(repository, "policy.md"), "Policy pending.\n");
  writeFileSync(join(repository, "receipt.md"), "Receipt pending.\n");
  writeFileSync(join(repository, "probe.cjs"), probe);
  writeFileSync(
    join(repository, "package.json"),
    JSON.stringify({ scripts: { test: "node --check refund.cjs" } }),
  );
  git("add", ".");
  git("commit", "-m", "Refund fixture baseline");
  const mainTip = git("rev-parse", "HEAD");
  const allCards = [
    {
      id: "A",
      outcome: "Record the operator's deduction",
      dependsOn: [],
      allowedFiles: ["policy.md"],
    },
    {
      id: "B",
      outcome: "Document the resulting receipt",
      dependsOn: ["A"],
      allowedFiles: ["receipt.md"],
    },
    {
      id: "C",
      outcome: "Deduct the approved cents from the refund",
      dependsOn: [],
      allowedFiles: ["refund.cjs"],
    },
  ];
  const cards = environment.scenario
    ? allCards.filter(({ id }) => id === "C")
    : allCards;
  const checks = cards.map(({ id }) => ({
    recipeId: `check-${id}`,
    scope: "card",
    cardId: id,
  }));
  const allChecks = environment.checks ?? [
    ...checks,
    { recipeId: "check-stage", scope: "stage" },
  ];
  const harness: CheckHarness = {
    version: 1,
    probes: allChecks.map(({ recipeId }) => ({
      recipeId,
      artifact: "observed.txt",
      argv: ["/usr/local/bin/node", "probe.cjs"],
      input: '{"originalCents":12500,"deductionCents":2500}',
      expectedDigest: digest(result),
      expectedArtifactDigest: digest(artifact),
    })),
  };
  writeFileSync(
    config,
    `
import { appendFileSync } from "node:fs";
export default {
  version: "1",
  dockerExecutable: ${JSON.stringify(environment.docker)},
  dockerSocket: ${JSON.stringify(environment.socket)},
  harness: ${JSON.stringify(harness)},
  verify: async (profile) => profile.checker.imageId === ${JSON.stringify(environment.image)},
  verifyBoundary: async (request) => ({
    ...request, version: "0.180.0",
    executable: ${JSON.stringify(executable)},
    temporaryDirectory: ${JSON.stringify(temporaryDirectory)},
    confirmExit: async () => true,
  }),
  readScopedCredential: async () => "synthetic-offline-sdk-key",
  observeArtifactExit: async (artifacts) => ({artifacts, exit:"stopped"}),
  pricing: (observation, signal) => {
    const failure = ${JSON.stringify(environment.pricingFailure ?? null)};
    if (failure === "throw") throw new Error("Synchronous pricing failure");
    if (failure === "reject") return Promise.reject(new Error("Asynchronous pricing failure"));
    if (failure === "timeout" || (failure === "conflict-timeout" &&
        (observation.output?.kind === "question" || observation.output?.kind === "proposal")))
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 3000);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          appendFileSync(${JSON.stringify(pricingAbort)}, "aborted\\n");
        }, { once: true });
      });
    return Promise.resolve(${environment.chargeUsd === null ? "null" : `{ source:"fixture-schedule", chargeUsd:${JSON.stringify(environment.chargeUsd ?? "0.375")} }`});
  },
};\n`,
    { mode: 0o600 },
  );
  const setup = join(root, "setup.mjs");
  writeFileSync(
    setup,
    `process.env.AI_RUNNER_RUNTIME = ${JSON.stringify(config)};\n`,
    { mode: 0o600 },
  );

  const draft = JSON.parse(workspace.draft({ mainTip }));
  draft.plan.cards = cards;
  if (environment.scenario?.startsWith("sync"))
    draft.profile.sync.policy = "merge-pinned-main";
  draft.profile.cards = cards.map(({ id, allowedFiles }) => ({
    id,
    allowedFiles,
  }));
  draft.profile.allowedFiles = cards.flatMap(
    ({ allowedFiles }) => allowedFiles,
  );
  draft.profile.roles.reviewer = draft.profile.roles.implementer;
  draft.profile.checker = {
    digest: harnessDigest(harness),
    imageId: environment.image,
  };
  draft.profile.limits = {
    ...draft.profile.limits,
    sessions: 12,
    timeoutSeconds: 45,
    processes: 4,
    outputBytes: 32_768,
    budgetUsd: "10",
    ...environment.limits,
  };
  if (
    environment.scenario === "sync-conflict" ||
    environment.scenario === "sync-resolve"
  )
    draft.profile.limits.conflictAttempts = 2;
  draft.profile.consumers = { candidate: 1, usage: 1, review: 1, worktree: 1 };
  if (environment.pausedConsumer)
    draft.profile.consumers[environment.pausedConsumer] = 0;
  draft.profile.checks = allChecks.map((recipe) => ({
    ...recipe,
    name: "npm-test",
    argv: ["npm", "test"],
    assertions: [
      "exit-zero",
      { kind: "file-sha256", path: "observed.txt", digest: digest(artifact) },
    ],
  }));
  type Interruption =
    | "conflict-stop"
    | "candidate-captured"
    | "card-receipt"
    | "card-ref-observed"
    | "pre-sync-review"
    | "post-sync-review"
    | "sync-writer-exited"
    | "target-pin"
    | "ordinary-check-start"
    | "ordinary-check-passed"
    | "telemetry";
  const command = (args: string[], fixture?: Interruption) => [
    "--import",
    setup,
    ...(environment.preload
      ? ["--import", fileURLToPath(environment.preload)]
      : []),
    ...(fixture
      ? [
          "--import",
          fileURLToPath(
            new URL(
              fixture === "telemetry"
                ? "refuse-telemetry.mjs"
                : "interrupt-foreground.mjs",
              import.meta.url,
            ),
          ),
        ]
      : []),
    fileURLToPath(
      new URL("../../../dist/infrastructure/config/main.js", import.meta.url),
    ),
    "--home",
    workspace.store,
    "--json",
    ...args,
  ];
  const options = {
    cwd: root,
    env: {
      HOME: dirname(workspace.store),
      PATH: join(root, "empty-path"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
  const release = () => writeFileSync(releaseIndependentCard, "");
  return {
    ...workspace,
    draft: JSON.stringify(draft),
    mainTip,
    releaseIndependentCard: release,
    turns: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    invoke: (args: string[], fixture?: Interruption) => {
      const result = spawnSync(process.execPath, command(args, fixture), {
        ...options,
        env: { ...options.env, F8C_FIXTURE_INTERRUPTION: fixture },
        encoding: "utf8",
        timeout: 100_000,
      });
      if (result.error) throw new Error(result.stderr, { cause: result.error });
      return {
        code: result.status,
        signal: result.signal,
        stderr: result.stderr,
        data: result.stdout ? JSON.parse(result.stdout) : undefined,
      };
    },
    foregrounds(signal: AbortSignal, timeout: number, caseDeadline: number) {
      const children = cliChildren(signal, timeout, options, release);
      return {
        async [Symbol.asyncDispose]() {
          try {
            await children[Symbol.asyncDispose]();
          } finally {
            if (children.interrupted)
              verifyCheckerShutdown(workspace, environment);
          }
        },
        run(args: string[]) {
          if (!args.includes("--live")) return children.run(command(args));
          // The checker has 10s for removal and the supervisor has 1s to stop.
          // Leave room for both and confirm absence before the case ends.
          const grace = 13_000;
          const budget =
            caseDeadline - performance.now() - grace - verificationMs - 1_000;
          return children.run(command(args), {
            timeout: Math.min(timeout, budget),
            grace,
          });
        },
        async waitForCards(...refs: string[]) {
          const markers = refs.map(
            (ref) => releaseIndependentCard + "-" + encodeURIComponent(ref),
          );
          const deadline = AbortSignal.any([
            signal,
            AbortSignal.timeout(15_000),
          ]);
          while (children.running === refs.length) {
            deadline.throwIfAborted();
            if (markers.every((path) => existsSync(path))) return;
            await delay(25, undefined, { signal: deadline });
          }
          throw Error(
            "A foreground exited before all independent cards were waiting",
          );
        },
      };
    },
  };
}
