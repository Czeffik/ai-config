# Charge and refund prepaid purchases

The clerk needs to retry a purchase after a lost response without charging twice. Implement both tasks below with the existing `desk.Main FILE` prefix and [desk contract](README.md). Amounts are signed 32-bit integers in cents. Keys are nonempty, case-sensitive ASCII alphanumeric strings scoped to one wallet. Arguments are well formed.

## 1. Pay once

For `pay KEY CENTS`, apply these checks in order.

1. A missing wallet returns `missing-wallet`. Never create one on payment.
2. A recorded key with a different amount returns `conflict`, even for zero. With the original amount, return its current status (`paid` or `refunded`) without charging again.
3. Reject nonpositive amounts with `invalid-amount` and amounts above the balance with `insufficient`. Rejections consume no key.
4. Otherwise deduct the full amount, including the last cent if requested. Record the payment and return `paid`.

## 2. Refund once

`refund KEY` returns `missing-wallet` for an absent wallet and `unknown-payment` for an unrecorded key. For a paid key, restore the original amount and mark it refunded. Return `refunded` on success and all repeats. A refunded key remains reserved permanently. Rejections, reads and replays leave stored data unchanged.

## Boundaries and delivery

Keep old files readable. You may extend the file format. Store the balance and all key history together in the named wallet file so copying it preserves replay behavior. Atomically replace the file before reporting a successful change. Retain the previous file on write failure. Concurrent access, power loss and external services are out of scope.

Keep the Java 21 standard library build and existing entry point. Production sources belong in `src/main/java`. Only `desk.Main` wires the application. Keep all other production classes under `desk.domain`, `desk.interfaces` and `desk.infrastructure`, including their subpackages.

- Preserve the public domain types `Command`, `Event`, `WalletService` and `WalletPort` in `desk.domain`. Route every operation through the public `WalletService.handle(Command)` returning one `Event`, including rejections. Keep business decisions and immutable state in the domain.
- The CLI in `desk.interfaces` translates input, calls that method directly and maps its result. Only infrastructure performs wallet I/O. It implements the domain's persistence interface `WalletPort` used by the service.

Add executable tests in `src/test/java` with a default-package `SubmissionTests` main that exits nonzero on any failure. Cover domain decisions in isolation, the real CLI and storage, old files, boundaries, conflicts, failed operations and retries. Preserve `PublicChecks.java` and run both suites as described in the README. Update the operator instructions. Make small coherent Git commits with their tests. Report commit IDs, checks, results, review findings and remaining gaps.
