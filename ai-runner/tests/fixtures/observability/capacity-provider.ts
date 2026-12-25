import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { workerData } from "node:worker_threads";
import {
  createNoopMeter,
  type Context,
  type MetricAttributes,
} from "@opentelemetry/api";
import type { ProviderWriter } from "../../../src/infrastructure/observability/providers.js";

export function createMeterProvider(write: ProviderWriter) {
  const ready = join(dirname(workerData.file), "ready");
  appendFileSync(ready, "1");
  return {
    getMeter() {
      return Object.assign(createNoopMeter(), {
        createCounter(instrument: string, options: { unit: string }) {
          return {
            add(value: number, attributes: MetricAttributes, source: Context) {
              write(source, {
                instrument,
                value,
                unit: options.unit,
                attributes,
              });
              appendFileSync(ready + ".done", "1");
            },
          };
        },
      });
    },
  };
}
