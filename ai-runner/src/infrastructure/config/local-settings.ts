import { realpathSync } from "node:fs";
import { freeze } from "../../domain/contract-values.js";
import {
  maxLocalTasks,
  previewLocalBudget,
  type LocalBudgetSnapshot,
} from "../../domain/local-budget.js";
import { historyLimits } from "../../domain/review/history/bounds.js";
import type { LocalContextPreview } from "../../domain/local-context.js";
import type { Role, localJavaScope } from "../../domain/local.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { readExactTextFile, parseUniqueKeyJson } from "./guidance-input.js";
import {
  decodeLocalRoleSettings,
  validateChoice,
  type LocalModelChoice,
} from "./local-context-models.js";
import { modelPreview } from "./models.js";

const defaults = {
  analyst: "planner",
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  codeReviewer: "reviewer",
  corrector: "implementer",
} as const satisfies Record<Role, string>;

const invalidSettings =
  "Invalid local model settings. Supply valid role overrides and integer limits within the documented bounds.";

// Check the source too. JSON rounding can turn a fraction into a safe integer.
function exactInteger(
  _key: string,
  value: unknown,
  context: { source?: string } = {},
) {
  if (typeof value !== "number") return value;
  const match = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(
    context.source ?? "",
  );
  if (!Number.isSafeInteger(value) || !match)
    throw Error("Expected a safe integer.");
  const [, whole = "", fraction = "", exponent = "0"] = match;
  const significant = (whole + fraction).replace(/0+$/, "");
  if (significant && significant.length > whole.length + Number(exponent))
    throw Error("Expected an exact integer.");
  return value;
}

function decodeSettings(path: string | undefined) {
  return decodeLocalRoleSettings(
    path === undefined
      ? {}
      : parseUniqueKeyJson(
          readExactTextFile(realpathSync(path), 8 * 1024).content,
          exactInteger,
        ),
  );
}

export function readLocalSettings(
  path: string | undefined,
  mode: "inspection" | "branch" | "preview",
) {
  try {
    const { limits, overrides } = decodeSettings(path);
    if (mode === "branch" && limits !== undefined)
      throw new CliError(
        "usage",
        "Task branches use saved review rules. Omit limits from branch settings.",
        2,
      );
    const budget = previewLocalBudget(limits);
    if (!budget) throw Error();
    return freeze({ overrides, limits, budget });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      mode === "preview" ? "preflight" : "usage",
      invalidSettings,
      mode === "preview" ? 1 : 2,
    );
  }
}

export function localConfiguration(
  path?: string,
  mode: "inspection" | "branch" = "inspection",
) {
  const { overrides, limits, budget } = readLocalSettings(path, mode);
  const { roles } = modelPreview("deliver-task", "openai").data;
  try {
    const team = {} as Record<Role, LocalModelChoice>;
    for (const role of Object.keys(defaults) as Role[]) {
      const base = roles.find((row) => row.role === defaults[role]);
      team[role] =
        overrides[role] ??
        validateChoice({ model: base?.model, effort: base?.effort });
    }
    return freeze({ team, limits, budget });
  } catch {
    throw new CliError("usage", invalidSettings, 2);
  }
}

export function localSettings(path?: string) {
  return localConfiguration(path).team;
}

// Keep the read-only admission bounds aligned with the workspace adapter.
export const localJavaInputLimits: Readonly<
  Record<"sourceFiles" | "sourceFileBytes" | "sourceBytes", number>
> = Object.freeze({
  sourceFiles: 64,
  sourceFileBytes: 32 * 1024,
  sourceBytes: 256 * 1024,
});

export function localContextLimits(
  { limits }: ReturnType<typeof localJavaScope>,
  budget: LocalBudgetSnapshot,
) {
  const { planRevisions, codeCorrections, maxCalls, maxElapsedSeconds } =
    budget.limits;
  return {
    ...limits,
    ...localJavaInputLimits,
    planRounds: 1 + planRevisions,
    corrections: codeCorrections,
    maxCalls: budget.maximumCalls,
    ...(maxCalls === null ? {} : { configuredMaxCalls: maxCalls }),
    ...(maxElapsedSeconds === null ? {} : { maxElapsedSeconds }),
    // These are observations of the fixed local workflow and adapter limits.
    historyPacketBytes: historyLimits.packet,
    tasks: maxLocalTasks,
    loginSeconds: 10,
    sessionSeconds: 240,
    sessionOutputBytes: 2 * 1024 * 1024,
    baselineCheckSeconds: 45,
  };
}

export function projectedLocalSettings(preview: LocalContextPreview) {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(preview.roles).map(([role, choice]) => [
        role,
        Object.freeze({
          model: choice.requested.model,
          ...(choice.requested.effort === undefined
            ? {}
            : { effort: choice.requested.effort }),
        }),
      ]),
    ),
  ) as Readonly<
    Record<
      Role,
      { readonly model: string; readonly effort?: "low" | "medium" | "high" }
    >
  >;
}
