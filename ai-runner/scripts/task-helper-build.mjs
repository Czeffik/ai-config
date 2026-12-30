import { createHash } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/u, "");
const root = dirname(app);
const shell = "bin/ai-runner";
const helper = "bin/ai-runner-task";
const bootstrap = "ai-runner/scripts/task-helper-build.mjs";
const entry = "ai-runner/dist/infrastructure/config/project-operator.js";
const receipt = join(app, "dist/task-helper.bind");
const manifest = join(app, "dist/task-helper.manifest");
const paths = [
  shell,
  helper,
  bootstrap,
  "config/models.json",
  "config/agent-tiers.md",
  "rules/commits.md",
  "ai-runner/.nvmrc",
  "ai-runner/package.json",
  "ai-runner/package-lock.json",
];
const searchPath = "/usr/bin:/bin";
const uid = process.getuid();
const checked = new Set();

function trusted(path, directory) {
  if (directory && checked.has(path)) return;
  const info = lstatSync(path);
  const owner = info.uid === 0 || info.uid === uid;
  const stickyRoot = directory && info.uid === 0 && (info.mode & 0o1000) !== 0;
  if (
    !owner ||
    ((info.mode & 0o022) !== 0 && !stickyRoot) ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
  )
    throw Error("A launcher input has unverifiable ownership or permissions.");
  const parent = dirname(path);
  if (parent !== path) trusted(parent, true);
  if (directory) checked.add(path);
}

const digest = (value) => createHash("sha256").update(value).digest("hex");
function fingerprint(path) {
  trusted(path, false);
  const fd = openSync(path, "r");
  const hash = createHash("sha256");
  const block = Buffer.allocUnsafe(256 * 1024);
  try {
    for (let count; (count = readSync(fd, block)) > 0;)
      hash.update(block.subarray(0, count));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function files(path) {
  trusted(path, true);
  return readdirSync(path, { withFileTypes: true }).flatMap((item) => {
    const child = join(path, item.name);
    if (item.isDirectory()) return files(child);
    // Build receipts are generated from the inventory, never part of it.
    if (child === receipt || child === manifest) return [];
    if (!item.isFile())
      throw Error("An installed dependency contains a link or special file.");
    return relative(root, child);
  });
}

function inventory() {
  const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
  const dependencies = Object.entries(lock.packages).flatMap(([name, item]) => {
    if (
      !name ||
      item.dev ||
      item.os?.includes(`!${process.platform}`) ||
      (item.os?.some((os) => !os.startsWith("!")) &&
        !item.os.includes(process.platform)) ||
      item.cpu?.includes(`!${process.arch}`) ||
      (item.cpu?.some((cpu) => !cpu.startsWith("!")) &&
        !item.cpu.includes(process.arch))
    )
      return [];
    if (
      !/^node_modules\/(?:[A-Za-z0-9@_.-]+\/)*[A-Za-z0-9@_.-]+$/u.test(name) ||
      name.split("/").some((part) => part === "." || part === "..")
    )
      throw Error("Unverifiable package lock path.");
    const path = join(app, name);
    const local = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    if (local.version !== item.version)
      throw Error("Installed dependencies do not match the lockfile.");
    return files(path);
  });
  return [
    ...new Set([...paths, ...files(join(app, "dist")), ...dependencies]),
  ].sort();
}

function validateNode() {
  const node = realpathSync(process.execPath);
  trusted(node, false);
  if (
    !node.endsWith("/node") ||
    /[\r\n]/u.test(node) ||
    process.versions.node !== readFileSync(join(app, ".nvmrc"), "utf8").trim()
  )
    throw Error("Use the Node patch pinned in ai-runner/.nvmrc.");
  return node;
}

function readOnlyWrite(path, content) {
  const tmp = `${path}.${process.pid}`;
  writeFileSync(tmp, content, { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}

function recordBuild() {
  const node = validateNode();
  const members = Object.fromEntries(
    inventory().map((name) => [name, fingerprint(join(root, name))]),
  );
  if (!members[entry]) throw Error("The compiled task entry is missing.");
  const manifestText = JSON.stringify({ members });
  readOnlyWrite(manifest, manifestText);
  readOnlyWrite(
    receipt,
    [
      "ai-runner-task-1",
      node,
      fingerprint(node),
      members[shell],
      members[helper],
      members[bootstrap],
      digest(manifestText),
      "",
    ].join("\n"),
  );
}

function verifyBuild(expected, mode) {
  if (
    !/^[a-f0-9]{64}$/u.test(expected ?? "") ||
    (mode !== "inspect" && mode !== "owner") ||
    process.execArgv.join(" ") !== "--no-global-search-paths" ||
    process.env.PATH !== searchPath ||
    Object.keys(process.env).some(
      (name) =>
        !["PATH", "HOME", "LC_ALL", "__CF_USER_TEXT_ENCODING"].includes(name),
    )
  )
    throw Error("Unverified launcher invocation.");
  const node = validateNode();
  trusted(receipt, false);
  trusted(manifest, false);
  const manifestText = readFileSync(manifest, "utf8");
  if (digest(manifestText) !== expected)
    throw Error("The build manifest changed.");
  const { members } = JSON.parse(manifestText);
  const names = Object.keys(members);
  if (
    !Object.hasOwn(members, entry) ||
    paths.some((name) => !Object.hasOwn(members, name))
  )
    throw Error("The installed build inventory is incomplete.");
  const verified = new Set();
  function verifyMember(name) {
    if (!verified.has(name)) {
      if (
        !Object.hasOwn(members, name) ||
        fingerprint(join(root, name)) !== members[name]
      )
        throw Error(
          "A launcher, installed dependency or build member changed.",
        );
      verified.add(name);
    }
  }
  // Pin build files and module resolution metadata up front. Verify executable
  // dependency files at the loader boundary. A dependency's unused platform
  // executables never enter this project-task process.
  for (const name of names)
    if (
      !name.startsWith("ai-runner/node_modules/") ||
      name.endsWith("/package.json")
    )
      verifyMember(name);
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith("node:")) return nextLoad(url, context);
      if (!url.startsWith("file:")) throw Error("Unverified module URL.");
      verifyMember(relative(root, fileURLToPath(url)));
      return nextLoad(url, context);
    },
  });
  const launcher = join(root, shell);
  const launch = {
    launcher,
    node,
    nodeVersion: process.versions.node,
    build: expected,
    entry: join(root, entry),
    argv: ["--task-helper-v1", mode],
  };
  return { launch, hooks };
}

if (process.argv[2] === "--record" && process.argv.length === 3) {
  recordBuild();
} else {
  const [, , expected, mode] = process.argv;
  let verified;
  try {
    verified = verifyBuild(expected, mode);
  } catch {
    process.stdout.write(
      JSON.stringify({
        version: 1,
        kind: "error",
        code: "build-unavailable",
        message:
          "The trusted Node, launcher build or installed dependencies could not be verified. Follow the runner build guide.",
        next: ["help"],
      }) + "\n",
    );
    process.exitCode = 2;
  }
  if (verified) {
    const { launch, hooks } = verified;
    try {
      const { operatorEntry } = await import(pathToFileURL(launch.entry).href);
      process.exitCode = await operatorEntry(root, mode, launch);
    } catch {
      process.stdout.write(
        JSON.stringify({
          version: 1,
          kind: "error",
          code: "recovery-required",
          message:
            "The helper could not complete its operation. Inspect the exact task before further work.",
          next: ["status", "report"],
        }) + "\n",
      );
      process.exitCode = 1;
    } finally {
      hooks.deregister();
    }
  }
}
