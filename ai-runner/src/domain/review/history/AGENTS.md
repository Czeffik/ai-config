# Local review history

Use the [review rules](../AGENTS.md) for material priorities and independent rechecks. History supplies evidence for the local Java workflow and returns an immutable review outcome. Keep Git observation, checkpoints, role calls, human approval and correction limits with their owners.

Feed [round decisions](rounds.ts) with trusted candidate and check observations. Use `prepareReview` before dispatch and bind `recordReview` to that packet and a fresh reviewer attempt. For example, collect both Wallet comments and a correction's actual delta. Preserve the author response to each comment and independently check the cited assertion on the current candidate. Accepting a contest requires the author to name the evidence path and quote the supporting text. The reviewer supplies the same quotation as complete lines in the current candidate and gives a separate reason that explains how the evidence answers the objection. The domain validates the citation and candidate binding. The independent reviewer assesses the meaning of the evidence. An older pass, a reused attempt or an omitted material recheck cannot settle the thread.

Use the [Wallet decision cases](../../../../tests/unit/review/history/rounds.test.ts) for the smallest end-to-end domain check.
