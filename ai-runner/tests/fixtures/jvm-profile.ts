import { validProfile } from "../fixtures.js";
import { jvmCheckFixture } from "./jvm-contracts.js";
import { validRuntimeApproval } from "./runtime-contracts.js";

export function jvmProfile() {
  const base = validProfile();
  const runtime = validRuntimeApproval();
  const card = jvmCheckFixture();
  const stage = { ...card, scope: "stage", recipeId: "stage-build" };
  const { cardId: _cardId, ...stageCheck } = stage;
  return {
    ...base,
    version: 2,
    policyVersion: "2",
    runtimeVersion: "2",
    runtime,
    limits: {
      ...base.limits,
      budgetUsd: runtime.billingPolicy.executionCapUsd,
      timeoutSeconds: card.pins.limits.timeoutSeconds,
      outputBytes: card.pins.limits.outputBytes,
    },
    checker: { digest: card.pins.harnessDigest, imageId: card.pins.imageId },
    checks: [card, stageCheck],
  };
}
