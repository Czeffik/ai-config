# Working on the optional runner

Read the root [project instructions](../AGENTS.md), [collaboration](../rules/collaboration.md), and the applicable rules linked there. The [runner design](../documentation/runner-design.md) covers boundaries and evidence. The [operator guide](../documentation/ai-runner.md) covers the public launcher and test levels.

Keep interfaces responsible for triggers and responses, domain decisions and required ports independent of I/O, and infrastructure responsible for external effects. Domain commands return immutable outcomes, including rejection. Test behavior before implementing it; use doubles for domain ports and preserve the architecture checks for cycles, adapter bypass and forbidden domain dependencies. Extend the relevant suite and fixtures before making it a gate.

Use the Node patch in [.nvmrc](.nvmrc). From the repository root, install and check the package with:

```sh
npm --prefix ai-runner ci
npm --prefix ai-runner audit --audit-level=low
npm --prefix ai-runner run build
npm --prefix ai-runner run check
```

When the affected suite applies, run its command from the repository root:

```sh
npm --prefix ai-runner run test:unit
npm --prefix ai-runner run test:integration
npm --prefix ai-runner run test:component
npm --prefix ai-runner run test:contracts
npm --prefix ai-runner run test:docker
```

Empty suites are not evidence of coverage. Use disposable fixtures, isolated homes and no live credentials or paid model traffic for checks. The package is optional: editing or testing it must not activate global configuration or install dependencies through the rules installer. Keep generated files out of Git.
