import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { comparisonPrices } from "../../../src/infrastructure/config/comparison-prices.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  approvedPrerequisite,
  taskWorkspace,
} from "../../fixtures/cli/task.js";

const table = [
  "# Pricing",
  "",
  "Prices per 1M tokens.",
  "",
  "Standard",
  "",
  "### Standard pricing data",
  "",
  "| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "| gpt-6.2-sol | $2.00 | $10.00 | $0.10 | $2.50 | $5.00 | $4.00 | $15.00 | $0.20 | $5.00 | $10.00 |",
  "",
].join("\n");

function importCommand(body: string) {
  return [
    "import-prices",
    "--date",
    "2026-12-20",
    "--digest",
    createHash("sha256").update(body).digest("hex"),
    "--authorize",
  ];
}

function savedPrices(store: string) {
  using db = openStorage(store, "read-only");
  return db.inspect(comparisonPrices);
}

it("imports a dated comparison exactly once across restarts", async () => {
  // given an initialized store and a dated owner-supplied snapshot
  using fixture = taskWorkspace();
  await approvedPrerequisite(fixture);
  const { cli } = fixture;
  const before = savedPrices(fixture.store);
  expect(before).toContainEqual(
    expect.objectContaining({ priceDate: "2026-12-27", model: "gpt-6.2-sol" }),
  );
  // when the same snapshot is imported twice
  const command = importCommand(table);
  const first = cli(command, table);
  expect(first.code, first.stderr).toBe(0);
  expect(first.data.added).toBe(1);
  const after = savedPrices(fixture.store);
  expect(cli(command, table).data.added).toBe(0);
  expect(savedPrices(fixture.store)).toEqual(after);
  // then one new price is retained without starting any sessions
  expect(after).toHaveLength(before.length + 1);
  expect(cli(["status", "task"]).data.sessionsStarted).toBe(0);
});

it("rejects forged evidence and changed prices for a recorded day", async () => {
  // given a previously captured price table
  using fixture = taskWorkspace();
  await approvedPrerequisite(fixture);
  const { cli } = fixture;
  const command = importCommand(table);
  expect(cli(command, table).code).toBe(0);
  const recorded = savedPrices(fixture.store);
  // when a changed document is submitted with the original or replacement digest
  const changed = table.replace("$2.00", "$8.00");
  expect(cli(command, changed).code).toBe(1);
  expect(cli(importCommand(changed), changed).code).toBe(1);
  // then the original comparison evidence survives
  expect(savedPrices(fixture.store)).toEqual(recorded);
});

it("requires authorization before network access or importing prices", async () => {
  using fixture = taskWorkspace();
  await approvedPrerequisite(fixture);
  const { cli } = fixture;
  const command = importCommand(table);
  expect(cli(["refresh-prices"]).code).not.toBe(0);
  expect(cli(command.slice(0, -1), table).code).not.toBe(0);
  expect(cli(["prices"]).data.snapshots).toEqual(savedPrices(fixture.store));
});

it("limits owner imports to dated price data", async () => {
  using fixture = taskWorkspace();
  await approvedPrerequisite(fixture);
  const { cli } = fixture;
  const command = importCommand(table);
  const privateValue = "SYNTHETIC_PRIVATE_INPUT_MARKER";
  const invalid = cli(importCommand(privateValue), privateValue);
  expect(invalid.code).not.toBe(0);
  expect(invalid.stderr).not.toContain(privateValue);
  command[2] = "2999-01-01";
  expect(cli(command, table).code).not.toBe(0);
});
