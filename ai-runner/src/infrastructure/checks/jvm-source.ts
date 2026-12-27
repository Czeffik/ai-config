import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import {
  Agent as HttpAgent,
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { checkServerIdentity, rootCertificates } from "node:tls";
import type { OfflinePublicationPort } from "../../domain/coordination/offline-publication.js";
import {
  createJvmSourceTransferStage,
  type JvmSourceBlobTransfer,
  type JvmSourceTransferPort,
} from "../../domain/delivery/jvm-transfer.js";
import { selectPublicJvmSourceIpv4 } from "./jvm-source-address.js";

const sourcePrefixes = [
  "https://repo.maven.apache.org/maven2/",
  "https://downloads.gradle.org/distributions/",
  "https://archive.apache.org/dist/maven/",
] as const;
const unknown = Object.freeze({ kind: "unknown" as const });
const socketBufferBytes = 16 * 1024;
const publicRoots = [...rootCertificates];

type Claim = Parameters<OfflinePublicationPort["stage"]>[0];
type Measurement = Readonly<Pick<JvmSourceBlobTransfer, "digest" | "bytes">>;

export interface JvmSourcePrivateSink {
  /** Open a new object for this attempt only. Refuse any reusable or existing target. */
  begin(blob: Measurement): {
    write(chunk: Buffer, signal: AbortSignal): Promise<void>;
    /** Close writes and return the sink's independently measured content. */
    confirm(signal: AbortSignal): Promise<Measurement>;
  };
  /** Synchronously fence all access, including outstanding writes and confirmations.
   * Leave the owned allocation in quarantine for reconciliation. */
  quarantine(): void;
}

export interface JvmSourceStageContext {
  readonly directory: string;
}

type Stage<Reference, Context extends JvmSourceStageContext> = (
  claim: Claim,
  inspectClaim: () => Claim | null,
  consumeTransfer: (candidate: Claim) => boolean,
  context: Context,
) => Promise<Reference | null>;

export type JvmSourceStageTiming = Readonly<{
  startedAt: number;
  observedStart: number;
}>;

type StageOptions = Pick<
  JvmSourceTransferPort,
  "observe" | "nowMs" | "signal"
> & {
  /** Shared with private assembly so the elapsed budget starts once. */
  timing?: JvmSourceStageTiming;
  /** Bind this sink exclusively to the winner's already allocated private directory. */
  openSink(claim: Claim, directory: string): JvmSourcePrivateSink;
};

type TransferPhase = { signal: AbortSignal; assertActive(): void };
type Send = (url: URL, phase: TransferPhase) => ClientRequest;

function requestOptions(url: URL, signal: AbortSignal) {
  return {
    method: "GET",
    path: url.pathname,
    highWaterMark: socketBufferBytes,
    maxHeaderSize: 16 * 1024,
    headers: {
      host: url.host,
      connection: "close",
      "accept-encoding": "identity",
    },
    signal,
  };
}

function lookupPublicIpv4(phase: TransferPhase): LookupFunction {
  const { signal } = phase;
  return (hostname, options, callback) => {
    const resolver = new Resolver({ tries: 1 });
    const cancel = () => resolver.cancel();
    const reject = () => callback(new Error("source-dns-refused"), "", 4);
    if (signal.aborted) {
      reject();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    void resolver.resolve4(hostname).then(
      (answers) => {
        signal.removeEventListener("abort", cancel);
        const address = selectPublicJvmSourceIpv4(answers);
        try {
          phase.assertActive();
        } catch {
          reject();
          return;
        }
        if (!address) reject();
        else
          callback(null, options.all ? [{ address, family: 4 }] : address, 4);
      },
      () => {
        signal.removeEventListener("abort", cancel);
        reject();
      },
    );
  };
}

const sendHttps: Send = (url, phase) =>
  httpsRequest({
    ...requestOptions(url, phase.signal),
    agent: new HttpsAgent({ keepAlive: false }),
    hostname: url.hostname,
    port: 443,
    family: 4,
    lookup: lookupPublicIpv4(phase),
    servername: url.hostname,
    rejectUnauthorized: true,
    ca: publicRoots,
    checkServerIdentity,
  });

function validateResponse(response: IncomingMessage, expected: number) {
  const {
    "content-length": length,
    "content-encoding": encoding,
    "content-type": type,
    "content-range": range,
    "transfer-encoding": framing,
  } = response.headersDistinct;
  if (
    response.statusCode !== 200 ||
    (length &&
      (length.length !== 1 ||
        !/^\d+$/.test(length[0]!) ||
        Number(length[0]) !== expected)) ||
    (encoding &&
      (encoding.length !== 1 || encoding[0]?.toLowerCase() !== "identity")) ||
    range ||
    type?.some((value) => /^multipart\/byteranges\b/i.test(value)) ||
    (framing &&
      (framing.length !== 1 || framing[0]?.toLowerCase() !== "chunked"))
  )
    throw new Error("source-response-refused");
}

async function measureBody(
  response: IncomingMessage,
  blob: Measurement,
  write: (chunk: Buffer, signal: AbortSignal) => Promise<void>,
  phase: TransferPhase,
) {
  validateResponse(response, blob.bytes);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    phase.assertActive();
    bytes += chunk.length;
    if (bytes > blob.bytes) throw new Error("source-body-size");
    hash.update(chunk);
    await write(chunk, phase.signal);
    phase.assertActive();
  }
  if (
    !response.complete ||
    bytes !== blob.bytes ||
    `sha256:${hash.digest("hex")}` !== blob.digest
  )
    throw new Error("source-body-mismatch");
}

async function receiveBlob(
  send: Send,
  blob: JvmSourceBlobTransfer,
  sink: JvmSourcePrivateSink,
  phase: TransferPhase,
) {
  phase.assertActive();
  const writer = sink.begin(
    Object.freeze({ digest: blob.digest, bytes: blob.bytes }),
  );
  phase.assertActive();
  const request = send(new URL(blob.url), phase);
  const closed = new Promise<void>((resolve) => request.once("close", resolve));
  let requestFailed = false;
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request.once("response", resolve);
      request.on("error", () => {
        requestFailed = true;
        reject(new Error("source-request-failed"));
      });
      request.once("close", () =>
        reject(new Error("source-response-incomplete")),
      );
      request.end();
    });
    phase.assertActive();
    await measureBody(
      response,
      blob,
      (chunk, signal) => writer.write(chunk, signal),
      phase,
    );
  } finally {
    request.destroy();
    await closed;
  }
  phase.assertActive();
  if (requestFailed) return unknown;
  const measured = await writer.confirm(phase.signal);
  phase.assertActive();
  if (measured.digest !== blob.digest || measured.bytes !== blob.bytes)
    return unknown;
  return Object.freeze({
    kind: "verified" as const,
    digest: measured.digest,
    bytes: measured.bytes,
  });
}

