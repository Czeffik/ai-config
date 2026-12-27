import { readFile } from "node:fs/promises";

export async function readRecords(path: string) {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    // A worker may not have opened its destination yet, or tracing may be disabled.
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw error;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => JSON.parse(line));
}
