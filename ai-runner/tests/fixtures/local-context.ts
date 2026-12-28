import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type {
  LocalContextCommand,
  LocalGuidanceDocument,
} from "../../src/domain/local-context.js";
import paths from "./local-context-distribution.json" with { type: "json" };
import models from "./local-context-models.json" with { type: "json" };
import acceptance from "./local-context-acceptance.json" with { type: "json" };

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

// Fixture-side format only. Expected coverage comes from the independently
// frozen acceptance matrix. Project test cases supply already-decoded links.
function markdownSections(text: string) {
  const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)];
  return headings.map((heading, index) => ({
    id: heading[1]!
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, "")
      .replaceAll(" ", "-"),
    text: text.slice(heading.index, headings[index + 1]?.index).trimEnd(),
  }));
}

const distributionDocuments: LocalGuidanceDocument[] = paths.map((path) => {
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

const walletPaths = acceptance.fixtures.wallet.fullScopePaths;

export const modelFixture = models;
export const walletScope = walletPaths;
export const fixtureHead = acceptance.base;

export function localContextFixture(
  layout: "orders" | "wallet" = "orders",
): LocalContextCommand {
  const wallet = layout === "wallet";
  return {
    explicit: "team",
    distribution: {
      version: 1,
      documents: structuredClone(distributionDocuments),
    },
    models: structuredClone(models),
    project: {
      head: fixtureHead,
      paths: wallet
        ? [
            ...walletPaths,
            "src/main/java/desk/domain/WalletService.java",
            "src/test/java/PublicChecks.java",
          ]
        : ["src/Orders.java", "test/OrdersTest.java"],
      documents: [],
      obligations: wallet
        ? [
            { path: walletPaths[0]!, kind: "entry-point-or-adapter" },
            { path: walletPaths[1]!, kind: "entry-point-or-adapter" },
            { path: walletPaths[1]!, kind: "complete-flow" },
            { path: walletPaths[1]!, kind: "durability" },
          ]
        : [],
      ...(wallet
        ? {
            taskRequirements: {
              retainPreviousFileOnWriteFailure: true,
              commits: true,
            },
          }
        : {}),
    },
    task: wallet ? "Charge and refund purchases." : "Find an order by number.",
    image: "local/java-check:fixture",
    limits: { sessions: 24, seconds: 240 },
  };
}

export function localGuidance(
  path: string,
  text: string,
  directives: LocalGuidanceDocument["directives"] = [],
): LocalGuidanceDocument {
  return { path, text, sections: markdownSections(text), directives };
}
