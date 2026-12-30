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

Preview configured roles offline
  models SKILL --provider openai|anthropic
See documentation/ai-runner.md for project setup and recovery.
`;

const synopsis = {
  help: [0, 0],
  task: [1, 3, "recipe", "live", "trust-project", "config", "ref", "delegated"],
  models: [1, 1, "provider"],
} as const;

const booleans = new Set([
  "recipe",
  "trust-project",
  "delegated",
  "json",
  "live",
]);
export type Operation = keyof typeof synopsis;
export type Request = Readonly<{
  operation: string;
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

type Command = Request & { operation: Operation };
export function decode(argv: readonly string[]): Command {
  const prefix: string[] = [];
  let offset = 0;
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
    throw usage(
      "Wrong number of arguments. Run --help for the local CLI syntax.",
    );
  }
  return {
    operation: operation as Operation,
    args: parsed.positionals,
    flags: parsed.values,
  };
}

export function required(request: Request, key: string): string {
  const value = request.flags[key];
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw usage(`Supply --${key}.`);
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
export type Execute = (request: Command) => Promise<Output>;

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
