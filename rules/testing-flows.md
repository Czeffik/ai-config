# Complete flows and deployed verification

Apply [shared testing rules](testing.md) and [test setup](testing-setup.md) in every environment.

## Component: complete business flows

- Run actual interfaces, domain and infrastructure together. Exercise public inputs and observe responses, events and external effects without domain mocks or internal interaction assertions.
- Keep a small representative set including critical rejections or failures. Use it as primary regression protection during refactoring. Keep detailed cases at lower levels.
- Reuse small data and transport builders, domain fixtures, service stubs and verification helpers. Keep scenario-specific inputs and observable assertions explicit.

## Reusing component tests across environments

- Reuse selected component cases and assertions unchanged for end-to-end, acceptance and smoke tests. Add environments through configuration files alone. Keep environment-specific branches out of test cases.
- Configure endpoints, clients, credential references and data setup. Where fixtures cannot be created, find existing records by configured criteria and use them read-only.
- Let each environment's configuration select any subset by stable test ID, including a single case. In production, run only explicitly selected smoke tests that cannot affect users or their data.
- Check real service differences with a few targeted happy paths. Retain local failure and edge cases. Report what emulators and happy paths leave unverified, especially cloud behavior and recovery guarantees.
