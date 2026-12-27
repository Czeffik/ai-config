import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
const executable =
  process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker";
const socket =
  process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock";

if (!image || !/^sha256:[0-9a-f]{64}$/.test(image))
  throw Error(
    "Set AI_RUNNER_CHECKS_IMAGE to the immutable ID of the local checker image.",
  );
if (!isAbsolute(executable) || !isAbsolute(socket))
  throw Error("Supply absolute paths for the Docker executable and socket.");

const home = mkdtempSync(join(tmpdir(), "runner-image-"));
try {
  const id = execFileSync(
    executable,
    [
      "--host",
      `unix://${socket}`,
      "--config",
      home,
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      image,
    ],
    {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 2_000,
      killSignal: "SIGKILL",
    },
  );
  if (id.trim() !== image) throw Error("The local checker image ID changed.");
} finally {
  rmSync(home, { recursive: true, force: true });
}
