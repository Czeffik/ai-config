# Use the local ai-runner

The optional TypeScript CLI runs from a local checkout, independently of the [shared skills installer](installation.md). Use [project tasks](project-tasks.md) to plan, review and execute a change in a trusted Git project. Run `bin/ai-runner --help` or `bin/ai-runner --json help` for the supported commands. Use `--home` with an absolute private path to select a task store and `--json` for structured output.

Before upgrading, save the [original installations and evidence for earlier runs](runner-recovery.md#preserve-earlier-runs).

## Build and preview models

Use Node **26.15.1**, pinned in [`ai-runner/.nvmrc`](../ai-runner/.nvmrc). With nvm, run the following from the ai-config checkout root. Install that Node patch separately if your version manager has yet to provide it.

```sh
nvm use "$(cat ai-runner/.nvmrc)"
npm --prefix ai-runner ci
npm --prefix ai-runner run build
bin/ai-runner --help
bin/ai-runner --json models deliver-task --provider openai
bin/ai-runner --json models deliver-task --provider anthropic
```

The build replaces the generated `ai-runner/dist/` directory before compiling and recording the task helper inventory. Keep private data outside it. After updating the checkout repeat the locked install and build. Preserve any historical installation separately before updating.

The preview shows configured assignments, effort and selection sources for both providers. It starts zero sessions and needs Node only after the locked build. Use the launcher by absolute path from another working directory. To use `ai-runner` by name in your current shell, run `export PATH="$PWD/bin:$PATH"` from the checkout root and check `command -v ai-runner`.

## Use the installed operator skill

Install the explicit [$ai-runner skill](../skills/ai-runner/SKILL.md) with `bash install.sh skill ai-runner --apply` from the source checkout. The installer publishes the skill and reference links for Codex and Claude Code. The [build](#build-and-preview-models) records the current Node executable, helper, launcher, compiled files and runtime dependencies. Rebuild with the pinned Node patch after moving or changing those inputs. Keep the build under the operator's control and separate from the target Git checkout and private task store.

Use the [task helper](../bin/ai-runner-task) with one [typed request](../skills/ai-runner/references/operations.md). Start with `help` or an offline `preview` of the selected project. Inspection produces a structured result. An effect returns the exact operation and targets for the owner to confirm in a separate trusted terminal. Keep the project, store, generation, full reference and expected HEAD from the request. If those bindings change, inspect again before deciding. Preserve any pending reservation and inspect its report.

## Rehearse a delivery offline

Use the [assembled project task cases](../ai-runner/tests/component/delivery/AGENTS.md) to inspect correction, review and acceptance in disposable projects. They use scripted local answers. Follow [package verification](#verify-the-package) for the full suite.

Use the reviewed Linux arm64 checker image with local ID `sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a`. If it is absent, obtain the approved image archive from the fixture maintainer and install it locally before proceeding. The direct gate uses the operating system account's local Docker socket.

With the image installed and Docker running, check both the adapter and the assembled task workflow separately. Use the same daemon for the preflight and the direct checks. If necessary set `AI_RUNNER_CHECKS_DOCKER_SOCKET` and `AI_RUNNER_CHECKS_DOCKER_EXECUTABLE` to absolute local paths for preflight.

```sh
export AI_RUNNER_CHECKS_IMAGE=sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a
AI_RUNNER_CHECKS_DOCKER=1 npm --prefix ai-runner run test:docker
npm --prefix ai-runner run test:e2e
```

## Inspect tasks and usage

From the target project root, use the absolute launcher path. Start with `task preview --recipe` for offline settings. Use `task doctor` to check the local login. Follow [planning and execution](project-tasks.md) for the exact consent, approval, trust and acceptance steps. Keep model assignments separate from Git authority.

Use the [inspection commands](project-tasks.md#inspection-and-recovery) with the original project and private store. During detail planning, the CLI prints the reserved step IDs on stderr. If the batch settles with a stop, status and report show the failed step IDs when the recorded reservation and calls identify them. Inspect the private report for the role's evidence. For a settled planning stop, use the suggested revision command once you can address the stop. Leave a pending effect intact until it has been inspected.

Status and report group model calls into planning, detailing, plan review and execution. Each stage shows cached input, cache-write input and the API-equivalent estimate. The JSON `stageUsage` entries retain observed subtotals under `known` and `knownUsd`. Missing observations and a pending model effect make the affected totals unknown. A reported zero is a measured count. Actual charges remain unknown. See [task accounting](runner-design.md#usage).

## Verify the package

From the checkout root, [select the pinned Node version and install the locked dependencies](#build-and-preview-models). Run these commands in sequence. Compiled CLI tests can rebuild the same `dist/` directory.

```sh
npm --prefix ai-runner run check
npm --prefix ai-runner run test:fast
```

`check` runs type checking, lint, formatting, architecture checks, unit tests and contracts. `test:fast` runs unit, contract and integration tests with two workers. The [pricing tests](../ai-runner/tests/integration/cli/api-pricing.test.ts) verify the bundled rates offline. Each fast test has at most ten seconds including setup and cleanup. Some operations have shorter deadlines.

For focused coverage of [project tasks](project-tasks.md), use `npm --prefix ai-runner run test:project` to include the assembled workflow. These tests use disposable fixtures and start no live model sessions.

For complete verification, follow the [local image instructions](#rehearse-a-delivery-offline). Run `test:docker` with `AI_RUNNER_CHECKS_DOCKER=1` and the reviewed checker image. Run `test:e2e` separately for timed component coverage. It checks the image before starting. The [native Codex](../ai-runner/tests/integration/codex/AGENTS.md) tests have a separate opt-in. Report skipped cases separately. See [test levels and timing](../ai-runner/tests/AGENTS.md#feedback-time) and [offline distribution setup](../ai-runner/tests/component/distribution/AGENTS.md).

## Troubleshooting

- If the build is missing, follow the [local build instructions](#build-and-preview-models).
- For an absent task, check the ID, account, project and original store. See [how snapshot versions are handled](project-tasks.md#inspection-and-recovery).
- If login or check setup fails, inspect the recipe, image, trust decision and [project prerequisites](project-tasks.md). Keep a pending reservation intact until the owner accounts for the effect.
- For a stale reference or changed tree, compare the [report and Git evidence](runner-recovery.md#recover-a-project-task). Keep credentials, private stores and unredacted project data out of tracked files and public reports.
