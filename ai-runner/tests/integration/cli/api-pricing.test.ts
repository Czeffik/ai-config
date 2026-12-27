import { createHash } from "node:crypto";
import {
  createServer,
  type OutgoingHttpHeaders,
  type RequestListener,
} from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type TestContext } from "vitest";
import {
  bundledRates,
  decodePricing,
  readPricing,
} from "../../../src/infrastructure/config/api-pricing.js";

const acquiredAt = "2026-12-27T15:41:04.000Z";
const priceDate = "2026-12-27";
const heading = "### Standard pricing data";
const tableHeader =
  "| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |";
const tableDivider =
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
const row =
  "| gpt-test | $3.50 | $17.75 | $0.125 | $4.00 | $5.00 | $6.00 | $20.00 | $1.00 | $7.00 | $8.00 |";
const markdown = [
  "# Pricing",
  "",
  "Prices per 1M tokens.",
  "",
  "Standard",
  "",
  heading,
  "",
  tableHeader,
  tableDivider,
  row,
  "",
  "Fast",
  "",
  "### Fast pricing data",
  "",
  tableHeader,
  tableDivider,
  row.replace("$3.50", "$99.00"),
  "",
].join("\n");

async function loopback(context: TestContext, reply: RequestListener) {
  const server = createServer(reply);
  context.onTestFinished(
    () =>
      new Promise<void>((closed) => {
        server.close(() => closed());
        server.closeAllConnections();
      }),
  );
  await new Promise<void>((ready, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", ready),
  );
  return new URL(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/docs/pricing.md`,
  );
}

function expectedRate(bytes: Buffer) {
  return {
    version: 1,
    priceDate,
    model: "gpt-test",
    source: "https://developers.openai.com/api/docs/pricing/",
    tier: "standard-short-context",
    acquiredAt,
    evidenceDigest: createHash("sha256").update(bytes).digest("hex"),
    inputUsdPerMillion: "3.50",
    cachedInputUsdPerMillion: "0.125",
    outputUsdPerMillion: "17.75",
  };
}

test("retrieves public markdown once and preserves exact dated short rates and evidence", async (context) => {
  // given: an upstream serves different rates for the same model in the Fast tier
  const body = Buffer.from(markdown);
  const requests: unknown[] = [];
  const endpoint = await loopback(context, (request, response) => {
    requests.push({
      method: request.method,
      path: request.url,
      accept: request.headers.accept,
      cookies: request.headers.cookie,
      authorization: request.headers.authorization,
      proxyAuthorization: request.headers["proxy-authorization"],
    });
    response.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
    response.write(body.subarray(0, 40));
    response.end(body.subarray(40));
  });

  // when: the client explicitly refreshes against the protocol stub
  const rates = await readPricing(endpoint, {
    now: () => new Date(acquiredAt),
  });

  // then: only the Standard short rates become one immutable observation
  expect(rates).toEqual([expectedRate(body)]);
  expect(Object.isFrozen(rates)).toBe(true);
  expect(Object.isFrozen(rates[0])).toBe(true);
  // and: the client makes a credential-free GET without any redirects
  expect(requests).toEqual([
    {
      method: "GET",
      path: "/api/docs/pricing.md",
      accept: "text/markdown, text/plain",
      cookies: undefined,
      authorization: undefined,
      proxyAuthorization: undefined,
    },
  ]);
});

test("decodes a dated offline copy and leaves absent rates unavailable", () => {
  // given: the document labels a short-context ID and marks another model's cached rate absent
  const body = Buffer.from(
    markdown
      .replace(
        row,
        [
          row.replace("gpt-test", "gpt-test (<272K context length)"),
          row.replace("gpt-test", "gpt-unpriced").replace("$0.125", "-"),
        ].join("\n"),
      )
      .replaceAll("\n", "\r\n"),
  );

  // when: the dated evidence is read after the observed day
  const rates = decodePricing(body, "2026-12-26", acquiredAt);

  // then: available rates retain their price date and acquisition time independently
  expect(rates).toEqual([{ ...expectedRate(body), priceDate: "2026-12-26" }]);
});

test.each([
  ["missing Standard heading", markdown.replace(heading, "")],
  ["duplicate Standard heading", markdown + heading],
  ["unrecognised units", markdown.replace("1M tokens", "100K tokens")],
  ["unrecognised layout", markdown.replace("Short context input", "Input")],
  ["duplicated model", markdown.replace(row, `${row}\n${row}`)],
  [
    "conflicting rate for a duplicated model",
    markdown.replace(row, `${row}\n${row.replace("$3.50", "$4.00")}`),
  ],
  ["unrecognised money", markdown.replace("$3.50", "€3.50")],
  ["broken row", markdown.replace(row, row.slice(1))],
  ["unexpected table break", markdown.replace(row, `${row}\n\n${row}`)],
  [
    "unexpected model label",
    markdown.replace("gpt-test", "gpt-test (other context)"),
  ],
  ["empty table", markdown.replace(row, "")],
  ["incomplete evidence", markdown.replace("$0.125", "-")],
  ["HTML", "<html>Pricing</html>"],
])("rejects a pricing document with %s", (_description, document) => {
  // given: raw evidence with ambiguous or unrecognised Standard pricing
  const body = Buffer.from(document);

  // when: the operator imports that evidence
  // then: no partial rates are returned
  expect(() => decodePricing(body, priceDate, acquiredAt)).toThrow(
    /pricing document/,
  );
});

test("rejects invalid UTF-8 even when the Standard table itself is intact", () => {
  // given: invalid bytes appended to an otherwise recognised page
  const body = Buffer.concat([
    Buffer.from(markdown),
    Buffer.from([0xc3, 0x28]),
  ]);

  // when: the operator imports the page
  // then: the decoder refuses the entire observation
  expect(() => decodePricing(body, priceDate, acquiredAt)).toThrow(
    /pricing document/,
  );
});

test.each(["2026-12-28", "2026-02-29", "yesterday"])(
  "rejects a price date inconsistent with the evidence calendar using %s",
  (invalidDate) => {
    // given: the evidence was acquired on a specific UTC day
    const body = Buffer.from(markdown);

    // when: a future or malformed day is supplied
    // then: the domain validation prevents import
    expect(() => decodePricing(body, invalidDate, acquiredAt)).toThrow(
      /pricing document/,
    );
  },
);

test.for([
  ["absent content type", {}],
  [
    "duplicate content type",
    { "Content-Type": ["text/markdown", "text/plain"] },
  ],
  ["HTML content type", { "Content-Type": "text/html" }],
  [
    "non-UTF-8 charset",
    { "Content-Type": "text/markdown; charset=iso-8859-1" },
  ],
  [
    "content range",
    { "Content-Type": "text/markdown", "Content-Range": "bytes 0-900/1000" },
  ],
  [
    "unbalanced charset quotes",
    { "Content-Type": 'text/markdown; charset="utf-8' },
  ],
  [
    "encoded content",
    { "Content-Type": "text/markdown", "Content-Encoding": "gzip" },
  ],
] satisfies [string, OutgoingHttpHeaders][])(
  "rejects an upstream response with %s",
  async ([_description, headers], context) => {
    // given: a markdown body with absent, ambiguous or unsupported type information
    const endpoint = await loopback(context, (_request, response) => {
      response.writeHead(200, headers).end(markdown);
    });

    // when: the response arrives
    // then: the client rejects it before decoding
    await expect(readPricing(endpoint)).rejects.toThrow(/pricing response/);
  },
);

test.for([206, 302, 401, 503])(
  "rejects upstream status %d without a follow-up request",
  async (status, context) => {
    // given: an upstream returns a response other than a complete success
    let requests = 0;
    const endpoint = await loopback(context, (_request, response) => {
      requests++;
      response.writeHead(status, { Location: "/another" }).end(markdown);
    });

    // when: the client tries to acquire current pricing
    // then: it neither accepts the body nor requests another resource
    await expect(readPricing(endpoint)).rejects.toThrow(/pricing response/);
    expect(requests).toBe(1);
  },
);

test("rejects a markdown response with an unrecognised payload", async (context) => {
  // given: a successful response with a misleading media type
  const endpoint = await loopback(context, (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/markdown" }).end("{}");
  });

  // when: the client reads the document
  // then: transport success cannot establish rate evidence
  await expect(readPricing(endpoint)).rejects.toThrow(/pricing document/);
});

test.for(["declared", "chunked"])(
  "bounds %s response bytes",
  async (transfer, context) => {
    // given: an upstream sends a page whose body exceeds the allowed size
    const oversized = markdown + " ".repeat(512 * 1024);
    const endpoint = await loopback(context, (_request, response) => {
      response.setHeader("Content-Type", "text/markdown");
      if (transfer === "declared")
        response.setHeader("Content-Length", Buffer.byteLength(oversized));
      response.write(oversized);
      response.end();
    });

    // when: the client reads headers and streamed bytes
    // then: oversize evidence is refused using either framing mode
    await expect(readPricing(endpoint)).rejects.toThrow(/byte limit/);
  },
);

test("rejects a response that ends before its declared body length", async (context) => {
  // given: an upstream sends a complete looking document but declares more bytes
  const endpoint = await loopback(context, (_request, response) => {
    response
      .writeHead(200, {
        "Content-Type": "text/markdown",
        "Content-Length": Buffer.byteLength(markdown) + 10,
      })
      .end(markdown);
  });

  // when: the client sees the connection close before the declared length
  // then: it refuses to decode the partial response
  await expect(readPricing(endpoint)).rejects.toThrow(/pricing request/);
});

test("times out even after headers and partial body bytes arrive", async (context) => {
  // given: the upstream starts a response and leaves it open
  let started = false;
  const endpoint = await loopback(context, (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/markdown" });
    response.write("# Pricing\n");
    started = true;
  });

  // when: the refresh reaches its acquisition deadline
  // then: it returns a transport failure
  await expect(readPricing(endpoint, { timeoutMs: 200 })).rejects.toThrow(
    /pricing request/,
  );
  expect(started).toBe(true);
});

test("rejects when an acquisition spans two UTC dates", async (context) => {
  // given: an otherwise valid page acquired over UTC midnight
  const endpoint = await loopback(context, (_request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" }).end(markdown);
  });
  const sequence = [
    new Date("2026-12-27T23:59:59.999Z"),
    new Date("2026-12-28T00:00:00.000Z"),
  ];

  // when: the client observes dates at both ends of acquisition
  // then: neither day is assigned to the response
  await expect(
    readPricing(endpoint, { now: () => sequence.shift()! }),
  ).rejects.toThrow(/UTC date/);
});

test("bundles immutable dated evidence for the observed GPT-6 family", () => {
  // given: the bundled rows from the observed OpenAI Standard short-context table
  // when: the package exposes the baseline
  // then: every rate carries the same observed day and source evidence fingerprint
  expect(bundledRates).toHaveLength(8);
  expect(Object.isFrozen(bundledRates)).toBe(true);
  for (const rate of bundledRates) {
    expect(Object.isFrozen(rate)).toBe(true);
    expect(rate).toMatchObject({
      priceDate,
      acquiredAt,
      source: "https://developers.openai.com/api/docs/pricing/",
      tier: "standard-short-context",
      evidenceDigest:
        "6afeb283f6b6c552a91a5157be8b1c81dc9090d0f189e1f7ad8988fbf4917030",
    });
    expect(rate.model).toMatch(/^gpt-6[.-]/);
  }
  expect(bundledRates).toContainEqual(
    expect.objectContaining({
      model: "gpt-6-luna",
      inputUsdPerMillion: "0.10",
      cachedInputUsdPerMillion: "0.01",
      outputUsdPerMillion: "0.50",
    }),
  );
});
