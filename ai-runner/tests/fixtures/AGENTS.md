# Shared test data and resources

Follow the [setup rules](../../../rules/testing-setup.md). Use [validProfile](../fixtures.ts) for fresh profile data. Share immutable preparation and keep expected decisions in the consuming test. For example, pass an explicit invoice amount and assert the resulting total in the case. Avoid computing expectations with the code under test.

Run the affected [consumer suites](../AGENTS.md), including a focused case and parallel workers. For synchronous CLI and Git setup use [createWorkspace](workspace.ts). It removes a partially initialized directory on error. Dispose the returned workspace after the last operation has stopped. Register cleanup when each resource is acquired. A failure opening the next resource must still close the first. Never drain another test's roots.

## Shared guidance distribution

Use the [guidance distribution fixture](guidance-distribution.ts) for fresh copies of decoded package documents and pinned model settings. It reads real package text from the [distribution source list](local-context-distribution.json) and pairs it with the independently pinned [model configuration](local-context-models.json). Keep the fixture decoder independent of the production readers. For example, the [project guidance preview fixture](project-guidance.ts) adds the commit rules and serialized model settings to its own document map. Keep workflow facts in the consuming fixtures so changes to a workflow cannot change another workflow's supplied inputs. From `ai-runner/`, run `node_modules/.bin/vitest run tests/unit/project-guidance.test.ts --maxWorkers=1` to check the resolver.

## Project task configuration

Use the [disposable launcher](project-launcher.ts) to test role defaults. Commit the synthetic model choices in its Git repository. An uncommitted edit must leave the pinned defaults unchanged. Run the [role mapping cases](../integration/cli/project-tasks.test.ts) from `ai-runner/` with `node_modules/.bin/vitest run tests/integration/cli/project-tasks.test.ts`.
