import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  prepareLocalContext,
  prepareLocalContextRequest,
} from "../../src/domain/local-context.js";
import { deliverLocal, type Request } from "../../src/domain/local.js";
import acceptance from "../fixtures/local-context-acceptance.json" with { type: "json" };
import {
  analysis,
  cleanReview,
  draft,
  localFixture,
  plan,
  requirement,
} from "./local-fixture.js";

const section = "Application and component architecture";
const architectureEvidence = acceptance.team.everyLayout.required.find(
  ({ source }) =>
    source === "rules/architecture.md#application-and-component-architecture",
);
if (!architectureEvidence)
  throw new Error("Missing frozen architecture expectation");

const architecture = readFileSync(
  new URL("../fixtures/local-context-architecture.md", import.meta.url),
  "utf8",
);
const settings = { model: "gpt-6.2-sol", effort: "high" };
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

async function captureOrdersPlanner(): Promise<Request> {
  const fixture = localFixture([analysis, draft(plan), cleanReview], {
    approve: false,
  });
  const result = await deliverLocal(requirement, fixture.ports);
  expect(result.kind).toBe("stopped");
  expect(fixture.effects).toEqual([
    "analyst",
    "planner",
    "planReviewer",
    "approve",
  ]);
  const planner = fixture.requests.find(({ role }) => role === "planner");
  if (!planner) throw new Error("The Orders workflow did not request a plan");
  return planner;
}

describe("Orders planner context", () => {
  it("reproduces the missing rule in the existing workflow", async () => {
    // given: the existing Orders case and its synthetic planning responses
    // when: the workflow constructs the planner request
    const planner = await captureOrdersPlanner();

    // then: the measured baseline omits the domain responsibility guidance
    expect(Buffer.byteLength(planner.prompt)).toBe(3169);
    expect(planner.prompt).toContain(requirement);
    for (const fragment of architectureEvidence.fragments) {
      expect(planner.prompt).not.toContain(fragment);
    }
  });
});

