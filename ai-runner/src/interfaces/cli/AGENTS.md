# Local CLI

Follow the [interface rules](../AGENTS.md). Add verbs and flags in [cli.ts](cli.ts). Keep the synopsis, help, [operator matrix](../../../../documentation/ai-runner.md#manual-command-matrix) and [dispatch](../../infrastructure/config/main.ts) aligned. Keep text formatting in [checkpoint.ts](checkpoint.ts).

For example, decode an exact receipt ID for acceptance and let the trusted operation verify it. Never treat `--authorize` or printed success as receipt evidence. Plain `resume` reads a checkpoint without launching a model.

Keep [Java task branch commands](../../../../documentation/local-java-branches.md) separate from tracked delivery. `local-recover` reconciles observed effects without model calls. `local-resume` checks both authorization flags and the terminal. `local-integrate` accepts a task ID and asks for separate confirmation of the maintenance window and exact revisions. For example, reject `local-integrate ID --authorize` during decoding. Run the [built CLI smoke cases](../../../tests/integration/cli/local-feature-commands.test.ts) to check help and refused effects.

Check arguments, duplicate flags, exit codes and error categories in [CLI contracts](../../../tests/contracts/cli.test.ts). Check JSON, text and denied effects through the [local launcher tests](../../../tests/integration/cli/).

## Local Java approval

[The local Java terminal adapter](local.ts) displays the exact reviewed scope, identifiers and release exclusions. Keep ordinary inspection and a separately selectable demonstration tied to the same prompt. For example, an operator can type only the displayed demonstration code or include a space and an optional JSON array of responses. Filter all displayed model text before writing it to the terminal. The domain validates comment eligibility, response evidence and the selected scope. Keep execution after approval free of additional prompts. From `ai-runner/`, run `node_modules/.bin/vitest run tests/integration/cli/local-policy.test.ts` to check prompt decoding and the built CLI's permission denials.

[Local budget preview](../../../../documentation/ai-runner.md#preview-the-local-iteration-budget) accepts settings without execution flags and bypasses store and checkout setup. For example, `bin/ai-runner --json local --preview` is safe before providing a checkout or consent. Preserve the separate terminal consent and plan approval on the execution route. Run `node_modules/.bin/vitest run tests/contracts/local-budget-cli.test.ts tests/integration/cli/local-budget.test.ts` from `ai-runner/`.

The [local history view](local-history.ts) quotes untrusted observations. Show the cursor, pending effects, actual deltas, alternative drafts and decisions without exposing unrelated source. Verify the [decline and inspection paths](../../../tests/integration/cli/local-history.test.ts) through the built CLI modules.

For [local context preview](../../../../documentation/ai-runner.md#preview-local-role-context), decode strategy flags in [cli.ts](cli.ts) and format the safe manifest in [local.ts](local.ts). Route preview before the operator and store checks. A preview combined with `--accept-credit-risk` fails syntax validation. Keep the built-launcher [preview cases](../../../tests/integration/cli/local-context-preview.test.ts) separate from the interactive authorization checks.

Advertise `--context` and `--context-config` for preview and execution. [Interactive options](local.ts) require explicit credit consent and a TTY before preparing the selected context. Check the execution syntax in the [CLI contracts](../../../tests/contracts/cli.test.ts).

## Project tasks

[Task commands](project.ts) are local operator actions. Keep structured output on stdout and progress on stderr. A scripted request must never answer an interactive question implicitly. Check plan and execution consent separately in [the CLI contracts](../../../tests/contracts/project-cli.test.ts). For example, a plan may use `--live` alone. Execution also needs `--trust-project` to run approved commands in disposable offline containers. A missing containment prerequisite must stop the run.
