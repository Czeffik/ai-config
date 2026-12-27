# Shared test data and resources

Follow the [setup rules](../../../rules/testing-setup.md). Use [validProfile](../fixtures.ts) for fresh profile data. Share immutable preparation and keep expected decisions in the consuming test. For example, pass an explicit invoice amount and assert the resulting total in the case. Avoid computing expectations with the code under test.

Run the affected [consumer suites](../AGENTS.md), including a focused case and parallel workers. For synchronous CLI and Git setup use [createWorkspace](workspace.ts). It removes a partially initialized directory on error. Dispose the returned workspace after the last operation has stopped. Register cleanup when each resource is acquired. A failure opening the next resource must still close the first. Never drain another test's roots.
