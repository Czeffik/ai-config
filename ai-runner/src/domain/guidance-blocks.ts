import {
  GuidanceError,
  blockImports,
  type GuidanceImport,
  projectDirectives,
  relativeLink,
} from "./project-guidance-map.js";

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

type Marker = { id: string; kind: string; offset: number; after: number };

function* markers(text: string): Generator<Marker> {
  if (!text.includes("<!-- runner:")) return;
  for (const paragraph of paragraphs(text)) {
    if (!paragraph.text.includes("<!-- runner:")) continue;
    // A code span ends at a run of exactly the same length. Unmatched
    // backticks are literal and cannot hide a required boundary.
    const last = new Map<number, number>();
    for (const run of paragraph.text.matchAll(/`+/g))
      last.set(run[0].length, run.index);
    let ticks = 0;
    for (const token of paragraph.text.matchAll(
      /`+|<!-- runner:(start|end) ([a-z0-9][a-z0-9_-]{0,127}) -->|<!-- runner:require\b[^\r\n>]*(?:>|$)/gm,
    )) {
      if (!ticks && escaped(paragraph.text, token.index)) continue;
      if (token[0].startsWith("`")) {
        const length = token[0].length;
        if (ticks === length) ticks = 0;
        else if (!ticks && last.get(length)! > token.index) ticks = length;
      } else if (!ticks) {
        const offset = paragraph.start + token.index;
        yield {
          id: token[2] ?? "",
          kind: token[1] ?? "require",
          offset,
          after: offset + token[0].length,
        };
      }
    }
  }
}

type Region = {
  first: Marker;
  last: Marker;
  count: number;
  requirements: Marker[];
  overlaps: boolean;
  detached?: boolean;
};

// Index the complete pinned file. A heading may start or end inside a block
// whose import declarations follow a different heading.
function indexRegions(text: string) {
  const regions = new Map<string, Region>();
  const orphans: Marker[] = [];
  let previous: Marker | undefined;
  let closed: Region | undefined;
  for (const marker of markers(text)) {
    if (marker.kind === "require") {
      if (
        closed &&
        previous &&
        /^[ \t]*\r?\n$/.test(text.slice(previous.after, marker.offset))
      )
        closed.requirements.push(marker);
      else {
        if (closed) closed.detached = true;
        orphans.push(marker);
      }
    } else {
      let region = regions.get(marker.id);
      if (!region) {
        region = {
          first: marker,
          last: marker,
          count: 0,
          requirements: [],
          overlaps: false,
        };
        regions.set(marker.id, region);
      }
      region.count++;
      region.last = marker;
      if (region.count === 2 && previous !== region.first)
        region.overlaps = true;
      closed = marker.kind === "end" ? region : undefined;
    }
    previous = marker;
  }
  let through = 0;
  for (const region of regions.values()) {
    if (region.first.offset < through) region.overlaps = true;
    through = Math.max(through, region.last.offset);
  }
  return { regions, orphans };
}

function requiredLink(path: string, comment: string): GuidanceImport {
  const match = /^<!-- runner:require (\S+)(?: if ([a-z0-9 -]+))? -->$/.exec(
    comment,
  );
  if (!match) throw new GuidanceError("invalid-link", path);
  const source = relativeLink(path, match[1]!);
  const condition = match[2];
  return condition ? { source, condition } : { source };
}

function readBlock(
  path: string,
  text: string,
  region: Region,
  policy: "none" | "declared",
  source: string,
) {
  const { first: start, last: end, requirements } = region;
  if (region.count > 2) throw new GuidanceError("duplicate-block", source);
  if (
    start.kind !== "start" ||
    end.kind !== "end" ||
    region.overlaps ||
    region.detached
  )
    throw new GuidanceError("unpaired-block", source);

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
  if (policy === "declared" && !requirements.length)
    throw new GuidanceError("missing-imports", source);
  if (policy === "none" && requirements.length)
    throw new GuidanceError("unexpected-imports", source);
  const imports = requirements.map(({ offset, after }) =>
    requiredLink(path, text.slice(offset, after)),
  );
  return { text: body, imports };
}

export function guidanceReader(path: string, file: string, launcher = false) {
  const { regions, orphans } = indexRegions(file);
  const policy = (id: string) =>
    launcher ? blockImports(path + "#" + id) : undefined;

  function block(id: string) {
    const source = "distribution:" + path + "#" + id;
    const region = regions.get(id);
    if (!region) throw new GuidanceError("missing-block", source);
    return readBlock(path, file, region, policy(id)!, source);
  }

  // Keep the legacy reader's line and section context outside declared
  // regions, inserting each block's explicit links at its original position.
  function* lines(start: number, end: number) {
    for (const orphan of orphans)
      if (orphan.offset >= start && orphan.offset < end)
        throw new GuidanceError("unpaired-block", path);
    let cursor = start;
    for (const region of regions.values()) {
      // The next heading's opening comment can end the preceding section.
      if (
        region.first.offset >= end ||
        (region.first.kind === "start" && region.first.after === end)
      )
        break;
      if (region.last.after <= start) continue;
      const id = region.first.id;
      const imports =
        policy(id) ?? (region.requirements.length ? "declared" : undefined);
      if (!imports) continue;
      const source = (launcher ? "distribution:" : "") + path + "#" + id;
      const selected = readBlock(path, file, region, imports, source);
      if (region.first.offset > cursor)
        yield* file.slice(cursor, region.first.offset).split(/\r?\n/);
      yield* selected.imports;
      // A section can continue beyond the marked prose. Keep its heading
      // for subsequent legacy links without parsing any commands in it.
      // Include the delimiters so inline text cannot become a heading.
      const marked = file.slice(region.first.offset, region.last.after);
      for (const { line } of markdownLines(marked))
        if (line?.startsWith("## ")) yield { heading: line };
      cursor = region.requirements.at(-1)?.after ?? region.last.after;
    }
    if (cursor < end) yield* file.slice(cursor, end).split(/\r?\n/);
  }

  function imports(
    text: string,
    start: number,
    active: (condition: string) => boolean,
  ) {
    const input =
      regions.size || orphans.length ? lines(start, start + text.length) : text;
    return projectDirectives(path, input, active);
  }
  return { block, imports };
}
