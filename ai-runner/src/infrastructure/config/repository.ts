import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { CliError } from "../../interfaces/cli/cli.js";

export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function isInside(path: string, root: string) {
  const rest = relative(root, path);
  return (
    rest === "" ||
    (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  );
}

export function normalizedHome(path: string) {
  if (!isAbsolute(path) || path !== resolve(path) || path === sep)
    throw new CliError(
      "usage",
      "Use an absolute normalized path to a separate local store.",
      2,
    );
  return path;
}
