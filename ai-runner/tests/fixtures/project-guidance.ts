import { readFileSync } from "node:fs";
import {
  guidanceDistributionFixture,
  sha256,
} from "./guidance-distribution.js";
import { exampleDraft as draft } from "./project-task.js";

export function previewInputs() {
  const { documents: distributionDocuments, models } =
    guidanceDistributionFixture();
  const documents = new Map(
    distributionDocuments.map((doc) => [doc.path, doc]),
  );
  const path = "rules/commits.md";
  const text = readFileSync(
    new URL("../../../rules/commits.md", import.meta.url),
    "utf8",
  );
  documents.set(path, {
    path,
    text,
    sections: [{ id: "atomic-commits", text: text.trimEnd() }],
  });
  const settings = "config/models.json";
  documents.set(settings, {
    path: settings,
    text: JSON.stringify(models),
    sections: [],
  });
  const command = {
    input: {
      plan: draft,
      subjects: ["code"],
      correction: "Restore regression coverage.",
    },
    project: { revision: "b".repeat(40), paths: [], read: () => undefined },
    distribution: {
      revision: "a".repeat(40),
      read: () => documents,
    },
    overrides: {},
    digest: sha256,
  };
  return { documents, command };
}
