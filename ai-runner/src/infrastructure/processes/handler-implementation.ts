import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { isBuiltin, registerHooks } from "node:module";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { HandlerBinding } from "../../interfaces/workers/protocol.js";

type Runtime = Readonly<{
  execArgv: readonly string[];
  env: Readonly<NodeJS.ProcessEnv>;
}>;

export class HandlerUnavailable extends Error {}

export function readTransactionalHandler(handler: string, runtime: Runtime) {
  try {
    const file = fileURLToPath(handler);
    const extension = extname(file);
    const format =
      extension === ".js" || extension === ".mjs"
        ? "module"
        : extension === ".ts" || extension === ".mts"
          ? "module-typescript"
          : null;
    if (!format) return null;
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return null;
      const source = readFileSync(fd);
      const environment = Object.entries(runtime.env)
        .filter((entry) => entry[1] !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const context = [
        handler,
        format,
        process.execPath,
        process.version,
        process.platform,
        process.arch,
        process.cwd(),
        runtime.execArgv,
        environment,
      ];
      const digest = createHash("sha256")
        .update(JSON.stringify(context))
        .update("\0")
        .update(source)
        .digest("hex");
      return { implementation: `sha256-v1:${digest}`, source, format };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

export async function loadTransactionalHandler(
  binding: HandlerBinding,
  environmentKeys: readonly string[],
) {
  // Node and the OS can add process variables beyond the configured environment.
  const env = Object.fromEntries(
    environmentKeys.map((key) => [key, process.env[key]]),
  );
  const snapshot = readTransactionalHandler(binding.handler, {
    env,
    execArgv: process.execArgv,
  });
  if (!snapshot || snapshot.implementation !== binding.implementation)
    throw new HandlerUnavailable("The reserved handler implementation changed");

  // Give this load its own cache entry and execute the exact verified bytes.
  // The worker is dedicated to this delivery, including its dynamic imports.
  const entry = new URL(binding.handler);
  entry.hash = randomUUID();
  const url = entry.href;
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url) {
        if (!isBuiltin(specifier))
          throw new HandlerUnavailable(
            "A transactional handler must bundle its non-built-in dependencies",
          );
        const builtin = specifier.startsWith("node:")
          ? specifier
          : `node:${specifier}`;
        return { url: builtin, format: "builtin", shortCircuit: true };
      }
      if (specifier === url)
        return { url, format: snapshot.format, shortCircuit: true };
      return next(specifier, context);
    },
    load(location, context, next) {
      if (location === url)
        return {
          format: snapshot.format,
          source: snapshot.source,
          shortCircuit: true,
        };
      if (location.startsWith("node:"))
        return { format: "builtin", shortCircuit: true };
      return next(location, context);
    },
  });
  return await import(url);
}
