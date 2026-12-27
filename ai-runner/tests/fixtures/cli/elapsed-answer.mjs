import { renameSync, writeFileSync } from "node:fs";
import { openStorage } from "../../../dist/infrastructure/sqlite/storage.js";
import { submitOperatorAnswer } from "../../../dist/infrastructure/processes/operator-answers.js";

const [, , home, request, marker] = process.argv;
using ledger = openStorage(home, "existing");
const decision = JSON.parse(request);
const submitted = submitOperatorAnswer(ledger, decision);
const original = ledger.read((tx) =>
  tx.get("operator-answer-pending", [decision.runId]),
);

// Advance only this submitter's clock. Signal the first real receipt poll
// after the jump, while the foreground is still holding the decision.
const elapsed = Date.now() + 121_000;
Date.now = () => elapsed;
const read = ledger.read;
ledger.read = (operation) => {
  const result = read(operation);
  ledger.read = read;
  // A visible marker must always contain the whole request.
  writeFileSync(marker + ".tmp", JSON.stringify(original));
  renameSync(marker + ".tmp", marker);
  return result;
};
console.log(JSON.stringify(await submitted));
