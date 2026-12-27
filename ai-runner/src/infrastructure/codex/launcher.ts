import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";

// Run only as the SDK's private executable. Bound both pipes before the SDK
// buffers stderr or a complete JSONL record. Every real turn gets its own group.
const [executable, directory, ...args] = process.argv.slice(2);
if (!executable || !directory || args[0] !== "exec") process.exit(1);
if (args.length === 2 && args[1] === "--help") {
  // The locked CLI supports --effort. Avoid a second CLI process.
  console.log("  --effort <LEVEL>");
  process.exit(0);
}

const limits = JSON.parse(
  readFileSync(join(directory, "limits.json"), "utf8"),
) as {
  deadline: number;
  outputBytes: number;
};
const decoder = new StringDecoder("utf8");
const utf8Validator = new TextDecoder("utf-8", { fatal: true });
let pendingLine = "";
let stdoutFrames = 0;
let stdoutEnded = false;
let stdoutLost = false;
let usage: unknown;
const stopPaths = {
  cancelled: join(directory, "stop-cancelled"),
  timeout: join(directory, "stop-timeout"),
  transport: join(directory, "stop-transport"),
};
function pendingStop() {
  if (existsSync(stopPaths.cancelled)) return "cancelled";
  if (Date.now() >= limits.deadline || existsSync(stopPaths.timeout))
    return "timeout";
  if (existsSync(stopPaths.transport)) return "transport";
  return null;
}
const beforeLaunch = pendingStop();
if (beforeLaunch) {
  writeFileSync(
    join(directory, "exit.json"),
    JSON.stringify({
      cause: beforeLaunch,
      exit: "stopped",
      code: null,
      stdoutFrames: null,
    }),
    { flag: "wx" },
  );
  process.exit(1);
}

const env = Object.fromEntries(
  [
    "CODEX_API_KEY",
    "CODEX_HOME",
    "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
    "HOME",
    "PATH",
    "PWD",
    "TMPDIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
  ].map((key) => [key, process.env[key]]),
);
const child = spawn(
  executable,
  ["exec", "--ephemeral", "--ignore-rules", "--no-subagents", ...args.slice(1)],
  { cwd: directory, env, detached: true, stdio: ["inherit", "pipe", "pipe"] },
);
let cause: "cancelled" | "timeout" | "output-limit" | "transport" | null = null;
let bytes = 0;
const signalGroup = (signal: 0 | "SIGKILL") => {
  if (!child.pid) return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};
const stop = (reason: NonNullable<typeof cause>) => {
  if (cause === null) {
    cause = reason;
    // Drain both native pipes after killing the group, even if the SDK closed its end.
    child.stdout.resume();
    child.stderr.resume();
  }
  signalGroup("SIGKILL");
};
const countdown = setInterval(() => {
  const reason = pendingStop();
  if (reason) stop(reason);
}, 20);
process.on("SIGTERM", () => stop("transport"));
process.stdout.on("error", () => {
  stdoutLost = true;
  stop("transport");
});
process.stderr.on("error", () => stop("transport"));
const invalidEvent = '{"type":"runner.invalid-event"}';
function rewriteLine(line: string, replacement: string) {
  bytes += Math.max(
    0,
    Buffer.byteLength(replacement) - Buffer.byteLength(line),
  );
  return replacement;
}

function sdkLine(line: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return rewriteLine(line, invalidEvent);
  }
  // The locked SDK dereferences parsed.type before handing off the event.
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !("type" in raw) ||
    typeof raw.type !== "string"
  ) {
    return rewriteLine(line, invalidEvent);
  }
  if (raw.type === "turn.completed") {
    usage = "usage" in raw ? raw.usage : undefined;
    // Supply an SDK-compatible usage envelope while preserving the original observation.
    if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
      return rewriteLine(line, JSON.stringify({ ...raw, usage: {} }));
    }
  }
  return line;
}

function validateStdoutEncoding(chunk?: Buffer) {
  if (stdoutLost) return;
  try {
    utf8Validator.decode(chunk, { stream: chunk !== undefined });
  } catch {
    // Keep forwarding tolerant decoding for diagnostics, without identity authority.
    stdoutLost = true;
  }
}

function forwardStdout(part: string, end = false) {
  const lines = (pendingLine + part).split("\n");
  pendingLine = lines.pop() ?? "";
  const complete = lines
    .map(sdkLine)
    .map((line) => line + "\n")
    .join("");
  const finalLine = end && pendingLine !== "";
  const payload = complete + (finalLine ? sdkLine(pendingLine) : "");
  if (bytes > limits.outputBytes) stop("output-limit");
  if (cause || !payload) return;
  stdoutFrames += lines.length + Number(finalLine);
  if (!process.stdout.write(payload) && !end) {
    child.stdout.pause();
    process.stdout.once("drain", () => child.stdout.resume());
  }
}
child.stdout.on("data", (chunk: Buffer) => {
  bytes += chunk.length;
  if (bytes > limits.outputBytes) stop("output-limit");
  if (cause) stdoutLost = true;
  else {
    validateStdoutEncoding(chunk);
    forwardStdout(decoder.write(chunk));
  }
});
child.stdout.once("end", () => {
  stdoutEnded = true;
  validateStdoutEncoding();
  const tail = decoder.end();
  if (!cause) forwardStdout(tail, true);
  else if (pendingLine || tail) stdoutLost = true;
});
child.stderr.on("data", (chunk: Buffer) => {
  bytes += chunk.length;
  if (bytes > limits.outputBytes) stop("output-limit");
  if (!cause && !process.stderr.write(chunk)) {
    child.stderr.pause();
    process.stderr.once("drain", () => child.stderr.resume());
  }
});
child.once("error", () => stop("transport"));
child.once("close", (code) => {
  void (async () => {
    clearInterval(countdown);
    if (signalGroup(0)) {
      stop("transport");
      for (let checks = 0; checks < 15 && signalGroup(0); checks++)
        await delay(20);
    }
    const exit = signalGroup(0) ? "unknown" : "stopped";
    const stdoutComplete =
      stdoutEnded &&
      !stdoutLost &&
      bytes <= limits.outputBytes &&
      cause !== "transport" &&
      cause !== "output-limit";
    writeFileSync(
      join(directory, "exit.json"),
      JSON.stringify({
        exit,
        cause,
        code,
        stdoutFrames: stdoutComplete ? stdoutFrames : null,
        usage: !cause && code === 0 ? usage : undefined,
      }),
      { flag: "wx" },
    );
    process.exitCode =
      exit === "stopped" && cause === null && code === 0 ? 0 : 1;
  })();
});
