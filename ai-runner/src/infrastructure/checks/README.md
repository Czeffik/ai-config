# Offline checks

Call `OfflineChecker.run` once after winning the application's durable effect
start. Inject a trusted `CheckerAuthority` that independently loads the full
executing start, exact historical reservation and currently approved owner,
profile and digest. Use `checkerProfileDigest` for the canonical profile
fingerprint. The source verifies the live run, plan and model termination. The
adapter compares all of the supplied start and approval identities before
opening Docker. Supply the files and modes from the runner-owned materialized
Git tree. The archive accepts regular files with modes `100644` and `100755`,
USTAR paths and up to 64 MiB total.

Configure the checker with absolute Docker CLI and local Unix socket paths and
reviewed harness manifests. `harnessDigest` covers the manifest, container
policy and fixed commands, including the file reader. Pin a reviewed Linux
image with the fixed Node, npm, shell, tar and environment utilities, the
reviewed probe executable, and zero declared volumes. The checker uses
separate ephemeral copies for the required `npm test` and reviewed behavioral
probe. The exact candidate's root `package.json` must contain a nonblank
`scripts.test` command before the checker opens Docker. The fixed npm launcher
checks the extracted manifest against the verified byte digest, uses the
candidate root as its working directory and pins npm settings that govern script
execution and package selection. It runs `npm test` with separate diagnostic
pipes and reports its completed exit on the reserved output stream. The host
compares that observation with the Docker CLI exit and inspected container
state. The receipt's exit belongs to npm. The probe has its own stdout digest
and bounded exit witness, issued only after its fixed process starts and exits.
The host compares the witness with the Docker CLI result. A launch or bootstrap
failure leaves the relevant exit unverified. After the probe assertion passes,
an independent process under a different
unprivileged identity opens the exact approved path in the probe copy and
streams the regular file's bounded bytes for hashing on the host. The path
must be readable by the observer. The reader rejects links and unsafe file
types. A missing or unreadable artifact yields no observed file digest.
A failed probe also leaves the artifact unobserved.

The result exposes bounded assertion and reproduction metadata. Keep it private.
Record an observed machine receipt through the ordinary or sync completion
path with the actual application observation version. A blocked result carries
no receipt. Preserve an uncertain checker effect for reconciliation. The adapter
returns exact container IDs when available and deterministic names derived from
the bound effect identity. A successful scoped absence check confirms cleanup. A bounded cleanup allowance
does not extend the check deadline. Expiry or cancellation during cleanup
blocks the receipt. The caller owns durable settlement and recovery.

The Docker integration suite uses a preapproved local fixture image containing
Node, npm and Python. Python is used by the refund fixture. The bootstrap test
also uses the pinned Python-only base image. Set
`AI_RUNNER_CHECKS_SETUP_FAILURE_IMAGE` to use another reviewed local image
with shell and tar and an unavailable trusted Node executable. From the
repository root, choose the main fixture image by immutable ID and set
`AI_RUNNER_CHECKS_DOCKER_SOCKET` when the local daemon uses a non-default socket.
`AI_RUNNER_CHECKS_DOCKER_EXECUTABLE` can select an absolute CLI path.

```sh
AI_RUNNER_CHECKS_DOCKER=1 AI_RUNNER_CHECKS_IMAGE="$fixture_image_id" \
  npm --prefix ai-runner run test:docker
```

With Docker opt-in unset, the integration suite runs its local admission tests.

## Direct project gates

[The project adapter](project.ts) runs one approved setup or check request
against a runner-owned projection of the exact approved Git tree. The caller
holds exclusive custody of the private, mode-0700 source directory, verifies its
plain files, records the deterministic container name before launch and keeps
the reservation if execution is uncertain. Use separate projections and check
allocations for each effect. Only the trusted runner invokes this adapter.

The adapter uses the fixed local Docker executable and a local Unix socket.
The operating-system account locates the Desktop socket even when `HOME` points
to a test directory. Project inputs cannot select a daemon. The image must be
an already installed Linux image pinned by immutable ID with no declared
volumes. It supplies `/bin/sh`, `/usr/bin/env`, `/usr/bin/realpath` and the
executables used by the approved recipe. The adapter verifies the container
configuration before launch and verifies read-only source, private scratch,
seccomp, zero effective capabilities and no-new-privileges at startup. Commands
run as the unprivileged operator's numeric identity, without networking, at
`/candidate`, with private `HOME` and `TMPDIR` at `/scratch`. Direct scratch
writes or copy source there for build artifacts. Each command and probe starts
with empty scratch. Dependencies must already be in the approved image or
available from the approved read-only source. Setup output and caches do not
carry into later check containers.

Pin a separate assertion, synthetic stdin and expected stdout SHA-256 digest
in the approved recipe. The only supported probe is an owner-reviewed literal
`["/usr/local/bin/node", "-e", "<assertions>"]`. The runner adds Node permission
mode with read access to `/candidate` and no child process permission. Use
built-in modules and treat every candidate file as inert data. Never load or
evaluate candidate code in the probe. Review the literal itself for meaningful
assertions before approving it. A command's printed success and exit cannot
substitute for this separate observation. A matched digest establishes only
the approved assertion. It cannot prove anything about omitted coverage.

The host compares Docker's attached command exit with the inspected exit and hashes
the exact command and probe stdout streams. Pin both nonempty digests in the recipe under `commandDigest` and `expectedDigest`, respectively. It returns a bounded diagnostic with recognizable
credentials and control characters removed. The caller admits a check only when
its exit and probe exit are zero and both digests match the approval.
A blocked launch, exceeded deadline or output limit, cancellation or unverified
cleanup yields no usable result. The adapter removes and verifies the absence
of only its own container. Docker's private PID namespace terminates its child
processes when its init stops. If create may have reached the daemon without a
verifiable reply, preserve the reservation for inspection and reconcile by the
reserved name before making any new decision.
