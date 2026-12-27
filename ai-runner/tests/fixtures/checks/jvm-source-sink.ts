import {
  chmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createJvmSourceFileSink,
  type JvmSourceSinkOptions,
} from "../../../src/infrastructure/checks/jvm-source-sink.js";
import {
  openOfflinePublication,
  type OfflinePublicationStager,
} from "../../../src/infrastructure/sqlite/offline-publication.js";
import { disposablePublication } from "../../integration/sqlite/offline-publication-fixture.js";
import {
  createJvmSourceFixture,
  type JvmSourceFixtureOptions,
} from "./jvm-source.js";

export const privateBlobDirectory = "jvm-source-blobs";

export function privateBlobPath(allocation: string, digest: string) {
  return join(allocation, privateBlobDirectory, digest);
}

export function disposableJvmSourceSink(
  engineBytes?: Buffer,
  sourceOptions?: Pick<
    JvmSourceFixtureOptions,
    "presentIds" | "maxDurationMs" | "nowMs"
  >,
) {
  const ledger = disposablePublication();
  try {
    const { ownerId, ownerUid, stagingRoot, publicationRoot } =
      ledger.installation;
    const source = createJvmSourceFixture({
      ...sourceOptions,
      ownerId,
      destinationRoot: publicationRoot.path,
      ...(engineBytes ? { engineBytes } : {}),
    });
    const abort = new AbortController();
    const options = {
      custody: {
        kind: "exclusive-local",
        root: { ...stagingRoot, ownerUid },
        isHeld: () => true,
      },
      sealedPreview: source.preview,
      observePublication: source.lookup.observe,
      nowMs: source.nowMs,
      signal: abort.signal,
    } satisfies Omit<
      JvmSourceSinkOptions,
      "claim" | "inspectClaim" | "staging"
    >;
    return {
      ledger,
      source,
      abort,
      options,
      open(stager: OfflinePublicationStager) {
        return openOfflinePublication(
          {
            ...ledger.authority,
            observe(command) {
              const facts = source.lookup.observe(command);
              return facts && { facts, verifiedReference: null };
            },
          },
          stager,
        );
      },
      [Symbol.dispose]: () => ledger[Symbol.dispose](),
    };
  } catch (error) {
    ledger[Symbol.dispose]();
    throw error;
  }
}

export const publicationRows =
  "SELECT attempt_id, destination, state, allocation, claim, seal, completion FROM publications";

export function createSinkInClaim(
  fixture: ReturnType<typeof disposableJvmSourceSink>,
  run: (
    invocation: Parameters<OfflinePublicationStager>,
    options: JvmSourceSinkOptions,
  ) => Promise<void> | void,
) {
  let verification: { error: unknown } | undefined;
  let entered = false;
  return async () => {
    using writer = fixture.open(async (...invocation) => {
      entered = true;
      const [claim, inspectClaim, , staging] = invocation;
      try {
        await run(invocation, {
          ...fixture.options,
          claim,
          inspectClaim,
          staging,
        });
      } catch (error) {
        verification = { error };
      }
      return null;
    });
    const outcome = await writer.publish(fixture.source.command);
    if (verification) throw verification.error;
    if (
      !entered ||
      outcome.kind !== "held" ||
      outcome.reason !== "unknown-staging"
    )
      throw new Error("The sink test did not run under a winning claim");
  };
}

export function openSinkInClaim(options: JvmSourceSinkOptions) {
  return createJvmSourceFileSink(options)(
    options.claim,
    options.staging.directory,
  );
}

export function pendingFileDescriptors(path: string) {
  const observed = lstatSync(path, { bigint: true });
  return readdirSync("/dev/fd")
    .map(Number)
    .filter((descriptor) => {
      try {
        const stat = fstatSync(descriptor, { bigint: true });
        return stat.dev === observed.dev && stat.ino === observed.ino;
      } catch (error) {
        // The directory enumeration can include its own already closed descriptor.
        if ((error as NodeJS.ErrnoException).code === "EBADF") return false;
        throw error;
      }
    });
}

export function disturbConfirmedBlob(
  path: string,
  other: string,
  change: "replaced inode" | "new hard link" | "rewritten inode",
) {
  switch (change) {
    case "replaced inode":
      renameSync(path, other);
      writeFileSync(path, readFileSync(other), { mode: 0o400, flag: "wx" });
      break;
    case "new hard link":
      linkSync(path, other);
      break;
    case "rewritten inode": {
      const bytes = readFileSync(path);
      chmodSync(path, 0o600);
      writeFileSync(path, bytes);
      chmodSync(path, 0o400);
      break;
    }
  }
}
