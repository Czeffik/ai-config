import { containsCredential, freeze } from "./contract-values.js";
import type { Role } from "./local.js";

export const localContextRoles = [
  "analyst",
  "planner",
  "planReviewer",
  "implementer",
  "codeReviewer",
  "corrector",
] as const satisfies readonly Role[];
export const localGuidanceLimits = {
  files: 32,
  fileBytes: 16 * 1024,
  instructionBytes: 64 * 1024,
} as const;
export const localContextVersions = {
  manifest: 1,
  sourceMap: 1,
  templates: 3,
  policy: 1,
} as const;

export type LocalContextMode = "baseline" | "team";
export type LocalTeamSelection = "configured" | "recommended";
export type LocalRequestedSettings = Readonly<{
  model: string;
  effort?: "low" | "medium" | "high";
}>;
export type LocalSha256 = (text: string) => string;
export type LocalGuidanceDirective = Readonly<{ section?: string }> &
  (
    | Readonly<{ kind: "required"; target: string }>
    | Readonly<{ kind: "conditional"; condition: string; target: string }>
    | Readonly<{ kind: "requires"; capability: string }>
    | Readonly<{ kind: "unsupported" }>
  );
export type LocalGuidanceDocument = Readonly<{
  path: string;
  text: string;
  sections: readonly Readonly<{ id: string; text: string }>[];
  directives?: readonly LocalGuidanceDirective[];
}>;
export const localScopeObligations = [
  "entry-point",
  "infrastructure-adapter",
  "entry-point-or-adapter",
  "complete-flow",
  "durability",
] as const;
export type LocalScopeObligation = (typeof localScopeObligations)[number];
export type LocalProjectContext = Readonly<{
  head: string;
  paths: readonly string[];
  documents?: readonly LocalGuidanceDocument[];
  obligations?: readonly Readonly<{
    path: string;
    kind: LocalScopeObligation;
    directory?: true;
  }>[];
  taskRequirements?: Readonly<{
    retainPreviousFileOnWriteFailure: boolean;
    commits: boolean;
  }>;
}>;
export type LocalContextCommand = Readonly<{
  explicit?: LocalContextMode;
  preference?: LocalContextMode;
  expectedDigest?: string;
  selection?: LocalTeamSelection;
  recommendationScope?: string;
  models: Readonly<Record<string, unknown>>;
  overrides?: Readonly<Partial<Record<Role, Required<LocalRequestedSettings>>>>;
  distribution?: Readonly<{
    version: number;
    documents: readonly LocalGuidanceDocument[];
  }>;
  project: LocalProjectContext;
  task: string;
  image: string;
  limits: Readonly<Record<string, number>>;
  maxTemplateBytes?: Readonly<Partial<Record<Role, number>>>;
}>;
export type LocalContextRequestFacts = Readonly<{
  observedHead: string;
  paths?: readonly string[];
  attempt: number;
  templateBytes?: number;
}>;

type Reason =
  | "invalid-settings"
  | "invalid-digest"
  | "invalid-context"
  | "unsafe-context"
  | "invalid-source"
  | "missing-source"
  | "missing-section"
  | "unsupported-source-map"
  | "unsafe-source"
  | "source-conflict"
  | "source-cycle"
  | "unsupported-capability"
  | "unsupported-directive"
  | "file-limit"
  | "source-limit"
  | "instruction-limit"
  | "selection-required"
  | "recommendation-unavailable"
  | "selection-conflict"
  | "variant-mismatch"
  | "stale-project"
  | "invalid-scope"
  | "unsafe-request"
  | "role-not-prepared";
export type LocalContextRejection = Readonly<{
  kind: "rejected";
  reason: Reason;
  availableSelections?: readonly LocalTeamSelection[];
}>;

// Internal early exit for a business refusal. At the boundary the caller gets a
// closed reason code, never a source path, parser exception or partial result.
export class LocalContextRefusal extends Error {
  readonly outcome: LocalContextRejection;

  constructor(
    reason: Reason,
    availableSelections?: readonly LocalTeamSelection[],
  ) {
    super(reason);
    this.outcome = freeze({
      kind: "rejected",
      reason,
      ...(availableSelections ? { availableSelections } : {}),
    });
  }
}

export function refuse(
  reason: Reason,
  availableSelections?: readonly LocalTeamSelection[],
): never {
  throw new LocalContextRefusal(reason, availableSelections);
}

const encoder = new TextEncoder();
export const utf8Bytes = (text: string) => encoder.encode(text).byteLength;

export function safeSourcePath(path: string) {
  return (
    path.length <= 512 &&
    path
      .split("/")
      .every((part) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part)) &&
    !containsCredential(path)
  );
}

export function safeSection(id: string) {
  return /^[a-z0-9][a-z0-9_-]{0,127}$/.test(id) && !containsCredential(id);
}

export function contextDigest(text: string, sha256: LocalSha256) {
  const digest = sha256(text);
  if (!/^[a-f0-9]{64}$/.test(digest)) refuse("invalid-digest");
  return `sha256:${digest}`;
}

// Inputs passed here are JSON facts. Sorting keys leaves array order as part of
// the contract and strips undefined optional object properties as JSON does.
export function canonicalContext(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return item;
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}
