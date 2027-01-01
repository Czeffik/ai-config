import { z } from "zod";
import { relativePath } from "./contracts.js";
import {
  freeze,
  containsCredential,
  type DeepReadonly,
} from "./contract-values.js";

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const transcript = digest.refine(
  (value) =>
    value !==
    "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const argument = z
  .string()
  .max(4096)
  .refine((a) => !a.includes("\0"));
export const commandSchema = z
  .array(argument)
  .min(1)
  .max(64)
  .refine((args) => !!args[0]?.trim());
const suite = z.strictObject({
  id,
  requiredFiles: z
    .array(
      relativePath.refine((path) =>
        path
          .split("/")
          .every(
            (part) => part.toLowerCase() !== ".git" && !part.endsWith("."),
          ),
      ),
    )
    .min(1)
    .refine((paths) => new Set(paths).size === paths.length)
    .optional(),
  probe: commandSchema.refine(
    (args) =>
      args.length === 3 &&
      args[0] === "/usr/local/bin/node" &&
      args[1] === "-e" &&
      !!args[2]?.trim(),
  ),
  input: z.string().max(8192),
  expectedDigest: transcript,
  commandDigest: transcript,
});
export const environmentSchema = z.strictObject({
  image: digest,
  suites: z
    .array(suite)
    .min(1)
    .max(16)
    .refine((rows) => new Set(rows.map((s) => s.id)).size === rows.length),
});
export type Environment = DeepReadonly<z.infer<typeof environmentSchema>>;
export const writerResponseSchema = z.strictObject({
  guidanceIssue: z.string().trim().min(1).max(4000).nullable(),
  incomplete: z.string().trim().min(1).max(4000).nullable(),
  summary: z.string().trim().min(1).max(4000),
});
export const correctionResponseSchema = writerResponseSchema.extend({
  support: z.string().trim().min(1).max(4000).nullable(),
});

// Keep omitted fields compatible when validating a writer answer locally.
const writerSchema = writerResponseSchema.partial({
  guidanceIssue: true,
  incomplete: true,
});
const correctionSchema = writerSchema.extend({
  support: correctionResponseSchema.shape.support.default(null),
});
export function validateWriter(raw: unknown, correcting = false) {
  const parsed = correcting
    ? correctionSchema.safeParse(raw)
    : writerSchema.safeParse(raw);
  if (!parsed.success || containsCredential(parsed.data)) return null;
  const { guidanceIssue, incomplete } = parsed.data;
  const support = "support" in parsed.data && parsed.data.support;
  if (
    (incomplete && guidanceIssue) ||
    (support && (guidanceIssue || incomplete))
  )
    return null;
  return freeze(parsed.data);
}
