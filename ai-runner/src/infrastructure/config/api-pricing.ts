import { createHash } from "node:crypto";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import {
  RATE_SOURCE,
  RATE_TIER,
  type RateSnapshot,
  validateRateSnapshots,
} from "../../domain/usage/api-equivalent.js";

const markdownEndpoint = "https://developers.openai.com/api/docs/pricing.md";
const maxPricingBytes = 256 * 1024;
const requestTimeoutMs = 10_000;
const byteLimitMessage = "OpenAI pricing document exceeds its byte limit";
const invalidDocument = "Unrecognised OpenAI pricing document";
const invalidResponse = "Unexpected OpenAI pricing response";
const requestFailed = "OpenAI pricing request did not complete";

const standardHeading = "### Standard pricing data";
const shortTableColumns = [
  "Model",
  "Short context input",
  "Short context output",
  "Short context cached input",
  "Short context 30m write",
  "Short context 12h write",
  "Long context input",
  "Long context output",
  "Long context cached input",
  "Long context 30m write",
  "Long context 12h write",
];
const generalTableColumns = ["Model", "Input", "Output", "Cached input"];
const priceCell = /^\$(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
const pricingContentType =
  /^text\/(?:markdown|plain)(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i;
const modelCell =
  /^([A-Za-z0-9][A-Za-z0-9._:-]*)(?: \(<272K context length\))?$/;

function cells(line: string | undefined): string[] {
  if (!line?.startsWith("|") || !line.endsWith("|"))
    throw new Error(invalidDocument);
  return line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function standardShortRows(document: string): string[][] {
  const lines = document.split(/\r?\n/).map((line) => line.trim());
  const heading = lines.indexOf(standardHeading);
  if (
    lines[0] !== "# Pricing" ||
    heading < 0 ||
    heading !== lines.lastIndexOf(standardHeading) ||
    lines.slice(0, heading).filter(Boolean).slice(-2).join("\n") !==
      "Prices per 1M tokens.\nStandard"
  )
    throw new Error(invalidDocument);

  const header = lines.findIndex(
    (line, index) => index > heading && line !== "",
  );
  if (
    cells(lines[header]).join("|") !== shortTableColumns.join("|") ||
    cells(lines[header + 1]).join("|") !==
      shortTableColumns.map(() => "---").join("|")
  )
    throw new Error(invalidDocument);

  const end = lines.indexOf("", header + 2);
  const rows = lines.slice(header + 2, end === -1 ? lines.length : end);
  const following = end === -1 ? undefined : lines.slice(end + 1).find(Boolean);
  if (
    following?.startsWith("|") &&
    cells(following).join("|") !== generalTableColumns.join("|")
  )
    throw new Error(invalidDocument);
  return rows.map(cells);
}

type RateEvidence = Pick<
  RateSnapshot,
  "priceDate" | "acquiredAt" | "evidenceDigest"
>;

function snapshot(
  evidence: RateEvidence,
  model: string,
  inputUsdPerMillion: string,
  outputUsdPerMillion: string,
  cachedInputUsdPerMillion: string,
): RateSnapshot {
  return {
    version: 1,
    ...evidence,
    model,
    source: RATE_SOURCE,
    tier: RATE_TIER,
    inputUsdPerMillion,
    outputUsdPerMillion,
    cachedInputUsdPerMillion,
  };
}

function validatedRates(snapshots: RateSnapshot[]): readonly RateSnapshot[] {
  const result = validateRateSnapshots({ snapshots });
  if (result.kind !== "validated" || result.snapshots.length === 0)
    throw new Error(invalidDocument);
  return result.snapshots;
}

function readMarkdown(bytes: Uint8Array): string {
  if (bytes.byteLength > maxPricingBytes) throw new Error(byteLimitMessage);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(invalidDocument);
  }
}

/** Decode the explicit Standard short-context table and fingerprint the original bytes. */
export function decodePricing(
  bytes: Uint8Array,
  priceDate: string,
  acquiredAt: string,
): readonly RateSnapshot[] {
  const rows = standardShortRows(readMarkdown(bytes));
  const evidence = {
    priceDate,
    acquiredAt,
    evidenceDigest: createHash("sha256").update(bytes).digest("hex"),
  };
  const models = new Set<string>();
  const snapshots: RateSnapshot[] = [];
  for (const [label, ...prices] of rows) {
    const model = modelCell.exec(label ?? "")?.[1];
    if (
      model === undefined ||
      models.has(model) ||
      prices.length !== shortTableColumns.length - 1 ||
      prices.some((price) => price !== "-" && !priceCell.test(price))
    )
      throw new Error(invalidDocument);
    models.add(model);

    const [input, output, cached] = prices;
    if (input === "-" || output === "-" || cached === "-") continue;
    snapshots.push(
      snapshot(
        evidence,
        model,
        input!.slice(1),
        output!.slice(1),
        cached!.slice(1),
      ),
    );
  }
  return validatedRates(snapshots);
}

// GPT-6 Standard short-context prices observed from the OpenAI pricing page at this instant.
const bundledEvidence = {
  priceDate: "2026-12-27",
  acquiredAt: "2026-12-27T15:41:04.000Z",
  evidenceDigest:
    "6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030",
};
const bundledRows = [
  ["gpt-6.3-astra", "8.00", "40.00", "0.40"],
  ["gpt-6.2-sol", "2.00", "10.00", "0.10"],
  ["gpt-6.1-terra", "1.00", "5.00", "0.05"],
  ["gpt-6-luna", "0.10", "0.50", "0.01"],
  ["gpt-6.2-astra", "8.00", "40.00", "0.40"],
  ["gpt-6-astra", "10.00", "50.00", "1.00"],
  ["gpt-6.1-sol", "2.00", "10.00", "0.10"],
  ["gpt-6-sol", "2.00", "10.00", "0.20"],
] as const;
export const bundledRates: readonly RateSnapshot[] = validatedRates(
  bundledRows.map(([model, input, output, cached]) =>
    snapshot(bundledEvidence, model, input, output, cached),
  ),
);

async function requestPricing(
  endpoint: URL,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const get = endpoint.protocol === "https:" ? httpsGet : httpGet;
  try {
    return await new Promise<IncomingMessage>((resolve, reject) => {
      get(
        endpoint,
        {
          agent: false,
          rejectUnauthorized: true,
          headers: { Accept: "text/markdown, text/plain" },
          signal,
        },
        resolve,
      ).once("error", reject);
    });
  } catch {
    throw new Error(requestFailed);
  }
}

function validatePricingResponse(response: IncomingMessage): void {
  const types = response.headersDistinct["content-type"] ?? [];
  const encodings = response.headersDistinct["content-encoding"] ?? [];
  if (
    response.statusCode !== 200 ||
    types.length !== 1 ||
    !pricingContentType.test(types[0]!) ||
    response.headers["content-range"] !== undefined ||
    (encodings.length > 0 &&
      (encodings.length !== 1 || encodings[0]?.toLowerCase() !== "identity"))
  )
    throw new Error(invalidResponse);

  if (Number(response.headers["content-length"]) > maxPricingBytes)
    throw new Error(byteLimitMessage);
}

async function readPricingBody(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      length += chunk.byteLength;
      if (length > maxPricingBytes) break;
      chunks.push(chunk);
    }
  } catch {
    throw new Error(requestFailed);
  }
  if (length > maxPricingBytes) throw new Error(byteLimitMessage);
  if (!response.complete) throw new Error(requestFailed);
  return Buffer.concat(chunks, length);
}

