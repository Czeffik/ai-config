# Complete flows and deployed verification

Use [shared coverage and scenario rules](testing.md) across environments.

## Component: complete business flows

- Run actual interfaces, domain and infrastructure together. Exercise public inputs and observe responses, events and external effects without domain mocks or internal interaction assertions.
- Keep a small representative set including critical rejections or failures. Use it as primary regression protection during refactoring. Keep detailed cases at lower levels.
- Design reusable data and transport builders, domain fixtures, service stubs and verification helpers from the start. Reuse them without duplication or oversized shared fixtures. Add scenario-specific data and behavior as needed. Retain observable assertions.

## Deployed environments: end-to-end and acceptance tests

- Run a few targeted happy paths on real services for differences local containers, stubs and emulators cannot establish. Report unverified properties.
- Reuse component steps and assertions. Configure endpoints, clients, credentials and setup per environment.
- Retain local failure and edge cases. Emulators cannot prove cloud behavior. Deployed happy paths cannot establish all recovery guarantees.
