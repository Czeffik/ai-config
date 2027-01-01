import { createHash } from "node:crypto";
import { join } from "node:path";
import { expect } from "vitest";
import type { TaskPreview } from "../../src/domain/project-guidance.js";
import { ordersAcceptance } from "./project-acceptance.js";
import type { projectCli } from "./project-cli.js";

const { policy, phases } = ordersAcceptance;
type Phase = Exclude<keyof typeof phases, "committing">;
type Fixture = ReturnType<typeof projectCli>;
const sha = (text: string) =>
  "sha256:" + createHash("sha256").update(text).digest("hex");

export function expectSubmission(
  fixture: Fixture,
  id: number,
  phase: Phase | "initialPlanning",
  preview: TaskPreview,
  call: { requested: unknown; guidance: unknown; role: string },
) {
  const expected =
    phase === "initialPlanning"
      ? ordersAcceptance.initialPlanning
      : phases[phase];
  const projection =
    phase === "initialPlanning"
      ? preview.initialPlanning
      : phase === "detailing"
        ? preview.detail
        : preview.phases.find((p) => p.phase === phase)!;
  if (!projection)
    throw Error("The requested phase is absent from the preview.");
  const { argv, cwd, schema, prompt } = fixture.submission(id);
  const context = JSON.parse(prompt.trimEnd().split("\n").at(-1)!);
  const { role } = expected;
  expect(context.role).toBe(role);
  expect(schema).toMatchObject({ required: expected.schemaRequired });
  if (phase === "planning" || phase === "initialPlanning")
    expect(schema).toMatchObject({
      properties: {
        steps: { items: { required: phases.planning.stepSchemaRequired } },
      },
    });
  expect(argv).toEqual(
    expect.arrayContaining([...policy.requiredArgs, ...policy.configuration]),
  );
  expect(argv[argv.indexOf("--model") + 1]).toBe(expected.choice.model);
  expect(argv).toContain(
    'model_reasoning_effort="' + expected.choice.effort + '"',
  );
  expect(argv).toContain(
    "projects={" + JSON.stringify(cwd) + '={"trust_level"="untrusted"}}',
  );
  const writable =
    phase === "implementing" || phase === "correcting"
      ? expected.paths
          .map((path) => "," + JSON.stringify(join(cwd, path)) + '="write"')
          .join("")
      : "";
  expect(argv).toContain(
    'permissions={"runner-role"={"filesystem"={":root"="deny",":minimal"="read",":slash_tmp"="deny",":tmpdir"="deny",' +
      JSON.stringify(cwd) +
      '="read"' +
      writable +
      '},"network"={"enabled"=false}}}',
  );
  for (const flag of policy.forbiddenFlags) expect(argv).not.toContain(flag);
  for (const [flag, features] of [
    ["--disable", policy.disabledFeatures],
    ["--enable", policy.enabledFeatures],
  ] as const)
    expect(
      argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1]] : [])),
    ).toEqual(features);
  expect(preview.policy).toMatchObject(policy.preview);
  expect(projection.requested).toMatchObject(expected.choice);
  expect(call).toMatchObject({ role, requested: expected.choice });
  const delivered = prompt.slice(
    prompt.indexOf(projection.instruction),
    prompt.lastIndexOf("\n\n"),
  );
  expect(delivered).toContain(projection.instruction);
  if (phase === "implementing" || phase === "correcting") {
    expect(prompt).toContain(
      "Before returning, check your edits against the approved assignment",
    );
    expect(prompt).toContain("Finish any known missing work in the same turn");
    expect(schema).toMatchObject({
      properties: {
        incomplete: { anyOf: expect.arrayContaining([{ type: "null" }]) },
      },
    });
  }
  expect(delivered).toContain("Project instructions take precedence");
  expect(delivered).toContain("Never extend a sibling");
  expect(delivered).toContain("System, user and enforced runtime constraints");
  const scope =
    phase === "initialPlanning"
      ? []
      : [{ files: expected.paths, subjects: expected.subjects }];
  expect(prompt.slice(0, prompt.indexOf(projection.instruction) - 2)).toBe(
    projection.template,
  );
  expect(projection.templateDigest).toBe(sha(projection.template));
  expect(projection.deliveredDigest).toBe(sha(delivered));
  expect(projection.instructionBytes).toBe(
    Buffer.byteLength(projection.template + "\n\n" + delivered),
  );
  expect(delivered).toContain(JSON.stringify(scope));
  for (const { source, delivery, fragment } of expected.sources) {
    expect(projection.selected).toContainEqual(
      expect.objectContaining({ source, delivery }),
    );
    expect(preview.sources[source]!.text).toContain(fragment);
    expect(delivered).toContain(fragment);
  }
  for (const source of expected.exclusions) {
    expect(projection.selected.map((s) => s.source)).not.toContain(source);
    expect(delivered).not.toContain("## " + source + "\n");
  }
  for (const excluded of policy.promptExclusions)
    expect(prompt).not.toContain(excluded);
  const selected = projection.selected.map((entry) => {
    const { text, revision, digest, excerptDigest } =
      preview.sources[entry.source]!;
    expect(delivered).toContain(
      "## " + entry.source.replace(/^project:/, "") + "\n\n" + text,
    );
    expect(sha(text)).toBe(excerptDigest);
    return { ...entry, revision, digest, excerptDigest };
  });
  expect(call.guidance).toMatchObject({
    phase: phase === "initialPlanning" ? "planning" : phase,
    scope,
    selected,
    skipped: projection.skipped,
    digest: projection.digest,
    templateDigest: sha(
      prompt.slice(0, prompt.indexOf(projection.instruction) - 2),
    ),
    deliveredDigest: sha(delivered),
    observedUse: null,
    observedSettings: null,
  });
  return context;
}

export function expectCommitPreparation(
  preview: TaskPreview,
  change: unknown,
  reviewedDiff: string,
) {
  const expected = phases.committing;
  const projection = preview.phases.find((p) => p.phase === "committing")!;
  const selected = projection.selected.map((entry) => {
    const { revision, digest, excerptDigest } = preview.sources[entry.source]!;
    return { ...entry, revision, digest, excerptDigest };
  });
  const sections = (delivery: "inline" | "reference") =>
    projection.selected
      .filter((entry) => entry.delivery === delivery)
      .map(
        ({ source }) =>
          "## " +
          source.replace(/^project:/, "") +
          "\n\n" +
          preview.sources[source]!.text,
      );
  const references = sections("reference");
  const content = [
    projection.instruction,
    ...sections("inline"),
    ...(references.length
      ? ["# Required references from the pinned revisions", ...references]
      : []),
  ].join("\n\n");
  for (const { source, delivery, fragment } of expected.sources) {
    expect(selected).toContainEqual(
      expect.objectContaining({ source, delivery }),
    );
    expect(content).toContain(fragment);
  }
  for (const source of expected.exclusions)
    expect(selected.map((entry) => entry.source)).not.toContain(source);
  expect(projection.requested).toBeNull();
  expect(change).toMatchObject({
    paths: expected.paths,
    subject: ordersAcceptance.plan.steps[0].title,
    tests: ordersAcceptance.plan.steps[0].tests,
    diffDigest: sha(reviewedDiff),
    reviewSession: "offline-4",
    guidance: {
      role: "runner",
      phase: "committing",
      scope: [{ files: expected.paths, subjects: expected.subjects }],
      selected,
      skipped: projection.skipped,
      digest: projection.digest,
      deliveredDigest: sha(content),
    },
  });
}
