import { spawn } from "node:child_process";
import { writeFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

// The synthetic client and Node check can outlive a closed PTY because the
// runner starts them in separate groups. Give both the same cancellation
// signal and wait for their exit markers before allowing workspace disposal.
async function closeFixture(home: string) {
  writeFileSync(join(home, "terminal.closed"), "");
  const deadline = performance.now() + 2000;
  while (
    readdirSync(home).some((path) => {
      const match = /^terminal\.active-(\d+)$/.exec(path);
      if (!match) return false;
      try {
        return process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        throw error;
      }
    })
  ) {
    if (performance.now() > deadline)
      throw Error("Terminal fixture child did not exit.");
    await delay(15);
  }
}

export async function approveProjectRun(
  fixture: { repo: string; home: string; root: string },
  request: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  writeFileSync(
    join(fixture.home, "terminal.cjs"),
    `
const fs=require("node:fs");
const marker=__dirname+"/terminal.active-"+process.pid;
function check(){
 if(!fs.existsSync(__dirname)||fs.existsSync(__dirname+"/terminal.closed"))process.exit(1);
}
fs.writeFileSync(marker,"");
process.on("exit",()=>fs.rmSync(marker,{force:true}));
check();
setInterval(check,25).unref();
`,
  );
  const command = [
    resolve(import.meta.dirname, "../../../bin/ai-runner"),
    "task",
    "run",
    request,
    "--live",
    "--trust-project",
  ];
  const scriptArgs =
    process.platform === "darwin"
      ? ["/dev/null", ...command]
      : [
          "-c",
          `exec ${command.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(" ")}`,
          "/dev/null",
        ];
  // BSD script needs a Unix pipe for redirected stdin. Node supplies a socket.
  const child = spawn(
    "/bin/bash",
    [
      "-c",
      'exec "$@" < <(exec /bin/cat)',
      "project-terminal",
      "/usr/bin/script",
      "-qe",
      ...scriptArgs,
    ],
    {
      cwd: fixture.repo,
      env: {
        PATH: process.env.PATH,
        HOME: fixture.home,
        TMPDIR: fixture.root,
        NODE_OPTIONS:
          "--import=" + new URL("./project-offline.mjs", import.meta.url).href,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      signal,
      timeout: 35_000,
      killSignal: "SIGKILL",
    },
  );
  const result = new Promise<{
    status: number | null;
    output: string;
    approvalCode: string | undefined;
  }>((resolve, reject) => {
    let transcript = "";
    let diagnostic = "";
    let approvalCode: string | undefined;
    let error: Error | undefined;
    child.on("error", (cause) => {
      error = cause;
    });
    child.stdin.on("error", (cause) => {
      error = cause;
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      transcript += chunk;
      if (approvalCode) return;
      const output = stripVTControlCharacters(transcript);
      if (
        !output.includes(
          "Type the approval code to approve, or Enter to save and exit: ",
        )
      )
        return;
      approvalCode = /^Approval code: ([a-f0-9]{12})\r?$/m.exec(output)?.[1];
      if (approvalCode) child.stdin.write(approvalCode + "\n");
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      diagnostic += chunk;
    });
    // The stdin forwarder exits when its input closes.
    child.once("exit", () => child.stdin.destroy());
    child.once("close", (status, killedBy) => {
      const output = stripVTControlCharacters(
        transcript + diagnostic,
      ).replaceAll("\r", "");
      if (error || killedBy) {
        reject(
          Error(
            `Project terminal stopped (${error?.message ?? killedBy})\n${output}`,
            { cause: error },
          ),
        );
      } else {
        resolve({ status, output, approvalCode });
      }
    });
  });
  try {
    return await result;
  } finally {
    await closeFixture(fixture.home);
  }
}
