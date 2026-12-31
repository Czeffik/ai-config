import { roleTemplate } from "./project-role-text.js";
import { freeze } from "./contract-values.js";
import { guidanceLimits, utf8Bytes } from "./guidance-limits.js";
import {
  resolveGuidance,
  type GuidanceCommand,
} from "./project-guidance-resolver.js";

// Render references from the approved excerpts themselves. A candidate may have
// changed or removed the corresponding path in the role's repository view.
export function taskInstructions(
  command: GuidanceCommand,
  roleInstruction = roleTemplate(
    command.phase,
    command.draft,
    command.completePlan,
  ),
) {
  const resolved = resolveGuidance(command);
  if (resolved.kind === "rejected") return resolved;
  const { sources, projection } = resolved;
  const {
    instruction,
    selected,
    bytes: projectedBytes,
    ...metadata
  } = projection;
  function sections(delivery: "inline" | "reference") {
    return selected
      .filter((s) => s.delivery === delivery)
      .map(
        ({ source }) =>
          "## " +
          source.replace(/^project:/, "") +
          "\n\n" +
          sources[source]!.text,
      );
  }
  const references = sections("reference");
  const content = [
    instruction,
    ...sections("inline"),
    ...(references.length
      ? ["# Required references from the pinned revisions", ...references]
      : []),
  ].join("\n\n");
  const bytes = utf8Bytes(content);
  const instructionBytes =
    bytes + (roleInstruction ? utf8Bytes(roleInstruction + "\n\n") : 0);
  if (instructionBytes > guidanceLimits.instructionBytes)
    return freeze({
      kind: "rejected" as const,
      reason: "instruction-limit",
      source: command.phase,
    });
  const evidence = {
    ...metadata,
    ...(command.completePlan ? { completePlan: true } : {}),
    scope: command.scope,
    projectedBytes,
    instructionBytes,
    bytes,
    selected: selected.map((entry) => {
      const { revision, digest, excerptDigest } = sources[entry.source]!;
      return { ...entry, revision, digest, excerptDigest };
    }),
    templateDigest: "sha256:" + command.digest(roleInstruction),
    deliveredDigest: "sha256:" + command.digest(content),
    observedSettings: null,
    observedUse: null,
  };
  return freeze({
    kind: "prepared" as const,
    template: roleInstruction,
    content,
    evidence,
    projection,
    sources,
  });
}
export type TaskInstructions = Extract<
  ReturnType<typeof taskInstructions>,
  { kind: "prepared" }
>;
export type GuidanceEvidence = TaskInstructions["evidence"];
