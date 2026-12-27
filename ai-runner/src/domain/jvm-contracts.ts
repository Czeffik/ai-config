import { z } from "zod";

import {
  freeze,
  containsCredential,
  type DeepReadonly,
} from "./contract-values.js";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/#()[\]$-]*$/);
const nameToken = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const taskToken = z
  .string()
  .max(256)
  .regex(/^:?(?:[A-Za-z0-9][A-Za-z0-9_-]*:)*[A-Za-z0-9][A-Za-z0-9_-]*$/);
const version = z
  .string()
  .max(128)
  .regex(/^[0-9][0-9A-Za-z._+-]*$/);
const release = version.refine(
  (value) =>
    !/(?:^|[._+-])(?:snapshot|latest|release|integration)(?:$|[._+-])/i.test(
      value,
    ),
  "Expected an exact release version",
);
const positiveInt = z.int().positive();
const port = z.int().min(1).max(65535);
const relativePath = z
  .string()
  .max(512)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(
    (path) =>
      path
        .split("/")
        .every(
          (part) =>
            part &&
            part !== "." &&
            part !== ".." &&
            part.toLowerCase() !== ".git",
        ),
    "Expected a repository-relative path",
  );
const jarPath = relativePath.refine(
  (path) => path.endsWith(".jar"),
  "Expected one exact jar path",
);
const className = z
  .string()
  .max(512)
  .regex(/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/);
const mediaType = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/);
const platform = z.enum(["linux/amd64", "linux/arm64"]);

function distinct<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

const executable = z.strictObject({ digest, mode: z.literal("100755") });
const trackedFile = z.strictObject({ digest, mode: z.literal("100644") });
// File keys denote the conventional paths relative to workingRoot for this wrapper kind.
const wrapperFiles = {
  script: executable,
  windowsScript: trackedFile.optional(),
  properties: trackedFile,
};
const mavenWrapper = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("maven-only-script"), ...wrapperFiles }),
  z.strictObject({ kind: z.literal("maven-script"), ...wrapperFiles }),
  z.strictObject({
    kind: z.literal("maven-bin"),
    ...wrapperFiles,
    jar: trackedFile,
  }),
  z.strictObject({
    kind: z.literal("maven-source"),
    ...wrapperFiles,
    downloader: trackedFile,
  }),
]);
const gradleWrapper = z.strictObject({
  kind: z.literal("gradle"),
  ...wrapperFiles,
  jar: trackedFile,
});
const distribution = { version: release, distributionDigest: digest };
const buildTool = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("maven"),
    ...distribution,
    wrapper: mavenWrapper.optional(),
  }),
  z.strictObject({
    kind: z.literal("gradle"),
    ...distribution,
    wrapper: gradleWrapper.optional(),
  }),
]);
const fixturePin = { id: nameToken, imageId: digest, digest };
const pins = z.strictObject({
  platform,
  workingRoot: z.union([z.literal("."), relativePath]),
  imageId: digest,
  harnessDigest: digest,
  dependencySnapshotDigest: digest,
  jdk: z.strictObject({ vendor: nameToken, ...distribution }),
  buildTool,
  fixtures: z
    .array(z.strictObject(fixturePin))
    .refine(
      (fixtures) => distinct(fixtures.map((item) => item.id)),
      "Duplicate service fixture",
    ),
  limits: z.strictObject({
    timeoutSeconds: positiveInt,
    outputBytes: positiveInt,
    scratchBytes: positiveInt,
    memoryBytes: positiveInt,
    cpuMillis: positiveInt,
    pids: positiveInt,
  }),
});
const selection = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("maven"),
    lifecycle: z.literal("verify"),
    profiles: z.array(nameToken).refine(distinct, "Duplicate Maven profile"),
  }),
  z.strictObject({
    kind: z.literal("gradle"),
    tasks: z
      .tuple([z.literal("clean"), z.literal("build")], taskToken)
      .refine(distinct, "Duplicate Gradle task"),
  }),
]);
const testLevel = z.enum(["unit", "integration", "component"]);
const testRunner = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("maven-surefire") }),
  z.strictObject({ kind: z.literal("maven-failsafe") }),
  z.strictObject({ kind: z.literal("gradle-test"), task: taskToken }),
]);
const caseId = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\r\n\t]+$/)
  .refine((value) => value.trim() === value, "Expected an exact case identity");
