import { gitFixture } from "./fixtures.js";

// Only this process inherits the foreign worktree and command settings.
using f = gitFixture();
const { git, integration } = await f.owned();
const response = {
  observed: git.observeTask(integration),
  expected: {
    ref: integration.ref,
    head: f.head,
    tree: f.git("rev-parse", "HEAD^{tree}"),
  },
};
process.send?.(response);
process.disconnect?.();
export type ObservationResponse = typeof response;
