import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { initialCheckout } from "../../fixtures/cli/initial-checkout.js";
import {
  approvedPrerequisite,
  approveTaskViaCli,
  taskWorkspace,
} from "../../fixtures/cli/task.js";

const approvedAnswer = "Use the approved case";

it(
  "previews the initial pin before and after the integration checkout is linked",
  { timeout: 10_000 },
  () => {
    // given: an approved task with a blocked card and no linked checkout
    using fixture = taskWorkspace();
    const { cli, head } = fixture;
    const planRef = approveTaskViaCli(fixture);
    using raw = openStorage(fixture.store);
    const checkout = initialCheckout(fixture, raw, planRef);

    // when: previewing before a checkout is created
    // then: execution waits on the original pin
    expect(cli(checkout.preview).data).toMatchObject({
      head,
      cardId: null,
      selection: { kind: "waiting" },
    });

    // when: the exact owned checkout is linked
    checkout.createWorktree();
    checkout.recordCustody();
    const admitted = cli(checkout.preview);

    // then: the approved pin is admitted and the pending question still blocks the card
    expect(admitted.stderr).toBe("");
    expect(admitted.data).toMatchObject({
      kind: "preview",
      planRef,
      head,
      cardId: null,
      selection: { kind: "waiting" },
    });
    expect(cli(checkout.assign).stderr).toContain("[conflict]");
  },
);

const custodyFaults = {
  "the linked checkout has no custody record": null,
  "another generation claims the checkout": (checkout) => {
    const duplicate = {
      ...checkout.worktree,
      id: "competing-view",
      generation: 2,
    };
    expect(
      checkout.raw.write((tx) =>
        tx.insert("worktree", [duplicate.id], duplicate),
      ),
    ).toBe("recorded");
  },
  "a custody key points to another generation": (checkout) => {
    const { custody, keys, raw, worktree } = checkout;
    expect(
      raw.write((tx) =>
        tx.put("worktree-custody", keys[0], {
          ...custody,
          worktree: { ...worktree, id: "competing-view", generation: 2 },
        }),
      ),
    ).toBe("recorded");
  },
  "the task checkout moves from its pin": (checkout) => {
    checkout.git(
      "-C",
      checkout.worktree.path,
      "commit",
      "--allow-empty",
      "-m",
      "Move task checkout",
    );
  },
  "the primary pin moves": (checkout) => {
    checkout.git("commit", "--allow-empty", "-m", "Move primary pin");
  },
  "the task checkout contains an unrelated edit": (checkout) => {
    writeFileSync(
      join(checkout.worktree.path, "unrelated.txt"),
      "Unrelated task checkout edit\n",
    );
  },
} satisfies Record<
  string,
  ((checkout: ReturnType<typeof initialCheckout>) => void) | null
>;

it.each(Object.entries(custodyFaults))(
  "refuses preview, assignment and an answer when %s",
  { timeout: 10_000 },
  async (_fault, arrangeFault) => {
    // given: the initial task checkout with the named custody or Git fault
    using fixture = taskWorkspace();
    const planRef = await approvedPrerequisite(fixture);
    using raw = openStorage(fixture.store);
    const checkout = initialCheckout(fixture, raw, planRef);
    checkout.createWorktree();
    if (arrangeFault) {
      checkout.recordCustody();
      arrangeFault(checkout);
    }

    // when: previewing execution or assignment, or answering the blocked card's question
    // then: all three commands reject the same Git state and the question stays unanswered
    for (const command of [
      checkout.preview,
      checkout.assign,
      checkout.answer(1, approvedAnswer),
    ]) {
      expect(fixture.cli(command).stderr, command[0]).toContain("[git-state]");
    }
    expect(
      raw.read((tx) => tx.get("execution-question", checkout.questionKey)),
    ).toMatchObject({ answer: null });
  },
);

it(
  "accepts only the pending answer generation and previews assignment on the owned checkout",
  { timeout: 10_000 },
  async () => {
    // given: the exact linked checkout with no execution head and one pending question
    using fixture = taskWorkspace();
    const { cli, git, head } = fixture;
    const planRef = await approvedPrerequisite(fixture);
    using raw = openStorage(fixture.store);
    const checkout = initialCheckout(fixture, raw, planRef);
    checkout.createWorktree();
    checkout.recordCustody();
    const { answer, assign, questionKey, scope, worktree } = checkout;
    const refs = git("for-each-ref", "--format=%(refname) %(objectname)");
    const index = git("-C", worktree.path, "ls-files", "--stage");

    // when: answering a missing generation, the pending generation and then replaying it with changed text
    // then: only the pending generation accepts its answer
    expect(cli(answer(2, approvedAnswer)).stderr).toContain("[not-found]");
    const accepted = cli(answer(1, approvedAnswer));
    expect(accepted.stderr).toBe("");
    expect(accepted.data).toMatchObject({ kind: "answered", generation: 1 });
    expect(cli(answer(1, "A contradictory answer")).stderr).toContain(
      "[conflict]",
    );

    // when: previewing assignment after the answer
    // then: the card is eligible without sessions, commits, or changes to the refs or index
    expect(cli(assign).data).toMatchObject({
      kind: "preview",
      planRef,
      head,
      cardId: "card-1",
      sessionsStarted: 0,
    });
    expect(raw.read((tx) => tx.get("execution-head", scope))).toBeNull();
    expect(
      raw.read((tx) => tx.get("execution-question", questionKey)),
    ).toMatchObject({ answer: { text: approvedAnswer } });
    expect(git("for-each-ref", "--format=%(refname) %(objectname)")).toBe(refs);
    expect(git("-C", worktree.path, "ls-files", "--stage")).toBe(index);
  },
);
