import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import paths from "./local-context-distribution.json" with { type: "json" };
import models from "./local-context-models.json" with { type: "json" };

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

// Decode fixture text independently of the production guidance readers.
export function markdownSections(text: string) {
  const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)];
  return headings.map((heading, index) => ({
    id: heading[1]!
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, "")
      .replaceAll(" ", "-"),
    text: text.slice(heading.index, headings[index + 1]?.index).trimEnd(),
  }));
}

const distributionDocuments = paths.map((path) => {
  const text = readFileSync(
    new URL(`../../../${path}`, import.meta.url),
    "utf8",
  );
  const agent = path.startsWith("clients/codex/agents/");
  const instructions = agent
    ? text
        .split('developer_instructions = """\n')[1]!
        .split('"""')[0]!
        .trimEnd()
    : "";
  return {
    path,
    text,
    sections: agent
      ? [{ id: "developer_instructions", text: instructions }]
      : path.endsWith(".md")
        ? markdownSections(text)
        : [],
  };
});

export { models as modelFixture };

export function guidanceDistributionFixture() {
  return {
    documents: structuredClone(distributionDocuments),
    models: structuredClone(models),
  };
}
