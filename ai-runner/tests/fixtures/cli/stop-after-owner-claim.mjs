import { Database } from "node:sqlite";

// The recovery CLI's first transaction commits exclusive writer custody.
const exec = Database.prototype.exec;
Database.prototype.exec = function (sql) {
  const result = exec.call(this, sql);
  if (sql === "COMMIT") process.kill(process.pid, "SIGKILL");
  return result;
};
