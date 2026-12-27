import { expect, it } from "vitest";
import { taskWorkspace, recordReview } from "../../fixtures/cli/task.js";
import { jvmProfile } from "../../fixtures/jvm-profile.js";

it("reopens a JVM draft without granting legacy review or execution authority", () => {
  // given: an owner registers a disposable repository
  using fixture = taskWorkspace();
  const { cli, repository, operator, head } = fixture;
  const { plan } = JSON.parse(fixture.draft());
  const profile = jvmProfile();
  profile.identity.operator = operator;
  profile.target.repository = repository;
  profile.target.mainTip = head;
  expect(cli(["start", "task", "--repo", repository, "--authorize"]).code).toBe(
    0,
  );
  // when: a versioned JVM approval is saved and reopened
  const saved = cli(
    ["save-plan", "task", "--authorize"],
    JSON.stringify({ profile, plan }),
  );
  expect(saved.code, saved.stderr).toBe(0);
  const ref = saved.data.planRef as string;
  expect(ref).toMatch(/^sha256:[a-f0-9]{64}$/);
  // then: a legacy receipt cannot authorize the JVM review or an approval
  const review = recordReview(
    fixture,
    ref,
    "old-receipt",
    "independent",
    undefined,
    "conflict",
  );
  expect(cli(review).code).toBe(1);
  expect(cli(["approve", "task", "--ref", ref, "--authorize"]).code).toBe(1);
  expect(cli(["execute", "task", "--preview"]).data).toMatchObject({
    planRef: ref,
    planStatus: "draft",
  });
  expect(cli(["status", "task"]).data).toMatchObject({
    planRef: ref,
    planStatus: "draft",
    sessionsStarted: 0,
  });
  expect(fixture.git("rev-parse", "HEAD")).toBe(head);
});
