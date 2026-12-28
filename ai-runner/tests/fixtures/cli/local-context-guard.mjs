import child from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

// A fresh built CLI may consult only system Git. Any attempted provider,
// Docker or unrelated private input access fails the child immediately.
function forbidden() {
  process.stderr.write("Preview attempted a forbidden fixture effect.\n");
  process.exit(113);
}
for (const name of ["spawnSync", "execFileSync"]) {
  const original = child[name];
  child[name] = function (file, ...args) {
    if (
      file !== process.env.AI_RUNNER_FIXTURE_SYSTEM_GIT &&
      file !== "/usr/bin/xcrun"
    )
      forbidden();
    return original.call(this, file, ...args);
  };
}
for (const name of ["spawn", "exec", "execSync", "execFile", "fork"])
  child[name] = forbidden;
for (const name of [
  "readFileSync",
  "openSync",
  "lstatSync",
  "statSync",
  "realpathSync",
  "accessSync",
  "existsSync",
  "readdirSync",
  "readlinkSync",
]) {
  const original = fs[name];
  fs[name] = function (path, ...args) {
    if (
      String(path).startsWith(join(process.env.HOME, ".codex")) ||
      String(path).startsWith(join(process.env.HOME, ".docker")) ||
      String(path).startsWith(join(process.env.HOME, ".local")) ||
      String(path) === "/var/run/docker.sock"
    )
      forbidden();
    return original.call(this, path, ...args);
  };
}
net.Socket.prototype.connect = forbidden;
http.request = https.request = globalThis.fetch = forbidden;
syncBuiltinESMExports();
