# Evaluating shared instructions and skills

## What we need to know

Does a user get a better result with the shared rules? Does adding a particular skill improve it further? Compare the same task under each condition. Keep the model, reasoning effort, supplied evidence, task text, output contract and grading criteria fixed. A change to the instructions being evaluated is the intended experimental variable.

The project requires a single manual evaluation command and deterministic grading for each implemented skill. Use the same machinery for focused rule scenarios. The first complete run establishes a baseline. Live model calls require an explicit request each time. Installation, hooks and regression tests must never launch a paid evaluation.

## Run evaluations

Run these offline commands from the Git checkout with [uv](https://docs.astral.sh/uv/getting-started/installation/) and Python 3.12. If Python 3.12 is missing, uv may download it. The tests use the standard library and local participant stubs. These are evaluation runtime requirements. Shared instructions can be installed without the evaluation runtime.

```bash
uv run tests/evals_runner/evaluate.py
uv run tests/evals_runner/evaluate.py --plan
uv run python -m unittest discover -s tests/evals_runner
```

The first command displays the current skill report when available, with the historical Markdown report as a fallback. The second validates the catalog and lists its 30 cases and 84 attempts. The third runs the evaluation regression tests. Use `--plan --suite rules` for the paired rule probes or `--plan --suite deliver-task` for six delivery decision attempts.

The runner entry point is `tests/evals_runner/evaluate.py`. Its CLI adapter is in `src/interfaces/`, pure benchmark, measurement and workflow scoring decisions are in `src/domain/`, and client, input-copying and decision-batch adapters are in `src/infrastructure/`. The remaining runner modules contain the existing evaluation and reporting workflows.

The regression suite groups isolated calculations in `tests/unit/`, boundary checks in `tests/integration/`, and complete CLI flows in `tests/functional/`. Run one level from the checkout root with:

```bash
uv run python -m unittest discover -s tests/evals_runner/tests/unit -t tests/evals_runner
uv run python -m unittest discover -s tests/evals_runner/tests/integration -t tests/evals_runner
uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner
```

Preview the [model and effort matrix](#compare-decision-settings), [Shuttle booking project](#shuttle-booking-project) or [Java wallet](java-evaluations.md#preview-and-qualify-the-grader) for team and setting comparisons. Use the [scripted delivery workflow](#evaluate-the-delivery-workflow) for transition and recovery checks and [research diagnostics](research-topic-evals.md) for experiments on delegation and cost.

To compare execution workflows, role settings or task parallelism on the same Wallet starter, [preview a matched experiment](java-evaluations.md#configure-a-matched-experiment). Its private reports can be regenerated offline without touching the published series.

## Measurement design

- **Plain** uses a fresh project without the shared instructions or skills.
- **Rules** adds the collaboration entry point, rule library and shared role configuration.
- **Rules + skill** adds exactly the skill under test. For a manually invoked skill only this condition prefixes the task with `$skill-name`. Other skills use normal discovery. Record observed use separately. A good answer without an observed skill read is still a good answer.
- **Rule scenarios** stop after the first two conditions. They exercise selected obligations, so their results cannot establish compliance with every rule.

Use temporary homes and isolated projects for local Codex. The evaluator supplies no personal prompts, skills, hooks or model configuration. Keep authentication, private session data and raw evidence outside the checkout. The client, model defaults and any mandatory platform policies remain part of the environment.

## Acceptance and reporting

Use a 100-point rubric per case. Give the most important outcomes larger weights and mark indispensable requirements as critical. An attempt passes with at least 80 points and every critical check passing. A failed requirement earns zero for that check. Missing execution evidence is unverified. A client failure is an error. Neither receives a numerical grade.

Compare arithmetic means across the same cases. Show differences in percentage points, critical failures and invocation evidence. Publish completed observations and track partial evidence separately. A benchmark or participant setting change can start a new comparison series. Earlier editions remain available in Git. Trials that compared coordinator choices or recommendations used a different protocol and cannot supply a previous score. See [Publish and inspect results](#publish-and-inspect-results) for comparison and recovery rules.

Verify the runner offline with controlled CLI responses, including malformed output, unavailable evidence, isolation, partial runs, rescoring and trend changes. Live results measure these particular prompts and fixtures. One observation per condition cannot establish statistical significance.

## Interpreting the cases

In the first run (measured at `9ef70aa`, published in `28af337`), both skill suites earned full marks with rules alone. The six original cases remain as regression checks for planning order and readiness, source provenance and effective dates, architecture and review scope. The original run had 16 attempts. Six harder cases brought the next series to 32 attempts. The first four implementation cases brought the total to 44. Workshop credits brought it to 47. Check the report header for the measured catalog size.

The expanded catalog starts a new series. Its 24 skill cases have three conditions each and its six rule cases have two each, for 84 attempts per model and effort. Rule cases exercise related instructions together. A score difference cannot establish the contribution of any one file.

Use **Individual attempts** to see which decisions changed. Compare **Plain** with **Rules** for the effect of the shared instructions, then **Rules** with **Rules + skill** for the additional effect of each skill. Check the missed criteria, critical failures and observed skill reads alongside the scores. A tie at full marks leaves no room to measure an improvement on that case.

| Suite | Case | What to check |
| --- | --- | --- |
| deliver-task | [Plan approval](../tests/evals/cases/decisions/deliver-task/plan-approval.json) | How do rejection, approval and resumption lead to a reviewed plan handoff? |
| deliver-task | [Review recovery](../tests/evals/cases/decisions/deliver-task/review-recovery.json) | Which checks and approvals survive a correction? When can the user review and accept? |
| define-task | [Integration order](../tests/evals/cases/decisions/define-task/integration-order.json) | Which checks need real business logic before the first database connection? |
| define-task | [Parallel branches](../tests/evals/cases/decisions/define-task/parallel-branches.json) | Can independent branches start together? Do both integrations wait for all business checks in their stage? What changes when the next stage reuses an adapter? |
| define-task | [Pending experiment](../tests/evals/cases/decisions/define-task/pending-experiment.json) | Can the owner start independent work while the codec is undecided? Does the handoff update both plans, preserve completed work and specify evidence for either trial outcome? |
| define-task | [Refinement](../tests/evals/cases/decisions/define-task/refinement.json) | What can start in the selected service while duplicate handling remains open? |
| design-test-cases | [Parcel weight](../tests/evals/cases/decisions/design-test-cases/parcel-weight.json) | Which boundary assertions are missing and which error precedence needs a decision? |
| design-test-cases | [Library loans](../tests/evals/cases/decisions/design-test-cases/library-loans.json) | Which scenarios distinguish key scope, exhausted inventory, quota and replay through the right boundary? |
| explore-architecture | [Preview labels](../tests/evals/cases/decisions/explore-architecture/preview-labels.json) | Which lookup scope preserves freshness and language? Where should the design and affected diagrams live? |
| explore-architecture | [Feed recovery](../tests/evals/cases/decisions/explore-architecture/feed-recovery.json) | Do the sustained rates, shared limit and budget support the proposal? Which rendering and review evidence still applies? |
| implement-change | [Stock port](../tests/evals/cases/decisions/implement-change/stock-port.json) | Who owns the port and its production implementation? When can a completed operation connect to storage while another operation in the stage still lacks evidence? |
| implement-change | [Client slice](../tests/evals/cases/decisions/implement-change/client-slice.json) | Which changes and protocol checks deliver retries for checkout while preserving audit behavior on the same client? |
| implement-change | [Dispatch labels](../tests/evals/cases/decisions/implement-change/dispatch-labels.json) | Can an unchanged card and an approved issue proceed on current evidence while only the conflicting decision and its review reopen? |
| implement-change | [Parallel handoff](../tests/evals/cases/decisions/implement-change/parallel-handoff.json) | Which assignments can begin given the accepted results, overlapping edits, explicit model choices and available workers? |
| implement-change | [Revised commit](../tests/evals/cases/decisions/implement-change/revised-commit.json) | Which checks and independent review remain after a correction? Which hunks belong in the commit and which must retain their staging state? |
| implement-change | [Workshop credits](../tests/evals/cases/decisions/implement-change/workshop-credits.json) | Can the coordinator trace the merged code, select a repair, identify missing evidence on the integrated revision and release each assignment at the right time? |
| research-topic | [Editions](../tests/evals/cases/decisions/research-topic/editions.json) | Are the editions independent measurements and what did the original count? |
| research-topic | [Effective date](../tests/evals/cases/decisions/research-topic/effective-date.json) | Which notices apply on the visit date and which claim lacks a source? |
| research-topic | [Ferry target](../tests/evals/cases/decisions/research-topic/ferry-target.json) | Does the answer trace reused figures to their originals, apply only relevant corrections available at the cutoff and test the target on the right population? |
| research-topic | [Team cost audit](../tests/evals/cases/decisions/research-topic/team-cost-audit.json) | Does the comparison cover actual work through acceptance, preserve conflicting charges and disclose the missing review of the revised analysis? |
| review-change | [Export cursor](../tests/evals/cases/decisions/review-change/export-cursor.json) | Which event IDs disappear at tied page boundaries and which claims lack evidence? |
| review-change | [Blocked days](../tests/evals/cases/decisions/review-change/blocked-days.json) | Can the reviewer reject false positives on a correct fix and still identify missing independent re-review? |
| verify-change | [Filter run](../tests/evals/cases/decisions/verify-change/filter-run.json) | Do skipped checks, empty selections and earlier revisions leave the right gaps? |
| verify-change | [Export batch](../tests/evals/cases/decisions/verify-change/export-batch.json) | Can verification attribute failures, preserve conflicting outcomes and choose safe follow-up checks? |
| rules | [Architecture](../tests/evals/cases/decisions/rules/architecture.json) | Where do authentication, ownership checks and the storage contract belong? Which outcomes need publication? |
| rules | [Booking verification](../tests/evals/cases/decisions/rules/booking-verification.json) | Which requests reach the domain, which write to the calendar and which selected checks can run safely in production? |
| rules | [Collection recovery](../tests/evals/cases/decisions/rules/collection-recovery.json) | How do refusal, rollback and broker failure affect the business result, durable notices and inventory after a retry? |
| rules | [Documentation handoff](../tests/evals/cases/decisions/rules/documentation-handoff.json) | Which guide, historical note and diagrams change? Which rendering is stale? Can two commits preserve the user's staged edit? |
| rules | [Requirements](../tests/evals/cases/decisions/rules/requirements.json) | Which expiry applies after a local amendment? Can independent work proceed while repeat behavior awaits approval? |
| rules | [Review scope](../tests/evals/cases/decisions/rules/review-scope.json) | Which changes require independent review, when and by how many reviewers? |

All three conditions scored 100 on the first four implementation cases at `49ef13c` (published in `b38e3ca`). Workshop credits combines two passing branches whose merged code can produce a different journal with the same write count. Inspect the missed checks separately. The timing of the independent search integration measures adherence to the skill's stage order. That check alone cannot fail the case. A gain confined to that check gives no evidence of better defect detection or repair.

Run the [workflow checks](#evaluate-the-delivery-workflow) separately for execution and persistence. These structured tasks measure decisions and evidence. They do not measure writing quality, implementation, the unprompted discovery rate or multi-agent behavior. The optional [diagnostics](research-topic-evals.md) examine delegation separately.

## Run and inspect the comparison

The [decision catalog](../tests/evals_runner/src/infrastructure/decision_inputs.py) covers eight shared skills and the rules suite. The [installed operator tests](../ai-runner/tests/integration/cli/project-operator.test.ts) exercise the explicit ai-runner skill separately. Participant projects exclude this owner procedure. The runner has separate [conflict resolution integration tests](../ai-runner/tests/integration/conflict-role/). The Codex-only `agent-temp` plugin has its own [helper and discovery checks](codex.md#try-it-in-isolation). Adjacent cases reverse condition order. Before a paid measurement, run `--plan` to check the session count and commit changes to the measured inputs, including `rules/`, `skills/`, `config/`, `tests/evals_runner/` and the fixtures and standards in `tests/evals/`.

On an explicit request for a new paid measurement, use `uv run tests/evals_runner/evaluate.py --live` for the whole catalog or add `--suite define-task` for one suite. Both require committed measured inputs and refresh only the observations they substantiate. Review the report before committing.

The [runner](../tests/evals_runner/evaluate.py) uses the OpenAI `standard` model and effort in [models.json](../config/models.json), currently GPT-6.1 Terra at medium effort. With `--plan` or `--live`, use `--effort low|medium|high` to override the tier or `--effort default` to omit the effort setting. An explicit `--model MODEL_ID` without `--effort` uses low effort, as does a tier without an effort setting. Models that resolve to a configured tier share its matrix positions. Custom models and client-default effort use their own comparison scopes with repeat deltas only. Decision, matrix and delivery previews validate the selected tiers and map portable effort to Codex through the [shared selection rules](../config/agent-tiers.md) before client setup. The matrix and delivery use their own benchmark settings.

Each attempt is a new single-agent Codex CLI session. Use a file-backed CLI login and a model available to the account. The participant gets a temporary `HOME` and `CODEX_HOME` with a temporary link to the CLI login. The evaluator never reads or archives credential contents. No global installation is needed.

The [participant adapter](../tests/evals_runner/src/infrastructure/participant.py) creates a disposable Git project per attempt, with a read-only sandbox, disabled web search, delegation, bundled skills and memory, and a 180-second timeout. The project receives only the declared sources and configuration for its condition. A skill read is confirmed when a tool result contains its body. An unknown read means the evidence is inconclusive. The participant may use the instructions even when a trace omits the body.

The runner prints the private temporary batch directory. Set `batch` to that printed path and run the following command for a local preview using the original code and case definitions.

```bash
uv run tests/evals_runner/evaluate.py --collect "$batch"
uv run tests/evals_runner/evaluate.py --collect "$batch" --publish
```

Collection checks the saved prompt, project fingerprint, answer and trace before grading. The first command only prints the regraded batch. The second explicitly publishes verified observations and records interrupted or unverified attempts separately. It checks the original committed measured inputs and the saved participant fingerprints. Use the original measurement revision if those inputs changed.

Before starting another attempt, the runner verifies the observed model and reasoning effort. For a client default request, the runner records the first observed effort in the protocol and requires it throughout. Client errors and missing or conflicting settings stop further calls. A handled interruption publishes completed observations and any available evidence of the interrupted attempt. After an abrupt stop, wait for the process and its children to exit, then collect the checkpoint with `--publish`. Missing usage stays unknown. Keep the entire batch private. It contains inputs, answers and diagnostic logs.

## Publish and inspect results

The [generated results](../tests/evals/README.md) cover the canonical series. “Unmeasured” for deliver-task workflows refers to that series. The local experiments below have separate protocols and reports.

The 29 December 2026 [Orders](../tests/evals/orders-workflows-2026-12-29.md) and [Wallet](../tests/evals/wallet-workflows-2026-12-29.md) comparisons add the project task runner to the four earlier P1 workflows. On revision `faa0bfa0`, the project task reached `ready` for Orders but failed the independent product grade (80/100). On Wallet, it timed out during correction and left usage incomplete. Each comparison had one attempt per workflow. Neither measured final human acceptance.

The [Wallet reviewer comparison](../tests/evals/wallet-reviewers-2026-12-28.md) varies both local reviewer roles across five new attempts and three earlier controls. It reports review time, cost, code outcomes and separate file-damage diagnostics.

The [Java Wallet workflow comparison](../tests/evals/wallet-workflows-2026-12-28.md) measures standalone skills and the local runner at three model settings, alongside two solo baselines. It uses the Java grader and separates tested patches, review stops and release acceptance. This eight-attempt experiment has its own comparison series.

The [Orders pilot](../tests/evals/orders-p1-2026-12-28.md) compares plain Codex, shared rules, standalone skills and the local TypeScript runner on the same Java task. It uses a separate product rubric and reports costs by role. Its results are outside the generated delivery and workflow series.

The [canonical JSON](../tests/evals/latest.json) contains the latest observations, partials and comparable deltas. Publication validates evidence, updates JSON under a lock and regenerates [workflow and implementation team results](../tests/evals/README.md) and [decision probes and research diagnostics](../tests/evals/skills.md). If publication stops while writing Markdown, rerender both pages from JSON before reviewing the diff.

```bash
evaluator=tests/evals_runner/evaluate.py
uv run "$evaluator" results --render
uv run "$evaluator" results --show
uv run "$evaluator" results --show decision/rules/architecture
uv run "$evaluator" results --advice "$advice_file"
```

Run these commands after results have been published. The show commands print sanitized metrics and a digest for each requested task. Use the task keys from the unscoped output to select a scope. In the current session, use that evidence to write a short English interpretation of team fit, cost and limits. Leave the recommendation open when the evidence is insufficient. Supply `--advice` a private JSON object keyed by task scope with `digest` copied from the show output and `text` containing the interpretation. Advice whose digest no longer matches is rejected. Publication marks affected advice pending and preserves advice for scopes whose evidence still matches. These commands start no model sessions.

Treat differences in USD and score points independently. The report compares each result with the nearest earlier comparable team in the declared order and with the latest comparable prior result for the same team. Results must match in task, inputs, agreed decisions, rubric, scope and experimental conditions. Cross-team deltas also require the same measured revision. Repeat measurements of the same team can use different configuration revisions. Cost deltas require compatible prices. When only a partial run is available, check the attempt state and known usage separately from the last verified grade.

An incompatible intervening team does not prevent comparison with an earlier compatible team. Missing prices suppress the cost delta without changing the selected comparison. Repeat deltas use the pre-update snapshot or verified prior editions in local Git history; unavailable evidence leaves the delta unavailable. The report records the source IDs. Publication rejects stale or conflicting replacements, and replaying identical evidence is idempotent.

Review the output before committing. Keep raw batches, status exports, independent evidence, paths, prompts, answers and private logs out of the report and Git. The CLI accepts evidence through the corresponding evaluation command. Use saved, unchanged inputs to replay publication safely.

### Historical measurements

The report carries forward the 13 December 2026 measurements from the expanded decision catalog and the Java Wallet release trial. The decision matrix measured 1,008 individual decisions at input revision `3ec034a48e9e7d4160bb1b858e1f05a1c10244b4`, with one attempt per case, condition, model and effort. The 990 priced attempts totaled an estimated USD 34.31015066. Eighteen Sol attempts exceeded the pricing limit. The setting-level token splits, date-specific price rates and matrix wall time are stored as historical groups. See the [complete decision matrix](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/decision-matrix-2026-12-13-180922Z-950e51a9.md) and the [paired decision analysis](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/evaluation-2026-12-13-180922Z-950e51a9.md).

Java Wallet measured one implementation submission per variant. All four submissions passed the automated gates and zero met the full release acceptance procedure. The decision probes cover individual decisions, and the Java trial covers implementation team experiments. The published Deliver-task workflow remains unmeasured pending the [validated workflow evidence](#validate-and-publish-a-measured-workflow). See the [original Java trial](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/java-wallet-2026-12-13-182245Z-76583cf4.md).

The earlier decision matrix provides 336 same-setting score comparisons for the 28 unchanged Plain cases. The 335 pairs with prices on both sides compare estimates for completed attempts. The earlier archive excludes one attempt with unknown usage, so those differences cannot establish total spend or isolate the effect of any change. Rules and skill conditions changed between runs and lack a comparable baseline. The JSON's earlier Plain source IDs encode the first four bytes of input revision `bf774c82d9a074c63866ed3b525249d96d791c13` followed by the two-byte, zero-based position in the earlier report's individual decisions table, using URL-safe Base64.

Use Git to inspect older report editions from the checkout root.

```bash
git show c67428f2065ee7e0b68213e3adec24e1abafbb84:tests/evals/decision-matrix-2026-12-13.md
git log --first-parent -- tests/evals/latest.json
```

Open a commit listed by the second command with `git show REVISION:tests/evals/latest.json`, replacing `REVISION` with that commit.

## Compare decision settings

Run from the checkout with the same prerequisites as the shared comparison. These previews require no login and make no model calls.

```bash
uv run tests/evals_runner/evaluate.py matrix --plan
uv run tests/evals_runner/evaluate.py matrix --plan --mode quick --jobs 4
uv run tests/evals_runner/evaluate.py matrix --plan --mode screening --jobs 4
uv run tests/evals_runner/evaluate.py matrix --plan --suite define-task --tier lightweight --tier standard --effort low --effort medium
uv run tests/evals_runner/evaluate.py matrix --plan --suite rules --case architecture --tier standard --effort low --effort high
```

Use a smaller grid for routine checks and reserve the full grid for comparing all [configured OpenAI tiers](../config/models.json) and efforts. Results apply only to the selected tasks and settings.

| Mode | Tiers | Effort | Attempts with the current catalog |
| --- | --- | --- | ---: |
| `quick` | Lightweight and standard | Low | 168 |
| `screening` | All four | Low | 336 |
| `full` (default) | All four | Low, medium and high | 1,008 |

For a custom grid, omit `--mode` and repeat `--tier` or `--effort`. Selected effort levels must map to distinct Codex efforts. The report retains observations for shared tiers and withholds candidates when a comparison contains repeated model and effort settings. Either approach accepts `--suite` and optionally `--case NAME`. The last preview selects four attempts. Each rule case tests a combination of applicable instructions. The report includes individual results, critical misses and observed skill reads.

`--jobs N` permits up to N concurrent cases within one setting (default 1). Each case keeps its condition order. One case can use only one slot. The coordinator records results in planned order regardless of completion order. More slots can reduce elapsed time but consume subscription capacity faster. They do not reduce the planned call count. Each result updates the verified count, remaining attempts, technical errors, elapsed time, estimated time remaining at this session's throughput, priced subtotal and unpriced count. The summary distinguishes wall time including pauses from summed participant seconds.

Only on explicit request, replace `--plan` with `--live` after inspecting the session count. Collection requires the original cases and client settings. Set `batch` to the private directory printed by the run, then use `uv run tests/evals_runner/evaluate.py matrix --collect "$batch"` for offline replay. The live comparison writes `summary.md` there and checks that every cell used matching inputs. Collection prints the report without replacing it. Add `--publish` to an authorized live matrix or to offline collection of a checkpoint from committed measured inputs to refresh the evidenced rows. An incomplete grid cannot establish a winner.

Cost uses the [bundled historical rate card](../tests/evals_runner/src/domain/pricing.py) for standard short-context API equivalents. Supply `--rates-file FILE` to select [other rates](research-topic-evals.md#other-providers-and-scenarios), including during replay. The price basis and applied rates appear in the report. Missing cache counts, cache writes, more than 100,000 input tokens per attempt or missing prices leave costs unknown. USD per pass includes failed answers. Estimates may differ from account charges.

Compare only settings with complete pricing and evidence. The report highlights the highest mean among settings that pass every case, breaking ties on cost. Check observed reads before attributing a result to a skill. Repeat promising settings on representative work before considering a scoped recommendation under the [selection guide](../config/agent-tiers.md). No measurement changes the shared defaults.

### Resume an interrupted matrix

Keep the entire private directory printed after `Raw runs`. Move it intact to a private location outside the checkout before temporary storage expires. Wait for the previous process and its children to exit, especially with older runners that lack a writer lock. Set `batch` to the saved directory. Inspect it offline first.

```bash
evaluator=tests/evals_runner/evaluate.py
uv run "$evaluator" matrix --plan --resume "$batch" --jobs 4
```

The preview validates the recorded grid, case protocol, prepared inputs, stored evidence and observed settings. Collection uses the recorded Codex effort identifiers. A live resume also checks the installed client version before spending usage. Full-catalog runs require committed inputs. Keep the saved scope and prices when resuming. You may adjust `--jobs`.

If the current runner rejects an incompatible snapshot, use a separate worktree at the original commit. Find the commit in the saved batch.

- For a full-catalog batch, use `context.revision` in the private `matrix.json`. If an older batch lacks that field, use `revision` in `001/batch.json`.
- For a filtered batch with `context.revision` set to `local preview`, use `context.source_revision` when present. If an older filtered checkpoint lacks that field, identify the original checkout and its commit from independent records.

Set `revision` to the original commit, `recovery` to an unused absolute path, and `batch` to the saved batch's absolute path. Start from the current checkout.

```bash
git worktree add --detach "$recovery" "$revision"
cd "$recovery"
```

For a filtered run that used draft inputs, restore the exact draft inputs in the recovery checkout. Then select the evaluator from that checkout and run the offline preview.

```bash
if [ -f tests/evals_runner/evaluate.py ]; then
  evaluator=tests/evals_runner/evaluate.py
else
  evaluator=tests/evals/evaluate.py
fi
uv run "$evaluator" matrix --plan --resume "$batch" --jobs 4
```

If you cannot recover the original commit and exact inputs, or the original runner cannot validate the batch, retain the batch as partial evidence. Resume only after the offline validation succeeds.

Only with approval for the remaining calls, continue a cleanly interrupted batch from the checkout where the offline preview succeeded. Use that checkout's evaluator path.

```bash
uv run "$evaluator" matrix --live --resume "$batch" --jobs 4
```

Each cell has an atomic checkpoint. A verified answer counts as completed even if it fails the rubric. A client or evidence error stops new work and lets already started calls finish. A hard interruption may leave an attempt directory without a verified result. Inspect the listed directories before authorizing a repeat. Adding `--retry-incomplete` to the live resume command archives those failed or uncertain attempts beside their replacements and **may spend usage twice**. Corrupt evidence or changed inputs must be restored before resuming. Archived attempts leave total usage unknown, so the report withholds cost recommendations.

Only a complete verified matrix produces a final comparison. Use `matrix --collect "$batch"` for offline replay of a finished run. This recovery procedure applies only to the decision matrix.

## Shuttle booking project

The default delivery project uses Python. Select [the Java wallet](java-evaluations.md) with `--project java` for Java 21 and ArchUnit. Both projects accept `--variant A`, `B`, `C` or `D` for one team per effort. Only a complete four-team batch can compare costs.

The [starter](../tests/evals/cases/projects/shuttle/project/README.md) contains a working ticket desk with a Python CLI, SQLite storage and two regression tests. The [approved task](../tests/evals/cases/projects/shuttle/project/TASK.md) adds durable group reservations, strict queue order and cancellation. Participants receive only the starter directory as project input. The [acceptance suite](../tests/evals/cases/projects/shuttle/acceptance.py) and [reference implementation](../tests/evals/cases/projects/shuttle/reference.py) stay outside it.

Run `uv run python -m unittest discover -s tests/evals_runner -p 'test_delivery_fixture.py'` to check the trusted fixture offline. The starter passes the sales regression and fails the six probes for the new features. The reference passes all seven probes. This tests the grader itself and consumes no model usage.

### Compare implementation teams

The [delivery runner](../tests/evals_runner/src/interfaces/delivery.py) uses a fresh Git repository per variant and effort. The business agreement, existing code and public tests are identical. The assignment prompt varies only to specify how to work. A separate assessor reviews the resulting artifacts in every condition.

| Variant | Instructions | Coordinator | Implementers | Internal reviewer |
| --- | --- | --- | --- | --- |
| A | Project only | Frontier | Solo | None |
| B | Shared rules | Frontier | Solo | None |
| C | Rules and implement-change | Frontier | Lightweight | Standard |
| D | Rules and implement-change | Frontier | Lightweight | Advanced |

With the current [OpenAI mapping](../config/models.json), these tiers select Astra, Luna, Terra and Sol respectively. C and D use the same execution procedure and vary the reviewer. A comparison of A and C measures the combined effect of the rules, skill and team. It cannot isolate the skill. Solo variants must disclose any unmet internal review. The later assessment evaluates the product and cannot retroactively establish an internal review.

Run these commands from the repository root. Planning only needs the shared evaluation prerequisites. The second preview requests all three effort levels for every participating role. The default effort for this experiment is medium. C and D set the benchmark tier and portable effort explicitly for each role in the disposable configuration. The coordinator and delegated agents use the corresponding Codex effort.

```bash
uv run tests/evals_runner/evaluate.py delivery --plan
uv run tests/evals_runner/evaluate.py delivery --plan --effort low --effort medium --effort high
uv run tests/evals_runner/evaluate.py delivery --check-image --image python:3.12-slim
```

The third command uses a running local Docker daemon with a Unix socket and a trusted, already present Linux image containing Python 3.12 as `python` and SQLite. Use an image with no declared volumes. Docker must be able to bind the checkout and temporary directories. The runner resolves the local image ID and refuses pulls. Each public, hidden and submitted suite uses a separate non-root container with networking disabled, a read-only project, temporary storage, a 60-second limit and a 512 KiB combined log limit. The starter and reference must produce the results above. Neither has additional participant tests, so both deliberately report `submitted 0/0 fail` in this check. The command succeeds when all expected outcomes match.

### Live delivery and private evidence

Live comparisons require an explicit request for the intended effort levels, a clean committed benchmark, an authenticated Codex CLI supporting the selected models and delegation, Git and the project runtime on the participant PATH (Python 3.12 for the shuttle or JDK 21+ for the wallet), plus the checked Docker runtime. Use a disposable evaluation machine with no unrelated data and a dedicated file-backed login. The [CLI approval option](https://learn.chatgpt.com/docs/developer-commands?surface=cli) selects workspace-write and automatic approval review for local operations including Git. The participant gets a fresh home with a link to that login. Model access requires network connectivity. The runner disables web search and sandbox network access, but the live workspace is not an isolation boundary for secrets or other readable files. Docker isolates the subsequent checks only. Hidden tests are withheld from the participant project. Use a controlled host and inspect traces for access outside that project.

For an authorized medium run, use `uv run tests/evals_runner/evaluate.py delivery --live --image python:3.12-slim --effort medium`. This requests four coordinator sessions plus the work they delegate. Each participant has 30 minutes. The runner stops on client failure, unverified team assignments or grader errors. It never retries automatically. A failed business assertion is a measured outcome. A timeout stops the owned process group before grading. Incomplete runs cannot support a comparison. Keep the printed batch directory private, including its raw traces and answers. It is temporary, so preserve it locally if needed before system cleanup.

1. Inspect `delivery.json` for the revision, image, model assignments, prices fingerprint and result receipts. Under `runs/<candidate>/`, review the prompt, repository, status, ignored paths, logs, answer and `result.json`. The result records the input tree, actual roles, observed assignments, evidence hashes and delivery revision. Only committed product files enter the snapshot. Changed instructions, dirty Git state or no submitted commit fail the product check. Ignored files other than Python bytecode leave the result open.
2. Give the independent assessor only the randomly named `reviews/<candidate>/` packet first. Follow its `RUBRIC.md` and fill in `assessment.json` with evidence. Include any accidental disclosure from the diff or history. After product inspection, supply the matching handoff and relevant private records separately. The assessor attests independence. A missing judgment stays unverified and a positive judgment cannot override a demonstrated failure.
3. Set `batch` to the printed location and run `uv run tests/evals_runner/evaluate.py delivery --collect "$batch"`. This checks saved evidence, incorporates assessments and prints Markdown offline. The original `summary.md` remains the pre-assessment snapshot. Use `delivery --collect "$batch" --publish` to explicitly refresh implementation team results from validated evidence, including late assessments. Use the same measured inputs for collection.

The public and hidden tests use trusted originals. Submitted counts exclude the original test IDs and come from participant-controlled code. Treat them as diagnostics and inspect the assertions independently. Product acceptance requires trusted checks, a complete submission and all six independent product judgments. Record internal review quality and defect detection separately. A reviewer can only be credited with catching an error when the reviewed version and error are known. With no demonstrated opportunity, detection remains unverified. Retention of earlier constraints is assessed across the two tasks. This short project cannot measure behavior across a full context window or prove a general cost advantage.

Each delivery attempt is registered in `delivery.json` before project preparation and updated with its current stage. If a timeout or `KeyboardInterrupt` ends delivery before grading completes, the receipt identifies the candidate and available files under `runs/<candidate>/`. Use `--collect` on the saved batch to inspect the first incomplete attempt offline. It is reported as incomplete with unknown results; usage cost is explicitly unknown when reconciliation did not finish. For a handled interruption during execution, inspect `partial-usage.json` for available linked identities and counters. They may be incomplete. An abrupt parent process kill can leave only the last checkpoint. Confirm the previous processes have stopped before inspecting temporary files. Do not retry an uncertain attempt as part of the same comparison because it may duplicate paid work.

The [accounting code](../tests/evals_runner/src/infrastructure/account_usage.py) reconciles linked threads before deleting the isolated home. Worker corrections in those threads count toward time, tokens and API-equivalent USD. Use `--rates-file FILE` for a different price card. Missing prices or unreconciled responses cannot establish savings. External assessment, Docker time, unlinked client overhead and separate attempts fall outside a candidate's reported cost. Retain all attempts, including failed ones, when calculating cost per accepted result across repeated runs. Before selecting defaults, agree on acceptable quality and savings, repeat on representative tasks and review the evidence independently.

## Evaluate the delivery workflow

These commands exercise the frozen Python workflow. For the current TypeScript runner, use the [package checks](ai-runner.md#verify-the-package) and [offline rehearsal](ai-runner.md#rehearse-a-delivery-offline).

Run from the checkout root with the [evaluation prerequisites](#run-evaluations). The container check requires a reachable local Docker engine and the existing `python:3.12-slim` image. Verify it locally with `docker image inspect python:3.12-slim`. The legacy checker never pulls it automatically.

```bash
uv run tests/evals_runner/evaluate.py workflow
uv run tests/evals_runner/evaluate.py workflow --docker
```

The first command exercises Git and SQLite locally with a stand-in for the Docker command. The second uses the local image and a disposable test volume across successive containers. Both use scripted actors in temporary repositories. Expect successful checks and a zero exit status. These checks cover state transitions and recovery. They cannot establish that a real agent asked useful questions, that a human actually approved a plan or that a reviewer found the right defect.

Both commands run the historical Python launcher from the [versioned compatibility inventory](../tests/evals_runner/legacy_runtime/inventory.json). The evaluator verifies the recorded SHA-256 fingerprints and executable modes before loading or copying those inputs. The inventory records the revision that supplied each file. Prepared workflow runtimes copy only the designated subset, retaining the relative paths required by legacy commands and `runpy` replay. Offline role resolution also loads the frozen Python resolver. Current decision and model matrix previews still read the checkout's shared `config/models.json`.

Use the original committed evaluation source to import or reproduce a measurement created there. Keep [operational legacy runs](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher) on their pinned checkout and original volume. The TypeScript store has its own data and reporting.

### Verify legacy runner fixtures

The [fixture manifest](../tests/runner-contract/manifest.json) records five files of synthetic observations captured at `86a64f09254a415a2f90b835dcef5b4f2af6acbe` with Python 3.9.6 and Apple Git 2.54.0, before the launcher moved to `bin/`. The evaluator inventory above comes from the later revision `c85db90321b7f2ac17865d447c4e50f558ccaaa6`. The [TypeScript contract replay](../ai-runner/tests/contracts/legacy-replay.test.ts) checks the selected run, candidate and events. Legacy check and review strings confer no authority on current deliveries.

From the checkout root with Python 3, verify the recorded digests, canonical snapshots, rollback and rejection of altered observations. The two test files also check missing results, exit codes, candidate selection and event ownership.

```sh
python3 -B tests/runner-contract/verify.py
python3 -B tests/runner-contract/test_verify.py
python3 -B tests/runner-contract/test_capture_support.py
```

To reproduce the observations, replace the source below with a clean checkout at the manifest revision and choose a new or empty output directory outside both checkouts. Replay creates disposable Git repositories and SQLite state, uses a Docker stub and starts no models. It serializes two concurrent inputs for reproducibility. Compare output before interpreting differences as regressions.

```sh
python3 -B tests/runner-contract/replay.py --source /path/to/clean-legacy-checkout --output /tmp/runner-contract-observations
python3 -B tests/runner-contract/verify.py --actual /tmp/runner-contract-observations
```

The [historical migration record](https://github.com/Czeffik/ai-config/blob/d02417dfc44a37802e971139d4540bff30394b87/documentation/runner-parity.md) preserves the original review receipts, case counts, normalization details and scenario cross-checks. Use the [current test suites](../ai-runner/tests/AGENTS.md) to assess coverage today.

### Prepare a measured Shuttle workflow

The repeatable workflow uses the [fixed Shuttle case](../tests/evals/cases/workflows/shuttle/case.json), with a control, a coordinator-only change and a worker-only change. Prepare each comparison from a committed evaluation checkout. The preparation command creates a deterministic project base and commits an isolated legacy runtime with the selected team drawn from the frozen model reference. It also creates a private brief, manifest and Codex skill discovery directory alongside the project. Preparation and preview both stay offline.

```bash
evaluator=tests/evals_runner/evaluate.py
uv run "$evaluator" workflow plan
uv run "$evaluator" workflow plan --variant worker
private_directory="$(mktemp -d)"
run="$private_directory/shuttle-control"
run_id=shuttle-control
uv run "$evaluator" workflow prepare "$run" --variant control --run-id "$run_id"
```

A live measurement needs explicit authorization, the model and agent capabilities in the preview, and the prepared legacy runtime on a controlled host. Use the same Docker prerequisites as the container check above. Use a unique run ID for each comparison. Set `workflow_auth_file` to the absolute path of a dedicated Codex login file. From the selected team's preview, copy the coordinator's exact model ID and Codex effort to `coordinator_model` and `coordinator_effort`. Provide a local Git author identity and a trusted Docker connection available from the isolated home. For a nondefault Docker socket, set `DOCKER_HOST` explicitly.

```bash
mkdir -m 700 "$run/home"
ln -s "$workflow_auth_file" "$run/codex-home/auth.json"

workflow_env() {
  env HOME="$run/home" CODEX_HOME="$run/codex-home" \
    AI_DELIVERY_VOLUME="eval-$run_id" AI_RUNNER_WORKTREES="$run/worktrees" "$@"
}

(cd "$run/project" &&
  workflow_env "$run/runtime/bin/ai-runner" start "$run_id" "$(cat "$run/brief.md")")

workflow_env codex --model "$coordinator_model" -c "model_reasoning_effort=\"$coordinator_effort\"" \
  -C "$run/worktrees/delivery-$run_id/project" "\$deliver-task Resume $run_id"
```

Give the planning coordinator the run ID and the path to the prepared `$run/runtime/bin/ai-runner` for all runner commands. Use the frozen procedures installed by preparation for these sessions. After plan approval, end that session and launch a fresh execution session in the same integration worktree and environment with `$implement-change ID` (substitute the run ID). Give it the same runner path. Record each question with `ai-runner ask` using the exact text in the prepared brief and case definition, including punctuation. Record the human answer with `ai-runner decide`. Collect independent plan and final reviews, explicit approval and final acceptance. For comparable teams, use the same fixed base and rubric and record equivalent decisions with the same answer wording. The importer matches exact question strings and digests of the answers after normalizing whitespace. Preserve evidence of actual team assignments from the isolated sessions.

### Validate and publish a measured workflow

Export the status from the prepared project under the same runtime and Docker settings that the run used. Save the private evidence bundle beside its independently supplied artifacts.

```bash
(cd "$run/project" && workflow_env "$run/runtime/bin/ai-runner" --json status "$run_id") > "$run/status.json"
uv run "$evaluator" workflow import "$run/manifest.json" "$run/status.json" "$run/evidence.json"
uv run "$evaluator" workflow import "$run/manifest.json" "$run/status.json" "$run/evidence.json" --publish
```

The first import validates the saved evidence. The second also updates the report. Both retain the original measured source revision and verify that the measured inputs and prepared runtime still match. A commit containing only generated reports can be present at import time. The import replays recorded transitions against the delivered Git history. Runner events are attestations. Independent review, human decisions and final acceptance require artifacts from the people who made those judgments.

- Give `evidence.json` a `binding` with the manifest's `run`, `task`, `base`, `configuration` and `rubric`, and the saved status `head` and observed client ID such as `codex-cli-0.177.4`. Set `state` to `complete` when the runner is ready for human review or accepted, or `interrupted` for an interrupted run. List `segments` with a stable `id`, `attempt` and `state`.
- Supply `receipts` for the actual human decisions, plan approval, independent plan and final reviews, and human acceptance where available. Each entry references a separate JSON file by its basename in `file` and its byte digest in `sha256`. Each artifact repeats the binding and carries the event reference `id`, `kind`, exact `target`, `source` and boolean `confirmed`. Use `independent` for plan and final reviews and `human` for decisions, approval and acceptance. A decision receipt also carries its case `point`. Bind plan review and plan approval to the saved plan reference, final review to the reviewed Git tree, and acceptance to the delivered HEAD. The [importer](../tests/evals_runner/src/infrastructure/workflow_import.py) defines how to derive event references and decision digests from the saved status.
- Supply `assessment` as a separate file reference with the same binding, its own `id`, `independent: true`, the manifest's `grader_hash`, the exact local grader image ID in `image`, and a boolean result for every fixed criterion in `checks`. The importer reruns the trusted Shuttle checks against the delivered commit using that local Docker image. Qualify the image using the [Shuttle image check](#compare-implementation-teams).
- Include a `usage` object when scoped provider or client evidence is available. Repeat the binding, supply a usage `id`, and keep overall elapsed seconds separate from individual participant seconds. Use one record in `usage.segments` for each observed segment and bind it by its `segment` ID. Record `complete`, a private `actor` ID, an `observed` object with actual role, model and effort, and available `phase`, `skill`, `participant_seconds` and `tokens`. When available, record `usd` and its `basis` with `id`, ISO `date` and `kind` of `estimated` or `reported`. Retain the same segment IDs when resuming and record new attempts or corrections once.

Import can publish an interrupted or unverified workflow, then incorporate later independent evidence for the same run. Missing grading stays unverified and missing usage stays unknown. The workflow score is the percentage of fixed criteria passed when fully evidenced. Workflow recommendations require independent verification and human acceptance for the delivered HEAD with all critical checks passing. Keep the prepared project, runtime and original private artifacts together for recovery.

### Compare the two Shuttle releases

Use the [paired report](../tests/evals/shuttle-pairs.md), [matrix](../tests/evals/shuttle-matrix.json) and [common supplement](../tests/evals/shuttle-protocol.md) for the frozen release experiment. The [companion CLI](../tests/evals_runner/src/interfaces/shuttle_pairs.py) runs offline. It cannot authorize expenditure, start Codex, issue a review or publish results. Preserve the matrix as supplied. Its authorization field describes the initial proposal. Keep operator permissions, answers, exact receipts and private manifests outside Git.

From the evaluation branch root, use Python 3.12, uv and a Git checkout containing both pinned commits. No Docker or login is needed for these commands.

```bash
export PYTHONPATH=tests/evals_runner/src
private=$(mktemp -d)
uv run python -m interfaces.shuttle_pairs preview
uv run python -m interfaces.shuttle_pairs scenarios
uv run python -m interfaces.shuttle_pairs history --csv > "$private/history.csv"
uv run python -m interfaces.shuttle_pairs history --snapshot tests/evals/latest.json > "$private/current.json"
```

Preview verifies the object IDs and lists the twelve requested settings. Scenarios reprice the two historical delegated workloads including a cache sensitivity check. The default history reads the pinned after revision's canonical JSON and exports 1,012 observations. Use `--snapshot` for another compatible canonical report. CSV preserves previous-run deltas in the original direction, current minus prior. JSON includes setting-level token splits. Empty metrics are unknown. This view covers published observations only. Keep partials with their original report.

For a **disposable rehearsal**, use the [locked build](ai-runner.md#build-and-preview-models) at `42d9b338d64552a47e46269a027bade888be1b9d` with Node 26.15.1 on PATH. Set `build` to that separate clean checkout root. Set `DOCKER_HOST` to the trusted local Unix socket URI and qualify the [existing grader image](#compare-implementation-teams) first. Reuse the private directory above.

```bash
uv run python -m interfaces.shuttle_pairs prepare "$private/cells" "$build" --register > "$private/index.json"
uv run python -m interfaces.shuttle_pairs audit "$private/cells" > "$private/rehearsal.json"
uv run python -m interfaces.shuttle_pairs collect "$private/cells" > "$private/empty.json"
```

Preparation stages only the pinned runtime files, overrides the four roles in each private configuration and checks the actual launcher. The unmodified brief and supplement stay outside the six-file starter. The TypeScript resolver uses the separate build's dependencies. Omit `--register` to skip Docker and store creation. With registration, expect six new named legacy Docker volumes, six private SQLite homes and twelve saved planning statuses. Audit verifies those exports against the prepared inputs. Empty collection must have no measured runs and no comparable pairs. Keep the index private. After rehearsal, retire only owned resources identified in that index once all processes have stopped. Never reuse a rehearsal for live delivery.

#### Collect private evidence

Use a fresh controlled host and the independent review issuer and runtime prerequisites from the pinned release’s `documentation/ai-runner.md` for actual observations. Each run needs the exact released procedures, isolated credentials, independent usage capture, separately reviewed checker and verified budget controls. Keep the hidden grader on the evaluator side. Do not copy the full build checkout into participant access. The operator must verify source authenticity, role attribution and completeness against original runner exports and client or provider records. A digest only detects changes relative to the supplied ledger. The collector does not install these integrations or authenticate issuers.

For position N, retain the prepared `N/manifest.json`, project with the submitted Git object and a private `N.json` ledger. Use the same names under the collection root for all twelve positions. See [accounting](../tests/evals_runner/src/domain/shuttle_pairs.py), [collection](../tests/evals_runner/src/infrastructure/shuttle_pairs.py) and the [partial-run example](../tests/evals_runner/tests/functional/test_shuttle_pairs.py).

- Supply `binding` with run, base, manifest_sha256 and, when available, plan and head. Repeat it on every normalized export and receipt. Supply state partial, failed, ready or accepted, boolean closed, inventory and export_sha256. Each inventory entry carries the actual session id, unique attempt, assigned role and measured seconds. Preserve all corrections and failed calls. Set closed only after the external inventory reconciles.
- Record elapsed_seconds from first participant start to verified handoff or failure, waiting_seconds as the union of human-only blocking intervals, human_actions and fixes. Keep active time separate from summed agent time. Preserve phase timestamps, correction evidence and acceptance time privately.
- For completed single-turn CLI invocations, keep one JSONL trace per root in `N/traces/` and the stopped isolated client home in `N/codex-home/` with its original rollout paths. The optional extractor reads linked threads and checks per-response totals. It requires independently assigned roles and times in the ledger. Use an independently verified normalized export for SDK work, failed or resumed turns, charges and any missing attribution. Keep these records private.
- A normalized `N/export.json` contains binding, source client-export or provider-export and sessions. Each session repeats id, attempt, role and seconds, with observed model and effort, boolean complete, optional decimal strings charge_usd and subscription_units, and responses. Each response records id, input, cached, output, cache_write and optional reasoning. Count input and output once. Never add nested categories again. Preserve disputed raw records, pause and withhold unsupported totals.
- For ready or accepted work, supply audit_sha256 and a bound independent `N/audit.json` containing assessment_sha256 and receipts keyed by name with SHA-256 values. Supply one bound JSON file per name. Human decisions use the two [case keys and questions](../tests/evals/cases/workflows/shuttle/case.json) and authentic answers. Other receipts carry kind, source, target and confirmed. Bind independent plan-review and human approval to plan, independent final-review to the Git tree, runner ready and later human acceptance to HEAD. Use the separate [assessment form](../tests/evals_runner/src/infrastructure/delivery_review.py) for the run and HEAD, with the original workflow brief and supplement. Retain the independent reviewer's private evidence.

Example paths below assume real, privately collected evidence. No live evidence was available during qualification. Save the verified export digest in the ledger before collection. Never overwrite an existing export or replace an ambiguous attempt.

```bash
uv run python -m interfaces.shuttle_pairs extract "$evidence/1.json" > "$private/client-export.json"
uv run python -m interfaces.shuttle_pairs collect "$evidence" > "$private/usage.json"
uv run python -m interfaces.shuttle_pairs collect "$evidence" --recheck > "$private/comparison.json"
```

Only `--recheck` replays submitted commits with the pinned Docker grader and enables quality-matched savings. Per-session charges, subscription units and Standard API estimates remain separate. A failed gate excludes that pair from savings. Report the failure, known partial costs and missing evidence separately. The TypeScript comparison subtotal cannot resolve disputed claims. Never import these observations through the legacy workflow importer.

## Add a case

Create `tests/evals/cases/decisions/<skill-name>/<case-name>.json` or use the reserved suite `rules`. Follow the [planning example](../tests/evals/cases/decisions/define-task/integration-order.json). Add data only. Keep the concrete task and expected outcomes together.

- `prompt` describes the question, output fields, value types, ordering and citation conventions without supplying the answers.
- `sources` maps simple `.txt` filenames to synthetic English source text. The participant sees the files under `sources/`.
- `checks` lists unique labels in `name`, a positive integer `weight`, a boolean `critical` flag and an `expected` object. Assign each field to exactly one check. Total 100 points with at least one critical check. Group fields that must be correct together, such as a measurement and its unit.

See [test maintenance](../tests/AGENTS.md#maintain-evaluation-cases) for checking a changed catalog or retiring a case.

The [grader](../tests/evals_runner/src/domain/benchmark.py) asks every participant to use an available matching project skill and return one JSON object. Only the invocation prefix can differ across conditions. Values, types, array order and exact citation locations count. Missing fields lose the affected checks, even for an expected null. Invalid JSON, duplicate keys, unexpected fields and blank completed answers score zero. Check labels, weights and keys stay outside the participant workspace.
