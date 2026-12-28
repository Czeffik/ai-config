import { z } from "zod";
import type { DeepReadonly } from "./contract-values.js";

// Keep constraints that Codex structured output cannot express in local validation.
export const text = z.string().refine((value) => value.trim().length > 0);
export const planSchema = z.strictObject({
  goal: text,
  acceptanceCriteria: z.array(text),
  solution: text,
  tasks: z.array(
    z.strictObject({
      id: text,
      summary: text,
      files: z.array(text),
      contextFiles: z.array(text),
      dependsOn: z.array(text),
    }),
  ),
  tests: z.array(text),
});
const findingSchema = z.strictObject({
  priority: z.enum(["must-fix", "should-fix", "nice-to-have"]),
  location: text,
  issue: text,
  fix: text,
});
export const reviewSchema = z.strictObject({
  findings: z.array(findingSchema),
  risks: z.array(text),
});

export type Role =
  | "analyst"
  | "planner"
  | "planReviewer"
  | "implementer"
  | "codeReviewer"
  | "corrector";
export type Files = Readonly<Record<string, string>>;
export type Check = Readonly<{ passed: boolean; output: string }>;
export type Edit = Readonly<{ path: string; content: string }>;
export type Request = Readonly<{
  role: Role;
  taskId: string;
  prompt: string;
  schema: Record<string, unknown>;
}>;

export type Plan = DeepReadonly<z.infer<typeof planSchema>>;
type Branch = Readonly<{
  begin(taskId: string, fixOf: string | null): void;
  rationale(): string;
  reviewed(review: Review): void;
  cumulative(): Readonly<{ diff: string; check: Check }>;
  final(review: Review): void;
  reopen(): void;
}>;
export type Ports = Readonly<{
  read(): Files;
  ask(request: Request): Promise<unknown>;
  approve(plan: Plan, review: Review): Promise<boolean>;
  branch?: Branch;
  apply(edits: readonly Edit[]): void;
  check(): Check;
  diff(): string;
}>;

export type Review = DeepReadonly<z.infer<typeof reviewSchema>>;
export type Change = Readonly<{
  taskId: string;
  summary: string;
  files: readonly string[];
}>;
export type Progress = {
  plan: Plan | null;
  planReviews: Review[];
  implementations: Change[];
  checks: Check[];
  codeReviews: Review[];
  corrections: Change[];
};
export type Outcome = DeepReadonly<
  Progress & {
    kind: "ready" | "stopped";
    summary: string;
    remainingRisks: readonly string[];
  }
>;
