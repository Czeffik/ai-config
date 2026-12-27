import { once } from "node:events";
import {
  openSqliteRunner,
  type Supervisor,
} from "../../../src/infrastructure/sqlite/index.js";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import { fixture } from "../../unit/delivery/fixtures.js";

const home = process.argv[2]!;
const fence = JSON.parse(process.argv[3]!) as Supervisor;
const attemptId = process.argv[4]!;
const store = openSqliteRunner(home);
process.once("disconnect", () => process.exit(1));
process.send?.("open");
process.once("message", async () => {
  const port = store.run(fence).reservations;
  const result = await reserveStart(
    { ...fixture(), attemptId },
    {
      ...port,
      async apply(intent) {
        process.send?.("ready");
        await once(process, "message");
        return port.apply(intent);
      },
    },
  );
  process.send?.(result);
  // Simulate external work after the reservation. The parent terminates this
  // process before cleanup and opens its own writer while this one is waiting.
  process.on("message", () => {});
});
