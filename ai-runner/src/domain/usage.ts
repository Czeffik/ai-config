import { z } from "zod";

export const usdAmount = z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/);
const input = z.strictObject({
  expectedPlanningSessions: z.array(z.string().min(1)),
  expectedExecutionSessions: z.array(z.string().min(1)),
  observations: z.array(
    z.strictObject({
      sessionId: z.string().min(1),
      role: z.enum(["planning", "execution"]),
      amountUsd: usdAmount.nullable(),
    }),
  ),
});
type UsageCommand = z.infer<typeof input>;
type UsageOutcome = Readonly<
  | { version: 1; kind: "rejected" }
  | {
      version: 1;
      kind: "reported";
      totalUsd: string | null;
      planningUsd: string | null;
      executionUsd: string | null;
    }
>;

function sumUsd(amounts: readonly string[]): string {
  const scale = amounts.reduce(
    (maximum, amount) => Math.max(maximum, amount.split(".")[1]?.length ?? 0),
    0,
  );
  const sum = amounts.reduce((total, amount) => {
    const [whole = "0", fraction = ""] = amount.split(".");
    return total + BigInt(whole + fraction.padEnd(scale, "0"));
  }, 0n);
  if (scale === 0) return sum.toString();
  const digits = sum.toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? `.${fraction}` : "");
}

function validateUsageInput(command: Readonly<UsageCommand>) {
  const parsed = input.safeParse(command);
  if (!parsed.success) return null;
  const sessions = new Map<
    string,
    { role: "planning" | "execution"; amountUsd: string | null }
  >();
  for (const observation of parsed.data.observations) {
    const amountUsd =
      observation.amountUsd === null ? null : sumUsd([observation.amountUsd]);
    const existing = sessions.get(observation.sessionId);
    if (
      existing &&
      (existing.role !== observation.role || existing.amountUsd !== amountUsd)
    )
      return null;
    sessions.set(observation.sessionId, { role: observation.role, amountUsd });
  }
  const { expectedPlanningSessions, expectedExecutionSessions } = parsed.data;
  const expectedSessions = new Set([
    ...expectedPlanningSessions,
    ...expectedExecutionSessions,
  ]);
  if (
    expectedSessions.size !==
      expectedPlanningSessions.length + expectedExecutionSessions.length ||
    [...sessions.keys()].some((sessionId) => !expectedSessions.has(sessionId))
  )
    return null;
  const planning = new Set(expectedPlanningSessions);
  for (const [sessionId, observation] of sessions) {
    const expectedRole = planning.has(sessionId) ? "planning" : "execution";
    if (observation.role !== expectedRole) return null;
  }
  return { sessions, expectedPlanningSessions, expectedExecutionSessions };
}

/** Counts supplied observations only; caller establishes the expected inventory. */
export function summarizeUsage(command: Readonly<UsageCommand>): UsageOutcome {
  const validated = validateUsageInput(command);
  if (!validated) return Object.freeze({ version: 1, kind: "rejected" });
  const { sessions, expectedPlanningSessions, expectedExecutionSessions } =
    validated;
  function subtotal(
    expected: string[],
    role: "planning" | "execution",
  ): string | null {
    const amounts: string[] = [];
    for (const sessionId of expected) {
      const observed = sessions.get(sessionId);
      if (!observed || observed.role !== role || observed.amountUsd === null)
        return null;
      amounts.push(observed.amountUsd);
    }
    return sumUsd(amounts);
  }
  const planningUsd = subtotal(expectedPlanningSessions, "planning");
  const executionUsd = subtotal(expectedExecutionSessions, "execution");
  const totalUsd =
    planningUsd === null || executionUsd === null
      ? null
      : sumUsd([planningUsd, executionUsd]);
  return Object.freeze({
    version: 1,
    kind: "reported",
    totalUsd,
    planningUsd,
    executionUsd,
  });
}
