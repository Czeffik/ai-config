import { createHash } from "node:crypto";

export type CandidateFile = Readonly<{
  path: string;
  mode: "100644" | "100755";
  bytes: Buffer;
}>;

export const candidateBytes = 64 * 1024 * 1024;
const block = 512;

type Blob = Readonly<{ mode: CandidateFile["mode"]; hash: Buffer }>;
type Tree = Map<string, Blob | Tree>;

function gitHash(type: "blob" | "tree", bytes: Buffer) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest();
}

function sortKey(name: string, value: Blob | Tree) {
  return Buffer.from(value instanceof Map ? `${name}/` : name);
}

function treeHash(tree: Tree): Buffer {
  const entries = [...tree];
  entries.sort(([a, av], [b, bv]) =>
    Buffer.compare(sortKey(a, av), sortKey(b, bv)),
  );
  return gitHash(
    "tree",
    Buffer.concat(
      entries.flatMap(([name, value]) => {
        const directory = value instanceof Map;
        return [
          Buffer.from(`${directory ? "40000" : value.mode} ${name}\0`),
          directory ? treeHash(value) : value.hash,
        ];
      }),
    ),
  );
}

function insert(root: Tree, parts: readonly string[], blob: Blob) {
  const name = parts.at(-1);
  if (!name) return false;
  let at = root;
  for (const part of parts.slice(0, -1)) {
    const existing = at.get(part);
    if (existing && !(existing instanceof Map)) return false;
    const directory = existing ?? new Map<string, Blob | Tree>();
    at.set(part, directory);
    at = directory;
  }
  if (at.has(name)) return false;
  at.set(name, blob);
  return true;
}

function safeParts(path: string) {
  if (
    path !== path.normalize("NFC") ||
    Buffer.from(path).toString() !== path ||
    /[\\\p{Cc}]/u.test(path)
  )
    return null;
  const parts = path.split("/");
  return parts.every(
    (name) =>
      name !== "" &&
      !/[. ]$/u.test(name) &&
      ![".git", "git~1"].includes(name.toLowerCase()),
  )
    ? parts
    : null;
}

function octal(target: Buffer, offset: number, width: number, number: number) {
  target.write(
    number.toString(8).padStart(width - 1, "0"),
    offset,
    width - 1,
    "ascii",
  );
}

/** USTAR regular files only. The runner constructs headers, never trusts archives
 * or symlinks supplied by a candidate, and preserves each Git executable bit. */
function tarHeader(path: string, mode: CandidateFile["mode"], size: number) {
  const bytes = Buffer.from(path);
  const slash = bytes.lastIndexOf(47, 155);
  const prefix =
    bytes.length > 100 && slash > 0
      ? bytes.subarray(0, slash)
      : Buffer.alloc(0);
  const name = prefix.length ? bytes.subarray(slash + 1) : bytes;
  if (prefix.length > 155 || name.length > 100) return null;
  const header = Buffer.alloc(block);
  name.copy(header);
  prefix.copy(header, 345);
  octal(header, 100, 8, mode === "100755" ? 0o755 : 0o644);
  octal(header, 108, 8, 65532);
  octal(header, 116, 8, 65532);
  octal(header, 124, 12, size);
  octal(header, 136, 12, 0);
  header.fill(32, 148, 156);
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  octal(
    header,
    148,
    7,
    header.reduce((sum, byte) => sum + byte, 0),
  );
  return header;
}

/** npm uses the root package manifest. Accept only the verified regular
 * file and require an actual nonblank test command before launching Docker. */
export function hasRequiredTest(manifest: Buffer) {
  try {
    const json: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(manifest),
    );
    if (
      !json ||
      typeof json !== "object" ||
      !Object.hasOwn(json, "scripts") ||
      !("scripts" in json)
    )
      return false;
    const { scripts } = json;
    return (
      !!scripts &&
      typeof scripts === "object" &&
      Object.hasOwn(scripts, "test") &&
      "test" in scripts &&
      typeof scripts.test === "string" &&
      scripts.test.trim().length > 0
    );
  } catch {
    return false;
  }
}

export function exactArchive(candidate: readonly unknown[], expected: string) {
  if (!Array.isArray(candidate) || !/^[a-f0-9]{40}$/u.test(expected))
    return null;
  const root: Tree = new Map();
  const chunks: Buffer[] = [];
  let size = 2 * block;
  let packageManifest: Buffer | null = null;
  for (const item of candidate) {
    if (!item || typeof item !== "object") return null;
    const { path, mode, bytes } = item as Partial<CandidateFile>;
    if (
      typeof path !== "string" ||
      (mode !== "100644" && mode !== "100755") ||
      !Buffer.isBuffer(bytes)
    )
      return null;
    const padding = (block - (bytes.length % block)) % block;
    size += block + bytes.length + padding;
    if (size > candidateBytes) return null;
    const parts = safeParts(path);
    const header = parts && tarHeader(path, mode, bytes.length);
    // Copy before hashing so the exact verified bytes are what the container receives.
    if (!parts || !header) return null;
    const content = Buffer.from(bytes);
    if (!insert(root, parts, { mode, hash: gitHash("blob", content) }))
      return null;
    if (path === "package.json") packageManifest = content;
    chunks.push(header, content, Buffer.alloc(padding));
  }
  if (treeHash(root).toString("hex") !== expected) return null;
  return {
    archive: Buffer.concat([...chunks, Buffer.alloc(2 * block)], size),
    packageManifest,
  };
}
