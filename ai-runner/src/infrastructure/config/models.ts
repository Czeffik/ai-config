import { readFileSync } from "node:fs";
import { resolveTeam } from "../../domain/models/selection.js";
import { CliError } from "../../interfaces/cli/cli.js";

const clients = { openai: "codex", anthropic: "claude" } as const;

export function modelPreview(skill: string, provider: string) {
  if (provider !== "openai" && provider !== "anthropic")
    throw new CliError(
      "usage",
      "Choose openai or anthropic as the provider.",
      2,
    );
  const client = clients[provider];
  let config: unknown;
  try {
    config = JSON.parse(
      readFileSync(
        new URL("../../../../config/models.json", import.meta.url),
        "utf8",
      ),
    );
  } catch {
    throw new CliError(
      "unsupported",
      "The package-local shared model configuration could not be read.",
    );
  }
  const result = resolveTeam({ config, provider, client, skill });
  if (result.kind !== "resolved")
    throw new CliError(
      "usage",
      "Model selection failed. Check the skill name and shared settings.",
      2,
    );
  const roles = result.configured.map((role) => ({
    role: role.role,
    tier: role.tier,
    model: role.model,
    effort: role.effort,
    tier_source: role.tierSource,
    effort_source: role.effortSource,
    model_state: role.modelState,
    portable_effort: role.portableEffort,
    model_source:
      role.modelState === "model"
        ? `providers.${provider}.${role.tier}`
        : role.modelState === "session"
          ? "active session"
          : "coordinator",
  }));
  return {
    data: {
      skill,
      provider,
      client,
      mode: result.mode,
      status: result.status,
      roles,
    },
    text: [
      `Configured preview for ${skill} (${provider}, ${client})`,
      `Selection mode ${result.mode}`,
      ...roles.map(
        (role) =>
          `${role.role}  ${role.model ?? `${role.model_state} (unresolved)`}  ${role.effort ?? "client default"}\n  Tier source ${role.tier_source}\n  Model source ${role.model_source}\n  Effort source ${role.effort_source}`,
      ),
      "Live delivery requires an independently reviewed, owner-approved plan and a verified local runtime for OpenAI Codex.",
      "",
    ].join("\n"),
  };
}
