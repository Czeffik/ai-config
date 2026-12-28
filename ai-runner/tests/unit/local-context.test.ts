import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  prepareLocalContext,
  prepareLocalContextRequest,
} from "../../src/domain/local-context.js";
import { deliverLocal, type Request } from "../../src/domain/local.js";
import acceptance from "../fixtures/local-context-acceptance.json" with { type: "json" };
import {
  fixtureHead,
  localContextFixture,
  localGuidance,
  sha256,
} from "../fixtures/local-context.js";
import {
  analysis,
  cleanReview,
  draft,
  localFixture,
  plan,
  requirement,
} from "./local-fixture.js";

const architecturePath = "rules/architecture.md";
const architectureSection = "application-and-component-architecture";
const architectureEvidence = acceptance.team.everyLayout.required.find(
  ({ source }) => source === `${architecturePath}#${architectureSection}`,
)!;
const architecture = readFileSync(
  new URL("../fixtures/local-context-architecture.md", import.meta.url),
  "utf8",
);
const settings = { model: "gpt-6.2-sol", effort: "high" } as const;
const facts = { observedHead: fixtureHead, attempt: 1 };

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

function prepareOrders(explicit: "baseline" | "team") {
  const result = prepareLocalContext(
    { ...localContextFixture(), explicit, task: requirement },
    sha256,
  );
  if (result.kind !== "prepared") throw Error(result.reason);
  return result;
}

function changeArchitecture(
  update: (
    doc: ReturnType<typeof localGuidance>,
  ) => ReturnType<typeof localGuidance>,
) {
  const command = localContextFixture();
  const distribution = command.distribution!;
  return {
    ...command,
    distribution: {
      ...distribution,
      documents: distribution.documents.map((doc) =>
        doc.path === architecturePath ? update(doc) : doc,
      ),
    },
  };
}

