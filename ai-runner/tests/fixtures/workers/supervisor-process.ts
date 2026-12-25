import { startLocalSupervisor } from "../../../src/infrastructure/processes/local-supervisor.js";

const [home, runId, planRef] = process.argv.slice(2);
if (!home || !runId || !planRef || !process.env.FIXTURE_ROOT)
  throw Error("fixture");
const worker = startLocalSupervisor({
  home,
  runId,
  planRef,
  groups: {
    candidate: {
      count: 1,
      handler: new URL("./handler.ts", import.meta.url),
      replay:
        process.env.FIXTURE_TRANSACTIONAL === "yes"
          ? "transactional"
          : "inspect",
    },
  },
  execArgv: process.execArgv,
  handlerEnvironment: process.env,
  pollMs: 15,
  keepOpen: process.env.FIXTURE_KEEP_OPEN === "yes",
  effectTimeoutMs: Number(process.env.FIXTURE_TIMEOUT_MS ?? 10_000),
  stopGraceMs: 50,
  maxAttempts: 2,
});
if (worker.kind !== "started") throw Error(worker.reason);
process.send?.(worker.epoch);
await worker.finished;
process.disconnect?.();
