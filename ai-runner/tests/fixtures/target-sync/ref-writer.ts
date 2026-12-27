import {
  copyFileSync,
  mkdtempSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Include setup and reserve two seconds for recovery assertions and cleanup.
export function writerDeadline(budgetMs = 8000) {
  return Number(process.hrtime.bigint() / 1_000_000n) + budgetMs;
}

type Barrier = { deadline: number; checkpoint: string } & (
  | { interruption: "after-prepare" | "after-cas" }
  | {
      common: string;
      before: string;
      after: string;
      taskPath: string;
      changeTask: boolean;
      genericFailure?: boolean;
      afterRejection?: string | null;
    }
);

export function refWriter(root: string, executable: string, barrier: Barrier) {
  const script =
    "interruption" in barrier ? "interrupted-ref-writer.mjs" : "move-main.mjs";
  const directory = mkdtempSync(join(root, "ref-writer-"));
  const writer = join(directory, "dispatch");
  symlinkSync(executable, join(directory, "git"));
  symlinkSync(process.execPath, join(directory, "node"));
  copyFileSync(
    new URL("./writer-git.mjs", import.meta.url),
    join(directory, "writer-git.mjs"),
  );
  copyFileSync(
    new URL(script, import.meta.url),
    join(directory, "barrier.mjs"),
  );
  writeFileSync(
    join(directory, "barrier.json"),
    JSON.stringify({ executable, ...barrier }),
    { mode: 0o600 },
  );
  writeFileSync(
    writer,
    readFileSync(new URL("./ref-writer.sh", import.meta.url)),
    { mode: 0o700 },
  );
  return writer;
}