describe("Orders planner context", () => {
  it("reproduces the missing rule in the existing workflow", async () => {
    // given: the existing Orders case and its synthetic planning responses
    // when: the workflow constructs the planner request
    const planner = await captureOrdersPlanner();
    // then: the measured baseline omits the domain responsibility guidance
    expect(Buffer.byteLength(planner.prompt)).toBe(3169);
    expect(planner.prompt).toContain(requirement);
    for (const fragment of architectureEvidence.fragments)
      expect(planner.prompt).not.toContain(fragment);
  });

  it.each(["baseline", "team"] as const)(
    "previews and prepares the same Orders request through %s",
    async (explicit) => {
      // given: the measured Orders request and an overridden context preference
      const original = await captureOrdersPlanner();
      const preference = explicit === "team" ? "baseline" : "team";
      // when: the full role projection prepares the actual Orders planner request
      const outcome = prepareLocalContext(
        { ...localContextFixture(), explicit, preference, task: requirement },
        sha256,
      );
      expect(outcome.kind).toBe("prepared");
      if (outcome.kind !== "prepared") throw Error(outcome.reason);
      const { preview } = outcome;
      const planner = preview.roles.planner;
      const prepared = prepareLocalContextRequest(
        outcome,
        original,
        facts,
        sha256,
      );
      expect(prepared.kind).toBe("ready");
      if (prepared.kind !== "ready") throw Error(prepared.reason);
      // then: the safe preview and request agree on original text, model and digest
      expect(preview).toMatchObject({
        version: 1,
        mode: explicit,
        selectionSource: "explicit",
      });
      expect(planner).toMatchObject({
        requested: settings,
        actualModel: null,
        actualEffort: null,
      });
      expect(Object.isFrozen(outcome)).toBe(true);
      expect(Object.isFrozen(planner.requested)).toBe(true);
      expect(Object.isFrozen(planner.sources)).toBe(true);
      expect(JSON.stringify(preview)).not.toContain(requirement);
      expect(JSON.stringify(preview)).not.toContain(
        architectureEvidence.fragments[0],
      );
      expect(prepared.request).toMatchObject({
        role: "planner",
        taskId: original.taskId,
        schema: original.schema,
      });
      expect(prepared.request.prompt.endsWith(original.prompt)).toBe(true);
      expect(prepared.requested).toEqual(settings);
      const prefix = prepared.request.prompt.slice(0, -original.prompt.length);
      expect(planner.instructionBytes).toBe(Buffer.byteLength(prefix));
      expect(planner.projectionDigest).toBe(`sha256:${sha256(prefix)}`);
      expect(prepared.projectionDigest).toBe(planner.projectionDigest);
      if (explicit === "baseline") {
        expect(planner.sources).toEqual([]);
        expect(prepared.request).toEqual({
          role: original.role,
          taskId: original.taskId,
          schema: original.schema,
          prompt: original.prompt,
        });
      } else {
        expect(planner.sources).toContainEqual({
          root: "distribution",
          path: architecturePath,
          section: architectureSection,
          reason: "role-guidance",
        });
        const originalIntroduction = architecture
          .split("\n### ", 1)[0]!
          .trimEnd();
        expect(prefix).toContain(originalIntroduction);
        for (const fragment of architectureEvidence.fragments)
          expect(prefix).toContain(fragment);
      }
    },
  );

  it.each([
    ["team", "team", "preference"],
    [undefined, "baseline", "default"],
  ] as const)(
    "resolves mode with preference %s",
    (preference, mode, selectionSource) => {
      // given: no explicit mode and an optional preference
      const { explicit: _explicit, ...fixture } = localContextFixture();
      const command = { ...fixture, ...(preference ? { preference } : {}) };
      // when: the context is prepared
      const result = prepareLocalContext(command, sha256);
      // then: the winning choice and its source are reported
      expect(result).toMatchObject({
        kind: "prepared",
        preview: { mode, selectionSource },
      });
      if (result.kind === "prepared" && mode === "baseline")
        expect(result.preview.roles.planner.instructionBytes).toBe(0);
    },
  );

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
  ])("rejects settings containing %s", (_description, invalid) => {
    // given: a syntactically supplied but invalid role override
    const command = {
      ...localContextFixture(),
      overrides: { planner: invalid as typeof settings },
    };
    // when: the context is prepared
    const outcome = prepareLocalContext(command, sha256);
    // then: the preflight returns only its safe failure code
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-settings" });
  });

  it("rejects a malformed digest from the hashing port", () => {
    // given: verified baseline settings and a hash with a 64-character non-hex value
    const digest = () => "g".repeat(64);
    // when: the context is prepared
    const outcome = prepareLocalContext(
      { ...localContextFixture(), explicit: "baseline" },
      digest,
    );
    // then: the malformed value cannot form a preview identity
    expect(outcome).toEqual({ kind: "rejected", reason: "invalid-digest" });
  });

  it.each([
    architecturePath,
    "skills/implement-change/references/implement-one-assignment.md",
  ])("does not send any request when %s is missing", async (path) => {
    // given: an Orders request and a distribution missing an early or late role source
    const fixture = localFixture([plan]);
    const original = await captureOrdersPlanner();
    const command = localContextFixture();
    const distribution = command.distribution!;
    // when: the operator preflights and only sends a successful projection
    const outcome = prepareLocalContext(
      {
        ...command,
        distribution: {
          ...distribution,
          documents: distribution.documents.filter((doc) => doc.path !== path),
        },
      },
      sha256,
    );
    if (outcome.kind === "prepared") {
      const prepared = prepareLocalContextRequest(
        outcome,
        original,
        facts,
        sha256,
      );
      if (prepared.kind === "ready")
        await fixture.ports.ask({ ...original, ...prepared.request });
    }
    // then: the early receiver observes no requests, including when the missing source serves late roles
    expect(outcome).toEqual({ kind: "rejected", reason: "missing-source" });
    expect(fixture.effects).toEqual([]);
  });

  it.each([
    [
      "an absent heading",
      "## Unrelated guidance\n\nSome text.",
      "missing-section",
    ],
    [
      "an empty section",
      "## Application and component architecture\n\n",
      "missing-section",
    ],
    [
      "a repeated heading",
      "## Application and component architecture\n\nFirst.\n\n## Application and component architecture\n\nSecond.",
      "source-conflict",
    ],
  ])("rejects a team source with %s", (_description, text, reason) => {
    // given: the architecture source cannot yield one supported section
    const outcome = prepareLocalContext(
      changeArchitecture(() => localGuidance(architecturePath, text)),
      sha256,
    );
    // then: the preflight reports a closed reason
    expect(outcome).toEqual({ kind: "rejected", reason });
  });

  it("rejects a recognizable credential before hashing a team source", () => {
    // given: a modified source with a synthetic credential and a digest trap
    const command = changeArchitecture((doc) => ({
      ...doc,
      text: doc.text + "\nAuthorization: Bearer synthetic_test_secret",
    }));
    const digest = () => {
      throw Error("A rejected source must never be hashed");
    };
    // when: preflight checks the source
    const outcome = prepareLocalContext(command, digest);
    // then: only a closed refusal reaches the caller
    expect(outcome).toEqual({ kind: "rejected", reason: "unsafe-source" });
  });

  it("rejects a credential in the actual request before reaching the receiver", async () => {
    // given: a valid context and an Orders request with a synthetic credential
    const fixture = localFixture([plan]);
    const original = await captureOrdersPlanner();
    const context = prepareOrders("team");
    // when: request preparation sees the credential
    const prompt =
      original.prompt + "\nAuthorization: Bearer synthetic_test_secret";
    const prepared = prepareLocalContextRequest(
      context,
      { ...original, prompt },
      facts,
      sha256,
    );
    if (prepared.kind === "ready")
      await fixture.ports.ask({ ...original, ...prepared.request });
    // then: the receiver sees no request and the error contains no secret
    expect(prepared).toEqual({ kind: "rejected", reason: "unsafe-request" });
    expect(fixture.requests).toEqual([]);
  });

  it("refuses a role outside the preflight role set", async () => {
    // given: a valid context and a request naming a foreign role
    const original = await captureOrdersPlanner();
    const context = prepareOrders("team");
    // when: the attempt asks for a role outside the six supported roles
    const prepared = prepareLocalContextRequest(
      context,
      { ...original, role: "researcher" as Request["role"] },
      facts,
      sha256,
    );
    // then: workspace settings cannot add call authority
    expect(prepared).toEqual({ kind: "rejected", reason: "role-not-prepared" });
  });
});
