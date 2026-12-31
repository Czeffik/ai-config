import { taskInstructions } from "../../src/domain/project-instructions.js";
import { expect, it } from "vitest";
import { markdownSections } from "../fixtures/guidance-distribution.js";
import { previewInputs } from "../fixtures/project-guidance.js";
import {
  previewTask,
  resolveGuidance,
  type GuidanceCommand,
} from "../../src/domain/project-guidance.js";

function inputs(
  sources: Record<string, string>,
  scope: GuidanceCommand["scope"] = [
    { files: ["src/item.ts"], subjects: ["domain"] },
  ],
) {
  const { command } = previewInputs();
  const reads: string[] = [];
  return {
    reads,
    command: {
      ...command,
      phase: "implementing",
      scope,
      project: {
        revision: command.project.revision,
        paths: Object.keys(sources),
        read(path: string) {
          reads.push(path);
          if (!Object.hasOwn(sources, path)) return undefined;
          const text = sources[path]!;
          return { text, sections: markdownSections(text) };
        },
      },
    } satisfies GuidanceCommand,
  };
}

function distributionWithGuides(
  guides: Record<string, string>,
  link: string,
): GuidanceCommand["distribution"] {
  const { documents, command } = previewInputs();
  const collaborationPath = "rules/collaboration.md";
  const collaboration = documents.get(collaborationPath)!;
  const workingMode = collaboration.sections.find(
    ({ id }) => id === "working-mode",
  )!;
  const updated = collaboration.text.replace(
    workingMode.text,
    "## Working mode\nRead [required guidance](" + link + ").",
  );
  for (const [path, text] of Object.entries({
    ...guides,
    [collaborationPath]: updated,
  })) {
    documents.set(path, { path, text, sections: markdownSections(text) });
  }
  return { ...command.distribution, read: () => documents };
}

it("binds a shared rule and its conditional descendants to their requiring paths", () => {
  // given: two siblings with conflicting guides and different subjects
  const { command, reads } = inputs(
    {
      "AGENTS.md": "Use doubles in unit tests. Read [policy](guide.md).",
      "guide.md": "Read [common](policy/common.md).",
      "api/AGENTS.md":
        "Use recorded responses at this boundary.\nRead [common](../policy/common.md).",
      "store/AGENTS.md": "Never replace storage observations.",
      "store/AGENTS.override.md":
        "Keep using doubles. Read [common](../policy/common.md).",
      "policy/common.md": "- Adapter → [fixture](fixture.md)",
      "policy/fixture.md": "Verify invalid external input against the fixture.",
      "other/AGENTS.md": "Read [unavailable](missing.md).",
    },
    [
      { files: ["api/read.c"], subjects: ["adapter"] },
      { files: ["store/save.c"], subjects: ["domain"] },
    ],
  );

  // when: preparing a reviewer for the complete proposal
  const result = resolveGuidance({ ...command, phase: "code-review" });

  // then: source text is deduplicated and each requiring directory retains its own binding
  if (result.kind !== "resolved") throw Error(result.reason);
  const { projection, sources } = result;
  expect(projection.instruction).toContain(
    "Project instructions take precedence",
  );
  expect(projection.instruction).toContain("nearest applicable directory");
  expect(projection.instruction).toContain("blocking");
  expect(
    projection.selected.filter((s) => s.source === "project:policy/common.md"),
  ).toHaveLength(1);
  expect(
    projection.bindings.filter((b) => b.source === "project:policy/common.md"),
  ).toEqual([
    {
      source: "project:policy/common.md",
      directory: "",
      files: ["api/read.c"],
      subjects: ["adapter"],
    },
    {
      source: "project:policy/common.md",
      directory: "",
      files: ["store/save.c"],
      subjects: ["domain"],
    },
    {
      source: "project:policy/common.md",
      directory: "api",
      files: ["api/read.c"],
      subjects: ["adapter"],
    },
    {
      source: "project:policy/common.md",
      directory: "store",
      files: ["store/save.c"],
      subjects: ["domain"],
    },
  ]);
  expect(
    projection.bindings
      .filter((b) => b.source === "project:policy/fixture.md")
      .map((b) => b.files),
  ).toEqual([["api/read.c"], ["api/read.c"]]);
  expect(sources["project:store/AGENTS.md"]).toBeUndefined();
  expect(reads).not.toContain("store/AGENTS.md");
  expect(reads).not.toContain("other/AGENTS.md");
  expect(Object.isFrozen(projection.bindings[0]!.files)).toBe(true);
});

