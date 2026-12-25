import {
  decideDelivery,
  recordDelivery,
} from "../../../src/domain/coordination/delivery.js";
import {
  openSqliteRunner,
  type Supervisor,
} from "../../../src/infrastructure/sqlite/index.js";

const [home, epochJson, commandJson] = process.argv.slice(2);
if (!home || !epochJson || !commandJson) throw Error("fixture arguments");
const epoch = JSON.parse(epochJson) as Supervisor;
const command = JSON.parse(commandJson) as Parameters<typeof decideDelivery>[0];
using store = openSqliteRunner(home);
const facts = store.outbox.facts(command);
if (!facts || decideDelivery(command, facts).kind !== "eligible")
  throw Error("fixture delivery");
const scope = store.run(epoch);
const port = scope.outbox.port(command, {
  changes: [{ key: "blocked", previous: null, value: { lostFence: true } }],
  followUps: [{ id: "stale-follow-up", payload: {} }],
});
process.send?.("prepared");
const message = await new Promise((resolve) =>
  process.once("message", resolve),
);
if (message !== "apply") throw Error("fixture command");
const result = await recordDelivery(command, facts, port);
await new Promise<void>((resolve, reject) =>
  process.send?.(result, (error) => (error ? reject(error) : resolve())),
);
process.disconnect?.();
