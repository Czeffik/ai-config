import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface RequestRecord {
  readonly input?: readonly {
    type: string;
    call_id?: string;
    output?: unknown;
  }[];
  readonly tools?: readonly {
    type: string;
    name?: string;
    tools?: readonly { name?: string }[];
  }[];
  readonly text?: {
    readonly format?: {
      readonly type?: string;
      readonly strict?: boolean;
      readonly schema?: {
        readonly properties?: Readonly<Record<string, unknown>>;
        readonly required?: readonly string[];
        readonly additionalProperties?: boolean;
      };
    };
  };
}

export async function loopbackResponses(command: string, output: object) {
  return responsesFixture(
    [
      {
        type: "function_call",
        name: "exec_command",
        call_id: "fixture-call",
        arguments: JSON.stringify({ cmd: command, login: false }),
      },
    ],
    { result: output },
  );
}

export async function responsesFixture(
  calls: readonly object[],
  output: object,
  { requireStrictFormat = false } = {},
) {
  const requests: RequestRecord[] = [];
  const sse = (...events: object[]) =>
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const done = (id: string) => ({
    type: "response.completed",
    response: {
      id,
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    },
  });
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/responses") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    try {
      requests.push(
        JSON.parse(Buffer.concat(chunks).toString("utf8")) as RequestRecord,
      );
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (requireStrictFormat) {
      const format = requests.at(-1)?.text?.format;
      const { properties, required, additionalProperties } =
        format?.schema ?? {};
      const names = Object.keys(properties ?? {});
      if (
        format?.type !== "json_schema" ||
        format.strict !== true ||
        additionalProperties !== false ||
        !Array.isArray(required) ||
        required.length !== names.length ||
        !names.every((name) => required.includes(name))
      ) {
        response.writeHead(400, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            error: {
              message: "Synthetic schema details",
              type: "invalid_request_error",
              param: "text.format.schema",
              code: "invalid_json_schema",
            },
          }),
        );
        return;
      }
    }
    response.setHeader("Content-Type", "text/event-stream");
    const call = calls[requests.length - 1];
    if (call) {
      const id = `fixture-tool-${requests.length}`;
      response.end(
        sse(
          { type: "response.created", response: { id } },
          { type: "response.output_item.done", item: call },
          done(id),
        ),
      );
    } else if (requests.length === calls.length + 1) {
      response.end(
        sse(
          { type: "response.created", response: { id: "fixture-complete" } },
          {
            type: "response.output_item.done",
            item: {
              type: "message",
              id: "fixture-message",
              role: "assistant",
              phase: "final_answer",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(output),
                },
              ],
            },
          },
          done("fixture-complete"),
        ),
      );
    } else {
      response.writeHead(409).end();
    }
  });
  await new Promise<void>((ready, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", ready),
  );
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () =>
      new Promise<void>((closed) => {
        server.closeAllConnections();
        server.close(() => closed());
      }),
  };
}
