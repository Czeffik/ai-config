import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

it("removes its partial protocol directory when writing the executable fails", () => {
  // given: an adjacent disposable directory and a failure after writing the protocol ledger
  using adjacent = mkdtempDisposableSync(join(tmpdir(), "runner-adjacent-"));
  const retained = join(adjacent.path, "retained");
  writeFileSync(retained, "Adjacent fixture");
  const fault = new Error("Cannot write the fixture executable");
  let owned: string | undefined;
  try {
    // when: protocol setup reaches the failing executable write
    expect(() =>
      refundCheckProtocol((executable) => {
        owned = dirname(executable);
        expect(existsSync(join(owned, "calls"))).toBe(true);
        throw fault;
      }),
    ).toThrow(fault);

    // then: the partial directory is gone and the adjacent file survives
    expect(owned).toBeDefined();
    expect(existsSync(owned!)).toBe(false);
    expect(readFileSync(retained, "utf8")).toBe("Adjacent fixture");
  } finally {
    if (owned) rmSync(owned, { recursive: true, force: true });
  }
});

it.each(["setup", "disposal"])(
  "cleans up the protocol when workspace %s throws",
  (phase) => {
    // given: two independently owned checker directories
    using adjacent = refundCheckProtocol();
    const fault = new Error(`Workspace ${phase} failed`);
    let owned: string | undefined;
    try {
      // when: execution acquires its protocol and workspace setup or disposal fails
      expect(() => {
        using checker = refundCheckProtocol();
        owned = dirname(checker.docker);
        if (phase === "setup") throw fault;
        const workspace = {
          dispose: () => {
            throw fault;
          },
        };
        try {
          expect(checker.calls()).toEqual([]);
        } finally {
          workspace.dispose();
        }
      }).toThrow(fault);

      // then: only the protocol of the failed invocation is released
      expect(owned).toBeDefined();
      expect(existsSync(owned!)).toBe(false);
      expect(existsSync(adjacent.docker)).toBe(true);
      expect(adjacent.calls()).toEqual([]);
    } finally {
      if (owned) rmSync(owned, { recursive: true, force: true });
    }
  },
);
