# ai-config improvements plan

23 December 2026 · Planning proposal for `define-task`, `implement-change` and `deliver-task`

The goal is to deliver the requested change sooner, with little user review or rework, at a predictable cost. Keep the quality gains from the first real tasks. Make routine decisions cheap to repeat and make unfinished work visible before handoff.

This document records the user's priorities and proposes experiments and repairs. It does not change policy, approve implementation or authorize paid runs.

## What success means

- **Delivery cost** — Target at most **USD 10 for each accepted task** in the two examples below, including planning, implementation, review, retries and corrections. Report any overrun per task. A cheap success elsewhere cannot offset it.
- **Coordination cost** — Reduce coordinator spend to **at most 10% of the measured baseline** for the same work. Count coordination performed by other roles too.
- **Quality and time** — Preserve agreed behavior, mandatory reviews, approvals and verification. Compare user minutes, elapsed time to acceptance, corrections and missed requirements against the baseline. A cheaper run that hands work back to the user misses the goal.
- **Reuse** — Each user owns a separate, concise repository of precedents. Initially the user reviews every change before it takes effect. An applicable ruling should settle the same decision quickly without another model deliberation.

## Evidence and limits

**User report, translated from Polish.** The workflow cost about USD 150 in one day. The user estimated that completing comparable work without it might have cost USD 10 while requiring much more personal time. Few corrections were needed. The daily figure has no verified breakdown by task or role. The alternative is an estimate. Neither provides a measured per-task baseline.

| Real task | What the user wanted | Proposed evidence for a repeatable comparison |
| --- | --- | --- |
| Full-stack data feature | Read additional database data, aggregate it and display the result in several places and formats. | Use a known dataset. Check the agreed calculation, empty and boundary cases, returned values and each presentation. Verify that formatting does not change the underlying result. |
| Page performance | Replace three page-specific endpoints with resource-based endpoints so the team can identify what to optimize. The user had already chosen the approach. | Under the same workload, compare page behavior, request counts, per-resource timings and total page latency. Demonstrate that the expensive resource can be identified. Report any regression. No speedup threshold was supplied. |

**Historical comparison.** Java Wallet run `2026-12-13-182245Z-76583cf4`, 13 December 2026 at 18:22:45 UTC, revision `3ec034a`, Codex CLI 0.177.4. Four medium-effort submissions passed automation. None passed all six independent product judgments. Both delegated teams missed the same invalid wallet history. All four had gaps in maintained tests and handoff.

The two delegated runs used Astra coordination, Luna implementers and Terra or Sol review. Coordination accounted for USD 3.58003840 of USD 3.98325876 combined, or **89.9%**. Together they cost 2.91 times as much and took 3.07 times as many participant seconds as the two solo runs. These are linked-session API estimates through submission, including corrections, excluding external assessment and grading. The OpenAI Standard short-context price basis was 29 November 2026, updated for Astra 6.3 on 13 December. Actual charges are unknown.

At that cost split, cutting coordinator spend by 90% leaves about **19.1% of total spend** if everything else stays constant. That is a 5.2-fold reduction overall. The experiment cannot isolate the effect of delegation or predict the user's costs. The later OpenAI defaults use Astra 6.3 with Sol 6.2 high for implementation and review.

**Candidate for a cheaper coordinator.** The 1,008 individual decision trials in run `2026-12-13-180922Z-950e51a9` used the same revision and client. With applicable instructions, Terra medium passed 29 of 30 cases for an estimated USD 0.343363. Astra medium passed 30 for USD 2.879317, or 8.39 times as much. Terra's one miss supplied the correct command names in order with arguments where the grader expected names alone. This makes Terra worth testing on bounded decisions. The cost ratio does not predict end-to-end coordination savings.

## Make each personal precedent useful

Shared rules set obligations. Project agreements supply local requirements. Personal precedents resolve recurring choices left open within those boundaries. This combines case-based reasoning with deterministic rules for reuse. A run log may contain thousands of observations without creating thousands of precedents.

**Admission test.** Every active entry should answer one recurring question, identify when the answer changes and give a short reason. Keep one-off decisions in task history. An agent may propose an addition, edit, generalization, merge or retirement. Show the user the exact change, newly covered cases, excluded cases and any conflicts. Only an approved revision becomes active. Never copy a private ruling to another user or expand project scope implicitly. Keep raw tickets, personal data and transcripts out of the collection.

### Choose the smallest set of facts that changes the answer

Start with a decision, then compare examples that should receive the same answer with a near miss that needs a different one. Change one fact at a time. Keep a field if changing it can alter the decision or make reuse unsafe. Drop incidental details such as ticket ID, component name or wording. Record the evidence for each fact with the current task. Treat an unknown value separately from a confirmed negative.

**Illustrative precedent for the first task, pending user review**

