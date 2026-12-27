import { createHash } from "node:crypto";
import {
  validateRateSnapshots,
  type RateSnapshot,
} from "../../domain/usage/api-equivalent.js";
import { CliError, required, type Request } from "../../interfaces/cli/cli.js";
import type { Reader } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import { bundledRates, decodePricing, refreshRates } from "./api-pricing.js";

const collection = "api-equivalent-price";
const conflict = () =>
  new CliError(
    "conflict",
    "Cannot replace existing API comparison evidence for this model and UTC day.",
  );

function validated(snapshots: readonly RateSnapshot[]) {
  const result = validateRateSnapshots({ snapshots });
  if (result.kind !== "validated") throw conflict();
  return result.snapshots;
}

function priceRecords(tx: Reader) {
  return [...bundledRates, ...tx.all<RateSnapshot>(collection)];
}

export function comparisonPrices(tx: Reader) {
  return validated(priceRecords(tx));
}

// Reporting remains available even when an operator must reconcile the price catalog.
export function reportPrices(tx: Reader) {
  const result = validateRateSnapshots({ snapshots: priceRecords(tx) });
  return result.kind === "validated" ? result.snapshots : [];
}

async function obtainPrices(request: Request) {
  const offline = request.operation === "import-prices";
  const date = offline ? required(request, "date") : "";
  const digest = offline ? required(request, "digest") : "";
  try {
    if (!offline) return await refreshRates();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > 256 * 1024) throw Error();
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (createHash("sha256").update(bytes).digest("hex") !== digest)
      throw Error();
    return decodePricing(bytes, date, new Date().toISOString());
  } catch {
    throw new CliError(
      "untrusted-evidence",
      offline
        ? "Supply a dated copy of the official pricing markdown with its matching SHA-256 on stdin."
        : "Could not verify the official pricing table. Retry the explicit refresh or import a dated copy.",
    );
  }
}

export async function saveComparisonPrices(request: Request, store: Storage) {
  const incoming = validated(await obtainPrices(request));
  if (!incoming.length)
    throw new CliError("untrusted-evidence", "No supported prices found.");
  let added = 0;
  const result = store.write((tx) => {
    const prior = comparisonPrices(tx);
    for (const entry of incoming) {
      const { priceDate, model } = entry;
      const existing = prior.find(
        (row) => row.model === model && row.priceDate === priceDate,
      );
      if (existing) {
        // Replay of the same acquisition retains its original timestamp.
        validated([existing, { ...entry, acquiredAt: existing.acquiredAt }]);
        continue;
      }
      tx.insert(collection, [priceDate, model], entry);
      added++;
    }
  });
  if (result !== "recorded") throw conflict();
  return {
    kind: "comparison-prices",
    added,
    priceDate: incoming[0]!.priceDate,
  };
}
