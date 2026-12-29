import { posix } from "node:path";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import { requireGit } from "../git/files.js";
import {
  type ObjectReader,
  boundedBlob,
  treeEntries,
  treeOf,
} from "../git/objects.js";
import { text } from "../git/repository.js";

const guidanceBytes = 64 * 1024;
const guidanceFileBytes = 16 * 1024;
const guidanceFileCount = 32;
const projectRule =
  /^rules\/(?:[A-Za-z0-9][A-Za-z0-9_-]*\/)*[A-Za-z0-9][A-Za-z0-9_-]*\.md$/u;

function directoryInScope(directory: string, scope: readonly string[]) {
  return scope.some((pattern) => {
    const segments = pattern.split("/");
    return (
      pathsWithinScope([pattern], [`${directory}/AGENTS.md`]) ||
      segments
        .slice(0, -1)
        .some((_, index) =>
          pathsWithinScope(
            [segments.slice(0, index + 1).join("/")],
            [directory],
          ),
        )
    );
  });
}

function linkedPaths(path: string, content: string) {
  return [...content.matchAll(/\]\(([A-Za-z0-9._/-]+)(?:#[^\s)]*)?\)/gu)]
    .map(([, link]) => link!)
    .filter((link) => !link.startsWith("/"))
    .map((link) => posix.join(posix.dirname(path), link));
}

function linkedRules(path: string, content: string) {
  return linkedPaths(path, content).filter(
    (rule) => projectRule.test(rule) && !rule.endsWith("/AGENTS.md"),
  );
}

function requiredLinks(path: string, content: string, local = false) {
  const rules: string[] = [];
  let fence: string | undefined;
  for (const line of content.split(/\r?\n/u)) {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (
      marker &&
      (!fence || (marker[1]!.startsWith(fence) && !marker[2]!.trim()))
    ) {
      fence = fence ? undefined : marker[1];
      continue;
    }
    if (fence) continue;
    const bullet = /^\s*[-*+]\s+(.+)$/u.exec(line)?.[1];
    const map = bullet && /^.+?\s+→\s+(.+)$/u.exec(bullet);
    if (map && !local) {
      rules.push(...linkedRules(path, map[1]!));
      continue;
    }
    for (const statement of (bullet ?? line).trim().split(/(?<=[.!?;])\s+/u)) {
      if (local) {
        const direct =
          /\b(?:read|follow|apply) (?:the )?(?:applicable )?(?=\[)/iu.exec(
            statement,
          );
        if (direct)
          rules.push(...linkedPaths(path, statement.slice(direct.index)));
        continue;
      }
      const directive =
        /(?:^|,\s+|\bmust\s+)(?:read|follow|apply|use|check)(?:\s+the)?\s+(?=\[)/iu.exec(
          statement,
        );
      if (directive) {
        rules.push(
          ...linkedRules(
            path,
            statement.slice(directive.index + directive[0].length),
          ),
        );
      }
    }
  }
  return rules;
}

/** Approved Git objects are independent of the mutable checkout and model-produced candidate. */
export function assembleRoleGuidance(
  session: ObjectReader,
  approvedHead: string,
  scope: readonly string[],
  instruction: string,
) {
  const files = treeEntries(session, treeOf(session, approvedHead));
  return scopedGuidance(session, approvedHead, scope, instruction, files);
}

type Inventory = ReturnType<typeof treeEntries>;
export function scopedGuidance(
  session: ObjectReader,
  approvedHead: string,
  scope: readonly string[],
  instruction: string,
  files: Inventory,
  view?: Inventory,
) {
  const guides = [...files.keys()]
    .filter(
      (path) =>
        path === "AGENTS.md" ||
        (path.endsWith("/AGENTS.md") &&
          directoryInScope(posix.dirname(path), scope)),
    )
    .sort((a, b) => a.split("/").length - b.split("/").length);
  if (!guides.length) return instruction;
  const sections = [
    instruction,
    `Project guidance at approved Git HEAD ${approvedHead}.`,
  ];
  let bytes = Buffer.byteLength(sections.join("\n\n"));
  const included = new Set<string>();
  const rules = new Set<string>();
  const append = (path: string) => {
    const entry = files.get(path);
    requireGit(
      entry,
      "Linked project guidance is unavailable at the approved HEAD",
    );
    requireGit(
      included.size < guidanceFileCount,
      "Role guidance exceeds its file limit",
    );
    const title = `## ${path}\n\n`;
    const limit = Math.min(
      guidanceFileBytes,
      guidanceBytes - bytes - Buffer.byteLength(title) - 2,
    );
    const content = text(boundedBlob(session, entry, limit));
    sections.push(title + content);
    bytes += Buffer.byteLength(title + content) + 2;
    included.add(path);
    return content;
  };
  for (const path of guides) {
    const content = append(path);
    for (const rule of linkedRules(path, content)) rules.add(rule);
    if (!view) continue;
    for (const name of requiredLinks(path, content, true)) {
      if (!name.endsWith(".md")) continue;
      const pinned = files.get(name);
      requireGit(
        pinned,
        "Linked project guidance is missing at the approved HEAD.",
      );
      // Changed guides are candidate evidence. Supply their original instructions
      // directly rather than asking the role to rely on the staged copy.
      if (pinned.id !== view.get(name)?.id) rules.add(name);
    }
  }
  const appendRule = (path: string) => {
    if (included.has(path)) return;
    for (const rule of requiredLinks(path, append(path))) appendRule(rule);
  };
  for (const rule of rules) appendRule(rule);
  return sections.join("\n\n");
}