| Field | Example |
| --- | --- |
| Question and scope | Can several views in this project reuse one aggregate? |
| Required facts | Same metric definition, population and time window. Same access scope and freshness requirement. Only formatting varies. |
| Decision and reason | Reuse the authoritative aggregate and format it per view. This keeps the values consistent. |
| Boundary | A filtered subtotal, different permissions or unknown freshness requires a fresh decision. |
| Applicability | Owner-approved revision tied to the relevant project contract and rule versions. |

Use a comparison such as `same_access_scope = yes / no / unknown` instead of storing department names. A new view with a different label can reuse the ruling. A visually identical view limited to one department cannot inherit a company-wide total. Unknown permissions block reuse until checked.

### Apply a ruling during real work

1. **Identify the decision.** During planning, execution or review, check current instructions, mandatory rules and project agreements first. Resolve explicit rules directly. A precedent can never supply human authorization, evidence of a passing test or approval of a new revision.
2. **Look up candidates cheaply.** Select by user, scope and question. Normalize facts from existing project evidence once and reuse them. Evaluate only the predicates relevant to that decision. Avoid loading the whole repository or asking a model to assess every rule.
3. **Reuse a valid answer.** When all required facts are known, the governing versions still apply and matching precedents agree, return the decision locally. Record which revision was used and why. Identical normalized inputs under unchanged authority must give the same answer.
4. **Handle uncertainty.** If evidence is missing, inspect the smallest relevant source. If rules conflict, a precedent is stale or no answer fits, withhold automatic reuse. Continue independent work. Escalate unresolved material choices to the user. Similar cases can inform reasoning. Retrieval-augmented generation (RAG) can help find them, but similarity alone cannot authorize reuse.
5. **Improve from corrections.** Review false matches and missed opportunities. Add a distinguishing fact after an unsafe match. Remove an overly specific condition only after testing examples it would newly admit. Replay prior cases and previously unseen examples before asking the user to approve the change. Preserve superseded decisions as history.

Pilot one frequent decision family at a time, such as assignment size, review scope or test selection. First compare proposed answers with independently made decisions without affecting delivery. Then enable approved matches in the workflow and verify that they actually replace reasoning calls.

Measure the share of automatic answers that were correct and the share of eligible decisions actually reused. Inspect every unsafe match. Measure lookup time, classification cost, model calls avoided and user maintenance time. Prefer criteria that avoid the most repeated work after these costs. For example, check a cheap scope mismatch before reading source files to establish freshness.

## Reduce coordination work and measure what remains

The suspected costs are repeated discovery, long coordinator conversations, fresh agents rereading overlapping material and repeated integration or review. Measure these before changing defaults.

| Experiment | Change one factor | What would justify keeping it |
| --- | --- | --- |
| Cheaper coordination | Keep the team and task fixed. Try a lower-cost coordinator or lower effort separately. Escalate only unresolved consequential decisions to a stronger model. | Savings survive escalation, retries and independent grading. |
| Short, explicit handoffs | Give each independent task bounded inputs and a checkable output. Let the next task consume it directly. The coordinator handles dependencies, disagreements and integration. | A fresh session can continue correctly without replaying the conversation. Repeated input and coordinator turns fall. |
| Fewer handoffs | Compare one owner for a coherent change with separate workers for genuinely independent results. Keep required independent review. | Total work falls without delaying independent work, missing checks or increasing user intervention. |
| Precedent reuse | Compare the same workflow with lookup disabled and enabled. Include the cost of extracting facts and reviewing proposals. | Repeated decisions cost less, and near misses still trigger investigation. |

**Proposed handoff contract.** Supply the goal, applicable decisions, source and base revisions, allowed scope, prerequisites and expected checks. Return the result location and revision, observed outcomes, unverified criteria and next dependency. Keep detailed logs available on demand. A task boundary need not create another agent. Before reuse, check that the inputs supporting the output are still current.

| Producer | Output | Consumer |
| --- | --- | --- |
| Full-stack planning | Aggregate definition, response contract and worked examples | Backend and UI owners can test the calculation and formatting independently against the same examples. |
| Backend and UI implementation | Tested data response and each rendered format | Integration checks the same value from the database through to every view. |
| Performance investigation | Reproducible workload, request timings and a map from the three endpoints to resources | Implementation changes the endpoints and callers, preserving agreed behavior. |
| Endpoint implementation | Revised resource contracts and instrumented request path | Verification replays the workload and locates the remaining bottleneck or reports insufficient evidence. |

Preserve domain verification before real integrations where applicable. Reopen an agreed technical approach only on concrete conflicting evidence.

### Measure the tenfold reduction

