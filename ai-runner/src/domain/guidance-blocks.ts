import { GuidanceError } from "./project-guidance-map.js";

// Keep the original offsets. The legacy heading reader only recognizes
// top-level fences. Marker examples can also occur in quotes and lists.
export function* markdownLines(text: string, nested = false) {
  let fence: { delimiter: string; quoted: boolean; indent: number } | undefined;
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/gu)) {
    const line = match[0].trimEnd();
    const quote = nested && /^(?: {0,3}>[ \t]?)+/.exec(line);
    const container = quote ? line.slice(quote[0].length) : line;
    // Leaving the list or quote ends an unclosed fence in that container.
    if (
      fence &&
      ((fence.quoted && !quote) ||
        (container && !container.startsWith(" ".repeat(fence.indent))))
    )
      fence = undefined;
    const list =
      nested && !fence && /^(?: {0,3}(?:[-+*]|\d+[.)])[ \t])+/.exec(container);
    const indent = list ? list[0].length : (fence?.indent ?? 0);
    const content = container.slice(indent);
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(content);
    if (fence) {
      if (
        marker &&
        marker[1]!.startsWith(fence.delimiter) &&
        !marker[2]!.trim()
      )
        fence = undefined;
      continue;
    }
    if (marker && (!marker[1]!.startsWith("`") || !marker[2]!.includes("`")))
      fence = { delimiter: marker[1]!, quoted: Boolean(quote), indent };
    const code = fence || /^(?: {4}| {0,3}\t)/u.test(content);
    yield { line: code ? undefined : line, offset: match.index };
  }
}

function* paragraphs(text: string) {
  let start: number | undefined;
  for (const { line, offset } of markdownLines(text, true)) {
    const heading = line && /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
    if (
      start !== undefined &&
      (!line || heading || /^ {0,3}(?:[-+*]|\d+[.)])\s/.test(line))
    ) {
      yield { start, text: text.slice(start, offset) };
      start = undefined;
    }
    if (heading) yield { start: offset, text: line };
    else if (line) start ??= offset;
  }
}

function escaped(text: string, offset: number) {
  let index = offset;
  while (text[index - 1] === "\\") index--;
  return (offset - index) % 2 === 1;
}

function* markers(text: string) {
  for (const paragraph of paragraphs(text)) {
    if (!paragraph.text.includes("<!-- runner:")) continue;
    // A code span ends at a run of exactly the same length. Unmatched
    // backticks are literal and cannot hide a required boundary.
    const last = new Map<number, number>();
    for (const run of paragraph.text.matchAll(/`+/g))
      last.set(run[0].length, run.index);
    let ticks = 0;
    for (const token of paragraph.text.matchAll(
      /`+|<!-- runner:(start|end) ([a-z0-9][a-z0-9_-]{0,127}) -->/g,
    )) {
      if (!ticks && escaped(paragraph.text, token.index)) continue;
      if (token[0].startsWith("`")) {
        const length = token[0].length;
        if (ticks === length) ticks = 0;
        else if (!ticks && last.get(length)! > token.index) ticks = length;
      } else if (!ticks) {
        const offset = paragraph.start + token.index;
        yield {
          id: token[2]!,
          kind: token[1]!,
          offset,
          after: offset + token[0].length,
        };
      }
    }
  }
}

export function guidanceBlock(text: string, id: string, source: string) {
  const boundaries = [...markers(text)];
  const matching = boundaries.filter((marker) => marker.id === id);
  if (!matching.length) throw new GuidanceError("missing-block", source);
  if (matching.length > 2) throw new GuidanceError("duplicate-block", source);
  const [start, end] = matching;
  const index = boundaries.indexOf(start!);
  if (
    start?.kind !== "start" ||
    end?.kind !== "end" ||
    boundaries[index + 1] !== end
  )
    throw new GuidanceError("unpaired-block", source);

  // Reject enclosing pairs as well as boundaries inside this block. An
  // unrelated orphan in an inactive excerpt cannot supply either boundary.
  const open = new Set<string>();
  for (const boundary of boundaries) {
    if (boundary.offset < start.offset) {
      if (boundary.kind === "start") open.add(boundary.id);
      else open.delete(boundary.id);
    } else if (
      boundary.offset > end.offset &&
      boundary.kind === "end" &&
      open.has(boundary.id)
    ) {
      throw new GuidanceError("unpaired-block", source);
    }
  }

  // Exclude the delimiter lines and the continuation indent of a list marker.
  // Inline boundaries leave the adjoining bytes untouched.
  const list =
    text.slice(text.lastIndexOf("\n", start.offset - 1) + 1, start.offset) ===
    "- ";
  const body = text
    .slice(start.after, end.offset)
    .replace(list ? /^[ \t]*\r?\n  / : /^[ \t]*\r?\n/, "")
    .replace(/\r?\n[ \t]*$/, "");
  if (!body.trim()) throw new GuidanceError("empty-block", source);
  return body;
}
