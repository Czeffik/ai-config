import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  snapshot,
  validateGraph,
} from "../../../src/domain/plans/decisions.js";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

describe("plan snapshots", () => {
  it("orders numeric keys lexically and binds Unicode bytes", () => {
    // given: values representable by both runtimes
    const input = { "2": 2, "10": 10, text: "Zażółć 日本語" };
    // when: the legacy snapshot is computed
    const result = snapshot({
      version: 1,
      digest,
      json: JSON.stringify(input),
    });
    // then: it uses the Python canonical byte ordering
    expect(result).toMatchObject({
      kind: "snapshotted",
      canonical: '{"10":10,"2":2,"text":"Zażółć 日本語"}',
      reference:
        "3d9d9d20395e36a043c66ec5d4d33290faae9a5b237bf61ea9d8977d8cd69624",
    });
  });
  it("rejects numeric inputs whose legacy representation is ambiguous", () => {
    // given: numbers that cannot be round-tripped to Python JSON bytes
    // when: the snapshot is requested
    // then: no reference is minted
    for (const value of ["-0", "1.0", "1.25", "1e-7", "9007199254740992"]) {
      expect(
        snapshot({ version: 1, digest, json: `{ "value": ${value} }` }).kind,
      ).toBe("rejected");
    }
  });
});

it("rejects captured v1 floats before hashing", () => {
  // given: the legacy examples include floats whose spelling was lost at parsing
  const cases = JSON.parse(
    readFileSync(
      new URL(
        "../../../../tests/runner-contract/snapshots.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const hash = vi.fn(digest);
  // when: each captured example is requested
  // then: unsupported numbers are rejected before the digest port is called
  for (const example of cases)
    expect(
      snapshot({ version: 1, json: example.canonical_utf8, digest: hash }).kind,
    ).toBe("rejected");
  expect(hash).not.toHaveBeenCalled();
});

describe("plan graph", () => {
  it("rejects duplicate IDs, foreign dependencies and cycles", () => {
    // given: malformed graphs
    const cases = [
      [
        { id: "A", dependsOn: [] },
        { id: "A", dependsOn: [] },
      ],
      [{ id: "A", dependsOn: ["B"] }],
      [
        { id: "A", dependsOn: [] },
        { id: "B", dependsOn: ["A", "A"] },
      ],
      [{ id: "bad id", dependsOn: [] }],
      [
        { id: "A", dependsOn: ["B"] },
        { id: "B", dependsOn: ["A"] },
      ],
    ];
    // when: graph validation runs
    // then: none can authorize a plan
    for (const cards of cases)
      expect(validateGraph({ cards }).kind).toBe("rejected");
    expect(
      validateGraph({
        cards: [
          { id: "A", dependsOn: [] },
          { id: "B", dependsOn: ["A"] },
        ],
      }).kind,
    ).toBe("valid");
  });
});
it("validates a deep dependency chain without overflowing", () => {
  const cards = Array.from({ length: 10000 }, (_, i) => ({
    id: `c${i}`,
    dependsOn: i < 9999 ? [`c${i + 1}`] : [],
  }));
  expect(validateGraph({ cards }).kind).toBe("valid");
});
it("rejects excessively nested JSON before the digest is called", () => {
  const hash = vi.fn(digest);
  expect(
    snapshot({
      version: 1,
      json: "[".repeat(5000) + "0" + "]".repeat(5000),
      digest: hash,
    }).kind,
  ).toBe("rejected");
  expect(hash).not.toHaveBeenCalled();
});