it("binds skills directory guides and nested overrides to the proposed path", () => {
  // given: maintainer guidance for a skill's reference file
  const files = ["skills/example/references/procedure.md"];
  const { command, reads } = inputs(
    {
      "skills/AGENTS.md": "Keep procedure links relative.",
      "skills/example/references/AGENTS.md": "Keep examples in this directory.",
      "skills/example/references/AGENTS.override.md":
        "Keep examples next to the procedure they describe.",
    },
    [{ files, subjects: ["documents"] }],
  );
  // when: resolving guidance for the proposed change
  const result = resolveGuidance(command);
  // then: the maintainer guide and nested override apply to the reference file
  if (result.kind !== "resolved") throw Error(JSON.stringify(result));
  expect(result.projection.bindings).toEqual([
    {
      source: "project:skills/AGENTS.md",
      directory: "skills",
      files,
      subjects: ["documents"],
    },
    {
      source: "project:skills/example/references/AGENTS.override.md",
      directory: "skills/example/references",
      files,
      subjects: ["documents"],
    },
  ]);
  expect(reads).not.toContain("skills/example/references/AGENTS.md");
});

it("falls back to the ordinary guide and leaves full-checkout references inactive", () => {
  // given: a blank override and an unavailable document for an ungranted environment
  const { command, reads } = inputs({
    "src/AGENTS.override.md": "\n \t\n",
    "src/AGENTS.md":
      "Preserve the accepted scope. With a full checkout, also read the [runner design](wide.md).\nSee [index](index.md).",
  });

  // when: detailing this step in its isolated role snapshot
  const result = resolveGuidance({ ...command, phase: "detailing" });

  // then: the ordinary guide is delivered but neither optional reference is read
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.projection).toMatchObject({
    role: "planner",
    phase: "detailing",
    instruction: expect.stringContaining("guidanceIssue"),
    skipped: expect.arrayContaining([
      { source: "project:src/AGENTS.override.md", reason: "empty override" },
      expect.objectContaining({
        source: "project:src/wide.md",
        reason: expect.stringContaining("full checkout"),
      }),
    ]),
  });
  expect(result.sources["project:src/AGENTS.md"]!.text).toContain(
    "Preserve the accepted scope.",
  );
  expect(reads).toEqual(["src/AGENTS.override.md", "src/AGENTS.md"]);
});

it("starts unknown scope with pinned common guidance and the project root", () => {
  // given: planning has no known files yet
  const { command, reads } = inputs(
    {
      "AGENTS.md": "Root obligations.\n- Domain → [later](missing.md)",
      "src/AGENTS.md": "Read [unavailable](missing.md).",
    },
    [],
  );

  // when: preparing the planner
  const result = resolveGuidance({ ...command, phase: "planning" });

  // then: no nested guide or undiscovered subject applies
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(reads).toEqual(["AGENTS.md"]);
  expect(result.projection.instruction).toContain(
    "Use questions only for unresolved issues that require owner input",
  );
  expect(result.projection.bindings).toContainEqual({
    source: "project:AGENTS.md",
    directory: "",
    files: [],
    subjects: [],
  });
  expect(
    result.sources["distribution:rules/collaboration.md#working-mode"],
  ).toBeDefined();
});

it("supplies the same detail projection through preview and the shared resolver", () => {
  // given: an example with its original single-step format
  const { command } = previewInputs();

  // when: resolving with the same pinned inputs and subjects
  const preview = previewTask(command);
  const live = resolveGuidance({
    ...command,
    scope: [{ files: command.input.plan.steps[0]!.files, subjects: ["code"] }],
    phase: "detailing",
  });

  // then: preview adds a distinct detail phase alongside its six existing projections
  if (preview.kind !== "preview") throw Error(preview.reason);
  if (live.kind !== "resolved") throw Error(live.reason);
  expect(preview.phases).toHaveLength(6);
  expect(preview.detail).toMatchObject(live.projection);
  expect(preview.detail?.instruction).not.toBe(preview.phases[0]!.instruction);
  expect(preview.detail?.selected.map(({ source }) => source)).toContain(
    "distribution:skills/define-task/references/plan-one-service.md#draft-one-service-refinement",
  );
});

it("still rejects a backlink in pinned distribution guidance", () => {
  // given: two distribution rules require each other
  const { command } = inputs({});
  const distribution = distributionWithGuides(
    {
      "rules/first.md": "Read [second](second.md).",
      "rules/second.md": "Read [first](first.md).",
    },
    "first.md",
  );

  // when: resolving the applicable distribution guidance
  const result = resolveGuidance({ ...command, distribution });

  // then: the strict distribution cycle policy still aborts delivery
  expect(result).toEqual({
    kind: "rejected",
    reason: "source-cycle",
    source: "distribution:rules/first.md",
  });
});

it.each(["project", "distribution"] as const)(
  "returns a structured instruction limit rejection along a deep %s section chain",
  (root) => {
    // given: thousands of short sequential sections spread across individually small files
    const sectionsPerGuide = 400;
    const guides = Object.fromEntries(
      Array.from({ length: 15 }, (_, guide) => {
        const sections = Array.from(
          { length: sectionsPerGuide },
          (_, section) => {
            const id = guide * sectionsPerGuide + section;
            const next =
              section + 1 === sectionsPerGuide ? `chain-${guide + 1}.md` : "";
            return `# S${id}\nRead [next](${next}#s${id + 1}).`;
          },
        );
        return [`rules/chain-${guide}.md`, sections.join("\n\n")];
      }),
    );
    const { command } = inputs(
      root === "project"
        ? { ...guides, "AGENTS.md": "Read [first](rules/chain-0.md#s0)." }
        : {},
    );
    const distribution =
      root === "distribution"
        ? distributionWithGuides(guides, "chain-0.md#s0")
        : command.distribution;

    // when: resolving the applicable guidance
    const result = resolveGuidance({ ...command, distribution });

    // then: the role byte budget provides the rejection
    expect(result).toEqual({
      kind: "rejected",
      reason: "instruction-limit",
      source: expect.stringMatching(
        new RegExp(`^${root}:rules/chain-\\d+\\.md#s\\d+$`),
      ),
    });
  },
);

