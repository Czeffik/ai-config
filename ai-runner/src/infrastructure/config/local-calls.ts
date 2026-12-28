import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import type { Request } from "../../domain/local.js";
import {
  estimateLocalUsage,
  type RateSnapshot,
} from "../../domain/usage/api-equivalent.js";
import { addAmounts } from "../../domain/usage/decimal.js";
import { runLocalCodex } from "../codex/local.js";
import type { TokenUsage } from "../codex/protocol.js";
import type { localSettings } from "./local-settings.js";

type Choice = { model: string; effort: string };
type Call = {
  role: string;
  taskId: string;
  provider: "codex";
  requested: Choice;
  actualModel: null;
  actualEffort: null;
  sessionId: string | null;
  start: string;
  end: string | null;
  durationMs: number | null;
  status: "started" | "failed" | "completed";
  usage: TokenUsage | null;
  apiEquivalent: ReturnType<typeof estimateLocalUsage> | null;
  exit: number | null;
};

export function localTotals(
  calls: readonly Pick<Call, "usage" | "apiEquivalent">[],
) {
  function sum(key: keyof TokenUsage) {
    let total = 0;
    for (const { usage } of calls) {
      const amount = usage?.[key];
      if (amount == null) return null;
      total += amount;
    }
    return calls.length ? total : null;
  }
  const amounts = calls.flatMap(({ apiEquivalent: price }) =>
    price?.kind === "estimated" ? [price.amountUsd] : [],
  );
  const knownUsd = amounts.length ? addAmounts(amounts) : null;
  return {
    inputTokens: sum("inputTokens"),
    cachedInputTokens: sum("cachedInputTokens"),
    outputTokens: sum("outputTokens"),
    reasoningOutputTokens: sum("reasoningOutputTokens"),
    knownUsd,
    totalUsd: amounts.length === calls.length ? knownUsd : null,
  };
}

export function localCalls(
  directory: string,
  team: ReturnType<typeof localSettings>,
  rates: readonly RateSnapshot[],
) {
  const calls: Call[] = [];
  const save = () =>
    writeFileSync(
      join(directory, "calls.json"),
      JSON.stringify(calls, null, 2),
      { mode: 0o600, flush: true },
    );
  async function ask({ role, taskId, prompt, schema }: Request) {
    if (containsCredential(prompt))
      throw Error(
        "Possible credential in the role input. Inspect the selected files.",
      );
    const requested = team[role];
    const call: Call = {
      role,
      taskId,
      provider: "codex",
      requested,
      actualModel: null,
      actualEffort: null,
      sessionId: null,
      start: new Date().toISOString(),
      end: null,
      durationMs: null,
      status: "started",
      usage: null,
      apiEquivalent: null,
      exit: null,
    };
    process.stderr.write(
      `\n${role} · ${requested.model} / ${requested.effort} … `,
    );
    calls.push(call);
    save();
    const start = performance.now();
    try {
      const result = runLocalCodex(requested, prompt, schema);
      call.sessionId = result.sessionId;
      call.usage = result.usage;
      call.exit = result.exit;
      if (!result.answer || containsCredential(result.answer))
        throw Error(
          `No usable answer from ${role}. Check model access, login and CLI compatibility before starting a new run.`,
        );
      call.status = "completed";
      return result.answer;
    } finally {
      call.end = new Date().toISOString();
      call.durationMs = Math.round(performance.now() - start);
      if (call.status === "started") call.status = "failed";
      const usage = call.usage;
      call.apiEquivalent = estimateLocalUsage(
        {
          segment: {
            input: usage?.inputTokens ?? null,
            cachedInput: usage?.cachedInputTokens ?? null,
            output: usage?.outputTokens ?? null,
          },
          attemptStartedAt: call.start,
          observedModel: call.actualModel,
          requestedModel: requested.model,
        },
        rates,
      );
      save();
      process.stderr.write(`${call.status} in ${call.durationMs} ms\n`);
    }
  }
  return { ask, calls };
}
