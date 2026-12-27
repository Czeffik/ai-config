import { execFileSync } from "node:child_process";
import { Database } from "node:sqlite";

const [, entry, , home, , operation] = process.argv;
const probe = new Database(":memory:");
const statements = Object.getPrototypeOf(probe.prepare("SELECT 1"));
const { get, all } = statements;
probe.close();

// Let the real CLI read run state, then have an independent CLI commit a
// question and its event before the inspector reads any more facts.
function duringRunRead(method) {
  return function (...args) {
    const result = method.apply(this, args);
    if (args[0] === "run") {
      statements.get = get;
      statements.all = all;
      execFileSync(
        process.execPath,
        [
          entry,
          "--home",
          home,
          "--json",
          "ask",
          "task",
          `during-${operation}`,
          "--consequence",
          "Work needs an owner decision",
          "--recommendation",
          "Hold",
          "--authorize",
        ],
        { timeout: 5000 },
      );
    }
    return result;
  };
}

statements.get = duringRunRead(get);
statements.all = duringRunRead(all);
