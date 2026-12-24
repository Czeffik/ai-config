import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const checker = resolve("scripts/architecture.mjs");
function rejected(files: Record<string, string>, expected?: string) {
  const root = mkdtempSync(join(tmpdir(), "runner-architecture-"));
  try {
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["src/*"],
            "@sdk": ["node_modules/@openai/codex-sdk/index.d.ts"],
          },
        },
      }),
    );
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), contents);
    }
    try {
      execFileSync(process.execPath, [checker, root], {
        cwd: root,
        stdio: "pipe",
      });
      return false;
    } catch (error) {
      if (
        expected &&
        (!error ||
          typeof error !== "object" ||
          !("stderr" in error) ||
          !String(error.stderr).includes(expected))
      )
        throw error;
      return true;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("architecture boundaries", () => {
  it("accepts a clean domain module", () => {
    expect(rejected({ "src/domain/a.ts": "export const value = 1;" })).toBe(
      false,
    );
  });
  it("rejects dependency cycles", () => {
    // given: two mutually dependent domain modules
    // when: the boundary checker analyzes them
    // then: it rejects the cycle
    expect(
      rejected(
        {
          "src/domain/a.ts": "import './b.js';",
          "src/domain/b.ts": "import './a.js';",
        },
        "dependency cycle",
      ),
    ).toBe(true);
  });
  it("rejects interface bypass of domain using a path alias and type-only import", () => {
    // given: an interface importing infrastructure through an alias
    // when: the boundary checker analyzes it
    // then: the bypass is rejected
    expect(
      rejected(
        {
          "src/interfaces/a.ts":
            "import type { Port } from '@/infrastructure/b.js'; export type { Port };",
          "src/infrastructure/b.ts": "export type Port = string;",
        },
        "adapter bypass",
      ),
    ).toBe(true);
  });
  it("rejects computed module loading from the domain", () => {
    // given: a dynamically chosen module name
    // when: the boundary checker analyzes the module
    // then: it cannot bypass dependency inspection
    expect(
      rejected(
        {
          "src/domain/a.ts":
            "export const load = (name: string) => import(name);",
        },
        "dynamic domain dependency",
      ),
    ).toBe(true);
  });
  it("rejects type-only SDK imports through an alias", () => {
    // given: an alias into the SDK package
    // when: the boundary checker analyzes the domain module
    // then: it rejects the resolved SDK import
    expect(
      rejected(
        {
          "src/domain/a.ts":
            "import type { Codex } from '@sdk'; export type { Codex };",
          "node_modules/@openai/codex-sdk/index.d.ts":
            "export type Codex = string;",
        },
        "forbidden domain dependency",
      ),
    ).toBe(true);
  });
  it("rejects domain filesystem and SDK imports", () => {
    // given: domain modules importing external effects
    // when: each is analyzed
    // then: both imports are rejected
    expect(
      rejected(
        {
          "src/domain/a.ts":
            "import type { Stats } from 'node:fs'; export type { Stats };",
        },
        "forbidden domain dependency",
      ),
    ).toBe(true);
    expect(
      rejected(
        {
          "src/domain/a.ts":
            "import { Codex } from '@openai/codex-sdk'; export { Codex };",
        },
        "forbidden domain dependency",
      ),
    ).toBe(true);
  });
  it.each([
    'export type Stats = import("node:fs").Stats;',
    'export type SDK = import("@openai/codex-sdk").Codex;',
    'import fs = require("node:fs"); export { fs };',
    'import "node:dns/promises";',
  ])("rejects forbidden TypeScript dependency %s", (source) => {
    expect(
      rejected({ "src/domain/a.ts": source }, "forbidden domain dependency"),
    ).toBe(true);
  });
  it.each([
    "export const load = (name: string) => import(name);",
    "export const load = (name: string) => require(name);",
  ])("rejects computed interface imports %s", (source) => {
    expect(
      rejected(
        { "src/interfaces/a.ts": source },
        "dynamic boundary dependency",
      ),
    ).toBe(true);
  });
  it("rejects access to built-in modules through process", () => {
    expect(
      rejected(
        {
          "src/domain/a.ts":
            'export const fs = process.getBuiltinModule("node:fs");',
        },
        "forbidden domain process",
      ),
    ).toBe(true);
  });
});
