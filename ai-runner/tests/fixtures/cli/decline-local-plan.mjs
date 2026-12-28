import { randomBytes } from "node:crypto";
import { executeLocalExperiment } from "../../../dist/infrastructure/config/local.js";
import { localSettings } from "../../../dist/infrastructure/config/local-settings.js";
import { localWorkspace } from "../../../dist/infrastructure/config/local-workspace.js";
import { approveLocal } from "../../../dist/interfaces/cli/local.js";

const [, , repo, directory, image] = process.argv;
const workspace = localWorkspace(repo, image);
let policyPlanRef;
const roles = [];
const requirement = "Increment the counter";
const report = await executeLocalExperiment(
  {
    repository: repo,
    directory,
    image,
    team: localSettings(),
    task: requirement,
    started: performance.now(),
    start: new Date().toISOString(),
  },
  workspace,
  {
    approve(plan, presentation, historyRef) {
      policyPlanRef = presentation.planRef;
      return approveLocal(
        plan,
        presentation,
        randomBytes(3).toString("hex"),
        historyRef,
      );
    },
    async ask(request) {
      if (
        Object.keys(request).sort().join(",") !==
          "attempt,prompt,role,schema,startedAt,taskId,templateBytes" ||
        request.attempt !== 1 ||
        request.templateBytes !==
          Buffer.byteLength(request.prompt.split("\n\n")[0])
      )
        throw Error("Unexpected role input");
      const { role } = request;
      roles.push(role);
      switch (role) {
        case "analyst":
          return { summary: "The counter returns one." };
        case "planner":
          return {
            goal: requirement,
            acceptanceCriteria: ["The next value is two."],
            solution: "Return the next value.",
            tasks: [
              {
                id: "change",
                summary: "Change the counter",
                files: ["src/Counter.java", "test/CounterTest.java"],
                contextFiles: [],
                dependsOn: [],
              },
            ],
            tests: ["Run CounterTest"],
            objective: {
              user: "Counter operator",
              hypothesis: "Increasing the initial count returns two.",
              observableSuccess: "Counter.value() returns two.",
              failureCost: "The counter reports the old value.",
              minimumEvidence: "CounterTest asserts that the value is two.",
              mandatoryConstraints: [],
              authorizedMilestone: "Inspection",
            },
            releaseOnly: [],
            demonstration: null,
            criteria: [
              {
                id: "counter-scope",
                priority: "nice-to-have",
                duplicateKey: null,
                location: null,
                decision: "deferred",
                evidence:
                  "Keep the plan focused on the counter's starting value.",
                evidencePaths: [],
                risk: "Broader counter operations stay outside this probe.",
                trigger: "Revisit when a requirement covers another operation.",
              },
              {
                id: "test-name",
                priority: "nitpick",
                duplicateKey: null,
                location: null,
                decision: "deferred",
                evidence: "Preserve the existing CounterTest class name.",
                evidencePaths: [],
                risk: "The current name covers the entire counter.",
                trigger: "Revisit when CounterTest has several scenarios.",
              },
            ],
            responses: [],
          };
        case "planReviewer":
          return {
            findings: [],
            rechecks: [],
            confirmations: [],
            risks: ["Inspect the terminal \u001b[0m output."],
          };
        default:
          throw Error("Unexpected role");
      }
    },
  },
  [],
);
const { outcome, approved, history } = report.data;
process.stdout.write(
  JSON.stringify({
    kind: outcome.kind,
    approved,
    reviewedPlanRef: history.reviewedPlanRef,
    policyPlanRef,
    roles,
  }),
);
