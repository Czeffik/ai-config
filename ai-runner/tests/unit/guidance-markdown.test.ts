import { expect, it } from "vitest";
import { LocalContextRefusal } from "../../src/domain/local-context-facts.js";
import { guidanceMarkdown } from "../../src/infrastructure/config/guidance-markdown.js";
import { localContextMarkdown } from "../../src/infrastructure/config/local-context-markdown.js";

it("retains verbatim section ranges and repeated or empty heading IDs", () => {
  // given: CRLF sections with closing hashes, adjacent headings and fenced examples
  const first =
    "   # Foo_Bar ###\r\n\r\n````md\r\n```\r\n# Hidden\r\nRequires: shell\r\n`````\r\n";
  const second = "##\tfoo_bar\r\nRead [rule](a.md).  \r\n";
  const third = "# !!!\r\n\t# Indented\r\n- Requires: runner-java-check\r\n";
  const text = "Preface\r\n\r\n" + first + second + third;
  const path = "AGENTS.md";

  // when: both workflows decode the same source
  const preview = guidanceMarkdown(path, text);
  const java = localContextMarkdown(path, text, true);

  // then: heading slices use original offsets and only Java extracts directives
  expect(preview).toEqual({
    path,
    text,
    sections: [
      { id: "foo_bar", text: first.trimEnd() },
      { id: "foo_bar", text: second.trimEnd() },
      { id: "", text: third.trimEnd() },
    ],
  });
  expect(java).toEqual({
    ...preview,
    directives: [
      { kind: "required", target: "a.md", section: "foo_bar" },
      { kind: "requires", capability: "runner-java-check" },
    ],
  });
});

it.each(["Body\n---\n", "Body\rRequires: shell\r"])(
  "preserves the Java checkout format refusal for %j",
  (body) => {
    // given: a source with a Setext boundary or a bare carriage return
    const text = "# Active\n\n" + body;
    const path = "AGENTS.md";

    // when: decoding permissively or as Java project guidance
    const preview = guidanceMarkdown(path, text);
    const distribution = localContextMarkdown(path, text);
    const project = () => localContextMarkdown(path, text, true);

    // then: both permissive readers retain the section and Java project decoding refuses
    expect(preview.sections).toEqual([{ id: "active", text: text.trimEnd() }]);
    expect(distribution).toEqual(preview);
    expect(project).toThrow(LocalContextRefusal);
    expect(project).toThrow("invalid-source");
  },
);