Freeze the control after the acceptance repairs, before changing models, delegation or precedent lookup. Record the workflow revision, team, model settings, client and prices. Use the same starting project revision, workload, acceptance criteria and user decisions for each variant. Keep any measurements taken before repairs separate so that the cost of the repairs stays visible.

Record actual model, effort, fresh and cached input, output, tool usage, retries, cost and elapsed time per phase and role. Count each call once in the total. For the coordination subtotal, count planning, dispatch, integration management and handoff regardless of role. As a conservative convention, charge an inseparable mixed call fully to coordination in every variant. Report that share separately.

For each task, divide all coordination spend across attempts by the number of accepted results. Compare that figure with the control. Repeat for total spend and check each delivery against USD 10 including its failed attempts. Zero acceptances leave cost per acceptance undefined. Separate actual charges from estimates and flag missing usage.

Reserve budget for verification and corrections before dispatch. Include outstanding parallel work. If the next step would exceed the remaining allowance, stop at a recoverable checkpoint and report the gap. A hard cap requires enforceable spending limits or bounded calls with reliable prices. Where those controls are unavailable, label the limit advisory and report any unverified spend.

## Repair workflow failures

The 23 December 2026 audit of revision `e48b96c` combined instruction review with ten additional offline probes using temporary Git repositories, SQLite, scripted actors and a Docker stand-in. The 170 existing regression tests passed, including three workflow tests. The probes exposed gaps beyond that coverage. Persistence across real containers remained unverified.

| Priority and owner | Failure or risk | Regression scenario and required outcome |
| --- | --- | --- |
| First · Delivery | One reviewed commit allowed a partial result to reach human review. The CLI trusts reported coverage. | Approve refunds and an audit log. Implement only refunds. Block readiness until every agreed outcome has evidence on the delivered revision or the user explicitly changes scope. |
| First · Planning and delivery | Replanning cleared an unanswered question and active assignments. An unchanged plan could not be reviewed again after clarification. | After replanning and resuming, keep the question visible and block dependent approvals and assignments until answered or explicitly withdrawn. Preserve unaffected work and valid evidence. A confirming answer must resume the unchanged approved plan. A changed plan requires fresh review and approval. |
| First · Delivery | Correcting a walkthrough or a plan example could require an unrelated implementation commit. | Replace a walkthrough on the same verified commit and request fresh acceptance. After a plan-only commit, reassess existing work against the newly approved plan and reverify. An initial plan alone must still fail. |
| First · Implementation and review | Tests and code can share a mistaken assumption. A passing command can hide missing assertions or skipped cases. | Inspect what ran and what it proved. In Java Wallet, replay a refunded cent with zero balance and no active payments. Expect `storage-error` and exit 2. Confirm the maintained architecture test catches a cycle between packages in the same layer. |
| Next · Planning | Updating the parent initiative and its refinement conflicted with the one-file plan review. A local plan could be absent from a new worktree. | Define when both documents are synchronized. Verify the approved source version is available to a fresh session and mark exactly which prior evidence remains applicable. |
| Next · Integration | A test passed only with an unrelated staged user edit. | Test, review and commit the same isolated tree. Preserve the user's files and staging. Check the resulting commit. |
| Next · Coordination | Resume exposed worker names and paths without the full assignment. Reused names collided with preserved worktrees. Role mappings can diverge. | Restore scope, dependencies, expected evidence and return status. Use distinct assignment identities. Test different nested role settings and verify the effective model and effort. |
| Next · Recovery | Status requested a writer lock even when committed data was readable. | Hold a writer reservation. Read the last committed checkpoint and its matching history consistently. Also test interrupted registration and recovery with real containers. |

## Proposed order of work

1. **Prepare the comparison.** The evaluation owner prepares both representative tasks, agreed examples and independent grading. First validate cost attribution using offline records with mixed roles, failed attempts and missing usage. Keep paid comparisons separate from offline checks.
2. **Protect acceptance.** Workflow owners turn the first four failures into regression cases and repair them. In parallel, the user and a planning agent can curate a small set of approved precedents, near misses and conflicts without changing live decisions.
3. **Compare one change at a time.** Freeze and measure the repaired control, then have the evaluation owner run the approved variants against the same cases. The coordinator integrates only changes that preserve acceptance. Address the remaining recovery and handoff gaps before relying on interrupted runs.
4. **Test both complete paths.** Compare `define-task` followed by `implement-change` in a fresh session with `deliver-task`. Start from an incomplete brief without listing the missing decisions. Revise the plan, interrupt after a commit, resume, omit one required result deliberately and request a walkthrough-only correction. Verify that the team catches the omission before handoff.

Before changing defaults, report both cost targets separately for each task, independent acceptance, user time, corrections, reuse errors and unresolved gaps. The coordinator model, storage format, matching criteria and any future relaxation of user review remain open. No repository rewrite is a prerequisite for the first comparison.
