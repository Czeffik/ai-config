# Local review examples

These records use synthetic values from the local Java policy cases. See the operator guide for approval and reporting. [Run a local Java experiment](ai-runner.md#run-a-local-java-experiment)

## Save-count finding and recheck

In this synthetic code review, the author already supplied the save-count assertion. The reviewer's confirmation matches the author's standing criterion and independently rechecks it on the checked candidate. The workflow retains the finding, records the attributed response as `declined` and resolves the comment without an extra author turn.

```json
{
  "findings": [
    {
      "id": "save-count",
      "duplicateKey": "once",
      "location": "test/LostResponseTest.java",
      "rule": "Keep retry evidence easy to inspect.",
      "trigger": "Retry the same purchase after a lost response.",
      "consequence": "A missed extra save is harder to diagnose.",
      "evidence": "The candidate adds a retry guard before saving. Check the save count on this path.",
      "issue": "Check that retry saved only once.",
      "fix": "Add a one-save assertion if the retry probe lacks one.",
      "verification": "Inspect the assertion and run the test main.",
      "kind": "credible-risk",
      "severity": "minor",
      "priority": "should-fix",
      "basis": "bounded-harm",
      "support": null,
      "milestone": "inspection",
      "milestoneReason": "The clerk needs clear retry evidence."
    }
  ],
  "risks": [],
  "confirmations": [
    {
      "id": "save-count",
      "authorAttemptId": "implementer.retry",
      "criterionId": "already-counted",
      "evidence": "The checked LostResponseTest asserts one save and reports passing."
    }
  ],
  "rechecks": [
    {
      "id": "save-count",
      "decision": "resolved",
      "evidence": "The checked retry assertion confirms one save.",
      "verification": "Inspected the supplied diff and passing check output."
    }
  ]
}
```

```json
{
  "id": "save-count",
  "decision": "declined",
  "evidence": "LostResponseTest asserts that saveCount() == 1.",
  "verification": "Run the retry probe and inspect its assertion."
}
```

## Private demonstration decision

This illustrative private decision record shows the complete shape for a flat Java demonstration. References are shortened example values. The actual record preserves the exact reviewed plan object and runner-derived references.

```json
{
  "choice": "demonstration",
  "plan": {
    "goal": "Retry the same purchase without saving twice.",
    "acceptanceCriteria": ["A retried charge saves once."],
    "solution": "Keep the first charge when its request key repeats.",
    "tasks": [
      {
        "id": "retry",
        "summary": "Implement and check the agreed retry flow",
        "files": ["src/RetryLedger.java", "test/LostResponseTest.java"],
        "contextFiles": [],
        "dependsOn": []
      }
    ],
    "tests": ["Run RetryLedgerTest and LostResponseTest."],
    "objective": {
      "user": "Counter clerk",
      "hypothesis": "Retrying a charge preserves the prior result.",
      "observableSuccess": "A retried charge saves once.",
      "failureCost": "The clerk could pay twice.",
      "minimumEvidence": "The retry probe asserts one save.",
      "mandatoryConstraints": ["Preserve the existing test assertions."],
      "authorizedMilestone": "Inspection"
    },
    "releaseOnly": [
      {
        "duplicateKey": "release-audit",
        "rule": "Audit persistent storage before release.",
        "reason": "The audit is required for release after the offline demo."
      }
    ],
    "demonstration": "Inspect the retry probe in offline Docker."
  },
  "planRef": "plan:example",
  "baselineRef": "files:example",
  "scope": "Inspect the retry probe in offline Docker.",
  "exclusions": [
    {
      "duplicateKey": "release-audit",
      "rule": "Audit persistent storage before release.",
      "reason": "The audit is required for release after the offline demo."
    }
  ]
}
```
