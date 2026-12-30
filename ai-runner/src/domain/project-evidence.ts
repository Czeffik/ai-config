import { containsCredential, freeze } from "./contract-values.js";
import {
  observedSuite,
  type CheckLogStatus,
  type GateResult,
} from "./project-gates.js";

export const maxInlineCheckOutputBytes = 6 * 1024;
const outputBytes = 64 * 1024;
const truncationMarker = "\n[project check output truncated]\n";

type CheckLog = Readonly<{ output: string; logStatus: CheckLogStatus }>;

function checkLog(raw: string, captured?: CheckLogStatus): CheckLog {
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
  if (!output) return { output: "", logStatus: "unavailable" };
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
  return { output, logStatus: captured ?? "unavailable" };
}

export function checkSummary(check: GateResult) {
  const { request, exit, observation, logStatus } = check;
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
    ...checkLog(check.output, logStatus),
    attempt: request?.attempt ?? null,
  });
}
