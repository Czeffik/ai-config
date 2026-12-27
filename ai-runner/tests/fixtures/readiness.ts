import { lstatSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

export function markerExists(path: string) {
  const marker = lstatSync(path, { throwIfNoEntry: false });
  if (!marker) return false;
  if (!marker.isFile()) throw Error("Expected a regular marker file: " + path);
  return true;
}

// The producer must still be running when the barrier is observed.
// Only an explicitly pending observation warrants another poll.
export async function waitForEvidence(
  label: string,
  producer: Promise<unknown>,
  deadline: AbortSignal,
  ready: (signal: AbortSignal) => boolean | Promise<boolean>,
) {
  const stopped = new AbortController();
  void producer.then(
    () => stopped.abort(Error("Producer finished before " + label)),
    (error: unknown) => stopped.abort(error),
  );
  const signal = AbortSignal.any([deadline, stopped.signal]);
  try {
    for (;;) {
      signal.throwIfAborted();
      const observed = await ready(signal);
      signal.throwIfAborted();
      if (observed) return;
      await setTimeout(50, undefined, { signal });
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}
