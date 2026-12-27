import { expect, it } from "vitest";
import type { CodexObservation } from "../../../src/infrastructure/codex/adapter.js";
import { createLocalTelemetry } from "../../../src/infrastructure/observability/local.js";
import { captureSinks } from "../../fixtures/observability/sinks.js";

it("reports model outcomes through the diagnostic sinks without provider payloads", async (context) => {
  // given: isolated Pino and OpenTelemetry sinks and the SDK's static outcomes
  const capture = captureSinks(context);
  const telemetry = capture.instance(
    createLocalTelemetry({ key: Buffer.alloc(32, 23), ...capture.sinks }),
  );
  const outcomes = {
    completed: true,
    blocker: true,
    failed: true,
    cancelled: true,
    disconnected: true,
    unknown: true,
    timeout: true,
    "output-limit": true,
    "not-started": true,
  } satisfies Record<CodexObservation["kind"], true>;
  const kinds = Object.keys(outcomes);
  const privateText = "PRIVATE_PROVIDER_PAYLOAD";

  // when: model operations return outcomes and an unrecognized provider label
  for (const kind of kinds) {
    const observation = { kind, reason: privateText };
    expect(
      await telemetry.observe(
        "model",
        { runId: "private-run" },
        () => observation,
      ),
    ).toBe(observation);
  }
  await telemetry.observe("model", { runId: "private-run" }, () => ({
    kind: privateText,
  }));
  await telemetry.observe("model", { runId: "private-run" }, () => "timeout");
  await telemetry.observe("process", { runId: "private-run" }, () => ({
    kind: "timeout",
  }));

  // then: only the bounded outcomes cross the diagnostics boundary
  const expected = [...kinds, "ok", "ok", "ok"];
  await capture.until(
    () =>
      capture.logs.length === expected.length &&
      capture.metrics.length === 2 * expected.length &&
      capture.spans.length === expected.length,
  );
  expect(capture.logs).toEqual(
    expected.map((result) => expect.objectContaining({ result })),
  );
  expect(
    capture.metrics
      .filter(({ instrument }) => instrument === "runner.boundary.calls")
      .map(({ attributes }) => attributes.result),
  ).toEqual(expected);
  expect(capture.spans.map(({ attributes }) => attributes.result)).toEqual(
    expected,
  );
  expect(
    JSON.stringify([capture.logs, capture.metrics, capture.spans]),
  ).not.toContain(privateText);
});