async function transferBlob(
  blob: JvmSourceBlobTransfer,
  parent: AbortSignal,
  nowMs: () => number,
  monotonicDeadline: number,
  openSink: () => JvmSourcePrivateSink,
  quarantine: () => void,
  send: Send,
) {
  const start = nowMs();
  const wallRemaining = blob.deadlineMs - start;
  const remaining = Math.min(
    wallRemaining,
    monotonicDeadline - performance.now(),
  );
  if (parent.aborted || !Number.isSafeInteger(wallRemaining) || remaining <= 0)
    return unknown;

  const abort = new AbortController();
  const cancel = () => {
    quarantine();
    abort.abort();
  };
  const cancelled = new Promise<typeof unknown>((resolve) => {
    abort.signal.addEventListener("abort", () => resolve(unknown), {
      once: true,
    });
  });
  const phase = {
    signal: abort.signal,
    assertActive() {
      const current = nowMs();
      if (
        abort.signal.aborted ||
        !Number.isSafeInteger(current) ||
        current < start ||
        current >= blob.deadlineMs ||
        performance.now() >= monotonicDeadline
      )
        throw new Error("source-transfer-expired");
    },
  };
  const timer = setTimeout(
    cancel,
    Math.min(Math.ceil(remaining), 2_147_483_647),
  );
  parent.addEventListener("abort", cancel, { once: true });
  try {
    phase.assertActive();
    const result = await Promise.race([
      receiveBlob(send, blob, openSink(), phase),
      cancelled,
    ]);
    phase.assertActive();
    return result;
  } catch {
    return unknown;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}

function createStage<Reference, Context extends JvmSourceStageContext>(
  send: Send,
  options: StageOptions,
  stageCollection: Stage<Reference, Context>,
): Stage<Reference, Context> {
  return async (claim, inspectClaim, consumeTransfer, context) => {
    if (claim.command.scope.kind !== "jvm-source-collection")
      return stageCollection(claim, inspectClaim, consumeTransfer, context);

    // Anchor every request to the same elapsed-time budget, even if UTC stalls.
    const stageStartedAt = options.timing?.startedAt ?? performance.now();
    let observedStageStart: number;
    let sink: JvmSourcePrivateSink | undefined;
    let quarantined = false;
    const quarantine = () => {
      if (quarantined) return;
      quarantined = true;
      fenceSink();
    };
    function fenceSink() {
      try {
        sink?.quarantine();
      } catch {
        // A failed fence remains uncertain. Cancellation must still stop the socket.
      }
    }
    const openSink = () => {
      if (!sink) {
        sink = options.openSink(claim, context.directory);
        if (quarantined) fenceSink();
      }
      return sink;
    };
    const stage = createJvmSourceTransferStage(
      {
        allowedSourcePrefixes: sourcePrefixes,
        signal: options.signal,
        nowMs: () => options.nowMs(),
        observe: (command) => options.observe(command),
        sha256: (value) => createHash("sha256").update(value).digest("hex"),
        transfer: async (blob, signal) => {
          const result = await transferBlob(
            blob,
            signal,
            () => options.nowMs(),
            stageStartedAt + (blob.deadlineMs - observedStageStart),
            openSink,
            quarantine,
            send,
          );
          if (result.kind === "unknown") quarantine();
          return result;
        },
      },
      stageCollection,
    );
    let reference: Reference | null = null;
    options.signal.addEventListener("abort", quarantine, { once: true });
    try {
      observedStageStart = options.timing?.observedStart ?? options.nowMs();
      if (!Number.isSafeInteger(observedStageStart)) return null;
      const completed = await stage(
        claim,
        inspectClaim,
        consumeTransfer,
        context,
      );
      if (!options.signal.aborted) reference = completed;
      return reference;
    } catch {
      return null;
    } finally {
      options.signal.removeEventListener("abort", quarantine);
      if (reference === null) quarantine();
    }
  };
}

/** Construct the private transport stage for a guarded publisher. */
export function createJvmSourceHttpsStage<
  Reference,
  Context extends JvmSourceStageContext,
>(
  options: StageOptions,
  stageCollection: Stage<Reference, Context>,
): Stage<Reference, Context> {
  return createStage(sendHttps, options, stageCollection);
}

/** Test-only redirection after the same origin and path admission as HTTPS. */
export function createJvmSourceLoopbackFixtureStage<
  Reference,
  Context extends JvmSourceStageContext,
>(
  endpoint: Readonly<{ address: "127.0.0.1"; port: number }>,
  options: StageOptions,
  stageCollection: Stage<Reference, Context>,
): Stage<Reference, Context> {
  const { address, port } = endpoint;
  if (
    address !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  )
    throw new Error("invalid-jvm-source-fixture");
  return createStage(
    (url, phase) =>
      httpRequest({
        ...requestOptions(url, phase.signal),
        agent: new HttpAgent({ keepAlive: false }),
        hostname: address,
        port,
      }),
    options,
    stageCollection,
  );
}
