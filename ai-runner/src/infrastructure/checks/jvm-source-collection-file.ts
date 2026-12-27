import { createHash } from "node:crypto";
import { constants, lstatSync, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import {
  permissionBits,
  requirePrivateSource,
  samePhysicalFile,
  verifyBlobIdentity,
} from "./jvm-source-sink-paths.js";

type Measurement = Readonly<{ digest: string; bytes: number }>;
type Volume = Readonly<{ owner: bigint; device: bigint }>;

export const jvmSourceChunkBytes = 64 * 1024;
const guarded = constants.O_NOFOLLOW | constants.O_NONBLOCK;

function checkPrivateFile(
  stat: BigIntStats,
  volume: Volume,
  mode: bigint,
  bytes: number,
) {
  requirePrivateSource(
    stat.isFile() &&
      stat.uid === volume.owner &&
      stat.dev === volume.device &&
      stat.nlink === 1n &&
      permissionBits(stat) === mode &&
      stat.size === BigInt(bytes),
  );
}

export function readPrivateBlobIdentity(
  path: string,
  volume: Volume,
  bytes: number,
  check: () => void,
) {
  check();
  const stat = lstatSync(path, { bigint: true });
  checkPrivateFile(stat, volume, 0o400n, bytes);
  return stat;
}

async function readMeasuredBlob(
  path: string,
  identity: BigIntStats,
  expected: Measurement,
  check: () => void,
  accept?: (chunk: Buffer, offset: number) => Promise<void>,
) {
  check();
  verifyBlobIdentity(identity, lstatSync(path, { bigint: true }));
  const file = await open(path, guarded | constants.O_RDONLY);
  let measured: Measurement;
  try {
    check();
    verifyBlobIdentity(identity, await file.stat({ bigint: true }));
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(jvmSourceChunkBytes);
    let bytes = 0;
    while (bytes < expected.bytes) {
      check();
      const { bytesRead } = await file.read(
        buffer,
        0,
        Math.min(buffer.length, expected.bytes - bytes),
        bytes,
      );
      check();
      requirePrivateSource(bytesRead > 0);
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await accept?.(chunk, bytes);
      bytes += bytesRead;
    }
    const digest = `sha256:${hash.digest("hex")}`;
    requirePrivateSource(
      digest === expected.digest && bytes === expected.bytes,
    );
    measured = { digest, bytes };
    check();
    verifyBlobIdentity(identity, await file.stat({ bigint: true }));
  } finally {
    await file.close();
  }
  check();
  verifyBlobIdentity(identity, lstatSync(path, { bigint: true }));
  return measured;
}

async function checkWritableOutput(
  file: FileHandle,
  path: string,
  identity: BigIntStats,
  volume: Volume,
  bytes: number,
  check: () => void,
) {
  check();
  const descriptor = await file.stat({ bigint: true });
  checkPrivateFile(descriptor, volume, 0o600n, bytes);
  check();
  verifyBlobIdentity(descriptor, lstatSync(path, { bigint: true }));
  requirePrivateSource(samePhysicalFile(identity, descriptor));
}

export async function copyJvmSourceBlob(
  input: Readonly<{ path: string; identity: BigIntStats }>,
  output: string,
  volume: Volume,
  expected: Measurement,
  check: () => void,
  checkClaim: () => void,
) {
  checkClaim();
  check();
  const file = await open(
    output,
    guarded | constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  let restricted: BigIntStats;
  try {
    check();
    const identity = await file.stat({ bigint: true });
    requirePrivateSource(!samePhysicalFile(input.identity, identity));
    await readMeasuredBlob(
      input.path,
      input.identity,
      expected,
      check,
      async (chunk, offset) => {
        checkClaim();
        await checkWritableOutput(
          file,
          output,
          identity,
          volume,
          offset,
          check,
        );
        check();
        verifyBlobIdentity(
          input.identity,
          lstatSync(input.path, { bigint: true }),
        );
        const { bytesWritten } = await file.write(
          chunk,
          0,
          chunk.length,
          offset,
        );
        requirePrivateSource(bytesWritten === chunk.length);
        check();
      },
    );
    checkClaim();
    await checkWritableOutput(
      file,
      output,
      identity,
      volume,
      expected.bytes,
      check,
    );
    check();
    await file.chmod(0o400);
    check();
    restricted = await file.stat({ bigint: true });
    checkPrivateFile(restricted, volume, 0o400n, expected.bytes);
    requirePrivateSource(samePhysicalFile(identity, restricted));
  } finally {
    await file.close();
  }

  // Check content again through a separate read-only descriptor after all writes close.
  const measurement = await readMeasuredBlob(
    output,
    restricted,
    expected,
    check,
  );
  return { identity: restricted, measurement };
}
