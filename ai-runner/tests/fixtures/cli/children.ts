import type { TestContext } from "vitest";

// A Vitest deadline signals cancellation but can leave the test body running.
// Keep this worker through the body's asynchronous cleanup on that path.
export function joinCleanup({ onTestFinished, task }: TestContext) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  onTestFinished(() => done);
  return {
    deadline: performance.now() + task.timeout,
    [Symbol.dispose]: finish,
  };
}