type AcquisitionOptions = Readonly<{
  now?: () => Date;
  timeoutMs?: number;
}>;

/** Use the official HTTPS endpoint. The loopback option exercises the same client in protocol tests. */
export async function readPricing(
  endpoint: URL,
  {
    now = () => new Date(),
    timeoutMs = requestTimeoutMs,
  }: AcquisitionOptions = {},
): Promise<readonly RateSnapshot[]> {
  const loopback =
    endpoint.protocol === "http:" &&
    endpoint.hostname === "127.0.0.1" &&
    endpoint.username === "" &&
    endpoint.password === "";
  if (endpoint.href !== markdownEndpoint && !loopback)
    throw new Error("Unrecognised OpenAI pricing endpoint");

  const started = now().toISOString();
  const response = await requestPricing(
    endpoint,
    AbortSignal.timeout(timeoutMs),
  );
  try {
    validatePricingResponse(response);
    const bytes = await readPricingBody(response);
    const acquiredAt = now().toISOString();
    const priceDate = started.slice(0, 10);
    if (priceDate !== acquiredAt.slice(0, 10))
      throw new Error("OpenAI pricing acquisition crossed a UTC date boundary");
    return decodePricing(bytes, priceDate, acquiredAt);
  } finally {
    response.destroy();
  }
}

/** Fetch live price evidence only when explicitly requested by the operator. */
export function refreshRates(): Promise<readonly RateSnapshot[]> {
  return readPricing(new URL(markdownEndpoint));
}
