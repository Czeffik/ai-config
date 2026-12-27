import { describe, expect, it, vi } from "vitest";
import {
  canonicalJvmProvision,
  selectJvmRecipe,
} from "../../../src/domain/delivery/jvm-selection.js";
import { jvmProvisionManifest } from "../../../src/domain/jvm-contracts.js";
import {
  jvmBuildNames,
  jvmCheckFixture,
  jvmDigest,
  jvmPackagingCheckFixture,
  jvmProvisionManifestFixture,
} from "../../fixtures/jvm-contracts.js";

import {
  observedBuild,
  selectionFixture,
  sha256,
} from "./jvm-selection-fixture.js";

const gradleDistribution = jvmCheckFixture("gradle-build");
const mavenDistribution = jvmCheckFixture("maven-verify");

function select(command: unknown) {
  return selectJvmRecipe(command, sha256);
}

describe("selecting an offline JVM recipe", () => {
  it.each(jvmBuildNames)(
    "selects and freezes the exact approved invocation for %s",
    (name) => {
      // given: an independently observed project and installed input snapshot
      const input = selectionFixture(jvmCheckFixture(name));
      const before = structuredClone(input);
      // when: the recipe is selected
      const result = select(input);
      // then: it returns a frozen approved recipe and preserves the caller's data
      expect(result).toEqual({
        kind: "selected",
        subject: input.subject,
        recipe: input.approvedRecipes[0],
      });
      expect(Object.isFrozen(result)).toBe(true);
      if (result.kind !== "selected") throw Error("Missing selected recipe");
      expect(Object.isFrozen(result.subject)).toBe(true);
      expect(Object.isFrozen(result.recipe.argv)).toBe(true);
      expect(Object.isFrozen(result.recipe.pins.buildTool)).toBe(true);
      expect(Object.isFrozen(input.approvedRecipes[0]!.argv)).toBe(false);
      expect(input).toEqual(before);
    },
  );

  it("prefers the intact approved wrapper and disallows explicitly bypassing it", () => {
    // given: an intact wrapper and two approvals for the observed build system
    const input = selectionFixture();
    const [wrapper] = input.approvedRecipes;
    const distribution = { ...gradleDistribution, recipeId: "distribution" };
    input.approvedRecipes.push(distribution);
    // when/then: presence of the wrapper decides the execution form
    expect(select(input)).toMatchObject({
      kind: "selected",
      recipe: { recipeId: wrapper!.recipeId },
    });
    expect(
      select({ ...input, requestedRecipeId: distribution.recipeId }),
    ).toEqual({ kind: "rejected", reason: "wrapper-mismatch" });
  });

  it("works from a single observed subdirectory and selects a requested packaging recipe", () => {
    // given: a service below the repository root and an approved packaging check
    const recipe = jvmPackagingCheckFixture();
    const input = selectionFixture({
      ...recipe,
      pins: { ...recipe.pins, workingRoot: "app" },
    });
    // when: running the specific recipe
    const result = select({ ...input, requestedRecipeId: recipe.recipeId });
    // then: the approval and discovered working root determine execution
    expect(result).toMatchObject({
      kind: "selected",
      recipe: { recipeId: recipe.recipeId, pins: { workingRoot: "app" } },
    });
  });

  it("requires explicit selection when both tools are observed in the same root", () => {
    // given: both build systems are present, including a second approved recipe
    const input = selectionFixture(gradleDistribution);
    input.project.roots[0]!.builds.push(observedBuild(mavenDistribution));
    addSealedInputs(input, "pom.xml");
    input.approvedRecipes.push({ ...mavenDistribution, recipeId: "maven" });
    const approvedId = input.approvedRecipes[0]!.recipeId;
    // when/then: selection requires a specific applicable approval, even with one recipe
    expect(select(input)).toEqual({
      kind: "rejected",
      reason: "ambiguous-build-tool",
    });
    expect(
      select({ ...input, approvedRecipes: input.approvedRecipes.slice(0, 1) }),
    ).toEqual({ kind: "rejected", reason: "ambiguous-build-tool" });
    expect(select({ ...input, requestedRecipeId: approvedId })).toMatchObject({
      kind: "selected",
      recipe: { recipeId: approvedId },
    });
    expect(select({ ...input, requestedRecipeId: "unapproved" })).toEqual({
      kind: "rejected",
      reason: "no-approved-recipe",
    });
  });

  it("does not resolve ambiguous roots with a recipe ID and requires the approved root", () => {
    // given: two discovered roots, a missing root, or observations at another root
    const input = selectionFixture();
    const [root] = input.project.roots;
    const requestedRecipeId = input.approvedRecipes[0]!.recipeId;
    // when/then: none can select a recipe
    for (const [roots, reason] of [
      [[root, { ...root, path: "other" }], "ambiguous-root"],
      [[], "build-not-found"],
      [[{ ...root, path: "other" }], "stale-inputs"],
    ] as const) {
      expect(
        select({
          ...input,
          requestedRecipeId,
          project: { ...input.project, roots },
        }),
      ).toEqual({ kind: "rejected", reason });
    }
    const [recipe] = input.approvedRecipes;
    expect(
      select({
        ...input,
        approvedRecipes: [
          { ...recipe!, pins: { ...recipe!.pins, workingRoot: "other" } },
        ],
      }),
    ).toEqual({ kind: "rejected", reason: "no-approved-recipe" });
  });

  it("requires a unique applicable approval for the observed invocation", () => {
    // given: a wrapper and multiple approvals for it
    const input = selectionFixture();
    const [recipe] = input.approvedRecipes;
    const second = { ...recipe!, recipeId: "same-build-two" };
    // when/then: duplicates fail decoding and ambiguity requires a recipe ID
    expect(select({ ...input, approvedRecipes: [recipe, recipe] })).toEqual({
      kind: "rejected",
      reason: "invalid-command",
    });
    expect(select({ ...input, approvedRecipes: [recipe, second] })).toEqual({
      kind: "rejected",
      reason: "ambiguous-recipe",
    });
    expect(
      select({
        ...input,
        approvedRecipes: [recipe, second],
        requestedRecipeId: second.recipeId,
      }),
    ).toMatchObject({
      kind: "selected",
      recipe: { recipeId: second.recipeId },
    });
  });

  it.each([
    ["missing script", { script: null }],
    ["missing jar", { jar: null }],
    [
      "changed properties",
      { properties: { mode: "100644", digest: jvmDigest("0") } },
    ],
    ["symlink script", { script: { mode: "120000", digest: jvmDigest("3") } }],
    [
      "lost executable bit",
      { script: { mode: "100644", digest: jvmDigest("3") } },
    ],
    [
      "added Windows script",
      { windowsScript: { mode: "100644", digest: jvmDigest("3") } },
    ],
    [
      "changed distribution version",
      { distribution: { version: "9.9.0", digest: jvmDigest("1") } },
    ],
    [
      "changed distribution content",
      { distribution: { version: "9.8.0", digest: jvmDigest("0") } },
    ],
    ["unverified distribution", { distribution: null }],
  ])(
    "rejects %s without falling back to a distribution",
    (_description, change) => {
      // given: a wrapper approval and a distribution approval in the same scope
      const input = selectionFixture();
      input.approvedRecipes.push({
        ...gradleDistribution,
        recipeId: "distribution",
      });
      const build = input.project.roots[0]!.builds[0]!;
      build.wrapper = { ...build.wrapper, ...change };
      const before = structuredClone(input);
      // when: the project is inspected for offline execution
      const digest = vi.fn(sha256);
      const result = selectJvmRecipe(input, digest);
      // then: no recipe is issued, no provision digest is requested, and inputs stay intact
      expect(result).toEqual({ kind: "rejected", reason: "wrapper-mismatch" });
      expect(Object.isFrozen(result)).toBe(true);
      expect(digest).not.toHaveBeenCalled();
      expect(input).toEqual(before);
    },
  );

  it("rejects orphaned wrapper files with a distribution approval and a missing approved wrapper", () => {
    // given: one stray Windows script, and separately a removed wrapper set
    const distribution = selectionFixture(gradleDistribution);
    distribution.project.roots[0]!.builds[0]!.wrapper.windowsScript = {
      digest: jvmDigest("3"),
      mode: "100644",
    };
    const wrapped = selectionFixture();
    wrapped.project.roots = distribution.project.roots;
    wrapped.project.roots[0]!.builds[0]!.wrapper.windowsScript = null;
    // when/then: neither observation can select an executable
    expect(select(wrapped)).toEqual({
      kind: "rejected",
      reason: "wrapper-mismatch",
    });
    distribution.project.roots[0]!.builds[0]!.wrapper.windowsScript = {
      digest: jvmDigest("3"),
      mode: "100644",
    };
    expect(select(distribution)).toEqual({
      kind: "rejected",
      reason: "wrapper-mismatch",
    });
  });

  it("rejects unapproved but syntactically valid tasks and invalid extra flags", () => {
    // given: a legitimate approval and attempts to add build tokens outside it
    const input = selectionFixture();
    const [recipe] = input.approvedRecipes;
    // when/then: rewriting argv only, or the requested invocation outside the approved recipe, fails
    for (const argv of [
      [...recipe!.argv, "unapprovedTest"],
      [...recipe!.argv, "--include-build"],
    ]) {
      const digest = vi.fn(sha256);
      expect(
        selectJvmRecipe(
          { ...input, approvedRecipes: [{ ...recipe!, argv }] },
          digest,
        ),
      ).toEqual({ kind: "rejected", reason: "invalid-command" });
      expect(digest).not.toHaveBeenCalled();
    }
    expect(
      select({ ...input, argv: [...recipe!.argv, "unapprovedTest"] }),
    ).toEqual({ kind: "rejected", reason: "invalid-command" });
  });

  it("rejects stale project subjects and changed, missing, or added build inputs", () => {
    // given: a complete approved snapshot and independent observations that diverge
    const input = selectionFixture();
    const [first, ...other] = input.project.inputs;
    // when/then: each stale observation fails closed
    for (const project of [
      {
        ...input.project,
        subject: { ...input.subject, revision: "b".repeat(40) },
      },
      { ...input.project, inputs: other },
      {
        ...input.project,
        inputs: [{ ...first!, digest: jvmDigest("0") }, ...other],
      },
      {
        ...input.project,
        inputs: [
          ...input.project.inputs,
          { path: "gradle.properties", digest: jvmDigest("0") },
        ],
      },
    ]) {
      expect(select({ ...input, project })).toEqual({
        kind: "rejected",
        reason: "stale-inputs",
      });
    }
    expect(
      select({
        ...input,
        project: {
          ...input.project,
          inputs: input.project.inputs.slice().reverse(),
        },
      }).kind,
    ).toBe("selected");
  });

  it("rejects a stale provision seal even when a replacement manifest agrees with current files", () => {
    // given: current descriptor bytes and manifest are changed together without new approval
    const input = selectionFixture();
    input.project.inputs[0]!.digest = jvmDigest("f");
    input.provision.inputs[0]!.digest = jvmDigest("f");
    // when/then: copying the old seal into the changed manifest cannot validate it
    expect(select(input)).toEqual({
      kind: "rejected",
      reason: "provision-mismatch",
    });
  });

  it.each([
    ["platform", { platform: "linux/arm64" }, "platform-mismatch"],
    ["checker image", { imageId: jvmDigest("0") }, "runtime-mismatch"],
    ["harness", { harnessDigest: jvmDigest("0") }, "runtime-mismatch"],
    [
      "installed snapshot",
      { dependencySnapshotDigest: jvmDigest("0") },
      "provision-mismatch",
    ],
    ["fixture", { fixtures: [] }, "runtime-mismatch"],
    ["dependency closure", { artifacts: [] }, "artifact-mismatch"],
  ])("rejects an incorrect installed %s", (_description, change, reason) => {
    // given: a valid recipe and manifest with one different installed fact
    const input = selectionFixture();
    // when/then: the mandatory installed fact prevents selection
    expect(
      select({ ...input, installed: { ...input.installed, ...change } }),
    ).toEqual({ kind: "rejected", reason });
  });

  it("rejects one missing, modified, or substituted artifact in the provision inventory", () => {
    // given: an otherwise complete installed snapshot
    const input = selectionFixture();
    const [engine, ...other] = input.installed.artifacts;
    // when/then: presence and content are checked on each sealed path
    for (const artifacts of [
      other,
      [{ ...engine!, digest: jvmDigest("0") }, ...other],
      [{ ...engine!, path: "cache/other.jar" }, ...other],
      [
        ...input.installed.artifacts,
        { path: "cache/unapproved.jar", digest: jvmDigest("0") },
      ],
    ]) {
      expect(
        select({ ...input, installed: { ...input.installed, artifacts } }),
      ).toEqual({ kind: "rejected", reason: "artifact-mismatch" });
    }
  });
});

