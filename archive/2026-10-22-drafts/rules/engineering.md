# Engineering preferences

Apply these preferences to code and tests within the approved task and the project's established architecture.

## Code

- Use focused helper methods with a single responsibility and intention-revealing names. Keep orchestration readable; extract cohesive logic when it improves understanding or testing.
- Apply object-oriented principles where appropriate: encapsulate behavior and invariants, keep responsibilities cohesive, and prefer composition over unnecessary inheritance.
- Apply functional principles where appropriate: prefer pure transformations and immutable data; isolate side effects at boundaries.
- Keep business logic separate from infrastructure and external dependencies. Use existing ports and adapters where the project defines them.
- Introduce abstractions and patterns only for concrete needs. Avoid unnecessary layers, one-use indirection, and broad refactoring outside the approved scope.

## Tests

- Add or update unit tests for changed business logic, meaningful edge cases, and failure paths. Mock or stub external dependencies at boundaries while exercising the actual business logic.
- For infrastructure adapters and port implementations, test the real integration when practical. Prefer Testcontainers for containerizable dependencies, following the project's setup.
- Add component or functional tests when the requirement needs verification across components or through an application entry point.
- Choose test levels in the task's definition of done. Avoid duplicating identical assertions at every level or forcing all test types onto every change.
- Test observable behavior and contracts rather than private helper structure. Keep tests deterministic and independent.
- Run relevant project checks and report passed, failed, and unexecuted checks separately. If a required dependency or container runtime is unavailable, report the gap rather than presenting a mocked test as an integration test.

## Delivery

- Update documentation affected by changed behavior, contracts, configuration, or operation.
- Review changed code against business requirements as well as method responsibilities, boundaries, test quality, and scope.
- Keep failures and verification limits visible. Do not reduce an agreed definition of done without agreement.
