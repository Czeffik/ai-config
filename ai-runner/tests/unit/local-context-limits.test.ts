import { expect, it } from "vitest";
import {
  prepareLocalContext,
  prepareLocalContextRequest,
  type LocalGuidanceDocument,
} from "../../src/domain/local-context.js";
import {
  fixtureHead,
  localContextFixture,
  localGuidance,
  sha256,
} from "../fixtures/local-context.js";

function commandWith(...documents: LocalGuidanceDocument[]) {
  const command = localContextFixture();
  return { ...command, project: { ...command.project, documents } };
}

function selected(...documents: LocalGuidanceDocument[]) {
  const result = prepareLocalContext(commandWith(...documents), sha256);
  expect(result.kind).toBe("prepared");
  if (result.kind !== "prepared") throw Error(result.reason);
  return result;
}

function linkRules(rules: readonly LocalGuidanceDocument[]) {
  return localGuidance(
    "AGENTS.md",
    "Root guidance.",
    rules.map(({ path }) => ({ kind: "required", target: path })),
  );
}

it("accepts exactly 16 KiB per guidance document measured in UTF-8", () => {
  // given: two copies of one Unicode source at and just past the byte boundary
  const text = "é".repeat(8192);
  const atLimit = localGuidance("AGENTS.md", text);
  const tooBig = localGuidance("AGENTS.md", text + "x");
  // when: both are preflighted
  const yes = prepareLocalContext(commandWith(atLimit), sha256);
  const no = prepareLocalContext(commandWith(tooBig), sha256);
  // then: Unicode code units cannot hide the extra byte
  expect(Buffer.byteLength(text)).toBe(16384);
  expect(yes.kind).toBe("prepared");
  expect(no).toEqual({ kind: "rejected", reason: "file-limit" });
});

it("counts the UTF-8 headings, project encoding and reserved template in the 64 KiB instruction limit", () => {
  // given: four bounded guidance files, with space to extend the last one
  const files = ["a", "b", "c"].map((id) =>
    localGuidance(`rules/${id}.md`, "é".repeat(7700)),
  );
  const tail = (text: string) => localGuidance("rules/tail.md", text);
  const root = linkRules([...files, tail("x")]);
  const before = selected(root, ...files, tail("x"));
  const longest = Math.max(
    ...Object.values(before.preview.roles).map(
      ({ instructionBytes }) => instructionBytes,
    ),
  );
  const padding = 65536 - longest;
  expect(padding).toBeGreaterThan(0);
  expect(padding).toBeLessThan(16384);
  const exact =
    "x" + "é".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
  // when: the same package and project facts use the last byte, an extra byte or a reserved template byte
  const atLimit = selected(root, ...files, tail(exact));
  const extra = prepareLocalContext(
    commandWith(root, ...files, tail(exact + "x")),
    sha256,
  );
  const longestRole = Object.entries(atLimit.preview.roles).find(
    ([, role]) => role.instructionBytes === 65536,
  );
  expect(longestRole).toBeDefined();
  const role = longestRole![0] as keyof typeof atLimit.preview.roles;
  const reserved = prepareLocalContext(
    {
      ...commandWith(root, ...files, tail(exact)),
      maxTemplateBytes: { [role]: 1 },
    },
    sha256,
  );
  const request = {
    role,
    taskId: "fixture",
    prompt: "Input data that is measured separately.",
    schema: {},
  };
  const facts = {
    attempt: 1,
    observedHead: fixtureHead,
    ...(["implementer", "codeReviewer", "corrector"].includes(role)
      ? { paths: ["src/Orders.java", "test/OrdersTest.java"] }
      : {}),
  };
  // then: preflight and actual request preparation enforce the same inclusive boundary
  expect(extra).toEqual({ kind: "rejected", reason: "instruction-limit" });
  expect(reserved).toEqual({ kind: "rejected", reason: "instruction-limit" });
  expect(
    prepareLocalContextRequest(atLimit, request, facts, sha256),
  ).toMatchObject({
    kind: "ready",
    instructionBytes: 65536,
    promptBytes: 65536 + Buffer.byteLength(request.prompt),
  });
  expect(
    prepareLocalContextRequest(
      atLimit,
      request,
      { ...facts, templateBytes: 1 },
      sha256,
    ),
  ).toEqual({ kind: "rejected", reason: "instruction-limit" });
});

it("counts exactly 32 distinct source files per role", () => {
  // given: enough distinct project rules to fill the most constrained role
  const before = selected();
  const mostFiles = Math.max(
    ...Object.values(before.preview.roles).map(
      ({ sources }) =>
        new Set(
          sources.map((source) =>
            source.root === "distribution"
              ? `distribution:${source.path}`
              : source.sourceId,
          ),
        ).size,
    ),
  );
  const docs = Array.from({ length: 32 - mostFiles }, (_, i) =>
    localGuidance(`rules/check${i}.md`, `Rule ${i}.`),
  );
  const added = docs.slice(1);
  // when: the root plus linked rules reach the cap, followed by one additional rule
  const atLimit = selected(linkRules(added), ...added);
  const over = prepareLocalContext(
    commandWith(linkRules(docs), ...docs),
    sha256,
  );
  // then: an excess in any role rejects the entire preflight
  expect(
    Math.max(
      ...Object.values(atLimit.preview.roles).map(
        ({ sources }) =>
          new Set(
            sources.map((source) =>
              source.root === "distribution"
                ? `distribution:${source.path}`
                : source.sourceId,
            ),
          ).size,
      ),
    ),
  ).toBe(32);
  expect(over).toEqual({ kind: "rejected", reason: "source-limit" });
});

it("preflights the largest possible projection when narrowing retains many sections of a whole file", () => {
  // given: one sibling requests a whole document and the root requests many sections of it
  const sections = Array.from(
    { length: 100 },
    (_, i) => `## Section ${i}\nContents.`,
  );
  const guide = localGuidance("rules/guide.md", sections.join("\n\n"));
  const broadRules = ["a", "b", "c"].map((id) =>
    localGuidance(`rules/${id}.md`, "é".repeat(7250)),
  );
  const root = localGuidance("AGENTS.md", "Root guidance.", [
    ...sections.map((_, i) => ({
      kind: "required" as const,
      target: `rules/guide.md#section-${i}`,
    })),
    ...broadRules.map(({ path }) => ({
      kind: "required" as const,
      target: path,
    })),
  ]);
  const test = localGuidance("test/AGENTS.md", "Testing guidance.", [
    { kind: "required", target: "../rules/guide.md" },
  ]);
  // when: preflight accepts the union and code review narrows to the source directory
  const result = selected(root, test, guide, ...broadRules);
  const ready = prepareLocalContextRequest(
    result,
    {
      role: "codeReviewer",
      taskId: "fixture",
      prompt: "Input data.",
      schema: {},
    },
    { observedHead: fixtureHead, attempt: 1, paths: ["src/Orders.java"] },
    sha256,
  );
  // then: narrowing cannot exhaust a budget that the accepted preflight covered
  expect(ready.kind).toBe("ready");
  if (ready.kind !== "ready") throw Error(ready.reason);
  expect(ready.instructionBytes).toBeLessThanOrEqual(
    result.preview.roles.codeReviewer.instructionBytes,
  );
  expect(ready.request.prompt.match(/## Section /g)).toHaveLength(100);
});
