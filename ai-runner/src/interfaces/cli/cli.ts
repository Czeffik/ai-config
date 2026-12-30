import { parseArgs } from "node:util";

const help = `ai-runner local CLI v2
Usage: bin/ai-runner [--home PATH] [--json] COMMAND

Work in a trusted Git project (ChatGPT credits may apply with --live)
  task init | task doctor [--config FILE]
  task preview --recipe [--config FILE]  (offline role and check settings)
  task preview FILE [--config FILE]  (offline guidance for one proposed step)
  task plan TEXT --live [--config FILE]
  task run TEXT --live --trust-project [--config FILE]  (interactive)
  task revise ID TEXT --ref REF --live [--config FILE]
  task approve ID --ref REF [--delegated]
  task execute ID --live --trust-project
  task resume ID --live [--trust-project]
  task status ID | task report ID | task list
  task accept ID --ref HEAD
  --trust-project allows the reviewed checks to run in isolated environments.

Preview local Java role context or the iteration budget without starting an experiment
  local --preview --repo PATH --task TEXT [--context baseline|team] [--context-config FILE] [--settings FILE] [--image sha256:ID]
  local --preview [--settings FILE]

Run a local Java experiment (interactive, ChatGPT credits may apply)
  local --repo PATH --task TEXT --accept-credit-risk [--context baseline|team] [--context-config FILE] [--settings FILE] [--image sha256:ID]
  local --repo PATH --task TEXT --accept-credit-risk [--settings FILE] [--image sha256:ID] [--branch TYPE/DESCRIPTION]
  local-status [ID]
  local-integrate ID
  local-recover ID
  local-resume ID --authorize --accept-credit-risk

Read planning and execution checkpoints
  models SKILL --provider openai|anthropic
  identity
  list | status ID | resume ID | compare ID OTHER_ID
  plan ID [CARD] | evidence ID RECEIPT
  execute ID --preview [--ref REF]
  assign ID [CARD] --ref REF --preview
  reconcile ID --ref REF --inspect [--effect EFFECT]
  reconcile ID --effect supervisor --inspect   (before a plan exists)

Record explicit local operator decisions
  start ID --repo PATH --authorize
  save-plan ID [--ref REF] --authorize < plan.json
  plan-review ID --ref REF --receipt RECEIPT --authorize
  approve ID --ref REF --authorize
  ask ID QUESTION --consequence TEXT --recommendation TEXT [--ref REF] --authorize
  decide ID QUESTION --generation N --kind clarification|requirement-change --answer TEXT [--ref REF] --authorize
  resolve-question ID QUESTION --generation N --kind clarification|requirement-change --answer TEXT --ref REF --authorize
  replan ID --ref REF --reason TEXT --authorize
  approve-baseline ID --ref REF [--completed CARD[,CARD]] --authorize
  reconcile ID --ref REF --effect EFFECT --observation DIGEST --authorize
  reconcile ID --effect supervisor --observation DIGEST --authorize   (before a plan exists)
  backup --to PATH --authorize

Execute an approved plan or request an individual trusted operation
  execute ID --ref REF [--resume] --live --authorize
  assign ID [CARD] --ref REF --live --authorize
  check|review|verify|fix ID --ref REF --live --authorize
  record|ready ID --ref REF --authorize
  accept ID --ref REF --receipt VERIFIED_HEAD_RECEIPT --authorize
  prices
  refresh-prices --authorize
  import-prices --date YYYY-MM-DD --digest SHA256 --authorize < pricing.md
  report ID [--session SESSION | --card CARD | --role ROLE]
  export ID --to PATH [--session SESSION | --card CARD | --role ROLE] --authorize
  import-usage ID --ref REF --file PATH --binding PATH --source SOURCE --digest SHA256 --authorize
See documentation/ai-runner.md for the walkthrough and command matrix.
`;

