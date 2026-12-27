import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  privateView,
  privateViewParent,
  removeSealedView,
  sealPrivateView,
  verifiedPrivateView,
} from "../../../src/infrastructure/git/private-view.js";

function fixture() {
  const parent = mkdtempSync(join(tmpdir(), "private-role-view-"));
  const view = join(parent, "view");
  mkdirSync(view, { mode: 0o700 });
  mkdirSync(join(view, "nested"), { mode: 0o700 });
  const first = join(view, "alpha.txt");
  const remaining = join(view, "nested", "beta.txt");
  const foreign = join(parent, "unrelated.txt");
  for (const [path, content] of [
    [first, "first"],
    [remaining, "second"],
    [foreign, "owner content"],
  ] as const)
    writeFileSync(path, content, { mode: 0o600 });
  const seal = sealPrivateView(privateView(view, privateViewParent(parent)));
  return {
    view,
    first,
    remaining,
    foreign,
    seal,
    dispose: () => rmSync(parent, { recursive: true }),
  };
}

it("declines removal when an entry is replaced by a file with identical bytes", () => {
  // given: a sealed stopped view and a substitute with the same bytes
  const files = fixture();
  try {
    unlinkSync(files.first);
    writeFileSync(files.first, "first", { mode: 0o600 });
    // when: retirement independently checks the exact file identities
    expect(removeSealedView(files.seal, false)).toBe(false);
    // then: it preserves the substitute and all other entries
    expect(readFileSync(files.first, "utf8")).toBe("first");
    expect(readFileSync(files.remaining, "utf8")).toBe("second");
    expect(readFileSync(files.foreign, "utf8")).toBe("owner content");
  } finally {
    files.dispose();
  }
});

it("resumes only a previously authorized partial removal and verifies the absence again", () => {
  // given: a sealed view has one missing entry after interruption
  const files = fixture();
  try {
    expect(verifiedPrivateView(files.seal, false)).toBe(true);
    unlinkSync(files.first);
    // when: ordinary retirement and then a durably authorized replay are attempted
    expect(removeSealedView(files.seal, false)).toBe(false);
    expect(readFileSync(files.remaining, "utf8")).toBe("second");
    expect(removeSealedView(files.seal, true)).toBe(true);
    // then: only the owned directory disappears and replay confirms its absence
    expect(existsSync(files.view)).toBe(false);
    expect(removeSealedView(files.seal, true)).toBe(true);
    expect(readFileSync(files.foreign, "utf8")).toBe("owner content");
  } finally {
    files.dispose();
  }
});

it("preserves a foreign entry encountered while resuming a partial removal", () => {
  // given: an interrupted removal with a newly inserted file
  const files = fixture();
  try {
    unlinkSync(files.first);
    const inserted = join(files.view, "ignored.txt");
    writeFileSync(inserted, "foreign content", { mode: 0o600 });
    // when: the same directory is inspected for retirement
    expect(removeSealedView(files.seal, true)).toBe(false);
    // then: neither it nor its remaining original files are touched
    expect(readFileSync(inserted, "utf8")).toBe("foreign content");
    expect(readFileSync(files.remaining, "utf8")).toBe("second");
  } finally {
    files.dispose();
  }
});
