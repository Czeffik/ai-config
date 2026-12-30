import type {
  LocalGuidanceDirective,
  LocalGuidanceDocument,
} from "../../domain/local-context.js";

import { LocalContextRefusal } from "../../domain/local-context-facts.js";
import { guidanceMarkdown } from "./guidance-markdown.js";

function targetLink(value: string) {
  const link = /^\[[^[\]\r\n]+\]\(([^ )\t\r\n]+)\)(?:[.!?])?$/u.exec(value);
  return link?.[1];
}

function projectDirective(line: string): LocalGuidanceDirective | undefined {
  const bullet = /^(?:[-*+]|\d{1,9}[.)])[ \t]+(.+)$/u.exec(line)?.[1];
  const statement = bullet ?? line;
  const map = bullet && /^(.+?)\s+→\s*(.*)$/u.exec(bullet);
  if (map) {
    const target = targetLink(map[2]!);
    if (!target) return { kind: "unsupported" };
    return {
      kind: "conditional",
      condition: map[1]!.trim().toLowerCase(),
      target,
    };
  }
  const requirement = /^Requires:\s*(.*)$/iu.exec(statement);
  if (requirement) {
    const capability = requirement[1]!.trim();
    if (!/^[a-z][a-z0-9-]*$/u.test(capability)) return { kind: "unsupported" };
    return { kind: "requires", capability };
  }
  const directive =
    /^(must\s+)?(?:read|follow|apply|use|check)\b\s*(?:the\s+)?(.*)$/iu.exec(
      statement,
    );
  if (!directive) return undefined;
  const rest = directive[2]!;
  const target = targetLink(rest);
  if (target) return { kind: "required", target };
  if (directive[1] || rest.startsWith("[")) return { kind: "unsupported" };
  return undefined;
}

export function localContextMarkdown(
  path: string,
  text: string,
  project = false,
): LocalGuidanceDocument {
  if (!project) return guidanceMarkdown(path, text);
  // A bare CR can conceal directives from the LF-based scanner.
  if (/\r(?!\n)/u.test(text)) throw new LocalContextRefusal("invalid-source");
  const directives: LocalGuidanceDirective[] = [];
  const document = guidanceMarkdown(
    path,
    text,
    ({ line, followsText, section }) => {
      if (followsText && /^ {0,3}(?:=+|-+)$/u.test(line))
        throw new LocalContextRefusal("invalid-source");
      const directive = projectDirective(line.trim());
      if (directive)
        directives.push({ ...directive, ...(section ? { section } : {}) });
    },
  );
  return { ...document, directives };
}
