# Card delivery and handoff

Extend this area for card selection, blocking questions, correction obligations, integration proofs and handoff. Keep assignment of effect slots in `coordination` and the classification of findings in `review`.

Select from current dependencies and worker facts. A stopped blocked card can leave independent work eligible. A later failed check can trigger a correction that still owes a recheck of earlier findings. Never infer the latest trigger from the presence of a recheck ID. Require fresh evidence for the corrected tree. Readiness leaves acceptance to the owner.

Exercise [scheduling](../../../tests/unit/delivery/scheduling.test.ts) and the [correction ledger](../../../tests/unit/delivery/correction-ledger.test.ts). Assert stale subjects and missing rechecks prevent commit.

## Select an offline JVM recipe

[The prelaunch decision](jvm-selection.ts) takes recipes from the approved card or stage and compares them with fresh observations of the expected tree or HEAD. The observer enumerates every discovered build root and tool before looking up an approval. Supply the verified digests of all applicable build inputs, including newly discovered descriptors and configuration. Discovery must account for each conventional descriptor in those inputs. Report verified same-tool module descriptors as paths relative to their owning root using `moduleDescriptors`. A Maven POM or Gradle build script in a descendant directory can be a module when the observer verifies that relationship. A nested Gradle settings file identifies a separate root.

For each discovered tool, report every conventional wrapper file's digest and Git mode or confirmed absence, plus the independently verified wrapper distribution where present. The selector reconciles those facts with the paths and digests observed in the project inputs before considering a recipe. Wrapper files at undiscovered roots and inconsistencies about a file's presence or content block selection. Supply installed platform, image, harness, fixture and artifact identities from the checker environment for the provisioned snapshot.

For example, Maven and Gradle in the same root require an explicit approved recipe ID. A Gradle wrapper missing its jar rejects even if a distribution recipe is available. If two roots are observed, specifying a recipe still leaves the project ambiguous. A selected result provides the exact approved argv and working root for the caller's separate launch decision.

Seal the parsed v1 [provision manifest](../jvm-contracts.ts) with `canonicalJvmProvision`. It omits `pins.dependencySnapshotDigest`, sorts object keys in JavaScript string order, keeps array order, and emits compact JSON. Hash the UTF-8 bytes with SHA-256, return the lowercase hex to `selectJvmRecipe`, and store it with the `sha256:` prefix. All remaining pins, inputs, origins and inventory entries contribute to the seal. Compare each observed installed artifact to its sealed path and digest before using the recipe. A changed input set requires a new seal and approval.

From `ai-runner`, run `./node_modules/.bin/vitest run tests/unit/delivery/jvm-selection.test.ts tests/unit/delivery/jvm-receipts.test.ts`. The cases supply independent facts and check that stale inputs fail before selection and each required recipe has a separate current passing receipt.

## Preview and verify JVM source blobs

[Source blob preparation](jvm-provision.ts) compares a claimed v1 manifest with current independently approved authority, the scoped upstream map and observations of the exact input revision. Read these facts through trusted application custody. The project observer supplies all input paths and their content digests and the observed `pins` fields, omitting `dependencySnapshotDigest`. Seal the authority, map and source pins as compact UTF-8 JSON with recursively sorted keys and arrays in their original order. Hash with SHA-256 and encode digests with the `sha256:` prefix. The manifest seal uses the existing `canonicalJvmProvision` encoding.

[Upstream records](jvm-provision-authority.ts) give each inventory ID one classification. Supply reviewed base URLs with a trailing slash and exact artifact paths relative to those bases. Maven coordinates include the group, artifact, exact version, extension and classifier when used. For other upstreams, approve the repository's release layout independently of the manifest. Derive a complete path from the reviewed name, version and asset using a named version directory, a version directory with an optional tag prefix and asset subdirectory, or a filename containing the version. A version-directory layout binds one exact `releaseName` at its repository base. For example, a Temurin binding with prefix `jdk-` derives `jdk-21.0.5+11/archive.tar` for the Temurin release `21.0.5+11`. A different version or a rolling path such as `latest/download/` anywhere in the release base or artifact path stops preparation. Keep derived cache seeds in the reviewed inventory and restrict blob collection to fetched entries. For example, two Maven artifacts with distinct coordinates can legitimately share one content digest and length. Preview lists that content once and fixes the source using inventory ID order. A changed length, path alias or conflicting coordinate stops preparation.

Supply exactly one scoped observation per reviewed source digest. Confirmed absence permits preview to list the object as missing. Existing objects require independently measured bytes and digest. Unknown custody and corrupted content stop processing. Preview binds the exact authority, revision, full collection and missing objects. Verification requires every source blob to be present. Both are read-only source evidence. Owner authorization, guarded claim and atomic publication belong to the separate publication operation. Checker readiness requires separate verification of the resulting caches and image.

From `ai-runner`, run `./node_modules/.bin/vitest run tests/unit/delivery/jvm-provision.test.ts --maxWorkers=1`.

## Admit missing JVM source transfers

Install [the transfer stage](jvm-transfer.ts) only in the trusted publication stager. The winning callback supplies a one-use grant for the exact live claim and a guarded reader for the durable claim under both unique keys. Consume the grant before any JVM source observation. The writer refuses cloned claims and keeps the grant spent after uncertainty. Pass the original grant and any stage context through to collection assembly. Open a transfer sink only from the admitted single-blob effect. Reload approval, destination, source inputs and the retained preview before sending. Recompute the sealed preview and ordered collection, including the same plan, input revision, full usage and missing list. Use independent, fixed canonical HTTPS prefixes ending in a slash. A missing blob must match one prefix on complete path segments. An approved Maven artifact under `/maven2/` cannot use a different host, port or sibling path.