const testIdentity = { id: caseId, digest };
const suite = z.strictObject({
  level: testLevel,
  runner: testRunner,
  reportsDirectory: relativePath,
  engineDigest: digest,
  cases: z.array(z.strictObject(testIdentity)).min(1),
});
const httpPath = z
  .string()
  .max(512)
  .regex(/^\/(?:[A-Za-z0-9_.~-]+\/)*[A-Za-z0-9_.~-]*$/)
  .refine(
    (path) => path.split("/").every((part) => part !== "." && part !== ".."),
    "Expected a loopback request path",
  );
const bodyText = z.string().min(1).max(4096);
const bodyAssertion = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("contains"), value: bodyText }),
  z.strictObject({ kind: z.literal("equals"), value: bodyText }),
  z.strictObject({
    kind: z.literal("json-path-present"),
    path: z.array(nameToken).min(1),
  }),
  z.strictObject({
    kind: z.literal("json-path-equals"),
    path: z.array(nameToken).min(1),
    value: z.union([bodyText, z.number(), z.boolean(), z.null()]),
  }),
]);
const httpStatus = z.int().min(100).max(599);
const httpProbe = z.strictObject({
  id: nameToken,
  path: httpPath,
  status: httpStatus,
  contentType: mediaType,
  body: bodyAssertion,
  maxBodyBytes: positiveInt,
});
const probeAssertions = z
  .array(httpProbe)
  .min(1)
  .refine(
    (probes) => distinct(probes.map((probe) => probe.id)),
    "Duplicate probe",
  );
