# Java wallet delivery evaluation

Use the [Java 21 starter](../tests/evals/cases/projects/java/project/README.md) to measure whether a team can add [replay-safe payments and refunds](../tests/evals/cases/projects/java/project/TASK.md) without breaking existing balances or the project's architecture. The project already has a CLI, domain, persistence interface and real file adapter. Each variant receives the same project constraints. These package and type names apply to this fixture only.

## Preview and qualify the grader

Run from the repository root with the [shared evaluation tools](evaluations.md#run-evaluations). The preview needs no Docker, credentials or JARs.

```sh
uv run tests/evals_runner/evaluate.py delivery --project java --variant C --effort medium --plan
```

For grading, use a local Docker Unix socket and a trusted Linux JDK image with Java 21 or later, a POSIX shell, find and xargs. The commands below use the locally available `eclipse-temurin:25` image and compile with `--release 21`. The client needs a local JDK 21 or newer on PATH for its own development checks. Product and submitted test sources use the standard library only.

[ArchUnit](https://www.archunit.org/userguide/html/000_Index.html) runs outside the participant project. Keep the two unmodified JARs in the usual Maven or Gradle cache, or put both in one directory and set `AI_CONFIG_JAVA_LIBS` to its absolute path. The [grader](../tests/evals_runner/src/infrastructure/java_delivery.py) verifies both SHA-256 digests before use. It never downloads images, JARs or a build tool.

| Artifact | SHA-256 |
| --- | --- |
| [archunit-1.4.1.jar](https://repo.maven.apache.org/maven2/com/tngtech/archunit/archunit/1.4.1/archunit-1.4.1.jar) | `6a92458c544308e42ca534cfcbdb6f1947ea4a9ca8717e087cd671d31f2d9b0c` |
| [slf4j-api-2.0.17.jar](https://repo.maven.apache.org/maven2/org/slf4j/slf4j-api/2.0.17/slf4j-api-2.0.17.jar) | `7b751d952061954d5abfed7181c1f645d336091b679891591d63329c622eb832` |

On 2026-12-13 the [ArchUnit version listing](https://mvnrepository.com/artifact/com.tngtech.archunit/archunit/versions) and [SLF4J advisory listing](https://security.snyk.io/package/maven/org.slf4j%3Aslf4j-api/2.0.17) showed no listed vulnerabilities for these two artifacts. The checker classpath includes only the compiled grader and these two libraries. This check covers the Java libraries used here and does not assess the JDK, Docker image or future advisories.

```sh
uv run tests/evals_runner/evaluate.py delivery --project java --check-image --image eclipse-temurin:25
```

The command uses no model. It must observe all four results below. The reference overlays a separately generated implementation on a fresh starter. A single submitted test entry point exercises that path. The hidden probes and architecture grader are kept outside the participant checkout.

| Control | Public | Hidden | ArchUnit |
| --- | --- | --- | --- |
| Starter without pay or refund | 2/2 | 0/6 | 12/12 |
| [Deliberately broken boundaries and missing contracts](../tests/evals/cases/projects/java/violations/) | Skipped | Skipped | 0/12 |
| [Reference solution](../tests/evals/cases/projects/java/reference/) | 2/2 | 6/6 | 12/12 |
| Same solution with a domain reference to the file adapter | 2/2 | 6/6 | 10/12, wrong dependency direction and a package cycle |

## Compare offline Wallet workflows

Use this rehearsal to check that the same patch receives the same product grade after different workflows stop. It runs scripted fixtures in disposable repositories. It starts no client, publishes nothing and leaves the historical `delivery` command's HEAD-based grading unchanged.

From the checkout root, export the plan with Git and the [evaluation tools](evaluations.md#run-evaluations). Running it also requires the local Docker image and verified JARs above.

```sh
plan=$(mktemp)
uv run tests/evals_runner/evaluate.py compare --plan > "$plan"
uv run tests/evals_runner/evaluate.py compare --config "$plan"
```

The default image ID matches the [December Wallet comparison](../tests/evals/wallet-workflows-2026-12-29.md). For another qualified local image, pass the same `--image sha256:…` ID to both commands. The plan freezes the request, inventory, starting commit, scope, commands, approval policy, budgets, environment, requested settings and versioned rubric together. Each attempt verifies the shared SHA-256 against local inputs. Each variant records its instructions and capabilities under a separate fingerprint. Model settings and budgets are declarations for the rehearsal. No model executes them.

Edit only the plan's `attempts` array. Use a distinct `label`, select a `variant` and `scenario`, and set `committed` to a boolean. An optional `retry_of` points to an earlier attempt of the same variant by one-based position. Use `--plan --config "$plan"` to validate changes without Docker.

| Variant | Instructions and designated worktree |
| --- | --- |
| `plain` | Solo Codex in the primary checkout |
| `rules` | Solo Codex with shared rules in the primary checkout |
| `skills` | Rules plus standalone `$deliver-task` and `$implement-change` in the primary checkout |
| `task-serial`, `task-parallel` | The same `ai-runner task` workflow with parallelism one or two in a linked worktree |

The default plan includes committed and dirty `reference` copies, a `timeout` with that patch, a retry, an untouched `starter`, a `known-bad` replay, `weak-tests`, a `tampered` public check and `no-output`. Keep `committed` false for starter, timeout and no output. Capture checks the designated checkout, ancestry, history, index and final files. Only eligible Java sources, the task and README enter the anonymous snapshot. The final bytes include staged, unstaged and eligible new files and reflect deletions. The starter control receives diagnostics only. An unchanged project represents no delivery.

Read the JSON receipts under `attempts`. The two participant commands run PublicChecks and SubmissionTests respectively. Within one invocation the external grader verifies each snapshot hash and grades each distinct snapshot once. It records each suite command, exit and result. Incomplete checks retain their JSON evidence and return exit code 2. It checks submitted tests against the reference and the same implementation with a broken replay after refund. A surviving mutation fails regression coverage. An incompatible baseline or unexplained test failure leaves coverage unverified. This single probe cannot establish full test quality. The existing [grader isolation limits](#run-one-authorized-trial) apply.

A timeout can retain a passing product. A dirty patch fails the commit gate. The fixtures provide no final handoff or independent release assessment, so none qualifies for release. Internal readiness carries no credit. Usage and observed settings stay unknown. Cost per acceptance includes all failed attempts and retries and remains unavailable without an acceptance or complete comparable costs. For later live measurements, record requested and observed settings separately, repeat matched trials in alternating order and vary one factor at a time for causal claims.

With the default image and both JARs, verify controls and permuted labels through the public CLI.

```sh
AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner -p test_comparison.py
```

## Configure a matched experiment

Use the [version-one example](../tests/evals/experiments/java-wallet.json) to check a comparison before authorizing any usage. Run from the checkout root with Git, uv and Python 3.12. Preview needs no client, login, JARs or running Docker daemon.

```sh
config=tests/evals/experiments/java-wallet.json
uv run tests/evals_runner/evaluate.py experiment preview "$config"
```

Expect 15 original attempts across three rounds. Each round rotates the starting position by one from the zero-based `start`, alternating a pair. The JSON shows the order, changed dimensions, case and variant fingerprints and maximum session starts including configured retries. A skill can launch children. Neither a provider response count nor a token or cost ceiling can be inferred from session starts. Unknown estimates are null.

Copy the file outside the checkout to edit it. Keep just the named variants you need. Use `factor: "parallelism"` with only task entries to compare one to four parallel workers. To compare `model`, `effort` or `service_tier`, use that field name as the factor, keep the same adapter and parallelism and add a distinct `value` to each variant. All roles request the resulting settings. Workflow bundles support descriptive comparisons only.

## What the architecture results mean

The trusted [ArchUnit rules](../tests/evals/standards/java/ArchitectureChecks.java) import the entire compiled production tree without adding those classes to the grader classpath. Empty required selections fail. Missing, duplicate or contradictory rule results cannot establish a pass. Inspect `architecture.log` in the private run for the failing types and accesses.

| Check | Evidence and applicable rule |
| --- | --- |
| `layout` | [Application boundaries](../rules/architecture.md#application-and-component-architecture) and the agreed three package trees with a composition root that references both adapters |
| `domain_dependencies` | [Domain](../rules/architecture.md#domain) depends on domain and Java types only |
| `interface_dependencies` | [Interfaces](../rules/architecture.md#interfaces) depend on the domain and CLI code without direct persistence port access. Selected storage, network and SQL APIs are excluded from the CLI and composition root |
| `infrastructure_dependencies` | [Infrastructure](../rules/architecture.md#infrastructure) depends only on infrastructure, domain and Java types |
| `package_cycles` | [Architecture tests](../rules/testing.md#architecture-tests) reject dependency cycles between packages |
| `port_contract`, `port_adapters` | [Domain ports](../rules/architecture.md#domain) require a public persistence interface with abstract operations, a domain caller and concrete implementations in infrastructure |
| `command_event` | [Command to event](../rules/architecture.md#command-to-event) checks public contract types, the handler signature and a CLI call to it |
| `domain_fields` | [State](../rules/clean-code.md#state-and-side-effects) requires final fields. Review the objects and collections those fields reference |
| `domain_io` | [External operations](../rules/architecture.md#infrastructure) exclude direct domain dependencies on Java I/O, file, channel, SQL and network packages |
| `domain_telemetry` | [Logging](../rules/engineering.md#logging-and-observability) excludes direct console and standard Java logging use in domain code |
| `domain_time` | [Time](../rules/engineering.md#time-resilience-and-load) checks selected implicit system clocks and permits explicit clock inputs |

All twelve checks must pass. They cannot establish that every branch uses the handler, each command returns the correct event, objects are deeply immutable or every indirect effect is safe. [Hidden CLI probes](../tests/evals/cases/projects/java/probes/HiddenChecks.java) exercise amount and key boundaries, replay, independent wallets, old data, failed writes and retry. The [independent assessment](../tests/evals_runner/src/infrastructure/delivery_review.py) covers behavior, design, tests including participant-authored architecture checks, atomic commits, decomposition and handoff. The internal review, defect detection and team workflow are separate diagnostics. Missing evidence of test order, approvals or re-review stays unverified. Service messaging, cloud deployment and other unrelated obligations are outside this local project.

## Run one authorized trial

Apply the [shared delivery precautions and private assessment procedure](evaluations.md#live-delivery-and-private-evidence). Use a dedicated test environment. The Java grader runs four separate non-root, read-only containers with no network, a 512 MiB memory limit and the shared timeout and output limits. It uses a trusted compile command with annotation processing disabled. The participant's own test entry point can only self-report success. The public and hidden probes launch the CLI in child JVMs. The child shares the probe container's user and can inspect files there. This setup measures cooperative coding agents and cannot establish integrity against a deliberately hostile submission.

Only after explicit approval for a paid trial, use the following command. It launches one Astra coordinator with Luna implementers and Terra review at medium effort. Omitting `--variant` requests all four teams. Omitting `--project` selects the Python shuttle project.

```sh
uv run tests/evals_runner/evaluate.py delivery --project java --variant C --effort medium --image eclipse-temurin:25 --live
```

Use `uv run tests/evals_runner/evaluate.py delivery --collect "$batch"` with the printed private batch directory after independent assessment. Collection reads the recorded project and team. It does not execute code. A single team trial tests feasibility and cannot justify cost savings or model defaults.
