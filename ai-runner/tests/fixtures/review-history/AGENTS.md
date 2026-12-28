# Review history fixtures

Use the [shared fixture instructions](../AGENTS.md). Each case owns a temporary report directory and a clean Java checkout with an isolated Git home. Test cleanup removes only the directory it allocated once the child is joined. Use the flat fixture to verify direct Java contracts and the nested fixture to verify that public checks remain visible and added files stay unstaged.

The interruption child opens the real store and exits via `SIGKILL` at a selected boundary. The uncertain-edit case writes an actual file in the disposable checkout after recording intent. Other cases edit through the workspace adapter. Role decisions and check observations in `timeline.ts` are synthetic. Keep the expected dispositions and check text in the calling cases. Run `node_modules/.bin/vitest run tests/integration/review-history` from `ai-runner/`.

[The code probe](code-probe.ts) seeds reviewed planning and the prepared candidate in a fresh real store. It runs the workspace baseline check by default. A caller can supply a synthetic baseline observation explicitly when testing the code phase under the fast-suite time limit. Its `command` and `history` fields feed the same verification operation used by production after implementation. The fixture writes no approval event. Keep role replies and the expected effects in the calling cases.
