import {
  containsCredential,
  freeze,
  type DeepReadonly,
} from "./contract-values.js";
import type { Request } from "./local.js";

export type LocalContextMode = "baseline" | "team";
type RequestedSettings = Readonly<{ model: string; effort?: string }>;
type Command = Readonly<{
  explicit?: LocalContextMode;
  preference?: LocalContextMode;
  settings: RequestedSettings;
  architecture?: string;
}>;
type Sha256 = (text: string) => string;

type Source = Readonly<{ path: string; section: string }>;
type Instructions =
  | Readonly<{
      kind: "selected";
      prefix: string;
      sources: readonly Source[];
    }>
  | Rejection<
      | "missing-architecture"
      | "unsupported-architecture"
      | "unsafe-architecture"
    >;
type Rejection<Reason extends string> = Readonly<{
  kind: "rejected";
  reason: Reason;
}>;

type Preview = Readonly<{
  version: 1;
  mode: LocalContextMode;
  selectionSource: "explicit" | "preference" | "default";
  role: "planner";
  sources: readonly Source[];
  instructionBytes: number;
  projectionDigest: string;
  requested: RequestedSettings;
  actualModel: null;
  actualEffort: null;
}>;

type PreparedContext = Readonly<{
  kind: "prepared";
  preview: Preview;
  prefix: string;
}>;

const architectureSource = {
  path: "rules/architecture.md",
  section: "Application and component architecture",
} as const;

function reject<Reason extends string>(reason: Reason): Rejection<Reason> {
  return Object.freeze({ kind: "rejected", reason });
}

function teamInstructions({ architecture }: Command): Instructions {
  if (architecture === undefined || !architecture.trim())
    return reject("missing-architecture");
  if (containsCredential(architecture)) return reject("unsafe-architecture");

  const heading = `## ${architectureSource.section}`;
  const sections = architecture.split(/(?=^#{1,2} )/m);
  const matches = sections.filter(
    (section) => section.split(/\r?\n/, 1)[0] === heading,
  );
  const section = matches[0]?.trimEnd();
  if (matches.length !== 1 || !section?.includes("\n"))
    return reject("unsupported-architecture");

  return {
    kind: "selected",
    prefix: `Planner guidance from ${architectureSource.path}\n\n${section}\n\n`,
    sources: [architectureSource],
  };
}

const strategies: Readonly<
  Record<LocalContextMode, (command: Command) => Instructions>
> = {
  baseline: () => ({ kind: "selected", prefix: "", sources: [] }),
  team: teamInstructions,
};

function requestedSettings({ model, effort }: RequestedSettings) {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(model) ||
    containsCredential(model) ||
    (effort !== undefined && !["low", "medium", "high"].includes(effort))
  )
    return undefined;
  return { model, ...(effort === undefined ? {} : { effort }) };
}

export function prepareLocalContext(
  command: Command,
  sha256: Sha256,
):
  | PreparedContext
  | Extract<Instructions, { kind: "rejected" }>
  | Rejection<"invalid-settings" | "invalid-digest"> {
  const requested = requestedSettings(command.settings);
  if (!requested) return reject("invalid-settings");

  const { explicit, preference } = command;
  const mode = explicit ?? preference ?? "baseline";
  const selectionSource =
    explicit !== undefined
      ? "explicit"
      : preference !== undefined
        ? "preference"
        : "default";
  const instructions = strategies[mode](command);
  if (instructions.kind === "rejected") return instructions;

  const { prefix, sources } = instructions;
  const digest = sha256(prefix);
  if (!/^[a-f0-9]{64}$/.test(digest)) return reject("invalid-digest");

  return freeze({
    kind: "prepared" as const,
    preview: {
      version: 1 as const,
      mode,
      selectionSource,
      role: "planner" as const,
      sources,
      instructionBytes: new TextEncoder().encode(prefix).byteLength,
      projectionDigest: `sha256:${digest}`,
      requested,
      actualModel: null,
      actualEffort: null,
    },
    prefix,
  });
}

export function prepareLocalContextRequest(
  { preview, prefix }: PreparedContext,
  request: Request,
):
  | DeepReadonly<{
      kind: "ready";
      request: Request;
      requested: RequestedSettings;
      projectionDigest: string;
    }>
  | Rejection<"role-not-prepared" | "unsafe-request"> {
  if (request.role !== preview.role) return reject("role-not-prepared");

  const projected = {
    role: request.role,
    taskId: request.taskId,
    schema: request.schema,
    prompt: prefix + request.prompt,
  };
  if (containsCredential(projected)) return reject("unsafe-request");

  return freeze({
    kind: "ready" as const,
    request: structuredClone(projected),
    requested: preview.requested,
    projectionDigest: preview.projectionDigest,
  });
}
