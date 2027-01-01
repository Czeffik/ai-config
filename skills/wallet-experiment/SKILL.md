---
name: wallet-experiment
description: Prepare or repeat the matched Java Wallet workflow and model comparison. Preview both blocks with one original attempt per arm by default, then collect evidence for an explicitly authorized run.
disable-model-invocation: true
---

# Repeat the Java Wallet experiment

Run from the ai-config source checkout. In installed Codex, read the absolute source path on line one of the adjacent `SKILL.md.ai-config`. In Claude Code, resolve the installed `SKILL.md` symlink. Resolve the links and commands from that checkout.

## Prepare both blocks

Use the [evaluation tools](../../documentation/evaluations.md#run-evaluations) and the [Wallet experiment guide](../../documentation/java-evaluations.md#repeat-the-seven-wallet-configurations). Set `wallet_series` to a new directory outside Git and the system temporary tree with an existing parent under the operator's control. Keep live destinations there too. The helper creates an owner-only directory and writes `workflows.json`, `models.json` and a private `*.preview.json` for each block.

```bash
uv run tests/evals_runner/evaluate.py experiment prepare "$wallet_series"
```

Expect five Terra workflow attempts using plain, rules, standalone skills, one detail planner and two detail planners. Expect two more attempts using the two-planner task workflow with Sol and Astra. All settings request low effort and the unforced service tier. Pass `--rounds N` for N originals per arm in both blocks. The runner rotates each block's starting position by round. Retries are disabled. The helper checks the pinned starter commit, tree and task. It requires both plans to agree on their shared inputs, grader, price card and runtime. It starts no model sessions.

Inspect both plans and report their fingerprints, expected counts, requested settings, pinned images and budgets. The attempt cap is 1,800 seconds including approval. The standalone session or task call cap is 1,200 seconds, with a maximum of 20 task role starts. The fixed rates are for API-equivalent estimates. The runner cannot guarantee a token or currency cap.

## Execute and collect an authorized run

Use the [Wallet experiment guide](../../documentation/java-evaluations.md#authorize-a-separate-live-run) to qualify the trusted disposable host, client, launcher, pinned images and grader. On macOS, verify the standalone sandbox test in that guide, including both Java checks and local commits. Reprepare the plans in a fresh private directory on that host after qualification and inspect both fingerprints. Confirm that the existing authorization covers live model usage on that host. Verify both plan fingerprints before dispatch. Keep configuration, previews, worktrees, logs and assessment outside Git and outside participant inputs. Do not copy previous results or other arms' evidence into any participant session.

Run `evaluate.py experiment run` for each reviewed configuration with its own new destination and the plan's exact `--expect` fingerprint. The supplied workflows block requires a human to check the independently reviewed skills plan and type the displayed `reviewed` challenge. Leave this decision with the human. Only a ready plan reaches approval. Delegated task approval and human plan approval grant no release credit.

When explicitly measuring [operator assistance or delegated skills approval](../../documentation/java-evaluations.md#answer-planning-questions-during-an-attempt), apply the agreed policies to both private configurations and preview both again before dispatch. Use the named operator only for genuine business choices. Supply the decision and source through the experiment terminal, keeping the original outcome and revision in the same attempt. Report assistance, wait and cumulative usage separately from unaided results. Preserve stopped attempts and keep any later diagnostics separate.

Use the [independent assessment and collection procedure](../../documentation/java-evaluations.md#review-a-candidate-and-read-the-report) for each block. Keep stopped attempts and evidence gaps visible. Separate business scenarios, architecture rules, replay coverage and missing evidence from product and release outcomes. Report active time and fixed API-equivalent estimates with coverage and unknowns. One original per arm shows what happened in that run. It cannot establish a general workflow or model ranking.

Finish when both preview fingerprints and the attempt schedule are available, or, for an authorized run, both blocks have private reports with attempts, review status and unresolved evidence gaps. If blocked, report the exact block and the missing authorization, prerequisite or evidence.
