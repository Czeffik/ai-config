import { expect, it } from "vitest";
import {
  decodeLocalTurn,
  localArgs,
} from "../../../src/infrastructure/codex/local.js";

it("restricts the local process to the selected ChatGPT model and prompt", () => {
  // given: an explicit model
  const choice = { model: "gpt-6.2-sol", effort: "medium" };
  // when: building a local invocation
  const args = localArgs(choice);
  // then: disable user overrides and tools
  expect(args).toEqual([
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    "--sandbox",
    "read-only",
    "--model",
    choice.model,
    "-c",
    'model_reasoning_effort="medium"',
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"',
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'approval_policy="never"',
    "--disable",
    "shell_tool",
    "--disable",
    "apps",
    "--disable",
    "plugins",
    "--disable",
    "multi_agent",
    "--disable",
    "multi_agent_v2",
    "--disable",
    "image_generation",
    "--output-schema",
    "answer.json",
    "-",
  ]);
});

it("omits a client-default reasoning effort while retaining isolation", () => {
  // given: a requested model using the client default
  const choice = { model: "gpt-6.2-sol" };
  // when: building the local invocation
  const args = localArgs(choice);
  // then: only the explicit effort option differs
  const withEffort = localArgs({ ...choice, effort: "medium" });
  expect(args).toEqual([...withEffort.slice(0, 9), ...withEffort.slice(11)]);
  expect(args.join(" ")).not.toContain("model_reasoning_effort");
});
it("keeps measured usage when a stopped process supplied no usable answer", () => {
  // given: a completed stream without a final message
  const stream =
    '{"type":"turn.completed","usage":{"input_tokens":31,"cached_input_tokens":7,"output_tokens":5}}';
  // when: decoding protocol counters
  const result = decodeLocalTurn(stream);
  // then: don't fill absent fields or infer success
  expect(result.usage).toMatchObject({
    inputTokens: 31,
    cachedInputTokens: 7,
    outputTokens: 5,
    reasoningOutputTokens: null,
  });
  expect(result.answer).toBeUndefined();
});

it("rejects tool use and malformed counters even with an answer", () => {
  // given: an unexpected tool item and inconsistent input counters
  const lines = [
    '{"type":"item.completed","item":{"type":"command_execution"}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}',
    '{"type":"turn.completed","usage":{"input_tokens":2,"cached_input_tokens":3}}',
  ];
  // when: decoding
  const result = decodeLocalTurn(lines.join("\n"));
  // then: don't rely on the answer or counters
  expect(result.usage).toBeNull();
  expect(result.answer).toBeUndefined();
});
