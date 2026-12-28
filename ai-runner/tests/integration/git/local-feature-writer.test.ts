import { test, expect } from "vitest";
import {
  allocate,
  reopenTask,
  writerStatus,
} from "../../../src/infrastructure/config/local-feature-state.js";
import { counterFeature } from "../../fixtures/cli/local-feature.js";

test("the task guard excludes recovery while a writer remains active", (ctx) => {
  // given: an admitted local writer
  const f = counterFeature(ctx);
  using active = allocate(f.input, () => {});
  // when: a peer requests recovery
  const id = active.state.reservation.taskId;
  expect(() => reopenTask(f.store, id)).toThrow();
  // then: the owner can still verify the original reservation
  expect(writerStatus(active.state.writerPid)).toBe("active");
  expect(writerStatus(-1)).toBe("unknown");
  expect(writerStatus(null)).toBe("stopped");
  active.verify();
});

test("discovery differentiates a running role from a stopped writer's uncertain call", async (ctx) => {
  // given: a role call recorded by a local writer
  const { summary } =
    await import("../../../src/infrastructure/config/local-feature-state.js");
  const { localTaskText } =
    await import("../../../src/interfaces/cli/local-feature.js");
  const f = counterFeature(ctx);
  using task = allocate(f.input, () => {});
  task.save({ active: { role: "analyst", taskId: "repository" } });
  // when: the same checkpoint outlives the writer
  const active = summary(task.state);
  const interrupted = summary({ ...task.state, writerPid: null });
  // then: only the abandoned call prompts recovery
  expect(active.pending).not.toContain("recovery");
  expect(interrupted.pending).toContain("recovery");
  expect(localTaskText(active)).toContain("Active: analyst");
  expect(localTaskText(interrupted)).toContain("Unresolved: analyst");
});
