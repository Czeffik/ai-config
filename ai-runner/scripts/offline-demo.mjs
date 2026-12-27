import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

const application = resolve(import.meta.dirname, "..");
const vitest = join(application, "node_modules/vitest/vitest.mjs");
const exercise = "tests/component/delivery/offline-demo.test.ts";
const docker = "/usr/local/bin/docker";
const image =
  "sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a";
const platform = "linux/arm64";
const systemPath = "/usr/bin:/bin";
const marker = "AI_RUNNER_DEMO_RESULT=";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function checkDependencies() {
  try {
    const manifest = readJson(join(application, "package.json"));
    const packages = readJson(join(application, "package-lock.json")).packages;
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      const folder = `node_modules/${name}`;
      const installed = readJson(join(application, folder, "package.json"));
      if (installed.version !== packages[folder]?.version)
        throw Error("A dependency version differs from the lockfile.");
    }
    accessSync(vitest, constants.R_OK);
    accessSync(
      join(application, "node_modules/typescript/bin/tsc"),
      constants.R_OK,
    );
  } catch {
    throw Error(
      "Install the locked dependencies from the checkout root with npm --prefix ai-runner ci.",
    );
  }
}

function findDockerSocket() {
  try {
    accessSync(docker, constants.X_OK);
  } catch {
    throw Error(`Make the approved local Docker CLI available at ${docker}.`);
  }
  const desktopSocket = join(userInfo().homedir, ".docker/run/docker.sock");
  const systemSocket = "/var/run/docker.sock";
  for (const path of [desktopSocket, systemSocket]) {
    if (statSync(path, { throwIfNoEntry: false })?.isSocket()) return path;
  }
  throw Error(
    `Start local Docker and make its Unix socket available at ${desktopSocket} or ${systemSocket}.`,
  );
}

function checkImage(socket, home) {
  const inspect = spawnSync(
    docker,
    [
      "--host",
      `unix://${socket}`,
      "--config",
      home,
      "image",
      "inspect",
      "--format",
      "{{.Id}} {{.Os}}/{{.Architecture}}",
      image,
    ],
    {
      cwd: home,
      env: { HOME: home, PATH: systemPath },
      encoding: "utf8",
      timeout: 5_000,
      killSignal: "SIGKILL",
    },
  );
  if (inspect.error?.code === "ETIMEDOUT")
    throw Error(
      `Local Docker did not respond within five seconds at ${socket}. Check that it is running and retry.`,
    );
  if (
    inspect.status !== 0 ||
    inspect.stdout.trim() !== `${image} ${platform}`
  ) {
    throw Error(
      `Confirm local Docker access at ${socket} and that the approved ${platform} fixture image ${image} is already present.`,
    );
  }
}

function verifyExercise(reportPath, markers) {
  let report;
  try {
    report = readJson(reportPath);
  } catch {
    throw Error("Vitest did not write the exercise result.");
  }
  if (
    report?.success !== true ||
    report.numTotalTests !== 1 ||
    report.numPassedTests !== 1 ||
    report.numPendingTests !== 0 ||
    report.numTodoTests !== 0 ||
    report.testResults?.length !== 1 ||
    report.testResults[0].name !== join(application, exercise)
  ) {
    throw Error("Expected the offline exercise to pass with no skipped cases.");
  }

  const root = markers.length === 1 ? markers[0].slice(marker.length) : "";
  const info = isAbsolute(root) && lstatSync(root, { throwIfNoEntry: false });
  if (
    !info ||
    !info.isDirectory() ||
    (info.mode & 0o7777) !== 0o700 ||
    info.uid !== process.getuid()
  ) {
    throw Error(
      "The offline exercise did not confirm one private retained result directory.",
    );
  }
  const resolvedRoot = realpathSync(root);
  const temporaryHome = realpathSync(dirname(reportPath));
  if (
    resolvedRoot === temporaryHome ||
    resolvedRoot.startsWith(`${temporaryHome}${sep}`)
  )
    throw Error("The exercise result is inside the temporary launcher home.");
  return root;
}

function runExercise(scenario, socket, home) {
  const reportPath = join(home, "vitest.json");
  console.log(
    `Running the ${scenario} demo with scripted model turns and real Docker checks. Results may take a minute or two.`,
  );
  const run = spawnSync(
    process.execPath,
    [
      vitest,
      "run",
      exercise,
      "--config",
      "vitest.config.ts",
      "--maxWorkers=1",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${reportPath}`,
      "--no-color",
      "--no-cache",
    ],
    {
      cwd: application,
      env: {
        HOME: home,
        PATH: `${dirname(process.execPath)}:${systemPath}`,
        AI_RUNNER_DEMO_SCENARIO: scenario,
        AI_RUNNER_CHECKS_DOCKER: "1",
        AI_RUNNER_CHECKS_IMAGE: image,
        AI_RUNNER_CHECKS_DOCKER_EXECUTABLE: docker,
        AI_RUNNER_CHECKS_DOCKER_SOCKET: socket,
      },
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  const lines = (run.stdout ?? "").split(/\r?\n/);
  process.stdout.write(
    lines.filter((line) => !line.startsWith(marker)).join("\n"),
  );
  process.stderr.write(run.stderr ?? "");
  if (run.status !== 0)
    throw Error("The offline exercise failed. See the Vitest output above.");
  return verifyExercise(
    reportPath,
    lines.filter((line) => line.startsWith(marker)),
  );
}

function main(scenario) {
  if (
    !["--doctor", "blocked", "correction"].includes(scenario) ||
    process.argv.length !== 3
  )
    throw Error("Use bin/ai-runner-demo to select an offline exercise.");
  checkDependencies();
  const socket = findDockerSocket();
  const home = mkdtempSync(join(tmpdir(), "ai-runner-demo-launch-"));
  let root;
  try {
    checkImage(socket, home);
    if (scenario === "--doctor") {
      console.log(
        `Offline exercise prerequisites are ready (Node ${process.version}, local Docker ${platform}).`,
      );
      return;
    }
    root = runExercise(scenario, socket, home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  console.log(`${marker}${root}`);
}

try {
  main(process.argv[2]);
} catch (error) {
  console.error(`ai-runner-demo: ${error.message}`);
  process.exitCode = 2;
}
