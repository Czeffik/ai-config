# Model selection

Test role, tier and effort resolution on supplied configuration using the [unit guide](../AGENTS.md). Keep provider calls, installed credentials and CLI rendering outside this suite.

To test precedence, set a role effort different from the inherited effort and assert the resolved choice and source. Deriving the expected value with the resolver would hide precedence errors. Keep historical preview comparisons separate from synthetic overrides.

Clone the relevant configuration before changing defaults or aliases. Discard the clone afterwards and leave the shared model file and recorded previews untouched.