Send each missing digest once, in preview order, within the earliest source, claim or approval deadline. A verified existing blob uses no transfer. Keep the original source store separate from private staging so a download leaves the observed missing set unchanged. Recheck after each result, including the last, before handing off to collection assembly. For example, another writer filling a missing source path changes the preview and holds the original claim. An uncertain transfer leaves the claim held and the sink responsible for quarantine. Complete inventory verification and sealing belong to the separate collection stage.

From `ai-runner`, run `./node_modules/.bin/vitest run tests/unit/delivery/jvm-transfer.test.ts --maxWorkers=1`. The in-memory ports exercise competing wrappers sharing one live grant, cloned claims, uncertain results, deduplication and changed authority between blobs.

## Verify the JVM card chain

[Chain validation](links.ts) reads the intent, reviewed subject, exact settled check attempt and receipt for every recipe through `IntegrationLookup.jvmCardProof`. Supply them from trusted custody along with an independent Git observation. For example, a historical card checked tree B using parent A. Its commit C must have tree B and A as its only parent. Use the retained metadata for A from sealing. The current task tip can advance without changing that history.

For [commit preparation](evidence.ts), verify the live reviewed candidate and task tip at A. Compare the current reviewed subject to the build seal from that same independent candidate proof and store `jvmProof.git.build` with the pending proof. For [recovery](recovery.ts), read `{ proof, jvmBuild }` from that durable JVM record and use `recover` mode to verify that the task tip is the clean observed child C. The original intent, reviewed subject, attempts and receipts must agree with the exact prepared seal, including its source and generation. A missing or divergent seal or observation holds the pending link. Recovery records the observed child and leaves Git untouched.

Both commands require the [trusted approval reader](approval.ts) for JVM plans. It must verify the same complete plan state and expected run version as the effect snapshot. For example, an approval at a later run version requires fresh effect facts even if the plan is identical. The writer compares the verified approval, run version and state and rechecks the supplied Git proof in the guarded write. If the run advances after the read, the write conflicts.

From `ai-runner`, run `./node_modules/.bin/vitest run tests/unit/delivery/jvm-links.test.ts tests/unit/delivery/jvm-commit.test.ts` to check the chain and the guarded command decisions.

## Single-request relay authority

[Relay admission](relay-admission.ts) consumes a previously authorized hold for a single upstream request. Supply the verified current attempt and authenticated capability independently from the request. Include settled usage across every revision and all other open holds for both allocations. For example, a retry needs its own request identity and funded hold even when the previous operation timed out. A subscription, estimated amount or an unresolved effect cannot supply spending authority.

The compare-and-swap port must recheck the complete snapshot, time and uniqueness before durably recording consumption. Only a fresh authorized result permits a send. Preserve uncertain writes for inspection. Run the [in-memory dispatch cases](../../../tests/unit/delivery/relay-admission.test.ts) before connecting an adapter.

## Subscription admission

[The subscription decision](subscription.ts) returns a redacted diagnostic for a version 1 subscription-only policy. Even matching claims of eligibility and available quota cannot authorize a session. The current SDK lacks independent proof of isolated sign-in, a provider block on paid usage for every request and retry, and settlement under the same entitlement. Keep the metered route separate. A mode, account, entitlement or limit change requires fresh independent review and owner approval. Preserve any unresolved hold and reconcile the same attempt. Run [the denial cases](../../../tests/unit/delivery/subscription.test.ts) before changing these checks.

## JVM handoff

For [readiness and acceptance](finish.ts), read the current verification from the trusted owner of the stage evidence. Revalidate the exact record and current pointer, plan approval, run version, phase, authenticated authority and clean task checkout. For example, a new commit with an identical tree still invalidates readiness. A human must approve this exact receipt at the ready version. Never construct a decision from the request or the ready record. Check reviewer independence against a fresh contributor inventory that includes the verified chain authors. Compare all these observations in the guarded write and return a conflict on movement.

Run [the decision cases](../../../tests/unit/delivery/jvm-finish.test.ts), [ordinary handoff](../../../tests/unit/coordination/jvm-ordinary-finish.test.ts) and [post-sync handoff](../../../tests/unit/conflicts/jvm-sync-finish.test.ts) before connecting the storage and Git adapters.

## JVM worker reservation and claim

[Reservation](authorization.ts) and [claim registration](claim.ts) require the current approval and verified history plus an independent observation of the clean task checkout at the expected run version, repository, branch and commit. At registration read the current pending slot for the card and the worker checkout under trusted custody. For example, an earlier generation may still have the same commit but cannot register the claim. Both guarded writers recheck authority, approval, version and Git custody. Run [the JVM claim cases](../../../tests/unit/delivery/jvm-claim.test.ts) before connecting a storage adapter.

## JVM execution questions

[Asking](questions.ts) and [recovering a blocker](blocker-recovery.ts) require verified approval, run version, current clean task HEAD, historical proof and the exact blocker generation. Compare the registered worker reservation again at recovery. [Answering](answers.ts) requires the independently observed open question and stopped workers at the same version. A clarification releases only that generation. An integrated card requires replanning. Changed requirements invalidate the old plan and require a reviewed, newly approved replacement. Authenticated retries return their original event. Run [the JVM question tests](../../../tests/unit/delivery/jvm-questions.test.ts).
