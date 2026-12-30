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

For task variants the preview shows the frozen v1 Git revision and committed model configuration. It reads the inline task rules from that same revision. Standalone variants use the evaluator checkout. Each task attempt rechecks its pin before dispatch. The [task guidance](project-guidance.md) for the proposed paths becomes known during planning. The adapter compares its digest and the reviewed plan reference at approval, execution and report collection. A mismatch prevents candidate handoff.

Copy the file outside the checkout to edit it. Keep just the named variants you need. Use `factor: "parallelism"` with only task entries to compare one to four parallel workers. To compare `model`, `effort` or `service_tier`, use that field name as the factor, keep the same adapter and parallelism and add a distinct `value` to each variant. All roles request the resulting settings. Workflow bundles support descriptive comparisons only.

### Run and replay an offline experiment

The [December Wallet](../tests/evals/wallet-workflows-2026-12-29.md) and [Orders](../tests/evals/orders-workflows-2026-12-29.md) comparisons used different evidence and grading scales. This experiment uses Wallet's existing categorical rubric. It starts a separate private series and never publishes, updates historical grades or changes the HEAD-based `delivery` command.

Use the [local image and verified JARs](#preview-and-qualify-the-grader). The matched task variants depend on the five-role v1 protocol, private client shim and fixed Wallet checks. Build the [pinned source revision](../tests/evals_runner/src/infrastructure/experiment_task_runtime.py) with Node 26.15.1 on PATH. From the evaluator checkout, create a separate private worktree and keep its build under exclusive control.

```sh
wallet_root=$(mktemp -d)
git worktree add --detach "$wallet_root/v1" a781e5cc3975069743be91155b3d173c72fa4e6d
export AI_CONFIG_WALLET_V1_ROOT="$(cd "$wallet_root/v1" && pwd -P)"
npm --offline --prefix "$AI_CONFIG_WALLET_V1_ROOT/ai-runner" ci --no-audit --no-fund
npm --offline --prefix "$AI_CONFIG_WALLET_V1_ROOT/ai-runner" run build
```

Preview reports the required revision and build digest in `task_runtime`. A null launcher permits preview. A task-containing run requires the pinned build before dispatching its first attempt. The evaluator verifies the launcher, package metadata, Node pin, model settings and compiled files against the frozen digest. It separately fingerprints installed production packages and compares their versions against the pinned lockfile. A changed installation requires fresh inspection. Standalone-only experiments and report collection need no v1 build.

The offline protocol supplies synthetic Codex responses to the real task CLI and standalone adapters. No Codex installation or authentication is needed. The task CLI's internal live switches target only the isolated fixture executable in this mode. The offline task fixture returns a one-step plan, so it tests the serial and parallel settings without measuring a concurrency speedup.

```sh
config=tests/evals/experiments/java-wallet.json
private=$(mktemp -d)
uv run tests/evals_runner/evaluate.py experiment preview "$config" > "$private/preview.json"
plan=$(uv run python -c 'import json,sys; print(json.load(open(sys.argv[1]))["plan_sha256"])' "$private/preview.json")
uv run tests/evals_runner/evaluate.py experiment run "$config" "$private/run" --offline --expect "$plan" > "$private/first.json"
uv run tests/evals_runner/evaluate.py experiment collect "$private/run" > "$private/replay.json"
cmp "$private/first.json" "$private/replay.json"
uv run tests/evals_runner/evaluate.py experiment collect "$private/run" --regrade > "$private/regraded.json"
```

Keep the new run directory outside Git and under exclusive owner control. Both operations write `report.json` and `report.md` there. Collection reads the journal, frozen source, commit history, handoff and any assessments. It needs no Git, Docker or model client. Regrading reruns the independent checks in Docker and updates grading times. Use the original grader and image. If a previously complete grade becomes incomplete, the journal retains the old grades and the attempt directory receives `failed-regrade.json`. A checksum detects accidental changes but cannot authenticate the owner. Never share raw worktrees, task databases, answers, reports or logs as public results.

The following controls are optional in a private copy of the JSON. Set `"fixtures": {"r1-1": "no-output", "r1-2": "dirty"}` to stop the first participant and leave the second reference patch uncommitted. Keys identify positions in the expanded matrix. Standalone fixtures also include `reference`, `timeout`, `starter`, `tampered`, `weak-tests`, `known-bad`, `incomplete`, `mismatch` and, for skills, `denied`. Task fixtures use the reference. A timeout actually waits for the configured deadline. To exercise one retry use `"retry": {"limit": 1, "on": ["no-output"]}`. A fixture retry uses a fresh reference control. Each retry retains its original round and attempt ID in `retry_of`. Only explicitly listed `timeout`, `error` or `no-output` stops can trigger new attempts.

The attempt journal is written before launch and after freeze. A hard interruption can leave an interrupted entry with no verified snapshot. Check the original processes and private store before doing any further work. Collection never resumes a participant or reconstructs a missing snapshot from a mutable checkout. An unsettled task writer blocks capture and further dispatch. Use a fresh directory for a separately authorized replacement experiment. Exit code 2 with a report indicates incomplete grading or uncertain execution. Inspect each stop and evidence gap even after exit code 0.

### Review a candidate and read the report

Give an independent assessor the anonymous `candidate/source` and `candidate/commits.txt` under the attempt directory and the frozen rubric in `report.json` under `plan.shared.rubric`. Review the handoff separately against the exact revision and checks. Only edit `assessment.json`. Preserve its target, including the snapshot, revision, run, attempt and evidence hashes. Fill in `reviewer`, attest `independent: true` only for an assessor outside the participant team and its internal review, and give concrete evidence for every `pass` or `fail`. Use `unverified` for missing judgments. Supply an explicit independent `decision` under `criteria`. The six criteria and all automated release gates still apply. The separate `human` entry records a name, status and evidence. Set `approval.human_release` before the run to require human sign-off in addition to independent acceptance. These are local attestations. Neither runner readiness nor an approval of the plan grants release credit.

Run `collect` again to incorporate the decisions. The following **synthetic example** illustrates two rows of the summary for one matched round with the default prices. The first variant retries a no-output attempt and receives a passing independent review on its clean reference. The second delivers the same source with uncommitted changes.

| Variant | Product passes / planned originals | Accepted / rounds | Retries | Session starts | Model responses | Participant API-equivalent USD | USD per acceptance |
| --- | --- | --- | --- | --- | --- | --- | --- |
| plain | 0/1 | 1/1 | 1 | 2 | 2 | 0.000262 | 0.000262 |
| rules | 1/1 | 0/1 | 0 | 1 | 1 | 0.000131 | unavailable |

Rates use planned rounds. Paired differences and median [minimum, maximum] use observed original samples with a count for each metric. The report lists each attempt including retries, then individual suites, release gates, roles and sessions. Timing uses elapsed wall time less known approval wait for active time. Session times can overlap. External grading is separate and identical snapshots reuse one grade per invocation. Cached tokens are part of input, reasoning is part of output. Estimates use the dated standard USD rates per million tokens, with requested settings labeled where observations are missing. Priority service has no standard estimate. Incomplete costs and zero acceptances leave unit cost unavailable. All comparable attempts, including stops and retries, contribute to the numerator. Actual charges and external grading costs remain unknown.

To run the public adapter test with real checks, keep `AI_CONFIG_WALLET_V1_ROOT` and the pinned Node version from the setup above.

```sh
AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner -p test_experiment.py
```

### Authorize a separate live run

**Only after separate authorization for model usage**, use a trusted disposable host with the standalone client at `~/.local/bin/codex`, an existing file-backed ChatGPT login, a trusted checkout, built launcher and qualified Docker environment. Inspect a fresh preview on that host. Supply its exact fingerprint. The following unmeasured command uses the variables above and a new destination. The host flag is the operator's attestation. A Git worktree alone cannot isolate host execution.

```sh
uv run tests/evals_runner/evaluate.py experiment run "$config" "$private/live" --live --isolated-host --expect "$plan"
```

Live mode rejects fixture overrides. Both task configurations share the same named role assignments, selected inline rules and fixed recipe. The pinned v1 task CLI receives a private store, reviewed-scope delegated approval and isolated public and submitted commands. The dispatch receipt covers the original request including the three inline rules. The private task report separately records the scoped guidance delivered to each role. These records cannot prove reading, compliance or effective settings. Standalone sessions receive separate homes and restricted shell permissions. A local helper offers the same two checks without exposing the Docker socket. No setup command is allowed. Only after capture does the external grader see the anonymous source. The [Java isolation limits](#run-one-authorized-trial) apply to all candidates.

The skills variant requires a terminal and a human to verify passing independent review and authorize the displayed plan fingerprint. Refusal stops before the second session. The actor and approval rules differ between workflows, which limits causal interpretation. Use `low`, `medium` or `high` effort, a [known model](../tests/evals_runner/src/domain/pricing.py), and `standard` or `priority` service. The [Codex service option](https://developers.openai.com/codex/config-reference) requests default or fast service respectively. The launcher checks the frozen executable hash and requests these settings on standalone roots and each task role. Standalone children receive assignments through the skill prompt and role configuration. They can diverge from the request. An account or policy may reject the selection. Inspect observed settings and gaps before comparing.

`attempt_seconds` bounds one attempt including approval, and `call_seconds` bounds a standalone session or individual task role or command. Process cleanup and reporting can take additional time. `task_calls` limits runner role starts, including corrections. A non-null `task_token_threshold` stops new runner batches at the configured measured token threshold. A batch can cross it. There is no enforceable per-response, hard token or currency cap. Do not authorize a live run requiring such a guarantee.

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