const versionPolicy = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fixed"), value: version }),
  z.strictObject({
    kind: z.literal("git-derived"),
    prefix: z
      .string()
      .regex(/^[0-9]+(?:\.[0-9]+)*$/)
      .max(64),
  }),
]);
const assertions = z.strictObject({
  exit: z.literal("zero"),
  artifact: z.strictObject({
    path: jarPath,
    maxBytes: positiveInt,
    version: versionPolicy,
  }),
  suites: z
    .array(suite)
    .length(3)
    .refine(
      (suites) =>
        distinct(suites.map((suite) => suite.level)) &&
        distinct(suites.flatMap((suite) => suite.cases.map((test) => test.id))),
      "Expected distinct unit, integration and component suites and case identities",
    ),
  probes: probeAssertions,
});
const imageRef = z
  .string()
  .max(512)
  .regex(/^[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$/);
const composeMapping = {
  path: relativePath,
  parserDigest: digest,
  service: nameToken,
  image: z
    .string()
    .max(256)
    .regex(/^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/),
  jarPath,
  port,
};
const packaging = z.strictObject({
  policy: z.literal("spring-boot-single-jar-v1"),
  mainClass: className,
  runtimeImageId: digest,
  runtimeImageRef: imageRef,
  dockerfilePath: relativePath,
  jarDestination: z.literal("/app.jar"),
  entrypoint: z.tuple([
    z.literal("java"),
    z.literal("-jar"),
    z.literal("/app.jar"),
  ]),
  compose: z.strictObject(composeMapping),
  smoke: probeAssertions,
});
const checkName = z.enum([
  "maven-verify",
  "maven-wrapper-verify",
  "gradle-build",
  "gradle-wrapper-build",
  "spring-boot-package",
]);
const recipeFields = {
  recipeId: id,
  argv: z.array(z.string().max(4096)).min(1),
  selection,
  pins,
  assertions,
  packaging: packaging.optional(),
};
const scopedCheck = z.discriminatedUnion("scope", [
  z.strictObject({
    ...recipeFields,
    name: checkName,
    scope: z.literal("card"),
    cardId: id,
  }),
  z.strictObject({
    ...recipeFields,
    name: checkName,
    scope: z.literal("stage"),
  }),
]);

type Recipe = Readonly<
  Pick<z.infer<typeof scopedCheck>, keyof typeof recipeFields>
>;

function expectedInvocation(recipe: Recipe): readonly string[] {
  const { selection, pins } = recipe;
  const wrapper = pins.buildTool.wrapper !== undefined;
  if (selection.kind === "maven") {
    const profiles = selection.profiles.length
      ? [`-P${selection.profiles.join(",")}`]
      : [];
    return [
      wrapper ? "./mvnw" : "mvn",
      "-o",
      "-B",
      ...profiles,
      "clean",
      selection.lifecycle,
    ];
  }
  return [
    wrapper ? "./gradlew" : "gradle",
    "--offline",
    "--no-daemon",
    "--no-build-cache",
    "--rerun-tasks",
    ...selection.tasks,
  ];
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isApprovedRecipe(
  name: z.infer<typeof checkName>,
  recipe: Recipe,
): boolean {
  const { pins, selection, assertions, packaging } = recipe;
  const wrapper = pins.buildTool.wrapper !== undefined;
  const buildName =
    selection.kind === "maven"
      ? wrapper
        ? "maven-wrapper-verify"
        : "maven-verify"
      : wrapper
        ? "gradle-wrapper-build"
        : "gradle-build";
  const matchesPackaging =
    name === "spring-boot-package"
      ? packaging?.compose.jarPath === assertions.artifact.path
      : name === buildName && packaging === undefined;
  return (
    matchesPackaging &&
    selection.kind === pins.buildTool.kind &&
    sameValue(recipe.argv, expectedInvocation(recipe)) &&
    assertions.suites.every(
      ({ runner }) =>
        (runner.kind === "gradle-test") === (selection.kind === "gradle"),
    )
  );
}

export const jvmCheck = z.preprocess(
  (value) => (containsCredential(value) ? undefined : value),
  scopedCheck
    .refine(
      (recipe) => isApprovedRecipe(recipe.name, recipe),
      "Recipe input disagrees with the fixed JVM invocation or packaging policy",
    )
    .transform(freeze),
);
export type JvmCheck = z.infer<typeof jvmCheck>;

export const jvmSourceMetadata = z
  .strictObject({
    kind: z.enum(["verified-parent", "verified-commit"]),
    revision: gitObject,
    abbreviatedRevision: z.string().regex(/^[a-f0-9]{4,40}$/),
    revisionCount: positiveInt,
  })
  .refine(
    (source) => source.revision.startsWith(source.abbreviatedRevision),
    "Abbreviated revision must identify the verified commit",
  );
const completed = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("exited"),
    exitCode: z.int().min(0).max(255),
  }),
  z.strictObject({
    kind: z.enum(["timed-out", "cancelled", "output-limit", "unknown"]),
  }),
]);
const caseOutcome = z.enum(["passed", "failed", "skipped"]);
const observedSuite = z
  .strictObject({
    level: testLevel,
    reportDigest: digest.nullable(),
    reported: z
      .array(z.strictObject({ id: caseId, outcome: caseOutcome }))
      .refine(
        (cases) => distinct(cases.map((test) => test.id)),
        "Duplicate reported case",
      ),
    protected: z
      .array(z.strictObject({ ...testIdentity, outcome: caseOutcome }))
      .refine(
        (cases) => distinct(cases.map((test) => test.id)),
        "Duplicate independently observed case",
      ),
    engineDigest: digest,
  })
  .refine(
    (suite) => suite.reportDigest !== null || !suite.reported.length,
    "Reported cases require a report digest",
  );
const observedProbe = z.strictObject({
  id: nameToken,
  artifactDigest: digest,
  status: httpStatus,
  contentType: mediaType.nullable(),
  bodyDigest: digest,
  bodyBytes: z.int().nonnegative(),
  bodyMatched: z.boolean(),
});
const observedProbes = z
  .array(observedProbe)
  .refine(
    (probes) => distinct(probes.map((probe) => probe.id)),
    "Duplicate probe observations",
  );
