import { z } from "zod";
import { freeze } from "../contract-values.js";
import {
  jvmCheck,
  jvmProvisionManifest,
  type JvmCheck,
  type JvmProvisionManifest,
} from "../jvm-contracts.js";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const path = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine((value) =>
    value
      .split("/")
      .every(
        (part) =>
          part &&
          part !== "." &&
          part !== ".." &&
          part.toLowerCase() !== ".git",
      ),
  );
const file = z.strictObject({ path, digest });
const observedWrapperFile = z
  .strictObject({
    digest,
    mode: z.enum(["100644", "100755", "120000", "160000"]),
  })
  .nullable();
const observedWrapper = z.strictObject({
  script: observedWrapperFile,
  windowsScript: observedWrapperFile,
  properties: observedWrapperFile,
  jar: observedWrapperFile,
  downloader: observedWrapperFile,
  distribution: z
    .strictObject({ version: z.string().min(1).max(128), digest })
    .nullable(),
});
const mavenDescriptor = "pom.xml";
const gradleBuildDescriptors = ["build.gradle", "build.gradle.kts"] as const;
const gradleDescriptors = [
  ...gradleBuildDescriptors,
  "settings.gradle",
  "settings.gradle.kts",
] as const;
const descriptorNames = new Set<string>([
  mavenDescriptor,
  ...gradleDescriptors,
]);
const wrapperPaths = {
  maven: [
    ["script", "mvnw"],
    ["windowsScript", "mvnw.cmd"],
    ["properties", ".mvn/wrapper/maven-wrapper.properties"],
    ["jar", ".mvn/wrapper/maven-wrapper.jar"],
    ["downloader", ".mvn/wrapper/MavenWrapperDownloader.java"],
  ],
  gradle: [
    ["script", "gradlew"],
    ["windowsScript", "gradlew.bat"],
    ["properties", "gradle/wrapper/gradle-wrapper.properties"],
    ["jar", "gradle/wrapper/gradle-wrapper.jar"],
  ],
} as const;
const wrapperFileNames = Object.values(wrapperPaths).flatMap((files) =>
  files.map(([, relative]) => relative),
);

function modulePaths(names: readonly string[]) {
  return z
    .array(
      path.refine((value) => names.some((name) => value.endsWith(`/${name}`))),
    )
    .refine(distinct)
    .default([]);
}

const root = z.strictObject({
  path: z.union([z.literal("."), path]),
  builds: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("maven"),
          descriptors: z.tuple([z.literal(mavenDescriptor)]),
          moduleDescriptors: modulePaths([mavenDescriptor]),
          wrapper: observedWrapper,
        }),
        z.strictObject({
          kind: z.literal("gradle"),
          descriptors: z
            .array(z.enum(gradleDescriptors))
            .min(1)
            .refine(distinct),
          moduleDescriptors: modulePaths(gradleBuildDescriptors),
          wrapper: observedWrapper,
        }),
      ]),
    )
    .min(1)
    .refine((builds) => distinct(builds.map(({ kind }) => kind))),
});
const subject = z.strictObject({
  kind: z.enum(["tree", "head"]),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
});
const fixture = z.strictObject({
  id: z.string().min(1).max(128),
  imageId: digest,
  digest,
});
const command = z.strictObject({
  target: z.discriminatedUnion("scope", [
    z.strictObject({
      scope: z.literal("card"),
      cardId: z.string().min(1).max(512),
    }),
    z.strictObject({ scope: z.literal("stage") }),
  ]),
  subject,
  approvedRecipes: z
    .array(jvmCheck)
    .min(1)
    .refine((recipes) => distinct(recipes.map(({ recipeId }) => recipeId))),
  requestedRecipeId: z.string().min(1).max(512).optional(),
  project: z.strictObject({
    subject,
    roots: z.array(root),
    inputs: z.array(file).refine(uniquePaths),
  }),
  provision: jvmProvisionManifest,
  installed: z.strictObject({
    platform: z.enum(["linux/amd64", "linux/arm64"]),
    imageId: digest,
    harnessDigest: digest,
    dependencySnapshotDigest: digest,
    fixtures: z
      .array(fixture)
      .refine((fixtures) => distinct(fixtures.map(({ id }) => id))),
    artifacts: z.array(file).refine(uniquePaths),
    packageRuntime: z
      .strictObject({ imageId: digest, imageRef: z.string().min(1).max(512) })
      .optional(),
  }),
});