const synopsis = {
  help: [0, 0],
  task: [1, 3, "recipe", "live", "trust-project", "config", "ref", "delegated"],
  "local-status": [0, 1],
  "local-integrate": [1, 1],
  "local-recover": [1, 1],
  "local-resume": [1, 1, "authorize", "accept-credit-risk"],
  local: [
    0,
    0,
    "branch",
    "preview",
    "context",
    "context-config",
    "repo",
    "task",
    "settings",
    "image",
    "accept-credit-risk",
  ],
  identity: [0, 0],
  list: [0, 0],
  models: [1, 1, "provider"],
  status: [1, 1],
  resume: [1, 1],
  compare: [2, 2],
  plan: [1, 2],
  evidence: [2, 2],
  start: [1, 1, "repo", "authorize"],
  "save-plan": [1, 1, "ref", "authorize"],
  "plan-review": [1, 1, "ref", "receipt", "authorize"],
  approve: [1, 1, "ref", "authorize"],
  ask: [2, 2, "ref", "consequence", "recommendation", "authorize"],
  decide: [2, 2, "ref", "generation", "kind", "answer", "authorize"],
  "resolve-question": [
    2,
    2,
    "ref",
    "generation",
    "kind",
    "answer",
    "authorize",
  ],
  replan: [1, 1, "ref", "reason", "authorize"],
  "approve-baseline": [1, 1, "ref", "completed", "authorize"],
  assign: [1, 2, "ref", "preview", "live", "authorize"],
  execute: [1, 1, "ref", "preview", "live", "resume", "authorize"],
  reconcile: [1, 1, "ref", "inspect", "effect", "observation", "authorize"],
  backup: [0, 0, "to", "authorize"],
  prices: [0, 0],
  "refresh-prices": [0, 0, "authorize"],
  "import-prices": [0, 0, "date", "digest", "authorize"],
  report: [1, 1, "session", "card", "role"],
  export: [1, 1, "to", "session", "card", "role", "authorize"],
  "import-usage": [
    1,
    1,
    "ref",
    "file",
    "binding",
    "source",
    "digest",
    "authorize",
  ],
  check: [1, 1, "ref", "receipt", "live", "authorize"],
  review: [1, 1, "ref", "receipt", "live", "authorize"],
  verify: [1, 1, "ref", "receipt", "live", "authorize"],
  ready: [1, 1, "ref", "receipt", "authorize"],
  record: [1, 1, "ref", "receipt", "authorize"],
  accept: [1, 1, "ref", "receipt", "authorize"],
  fix: [1, 1, "ref", "receipt", "live", "authorize"],
} as const;

const legacyOnly = new Set([
  "init",
  "worker",
  "register-claim",
  "release-claim",
  "report-question",
  "retry-question",
  "block",
  "unblock",
]);
const evidenceCommands = new Set([
  "check",
  "review",
  "verify",
  "ready",
  "record",
  "accept",
  "fix",
  "plan-review",
  "approve",
]);
const booleans = new Set([
  "recipe",
  "trust-project",
  "delegated",
  "accept-credit-risk",
  "authorize",
  "json",
  "preview",
  "live",
  "resume",
  "inspect",
]);
export type Operation = keyof typeof synopsis;
export type Request = Readonly<{
  operation: Operation;
  args: readonly string[];
  flags: Readonly<Record<string, string | boolean | undefined>>;
}>;

type Category =
  | "usage"
  | "legacy-only"
  | "untrusted-evidence"
  | "store"
  | "unauthorized"
  | "not-found"
  | "conflict"
  | "git-state"
  | "wrong-project"
  | "stale-state"
  | "unsupported"
  | "preflight"
  | "recovery-required";
export class CliError extends Error {
  constructor(
    readonly category: Category,
    message: string,
    readonly exit = 1,
  ) {
    super(message);
  }
}
const usage = (message: string) => new CliError("usage", message, 2);