const observedPackaged = z.strictObject({
  runtimeImageId: digest,
  imageId: digest,
  artifactDigest: digest,
  mainClass: className,
  dockerfileDigest: digest,
  dockerfileConforms: z.boolean(),
  observedBootJars: z.int().nonnegative(),
  compose: z.strictObject({ ...composeMapping, resolvedDigest: digest }),
  smoke: z
    .array(observedProbe.extend({ imageId: digest }))
    .refine(
      (probes) => distinct(probes.map((probe) => probe.id)),
      "Duplicate smoke observations",
    ),
});
const contextFields = {
  runId: id,
  planRef: id,
  attemptId: id,
  candidate: gitObject,
  candidateKind: z.enum(["tree", "head"]),
  checkerDigest: digest,
  imageId: digest,
  source: jvmSourceMetadata,
};
export const jvmExpectedCheckContext = z.strictObject({
  ...contextFields,
  applicationVersion: version,
});
export type JvmExpectedCheckContext = DeepReadonly<
  z.infer<typeof jvmExpectedCheckContext>
>;
const receiptFields = {
  ...recipeFields,
  ...contextFields,
  version: z.literal(2),
  kind: z.literal("check"),
  id,
  checkId: checkName,
  completion: completed,
  artifact: z
    .strictObject({
      path: jarPath,
      digest,
      bytes: positiveInt,
      applicationVersion: version,
    })
    .nullable(),
  suites: z
    .array(observedSuite)
    .refine(
      (suites) => distinct(suites.map((suite) => suite.level)),
      "Duplicate suite observations",
    ),
  probes: observedProbes,
  fixtures: z
    .array(z.strictObject({ ...fixturePin, ready: z.boolean() }))
    .refine(
      (fixtures) => distinct(fixtures.map((fixture) => fixture.id)),
      "Duplicate service fixture observations",
    ),
  cleanup: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("confirmed"), proofDigest: digest }),
    z.strictObject({ kind: z.literal("unconfirmed") }),
  ]),
  packaged: observedPackaged.nullable().optional(),
  passed: z.boolean(),
};
const scopedReceipt = z.discriminatedUnion("scope", [
  z.strictObject({ ...receiptFields, scope: z.literal("card"), cardId: id }),
  z.strictObject({ ...receiptFields, scope: z.literal("stage") }),
]);
type Receipt = z.infer<typeof scopedReceipt>;

export function expectedJvmApplicationVersion(
  policy: z.infer<typeof versionPolicy>,
  source: z.infer<typeof jvmSourceMetadata>,
): string {
  return policy.kind === "fixed"
    ? policy.value
    : `${policy.prefix}.${source.revisionCount}.${source.abbreviatedRevision}`;
}

function matchesSuite(
  required: z.infer<typeof suite>,
  observed: z.infer<typeof observedSuite> | undefined,
): boolean {
  if (
    !observed?.reportDigest ||
    observed.engineDigest !== required.engineDigest ||
    observed.protected.length !== required.cases.length
  )
    return false;
  const independent = new Map(
    observed.protected.map((test) => [test.id, test]),
  );
  const reported = new Map(
    observed.reported.map((test) => [test.id, test.outcome]),
  );
  return required.cases.every((test) => {
    const outcome = independent.get(test.id);
    return (
      outcome?.digest === test.digest &&
      outcome.outcome === "passed" &&
      reported.get(test.id) === "passed"
    );
  });
}

function probesPassed(
  required: z.infer<typeof probeAssertions>,
  observed: z.infer<typeof observedProbes>,
  artifactDigest: string,
): boolean {
  if (observed.length !== required.length) return false;
  return required.every((probe) => {
    const result = observed.find((result) => result.id === probe.id);
    return (
      result?.artifactDigest === artifactDigest &&
      result.status === probe.status &&
      result.contentType === probe.contentType &&
      result.bodyBytes > 0 &&
      result.bodyBytes <= probe.maxBodyBytes &&
      result.bodyMatched
    );
  });
}

function packagingPassed(receipt: Receipt, artifactDigest: string): boolean {
  const { packaging, packaged } = receipt;
  if (!packaging) return packaged === undefined;
  if (!packaged) return false;
  const { resolvedDigest: _resolvedDigest, ...compose } = packaged.compose;
  return (
    packaged.runtimeImageId === packaging.runtimeImageId &&
    packaged.artifactDigest === artifactDigest &&
    packaged.mainClass === packaging.mainClass &&
    packaged.dockerfileConforms &&
    packaged.observedBootJars === 1 &&
    sameValue(packaging.compose, compose) &&
    packaged.smoke.every((probe) => probe.imageId === packaged.imageId) &&
    probesPassed(packaging.smoke, packaged.smoke, artifactDigest)
  );
}

