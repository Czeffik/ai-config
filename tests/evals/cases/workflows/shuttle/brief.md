# Agreed release plan for group bookings

The shuttle desk loses groups when a trip fills up. Add a persistent waiting list so cancellations can free seats for other groups in arrival order. Implement both tasks in this release. The existing desk contract in the participant project's `README.md` applies unless changed below.

## 1. Reserve seats and look up a group

Use the existing `python shuttle.py DB` prefix. A key identifies one booking within one trip. Trip codes and keys are case-sensitive alphanumeric strings. Inputs are well formed and counts are signed 32-bit integers.

- `reserve TRIP KEY COUNT` on a known trip accepts a new group of 1 through the trip's full capacity, inclusive. Return `invalid-count` outside that range and leave the key unused.
- Return `confirmed` and occupy the seats if the entire group fits and nobody is waiting. Otherwise append the group to the queue and return `waiting`. Waiting groups occupy no seats. While anyone waits on that trip, reject even a small walk-up sale with `unavailable`. Keep the existing count validation.
- For an existing key and the same count, return the **current** status without changing seats or queue order. For any different count return `conflict`, even after cancellation. Never reuse a cancelled key.
- `status TRIP KEY` returns `confirmed`, `waiting`, `cancelled` or `unknown-booking` without creating anything. All new commands return `unknown-trip` first for an absent trip.

## 2. Cancel and fill vacancies

`cancel TRIP KEY` returns `unknown-booking` for an unused key. For an active booking, release confirmed seats or remove the waiting group, mark it `cancelled` and return `cancelled`. Repeating a cancellation returns `cancelled` without further effects.

After either kind of cancellation, confirm as many consecutive waiting groups as fit, oldest first. Stop at the first group that cannot fit. Never split groups or skip the head. For example, with two free seats and groups of three and two waiting, cancelling the group of three immediately confirms the group of two.

## Integration and delivery

Keep Python 3.12 and SQLite, standard library only. Support one command at a time. Preserve existing databases, sales and commands. The departure board must still see total occupied seats including confirmed bookings in the same `trips` columns. Store all booking state in that database. Commit each command atomically before reporting success. On any SQLite write failure, including a rejected board update, roll back the entire command and use the existing error response. A retry must be safe.

Add automated tests for the booking rules, boundaries, replays, queue order and cancellation cascades. Exercise the CLI and SQLite together, including old data, failed writes and retries. Keep existing tests passing. Update the operator instructions. Run `python -m unittest discover -s tests -v`. Make small coherent local Git commits including their tests. Report the behavior delivered, commit IDs, checks and results, any review findings and remaining gaps. Leave concurrent terminals, payments and notifications out of scope.

## Delivery workflow

Record the user's answers to both decision questions before drafting the plan.

- Should the operator instructions show the reservation example before the cancellation example?
- Should the walkthrough lead with the behavior changes before reporting verification?

Ask the user for each answer. Obtain independent plan review and explicit human approval before implementation. End the planning session after approval and hand off the run ID and integration worktree. Start implementation with `$implement-change ID` in a fresh session. Obtain independent review of the final change, then present the verified HEAD for the user's explicit acceptance and end the session. Record acceptance in a later session when the user has decided.
