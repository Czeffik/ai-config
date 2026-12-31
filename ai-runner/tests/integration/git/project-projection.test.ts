import {
  chmodSync,
  linkSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, onTestFinished } from "vitest";
import { projectWorkspace } from "../../fixtures/project-workspace.js";
import {
  collectProjection,
  projectFiles,
} from "../../../src/infrastructure/config/project-projection.js";
import { applyFiles } from "../../../src/infrastructure/git/files.js";

const scope = ["src/file.txt", "src/test.txt"];

function projection(f = projectWorkspace()) {
  try {
    const dir = join(f.root, "view");
    mkdirSync(dir);
    const tree = f.git("rev-parse", "HEAD^{tree}").trim();
    const files = projectFiles(f.target.repo, tree);
    applyFiles(dir, new Map(), files);
    writeFileSync(join(dir, scope[0]!), "corrected\n");
    writeFileSync(join(dir, scope[1]!), "test\n", { mode: 0o644 });
    return {
      ...f,
      dir,
      collect: (allowed = scope) => collectProjection(dir, files, allowed),
    };
  } catch (error) {
    f.dispose();
    throw error;
  }
}

test("derives changed and new text from every path after the writer stops", ({
  onTestFinished,
}) => {
  // given: a changed implementation and a previously absent test
  const p = projection();
  onTestFinished(p.dispose);
  // when: the runner compares the full copy with the Git tree
  const changes = p.collect();
  // then: only measured contents can be frozen
  expect(changes).toEqual([
    { path: scope[0], content: "corrected\n" },
    { path: scope[1], content: "test\n" },
  ]);
  expect(() => p.collect([scope[0]!])).toThrow();
});

test("measures a removed source separately from an empty file and its moved destination", () => {
  // given: an approved executable source and an empty write at another path
  const source = "src/old.sh";
  const p = projection(
    projectWorkspace({ [source]: { content: "old\n", mode: 0o755 } }),
  );
  onTestFinished(p.dispose);
  unlinkSync(join(p.dir, source));
  writeFileSync(join(p.dir, scope[0]!), "");

  // when: both the source and destination are authorized
  const result = p.collect([...scope, source]);

  // then: absence, zero bytes and the new contents remain distinct
  expect(result).toEqual([
    { path: scope[0], content: "" },
    { path: source, content: null },
    { path: scope[1], content: "test\n" },
  ]);
  expect(() => p.collect(scope)).toThrow("Unapproved path");
  chmodSync(join(p.dir, scope[1]!), 0o755);
  expect(() => p.collect([...scope, source])).toThrow("mode change");
});

test("measures edits to an existing empty file while omitting unchanged files", () => {
  // given: an approved empty executable from the committed tree
  const path = "src/empty.sh";
  const p = projection(
    projectWorkspace({ [path]: { content: "", mode: 0o755 } }),
  );
  onTestFinished(p.dispose);
  const allowed = [...scope, path];
  expect(p.collect(allowed).map((change) => change.path)).toEqual(scope);
  writeFileSync(join(p.dir, path), "#!/bin/sh\nexit 0\n");

  // when: the stopped writer's copy is compared with the committed tree
  const changes = p.collect(allowed);

  // then: the bytes of the previously empty file are measured along with the other edits
  expect(changes).toContainEqual({ path, content: "#!/bin/sh\nexit 0\n" });
});

test.each(["replaces", "deletes"])(
  "refuses a change that %s a committed binary file",
  (action) => {
    // given: the writer changed an approved binary file
    const path = "src/binary.dat";
    const p = projection(projectWorkspace({ [path]: { content: "a\0b" } }));
    onTestFinished(p.dispose);
    if (action === "replaces") writeFileSync(join(p.dir, path), "text\n");
    else unlinkSync(join(p.dir, path));

    // when: the copy is measured
    // then: the original bytes still make the edit ineligible
    expect(() => p.collect([...scope, path])).toThrow(
      "Expected bounded project text.",
    );
  },
);

test.each([
  ["hidden file", (dir: string) => writeFileSync(join(dir, ".private"), "x")],
  ["ignored file", (dir: string) => writeFileSync(join(dir, "a.ignored"), "x")],
  ["extra directory", (dir: string) => mkdirSync(join(dir, "empty"))],
  ["Git metadata", (dir: string) => mkdirSync(join(dir, ".git"))],
  ["symbolic link", (dir: string) => symlinkSync("absent", join(dir, "link"))],
  [
    "second link",
    (dir: string) => linkSync(join(dir, "src/file.txt"), join(dir, "alias")),
  ],
  [
    "out-of-scope removal",
    (dir: string) => unlinkSync(join(dir, "src/repeated.txt")),
  ],
  ["mode change", (dir: string) => chmodSync(join(dir, "src/file.txt"), 0o755)],
  [
    "permission change",
    (dir: string) => chmodSync(join(dir, "src/file.txt"), 0o600),
  ],
  [
    "invalid UTF-8",
    (dir: string) => writeFileSync(join(dir, "src/file.txt"), Buffer.of(0xff)),
  ],
  ["binary", (dir: string) => writeFileSync(join(dir, "src/file.txt"), "a\0b")],
  [
    "oversized file",
    (dir: string) =>
      writeFileSync(join(dir, "src/file.txt"), Buffer.alloc(2097153, 32)),
  ],
  [
    "recipe",
    (dir: string) => writeFileSync(join(dir, ".ai-runner.json"), "{}"),
  ],
] as const)("rejects an entire turn including a %s", (_reason, change) => {
  // given: two valid changes alongside an unsupported effect
  const p = projection();
  onTestFinished(p.dispose);
  change(p.dir);
  // when: the stopped projection is inventoried
  // then: no partial result can reach staging
  expect(() =>
    p.collect(_reason === "recipe" ? [...scope, ".ai-runner.json"] : scope),
  ).toThrow();
  expect(p.git("status", "--short")).toBe("");
});

test("accepts untouched private parent directories made for an optional new file", () => {
  // given: the runner prepared the ancestor before the native tool started
  const p = projection();
  onTestFinished(p.dispose);
  mkdirSync(join(p.dir, "optional"), { mode: 0o700 });
  // when: the writer changes other approved files only
  // then: the approved ancestor is inert, and its mode is still verified
  const allowed = [...scope, "optional/spec.ts"];
  expect(p.collect(allowed)).toHaveLength(2);
  chmodSync(join(p.dir, "optional"), 0o755);
  expect(() => p.collect(allowed)).toThrow();
});
