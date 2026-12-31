import { expect, it } from "vitest";
import { guidanceMarkdown } from "../../src/infrastructure/config/guidance-markdown.js";

it("retains verbatim section ranges and repeated or empty heading IDs", () => {
  // given: CRLF sections with closing hashes, adjacent headings and fenced examples
  const first =
    "   # Foo_Bar ###\r\n\r\n````md\r\n```\r\n# Hidden\r\nRequires: shell\r\n`````\r\n";
  const second = "##\tfoo_bar\r\nRead [rule](a.md).  \r\n";
  const third = "# !!!\r\n\t# Indented\r\n- Requires: runner-check\r\n";
  const text = "Preface\r\n\r\n" + first + second + third;
  const path = "AGENTS.md";

  // when: task guidance decodes the source
  const preview = guidanceMarkdown(path, text);

  // then: heading slices use original offsets and preserve literal directives
  expect(preview).toEqual({
    path,
    text,
    sections: [
      { id: "foo_bar", start: "Preface\r\n\r\n".length, text: first.trimEnd() },
      { id: "foo_bar", start: text.indexOf(second), text: second.trimEnd() },
      { id: "", start: text.indexOf(third), text: third.trimEnd() },
    ],
  });
});

it.each(["Body\n---\n", "Body\rRequires: shell\r"])(
  "preserves literal task guidance for %j",
  (body) => {
    // given: a source with a Setext boundary or a bare carriage return
    const text = "# Active\n\n" + body;
    const path = "AGENTS.md";

    // when: reading task guidance
    const preview = guidanceMarkdown(path, text);

    // then: the original section is retained
    expect(preview.sections).toEqual([
      { id: "active", start: 0, text: text.trimEnd() },
    ]);
  },
);