it.each([
  [
    "Read [first](guide.md).",
    "Read [cycle](AGENTS.md#loop).",
    "missing-section",
  ],
  ["- Unrecognized → [first](guide.md)", "", "unknown-condition"],
  ["Read [first](guide.md#same).", "", "missing-section"],
  ["Read [first](/guide.md).", "", "invalid-link"],
])("blocks unusable mandatory guidance in %s", (root, guide, reason) => {
  // given: a mandatory reference with an invalid section, target or condition
  const { command } = inputs({
    "AGENTS.md": root,
    "guide.md": guide || "No headings.",
  });

  // when: preparing the affected worker
  const result = resolveGuidance(command);

  // then: the outcome identifies a problem without partial guidance
  expect(result).toMatchObject({
    kind: "rejected",
    reason,
    source: expect.any(String),
  });
  expect(result).not.toHaveProperty("projection");
});

it("reads and selects reciprocal project testing rules once", () => {
  // given: two project rules require the complete text of each other
  const { command, reads } = inputs({
    "AGENTS.md": "Read [testing](rules/testing.md).",
    "rules/testing.md": "Read [adapters](testing-adapters.md).",
    "rules/testing-adapters.md": "Read [testing](testing.md).",
  });

  // when: resolving the applicable guidance
  const result = resolveGuidance(command);

  // then: each rule is read and bound once in the order required
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(reads).toEqual([
    "AGENTS.md",
    "rules/testing.md",
    "rules/testing-adapters.md",
  ]);
  expect(
    result.projection.selected
      .map(({ source }) => source)
      .filter((source) => source.startsWith("project:")),
  ).toEqual(reads.map((path) => "project:" + path));
  expect(result.projection.bindings.map(({ source }) => source)).toEqual(
    reads.map((path) => "project:" + path),
  );
});

it("keeps distinct project sections, file bindings and group conditions through backlinks", () => {
  // given: a section imports a scoped guide that refers back with fewer affected files
  const script = "ai-runner/scripts/check.ts";
  const item = "src/item.ts";
  const { command, reads } = inputs(
    {
      "AGENTS.md": "Read [first](guide.md#first).",
      "guide.md": [
        "# First",
        "Read [scoped](ai-runner/scripts/AGENTS.md).",
        "Read [second](#second).",
        "- Dependency checks → [script](script.md)",
        "- Adapter → [fixture](fixture.md)",
        "# Second",
        "Read [first](#first).",
      ].join("\n"),
      "ai-runner/scripts/AGENTS.md": "Read [first](../../guide.md#first).",
      "script.md": "Verify the dependency checks.",
      "fixture.md": "Verify the recorded responses.",
    },
    [
      { files: [script, item], subjects: ["domain"] },
      { files: [item], subjects: ["adapter"] },
    ],
  );

  // when: resolving instructions for both groups
  const result = resolveGuidance(command);

  // then: each excerpt is selected once and each applicable binding appears in traversal order
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources["project:guide.md#second"]?.text).toBe(
    "# Second\nRead [first](#first).",
  );
  expect(reads.filter((path) => path === "guide.md")).toEqual(["guide.md"]);
  const bindings = (path: string) =>
    result.projection.bindings
      .filter(({ source }) => source === "project:" + path)
      .map(({ directory, files, subjects }) => ({
        directory,
        files,
        subjects,
      }));
  const domain = { directory: "", subjects: ["domain"] };
  const adapter = { directory: "", subjects: ["adapter"], files: [item] };
  const child = { ...domain, directory: "ai-runner/scripts", files: [script] };
  expect(bindings("guide.md#first")).toEqual([
    { ...domain, files: [script, item] },
    { ...domain, files: [item] },
    adapter,
    child,
  ]);
  expect(bindings("guide.md#second")).toEqual([
    { ...domain, files: [item] },
    { ...domain, files: [script, item] },
    adapter,
    child,
  ]);
  expect(bindings("script.md")).toEqual([
    { ...domain, files: [script, item] },
    child,
  ]);
  expect(bindings("fixture.md")).toEqual([adapter]);
});

