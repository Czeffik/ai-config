import { same } from "../../domain/coordination/identity.js";
import { confirmIntegration } from "../../domain/local-feature-integration.js";
import { requireGit } from "../git/files.js";
import { inspectIntegration } from "../git/local-feature-integration.js";
import { inspectFeature } from "./local-feature-inspection.js";
import {
  verifiedIntegrationIntent,
  type FeatureWriter,
} from "./local-feature-state.js";

// The exact pre-write version and pair must remain provable after a restart.
// An absent or different writer never gives permission to reissue the CAS.
export function settleIntegration(
  task: FeatureWriter,
  guard: ReturnType<FeatureWriter["repositoryGuard"]>,
) {
  const { state } = task;
  const { binding, integration } = state;
  requireGit(
    integration && binding && verifiedIntegrationIntent(state),
    "No confirmed integration intent.",
  );
  const { pair, writerId, before, after } = integration;
  const observed = inspectFeature(task);
  requireGit(
    observed?.head === pair.feature && observed.tree === pair.tree,
    "Changed feature since approval.",
  );
  const actual = {
    ...inspectIntegration(task.open().git, binding, before, writerId),
    custody: true,
  };
  requireGit(
    confirmIntegration(pair, actual).kind === "integrated" &&
      (!after || same(after, actual)),
    "Missing exact integration writer observation.",
  );
  guard.verify();
  task.verify();
  if (!after)
    task.save({
      phase: "integrated",
      writerPid: null,
      integration: { ...integration, after: actual },
    });
  return actual;
}
