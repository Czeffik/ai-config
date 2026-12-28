import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { containsCredential } from "../../domain/contract-values.js";
import {
  localContextVersions,
  localDistributionSources,
  localGuidanceLimits,
  type LocalGuidanceDocument,
} from "../../domain/local-context.js";
import { CliError } from "../../interfaces/cli/cli.js";
import {
  localContextFile,
  LocalContextFileLimit,
  localContextJson,
} from "./local-context-input.js";
import { localContextMarkdown } from "./local-context-markdown.js";
import { isInside } from "./repository.js";

const distributionRoot = new URL("../../../../", import.meta.url);
const modelsPath = "config/models.json";

function quoted(line: string, key: string) {
  const value = line.match(/^([a-z_]+) = ("[^"\\\r\n]+")$/u);
  if (value?.[1] !== key) throw Error();
  return JSON.parse(value[2]!) as string;
}

// Closed subset for the three checked-in role definitions and profiles. The
// source-map content pin independently checks the accepted distribution bytes.
function roleInstructions(path: string, source: string) {
  const [name, description, opener, ...rest] = source.trimEnd().split("\n");
  if (
    !name ||
    quoted(name, "name") !== path.split("/").at(-1)?.slice(0, -5) ||
    !description ||
    !quoted(description, "description") ||
    opener !== 'developer_instructions = """' ||
    rest.pop() !== '"""' ||
    rest.some((line) => line.includes('"""'))
  )
    throw Error();
  return rest.join("\n").trimEnd();
}

function checkProfile(source: string) {
  const [sandbox, approval, search, ...rest] = source.trimEnd().split("\n");
  if (
    !sandbox ||
    !["read-only", "workspace-write"].includes(
      quoted(sandbox, "sandbox_mode"),
    ) ||
    !approval ||
    quoted(approval, "approval_policy") !== "on-request" ||
    (search && !["cached", "live"].includes(quoted(search, "web_search"))) ||
    rest.length
  )
    throw Error();
}

function checkSkillMetadata(source: string) {
  const lines = source.trimEnd().split("\n");
  if (
    lines.length !== 5 ||
    lines[0] !== "interface:" ||
    !/^  display_name: "[^"\\]+"$/u.test(lines[1]!) ||
    !/^  short_description: "[^"\\]+"$/u.test(lines[2]!) ||
    lines[3] !== "policy:" ||
    !/^  allow_implicit_invocation: (?:true|false)$/u.test(lines[4]!)
  )
    throw Error();
}

function checkSkillFrontmatter(path: string, source: string) {
  const [, name, description, ...rest] = source.split("\n", 6);
  if (
    !source.startsWith("---\n") ||
    name !== `name: ${path.split("/")[1]}` ||
    !description?.startsWith("description: ") ||
    (name === "name: deliver-task"
      ? rest[0] !== "disable-model-invocation: true" || rest[1] !== "---"
      : rest[0] !== "---")
  )
    throw Error();
}

function decodeSource(path: string, source: string): LocalGuidanceDocument {
  if (path.startsWith("clients/codex/agents/"))
    return {
      path,
      text: source,
      sections: [
        { id: "developer_instructions", text: roleInstructions(path, source) },
      ],
    };
  if (path.endsWith(".toml")) checkProfile(source);
  if (path.endsWith(".yaml")) checkSkillMetadata(source);
  if (path.endsWith("/SKILL.md")) checkSkillFrontmatter(path, source);
  if (path.endsWith(".json")) localContextJson(source);
  return path.endsWith(".md")
    ? localContextMarkdown(path, source)
    : { path, text: source, sections: [] };
}

function readDistributionFile(root: string, path: string, limit: number) {
  try {
    return localContextFile(join(root, path), limit);
  } catch (error) {
    const reason =
      error instanceof LocalContextFileLimit
        ? "file-limit"
        : error instanceof Error && "code" in error && error.code === "ENOENT"
          ? "missing-source"
          : "invalid-source";
    throw new CliError(
      "preflight",
      `Local distribution refused (${reason}) for ${path}.`,
    );
  }
}

function decodeModels(source: string) {
  try {
    const models = localContextJson(source);
    if (
      !models ||
      typeof models !== "object" ||
      Array.isArray(models) ||
      containsCredential(models)
    )
      throw Error();
    return models as Readonly<Record<string, unknown>>;
  } catch {
    throw new CliError(
      "preflight",
      "Local model configuration failed (invalid-settings).",
    );
  }
}

export function readLocalContextDistribution(
  team: boolean,
  repository: string,
) {
  const root = realpathSync(fileURLToPath(distributionRoot));
  if (isInside(root, repository) || isInside(repository, root))
    throw new CliError(
      "preflight",
      "Use separate physical roots for the Java checkout and launcher distribution.",
    );
  const anchor = lstatSync(root);
  const config = readDistributionFile(root, modelsPath, 32 * 1024);
  const models = decodeModels(config.content);
  const files = team
    ? localDistributionSources.map((path) => {
        const file = readDistributionFile(
          root,
          path,
          localGuidanceLimits.fileBytes,
        );
        if (containsCredential(file.content))
          throw new CliError(
            "preflight",
            `Local distribution refused (unsafe-source) for ${path}.`,
          );
        try {
          return { file, document: decodeSource(path, file.content) };
        } catch {
          throw new CliError(
            "preflight",
            `Local distribution refused (unsupported-source-format) for ${path}.`,
          );
        }
      })
    : [];
  const verify = () => {
    try {
      const current = lstatSync(root);
      if (
        current.dev !== anchor.dev ||
        current.ino !== anchor.ino ||
        !current.isDirectory()
      )
        throw Error();
      config.verify();
      for (const { file } of files) file.verify();
    } catch {
      throw new CliError(
        "preflight",
        "Local distribution changed during inspection.",
      );
    }
  };
  return {
    models,
    distribution: team
      ? {
          version: localContextVersions.sourceMap,
          documents: files.map(({ document }) => document),
        }
      : undefined,
    verify,
  };
}
