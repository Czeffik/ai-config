import { baselines } from "./baseline.js";
import { questions } from "./questions.js";
import { recovery } from "./recovery.js";
import { externalUsage } from "./external-usage.js";
import { sync } from "./sync.js";
import { ordinary } from "./ordinary.js";
import { roles } from "./roles.js";
import { outbox } from "./outbox.js";
import { effects } from "./effects.js";
import { attempts } from "./attempts.js";
import {
  claimSupervisor,
  currentRun,
  legacySupervisor,
  plans,
  registerRun,
  type PlanState,
  type Supervisor,
} from "./ledger.js";
import { openStorage, type Storage } from "./storage.js";

export type { Supervisor } from "./ledger.js";

export function openSqliteRunner(home: string) {
  return sqliteRunner(openStorage(home));
}

export function sqliteRunner(store: Storage) {
  return {
    [Symbol.dispose]: store[Symbol.dispose],
    backup: store.backup,
    events: (runId: string) => store.read((tx) => tx.all("event", [runId])),
    outbox: outbox(store),
    externalUsage: externalUsage(store),
    registerRun: (state: PlanState) => registerRun(store, state),
    currentSupervisor: (runId: string) =>
      store.read((tx) => legacySupervisor(tx, runId)),
    claimSupervisor: (runId: string, expected: Supervisor | null) =>
      claimSupervisor(store, runId, expected),
    readRun: (runId: string) => store.read((tx) => currentRun(tx, runId)),
    run: (supervisor: Supervisor) => ({
      outbox: outbox(store, supervisor),
      ...plans(store, supervisor),
      ...baselines(store, supervisor),
      reservations: attempts(store, supervisor),
      effects: effects(store, supervisor),
      roles: roles(store, supervisor),
      ordinary: ordinary(store, supervisor),
      sync: sync(store, supervisor),
      recovery: recovery(store, supervisor),
      questions: questions(store, supervisor),
    }),
  };
}
