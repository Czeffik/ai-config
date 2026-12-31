import { markdownLines } from "../../domain/guidance-blocks.js";

type ScannedLine = {
  line: string;
  followsText: boolean;
  section: string | undefined;
};

// Keep offsets in the original source. Only inspect lines outside fenced and
// indented code so a caller can apply its own rules to those lines.
export function guidanceMarkdown(
  path: string,
  text: string,
  inspectLine?: (active: ScannedLine) => void,
) {
  const headings: { id: string; start: number }[] = [];
  let followsText = false;
  for (const { line, offset } of markdownLines(text)) {
    if (line === undefined) {
      followsText = false;
      continue;
    }
    const heading = /^ {0,3}#{1,6}(?:[ \t]+(.*)|$)/u.exec(line);
    if (heading) {
      const id = (heading[1] ?? "")
        .replace(/(?:^|[ \t]+)#+$/u, "")
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/gu, "")
        .trim()
        .replaceAll(" ", "-");
      headings.push({ id, start: offset });
    }
    inspectLine?.({ line, followsText, section: headings.at(-1)?.id });
    followsText = !heading && Boolean(line);
  }
  return {
    path,
    text,
    sections: headings.map(({ id, start }, index) => ({
      id,
      start,
      text: text.slice(start, headings[index + 1]?.start).trimEnd(),
    })),
  };
}