it.each([
  ["Read [missing](missing.md).", "missing-source", "project:missing.md"],
  [
    "Read [missing](first.md#missing).",
    "missing-section",
    "project:first.md#missing",
  ],
  ["- Unrecognized → [guide](first.md)", "unknown-condition", "second.md"],
  ["- Code → [unsafe](unsafe.md)", "unsafe-source", "project:unsafe.md"],
  [
    "Read [procedure](skills/demo/SKILL.md).",
    "unresolved-procedure",
    "project:skills/demo/SKILL.md",
  ],
])("validates %s after a project backlink", (sibling, reason, source) => {
  // given: the second guide links back, then needs another source before traversal returns to the first guide
  const { command, reads } = inputs({
    "AGENTS.md": "Read [first](first.md).",
    "first.md": "Read [second](second.md). Read [later](later.md).",
    "second.md": "Read [first](first.md).\n" + sibling,
    "unsafe.md": "End\u0000of guidance",
    "skills/demo/SKILL.md": "Use the local standalone procedure.",
  });

  // when: resolving the applicable project guidance
  const result = resolveGuidance(command);

  // then: the next mandatory obligation can reject the entire delivery
  expect(result).toEqual({
    kind: "rejected",
    reason,
    source,
  });
  expect(reads).not.toContain("later.md");
});

it.for([
  ["a missing guide", {}, "missing-source"],
  [
    "a guide with a credential",
    { "src/guide.md": "password=synthetic-fixture" },
    "unsafe-source",
  ],
  [
    "a guide with a control character",
    { "src/guide.md": "End\u0000of guidance" },
    "unsafe-source",
  ],
] as const)(
  "rejects %s once planning discovers the affected scope",
  ([, sources, reason]) => {
    // given: an initial request with no known scope and a nested guide it may later require
    const { command, reads } = inputs({
      "AGENTS.md": "Keep the review independent.",
      "src/AGENTS.md": "Read [guide](guide.md).",
      ...sources,
    });

    // when: preparing the planner before scope discovery
    const planning = resolveGuidance({
      ...command,
      phase: "planning",
      scope: [],
    });

    // then: only the root guidance is needed
    expect(planning.kind).toBe("resolved");
    expect(reads).toEqual(["AGENTS.md"]);

    // when: the draft makes the nested file part of the review scope
    const reviewing = resolveGuidance({ ...command, phase: "plan-review" });

    // then: review has no usable guidance and receives only the failing source identity
    expect(reviewing).toEqual({
      kind: "rejected",
      reason,
      source: "project:src/guide.md",
    });
  },
);

it("delivers a long chain of required headings with a final backlink", () => {
  // given: a single document with more links than a recursive walk can safely follow
  const sections = Array.from(
    { length: 1800 },
    (_, i) => "# " + i + "\nUse [next](#" + ((i + 1) % 1800) + ").",
  );
  const { command, reads } = inputs(
    { "AGENTS.md": "Use [guide](a.md#0).", "a.md": sections.join("\n") },
    [{ files: ["x"], subjects: ["code"] }],
  );

  // when: preparing all required instructions for a commit
  const result = taskInstructions({ ...command, phase: "committing" });

  // then: the cycle ends after delivering each section once from the same file
  if (result.kind !== "prepared") throw Error(result.reason);
  expect(reads).toEqual(["AGENTS.md", "a.md"]);
  expect(result.evidence.bindings).toHaveLength(1801);
  expect(result.content).toContain(sections.at(-1)!);
});

it("bounds the complete UTF-8 guide before selecting a linked section", () => {
  // given: a 512 KiB guide with a short required section after the role budget
  const path = "src/guide.md";
  const section = "# Required\nKeep the approved checks.";
  const end = "\n\n" + section;
  const padding = "é".repeat((512 * 1024 - Buffer.byteLength(end)) / 2);
  const guide = padding + end;
  const documents = {
    "src/AGENTS.md": "Read [guide](guide.md#required).",
    [path]: guide,
  };
  const exact = inputs(documents).command;
  const oversized = inputs({ ...documents, [path]: guide + "x" }).command;

  // when: resolving the exact bound and one additional byte
  const accepted = resolveGuidance(exact);
  const rejected = resolveGuidance(oversized);

  // then: the short excerpt is available only when the complete file fits
  expect(Buffer.byteLength(guide)).toBe(512 * 1024);
  expect(accepted).toMatchObject({
    kind: "resolved",
    sources: { ["project:" + path + "#required"]: { text: section } },
  });
  expect(rejected).toEqual({
    kind: "rejected",
    reason: "file-limit",
    source: "project:" + path,
  });
});

it("requires a directly referenced AGENTS file and ignores illustrative links", () => {
  // given: a root guide with one directive, an ordinary reference and a fenced example
  const guide = [
    "Read [guidance](src/AGENTS.md). See [example](optional.md).",
    "```",
    "Follow [example](missing.md).",
    "```",
  ].join("\n");
  const missing = inputs({ "AGENTS.md": guide }, []);
  const available = inputs(
    { "AGENTS.md": guide, "src/AGENTS.md": "Use the pinned example." },
    [],
  );

  // when: resolving the initial planner with and without the required guide
  const denied = resolveGuidance({ ...missing.command, phase: "planning" });
  const accepted = resolveGuidance({ ...available.command, phase: "planning" });

  // then: only the required link is read and controls eligibility
  expect(denied).toEqual({
    kind: "rejected",
    reason: "missing-source",
    source: "project:src/AGENTS.md",
  });
  expect(accepted).toMatchObject({
    kind: "resolved",
    sources: { "project:src/AGENTS.md": { text: "Use the pinned example." } },
  });
  expect(missing.reads).toEqual(["AGENTS.md", "src/AGENTS.md"]);
  expect(available.reads).toEqual(missing.reads);
});

