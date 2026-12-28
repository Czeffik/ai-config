import { readFileSync } from "node:fs";
import { z } from "zod";
import { freeze } from "../../domain/contract-values.js";
import { previewLocalBudget } from "../../domain/local-budget.js";
import type { Role } from "../../domain/local.js";
import { CliError } from "../../interfaces/cli/cli.js";
import { modelPreview } from "./models.js";

const defaults = {
  analyst: "planner",
  planner: "planner",
  planReviewer: "reviewer",
  implementer: "implementer",
  codeReviewer: "reviewer",
  corrector: "implementer",
} as const satisfies Record<Role, string>;

const choice = z.strictObject({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/),
  effort: z.enum(["low", "medium", "high"]),
});
const optionalChoice = choice.optional();
const settings = z.strictObject({
  analyst: optionalChoice,
  planner: optionalChoice,
  planReviewer: optionalChoice,
  implementer: optionalChoice,
  codeReviewer: optionalChoice,
  corrector: optionalChoice,
  limits: z.unknown().optional(),
});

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
  return settings.parse(
    path === undefined
      ? {}
      : JSON.parse(readFileSync(path, "utf8"), exactInteger),
  );
}
function validateChoice(value: unknown) {
  return choice.parse(value);
}
export function localConfiguration(
  path?: string,
  mode: "inspection" | "branch" = "inspection",
) {
  const { roles } = modelPreview("deliver-task", "openai").data;
  try {
    const { limits, ...overrides } = decodeSettings(path);
    if (mode === "branch" && limits !== undefined)
      throw new CliError(
        "usage",
        "Task branches use saved review rules. Omit limits from branch settings.",
        2,
      );
    const budget = previewLocalBudget(limits);
    if (!budget) throw Error("Invalid local limits.");
    const result = {} as Record<Role, z.infer<typeof choice>>;
    for (const role of Object.keys(defaults) as Role[]) {
      const base = roles.find((row) => row.role === defaults[role]);
      result[role] =
        overrides[role] ??
        validateChoice({ model: base?.model, effort: base?.effort });
    }
    return freeze({ team: result, limits, budget });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      "usage",
      "Invalid local model settings. Supply valid role overrides and integer limits within the documented bounds.",
      2,
    );
  }
}

export function localSettings(path?: string) {
  return localConfiguration(path).team;
}