export function decode(argv: readonly string[]): Request {
  const prefix: string[] = [];
  let offset = 0;
  if (argv.some((value) => value === "--codex" || value.startsWith("--codex=")))
    throw new CliError(
      "legacy-only",
      "--codex belongs to the pinned legacy runner. The local CLI requires explicit live authorization.",
      2,
    );
  while (
    argv[offset] === "--json" ||
    argv[offset] === "--home" ||
    argv[offset]?.startsWith("--home=")
  ) {
    const flag = argv[offset++]!;
    prefix.push(flag);
    if (flag === "--home") {
      const value = argv[offset++];
      if (!value || value.startsWith("-"))
        throw usage("--home requires an absolute path.");
      prefix.push(value);
    }
  }
  const rawOperation = argv[offset++];
  const operation =
    rawOperation === "--help" || rawOperation === "-h" ? "help" : rawOperation;
  if (operation === undefined)
    throw usage("Choose a command. Run --help for the local CLI syntax.");
  if (legacyOnly.has(operation))
    throw new CliError(
      "legacy-only",
      `${operation} uses legacy syntax. Inspect status and use the exact planned operation in the local guide.`,
      2,
    );
  if (!Object.hasOwn(synopsis, operation))
    throw usage("Unknown command. Run --help for available operations.");
  const [minimum, maximum, ...options] = synopsis[operation as Operation];
  const supported = ["home", "json", ...options];
  let parsed;
  try {
    parsed = parseArgs({
      args: [...prefix, ...argv.slice(offset)],
      allowPositionals: true,
      tokens: true,
      options: Object.fromEntries(
        supported.map(
          (name) =>
            [
              name,
              { type: booleans.has(name) ? "boolean" : "string" },
            ] as const,
        ),
      ),
    });
  } catch {
    if (evidenceCommands.has(operation)) throw untrusted();
    throw usage("Invalid arguments. Run --help for the local CLI syntax.");
  }
  const seen = new Set<string>();
  for (const token of parsed.tokens) {
    if (token.kind === "option") {
      if (seen.has(token.name)) throw usage("Repeated options are ambiguous.");
      seen.add(token.name);
    }
    if (token.kind === "option-terminator")
      throw usage("The option terminator is unsupported.");
  }
  if (
    parsed.positionals.length < minimum ||
    parsed.positionals.length > maximum
  ) {
    if (evidenceCommands.has(operation)) throw untrusted();
    throw usage(
      "Wrong number of arguments. Run --help for the local CLI syntax.",
    );
  }
  if (operation === "local") {
    const mode = parsed.values.context;
    if (mode !== undefined && mode !== "baseline" && mode !== "team")
      throw usage("Choose baseline or team for --context.");
    const selection = seen.has("context") || seen.has("context-config");
    if (seen.has("branch") && (selection || parsed.values.preview))
      throw usage("Task branches do not accept context options or preview.");
    if (parsed.values.preview) {
      if (parsed.values["accept-credit-risk"])
        throw usage("Local preview conflicts with --accept-credit-risk.");
      if (
        seen.has("repo") !== seen.has("task") ||
        (!seen.has("repo") && (selection || seen.has("image")))
      )
        throw usage("Local context preview requires both --repo and --task.");
    }
  }
  return {
    operation: operation as Operation,
    args: parsed.positionals,
    flags: parsed.values,
  };
}

function untrusted() {
  return new CliError(
    "untrusted-evidence",
    "Free-text legacy evidence is refused. Use an existing trusted receipt or an authorized operation.",
  );
}

export function required(request: Request, key: string): string {
  const value = request.flags[key];
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw usage(`Supply --${key}.`);
  return value;
}

export function runId(value: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value))
    throw usage(
      "Use an exact run ID of up to 64 letters, digits, underscores or hyphens.",
    );
  return value;
}

export function confirmation(request: Request) {
  if (request.flags.authorize !== true)
    throw new CliError(
      "unauthorized",
      "This operation requires explicit authorization from the local run owner. Supply --authorize to confirm the decision.",
    );
}

type Output = Readonly<{ data: unknown; text?: string; exit?: number }>;
export type Execute = (request: Request) => Promise<Output>;

export async function runCli(
  argv: readonly string[],
  execute: Execute,
  io: Readonly<{
    output: (message: string) => void;
    error: (message: string) => void;
  }>,
) {
  try {
    const request = decode(argv);
    const result =
      request.operation === "help"
        ? { data: { version: 2, usage: help }, text: help }
        : await execute(request);
    io.output(
      request.flags.json === true
        ? `${JSON.stringify(result.data, null, 2)}\n`
        : (result.text ?? `${JSON.stringify(result.data, null, 2)}\n`),
    );
    return result.exit ?? 0;
  } catch (error) {
    if (error instanceof CliError) {
      io.error(`ai-runner [${error.category}] ${error.message}\n`);
      return error.exit;
    }
    io.error(
      "ai-runner [store] Local operation failed. Inspect the store and Git state before retrying.\n",
    );
    return 1;
  }
}