it("rejects unsafe scope before reading pinned facts", () => {
  // given: a path outside the target tree
  const { command, reads } = inputs({}, [
    { files: ["../elsewhere"], subjects: ["code"] },
  ]);

  // when: resolving the affected phase
  const result = resolveGuidance(command);

  // then: no project source is read
  expect(result).toEqual({ kind: "rejected", reason: "invalid-scope" });
  expect(reads).toEqual([]);
});

it("delivers a self-linked section once and keeps scoped guides at their own depth", () => {
  // given: a parent references a child guide and a rule links to one of its headings
  const text =
    "Read [specific policy](#use-fixtures).\n# Use fixtures\nPreserve the accepted fixture.";
  const { command } = inputs(
    {
      "AGENTS.md":
        "See [the child guide](child/AGENTS.md). Read [policy](policy.md).",
      "policy.md": text,
      "child/AGENTS.md": "Use the child's test fixture.",
      "sibling/AGENTS.md": "Use the sibling's test fixture.",
    },
    [{ files: ["child/a.ts", "sibling/b.ts"], subjects: ["domain"] }],
  );
  // when: preparing guidance for both paths
  const result = resolveGuidance(command);

  // then: a self-reference is covered by the whole policy and the sibling inherits no child exception
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources["project:policy.md"]!.text).toBe(text);
  expect(result.sources["project:policy.md#use-fixtures"]).toBeUndefined();
  expect(
    result.projection.bindings.filter(
      (b) => b.source === "project:child/AGENTS.md",
    ),
  ).toEqual([
    {
      source: "project:child/AGENTS.md",
      directory: "child",
      files: ["child/a.ts"],
      subjects: ["domain"],
    },
  ]);
});

it("counts inspected empty overrides and distribution files toward the 64-file limit", () => {
  // given: committing needs two distribution files, 61 empty overrides and a fallback
  const directory = "a/".repeat(61);
  const fallback = directory + "AGENTS.md";
  const guides = {
    ...Object.fromEntries(
      Array.from({ length: 61 }, (_, i) => [
        "a/".repeat(i + 1) + "AGENTS.override.md",
        "\n",
      ]),
    ),
    [fallback]: "Keep the approved checks.",
  };
  const scope = [
    { files: [directory + "file.ts"], subjects: ["code"] },
  ] satisfies GuidanceCommand["scope"];
  const exact = inputs(guides, scope);
  const over = inputs({ ...guides, "AGENTS.override.md": "\n" }, scope);

  // when: inspecting one additional empty override at the root
  const accepted = resolveGuidance({ ...exact.command, phase: "committing" });
  const rejected = resolveGuidance({ ...over.command, phase: "committing" });

  // then: the 64th file is read and a 65th file is refused before reading
  expect(accepted).toMatchObject({
    kind: "resolved",
    sources: { ["project:" + fallback]: { text: "Keep the approved checks." } },
  });
  expect(exact.reads).toHaveLength(62);
  expect(rejected).toEqual({
    kind: "rejected",
    reason: "source-limit",
    source: "project:" + fallback,
  });
  expect(over.reads).toHaveLength(exact.reads.length);
  expect(over.reads).not.toContain(fallback);
});

it("treats a whitespace-only directory guide as absent", () => {
  // given: a blank project root alongside a real nested guide
  const { command } = inputs({
    "AGENTS.md": " \n\t",
    "src/AGENTS.md": "Keep the approved checks.",
  });

  // when: preparing instructions for the nested path
  const result = resolveGuidance(command);

  // then: only the nonempty guide contributes project instructions
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.projection.skipped).toContainEqual({
    source: "project:AGENTS.md",
    reason: "empty guide",
  });
  expect(result.projection.bindings).toEqual([
    {
      source: "project:src/AGENTS.md",
      directory: "src",
      files: ["src/item.ts"],
      subjects: ["domain"],
    },
  ]);
});

it("follows the launcher package's explicit proof-guide link for production-only scope", () => {
  // given: no editable tests, with the package explicitly requiring its proof guide
  const { command } = inputs(
    {
      "ai-runner/AGENTS.md":
        "Read the [test guide](tests/AGENTS.md) for proof at the affected boundary.",
      "ai-runner/tests/AGENTS.md":
        "First reproduce the behavior at the smallest boundary that can observe the failure.",
    },
    [{ files: ["ai-runner/src/domain/item.ts"], subjects: ["domain"] }],
  );

  // when: preparing instructions for the producer
  const result = resolveGuidance(command);

  // then: the required proof guidance is delivered for the affected package scope
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources["project:ai-runner/tests/AGENTS.md"]!.text).toContain(
    "smallest boundary",
  );
  expect(result.projection.bindings).toContainEqual({
    source: "project:ai-runner/tests/AGENTS.md",
    directory: "ai-runner",
    files: ["ai-runner/src/domain/item.ts"],
    subjects: ["domain"],
  });
});

