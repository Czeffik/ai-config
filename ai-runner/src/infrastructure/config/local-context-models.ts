import { z } from "zod";
import { containsCredential } from "../../domain/contract-values.js";
import { localContextRoles } from "../../domain/local-context.js";
import type { Role } from "../../domain/local.js";

const choice = z.strictObject({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/u),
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

export type LocalModelChoice = z.infer<typeof choice>;

export function validateChoice(value: unknown) {
  return choice.parse(value);
}

export function decodeLocalRoleSettings(input: unknown) {
  const { limits, ...parsedRoles } = settings.parse(input);
  if (containsCredential(parsedRoles)) throw Error();
  const overrides: Partial<Record<Role, LocalModelChoice>> = {};
  for (const role of localContextRoles) {
    const explicit = parsedRoles[role];
    if (explicit !== undefined) overrides[role] = explicit;
  }
  return { limits, overrides };
}