describe("binding JVM execution to complete approved inputs", () => {
  it.each(["maven-script", "maven-bin", "maven-source"])(
    "checks every configured file for %s",
    (kind) => {
      // given: an approved Maven variant with its Windows script and variant-specific files
      const recipe = jvmCheckFixture("maven-wrapper-verify");
      const wrapper = {
        ...recipe.pins.buildTool.wrapper!,
        kind,
        windowsScript: { mode: "100644", digest: jvmDigest("7") },
        ...(kind === "maven-bin" && {
          jar: { mode: "100644", digest: jvmDigest("5") },
        }),
        ...(kind === "maven-source" && {
          downloader: { mode: "100644", digest: jvmDigest("5") },
        }),
      };
      const input = selectionFixture({
        ...recipe,
        pins: {
          ...recipe.pins,
          buildTool: { ...recipe.pins.buildTool, wrapper },
        },
      });
      const observed = input.project.roots[0]!.builds[0]!.wrapper;
      // when/then: intact files pass and each changed optional or variant-specific file fails
      expect(select(input).kind).toBe("selected");
      const previous = observed.windowsScript;
      observed.windowsScript = null;
      expect(select(input)).toEqual({
        kind: "rejected",
        reason: "wrapper-mismatch",
      });
      observed.windowsScript = previous;
      if (kind === "maven-bin") observed.jar = null;
      if (kind === "maven-source") observed.downloader = null;
      if (kind !== "maven-script")
        expect(select(input)).toEqual({
          kind: "rejected",
          reason: "wrapper-mismatch",
        });
    },
  );

  it("requires wrapper absence to be observed for every conventional file slot", () => {
    // given: a distribution recipe for a project where the adapter omitted a file observation
    const input = selectionFixture(gradleDistribution);
    const [root] = input.project.roots;
    const [build] = root!.builds;
    const { windowsScript: _unknown, ...partial } = build!.wrapper;
    // when/then: an unknown slot cannot be interpreted as absent
    expect(
      select({
        ...input,
        project: {
          ...input.project,
          roots: [{ ...root, builds: [{ ...build, wrapper: partial }] }],
        },
      }),
    ).toEqual({ kind: "rejected", reason: "invalid-command" });
  });

  it("keeps stage selection separate from card approvals and binds final HEAD", () => {
    // given: stage and card approvals with the same invocation, and an independently observed HEAD
    const input = selectionFixture();
    const { cardId: _card, ...cardRecipe } = input.approvedRecipes[0]!;
    const stage = { ...cardRecipe, scope: "stage", recipeId: "stage-build" };
    const subject = { ...input.subject, kind: "head" };
    const command = {
      ...input,
      target: { scope: "stage" },
      subject,
      project: { ...input.project, subject: { ...subject } },
    };
    // when/then: each selected recipe must belong to its own scope and observations to HEAD
    expect(select(command)).toEqual({
      kind: "rejected",
      reason: "no-approved-recipe",
    });
    const eligible = {
      ...command,
      approvedRecipes: [...input.approvedRecipes, stage],
    };
    expect(select(eligible)).toEqual({
      kind: "selected",
      subject,
      recipe: stage,
    });
    expect(select({ ...eligible, project: input.project })).toEqual({
      kind: "rejected",
      reason: "stale-inputs",
    });
  });

  it("rejects a sealed input list that omits an independently observed descriptor", () => {
    // given: an independently discovered Gradle root and an approved seal that omits its build file
    const input = selectionFixture();
    input.provision.inputs = input.provision.inputs.slice(1);
    input.project.inputs = structuredClone(input.provision.inputs);
    const seal = `sha256:${sha256(canonicalJvmProvision(jvmProvisionManifest.parse(input.provision)))}`;
    input.provision.pins.dependencySnapshotDigest = seal;
    input.approvedRecipes[0]!.pins.dependencySnapshotDigest = seal;
    input.installed.dependencySnapshotDigest = seal;
    // when/then: equal inventories cannot hide the independently observed descriptor
    expect(select(input)).toEqual({ kind: "rejected", reason: "stale-inputs" });
  });

  it("requires independently observed packaging inputs", () => {
    // given: a Spring Boot recipe and the checked runtime image
    const input = selectionFixture(jvmPackagingCheckFixture());
    // when/then: without its runtime image or installed parser the recipe cannot start
    const { packageRuntime: _missingRuntime, ...withoutRuntime } =
      input.installed;
    expect(select({ ...input, installed: withoutRuntime })).toEqual({
      kind: "rejected",
      reason: "runtime-mismatch",
    });
    const withoutParser = input.installed.artifacts.filter(
      ({ path }) => path !== "tools/compose",
    );
    expect(
      select({
        ...input,
        installed: { ...input.installed, artifacts: withoutParser },
      }),
    ).toEqual({ kind: "rejected", reason: "artifact-mismatch" });
  });

  it("binds every manifest field except the self-referencing snapshot digest", () => {
    // given: the frozen provisioning contract and one snapshot digest
    const manifest = jvmProvisionManifest.parse(jvmProvisionManifestFixture());
    const canonical = canonicalJvmProvision(manifest);
    // when/then: canonical keys are sorted, array order is meaningful, and all other pins are hashed
    const { dependencySnapshotDigest: _self, ...pins } = manifest.pins;
    expect(JSON.parse(canonical)).toStrictEqual({ ...manifest, pins });
    expect(sha256(canonical)).toBe(
      "d402bf207ab76b10166b32ab964d93f0f34cfa6b4abf91131f9d7a9523848885",
    );
    expect(
      canonicalJvmProvision({
        ...manifest,
        pins: { ...manifest.pins, dependencySnapshotDigest: jvmDigest("0") },
      }),
    ).toBe(canonical);
    expect(
      canonicalJvmProvision({
        ...manifest,
        pins: { ...manifest.pins, imageId: jvmDigest("0") },
      }),
    ).not.toBe(canonical);
    expect(
      canonicalJvmProvision({
        ...manifest,
        inventory: manifest.inventory.slice().reverse(),
      }),
    ).not.toBe(canonical);
  });
});