it("retains a project-mandated rule when its normal phase is inactive", () => {
  // given: a writer must read the same file the baseline selects only in planning
  const { documents } = previewInputs();
  const path = "rules/requirements.md";
  const { command } = inputs({
    "src/AGENTS.md": "Read [local policy](../rules/requirements.md).",
    [path]: documents.get(path)!.text,
  });
  // when: implementing instead of planning
  const result = resolveGuidance(command);
  // then: the full obligation keeps the requiring project's scope
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources["project:" + path]?.text).toBe(
    documents.get(path)!.text,
  );
  expect(result.projection.bindings).toContainEqual({
    directory: "src",
    source: "project:" + path,
    ...command.scope[0],
  });
});

it("imports an explicitly required section from another directory at the linking scope", () => {
  // given: a shared verification policy, plus a separate adapter-only requirement
  const { command } = inputs({
    "AGENTS.md":
      "Read [the check](verify/AGENTS.md#shared).\n- Adapter → [inactive](/missing.md)",
    "verify/AGENTS.md":
      "# Shared\nPreserve the checks.\n# Local\nOnly for verify.",
  });
  // when: working on a domain path outside the verification directory
  const result = resolveGuidance(command);
  // then: only the requested section is applicable
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.sources["project:verify/AGENTS.md#shared"]?.text).toBe(
    "# Shared\nPreserve the checks.",
  );
  expect(result.projection.bindings).toContainEqual({
    source: "project:verify/AGENTS.md#shared",
    directory: "",
    ...command.scope[0],
  });
});

it("keeps a required reference bound to its importer when a second group edits that directory", () => {
  // given: shared verification material linked from the root
  const docs = { files: ["docs/example.md"], subjects: ["documents" as const] };
  const verification = {
    files: ["verification/check.ts"],
    subjects: ["code" as const],
  };
  const guide = "verification/AGENTS.md";
  const sources = {
    "AGENTS.md": "Read [verification policy](verification/AGENTS.md).",
    [guide]: "Preserve all assertions.",
  };
  // when: previewing one group and then a cumulative scope
  for (const scope of [
    [docs],
    [docs, verification],
    [{ ...docs, files: [...docs.files, ...verification.files] }],
  ]) {
    const result = resolveGuidance(inputs(sources, scope).command);
    // then: adding a directory never erases an explicit import
    if (result.kind !== "resolved") throw Error(result.reason);
    expect(result.projection.bindings).toContainEqual({
      source: "project:" + guide,
      directory: "",
      ...docs,
    });
  }
});

it("binds the role template even when selected sources are identical", () => {
  // given: a single selection under two launcher templates
  const { command } = inputs({});
  // when: only the role template changes
  const first = taskInstructions(command, "First template");
  const second = taskInstructions(command, "Second template");
  // then: the approval manifest can detect a change outside the pinned excerpts
  if (first.kind !== "prepared" || second.kind !== "prepared")
    throw Error("Missing delivery");
  expect(first.evidence.selected).toEqual(second.evidence.selected);
  expect(first.evidence.templateDigest).not.toEqual(
    second.evidence.templateDigest,
  );
});

it("makes commit conditions available for drafting and both independent checks", () => {
  // given: a mandatory local constraint on the runner-owned message
  const { command } = inputs({
    "src/AGENTS.md": "- Committing → [policy](message.md)",
    "src/message.md": "Lead with the ticket number.",
  });
  // when: the scope is available to the assignment
  for (const phase of [
    "planning",
    "detailing",
    "plan-review",
    "implementing",
    "correcting",
    "code-review",
    "committing",
  ] as const) {
    const result = resolveGuidance({ ...command, phase });
    if (result.kind !== "resolved") throw Error(result.reason);
    // then: reviewers can block a mismatch without granting the author Git duties
    const checksSubject = phase !== "implementing" && phase !== "correcting";
    expect(Boolean(result.sources["project:src/message.md"])).toBe(
      checksSubject,
    );
    expect(
      Boolean(result.sources["distribution:rules/commits.md#atomic-commits"]),
    ).toBe(checksSubject);
  }
});

it("delivers distinct read-only instructions to optional drafters", () => {
  // given: common scope with two optional draft roles
  const { command } = previewInputs();
  for (const [phase, draft] of [
    ["implementing", "testDrafter"],
    ["committing", "subjectDrafter"],
  ] as const) {
    // when: the same phase also has a writer or Git action
    const prepared = taskInstructions({ ...command, phase, draft, scope: [] });
    // then: only drafting is requested
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") throw Error(prepared.reason);
    expect(prepared.evidence.role).toBe(draft);
    expect(prepared.template).toContain("read-only");
    expect(prepared.content).toContain("Never delegate");
    expect(prepared.template + prepared.content).not.toContain(
      "Use apply_patch",
    );
  }
});

