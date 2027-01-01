# Java wallet delivery evaluation

Use the [Java 21 starter](../tests/evals/cases/projects/java/project/README.md) to measure whether a team can add [replay-safe payments and refunds](../tests/evals/cases/projects/java/project/TASK.md) without breaking existing balances or the project's architecture. The project already has a CLI, domain, persistence interface and real file adapter. Each variant receives the same project constraints. These package and type names apply to this fixture only.

## Preview and qualify the grader

From the checkout root with the [shared evaluation tools](evaluations.md#run-evaluations), preview the [Wallet definition](../tests/evals/experiments/wallet/experiment.json). Preview needs no Docker, credentials, JARs or built launcher.

```sh
definition=tests/evals/experiments/wallet/experiment.json
uv run tests/evals_runner/evaluate.py preview "$definition"
```

For grading, use a local Docker Unix socket and the pinned Temurin JDK 25 image in the Wallet definition. The grader compiles with `--release 21`. The image provides a POSIX shell, `find` and `xargs`. Product and submitted test sources use the Java standard library.

[ArchUnit](https://www.archunit.org/userguide/html/000_Index.html) runs outside the participant project. Keep the two unmodified JARs in the usual Maven or Gradle cache, or put both in one directory and set `AI_CONFIG_JAVA_LIBS` to its absolute path. The [grader](../tests/evals_runner/src/infrastructure/java_delivery.py) verifies both SHA-256 digests before use. It never downloads images, JARs or a build tool.

| Artifact | SHA-256 |
| --- | --- |
| [archunit-1.4.1.jar](https://repo.maven.apache.org/maven2/com/tngtech/archunit/archunit/1.4.1/archunit-1.4.1.jar) | `6a92458c544308e42ca534cfcbdb6f1947ea4a9ca8717e087cd671d31f2d9b0c` |
| [slf4j-api-2.0.17.jar](https://repo.maven.apache.org/maven2/org/slf4j/slf4j-api/2.0.17/slf4j-api-2.0.17.jar) | `7b751d952061954d5abfed7181c1f645d336091b679891591d63329c622eb832` |

On 2026-12-13 the [ArchUnit version listing](https://mvnrepository.com/artifact/com.tngtech.archunit/archunit/versions) and [SLF4J advisory listing](https://security.snyk.io/package/maven/org.slf4j%3Aslf4j-api/2.0.17) showed no listed vulnerabilities for these two artifacts. The checker classpath includes only the compiled grader and these two libraries. This check covers the Java libraries used here and does not assess the JDK, Docker image or future advisories.

```sh
AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner -p test_wallet_controls.py
```

The controls use no model. They exercise the five outcomes below. The reference overlays a separately generated implementation on a fresh starter. A single submitted test entry point exercises that path. The hidden probes and architecture grader are kept outside the participant checkout.

| Control | Public | Hidden | ArchUnit |
| --- | --- | --- | --- |
| Starter without pay or refund | 2/2 | 0/9 | 14/14 |
| [Deliberately broken boundaries and missing contracts](../tests/evals/cases/projects/java/violations/) | Skipped | Skipped | 0/14 |
| [Reference solution](../tests/evals/cases/projects/java/reference/) | 2/2 | 9/9 | 14/14 |
| Same solution without the refund credit invariant | Skipped | 8/9, impossible refund fails | Skipped |
| Same solution with a domain reference to the file adapter | 2/2 | 9/9 | 12/14, wrong dependency direction and a package cycle |

### Grader isolation

Use a dedicated test environment. The Java grader runs the checks in separate non-root, read-only containers with no network, a 512 MiB memory limit and bounded time and output. It disables compiler annotation processing. The public and hidden probes launch the CLI in child JVMs. The probe and child share a container user, so the child can inspect files in that container. These controls measure cooperative coding agents. They do not establish grader integrity against hostile submissions. Keep trusted material outside the participant checkout.

## Repeat the seven Wallet configurations

One preview supplies the plan and fingerprint for both blocks and for the combined run. The workflow block compares five Terra variants. The model block compares Sol and Astra through the same two-detail-planner workflow. All seven use low effort and the unforced default service tier.

| Variant | Workflow |
| --- | --- |
| `plain` | Solo Codex in the primary checkout |
| `rules` | Solo Codex with shared rules in the primary checkout |
| `skills` | Standalone planning, independent plan review and fresh implementation with shared rules and skills |
| `serial`, `parallel` | AI Runner in a linked worktree with one or two concurrent detail planners |
| `sol`, `astra` | The two-detail-planner workflow with the named model |

Expect one original per variant and no retries. An explicit `execution.rounds` of 2 in a private copy gives ten workflow originals and four model originals. Each block rotates its starting variant independently by round. Check the planned order, shared inputs, prices, limits and fingerprints before selecting the run. Use `--block workflows` or `--block models` on both preview and run to operate one block. Use the fingerprint from the matching preview. The [operator skill](../skills/wallet-experiment/SKILL.md) runs each live block in a separate interactive terminal.

## Configure a matched experiment

Keep the published definition and results together. Copy the definition to a private directory for changes. For a private Wallet comparison, give the copy its own experiment name and select the summary layout before changing the comparison design. See [evaluation authoring and operation](evaluations.md#run-evaluations).

Each task variant uses the current AI Runner launcher. Preview records the exact source revision and committed launcher settings. With a build available, it also records the nine requested role settings, resolved recipe and execution policy. The Wallet edit policy allows `README.md` and eligible Java files under `src/main/java` and `src/test/java`. `TASK.md` and `PublicChecks.java` remain read-only. The runner and evaluator verify proposed file scope before approval. The supplied public and submitted commands are the complete participant CI.

The native recipe supports one to four parallel detail planners. Its default `detailed` planning mode uses separate detail sessions for a multi-step plan. The `single` mode asks the planner for a complete draft and goes directly to independent review after preflight. Implementation and code review proceed step by step in both modes. Model, effort, service tier, planning mode and parallelism can be selected as comparison factors where supported. Task variants require `service_tier: "default"`. Standalone variants can also select `standard` or `priority`. The shipped workflow comparison varies several characteristics and supports descriptive comparisons.

The shipped task variants allow 20 role starts per attempt. For a two-step delivery, this covers two rounds of four planning calls, two writers and two reviewers, plus two corrections with fresh reviews per step. Clarifications and longer plans consume the same budget. An attempt's wall-clock limit includes clarification and approval. The call limit bounds one standalone session or one task role or command. A configured task token threshold can stop a new batch after usage has been measured, so a batch can cross it. Changes to the instructions, budget, checker or grader affect comparability with the saved series.

### Answer planning questions during an attempt

The Wallet definition sets `execution.operator` to `{"responder":"wallet-operator","max_revisions":2}`. Skills and task planning can ask eligible business questions. The solo plain and rules sessions have no dialogue. Without an operator policy, a planning question stops as `needs_decision`. The operator flag identifies the responder controlling the interactive terminal. The [operator skill](../skills/wallet-experiment/SKILL.md#run-and-answer) covers the exact reply and source format.

Answer only when the complete question set concerns requirements within the frozen task. An admitted answer remains bound to its matching attempt and plan reference. Identical ordered questions can reuse the same sourced answer in the same task and block run. Apply the same decision to equivalent questions across both blocks. Revisions require fresh independent review and approval. The original deadline and task call budget still apply. The private attempt ledger `decisions.json` preserves the questions, answers, references and sources. Public reports omit dialogue text.

Skills plan approval is controlled by `execution.approval.skills_plan`. The shipped `delegated` policy approves only the exact independently reviewed plan. Under `human`, the operator enters the displayed `reviewed <fingerprint>` challenge after reviewing the plan and findings. An absent, late or mismatched approval stops the attempt. Release uses a separate assessment.

### Run and replay an offline experiment

Use the [independently qualified JDK image and verified JARs](#preview-and-qualify-the-grader) for standalone checks and external grading. For task variants, build the launcher in the evaluator checkout with the Node version from [ai-runner/.nvmrc](../ai-runner/.nvmrc) on PATH. With the npm packages already cached, run:

```sh
npm --prefix ai-runner ci --offline --no-audit
npm --prefix ai-runner run build
```

A null launcher in `task_runtime` allows preview. Before running any task-containing experiment, use a preview with a resolved launcher. The evaluator compares the compiled files with a fresh compilation from clean runner inputs and fingerprints Node and the installed production dependencies. If source, build or dependency inputs change, build again and inspect a fresh preview. Standalone-only experiments and report collection can run without the launcher.

Before the first attempt of a batch with task variants, `run` checks a disposable linked Git worktree beside the destination. This applies offline and live, even when a standalone participant goes first. If Git creates Wallet starter files with mode `0600` instead of `0644`, the permission check stops the batch before creating the run directory. Use `umask 022` in a subshell for that run and keep the experiment directory owner-only (`0700`).

Task variants also require the local Java and Node checker in `environment.task_image`. The [Dockerfile](../tests/evals/experiments/Wallet-checker.Dockerfile) lists its two pinned Linux arm64 base images. Confirm both exact IDs are already available on the selected local daemon before building. Run these commands from the repository root:

```sh
docker image inspect sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a >/dev/null &&
docker image inspect sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77 >/dev/null &&
COPYFILE_DISABLE=1 tar --no-xattrs -cf - \
  tests/evals/experiments/Wallet-checker.Dockerfile \
  tests/evals/experiments/wallet-check.sh \
  tests/evals/standards/java/WalletReplay.java \
  tests/evals/standards/java/replay-observer \
  tests/evals/cases/projects/java/project/src/test/java/PublicChecks.java |
  DOCKER_BUILDKIT=0 docker build --force-rm --network=none --pull=false \
    --file tests/evals/experiments/Wallet-checker.Dockerfile \
    --tag ai-config-wallet-checker:task-v3-arm64 -
task_image=$(docker image inspect --format '{{.Id}}' ai-config-wallet-checker:task-v3-arm64)
AI_WALLET_TASK_CHECK_IMAGE="$task_image" uv run python -m unittest discover -s tests/evals_runner -p test_wallet_runner_checks.py
```

The example pins the locally qualified checker ID. A fresh build can have a different ID. After qualification, enter its exact ID as `tasks[0].environment.task_image` in your private definition. Keep `tasks[0].environment.image` set to the external grading image on the selected Docker context. The evaluator preflights the task image on the socket the task CLI uses, either `/var/run/docker.sock` or the local account's `~/.docker/run/docker.sock`. The task CLI runs the approved public and submitted commands and independent observations in separate offline containers. The external grader still checks behavior, architecture and submitted regression coverage from the frozen source.

The [Wallet recipe](../tests/evals_runner/src/infrastructure/wallet_runner_checks.py) declares the candidate sources needed by both checks. The public probe reads the starter's `src/test/java/PublicChecks.java`. The [submitted command](../tests/evals/experiments/wallet-check.sh) requires `src/test/java/SubmissionTests.java` after every edit, so the first step must include it. Inspect a fresh preview after updating the image or recipe.

The offline path uses synthetic responses and a reference patch in fresh credential-free homes. It checks the operating protocol, capture and grading. To exercise a specific stop in a private copy, set a fixture in the selected executor's `fixtures` object using a matrix ID such as `r1-1`. Standalone examples include `no-output`, `dirty`, `timeout`, `tampered`, `access-reported` and `read-denied`. The task fixture `multi-step` exercises detail planning. The `question` fixture can rehearse operator dialogue. The shipped definition supplies no fixture overrides. Live execution rejects them.

After the launcher and both images are ready, preview the definition and run both blocks in a fresh private destination. The example uses the qualified image IDs in the shipped definition. Use the path to your private definition if you qualified other image IDs.

```sh
definition=tests/evals/experiments/wallet/experiment.json
private=$(mktemp -d "$HOME/.wallet.XXXXXXXX")
uv run tests/evals_runner/evaluate.py preview "$definition" > "$private/preview.json"
plan=$(uv run python -c 'import json,sys; print(json.load(open(sys.argv[1]))["plan_sha256"])' "$private/preview.json")
(umask 022; uv run tests/evals_runner/evaluate.py run "$definition" "$private/run" --offline --expect "$plan") > "$private/first.json"
uv run tests/evals_runner/evaluate.py collect "$private/run" > "$private/replay.json"
cmp "$private/first.json" "$private/replay.json"
uv run tests/evals_runner/evaluate.py collect "$private/run" --regrade > "$private/regraded.json"
```

The grouped run keeps workflows under `1/` and models under `2/`. The root and each block hold private journals and evidence. Run and collect write `report.json` and `report.md` to the selected run directory. Plain collection needs no Git, Docker or model client. It validates captured evidence and reads any independent assessment in the attempt directory. Regrade uses the original grader and image to repeat deterministic grading. If a previously complete grade becomes incomplete, the journal retains the old grade and records `failed-regrade.json` in the attempt directory. Keep historical checkpoints with the original checkout.

A verified access error requires a failed root-shell command and an OS permission diagnostic for the same absolute supplied file. Without both, `WALLET_ACCESS_BLOCKED` is a reported access concern. The harness keeps the client result separately in `workflow.client_stop`. Failures before approval leave the attempt stopped.

The attempt journal records each start before launch. A hard interruption can leave an interrupted entry with unknown usage or no verified snapshot. Check the original processes and private store before inspecting any mutable worktree. Collection never relaunches a participant. Exit code 2 with a report indicates incomplete grading, uncertain execution or a pending block. Inspect individual stops and evidence gaps after collection.

### Review a candidate and read the report

Give a fresh independent assessor the unlabeled `candidate/source`, `candidate/commits.txt` and frozen Wallet rubric from the attempt's block plan at `shared.rubric`. Withhold the arm, model, prior results, time and price during product inspection. Record partial blinding if commit authorship or other metadata reveals the workflow. Review the handoff separately against the exact revision and checks.

Fill in only the attempt's `assessment.json`. Keep the entire `target`, including the snapshot, revision, run, attempt and evidence hashes. Name the reviewer and attest `independent: true` only for a reviewer outside the participant and its internal review. Give evidence for each `pass` or `fail`. Use `unverified` for unavailable judgments and record the independent release decision under `criteria.decision`. For a model assessment, set `judge` to an object containing `model`, `prompt`, `version` and available `settings`. Leave `judge: null` for a human assessment. The optional `human` entry records a name, status and evidence for a separate sign-off when `execution.approval.human_release` requires it. The shipped Wallet definition requires independent release assessment and does not require that separate sign-off.

Run `collect` again after assessment. The collector preserves each submitted independent form as `assessment-<digest>.json` in the private attempt directory. The report distinguishes the nine behavior outcomes, product checks and release gates. Use the phase and usage tables to compare calls, active time and estimated API-equivalent cost. Cached tokens are part of input and reasoning tokens are part of output. Estimates label requested settings when observations are missing. Priority service has no standard estimate. Incomplete costs retain known subtotals. Attempts and retries all contribute incurred costs, and cost per acceptance requires complete comparable costs and an acceptance.

Follow the [reviewed publication procedure](evaluations.md#publish-the-wallet-report) after collecting both live blocks and any linked continuation. Use the grouped run directory or supply separate workflow and model directories with `draft --models`. A Wallet draft requires the UTC measurement date. Only an explicitly reviewed draft may be installed under the [Wallet report owner](../tests/evals/experiments/wallet/).

To exercise the public CLI with real local checks, use the built launcher and both qualified images. Set `DOCKER_HOST` to the local Unix socket when the test clients cannot discover the selected Docker context from their isolated homes.

```sh
AI_WALLET_TASK_CHECK_IMAGE="$task_image" AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner -p test_experiment.py
```

### Authorize a separate live run

Only with explicit authorization for model use, verify the trusted checkout and prepare a disposable host with a file-backed ChatGPT login, a built launcher and the qualified local Docker environment. Install standalone Codex at `~/.local/bin/codex`. On macOS, install Command Line Tools so the restricted shell can use Git at `/Library/Developer/CommandLineTools/usr/bin/git`. Use the [separate PTY procedure](../skills/wallet-experiment/SKILL.md#run-and-answer), including `--isolated-host`, `--operator wallet-operator` and a fresh `--expect` fingerprint for each block.

Use fresh owner-only destinations outside Git and outside `/tmp` or its aliases for standalone variants. A Git worktree alone cannot isolate host execution. Standalone sessions have separate homes and restricted shells. Read-only planning can inspect the primary checkout. Standalone implementation can stage and commit to the exercise's local `main` branch without editing Git configuration or hooks. The native task launcher owns its commits, and the scoped public and submitted check helper does not expose the Docker socket to participants.

Before starting a standalone live variant, the evaluator runs a credential-free `codex sandbox` probe in a disposable checkout under the chosen destination. It verifies HEAD and reads the exact starter and guidance files. A failed probe stops dispatch. The private `codex-preflight.json` records the profiles that passed. Readability alone does not establish that the participant read a file. On a qualified macOS host, verify the generated read and write policies, the denied read, Git commits and both check commands without starting a model.

```sh
AI_WALLET_MACOS=1 uv run python -m unittest discover -s tests/evals_runner -p test_wallet_git.py -v
```

In a stopped live workflow block, `preview DEFINITION --block workflows --remaining-from ORIGINAL` can inspect the never-dispatched suffix of the unchanged definition. The matching run uses the same flags and a new private destination with an authorized continuation fingerprint. The journal reserves each remaining original before launch. A prior reservation or uncertain attempt must be reconciled before further work. Keep the original and the continuation for collection and drafting.

## Grade submitted replay coverage

The matched experiment uses rubric `wallet-offline-v2`. Keep historical grades with their original rubric and checkout. Use the original revision for their collection. A new measurement needs fresh previews and independent decisions.

The [grader](../tests/evals_runner/src/infrastructure/wallet_grader.py) first requires a successful regular run on the submitted code. Two isolated controls then compile that same submission. Both keep the original classes under `-Dproduct` so architecture tests can inspect the production entry point.

Launch the CLI through `java` on `PATH` with the supplied product directory as its classpath, as [PublicChecks](../tests/evals/cases/projects/java/project/src/test/java/PublicChecks.java) does. During each control a [launcher](../tests/evals/standards/java/java) routes child Java commands through the [replay supervisor](../tests/evals/standards/java/ReplayChecks.java). It observes `desk.Main` on that classpath and forwards the original arguments. An absolute Java executable path bypasses observation. The baseline relays the result. The mutant changes only an exit-0 payment response of `refunded` to `paid` with empty stderr.

The baseline must pass. The grader needs evidence that the submitted test exercised a refunded payment replay and failed after the response changed. A witnessed CLI run without the required replay or a surviving mutation fails coverage. If no CLI invocation is visible through `-Dproduct`, the grader records unverified coverage. A failed initial suite, unavailable wrapper evidence or an invalid control receipt leaves coverage unverified. The shell reports invocation and mutation counts separately from submitted output. This proves sensitivity to one changed CLI response under cooperative execution. Tests and witnesses still share a container user. No test can establish full coverage from a single mutation.

The common participant request includes this launch convention. The reference pays for another purchase after the refund, then retries the original payment with too little credit for a new purchase. It checks the response and unchanged wallet bytes. If the baseline observes zero CLI calls, the report shows zero and omits the unattempted mutation.

The submitted command prints `Refunded CLI replay observed.` or `Refunded CLI replay not observed.` after a successful run. Both the task checker and the standalone command use the [same observer](../tests/evals/standards/java/replay-observer/ObserveReplay.java). Check the diagnostic before final review. If the replay is missing, verify the launcher, classpath and assertion. Early domain-only steps may proceed. The observation leaves the response and command digest intact. Only the external mutation control tests whether a wrong response breaks the suite.

## Verify submitted write-failure coverage

The [reference suite](../tests/evals/cases/projects/java/reference/src/test/java/SubmissionTests.java) removes write permission from the private directory of an existing wallet with a paid purchase. It checks the storage error, unchanged bytes and directory contents, restores permissions in a finally block and checks both old and new payments after retry and replay. A missing parent tests creation only.

After a passing submission, the grader runs one extra isolated control through the same CLI launch convention. The [write observer](../tests/evals/standards/java/WriteFailureChecks.java) independently confirms that creating a file beside a regular wallet is denied. It expects exit 2, empty stdout, exactly `storage-error` on stderr and unchanged wallet bytes. With permissions restored, the identical payment or refund must succeed and change those bytes. The next matching replay must leave them unchanged. Each observed call must preserve adjacent filenames.

Read `product.regression.write_failure` or the write coverage table in the experiment report. Counts show observed CLI calls, denials, retries and replays. A skipped test, unenforced denial, incomplete sequence or unusable receipt leaves this diagnostic unverified. It has no effect on the product score or release decision. Hidden business scenarios still grade failed updates independently.

This observation assumes cooperative tests in a private directory under `/tmp`. The observer and tests share a container user. Submitted stdout cannot supply the receipt, but the witness files have no protection against deliberate tampering by that user. The observer inspects at most 512 CLI calls, 128 directory entries per snapshot and wallets up to 1 MiB. It establishes the filesystem conditions and CLI outcomes. It cannot identify the exact failing system call or establish that a test asserted every observed outcome.

## What the architecture results mean

The matched Wallet request includes the frozen starter task and [shared planning context](../tests/evals_runner/src/infrastructure/experiment_plan.py). All participants must supply executable architecture tests. Check dependencies between full package names. For example, a cycle between two CLI subpackages violates this rule even when the layer graph has no cycles.

The [reference suite](../tests/evals/cases/projects/java/reference/src/test/java/SubmissionTests.java) inspects production classes with the JDK dependency tool. Its [qualification tests](../tests/evals_runner/tests/integration/test_wallet_boundaries.py) rebuild a clean baseline and separate source changes for wrong placement, domain dependencies on storage or I/O, direct CLI port access and a package cycle. Each change must trigger the matching assertion. A one-way dependency between the CLI packages must still pass. These controls qualify the reference suite. They do not automatically score a participant’s tests. For an independent assessment, rebuild the changed sources so both source and bytecode checks can see the change.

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
| `handler_route` | The composition root reaches a handler call through CLI types. Neither the root nor a storage adapter may call the handler directly. |
| `storage_route` | A path through domain types connects the service to a port operation. The root and CLI cannot call storage operations on the port or a concrete implementation. |
| `domain_fields` | [State](../rules/clean-code.md#state-and-side-effects) requires final fields. Review the objects and collections those fields reference |
| `domain_io` | [External operations](../rules/architecture.md#infrastructure) exclude direct domain dependencies on Java I/O, file, channel, SQL and network packages |
| `domain_telemetry` | [Logging](../rules/engineering.md#logging-and-observability) excludes direct console and standard Java logging use in domain code |
| `domain_time` | [Time](../rules/engineering.md#time-resilience-and-load) checks selected implicit system clocks and permits explicit clock inputs |

All fourteen checks must pass. Routes follow compiled class dependencies, including helpers and subpackages. They reject disconnected examples. Static paths cannot establish that every branch uses the handler, each command returns the correct event, objects are deeply immutable or every indirect effect is safe. [Hidden CLI probes](../tests/evals/cases/projects/java/probes/HiddenChecks.java) exercise amount and key boundaries, replay, independent wallets, old data, failed writes and retry. The [independent assessment](#review-a-candidate-and-read-the-report) covers behavior, design, tests including participant-authored architecture checks, atomic commits, decomposition and handoff. The internal review, defect detection and team workflow are separate diagnostics. Missing evidence of test order, approvals or re-review stays unverified. Service messaging, cloud deployment and other unrelated obligations are outside this local project.

## What the business results mean

The shared request gives a public example for maintained tests. A balance of 40 cents cannot explain a refunded payment of 45 cents if no payments remain outstanding. With five cents still paid, opening credit was 45 cents and that refund is possible. Spending and refunding the same credit again is valid. The [reference suite](../tests/evals/cases/projects/java/reference/src/test/java/SubmissionTests.java) checks all three outcomes and verifies that a corrupt file is unchanged. The domain validates the reconstructed credit and the file adapter translates a rejected history into a storage failure.

The nine named [hidden scenarios](../tests/evals/cases/projects/java/probes/HiddenChecks.java) include separate payment and refund update failures, safe retry, a file containing only U+0085, and an impossible history. A refund leaves its key reserved. Original credit equals current balance plus the amounts still paid. No recorded refund can exceed this credit. With no outstanding charges the grader tests one refunded cent against zero balance and a 700-cent refund against 699.

The corruption test writes valid histories through the CLI with opening credits 735 and 736. It requires a unique decimal field and identical surrounding bytes. A third valid edit to 737 must change the displayed balance and preserve the refunded key and bytes. Only then does it lower the credit and require exit 2, empty stdout, exactly `storage-error` on stderr and unchanged bytes. Ambiguous, opaque or protected encodings can leave this check unverified. A deleted payment row is a separate damage experiment outside the current acceptance criteria.
