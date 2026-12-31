# Direct project gates

[The project adapter](project.ts) runs one approved setup or check request
against a runner-owned projection of the exact approved Git tree. The caller
holds exclusive custody of the private, mode-0700 source directory, verifies its
plain files, records the deterministic container name before launch and keeps
the reservation if execution is uncertain. Use separate projections and check
allocations for each effect. Only the trusted runner invokes this adapter.

Before dispatching a test drafter, implementer or corrector, the workflow uses
readiness to verify the local Docker prerequisites. The adapter limits both
Docker inspections by the approved timeout and uses a private client directory
that it removes before returning. Readiness issues a daemon information request
and an inspection of the pinned local image. It needs no projection, pulls no
image and creates no container. If a prerequisite cannot be verified, the
adapter returns a fixed reason for the stop. Each gate rechecks the same
prerequisites before creating its first container.

A typed `notStarted` outcome carries a fixed reason when a prerequisite fails
at launch or Docker is unavailable during the main reservation lookup. The
adapter can return it only before any create attempt and after client directory
cleanup. The caller verifies and removes the source projection before the
workflow can settle the reservation. A conflicting reservation, a failed probe
lookup after the main command, or uncertain creation or cleanup keeps the
reservation pending for inspection.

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
An exceeded deadline or output limit, cancellation or unverified cleanup during
execution yields no usable result. The adapter removes and verifies the absence
of only its own container. Docker's private PID namespace terminates its child
processes when its init stops. If create may have reached the daemon without a
verifiable reply, preserve the reservation for inspection and reconcile by the
reserved name before making any new decision.
