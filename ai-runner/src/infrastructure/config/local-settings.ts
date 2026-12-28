import { readFileSync } from "node:fs";
import { z } from "zod";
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
const settings = z.partialRecord(
  z.enum(Object.keys(defaults) as Role[]),
  choice,
);

function decodeSettings(path: string | undefined) {
  return settings.parse(
    path === undefined ? {} : JSON.parse(readFileSync(path, "utf8")),
  );
}
function validateChoice(value: unknown) {
  return choice.parse(value);
}
export function localSettings(path?: string) {
  const { roles } = modelPreview("deliver-task", "openai").data;
  try {
    const overrides = decodeSettings(path);
    const result = {} as Record<Role, z.infer<typeof choice>>;
    for (const role of Object.keys(defaults) as Role[]) {
      const base = roles.find((row) => row.role === defaults[role]);
      result[role] =
        overrides[role] ??
        validateChoice({ model: base?.model, effort: base?.effort });
    }
    return result;
  } catch {
    throw new CliError(
      "usage",
      "Invalid local model settings. Specify a model and low, medium or high effort for each override.",
      2,
    );
  }
}