type SelectionInput = z.infer<typeof command>;
type ObservedBuild = z.infer<typeof root>["builds"][number];
type Sha256 = (canonical: string) => string;
type Rejection =
  | "invalid-command"
  | "stale-inputs"
  | "ambiguous-root"
  | "build-not-found"
  | "ambiguous-build-tool"
  | "no-approved-recipe"
  | "wrapper-mismatch"
  | "ambiguous-recipe"
  | "platform-mismatch"
  | "runtime-mismatch"
  | "provision-mismatch"
  | "artifact-mismatch";

function distinct<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

function uniquePaths(entries: readonly { path: string }[]): boolean {
  return distinct(entries.map((entry) => entry.path));
}

function reject(reason: Rejection) {
  return freeze({ kind: "rejected" as const, reason });
}

function validateJvmSelectionInput(raw: unknown) {
  return command.safeParse(raw);
}

/** Canonical JSON for a parsed v1 manifest with only the snapshot's own digest omitted. */
export function canonicalJvmProvision(provision: JvmProvisionManifest): string {
  const { dependencySnapshotDigest: _self, ...pins } = provision.pins;
  return JSON.stringify({ ...provision, pins }, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((key) => [key, fields[key]]),
    );
  });
}

/** Select from independently collected observations and recipes supplied by the approved plan. */
export function selectJvmRecipe(raw: unknown, sha256: Sha256) {
  const parsed = validateJvmSelectionInput(raw);
  if (!parsed.success) return reject("invalid-command");
  const input = parsed.data;
  const { subject, project, requestedRecipeId } = input;
  if (
    subject.kind !== project.subject.kind ||
    subject.revision !== project.subject.revision
  )
    return reject("stale-inputs");
  if (project.roots.length > 1) return reject("ambiguous-root");
  const discovered = project.roots[0];
  if (!discovered) return reject("build-not-found");
  const conflict = reconcileDiscovery(discovered, project.inputs);
  if (conflict) return conflict;
  if (discovered.builds.length > 1 && requestedRecipeId === undefined)
    return reject("ambiguous-build-tool");

  const applicable = input.approvedRecipes.flatMap((recipe) => {
    if (
      !matchesTarget(recipe, input.target) ||
      (requestedRecipeId !== undefined &&
        recipe.recipeId !== requestedRecipeId) ||
      recipe.pins.workingRoot !== discovered.path
    )
      return [];
    const build = discovered.builds.find(
      ({ kind }) => kind === recipe.pins.buildTool.kind,
    );
    return build ? [{ recipe, build }] : [];
  });
  if (!applicable.length) return reject("no-approved-recipe");
  const intact = applicable.filter(({ recipe, build }) =>
    wrapperMatches(recipe.pins.buildTool, build.wrapper),
  );
  if (intact.length > 1) return reject("ambiguous-recipe");
  const selected = intact[0];
  if (!selected) return reject("wrapper-mismatch");

  const refusal = verifyOfflineInputs(input, selected.recipe, sha256);
  if (refusal) return refusal;
  return freeze({
    kind: "selected" as const,
    subject,
    recipe: selected.recipe,
  });
}

function reconcileDiscovery(
  discovered: z.infer<typeof root>,
  inputs: SelectionInput["project"]["inputs"],
) {
  const prefix = discovered.path === "." ? "" : `${discovered.path}/`;
  const descriptors = new Set(
    discovered.builds.flatMap((build) =>
      [...build.descriptors, ...build.moduleDescriptors].map(
        (relative) => prefix + relative,
      ),
    ),
  );
  const recordedDescriptors = inputs.filter(({ path }) =>
    descriptorNames.has(path.slice(path.lastIndexOf("/") + 1)),
  );
  if (
    recordedDescriptors.length !== descriptors.size ||
    recordedDescriptors.some(({ path }) => !descriptors.has(path))
  )
    return reject("stale-inputs");

  const wrappers = new Map<string, string>();
  for (const { kind, wrapper } of discovered.builds) {
    if (kind === "gradle" && wrapper.downloader !== null)
      return reject("wrapper-mismatch");
    for (const [slot, relative] of wrapperPaths[kind]) {
      const observed = wrapper[slot];
      if (observed) wrappers.set(prefix + relative, observed.digest);
    }
  }
  const recordedWrappers = inputs.filter(({ path }) =>
    wrapperFileNames.some(
      (relative) => path === relative || path.endsWith(`/${relative}`),
    ),
  );
  if (
    recordedWrappers.length !== wrappers.size ||
    recordedWrappers.some(({ path, digest }) => wrappers.get(path) !== digest)
  )
    return reject("wrapper-mismatch");
  return undefined;
}

