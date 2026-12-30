# Exercise the built CLI

Run `node_modules/.bin/vitest run tests/integration/cli`. For [retired operations](retired.test.ts), verify refusals with default and explicit homes. Protect the whole project and store, including Git metadata.

For [trusted project commands](project-tasks.test.ts), use the [project fixture](../../fixtures/project-cli.ts) with a disposable login and Git checkout. Check each role's pinned guidance and confirm refused operations leave the prior state inspectable. Run `npm run test:project` from `ai-runner/`.

[Installed operator cases](project-operator.test.ts) exercise both installed clients from an unrelated directory. The owner cases use Python 3 and a fresh pseudoterminal to drive the actual terminal challenge. Run `AI_RUNNER_REQUIRE_OWNER_TTY=1 node_modules/.bin/vitest run tests/integration/cli/project-operator.test.ts` in an authorized offline environment that can open `/dev/tty` in the fixture. The explicit variable makes missing terminal access fail the owner cases. A restricted environment may run the other cases and skip the owner terminal proof.
