import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { containsCredential } from "../../domain/contract-values.js";
import { prepareLocalContext } from "../../domain/local-context.js";
import { LocalContextRefusal } from "../../domain/local-context-facts.js";
import { CliError } from "../../interfaces/cli/cli.js";
import type { localContextOptions } from "../../interfaces/cli/local.js";
import { readLocalContextDistribution } from "./local-context-distribution.js";
import { localContextFile, localContextJson } from "./local-context-input.js";
import {
  localContextRepository,
  readLocalContextProject,
} from "./local-context-project.js";
import {
  localContextLimits,
  projectedLocalSettings,
  readLocalSettings,
} from "./local-settings.js";
import { hash, isInside } from "./repository.js";

const preferenceSchema = z.strictObject({
  version: z.literal(1),
  context: z.enum(["baseline", "team"]).optional(),
  selection: z.enum(["configured", "recommended"]).optional(),
  recommendationScope: z.string().min(1).optional(),
  expectedDigest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/u)
    .optional(),
});

function decodeContextPreferences(content: string) {
  const data = preferenceSchema.parse(localContextJson(content));
  if (
    containsCredential(data) ||
    (data.selection === "recommended") !==
      (data.recommendationScope !== undefined) ||
    (data.recommendationScope !== undefined &&
      (!data.recommendationScope.trim() ||
        Buffer.byteLength(data.recommendationScope) > 1024))
  )
    throw Error();
  return data;
}

function preferences(
  path: string | undefined,
  repository: string,
): Partial<z.infer<typeof preferenceSchema>> {
  if (path === undefined) return {};
  try {
    const configPath = resolve(path);
    if (
      isInside(configPath, repository) ||
      isInside(realpathSync(configPath), repository)
    )
      throw Error();
    const file = localContextFile(configPath, 4 * 1024, true);
    return decodeContextPreferences(file.content);
  } catch {
    throw new CliError(
      "preflight",
      "Invalid context config. Use a private version 1 JSON file outside the Java checkout.",
    );
  }
}

// Conservative UTF-8 upper bounds for the fixed workflow instructions in
// local.ts, including the longer nested planning policy and common suffix.
const maxTemplateBytes = {
  analyst: 512,
  planner: 3200,
  planReviewer: 1800,
  implementer: 1800,
  codeReviewer: 1600,
  corrector: 1800,
};

export function prepareLocalExperimentContext(
  options: ReturnType<typeof localContextOptions>,
) {
  const { repo, task, image, explicit, contextConfig, settings } = options;
  if (!/^sha256:[a-f0-9]{64}$/u.test(image))
    throw new CliError("preflight", "Use an approved local Java image ID.");
  if (containsCredential(task))
    throw new CliError(
      "preflight",
      "The task contains a recognizable credential (unsafe-context).",
    );
  const { overrides, limits, budget } = readLocalSettings(settings, "preview");
  const repository = localContextRepository(repo);
  if (isInside(realpathSync(homedir()), repository))
    throw new CliError(
      "git-state",
      "Keep the home directory outside the experiment checkout.",
    );
  const {
    context: preference,
    selection,
    recommendationScope,
    expectedDigest,
  } = preferences(contextConfig, repository);
  const team = (explicit ?? preference ?? "baseline") === "team";
  const distribution = readLocalContextDistribution(team, repository);
  try {
    const { project, scope, verifyInitial, verifyHead } =
      readLocalContextProject(repository, team);
    const prepared = prepareLocalContext(
      {
        ...(explicit ? { explicit } : {}),
        ...(preference ? { preference } : {}),
        ...(expectedDigest ? { expectedDigest } : {}),
        ...(selection ? { selection } : {}),
        ...(recommendationScope ? { recommendationScope } : {}),
        ...(distribution.distribution
          ? { distribution: distribution.distribution }
          : {}),
        models: distribution.models,
        overrides,
        project,
        task,
        image,
        limits: localContextLimits(scope, budget),
        maxTemplateBytes,
      },
      hash,
    );
    if (prepared.kind === "rejected") {
      const choices = prepared.availableSelections?.join(", ");
      throw new CliError(
        "preflight",
        `Local context refused (${prepared.reason}).${choices ? ` Available team selections ${choices}.` : ""}`,
      );
    }
    distribution.verify();
    verifyInitial();
    return {
      repository,
      prepared,
      verifyHead,
      verifyInitial,
      limits,
      budget,
      settings: projectedLocalSettings(prepared.preview),
    };
  } catch (error) {
    if (error instanceof LocalContextRefusal)
      throw new CliError(
        "preflight",
        `Local context refused (${error.outcome.reason}).`,
      );
    throw error;
  }
}