function matchesTarget(
  recipe: JvmCheck,
  target: SelectionInput["target"],
): boolean {
  return target.scope === "card"
    ? recipe.scope === "card" && recipe.cardId === target.cardId
    : recipe.scope === "stage";
}

function wrapperMatches(
  tool: JvmCheck["pins"]["buildTool"],
  observed: ObservedBuild["wrapper"],
): boolean {
  const pin = tool.wrapper;
  return (
    wrapperFileMatches(pin?.script, observed.script) &&
    wrapperFileMatches(pin?.windowsScript, observed.windowsScript) &&
    wrapperFileMatches(pin?.properties, observed.properties) &&
    wrapperFileMatches(
      pin && "jar" in pin ? pin.jar : undefined,
      observed.jar,
    ) &&
    wrapperFileMatches(
      pin && "downloader" in pin ? pin.downloader : undefined,
      observed.downloader,
    ) &&
    (pin
      ? observed.distribution?.version === tool.version &&
        observed.distribution.digest === tool.distributionDigest
      : observed.distribution === null)
  );
}

function wrapperFileMatches(
  expected: Readonly<{ digest: string; mode: string }> | undefined,
  observed: z.infer<typeof observedWrapperFile>,
): boolean {
  return expected
    ? expected.digest === observed?.digest && expected.mode === observed.mode
    : observed === null;
}

function verifyOfflineInputs(
  input: SelectionInput,
  recipe: JvmCheck,
  sha256: Sha256,
) {
  const { installed, project, provision } = input;
  const { pins, assertions, packaging } = recipe;
  if (
    installed.platform !== pins.platform ||
    provision.pins.platform !== pins.platform
  )
    return reject("platform-mismatch");
  if (
    installed.imageId !== pins.imageId ||
    installed.harnessDigest !== pins.harnessDigest ||
    installed.fixtures.length !== pins.fixtures.length ||
    !pins.fixtures.every((pin) =>
      installed.fixtures.some(
        (checked) =>
          checked.id === pin.id &&
          checked.imageId === pin.imageId &&
          checked.digest === pin.digest,
      ),
    ) ||
    (packaging &&
      (installed.packageRuntime?.imageId !== packaging.runtimeImageId ||
        installed.packageRuntime.imageRef !== packaging.runtimeImageRef))
  )
    return reject("runtime-mismatch");
  if (
    JSON.stringify(provision.pins) !== JSON.stringify(pins) ||
    installed.dependencySnapshotDigest !== pins.dependencySnapshotDigest ||
    `sha256:${sha256(canonicalJvmProvision(provision))}` !==
      pins.dependencySnapshotDigest
  )
    return reject("provision-mismatch");
  if (!sameFiles(provision.inputs, project.inputs))
    return reject("stale-inputs");
  if (
    !sameFiles(provision.inventory, installed.artifacts) ||
    !assertions.suites.every(({ engineDigest }) =>
      provision.inventory.some(
        (item) => item.kind === "test-engine" && item.digest === engineDigest,
      ),
    ) ||
    (packaging &&
      !provision.inventory.some(
        (item) =>
          item.kind === "compose-parser" &&
          item.digest === packaging.compose.parserDigest,
      ))
  )
    return reject("artifact-mismatch");
  return undefined;
}

function sameFiles(
  expected: readonly Readonly<{ path: string; digest: string }>[],
  observed: readonly Readonly<{ path: string; digest: string }>[],
): boolean {
  if (expected.length !== observed.length) return false;
  const digests = new Map(observed.map(({ path, digest }) => [path, digest]));
  return expected.every(({ path, digest }) => digests.get(path) === digest);
}
