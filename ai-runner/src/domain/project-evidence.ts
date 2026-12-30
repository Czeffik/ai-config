import { containsCredential, freeze } from "./contract-values.js";
import {
  observedSuite,
  type CheckLogStatus,
  type GateResult,
} from "./project-gates.js";
import type { TaskCheck } from "./project-task.js";

export const maxInlineCheckOutputBytes = 6 * 1024;
const outputBytes = 64 * 1024;
const truncationMarker = "\n[project check output truncated]\n";

type CheckLog = Readonly<{ output: string; logStatus: CheckLogStatus }>;

function checkLog(
  raw: string,
  captured?: CheckLogStatus,
  isGate = false,
): CheckLog {
  const output = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      character === "\n" || character === "\t" ? character : "",
    )
    .trim();
  if (
    captured === "withheld" ||
    containsCredential(raw) ||
    containsCredential(output)
  )
    return { output: "", logStatus: "withheld" };
  if (
    !output ||
    (!captured && /^Project check exited with status \d+\.$/u.test(output))
  )
    return { output: "", logStatus: "unavailable" };
  const bytes = new TextEncoder().encode(output);
  if (bytes.length > outputBytes) {
    const keep = Math.floor((outputBytes - truncationMarker.length) / 2);
    const decoder = new TextDecoder();
    const decode = (part: Uint8Array) =>
      decoder.decode(part).replace(/\uFFFD/gu, "?");
    return {
      output:
        decode(bytes.subarray(0, keep)) +
        truncationMarker +
        decode(bytes.subarray(-keep)),
      logStatus: "truncated",
    };
  }
  if (captured) return { output, logStatus: captured };
  if (output.includes(truncationMarker.trim()))
    return { output, logStatus: "truncated" };
  // Earlier gate diagnostics could be shortened without an observation of log completeness.
  return { output, logStatus: isGate ? "unavailable" : "available" };
}

export function checkSummary(check: TaskCheck) {
  const { request, exit, observation, logStatus } =
    check as Partial<GateResult>;
  const suite = request?.suite ?? null;
  const verifiedSuites: readonly string[] =
    suite &&
    check.passed &&
    exit === 0 &&
    JSON.stringify(check.argv) === JSON.stringify(request?.argv) &&
    observedSuite(suite, observation)
      ? [suite.id]
      : [];
  return freeze({
    argv: [...check.argv],
    passed: check.passed,
    durationMs: check.durationMs,
    tree: request?.tree ?? null,
    exitCode: exit ?? null,
    verifiedSuites,
    ...checkLog(check.output, logStatus, !!request),
    attempt: request?.attempt ?? null,
  });
}
