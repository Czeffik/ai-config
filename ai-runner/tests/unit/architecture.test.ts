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
  it("allows project tasks and the Java experiment to share a Codex adapter", () => {
    expect(
      rejected({
        "src/infrastructure/config/project.ts": "import '../codex/chatgpt.js';",
        "src/infrastructure/codex/local.ts": "import './chatgpt.js';",
        "src/infrastructure/codex/chatgpt.ts": "export const args = [];",
      }),
    ).toBe(false);
  });
  it.each([
    "infrastructure/config/local-settings",
    "infrastructure/codex/local",
    "domain/local-review-history",
    "domain/review/history/bounds",
    "infrastructure/review-history/store",
  ])(
    "rejects indirect project task dependencies on Java code in %s",
    (path) => {
      expect(
        rejected(
          {
            "src/infrastructure/config/project.ts": "import './shared.js';",
            "src/infrastructure/config/shared.ts": `export type { Role } from '@/${path}.js';`,
            [`src/${path}.ts`]: "export type Role = string;",
          },
          "project task depends on Java experiment",
        ),
      ).toBe(true);
    },
  );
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

describe("named input validation", () => {
  it.each([
    [
      "domain",
      "function apply(input) { const { safeParse: read } = schema; return read(input); }",
    ],
    ["domain", "import { safeParse as check } from 'zod'; const send = check;"],
    ["domain", "import { parse } from 'zod'; const send = { apply: parse };"],
    [
      "domain",
      "import { safeParse } from 'zod'; const send = safeParse satisfies typeof safeParse;",
    ],
    ["domain", "const run = x => unrelated.posix.parse(x);"],
    ["domain", "function submit(value) { return order.spa(value); }"],
    [
      "domain",
      "import { safeParse } from 'zod'; const send = x => safeParse(item, x);",
    ],
    [
      "domain",
      "import { parseAsync as check } from 'zod'; const send = x => check(item, x);",
    ],
    ["domain", "const run = x => schema[`safeParse`](x);"],
    ["interfaces", "const send = x => schema['parse' as const](x);"],
    ["interfaces", "class Actions { run = schema.safeParse; }"],
    ["interfaces", "class Actions { run = schema.safeParse(input); }"],
    [
      "interfaces",
      "const send = () => { const { safeParse } = schema; return safeParse(input); }",
    ],
    ["domain", "function isolate(value) { return order.safeParse(value); }"],
    ["interfaces", "class Decoder { submit = (body) => input.parse(body); }"],
    ["domain", "function decide(command) { return shape.safeParse(command); }"],
    ["interfaces", "const submit = (body) => input['safeParseAsync'](body);"],
    [
      "infrastructure",
      "class Store { write(row) { return receipt.parse(row); } }",
    ],
    [
      "domain",
      "const use = { run(items) { return items.map(item => schema.parseAsync(item)); } };",
    ],
    ["domain", "const decide = (x) => schema?.safeParse(x);"],
    [
      "domain",
      "const run = () => { const result = command.safeParse; return result; }",
    ],
  ])("separates schema validation from a %s operation in %s", (layer, code) => {
    // given: an operation that embeds a schema check
    // when: the boundary checker analyzes this function, method or callback
    // then: it identifies the caller that needs a validation step
    expect(
      rejected({ [`src/${layer}/command.ts`]: code }, "schema validation"),
    ).toBe(true);
  });

  it("allows named checks, schema composition and standard decoding", () => {
    // given: input checks that can be read independently of the command
    const code = [
      "const validateOrder = input.safeParse;",
      "const { safeParse: validateEntry } = entry;",
      "function sameScope(a, b) { return id.safeParse(a).success && a === b; }",
      "const approved = z.preprocess(value => item.safeParse(value).success ? value : null, item);",
      "function validateItems(items) { return items.every(x => schema.safeParse(x).success); }",
      "class Boundary { decodeWire(bytes) { return packet.parse(JSON.parse(bytes)); } }",
      "const reader = { verifyReceipt(text) { return receipt.parse(text); } };",
      "function run(order) { return validateOrder(order).success && Date.parse(order.at) > 0; }",
    ].join("\n");
    // when: inspecting the same constructs at their declared boundary
    // then: the operation can use validated input without triggering the rule
    expect(rejected({ "src/domain/command.ts": code })).toBe(false);
  });

  it("allows named validation fields, properties and typed functions", () => {
    const code = [
      "class Commands { validateName = order.safeParse; #validateEntry = entry.parse; }",
      "const boundary = { validatePacket: packet.safeParse };",
      "const validateWire = ((x: unknown) => order.safeParse(x)) satisfies (input: unknown) => unknown;",
      "import { safeParse as read } from 'zod'; function validateName(raw) { return read(item, raw); }",
    ].join("\n");
    expect(rejected({ "src/domain/command.ts": code })).toBe(false);
  });

  it("distinguishes built-in parsers from schema methods", () => {
    const code = [
      "import path from 'node:path'; import * as files from 'node:path/posix';",
      "function locate(file) { return [path.parse(file).name, files.parse(file).ext, path.posix.parse(file).dir, path.win32.parse(file).root]; }",
      "function host(raw) { return URL.parse(raw)?.host; }",
      "function read(text) { const { parse: readJSON } = JSON; return readJSON(text); }",
      "function load(text) { return globalThis.JSON.parse(text); }",
    ].join("\n");
    expect(rejected({ "src/infrastructure/input.ts": code })).toBe(false);
  });
});
