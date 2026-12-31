import { expect, it } from "vitest";
import { resolveGuidance } from "../../src/domain/project-guidance.js";
import { markdownSections } from "../fixtures/guidance-distribution.js";
import { previewInputs } from "../fixtures/project-guidance.js";

const path = "skills/implement-change/references/implement-one-assignment.md";
const source = "distribution:" + path + "#implement-one-assignment";
const start = "<!-- runner:start implement-one-assignment -->";
const end = "<!-- runner:end implement-one-assignment -->";

function assignment(text: string) {
  const { command, documents } = previewInputs();
  documents.set(path, { path, text, sections: markdownSections(text) });
  return { ...command, phase: "implementing" as const, scope: [] };
}

it("reads exact assignment bytes independently of headings, repeated prose and code examples", () => {
  // given: renamed heading, CRLF, inline examples, different fence lengths and indented code
  const body = "  Keep scope.  \r\n\r\nPreserve the café case.  ";
  const example = start + "Ignore this example." + end;
  const text = [
    "# New heading",
    "`" + example + "`",
    "``example ` " + example + "``",
    "    " + example,
    "\t" + example,
    "````markdown",
    "```",
    example,
    "````",
    "~~~",
    example,
    "~~~",
    "> ~~~md",
    "> " + example,
    "> ~~~",
    "- ~~~markdown",
    "  " + example,
    "  ~~~",
    "# Literal `",
    "- ~~~markdown",
    "  " + example,
    "",
    start + "  ",
    body,
    "  " + end,
    "# Literal `",
    body,
  ].join("\r\n");
  // when: preparing the writer
  const command = assignment(text);
  const result = resolveGuidance(command);
  // then: only the marked occurrence is selected, preserving inner whitespace
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources[source]).toMatchObject({
    text: body,
    digest: "sha256:" + command.digest(text),
    excerptDigest: "sha256:" + command.digest(body),
  });
});

it.each([
  [
    "missing-block",
    "Inspect the target code. Never weaken a scenario to make it pass.",
  ],
  ["missing-block", "`" + start + "` and `" + end + "`"],
  ["missing-block", "~~~\n" + start + "Example" + end + "\n~~~"],
  ["missing-block", "    " + start + "Example" + end],
  ["missing-block", "\\" + start + "\nExample\n\\" + end],
  ["missing-block", "> ~~~md\n> " + start + "Example" + end + "\n> ~~~"],
  ["missing-block", "- ~~~md\n  " + start + "Example" + end + "\n  ~~~"],
  ["empty-block", start + "  \n\t \n" + end],
  ["duplicate-block", start + "One" + end + start + "Two" + end],
  ["unpaired-block", start + "No end"],
  ["unpaired-block", "No start" + end],
  ["unpaired-block", end + "Backwards" + start],
  ["unpaired-block", start + "Wrong end<!-- runner:end other -->"],
  [
    "unpaired-block",
    start + "<!-- runner:start other -->Nested<!-- runner:end other -->" + end,
  ],
  [
    "unpaired-block",
    "<!-- runner:start other -->" +
      start +
      "Nested" +
      end +
      "<!-- runner:end other -->",
  ],
  [
    "unpaired-block",
    "<!-- runner:start outer --><!-- runner:start crossing -->" +
      start +
      "Nested" +
      end +
      "<!-- runner:end outer --><!-- runner:end crossing -->",
  ],
])(
  "rejects %s in the required assignment without a heading fallback (%s)",
  (reason, body) => {
    // given: the old heading still exists
    const command = assignment("# Implement one assignment\n\n" + body);
    // when: a phase requires its stable block
    const result = resolveGuidance(command);
    // then: no partial projection is usable, and unrelated phases still work
    expect(result).toEqual({ kind: "rejected", reason, source });
    expect(resolveGuidance({ ...command, phase: "planning" }).kind).toBe(
      "resolved",
    );
  },
);