function observationsPassed(receipt: Receipt): boolean {
  const {
    completion,
    artifact,
    assertions,
    source,
    cleanup,
    pins,
    fixtures,
    suites,
    probes,
  } = receipt;
  return (
    completion.kind === "exited" &&
    completion.exitCode === 0 &&
    cleanup.kind === "confirmed" &&
    artifact !== null &&
    artifact.path === assertions.artifact.path &&
    artifact.bytes <= assertions.artifact.maxBytes &&
    artifact.applicationVersion ===
      expectedJvmApplicationVersion(assertions.artifact.version, source) &&
    fixtures.length === pins.fixtures.length &&
    pins.fixtures.every((pin) =>
      fixtures.some(
        (observed) =>
          observed.id === pin.id &&
          observed.imageId === pin.imageId &&
          observed.digest === pin.digest &&
          observed.ready,
      ),
    ) &&
    suites.length === assertions.suites.length &&
    assertions.suites.every((required) =>
      matchesSuite(
        required,
        suites.find((observed) => observed.level === required.level),
      ),
    ) &&
    probesPassed(assertions.probes, probes, artifact.digest) &&
    packagingPassed(receipt, artifact.digest)
  );
}

/** A valid receipt records observations. Trusted issuance is a separate application concern. */
export const jvmMachineReceipt = z.preprocess(
  (value) => (containsCredential(value) ? undefined : value),
  scopedReceipt
    .superRefine((receipt, issue) => {
      if (
        (receipt.candidateKind === "head"
          ? receipt.source.kind !== "verified-commit" ||
            receipt.source.revision !== receipt.candidate
          : receipt.source.kind !== "verified-parent") ||
        !isApprovedRecipe(receipt.checkId, receipt) ||
        receipt.checkerDigest !== receipt.pins.harnessDigest ||
        receipt.imageId !== receipt.pins.imageId ||
        (receipt.packaging === undefined && receipt.packaged !== undefined)
      )
        issue.addIssue({
          code: "custom",
          message: "Receipt disagrees with the pinned JVM recipe",
        });
      if (receipt.passed !== observationsPassed(receipt)) {
        issue.addIssue({
          code: "custom",
          message: "Result disagrees with observed JVM evidence",
        });
      }
    })
    .transform(freeze),
);
export type JvmMachineReceipt = z.infer<typeof jvmMachineReceipt>;

/** A matching failure is evidence for its attempt, never authority to pass the check. */
export function jvmReceiptMatchesCheck(
  rawReceipt: unknown,
  rawCheck: unknown,
  expected: JvmExpectedCheckContext,
): boolean {
  const receipt = jvmMachineReceipt.safeParse(rawReceipt);
  const check = jvmCheck.safeParse(rawCheck);
  const context = jvmExpectedCheckContext.safeParse(expected);
  if (!receipt.success || !check.success || !context.success) return false;
  const r = receipt.data;
  const c = check.data;
  const e = context.data;
  return (
    r.cleanup.kind === "confirmed" &&
    r.completion.kind !== "unknown" &&
    r.candidateKind === e.candidateKind &&
    r.runId === e.runId &&
    r.planRef === e.planRef &&
    r.attemptId === e.attemptId &&
    r.candidate === e.candidate &&
    r.checkerDigest === e.checkerDigest &&
    r.imageId === e.imageId &&
    sameValue(r.source, e.source) &&
    expectedJvmApplicationVersion(c.assertions.artifact.version, e.source) ===
      e.applicationVersion &&
    r.scope === c.scope &&
    (r.scope !== "card" || (c.scope === "card" && r.cardId === c.cardId)) &&
    r.recipeId === c.recipeId &&
    r.checkId === c.name &&
    sameValue(r.argv, c.argv) &&
    sameValue(r.selection, c.selection) &&
    sameValue(r.pins, c.pins) &&
    sameValue(r.assertions, c.assertions) &&
    sameValue(r.packaging, c.packaging)
  );
}