describe("planner projection boundary", () => {
  it.each(["baseline", "team"] as const)(
    "previews and prepares the same Orders request through %s",
    async (explicit) => {
      // given: the measured Orders request and an overridden context preference
      const original = await captureOrdersPlanner();
      const opposite = explicit === "team" ? "baseline" : "team";

      // when: the planner projection is prepared
      const outcome = prepareLocalContext(
        { explicit, preference: opposite, settings, architecture },
        sha256,
      );
      // then: the preview contains frozen metadata and the requested settings
      expect(outcome.kind).toBe("prepared");
      if (outcome.kind !== "prepared") throw new Error(outcome.reason);
      const { preview } = outcome;
      expect(preview).toMatchObject({
        version: 1,
        mode: explicit,
        selectionSource: "explicit",
        role: "planner",
        requested: settings,
        actualModel: null,
        actualEffort: null,
      });
      expect(JSON.stringify(preview)).not.toContain(requirement);
      expect(JSON.stringify(preview)).not.toContain(
        architectureEvidence.fragments[0],
      );
      expect(Object.isFrozen(outcome)).toBe(true);
      expect(Object.isFrozen(preview.requested)).toBe(true);
      expect(Object.isFrozen(preview.sources)).toBe(true);

      // when: that projection prepares the existing request
      const prepared = prepareLocalContextRequest(outcome, original);

      // then: the added prefix, preserved schema and byte counts match the preview
      expect(prepared.kind).toBe("ready");
      if (prepared.kind !== "ready") throw new Error(prepared.reason);
      expect(prepared.request).toMatchObject({
        role: "planner",
        taskId: original.taskId,
        schema: original.schema,
      });
      expect(prepared.request.prompt.endsWith(original.prompt)).toBe(true);
      expect(prepared.requested).toEqual(settings);

      const prefix = prepared.request.prompt.slice(0, -original.prompt.length);
      expect(preview.instructionBytes).toBe(Buffer.byteLength(prefix));
      expect(preview.projectionDigest).toBe(`sha256:${sha256(prefix)}`);
      expect(prepared.projectionDigest).toBe(preview.projectionDigest);
      if (explicit === "baseline") {
        expect(preview.sources).toEqual([]);
        expect(prepared.request).toEqual(original);
      } else {
        expect(preview.sources).toEqual([
          { path: "rules/architecture.md", section },
        ]);
        for (const fragment of architectureEvidence.fragments) {
          expect(prefix).toContain(fragment);
        }
        expect(prefix).toContain(architecture.trimEnd());
      }
    },
  );

  it("uses the supplied preference when the explicit choice is absent", () => {
    // given: verified inputs and a team preference without an explicit mode
    const command = { preference: "team", settings, architecture } as const;

    // when: the planner projection is prepared
    const outcome = prepareLocalContext(command, sha256);

    // then: the preview attributes team to the preference
    expect(outcome).toMatchObject({
      kind: "prepared",
      preview: { mode: "team", selectionSource: "preference" },
    });
  });

  it("defaults to baseline without any additional sources", () => {
    // given: only the requested model settings
    const command = { settings };

    // when: the planner projection is prepared
    const outcome = prepareLocalContext(command, sha256);

    // then: baseline adds no source or instruction bytes
    expect(outcome).toMatchObject({
      kind: "prepared",
      preview: {
        mode: "baseline",
        selectionSource: "default",
        sources: [],
        instructionBytes: 0,
      },
    });
  });

  it.each([
    [
      "a malformed model identifier",
      { ...settings, model: "model with spaces" },
    ],
    [
      "a credential in the model field",
      { ...settings, model: "sk-synthetic_test_credential" },
    ],
    ["an unsupported effort", { ...settings, effort: "maximum" }],
  ])("rejects settings containing %s", (_description, invalidSettings) => {
    // given: one invalid field in otherwise valid planner settings
    const command = {
      explicit: "team",
      settings: invalidSettings,
      architecture,
    } as const;

    // when: the planner projection is prepared
    const outcome = prepareLocalContext(command, sha256);

    // then: preflight returns only the safe settings refusal
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-settings" });
  });

  it("rejects a malformed digest from the hashing port", () => {
    // given: verified baseline settings and a hash with a 64-character non-hex value
    const digest = () => "g".repeat(64);

    // when: the planner projection is prepared
    const outcome = prepareLocalContext({ settings }, digest);

    // then: a preview cannot be formed from the invalid digest
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-digest" });
  });

  it("rejects team without its source before a request can be sent", async () => {
    // given: an Orders request, an in-memory receiver and a missing team source
    const fixture = localFixture([plan]);
    const original = await captureOrdersPlanner();
    const command = { explicit: "team", settings } as const;

    // when: a request is attempted after preflight
    const outcome = prepareLocalContext(command, sha256);
    if (outcome.kind === "prepared") {
      const prepared = prepareLocalContextRequest(outcome, original);
      if (prepared.kind === "ready") await fixture.ports.ask(prepared.request);
    }
    // then: preflight refuses and the receiver observes no requests
    expect(outcome).toEqual({
      kind: "rejected",
      reason: "missing-architecture",
    });
    expect(fixture.effects).toEqual([]);
  });

  it.each([
    ["an absent heading", "## Unrelated guidance\n\nSome text."],
    ["an empty section", `## ${section}\n\n`],
    [
      "a repeated heading",
      `## ${section}\n\nFirst.\n\n## ${section}\n\nSecond.`,
    ],
  ])("rejects a team source with %s", (_description, architecture) => {
    // given: a supplied source without one populated instance of the required section
    const command = { explicit: "team", settings, architecture } as const;

    // when: the team instructions are selected
    const outcome = prepareLocalContext(command, sha256);

    // then: the source cannot yield a projection
    expect(outcome).toEqual({
      kind: "rejected",
      reason: "unsupported-architecture",
    });
  });

  it("rejects a recognizable credential before hashing a team source", () => {
    // given: a source containing a synthetic credential and a digest trap
    const command = {
      explicit: "team",
      settings,
      architecture:
        architecture + "\nAuthorization: Bearer synthetic_test_secret",
    } as const;
    const digest = () => {
      throw new Error("A rejected source must never be hashed");
    };

    // when: the team instructions are selected
    const outcome = prepareLocalContext(command, digest);

    // then: the refusal carries only the safe reason
    expect(outcome).toEqual({
      kind: "rejected",
      reason: "unsafe-architecture",
    });
  });

  it("rejects a credential in the request prompt before reaching the receiver", async () => {
    // given: a valid team projection and an Orders request with a synthetic credential
    const fixture = localFixture([plan]);
    const original = await captureOrdersPlanner();
    const outcome = prepareLocalContext(
      { explicit: "team", settings, architecture },
      sha256,
    );
    if (outcome.kind !== "prepared") throw new Error(outcome.reason);
    const prompt =
      original.prompt + "\nAuthorization: Bearer synthetic_test_secret";

    // when: a request is attempted after applying the projection
    const prepared = prepareLocalContextRequest(outcome, {
      ...original,
      prompt,
    });
    if (prepared.kind === "ready") await fixture.ports.ask(prepared.request);

    // then: the refusal carries only the safe reason and the receiver sees no request
    expect(prepared).toEqual({ kind: "rejected", reason: "unsafe-request" });
    expect(fixture.requests).toEqual([]);
  });

  it("rejects a mismatched request role at the planner boundary", async () => {
    // given: a planner projection and a request naming another role
    const original = await captureOrdersPlanner();
    const outcome = prepareLocalContext(
      { explicit: "team", settings, architecture },
      sha256,
    );
    if (outcome.kind !== "prepared") throw new Error(outcome.reason);

    // when: the prepared planner context is applied to an analyst request
    const request = prepareLocalContextRequest(outcome, {
      ...original,
      role: "analyst",
    });

    // then: the planner projection cannot be reused for another role
    expect(request).toEqual({
      kind: "rejected",
      reason: "role-not-prepared",
    });
  });
});
