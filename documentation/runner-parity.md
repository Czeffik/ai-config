# Legacy runner parity fixtures

These synthetic observations preserve behavior of the Python/Docker runner at
`86a64f09254a415a2f90b835dcef5b4f2af6acbe`. They give the TypeScript delivery a
reviewable baseline for decisions that should remain compatible. They are not
production run data, evaluation measurements, or evidence that a new runtime
already has parity.

From the repository root, with Python 3, verify the checked-in fixtures offline:

```sh
python3 -B tests/runner-contract/verify.py
python3 -B tests/runner-contract/test_verify.py
python3 -B tests/runner-contract/test_capture_support.py
```

The first command validates fixture digests and canonical snapshot bytes, checks
rollback, and verifies that a deliberately altered result is rejected. The
second exercises comparisons including a missing observation and a changed exit
code. The third checks candidate selection and event ownership for two runs.
These commands do not start a runner or read a live run.

To regenerate observations for comparison, use a **clean, pinned legacy
checkout** and an empty directory outside both checkouts. The source must still
contain the legacy `ai-runner` launcher. For example, from this repository root:

```sh
python3 -B tests/runner-contract/replay.py --source /path/to/clean-legacy-checkout --output /tmp/runner-contract-observations
python3 -B tests/runner-contract/verify.py --actual /tmp/runner-contract-observations
```

Replace the source path and choose a new or empty output directory. Replay uses
synthetic Git repositories, a temporary home, fixed Git dates, a private SQLite
file and a Docker stub. It does not use a model, live credentials, or the legacy
Docker volume. It serializes two concurrent test inputs to make the observations
repeatable; the existing Docker workflow exercises the original concurrent
scenarios. Inspect a mismatch before deciding whether it is a regression. The
placeholder `<FIXTURE>` represents the disposable repository root,
`<UTC>` a clock reading, and `<OBJECT_n>` an opaque Git or
snapshot identifier; repeated identifiers retain the same placeholder within a
scenario. Exact snapshot reference compatibility is checked separately using
fixed canonical inputs, including Unicode, numeric-looking keys and numbers.

Each E scenario creates a synthetic primary repository, configures a fixture-only
Git identity, commits its README and adds an unrelated untracked file. Scenario
setup and actions also create or edit fixture files, stage changes and create
commits and linked worktrees directly through Git; some inspect or adjust the
disposable SQLite state to simulate interruptions. The interrupted-claim scenario also invokes the legacy `run.sh claim` adapter
directly before creating the worker worktree. These operations are not CLI
transcript entries. Their scripts are the pinned legacy
`tests/evals_runner/tests/functional/test_pipeline_e2e.py` and
`tests/runner-contract/capture_questions.py`. The transcript records the caller's `cwd` separately from
the selected run's integration worktree and its staged index. `candidate_tree`
is null when there is no selected existing integration worktree; an empty list
means an existing index has no entries. Each ordered event includes its run ID.

Capture used Python 3.9.6 and Apple Git 2.54.0; output from other versions may
need investigation. The manifest names fixture files, their digests, scenario coverage and permitted
synthetic effects. Workflow records retain command arguments, stdin, exit code,
stdout, stderr, ordered events, state and staged candidate trees, with file modes and base64-encoded bytes. The interrupted
write fixture exercises the legacy transaction with an in-memory database and a
failing event insert. Its rollback is an observed legacy result, not a claim
about the new store. The original E scenarios and historical evaluation rubrics
are unchanged.

The launcher now lives at `bin/ai-runner`; the historical root-level path is an
intentional difference. Workflow recovery detects this input change and directs
the operator to the original committed evaluation source. The approved delivery
also changes storage to private host-local SQLite and automation. Those differences require explicit tests
and must not be reported as parity regressions merely because legacy output or
storage differs. Legacy check and review strings are observations, not trusted
receipts for the new runner. Before implementing each later behavior, add its
first failing comparison or behavior test, state the intended difference where
applicable, and keep each committed increment green. Exact matching is appropriate
only for declared compatible output; this fixture set alone does not establish
security, correctness under concurrency, or complete new-runtime parity.