it("does not turn a stylistic change inside the assignment into an import", () => {
  // given: a block with no declared imports contains a Markdown imperative
  const body = "Read [this example](optional.md) as an illustration.";
  const command = assignment(start + body + end);
  // when: preparing the author
  const result = resolveGuidance(command);
  // then: the prose cannot introduce a new mandatory source
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources[source]!.text).toBe(body);
});

it("retains required review imports, conditions and order when the verbs change", () => {
  // given: the review criteria apply even to a code-only review
  const { command, documents } = previewInputs();
  const review = { ...command, phase: "code-review" as const, scope: [] };
  const initial = resolveGuidance(review);
  for (const [file, verb] of [
    ["rules/review-scope.md", "use the [review criteria]"],
    ["rules/review.md", "Check [system guarantees]"],
  ] as const) {
    const text = documents
      .get(file)!
      .text.replace(verb, "Consider " + verb.slice(verb.indexOf("[")));
    documents.set(file, { path: file, text, sections: markdownSections(text) });
  }

  // when: preparing a reviewer and an author
  const changed = resolveGuidance(review);
  const author = resolveGuidance({ ...review, phase: "implementing" });

  // then: only the reviewer receives the system rules and the active obligation stays in place
  if (
    initial.kind !== "resolved" ||
    changed.kind !== "resolved" ||
    author.kind !== "resolved"
  )
    throw Error("Expected complete guidance");
  expect(changed.projection.selected).toEqual(initial.projection.selected);
  expect(changed.projection.digest).not.toBe(initial.projection.digest);
  expect(author.projection.skipped).toContainEqual({
    source: "distribution:rules/review.md",
    reason: "inactive condition: review",
  });
  const system = "rules/system-architecture.md";
  expect(changed.sources["distribution:" + system]).toBeDefined();
  expect(author.sources["distribution:" + system]).toBeUndefined();

  // when: the pinned dependency disappears
  documents.delete(system);

  // then: rewording cannot hide the missing requirement
  expect(resolveGuidance(review)).toEqual({
    kind: "rejected",
    reason: "missing-source",
    source: "distribution:" + system,
  });
});

it("rejects a missing import declaration in a block that requires it", () => {
  // given: only the human-readable instruction survives
  const { command, documents } = previewInputs();
  const file = "rules/review.md";
  const text = documents
    .get(file)!
    .text.replace("<!-- runner:require system-architecture.md -->", "");
  documents.set(file, { path: file, text, sections: markdownSections(text) });
  // when: the plan reviewer needs that block
  const result = resolveGuidance({
    ...command,
    phase: "plan-review",
    scope: [],
  });
  // then: a missing declaration cannot quietly remove a required import
  expect(result).toEqual({
    kind: "rejected",
    reason: "missing-imports",
    source: "distribution:rules/review.md#one-reviewer-applicable-criteria",
  });
});

it("rejects a detached requirement after a valid launcher declaration", () => {
  // given: a blank line splits the list of mandatory review rules
  const { command, documents } = previewInputs();
  const file = "rules/review.md";
  const text = documents
    .get(file)!
    .text.replace(
      "<!-- runner:require system-architecture.md -->",
      "<!-- runner:require requirements.md -->\n\n<!-- runner:require system-architecture.md -->",
    );
  documents.set(file, { path: file, text, sections: markdownSections(text) });
  // when: the code reviewer needs that block
  const result = resolveGuidance({
    ...command,
    phase: "code-review",
    scope: [],
  });
  // then: preparing a partial set of obligations is forbidden
  expect(result).toEqual({
    kind: "rejected",
    reason: "unpaired-block",
    source: "distribution:rules/review.md#one-reviewer-applicable-criteria",
  });
});

it("rejects new import declarations until the launcher row opts in", () => {
  // given: the assignment map explicitly permits no imports
  const command = assignment(
    start + "Do the work." + end + "\n<!-- runner:require more.md -->",
  );
  // when: the assignment acquires a declaration in Markdown alone
  const result = resolveGuidance(command);
  // then: a partial migration cannot change the approved import set
  expect(result).toEqual({
    kind: "rejected",
    reason: "unexpected-imports",
    source,
  });
});
