import { z } from "zod";

const commandSchema = z.strictObject({
  worker: z.string().min(1),
  reviewer: z.string().min(1),
  findings: z.array(z.enum(["must-fix", "should-fix", "nice-to-have"])),
});
type ReviewCommand = z.infer<typeof commandSchema>;

function validateReviewInput(command: Readonly<ReviewCommand>) {
  const parsed = commandSchema.safeParse(command);
  if (!parsed.success || parsed.data.worker === parsed.data.reviewer)
    return null;
  return parsed.data;
}

/** A classification is not a trusted review receipt. */
export function classifyReview(
  command: Readonly<ReviewCommand>,
): Readonly<{ version: 1; kind: "passed" | "blocked" | "rejected" }> {
  const input = validateReviewInput(command);
  if (!input) return Object.freeze({ version: 1, kind: "rejected" });
  return Object.freeze({
    version: 1,
    kind: input.findings.some((finding) => finding !== "nice-to-have")
      ? "blocked"
      : "passed",
  });
}