const httpsOrigin = z
  .string()
  .max(2048)
  .regex(
    /^https:\/\/[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?(?:\/[A-Za-z0-9_.+~@-]+)*\/?$/,
  )
  .refine(
    (origin) =>
      origin.split("/").every((part) => part !== "." && part !== ".."),
    "Expected a credential-free HTTPS origin",
  );
const provisionInput = z.strictObject({ path: relativePath, digest });
const inventoryItem = z.strictObject({
  id,
  kind: z.enum([
    "jdk",
    "build-tool",
    "wrapper",
    "plugin",
    "test-engine",
    "dependency",
    "metadata",
    "image-base",
    "service-fixture",
    "cache-seed",
    "compose-parser",
  ]),
  version: release,
  path: relativePath,
  digest,
  origin: httpsOrigin,
  requires: z.array(id).refine(distinct, "Duplicate dependency"),
});
function matchesWrapperInputs(
  provisionPins: z.infer<typeof pins>,
  inputs: readonly z.infer<typeof provisionInput>[],
): boolean {
  const { wrapper } = provisionPins.buildTool;
  if (!wrapper) return true;
  const maven = provisionPins.buildTool.kind === "maven";
  const root =
    provisionPins.workingRoot === "." ? "" : `${provisionPins.workingRoot}/`;
  const directory = maven ? ".mvn/wrapper" : "gradle/wrapper";
  const tool = provisionPins.buildTool.kind;
  const pathDigest = new Map(inputs.map((input) => [input.path, input.digest]));
  return (
    pathDigest.get(`${root}${maven ? "mvnw" : "gradlew"}`) ===
      wrapper.script.digest &&
    pathDigest.get(`${root}${directory}/${tool}-wrapper.properties`) ===
      wrapper.properties.digest &&
    (!wrapper.windowsScript ||
      pathDigest.get(`${root}${maven ? "mvnw.cmd" : "gradlew.bat"}`) ===
        wrapper.windowsScript.digest) &&
    (!("jar" in wrapper) ||
      pathDigest.get(`${root}${directory}/${tool}-wrapper.jar`) ===
        wrapper.jar.digest) &&
    (!("downloader" in wrapper) ||
      pathDigest.get(`${root}${directory}/MavenWrapperDownloader.java`) ===
        wrapper.downloader.digest)
  );
}

export const jvmProvisionManifest = z.preprocess(
  (value) => (containsCredential(value) ? undefined : value),
  z
    .strictObject({
      version: z.literal(1),
      kind: z.literal("jvm-provision"),
      pins,
      inputs: z
        .array(provisionInput)
        .min(1)
        .refine(
          (inputs) => distinct(inputs.map((input) => input.path)),
          "Duplicate provision input path",
        ),
      origins: z
        .array(httpsOrigin)
        .min(1)
        .refine(distinct, "Duplicate provision origin"),
      inventory: z.array(inventoryItem).min(1),
    })
    .refine((manifest) => {
      const { inventory, origins, pins } = manifest;
      const ids = new Set(inventory.map((item) => item.id));
      return (
        matchesWrapperInputs(pins, manifest.inputs) &&
        ids.size === inventory.length &&
        distinct(inventory.map((item) => item.path)) &&
        inventory.every(
          (item) =>
            origins.some((origin) =>
              item.origin.startsWith(
                origin.endsWith("/") ? origin : `${origin}/`,
              ),
            ) &&
            item.requires.every(
              (dependency) => dependency !== item.id && ids.has(dependency),
            ),
        ) &&
        inventory.some(
          (item) =>
            item.kind === "jdk" &&
            item.version === pins.jdk.version &&
            item.digest === pins.jdk.distributionDigest,
        ) &&
        inventory.some(
          (item) =>
            item.kind === "build-tool" &&
            item.version === pins.buildTool.version &&
            item.digest === pins.buildTool.distributionDigest,
        ) &&
        pins.fixtures.every((fixture) =>
          inventory.some(
            (item) =>
              item.kind === "service-fixture" && item.digest === fixture.digest,
          ),
        )
      );
    }, "Missing pinned provision input or invalid dependency inventory")
    .transform(freeze),
);
export type JvmProvisionManifest = z.infer<typeof jvmProvisionManifest>;
