import { describe, expect, it } from "vitest";
import { selectCard } from "../../../src/domain/delivery/selection.js";

describe("delivery scheduling", () => {
  it("continues independent work while a predecessor is blocked", () => {
    // given: A is blocked, B depends on A, and C is independent
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: true,
        recorded: false,
        definesContract: false,
      },
      {
        id: "B",
        dependsOn: ["A"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "C",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    // when: selecting work
    const outcome = selectCard({ cards });
    // then: only C may start
    expect(outcome).toEqual({ kind: "selected", cardId: "C" });
  });
  it("selects contract-defining work before other eligible work", () => {
    const cards = [
      {
        id: "C",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "A",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: true,
      },
    ];
    expect(selectCard({ cards })).toEqual({ kind: "selected", cardId: "A" });
  });
});

describe("invalid and conflicting scheduling facts", () => {
  it("rejects cyclic dependencies", () => {
    const cards = [
      {
        id: "A",
        dependsOn: ["B"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "B",
        dependsOn: ["A"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    expect(selectCard({ cards })).toEqual({
      kind: "rejected",
      reason: "invalid-state",
    });
  });
});

describe("registered claims and conflicts", () => {
  it("does not select work conflicting with an active registered claim", () => {
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: true,
        recorded: false,
        definesContract: false,
        active: true,
        editConflicts: [],
      },
      {
        id: "B",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
        active: false,
        editConflicts: ["A"],
      },
      {
        id: "C",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
        active: false,
        editConflicts: [],
      },
    ];
    expect(
      selectCard({
        cards,
        workerEffects: [
          { cardId: "A", status: "blocked-and-verified-stopped" },
        ],
      }),
    ).toEqual({ kind: "selected", cardId: "C" });
  });
});

describe("recorded ancestor correction", () => {
  it("blocks descendants when an ancestor is under correction even if an intermediate receipt exists", () => {
    const cards = [
      {
        id: "A",
        dependsOn: [],
        blocked: true,
        recorded: false,
        definesContract: false,
      },
      {
        id: "B",
        dependsOn: ["A"],
        blocked: false,
        recorded: true,
        definesContract: false,
      },
      {
        id: "C",
        dependsOn: ["B"],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
      {
        id: "D",
        dependsOn: [],
        blocked: false,
        recorded: false,
        definesContract: false,
      },
    ];
    expect(selectCard({ cards })).toEqual({ kind: "selected", cardId: "D" });
  });
});
