<!-- runner:start review-scope-and-timing -->
# Review scope and timing

Assess each artifact separately. Obtain independent review if the user, project or selected skill explicitly requires it or any condition below applies.

- A public contract changes or existing data migrates.
- Plausible business interpretations materially change outcomes. Ask the user to settle choices left open by authoritative sources. Review against that decision.
- Incorrect behavior, design or integration decisions could materially affect users, security or recovery. Examples include boundary changes, access policies and retries risking duplicate effects.
- A plan assigns dependent tasks across implementers. Review shared contracts, order and integration ownership before handoff.

When independent review applies, use the [review criteria](review.md) for requirements and designs before dependent implementation, code after checks and before handoff, and maintained documents before others rely on them.

Otherwise, demonstrable self-checks suffice for low-risk, reversible local changes. Verify internal renames with the build and affected tests. Run corrected documentation commands when authorized and check output. If required checks fail or are unavailable, reassess risk, report gaps and leave verification open.
<!-- runner:end review-scope-and-timing -->
<!-- runner:require review.md if review -->