describe("reconciling discovery with sealed project files", () => {
  it.each([
    "pom.xml",
    "service/pom.xml",
    "build.gradle.kts",
    "service/build.gradle",
    "service/settings.gradle.kts",
  ])("rejects a sealed %s omitted from root and module discovery", (path) => {
    // given: the file is independently observed and sealed, but discovery lists only the root Gradle build
    const input = selectionFixture(gradleDistribution);
    addSealedInputs(input, path);
    // when/then: neither automatic nor explicit recipe selection can hide the descriptor
    const expected = { kind: "rejected", reason: "stale-inputs" };
    expect(select(input)).toEqual(expected);
    expect(
      select({
        ...input,
        requestedRecipeId: input.approvedRecipes[0]!.recipeId,
      }),
    ).toEqual(expected);
  });

  it.each([
    [gradleDistribution, "gradlew"],
    [gradleDistribution, "gradlew.bat"],
    [gradleDistribution, "gradle/wrapper/gradle-wrapper.properties"],
    [gradleDistribution, "gradle/wrapper/gradle-wrapper.jar"],
    [gradleDistribution, "service/gradlew"],
    [gradleDistribution, "mvnw"],
    [mavenDistribution, "mvnw.cmd"],
    [mavenDistribution, ".mvn/wrapper/maven-wrapper.properties"],
    [mavenDistribution, ".mvn/wrapper/maven-wrapper.jar"],
    [mavenDistribution, ".mvn/wrapper/MavenWrapperDownloader.java"],
  ] as const)(
    "rejects sealed wrapper file %s at %s when discovery reports absence",
    (recipe, path) => {
      // given: a distribution approval that seals the presence of a conventional wrapper file
      const input = selectionFixture(recipe);
      addSealedInputs(input, path);
      // when/then: matching seals and an explicit recipe cannot override the contradictory absence
      expect(select({ ...input, requestedRecipeId: recipe.recipeId })).toEqual({
        kind: "rejected",
        reason: "wrapper-mismatch",
      });
    },
  );

  it.each([
    [gradleDistribution, "service/build.gradle.kts"],
    [mavenDistribution, "service/pom.xml"],
  ] as const)(
    "accepts an explicitly discovered same-tool module %s at %s",
    (recipe, path) => {
      // given: the nested file is observed as a module of the root build and sealed
      const input = selectionFixture(recipe);
      addSealedInputs(input, path);
      const [root] = input.project.roots;
      const build = { ...root!.builds[0]!, moduleDescriptors: [path] };
      const project = {
        ...input.project,
        roots: [{ ...root, builds: [build] }],
      };
      // when/then: a sealed module is covered by the root recipe, and an unsealed claim rejects
      expect(select({ ...input, project }).kind).toBe("selected");
      expect(
        select({
          ...selectionFixture(recipe),
          project: { ...project, inputs: input.project.inputs.slice(0, -1) },
        }),
      ).toEqual({ kind: "rejected", reason: "stale-inputs" });
    },
  );

  it.each(["service/pom.xml", "service/settings.gradle.kts"])(
    "rejects classifying %s as a Gradle module descriptor",
    (path) => {
      // given: a foreign-tool descriptor or independent Gradle settings file
      const input = selectionFixture(gradleDistribution);
      addSealedInputs(input, path);
      const [root] = input.project.roots;
      const build = { ...root!.builds[0]!, moduleDescriptors: [path] };
      // when/then: the module classification cannot disguise a possible second root
      expect(
        select({
          ...input,
          project: { ...input.project, roots: [{ ...root, builds: [build] }] },
        }),
      ).toEqual({ kind: "rejected", reason: "invalid-command" });
    },
  );

  it("reconciles an unselected tool's wrapper facts before executing an explicit dual-build choice", () => {
    // given: Gradle and Maven share a root, and the Maven wrapper is observed with a different script digest
    const input = selectionFixture(gradleDistribution);
    const maven = observedBuild(jvmCheckFixture("maven-wrapper-verify"));
    input.project.roots[0]!.builds.push(maven);
    addSealedInputs(
      input,
      "pom.xml",
      "mvnw",
      ".mvn/wrapper/maven-wrapper.properties",
    );
    const approved = input.approvedRecipes[0]!;
    const command = { ...input, requestedRecipeId: approved.recipeId };
    // when/then: the Gradle choice is available only when both tool discoveries agree with the sealed bytes
    expect(select(command)).toEqual({
      kind: "rejected",
      reason: "wrapper-mismatch",
    });
    maven.wrapper.script!.digest = jvmDigest("b");
    expect(select(command)).toEqual({
      kind: "rejected",
      reason: "wrapper-mismatch",
    });
    maven.wrapper.properties!.digest = jvmDigest("b");
    expect(select(command).kind).toBe("selected");
    maven.wrapper.jar = { digest: jvmDigest("5"), mode: "100644" };
    expect(select(command)).toEqual({
      kind: "rejected",
      reason: "wrapper-mismatch",
    });
  });
});

function addSealedInputs(
  input: ReturnType<typeof selectionFixture>,
  ...paths: string[]
) {
  input.provision.inputs.push(
    ...paths.map((path) => ({ path, digest: jvmDigest("b") })),
  );
  input.project.inputs = structuredClone(input.provision.inputs);
  const seal = `sha256:${sha256(canonicalJvmProvision(jvmProvisionManifest.parse(input.provision)))}`;
  input.provision.pins.dependencySnapshotDigest = seal;
  input.approvedRecipes[0]!.pins.dependencySnapshotDigest = seal;
  input.installed.dependencySnapshotDigest = seal;
}
