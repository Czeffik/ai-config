import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { isDeepStrictEqual } from "node:util";

// Run the actual TypeScript adapter without relying on a prebuilt package.
const source = new URL("../../../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.startsWith(source) &&
      specifier.startsWith(".") &&
      specifier.endsWith(".js")
    ) {
      return next(specifier.slice(0, -3) + ".ts", context);
    }
    return next(specifier, context);
  },
});
const { LocalGit } = await import("../../../src/infrastructure/git/index.ts");
const [job] = await once(process, "message");
const { worktree: worker } = job.candidate;
const exactIntent = {
  id: job.id,
  kind: "advance",
  integration: job.integration,
  candidate: job.candidate,
  update: job.prepared.update,
};
const git = new LocalGit({
  ...job.options,
  authority: {
    custody(worktree) {
      const owned = [job.integration, worker].some((claim) =>
        isDeepStrictEqual(claim, worktree),
      );
      const row = owned
        ? {
            worktree,
            state: "linked",
            gitCommonDirectory: job.options.gitCommonDirectory,
          }
        : null;
      return { path: row, ref: row };
    },
    use: (worktree) => (worktree.id === worker.id ? "exited" : "idle"),
    async record(intent) {
      if (!isDeepStrictEqual(intent, exactIntent)) return "conflict";
      writeFileSync(job.intentPath, JSON.stringify(intent), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      const released = once(process, "message");
      process.send({ status: "reserved", pid: process.pid });
      const [command] = await released;
      return command === "advance" ? "recorded" : "conflict";
    },
    intent: (id) =>
      id === job.id ? JSON.parse(readFileSync(job.intentPath, "utf8")) : null,
    integration: () => null,
    cleanupSuccessor: () => null,
    removalCompletion: () => null,
    async resumeCleanup() {
      return "conflict";
    },
  },
});
const receipt = await git.advance(
  job.id,
  job.integration,
  job.candidate,
  job.prepared,
);
writeFileSync(job.receiptPath, JSON.stringify(receipt), {
  flag: "wx",
  mode: 0o600,
  flush: true,
});
process.disconnect();
