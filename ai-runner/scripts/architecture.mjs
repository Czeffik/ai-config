import { validationInspector } from "./validation.mjs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { parseSync } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";

const root = await realpath(resolve(process.argv[2] ?? "."));
async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? walk(resolve(dir, entry.name))
          : [resolve(dir, entry.name)],
      ),
    )
  ).flat();
}
const files = (await walk(resolve(root, "src"))).filter((file) =>
  file.endsWith(".ts"),
);
const resolver = new ResolverFactory({
  tsconfig: "auto",
  extensions: [".ts", ".js"],
  extensionAlias: { ".js": [".ts", ".js"] },
});
const graph = new Map(files.map((file) => [file, []]));
let failed = false;
function report(message) {
  console.error(message);
  failed = true;
}
for (const path of files) {
  const parsed = parseSync(path, await readFile(path, "utf8"));
  if (parsed.errors.length) {
    report(`${path}: parse failed`);
    continue;
  }
  const from = relative(root, path).replaceAll("\\", "/");
  function dependency(specifier) {
    const target = resolver.resolveFileSync(path, specifier).path;
    const to = target
      ? relative(root, resolve(target)).replaceAll("\\", "/")
      : specifier;
    if (target && graph.has(resolve(target)))
      graph.get(path).push(resolve(target));
    if (from.startsWith("src/domain/")) {
      const localDomain =
        target && to.startsWith("src/domain/") && graph.has(resolve(target));
      const allowedPackage = specifier === "zod";
      if (!localDomain && !allowedPackage)
        report(`${from}: forbidden domain dependency ${specifier}`);
    }
    if (
      from.startsWith("src/interfaces/") &&
      to.startsWith("src/infrastructure/")
    )
      report(`${from}: adapter bypass ${specifier}`);
  }
  const inspectValidation = validationInspector(parsed.program, (message) =>
    report(`${from}: ${message}`),
  );
  function visit(node, parent, owner) {
    if (!node || typeof node !== "object") return;
    const step = inspectValidation(node, parent, owner);
    if (
      from.startsWith("src/domain/") &&
      node.type === "Identifier" &&
      node.name === "process"
    )
      report(`${from}: forbidden domain process`);
    if (
      [
        "ImportDeclaration",
        "ExportNamedDeclaration",
        "ExportAllDeclaration",
      ].includes(node.type) &&
      typeof node.source?.value === "string"
    )
      dependency(node.source.value);
    if (node.type === "TSImportType" && typeof node.source?.value === "string")
      dependency(node.source.value);
    if (
      node.type === "TSExternalModuleReference" &&
      typeof node.expression?.value === "string"
    )
      dependency(node.expression.value);
    if (
      node.type === "ImportExpression" &&
      typeof node.source?.value === "string"
    )
      dependency(node.source.value);
    else if (
      node.type === "ImportExpression" &&
      /^src\/(domain|interfaces)\//.test(from)
    )
      report(
        `${from}: dynamic ${from.startsWith("src/domain/") ? "domain" : "boundary"} dependency`,
      );
    if (
      node.type === "CallExpression" &&
      node.callee?.type === "Identifier" &&
      node.callee.name === "require" &&
      typeof node.arguments?.[0]?.value === "string"
    )
      dependency(node.arguments[0].value);
    else if (
      node.type === "CallExpression" &&
      node.callee?.type === "Identifier" &&
      node.callee.name === "require" &&
      /^src\/(domain|interfaces)\//.test(from)
    )
      report(
        `${from}: dynamic ${from.startsWith("src/domain/") ? "domain" : "boundary"} dependency`,
      );
    for (const value of Object.values(node))
      if (Array.isArray(value))
        value.forEach((child) => visit(child, node, step));
      else if (value && typeof value === "object") visit(value, node, step);
  }
  visit(parsed.program);
}
const visiting = new Set();
const visited = new Set();
function visit(file) {
  if (visiting.has(file)) {
    report(`dependency cycle at ${relative(root, file)}`);
    return;
  }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const target of graph.get(file) ?? []) visit(target);
  visiting.delete(file);
  visited.add(file);
}
for (const file of files) visit(file);

// Follow the task command, not the top-level dispatcher shared by all workflows.
const taskDependencies = new Set([
  resolve(root, "src/infrastructure/config/project.ts"),
]);
for (const file of taskDependencies) {
  for (const target of graph.get(file) ?? []) {
    const path = relative(root, target).replaceAll("\\", "/");
    if (
      /^src\/(domain|interfaces\/cli|infrastructure\/(codex|config|git))\/local[.-]/.test(
        path,
      ) ||
      path.startsWith("src/domain/review/history/") ||
      path.startsWith("src/infrastructure/review-history/")
    )
      report(
        `${relative(root, file)}: project task depends on Java experiment ${path}`,
      );
    else taskDependencies.add(target);
  }
}
if (failed) process.exitCode = 1;
