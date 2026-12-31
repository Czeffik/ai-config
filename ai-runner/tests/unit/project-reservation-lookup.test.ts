import { expect, it } from "vitest";
import type { ProcessResult } from "../../src/infrastructure/checks/process.js";
import { canRefuseAfterLookup } from "../../src/infrastructure/checks/project.js";

function exited(code: number, output = "", diagnostic = ""): ProcessResult {
  const stdout = Buffer.from(output);
  const stderr = Buffer.from(diagnostic);
  return {
    kind: "exited",
    code,
    stdout,
    stderr,
    bytes: stdout.length + stderr.length,
  };
}

// given: Docker replies for an unused name, a possible conflict or an unavailable lookup
it.each<{
  scenario: string;
  lookup: ProcessResult;
  commandRefusal: boolean;
}>([
  {
    scenario: "nonzero exit with empty stdout",
    lookup: exited(1, "", "Docker unavailable"),
    commandRefusal: true,
  },
  {
    scenario: "lookup stops without output",
    lookup: { kind: "timeout", bytes: 0 },
    commandRefusal: true,
  },
  {
    scenario: "lookup stops with partial output",
    lookup: { kind: "timeout", bytes: 12 },
    commandRefusal: false,
  },
  {
    scenario: "nonzero exit with nonempty stdout",
    lookup: exited(1, "partial-id"),
    commandRefusal: false,
  },
  {
    scenario: "successful lookup finds an unused name",
    lookup: exited(0),
    commandRefusal: false,
  },
  {
    scenario: "successful lookup finds a conflicting container ID",
    lookup: exited(0, `${"a".repeat(64)}\n`),
    commandRefusal: false,
  },
])(
  "classifies a lookup refusal when $scenario",
  ({ lookup, commandRefusal }) => {
    // when: the same Docker result arrives before the command or before its probe
    const command = canRefuseAfterLookup(lookup, "command");
    const probe = canRefuseAfterLookup(lookup, "probe");

    // then: only a command lookup can establish a refusal eligible for retry
    expect(command).toBe(commandRefusal);
    expect(probe).toBe(false);
  },
);
