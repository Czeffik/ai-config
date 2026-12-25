/** This command runs as a second unprivileged user in the probe container.
 * Candidate processes cannot open the reader's output descriptors. Directory
 * descriptors pin each component, and O_NOFOLLOW rejects aliases at every step. */
export const artifactReader = `
const fs = require("node:fs");
const flags = fs.constants;
const [path, limit] = process.argv.slice(1);
const parts = path.split("/");
const leaf = parts.pop();
const directoryFlags = flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW;
try {
  let directory = fs.openSync("/candidate", directoryFlags);
  for (const part of parts) {
    const next = fs.openSync("/proc/self/fd/" + directory + "/" + part, directoryFlags);
    fs.closeSync(directory);
    directory = next;
  }
  const file = fs.openSync("/proc/self/fd/" + directory + "/" + leaf,
    flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  fs.closeSync(directory);
  const before = fs.fstatSync(file, {bigint: true});
  if (!before.isFile() || before.nlink !== 1n) process.exit(10);
  if (before.size > BigInt(limit)) process.exit(11);
  const bytes = Buffer.alloc(Number(before.size));
  let offset = 0;
  while (offset < bytes.length) {
    const read = fs.readSync(file, bytes, offset, bytes.length - offset, offset);
    if (!read) process.exit(10);
    offset += read;
  }
  const after = fs.fstatSync(file, {bigint: true});
  if (after.size !== before.size || after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs || after.nlink !== 1n) process.exit(10);
  fs.closeSync(file);
  process.stdout.write(bytes);
} catch (error) {
  process.exit(["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].includes(error.code) ? 10 : 12);
}
`;
