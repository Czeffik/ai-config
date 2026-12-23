# Maintaining verify-change

A successful command can skip the condition the user needs verified. Keep each result tied to the requested revision, pending edits, environment and actual assertions. A useful report preserves failures and names evidence gaps while leaving the target and expected results intact. [Testing standards](../../rules/testing.md)

- A good change uses the filter case to show how an empty selection leaves one criterion unverified while a failed assertion remains conclusive. [Filter-run case](../../tests/evals/cases/decisions/verify-change/filter-run.json)
- A bad change lets a later run that skips the failing case erase the failure or regenerates expected outputs from the behavior under test.
