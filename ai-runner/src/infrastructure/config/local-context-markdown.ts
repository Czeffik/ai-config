import type {
  LocalGuidanceDirective,
  LocalGuidanceDocument,
} from "../../domain/local-context.js";

import { LocalContextRefusal } from "../../domain/local-context-facts.js";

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
  // Preserve the original offsets. A bare CR can conceal directives from an
  // LF-based scanner and is outside the supported project source format.
  if (project && /\r(?!\n)/u.test(text))
    throw new LocalContextRefusal("invalid-source");
  const headings: { id: string; start: number }[] = [];
  const directives: LocalGuidanceDirective[] = [];
  let fence: string | undefined;
  let followsText = false;
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/gu)) {
    const line = match[0].trimEnd();
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim())
        fence = undefined;
      continue;
    }
    if (marker && (!marker[1]!.startsWith("`") || !marker[2]!.includes("`"))) {
      fence = marker[1];
      followsText = false;
      continue;
    }
    if (project && followsText && /^ {0,3}(?:=+|-+)$/u.test(line))
      throw new LocalContextRefusal("invalid-source");
    if (/^(?: {4}| {0,3}\t)/u.test(line)) continue;
    const heading = /^ {0,3}#{1,6}(?:[ \t]+(.*)|$)/u.exec(line);
    if (heading) {
      const id = (heading[1] ?? "")
        .replace(/(?:^|[ \t]+)#+$/u, "")
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/gu, "")
        .trim()
        .replaceAll(" ", "-");
      headings.push({ id, start: match.index });
    }
    followsText = !heading && Boolean(line);
    if (project) {
      const directive = projectDirective(line.trim());
      const section = headings.at(-1)?.id;
      if (directive)
        directives.push({ ...directive, ...(section ? { section } : {}) });
    }
  }
  return {
    path,
    text,
    sections: headings.map(({ id, start }, index) => ({
      id,
      text: text.slice(start, headings[index + 1]?.start).trimEnd(),
    })),
    ...(project ? { directives } : {}),
  };
}
