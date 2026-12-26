import { createRequire, syncBuiltinESMExports } from "node:module";

const threads = createRequire(import.meta.url)("node:worker_threads");
const Worker = threads.Worker;
threads.Worker = class {
  constructor(entry, options) {
    if (!options.workerData?.signal) return new Worker(entry, options);
  }
  on() {
    throw Error("Fixture telemetry unavailable");
  }
};
syncBuiltinESMExports();
