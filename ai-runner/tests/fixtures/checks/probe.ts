import { spawn } from "node:child_process";

// A deadline or early checker exit must also stop the daemon query.
// Wait for close even when cancellation is delivered first as an error.
export function probeRunning(
  executable: string,
  socket: string,
  root: string,
  name: string,
  signal: AbortSignal,
) {
  return new Promise<boolean>((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "--host",
        "unix://" + socket,
        "--config",
        root,
        "ps",
        "--filter",
        "name=^/?" + name + "$",
        "--format",
        "{{.Names}}",
      ],
      {
        env: { HOME: root, PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "pipe", "ignore"],
        signal,
        timeout: 5000,
        killSignal: "SIGKILL",
      },
    );
    let output = "";
    let failure: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", (error) => {
      failure = error;
    });
    child.once("close", (code, killedBy) => {
      if (failure) return reject(failure);
      if (code !== 0)
        return reject(
          Error("Docker probe query failed: " + (killedBy ?? code)),
        );
      if (!output) return resolve(false);
      if (output.trim() !== name)
        return reject(Error("Unexpected checker probe name"));
      resolve(true);
    });
  });
}
