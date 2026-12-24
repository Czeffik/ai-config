import { expect, it } from "vitest";
import { budgetStatus } from "../../../src/domain/delivery/limits.js";
it("compares exact decimal budget boundaries and pauses for unknown spend", () => {
  expect(budgetStatus("4.999999999999999999", "5")).toBe("available");
  expect(budgetStatus("5.000", "5")).toBe("exhausted");
  expect(budgetStatus("10", "9.999")).toBe("exhausted");
  expect(budgetStatus("0", "0")).toBe("exhausted");
  expect(budgetStatus(null, "5")).toBe("unknown");
});
