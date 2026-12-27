import { createHash } from "node:crypto";
import { canonicalJvmProvision } from "../../../src/domain/delivery/jvm-selection.js";
import {
  jvmCheck,
  jvmProvisionManifest,
} from "../../../src/domain/jvm-contracts.js";
import {
  jvmCheckFixture,
  jvmDigest,
  jvmPackagingCheckFixture,
  jvmProvisionManifestFixture,
} from "../../fixtures/jvm-contracts.js";

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type RecipeFixture =
  | ReturnType<typeof jvmCheckFixture>
  | ReturnType<typeof jvmPackagingCheckFixture>;

function observedFile(
  pin: Readonly<{ digest: string; mode: string }> | undefined,
) {
  return pin ? { ...pin } : null;
}

export function observedBuild(recipe: RecipeFixture) {
  const { buildTool } = jvmCheck.parse(recipe).pins;
  const wrapper = buildTool.wrapper;
  return {
    kind: buildTool.kind,
    descriptors: [buildTool.kind === "maven" ? "pom.xml" : "build.gradle"],
    wrapper: {
      script: observedFile(wrapper?.script),
      windowsScript: observedFile(wrapper?.windowsScript),
      properties: observedFile(wrapper?.properties),
      jar: observedFile(wrapper && "jar" in wrapper ? wrapper.jar : undefined),
      downloader: observedFile(
        wrapper && "downloader" in wrapper ? wrapper.downloader : undefined,
      ),
      distribution: wrapper
        ? { version: buildTool.version, digest: buildTool.distributionDigest }
        : null,
    },
  };
}

export function selectionFixture(recipe: RecipeFixture = jvmCheckFixture()) {
  const build = observedBuild(recipe);
  const root =
    recipe.pins.workingRoot === "." ? "" : `${recipe.pins.workingRoot}/`;
  const original = jvmProvisionManifestFixture();
  const wrapper = build.wrapper;
  const isMaven = build.kind === "maven";
  const toolDirectory = isMaven ? ".mvn/wrapper" : "gradle/wrapper";
  const packaging = "packaging" in recipe ? recipe.packaging : undefined;
  const inventory = [...original.inventory];
  if (packaging)
    inventory.push({
      id: "compose-parser",
      version: "2.1.0",
      path: "tools/compose",
      kind: "compose-parser",
      digest: packaging.compose.parserDigest,
      origin:
        "https://repo.maven.apache.org/maven2/example/compose/2.1.0/archive.zip",
      requires: [],
    });
  const manifest = {
    ...original,
    pins: recipe.pins,
    inputs: [
      { path: root + build.descriptors[0]!, digest: jvmDigest("b") },
      ...(wrapper.script
        ? [
            {
              path: root + (isMaven ? "mvnw" : "gradlew"),
              digest: wrapper.script.digest,
            },
            {
              path: `${root}${toolDirectory}/${build.kind}-wrapper.properties`,
              digest: wrapper.properties!.digest,
            },
          ]
        : []),
      ...(wrapper.windowsScript
        ? [
            {
              path: root + (isMaven ? "mvnw.cmd" : "gradlew.bat"),
              digest: wrapper.windowsScript.digest,
            },
          ]
        : []),
      ...(wrapper.downloader
        ? [
            {
              path: `${root}${toolDirectory}/MavenWrapperDownloader.java`,
              digest: wrapper.downloader.digest,
            },
          ]
        : []),
      ...(wrapper.jar
        ? [
            {
              path: `${root}${toolDirectory}/${build.kind}-wrapper.jar`,
              digest: wrapper.jar.digest,
            },
          ]
        : []),
    ],
    inventory: inventory.map((item) =>
      item.kind === "build-tool"
        ? { ...item, version: recipe.pins.buildTool.version }
        : item,
    ),
  };
  const provision = jvmProvisionManifest.parse(manifest);
  const snapshot = `sha256:${sha256(canonicalJvmProvision(provision))}`;
  const pins = { ...recipe.pins, dependencySnapshotDigest: snapshot };
  const approved = { ...recipe, pins };
  const subject = { kind: "tree", revision: "a".repeat(40) };
  return {
    target: { scope: "card", cardId: approved.cardId },
    subject,
    approvedRecipes: [approved],
    project: {
      subject: { ...subject },
      roots: [{ path: pins.workingRoot, builds: [build] }],
      inputs: structuredClone(manifest.inputs),
    },
    provision: { ...manifest, pins },
    installed: {
      platform: pins.platform,
      imageId: pins.imageId,
      harnessDigest: pins.harnessDigest,
      dependencySnapshotDigest: snapshot,
      fixtures: structuredClone(pins.fixtures),
      ...(packaging && {
        packageRuntime: {
          imageId: packaging.runtimeImageId,
          imageRef: packaging.runtimeImageRef,
        },
      }),
      artifacts: manifest.inventory.map(({ path, digest }) => ({
        path,
        digest,
      })),
    },
  };
}