it("keeps a required launcher heading distinct from a narrower block with the same ID", () => {
  // given: another distribution guide imports a whole heading also used for a role excerpt
  const { command } = inputs({});
  const distribution = distributionWithGuides({}, "testing.md#testing");

  // when: both the heading import and the testing block apply
  const result = resolveGuidance({ ...command, distribution });

  // then: neither text displaces the other, even though the import was visited first
  if (result.kind !== "resolved") throw Error(result.reason);
  const heading =
    result.sources["distribution:rules/testing.md#heading:testing"]!;
  const block = result.sources["distribution:rules/testing.md#testing"]!;
  expect(heading.text).toContain("# Testing");
  expect(heading.text).toContain("Entry points or external integrations");
  expect(heading.text).toContain(block.text);
  expect(block.text).not.toContain("Entry points or external integrations");
  expect(block.excerptDigest).not.toBe(heading.excerptDigest);
});

it("keeps a mapped standalone heading link within the authorized role excerpt", () => {
  // given: another distribution guide requires the author's standalone procedure
  const { command } = inputs({});
  const source =
    "skills/implement-change/SKILL.md#validate-and-prepare-execution";
  const distribution = distributionWithGuides({}, "../" + source);

  // when: preparing an author and an independent reviewer
  const author = resolveGuidance({ ...command, distribution });
  const reviewer = resolveGuidance({
    ...command,
    distribution,
    phase: "code-review",
  });

  // then: only the author has a mapping and neither can inherit coordinator duties
  if (author.kind !== "resolved") throw Error(author.reason);
  expect(author.sources["distribution:" + source]!.text).toContain(
    "Start from the selected card",
  );
  expect(
    Object.values(author.sources)
      .map((s) => s.text)
      .join(" "),
  ).not.toContain("Before standalone execution");
  expect(reviewer).toEqual({
    kind: "rejected",
    reason: "unresolved-procedure",
    source: "distribution:" + source,
  });
});

it.each(["", "#policy"])(
  "uses a project's declared imports in order alongside legacy prose (%s)",
  (fragment) => {
    // given: an unrelated project uses the same path as a launcher rule
    const sources = {
      "AGENTS.md": "Read [policy](rules/review.md" + fragment + ").",
      "rules/review.md": [
        "# Policy",
        "Read [first](one.md).",
        "<!-- runner:start local -->",
        "Read [optional](not-required.md).",
        "<!-- runner:end local -->",
        "<!-- runner:require two.md#instructions if domain -->",
        "<!-- runner:require inactive.md if adapter -->",
        "Read [third](three.md).",
      ].join("\n"),
      "rules/one.md": "First.",
      "rules/two.md": "# Instructions\nSecond.",
      "rules/three.md": "Third.",
    };
    const { command, reads } = inputs(sources);

    // when: the assigned domain author follows the mixed guide
    const result = resolveGuidance(command);

    // then: only the declared dependencies apply inside the block
    if (result.kind !== "resolved") throw Error(result.reason);
    expect(reads).toEqual([
      "AGENTS.md",
      "rules/review.md",
      "rules/one.md",
      "rules/two.md",
      "rules/three.md",
    ]);
    expect(result.projection.skipped).toContainEqual({
      source: "project:rules/inactive.md",
      reason: "inactive condition: adapter",
    });
  },
);

it.each([
  ["../../outside.md", "invalid-link"],
  ["missing.md if mystery", "unknown-condition"],
  ["missing.md", "missing-source"],
])(
  "validates the explicit requirement %s before delivery",
  (requirement, reason) => {
    // given: a project with an unusable required link
    const { command } = inputs({
      "AGENTS.md":
        "<!-- runner:start example -->\nCheck it.\n<!-- runner:end example -->\n<!-- runner:require " +
        requirement +
        " -->",
    });
    // when: preparing the author
    const result = resolveGuidance(command);
    // then: the same constraints apply as for legacy links
    expect(result).toMatchObject({ kind: "rejected", reason });
  },
);

it("does not suppress earlier project instructions when a declaration has no matching block", () => {
  // given: an orphan closing marker follows a required instruction
  const { command } = inputs({
    "AGENTS.md":
      "Read [earlier](missing.md).\n<!-- runner:end example -->\n<!-- runner:require extra.md -->",
    "extra.md": "Extra.",
  });
  // when: preparing the author
  const result = resolveGuidance(command);
  // then: the misplaced declaration cannot stand in for the missing boundary
  expect(result).toEqual({
    kind: "rejected",
    reason: "unpaired-block",
    source: "AGENTS.md#example",
  });
});

it("resolves declarations around an imported heading without treating its prose as imports", () => {
  // given: a role needs just the marked heading from a longer project guide
  const { command, reads } = inputs({
    "AGENTS.md": "Read [policy](guide.md#policy).",
    "guide.md": [
      "# Other",
      "Read [outside](unrelated.md).",
      "<!-- runner:start local -->",
      "# Policy",
      "Read [example](ignored.md).",
      "<!-- runner:end local -->",
      "<!-- runner:require required.md -->",
    ].join("\n"),
    "required.md": "Keep all assertions.",
  });
  // when: resolving the imported heading
  const result = resolveGuidance(command);
  // then: the preceding section stays out of scope
  expect(result.kind).toBe("resolved");
  expect(reads).toEqual(["AGENTS.md", "guide.md", "required.md"]);
});

