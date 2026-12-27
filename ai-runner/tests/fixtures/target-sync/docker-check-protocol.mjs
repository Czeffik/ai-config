import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

const [directory, , , , config, resource, operation, ...args] =
  process.argv.slice(2);
appendFileSync(
  `${directory}/calls`,
  JSON.stringify([resource, operation, ...args]) + "\n",
);
if (resource === "image" && operation === "inspect") {
  if (existsSync(join(config, "cancel-image-inspect"))) {
    process.kill(process.ppid, "SIGTERM");
    await delay(5_000);
    throw Error("Cancelled image inspection was not stopped");
  }
  console.log(
    JSON.stringify({ Id: args.at(-1), Os: "linux", Config: { Volumes: null } }),
  );
} else if (resource !== "container") {
  throw Error("Unexpected checker command");
} else if (operation === "create") {
  const name = args[args.indexOf("--name") + 1];
  const id = createHash("sha256").update(name).digest("hex");
  const phase = args.includes("ai-runner.check-phase=probe")
    ? "probe"
    : "submitted";
  const image =
    args[
      args.findIndex((value) => value.startsWith("ai-runner.check-phase=")) + 1
    ];
  writeFileSync(
    `${directory}/${id}`,
    JSON.stringify({ name, phase, image, status: "created" }),
  );
  console.log(id);
} else if (operation === "ls") {
  const id = args.find((value) => value.startsWith("id="))?.slice(3);
  if (!id) throw Error("Missing scoped removal filter");
  if (existsSync(`${directory}/${id}`)) console.log(id);
} else {
  const id = args.find((value) => /^[a-f0-9]{64}$/.test(value));
  const path = `${directory}/${id}`;
  const info = JSON.parse(readFileSync(path, "utf8"));
  switch (operation) {
    case "inspect":
      console.log(
        JSON.stringify({
          Id: id,
          Name: "/" + info.name,
          Image: info.image,
          Mounts: [],
          Config: {
            User: "65532:65532",
            Labels: { "ai-runner.check-owner": info.name },
          },
          HostConfig: {
            Privileged: false,
            ReadonlyRootfs: true,
            NetworkMode: "none",
            IpcMode: "private",
            CapDrop: ["ALL"],
            SecurityOpt: ["no-new-privileges"],
            Binds: null,
            Devices: null,
            Tmpfs: { "/candidate": "rw", "/tmp": "rw" },
          },
          State: {
            Status: info.status,
            Running: info.status === "running",
            OOMKilled: false,
            ExitCode: 0,
            Error: "",
          },
        }),
      );
      break;
    case "start":
      info.status = info.phase === "probe" ? "running" : "exited";
      writeFileSync(path, JSON.stringify(info));
      if (args.includes("--attach")) {
        readFileSync(0);
        process.stdout.write(Buffer.from([0]));
      }
      break;
    case "exec":
      if (args.includes("--interactive")) readFileSync(0);
      if (args.includes("--user")) {
        process.stdout.write("Refund behavior observed.\n");
      } else if (args.includes("--workdir=/candidate")) {
        const advance = join(directory, "advance-main");
        if (existsSync(advance)) {
          const { repository, commit } = JSON.parse(
            readFileSync(advance, "utf8"),
          );
          unlinkSync(advance);
          execFileSync(
            "/usr/bin/git",
            ["-c", "core.hooksPath=/dev/null", "merge", "--ff-only", commit],
            {
              cwd: repository,
              env: {
                HOME: directory,
                PATH: "/usr/bin:/bin",
                GIT_CONFIG_GLOBAL: "/dev/null",
                GIT_CONFIG_NOSYSTEM: "1",
              },
              timeout: 5000,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
        }
        const payload = Buffer.from(
          existsSync(join(directory, "fail-probe"))
            ? '{"refundCents":0}\n'
            : '{"refundCents":10000}\n',
        );
        const header = Buffer.alloc(6);
        header.writeUInt32BE(payload.length, 2);
        process.stdout.write(Buffer.concat([header, payload]));
      }
      break;
    case "rm":
      unlinkSync(path);
      break;
    default:
      throw Error(`Unexpected container command ${operation}`);
  }
}
