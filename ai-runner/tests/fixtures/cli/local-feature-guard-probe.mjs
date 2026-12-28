import { basename, join } from "node:path";
import { guard } from "../../../dist/infrastructure/config/local-journal.js";

if (!basename(process.cwd()).startsWith("runner-cli-"))
  throw Error("Disposable repository required.");
try {
  using competitor = guard(
    join(process.cwd(), "repo", ".git", "ai-runner-local"),
  );
  competitor.verify();
  throw Error("Competitor acquired the guard during the transaction.");
} catch (error) {
  if (error.errcode !== 5) throw error;
  process.stdout.write("exclusive");
}
