import { gitFixture } from "./fixtures.js";

// Only this process inherits the foreign worktree and command settings.
using f = gitFixture();
const { git, integration } = await f.owned();
process.stdout.write(
  JSON.stringify({
    observed: git.observeTask(integration),
    expected: {
      ref: integration.ref,
      head: f.head,
      tree: f.git("rev-parse", "HEAD^{tree}"),
    },
  }),
);
