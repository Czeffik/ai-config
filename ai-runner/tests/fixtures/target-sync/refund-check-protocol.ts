import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

export function refundCheckProtocol(
  writeExecutable: (
    path: string,
    script: string,
    options: { mode: number },
  ) => void = writeFileSync,
) {
  using setup = new DisposableStack();
  const { path: directory } = setup.use(
    mkdtempDisposableSync(join(tmpdir(), "runner-check-protocol-")),
  );
  const docker = join(directory, "docker");
  const stub = fileURLToPath(
    new URL("./docker-check-protocol.mjs", import.meta.url),
  );
  const history = join(directory, "calls");
  writeFileSync(history, "", { mode: 0o600 });
  writeExecutable(
    docker,
    `#!/bin/sh\nexec ${[process.execPath, stub, directory].map(quote).join(" ")} "$@"\n`,
    { mode: 0o700 },
  );
  const protocol = {
    image: "sha256:" + "b".repeat(64),
    docker,
    socket: join(directory, "unused.sock"),
    failProbe: () => writeFileSync(join(directory, "fail-probe"), ""),
    advanceMainDuringProbe: (repository: string, commit: string) =>
      writeFileSync(
        join(directory, "advance-main"),
        JSON.stringify({ repository, commit }),
      ),
    calls: () =>
      readFileSync(history, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line): string[] => JSON.parse(line)),
  };
  const cleanup = setup.move();
  return { ...protocol, [Symbol.dispose]: () => cleanup.dispose() };
}
