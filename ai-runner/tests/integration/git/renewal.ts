import type { Context } from "../../../src/infrastructure/config/execution.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import type { openStorage } from "../../../src/infrastructure/sqlite/storage.js";

export async function withTask<T>(
  store: ReturnType<typeof openStorage>,
  operator: string,
  ref: string,
  operation: (c: Context) => Promise<T>,
) {
  const result = await withLocalRun(store.home, "task", (ports, epoch) =>
    operation({
      store,
      run: () => store.read((tx) => currentRun(tx, "task")!),
      ports,
      epoch,
      operator,
      ref,
    } as Context),
  );
  if (result.kind !== "completed") throw Error(result.reason);
  return result.value;
}
