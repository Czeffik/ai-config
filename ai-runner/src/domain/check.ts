/** Evaluates supplied trusted observations. It does not create a receipt. */
export function evaluateCheck(
  command: Readonly<{
    expectedDigest: string;
    observedDigest: string;
    exitCode: number;
  }>,
): Readonly<{ version: 1; kind: "accepted" | "rejected" }> {
  return Object.freeze({
    version: 1,
    kind:
      command.exitCode === 0 &&
      /^sha256:[a-f0-9]{64}$/.test(command.expectedDigest) &&
      command.expectedDigest === command.observedDigest
        ? "accepted"
        : "rejected",
  });
}
