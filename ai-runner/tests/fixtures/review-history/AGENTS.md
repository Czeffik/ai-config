# Review history fixtures

Use the [shared fixture instructions](../AGENTS.md). Each case owns a temporary report directory and a clean Java checkout with an isolated Git home. Test cleanup removes only the directory it allocated once the child is joined. Use the flat fixture to verify direct Java contracts and the nested fixture to verify that public checks remain visible and added files stay unstaged.

The interruption child opens the real store and exits via `SIGKILL` at a selected boundary. The uncertain-edit case writes an actual file in the disposable checkout after recording intent. Other cases edit through the workspace adapter. Role decisions and check observations in `timeline.ts` are synthetic. Keep the expected dispositions and check text in the calling cases. Run `node_modules/.bin/vitest run tests/integration/review-history` from `ai-runner/`.
