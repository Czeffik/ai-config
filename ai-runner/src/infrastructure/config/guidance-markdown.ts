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
    inspectLine?.({ line, followsText, section: headings.at(-1)?.id });
    followsText = !heading && Boolean(line);
  }
  return {
    path,
    text,
    sections: headings.map(({ id, start }, index) => ({
      id,
      text: text.slice(start, headings[index + 1]?.start).trimEnd(),
    })),
  };
}