it("keeps the next heading's requirements out of the preceding section", () => {
  // given: the next block opens just before its own heading
  const { command, reads } = inputs({
    "AGENTS.md": "Read [section](guide.md#first).",
    "guide.md": [
      "# First",
      "Keep this instruction.",
      "<!-- runner:start second -->",
      "# Second",
      "Other work.",
      "<!-- runner:end second -->",
      "<!-- runner:require unrelated.md -->",
    ].join("\n"),
  });
  // when: only the first heading is selected
  const result = resolveGuidance(command);
  // then: the opener alone does not require the next section's imports
  expect(result.kind).toBe("resolved");
  expect(reads).toEqual(["AGENTS.md", "guide.md"]);
});

it("keeps a marked heading's condition for legacy links after its block", () => {
  // given: only the first part of the Java section uses declarations
  const { command } = inputs({
    "AGENTS.md": "Read [guide](ai-runner/AGENTS.md).",
    "ai-runner/AGENTS.md": [
      "<!-- runner:start local -->",
      "## Local Java experiment",
      "Consult the shared policy.",
      "<!-- runner:end local -->",
      "<!-- runner:require shared.md -->",
      "Read [existing checks](checks.md).",
    ].join("\n"),
    "ai-runner/shared.md": "Keep all assertions.",
  });
  // when: the assignment does not touch the Java experiment
  const result = resolveGuidance(command);
  // then: the remaining legacy link still inherits the section condition
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(result.projection.skipped).toContainEqual({
    source: "project:ai-runner/checks.md",
    reason: "inactive condition: local java experiment",
  });
});

it("keeps an inline example from changing the condition for later instructions", () => {
  // given: heading-like text after an inline opener does not start a section
  const { command } = inputs({
    "AGENTS.md": "Read [guide](ai-runner/AGENTS.md).",
    "ai-runner/AGENTS.md": [
      "Example: <!-- runner:start local -->## Local Java experiment",
      "<!-- runner:end local -->",
      "<!-- runner:require shared.md -->",
      "Read [existing checks](checks.md).",
    ].join("\n"),
    "ai-runner/shared.md": "Keep all assertions.",
  });
  // when: the mandatory checks are absent
  const result = resolveGuidance(command);
  // then: slicing the example must not make those checks optional
  expect(result).toEqual({
    kind: "rejected",
    reason: "missing-source",
    source: "project:ai-runner/checks.md",
  });
});

it.each(["policy", "detail"])(
  "uses the declarations of a block spanning an imported #%s heading",
  (id) => {
    // given: both headings belong to the same project block
    const first = "# Policy\nRead [example](ignored.md).";
    const { command, reads } = inputs({
      "AGENTS.md": "Read [section](guide.md#" + id + ").",
      "guide.md": [
        "<!-- runner:start local -->",
        first,
        "## Detail",
        "Second part.",
        "<!-- runner:end local -->",
        "<!-- runner:require required.md -->",
        "# Outside",
        "Read [outside](missing.md).",
      ].join("\n"),
      "required.md": "Keep all assertions.",
    });
    // when: a link selects only part of the block
    const result = resolveGuidance(command);
    // then: the declared import still applies and the legacy example stays optional
    expect(result.kind).toBe("resolved");
    expect(reads).toEqual(["AGENTS.md", "guide.md", "required.md"]);
  },
);

it("respects the launcher's empty import list when a link selects the enclosing heading", () => {
  // given: the legacy heading includes the narrower marked testing rule
  const { command } = inputs({});
  const path = "rules/testing.md";
  const file = command.distribution.read().get(path)!;
  const text = file.text.replace(
    "For new or changed code",
    "Read [an optional illustration](missing.md). For new or changed code",
  );
  const distribution = distributionWithGuides(
    { [path]: text },
    "testing.md#testing",
  );
  // when: both the role block and the full heading are selected
  const result = resolveGuidance({ ...command, distribution });
  // then: changing the wording cannot introduce a new mandatory import
  if (result.kind !== "resolved") throw Error(result.reason);
  expect(
    result.sources["distribution:rules/testing.md#heading:testing"]!.text,
  ).toContain("optional illustration");
});

it.each(["", "<!-- runner:start local -->\nText.\n"])(
  "rejects a project requirement with no closing marker (%s)",
  (prefix) => {
    // given: an explicit dependency lacks its block
    const { command } = inputs({
      "AGENTS.md": prefix + "<!-- runner:require missing.md -->",
    });
    // when: preparing the author
    const result = resolveGuidance(command);
    // then: the reader cannot silently drop a requirement
    expect(result).toEqual({
      kind: "rejected",
      reason: "unpaired-block",
      source: "AGENTS.md",
    });
  },
);
