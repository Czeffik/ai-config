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

The command uses no model. It must observe all five results below. The reference overlays a separately generated implementation on a fresh starter. A single submitted test entry point exercises that path. The hidden probes and architecture grader are kept outside the participant checkout.

| Control | Public | Hidden | ArchUnit |
| --- | --- | --- | --- |
| Starter without pay or refund | 2/2 | 0/9 | 14/14 |
| [Deliberately broken boundaries and missing contracts](../tests/evals/cases/projects/java/violations/) | Skipped | Skipped | 0/14 |
| [Reference solution](../tests/evals/cases/projects/java/reference/) | 2/2 | 9/9 | 14/14 |
| Same solution without the refund credit invariant | Skipped | 8/9, impossible refund fails | Skipped |
| Same solution with a domain reference to the file adapter | 2/2 | 9/9 | 12/14, wrong dependency direction and a package cycle |

## Compare offline Wallet workflows

Use this rehearsal to check that the same patch receives the same product grade after different workflows stop. It runs scripted fixtures in disposable repositories. It starts no client and publishes nothing. The separate `delivery` command still selects the committed HEAD.

From the checkout root, export the plan with Git and the [evaluation tools](evaluations.md#run-evaluations). Running it also requires the local Docker image and verified JARs above.

```sh
plan=$(mktemp)
uv run tests/evals_runner/evaluate.py compare --plan > "$plan"
uv run tests/evals_runner/evaluate.py compare --config "$plan"
```

The default image ID matches the [December Wallet comparison](https://github.com/Czeffik/ai-config/blob/be08c68e030ac3c3872243703492278f58da04bc/tests/evals/wallet-workflows-2026-12-29.md). For another qualified local image, pass the same `--image sha256:…` ID to both commands. The plan freezes the request, inventory, starting commit, scope, commands, approval policy, budgets, environment, requested settings and versioned rubric together. Each attempt verifies the shared SHA-256 against local inputs. Each variant records its instructions and capabilities under a separate fingerprint. Model settings and budgets are declarations for the rehearsal. No model executes them.

Edit only the plan's `attempts` array. Use a distinct `label`, select a `variant` and `scenario`, and set `committed` to a boolean. An optional `retry_of` points to an earlier attempt of the same variant by one-based position. Use `--plan --config "$plan"` to validate changes without Docker.

| Variant | Instructions and designated worktree |
| --- | --- |
| `plain` | Solo Codex in the primary checkout |
| `rules` | Solo Codex with shared rules in the primary checkout |
| `skills` | Rules plus standalone `$deliver-task` and `$implement-change` in the primary checkout |
| `task-serial`, `task-parallel` | The same `ai-runner task` workflow with parallelism one or two in a linked worktree |

The default plan includes committed and dirty `reference` copies, a `timeout` with that patch, a retry, an untouched `starter`, a `known-bad` replay, `weak-tests`, a `tampered` public check and `no-output`. Keep `committed` false for starter, timeout and no output. Capture checks the designated checkout, ancestry, history, index and final files. Only eligible Java sources, the task and README enter the anonymous snapshot. The final bytes include staged, unstaged and eligible new files and reflect deletions. The starter control receives diagnostics only. An unchanged project represents no delivery.

Read the JSON receipts under `attempts`. The two participant commands run PublicChecks and SubmissionTests respectively. Within one invocation the external grader verifies each snapshot hash and grades each distinct snapshot once. It records each suite command, exit and result. Incomplete checks retain their JSON evidence and return exit code 2. The default rehearsal includes a broken product whose own submitted suite already fails. Its regression coverage stays unverified and the rehearsal returns 2 with a report. A successful product needs a separate [replay control](#grade-submitted-replay-coverage). The existing [grader isolation limits](#run-one-authorized-trial) apply.

A timeout can retain a passing product. A dirty patch fails the commit gate. The fixtures provide no final handoff or independent release assessment, so none qualifies for release. Internal readiness carries no credit. Usage and observed settings stay unknown. Cost per acceptance includes all failed attempts and retries and remains unavailable without an acceptance or complete comparable costs. For later live measurements, record requested and observed settings separately, repeat matched trials in alternating order and vary one factor at a time for causal claims.

With the default image and both JARs, verify controls and permuted labels through the public CLI.

```sh
AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner -p test_comparison.py
```

## Grade submitted replay coverage

The matched experiment and comparison use rubric `wallet-offline-v2`. Keep historical grades with their original rubric and checkout. Use the original revision for their collection. A new measurement needs fresh previews and independent decisions.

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

## Repeat the seven Wallet configurations

Explicitly invoke `$wallet-experiment` to prepare, run, independently assess and report both blocks. To preview only, run the preparation command from the checkout root with [the evaluation tools](evaluations.md#run-evaluations). See the [operator skill](../skills/wallet-experiment/SKILL.md).

```sh
wallet_series=$(mktemp -d "$HOME/.wallet.XXXXXXXX")/wallet
uv run tests/evals_runner/evaluate.py experiment prepare "$wallet_series"
```

This creates private configuration and preview files for five Terra workflows and two more model settings with Sol and Astra. It starts no sessions. The default is one original attempt per variant with no retries. Add `--rounds 2` with a fresh directory for two rounds. Check both fingerprints and use separate destinations for each block. The shared starter, task, grader, runtime and price card must agree. [Workflow configuration](../tests/evals/experiments/wallet-workflows.json) and [model configuration](../tests/evals/experiments/wallet-models.json).

The prepared blocks use the named `wallet-operator` for up to two business clarification revisions per attempt and delegated approval after independent skills or task plan review. The harness requires independent release assessment and has no human release sign-off requirement. The other matched experiment examples still measure unaided delivery. Use the skill's interactive PTY procedure after separate live authorization. After collection, [publish the Wallet report](evaluations.md#publish-the-wallet-report).

The task variants allow 20 role starts per attempt. For a two-step delivery, this covers two rounds of four planning calls, two writers and two reviewers, plus two corrections with fresh reviews per step. Clarifications, longer plans and evidence follow-ups consume the same budget. Changes to the budget, instructions or grader start a new measurement series.

## Configure a matched experiment

Use the [current five-variant example](../tests/evals/experiments/java-wallet.json) to check a comparison before authorizing any usage. Run from the checkout root with Git, uv and Python 3.12. Preview needs no client, login, JARs or running Docker daemon.

```sh
config=tests/evals/experiments/java-wallet.json
uv run tests/evals_runner/evaluate.py experiment preview "$config"
```

Expect 15 original attempts across three rounds. Each round rotates the starting position by one from the zero-based `start`, alternating a pair. The JSON shows the order, changed dimensions, case and variant fingerprints and maximum session starts including configured retries. A skill can launch children. Neither a provider response count nor a token or cost ceiling can be inferred from session starts. Unknown estimates are null.

Task variants use the current V2 task CLI from the same checkout. Preview records the exact source revision and committed launcher settings. With a build available, it also records the nine requested role settings, resolved recipe and execution policy. The Wallet recipe uses the starter inventory to select initial planning guidance. Its separate edit policy permits `README.md` and eligible Java files under `src/main/java` and `src/test/java`, excluding hidden paths and the read-only `TASK.md` and `PublicChecks.java`. The runner checks each proposed edit against that policy before detailing. The evaluator checks the reviewed paths again before approval.

Every arm receives the same original task, starter contract and verification instructions. The two supplied checks serve as the complete CI environment and compile for Java 21 with the pinned Temurin JDK 25. The external grader owns independent behavior, architecture and mutation checks. Task planners identify how the first increment that changes a boundary will verify it and who owns any production edits needed for that evidence. Detail planners can refer to the starter contracts before predecessor code or test results exist. The runner resolves [task guidance](project-guidance.md) for the actual plan paths. The adapter verifies its digest, exact plan and passing independent review before approving the full plan reference. Execution and collection compare the same frozen inputs and verify the designated worktree and runner-owned commits. The updated prompts and recipe require a new matched series. Existing measurements retain their original conditions.

Copy the configuration outside the checkout to edit it. Use `factor: "parallelism"` with only task entries to compare one to four parallel detail planners at a fixed planning mode. This applies when a plan has multiple steps to detail. Implementers and their reviews proceed step by step. Use `model`, `effort` or `service_tier` as the factor and set a distinct `value` on each variant to compare that setting. Keep the adapter, planning mode and parallelism fixed. Task variants require `service_tier: "default"`, the unforced native tier. Standalone variants can also request explicit `standard` or `priority`. The five-variant example bundles workflow differences for descriptive comparison.

### Compare planning modes

A task variant can set `planning_mode` to `detailed` or `single`. The default is `detailed`, with separate detail sessions for a multi-step plan. Single mode asks the root planner for a complete draft and goes directly to independent plan review after preflight. It retains delegated approval and the same checks and reviews before commits. Use `factor: "planning_mode"` with two task variants at the same parallelism and settings.

```sh
uv run tests/evals_runner/evaluate.py experiment preview tests/evals/experiments/wallet-planning-mode.json
```

Expect two Terra-low variants, 20 starts per attempt, and `planning_mode` as the only difference. A two-step plan uses six mandatory starts in single mode and eight in detailed mode before revisions or corrections. The preview starts no sessions. To rehearse both modes offline, set both fixtures to `multi-step` in a private copy and use the offline procedure below.

### Answer planning questions during an attempt

The two configurations created by `experiment prepare` already enable the operator policy below. The five-variant and planning-mode examples measure unaided delivery. In an unaided attempt, a planning question stops the attempt as `needs_decision`. To enable assistance in a custom series, add this top-level entry to the private configuration before preview. Keep the same operator policy across matched blocks.

```json
"operator": {"responder": "wallet-operator", "max_revisions": 2}
```

A custom responder name allows 1–48 letters, digits, underscores or hyphens. The limit accepts 1–48 clarifications per attempt. Skills and task planning support dialogue. Plain and rules use one session without dialogue. For custom configurations, `approval.skills_plan` controls plan approval independently of `operator`. The `delegated` policy lets the harness authorize a reviewed plan. The `human` policy requires a person to enter the exact challenge.

For an authorized live run, add `--operator wallet-operator`, matching the preview, and keep a real interactive PTY for each block. This flag attests to the person or agent controlling that terminal. Use printable text up to 4,000 characters for `answer` and 512 for `source`. Invalid, stale or late replies stop the attempt. The [operator skill](../skills/wallet-experiment/SKILL.md#run-and-answer) covers terminal input, eligibility for answers and consistency across attempts.

An admitted answer applies to the same attempt. The experiment reuses it for an identical ordered question list within that run. Use the same source and decision for equivalent wording across runs. Each clarification retains the questions, answer and source together. If the encoded instruction exceeds the native limit of 16,000 characters, the attempt stops without revising. Skills replan in a fresh read-only session. The task adapter verifies the saved questions, then calls [task revise](project-tasks.md) with the current reference and original recipe. Both require fresh independent review and approval of the revised handoff. The original deadline and task call budget still apply. A known exhausted native budget or missing counters for a configured token threshold stops the attempt before asking the operator.

The task adapter accepts questions from the planner or the independent plan reviewer. Before requesting a decision or approving a plan, it verifies the latest planning calls and compares the final answer in the task history with the saved plan or review. Only the questions reach the operator. Required fixes and missing evidence return to the planner or stop the task as `blocked` when automatic revisions run out. Optional advice alone permits approval.

Use the `question` fixture in both arms to rehearse this path offline. With `operator` configured, the fixture supplies the same synthetic answer based on `TASK.md` without terminal input. Inspect the private `decisions.json` in each attempt for the original question, answer, source, reuse, references and decisions. The versioned ledger is saved before revision and checked on collection. Reports omit the dialogue text and show cumulative starts, estimated cost and elapsed time at verified planning checkpoints. The final attempt totals include every revision once. Keep the unaided series separate.

### Run and replay an offline experiment

The [December Wallet](https://github.com/Czeffik/ai-config/blob/be08c68e030ac3c3872243703492278f58da04bc/tests/evals/wallet-workflows-2026-12-29.md) and [Orders](https://github.com/Czeffik/ai-config/blob/be08c68e030ac3c3872243703492278f58da04bc/tests/evals/orders-workflows-2026-12-29.md) comparisons used different evidence and grading scales. This experiment uses `wallet-offline-v2` in a separate private series. Historical grades stay frozen. Current Java `delivery` runs select the committed HEAD and use the updated business probes and architecture rules. The paired replay control applies to Wallet comparison and matched experiment runs.

Use the [independently qualified JDK image and verified JARs](#preview-and-qualify-the-grader) for standalone checks and external grading. For task variants, build the launcher in the evaluator checkout with the Node version from [ai-runner/.nvmrc](../ai-runner/.nvmrc) on PATH. With the npm packages already cached, run:

```sh
npm --prefix ai-runner ci --offline --no-audit
npm --prefix ai-runner run build
```

A null launcher in `task_runtime` allows preview. Before running any task-containing experiment, use a preview with a build. The evaluator compares the compiled files with a fresh compilation from clean runner inputs and fingerprints Node and the installed production dependencies. If source, build or dependency inputs change, build again and inspect a fresh preview. Standalone-only experiments and report collection can run without the launcher.

Before the first attempt of a batch with task variants, `experiment run` checks a disposable linked Git worktree beside the destination. This applies offline and live, even when a standalone participant goes first. If Git creates Wallet starter files with mode `0600` instead of `0644`, the permission check stops the batch before creating the run directory. Use `umask 022` in a subshell for that run and keep the experiment directory owner-only (`0700`).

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

The example pins the locally qualified checker ID. A fresh build can have a different ID. After qualification, enter its exact ID as `environment.task_image` in your private configuration. Keep `environment.image` set to the external grading image on the selected Docker context. The evaluator preflights the task image on the socket the task CLI uses, either `/var/run/docker.sock` or the local account's `~/.docker/run/docker.sock`. The task CLI runs the approved public and submitted commands and independent observations in separate offline containers. The external grader still checks behavior, architecture and submitted regression coverage from the frozen source.

The [Wallet recipe](../tests/evals_runner/src/infrastructure/wallet_runner_checks.py) declares the candidate sources needed by both checks. The public probe reads the starter's `src/test/java/PublicChecks.java`. The [submitted command](../tests/evals/experiments/wallet-check.sh) requires `src/test/java/SubmissionTests.java` after every edit, so the first step must include it. Generate new previews for the updated recipe.

The offline protocol uses the runner's test transport and synthetic Codex responses in fresh credential-free homes. The reference fixture gives both task arms the same one-step plan. The optional `multi-step` fixture gives both a common two-step plan and measures overlap among detail calls, with the same final reference patch.

Before delegated approval the evaluator matches planner and review session IDs to the private journal and checks the final review against the full proposed scope. In detailed mode it matches the [accepted detail sessions](project-tasks.md) for a multi-step plan to their step IDs, scopes and pinned guidance. A step can retain its receipt across an automatic revision when its assignment and predecessor context still match. Single mode requires complete-plan guidance receipts for the planner and reviewer, an empty detail-session map and zero detail launches. Plan review is required in both modes.

If the runner blocks planning before review, the evaluator verifies the stop against the private task journal. A detail stop must match the reservation, original role answers and participating sessions. The attempt records `blocked` with the reason and any affected detail steps. This covers exhausted assignment revisions, unresolved guidance, owner decisions raised during detailing, failed detail repairs, insufficient execution budget and infeasible changes. Client failures and conflicting evidence are classified separately. Use the synthetic `terra-guidance-stop` and `terra-assignment-stop` fixtures to inspect the two CLI verification constraints under detailed planning.

If execution stalls because the approved limit cannot cover the remaining mandatory roles, the evaluator records `budget-exhausted` with the step, phase, call usage, limit, minimum remaining calls and shortfall. The execute response and private report must agree with the frozen approval and cumulative journal. Missing or conflicting budget evidence gives `budget-unverified`. A role failure keeps its own stop category. A verified budget stop remains an incomplete execution even if the preserved patch passes product checks.

Use `terra-recovery` with both detail schedules to check the full correction path offline. After receiving the assignment conflict and invalidating the affected detail, the scripted planner substitutes the two-step reference fixture. The test verifies independent review, approval of the revised reference and delivery through the Docker checks. It measures the protocol only. The reference patch and all role answers are supplied.

```sh
config=tests/evals/experiments/java-wallet.json
private=$(mktemp -d "$HOME/.wallet.XXXXXXXX")
uv run tests/evals_runner/evaluate.py experiment preview "$config" > "$private/preview.json"
plan=$(uv run python -c 'import json,sys; print(json.load(open(sys.argv[1]))["plan_sha256"])' "$private/preview.json")
uv run tests/evals_runner/evaluate.py experiment run "$config" "$private/run" --offline --expect "$plan" > "$private/first.json"
uv run tests/evals_runner/evaluate.py experiment collect "$private/run" > "$private/replay.json"
cmp "$private/first.json" "$private/replay.json"
uv run tests/evals_runner/evaluate.py experiment collect "$private/run" --regrade > "$private/regraded.json"
```

Keep the new run directory outside Git and under exclusive owner control. Both operations write `report.json` and `report.md` there. Collection reads the current experiment protocol, frozen source, commit history, handoff and any assessments. It needs no Git, Docker or model client. Incompatible historical checkpoints are rejected before writes. Regrading reruns the independent checks in Docker and updates grading times. Use the original grader and image. If a previously complete grade becomes incomplete, the journal retains the old grades and the attempt directory receives `failed-regrade.json`. A checksum detects accidental changes but cannot authenticate the owner. Never share raw worktrees, task databases, answers, reports or logs as public results.

The following controls are optional in a private copy of the JSON. Set `"fixtures": {"r1-1": "no-output", "r1-2": "dirty"}` to stop the first participant and leave the second reference patch uncommitted. Keys identify positions in the expanded matrix. Standalone fixtures also include `reference`, `timeout`, `starter`, `tampered`, `weak-tests`, `known-bad`, `incomplete` and `mismatch`. Skills also support `blocked`, `provisional`, `question`, `review-failed`, `stale-review` and, under human approval, `denied`. Task fixtures accept `reference`, `multi-step` and `question`. For a single-factor comparison, use the same fixture in every variant of each round. A timeout actually waits for the configured deadline. To exercise one retry use `"retry": {"limit": 1, "on": ["no-output"]}`. A fixture retry uses a fresh reference control. Each retry retains its original round and attempt ID in `retry_of`. Only explicitly listed `timeout`, `error` or `no-output` stops can trigger new attempts.

Use the standalone fixtures `access-reported` and `read-denied` to compare the same access claim without a shell call and with a failed read. Both preserve the client result in `workflow.client_stop` and stop before approval or retry. The root trace determines `workflow.stop`. A failed read command and permission diagnostic must name the same absolute path to a supplied input for `environment-error`. Relative paths can refer to a different working directory. Without matching evidence the result is `reported-access-concern`. Neither result identifies the responsible layer or establishes what a child tried.

The attempt journal is written before launch and after freeze. A hard interruption can leave an interrupted entry with no verified snapshot. Check the original processes and private store before doing any further work. Collection never resumes a participant or reconstructs a missing snapshot from a mutable checkout. An unsettled task writer blocks capture and further dispatch. Use a fresh directory for a separately authorized replacement experiment. Exit code 2 with a report indicates incomplete grading or uncertain execution. Inspect each stop and evidence gap even after exit code 0.

### Review a candidate and read the report

Use `phase_usage` in the JSON report and the phase tables in Markdown to compare calls, cached input and API-equivalent estimates. Attempt totals show one run. Variant totals include stopped attempts and retries. Incomplete prices retain known subtotals. A missing measurement differs from a measured zero.

Give a fresh independent assessor the unlabeled `candidate/source` and `candidate/commits.txt` under the attempt directory and the frozen rubric at `plan.shared.rubric` in `report.json`. Withhold the arm, model, prior results, time and price during product inspection. Record partial blinding if commit authorship or other metadata reveals the workflow. Review the handoff separately against the exact revision and checks. Only edit `assessment.json`. Preserve its target, including the snapshot, revision, run, attempt and evidence hashes. Fill in `reviewer`, attest `independent: true` only for an assessor outside the participant team and its internal review, and give concrete evidence for every `pass` or `fail`. Use `unverified` for missing judgments. Supply an explicit independent `decision` under `criteria`. The six criteria and all automated release gates still apply. The separate `human` entry records a name, status and evidence. Set `approval.human_release` before the run to require human sign-off in addition to independent acceptance. These are local attestations. Neither runner readiness nor an approval of the plan grants release credit.

Run `collect` again to incorporate the decisions. The following **synthetic example** illustrates two rows of the summary for one matched round with the default prices. The first variant retries a no-output attempt and receives a passing independent review on its clean reference. The second delivers the same source with uncommitted changes.

| Variant | Product passes / planned originals | Accepted / rounds | Retries | Session starts | Model responses | Participant API-equivalent USD | USD per acceptance |
| --- | --- | --- | --- | --- | --- | --- | --- |
| plain | 0/1 | 1/1 | 1 | 2 | 2 | 0.000262 | 0.000262 |
| rules | 1/1 | 0/1 | 0 | 1 | 1 | 0.000131 | unavailable |

Rates use planned rounds. Paired differences and median [minimum, maximum] use observed original samples with a count for each metric. The summary separates original business behavior, code organization and replay coverage. Each column counts passes, failures and unavailable observations separately. The report lists each attempt including retries, then individual scenarios, architecture rules, replay witnesses, release gates, roles and sessions. Active time subtracts known operator decision and approval waits from wall time. Session times can overlap. External grading is separate and identical snapshots reuse one grade per invocation. Cached tokens are part of input, reasoning is part of output. Estimates use the dated standard USD rates per million tokens. The report labels estimates based on requested settings when observations are missing, including an unobserved tier under the unforced default. Priority service has no standard estimate. Incomplete costs and zero acceptances leave unit cost unavailable. All comparable attempts, including stops and retries, contribute to the numerator. Actual charges and external grading costs remain unknown.

To run the public CLI tests with real checks, use the built launcher and both qualified images above. With a Docker context outside the disposable home, set `DOCKER_HOST` to its local Unix socket endpoint before running the tests.

```sh
AI_WALLET_TASK_CHECK_IMAGE="$task_image" AI_WALLET_DOCKER=1 uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner -p test_experiment.py
```

### Authorize a separate live run

**Only after separate authorization for model usage**, use a trusted disposable host with the standalone client at `~/.local/bin/codex`, an existing file-backed ChatGPT login, a trusted checkout, built launcher and qualified Docker environment. Inspect a fresh preview on that host. Supply its exact fingerprint. The following unmeasured command uses the variables above and a new destination. The host flag is the operator's attestation. A Git worktree alone cannot isolate host execution.

```sh
uv run tests/evals_runner/evaluate.py experiment run "$config" "$private/live" --live --isolated-host --expect "$plan"
```

Live mode rejects fixture overrides. Task variants use the runner's supported [native client and private file-backed login](project-tasks.md). The evaluator supplies the private task store and delegates approval only for the reviewed scope. The native client receives the approved request and scoped guidance at its unforced tier. The task report records deliveries, exact checks, review receipts and committed candidates. Observed settings remain unknown when the client supplies no evidence.

Standalone sessions receive separate homes and restricted shells. On macOS, install Command Line Tools with Git at `/Library/Developer/CommandLineTools/usr/bin/git`. The system Git shim needs developer tool discovery outside the profile. The planner can inspect the primary checkout. The implementation session can stage files and commit to the exercise's local `main` branch. The Git configuration, hooks and external directories remain protected. The runner owns commits for task variants.

Use an owner-only destination outside Git and the system temporary tree. Live runs with standalone variants reject `/tmp` and its aliases, including `/private/tmp` on macOS. The broad deny there can make the specific project grants ambiguous even when reads succeed. Before the first attempt, the evaluator runs `codex sandbox` without login on disposable starters under the chosen destination. It verifies HEAD and reads all starter files and all guidance supplied to each variant. A failed probe stops dispatch. The private `codex-preflight.json` lists the profiles that passed. These checks establish what the shell can read. They cannot establish what a participant read.

The standalone prompt asks the participant to try `cat` with an absolute path and report `WALLET_ACCESS_BLOCKED` if access still prevents progress. Skills planning and review use a separate entry in the structured `blocking` list. Free-text answers use the marker alone on the first line. Only this marker triggers the [access classification](#run-and-replay-an-offline-experiment). Inspect unmarked answers manually. This prompt change requires a fresh preview and starts a new measurement series.

On a Mac with the standalone Codex CLI, local Docker and the qualified Java image, verify the generated permissions before spending model tokens. From the checkout root run

```sh
AI_WALLET_MACOS=1 uv run python -m unittest discover -s tests/evals_runner -p test_wallet_git.py -v
```

All tests should pass. These controls use `codex sandbox` without login or model requests. They exercise reads inside and outside `/tmp`, a denied read, read-only planning, two commits on a disposable starter and both supplied Wallet commands. Each session has a private temporary directory for the helper. The helper offers the public and submitted checks without exposing the Docker socket or relying on a host JDK. No setup command is allowed. Only after capture does the external grader see the anonymous source. The [Java isolation limits](#run-one-authorized-trial) apply to all candidates.

The skills adapter accepts a structured planning response. A provisional answer or an open blocker stops as `blocked`. A question yields `needs_decision`. A complete candidate goes to a fresh read-only reviewer with the exact plan and its fingerprint. Only a passing verdict for that fingerprint from a separate session with no blocking findings produces `ready_for_approval`. Missing or conflicting review evidence yields `review_failed`. Inspect the separate review and approval receipts in the private attempt. The additional session counts toward time, starts and cost. Start a new series with fresh previews.

The two prepared blocks use `approval.skills_plan: delegated`. The harness uses the planning skill and authorizes the independently reviewed plan for its exact fingerprint. The five-variant example uses `approval.skills_plan: human`. With that policy, the delivery skill hands off to a human who verifies the plan and review, then enters the displayed `reviewed <fingerprint>` challenge. Refusal stops as `approval-withheld`. Both policies start a fresh implementation session. Release requires its own independent assessment. [Define task](../skills/define-task/SKILL.md) and [deliver task](../skills/deliver-task/SKILL.md).

All adapters accept `low`, `medium` or `high` effort and a [known model](../tests/evals_runner/src/domain/pricing.py). For standalone variants, `standard` explicitly requests the Codex default service and `priority` requests fast service. The unforced `default` setting omits the tier option, and it is the only supported setting for a task variant. Standalone children receive assignments through their skill prompt and role configuration. Inspect each observed setting and evidence gap before making a comparison.

`attempt_seconds` bounds one attempt including clarification and approval, and `call_seconds` bounds a standalone session or individual task role or command. Process cleanup and reporting can take additional time. `task_calls` limits runner role starts, including corrections. A non-null `task_token_threshold` stops new runner batches at the configured measured token threshold. A batch can cross it. There is no enforceable per-response, hard token or currency cap. Do not authorize a live run requiring such a guarantee.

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

All fourteen checks must pass. Routes follow compiled class dependencies, including helpers and subpackages. They reject disconnected examples. Static paths cannot establish that every branch uses the handler, each command returns the correct event, objects are deeply immutable or every indirect effect is safe. [Hidden CLI probes](../tests/evals/cases/projects/java/probes/HiddenChecks.java) exercise amount and key boundaries, replay, independent wallets, old data, failed writes and retry. The [independent assessment](../tests/evals_runner/src/infrastructure/delivery_review.py) covers behavior, design, tests including participant-authored architecture checks, atomic commits, decomposition and handoff. The internal review, defect detection and team workflow are separate diagnostics. Missing evidence of test order, approvals or re-review stays unverified. Service messaging, cloud deployment and other unrelated obligations are outside this local project.

## What the business results mean

The shared request gives a public example for maintained tests. A balance of 40 cents cannot explain a refunded payment of 45 cents if no payments remain outstanding. With five cents still paid, opening credit was 45 cents and that refund is possible. Spending and refunding the same credit again is valid. The [reference suite](../tests/evals/cases/projects/java/reference/src/test/java/SubmissionTests.java) checks all three outcomes and verifies that a corrupt file is unchanged. The domain validates the reconstructed credit and the file adapter translates a rejected history into a storage failure.

The nine named [hidden scenarios](../tests/evals/cases/projects/java/probes/HiddenChecks.java) include separate payment and refund update failures, safe retry, a file containing only U+0085, and an impossible history. A refund leaves its key reserved. Original credit equals current balance plus the amounts still paid. No recorded refund can exceed this credit. With no outstanding charges the grader tests one refunded cent against zero balance and a 700-cent refund against 699.

The corruption test writes valid histories through the CLI with opening credits 735 and 736. It requires a unique decimal field and identical surrounding bytes. A third valid edit to 737 must change the displayed balance and preserve the refunded key and bytes. Only then does it lower the credit and require exit 2, empty stdout, exactly `storage-error` on stderr and unchanged bytes. Ambiguous, opaque or protected encodings can leave this check unverified. A deleted payment row is a separate damage experiment outside the current acceptance criteria.

## Run one authorized trial

Apply the [shared delivery precautions and private assessment procedure](evaluations.md#live-delivery-and-private-evidence). Use a dedicated test environment. The Java grader runs four separate non-root, read-only containers with no network, a 512 MiB memory limit and the shared timeout and output limits. It uses a trusted compile command with annotation processing disabled. The participant's own test entry point can only self-report success. The public and hidden probes launch the CLI in child JVMs. The child shares the probe container's user and can inspect files there. This setup measures cooperative coding agents and cannot establish integrity against a deliberately hostile submission.

Only after explicit approval for a paid trial, use the following command. It launches one Astra coordinator with Luna implementers and Terra review at medium effort. Omitting `--variant` requests all four teams. Omitting `--project` selects the Python shuttle project.

```sh
uv run tests/evals_runner/evaluate.py delivery --project java --variant C --effort medium --image eclipse-temurin:25 --live
```

Use `uv run tests/evals_runner/evaluate.py delivery --collect "$batch"` with the printed private batch directory after independent assessment. Collection reads the recorded project and team. It does not execute code. A single team trial tests feasibility and cannot justify cost savings or model defaults.
