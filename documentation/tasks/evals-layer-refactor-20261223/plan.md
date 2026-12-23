# Evaluation runner structure

## Purpose and agreement

The user requests a behavior-preserving refactor of `tests/evals_runner`, a clearly identifiable application entry point, the project’s three architectural layers, and tests organized as unit, integration and functional tests. Source: user request in this delivery session; base commit `7826735b5017156a7dd362ace8268bb539b7f088`. This is a technical refactor, not a change to evaluation rules or measurements.

## Design and tradeoffs

Keep `tests/evals_runner/evaluate.py` as the obvious application entry point and preserve its existing command-line contract. Organize implementation into interface, domain and infrastructure packages according to `rules/architecture.md`, with composition at the entry point. Classify code by actual responsibility, extracting mixed responsibilities as necessary instead of merely moving files. Domain owns evaluation decisions and contracts, interfaces translate CLI triggers and results, infrastructure owns filesystem, process, client and other external effects. Enforce permitted dependencies and absence of cycles with automated architecture checks. Technical work may invoke infrastructure directly where the architecture rule permits it.

A flat layout with an explanatory README would be less disruptive but would not meet the requested layering; a replacement CLI would make the entry point explicit but break existing invocations. Retaining the existing entry point and moving responsibilities preserves its contract while making boundaries navigable. Compatibility wrappers are allowed only where necessary to preserve an externally used entry point; they must not hide a second implementation.

Group tests in unit, integration and functional directories by the isolation and boundary actually tested. Preserve all relevant scenarios, fixture behavior, test discovery and existing documented invocations. Document the entry point, package roles, test levels and commands. Existing measurement metadata, published observations, checkpoint formats, inputs, outputs, errors, side effects, and recovery behavior must remain compatible. Do not start live model measurements.

## Execution and acceptance

1. Inventory all entry paths, imports, file-relative paths, subprocess calls, test fixtures and baseline behavior. Establish layer responsibilities and shared import contracts; identify compatibility needs before moving consumers. The coordinator owns integration and shared contracts.
2. Refactor the runner incrementally across the three layers. Preserve CLI options, output, exit statuses and external effects, including invalid input and interrupted/resumed workflows. Add architecture checks for inward dependencies and cycles. Domain and adapter boundary tests must continue to exercise current behavior.
3. Organize all runner tests by level, preserve discovery and fixtures, update affected documentation and references. Verify that targeted discovery can run each level and that the existing full discovery command still runs the entire suite.
4. Run `uv run python -m unittest discover -s tests/evals_runner`, `uv run tests/evals_runner/evaluate.py --plan`, `uv run tests/evals_runner/evaluate.py matrix --plan`, and `uv run tests/evals_runner/evaluate.py delivery --plan`; compare baseline and refactored preview outcomes and test counts. Run additional affected checks where necessary, including representative failure and checkpoint recovery tests. No paid or live run is authorized.
5. Independently review the exact integrated tree and correct material findings; rerun affected checks and obtain targeted re-review. Deliver local commits and a walkthrough under the delivery procedure.

## Constraints and risks

The existing code has flat imports, path-sensitive fixture inventories, subprocess invocations and mocks bound to module names. Migration can affect imports, test discovery, measured input fingerprints and compatibility; verify these rather than assuming a move is harmless. Avoid unnecessary changes to historical artifacts. If preserving required behavior conflicts with a clean boundary or measured inputs, record the conflict and seek a decision before dependent work. External dependencies and production measurements are outside scope.

Applicable sources at the base commit: `tests/AGENTS.md`, `rules/architecture.md`, `rules/testing.md`, `rules/engineering.md`, `rules/clean-code.md`, `rules/review.md`, `documentation/evaluations.md`, and the delivery skill. The original plan was reviewed and approved before implementation; see the delivery run history.

## User-authorized extension: separate source and tests

The user requests separate `src/` and `tests/` directories inside `tests/evals_runner`, while retaining the existing application entry point and behavior. Place the three implementation packages under `src/` and the unit, integration and functional suites under `tests/`. Keep `evaluate.py` and previously supported script entry paths at the runner root as thin entry points. Preserve the existing `uv run python -m unittest discover -s tests/evals_runner` command and ensure each test level can also be run separately. Update package wiring, fixture-copy inventories, relative paths, architecture checks and documentation; retain all test scenarios and historical results.

The existing clean committed implementation at `5dc0dce73857c0693131b203ef1342787f317f09` is the starting point. Verify the full regression count against its 345-test baseline, all three offline previews, the legacy decision-matrix preview, and entrypoint failure/recovery scenarios affected by moves. Ensure architecture tests inspect the relocated packages and test discovery does not omit or duplicate scenarios. No live measurement is authorized. Obtain independent review of the exact implementation tree and correct material findings.

The user also requests the finished changes on `main`. The original `main` advanced to `ed4e081d0b2e5a6f1d16b94f7081d6e8a0ca263c` after the original base; preserve its two installer/documentation commits. Assess integration against the current `main` without rewriting or discarding its history, verify the integrated result and report any conflicts or verification gaps before completing delivery.
