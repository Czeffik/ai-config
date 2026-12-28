import { pathToFileURL } from "node:url";
import { join } from "node:path";

// Probe the request boundary with the same private home and guarded executable
// environment used by the launcher. No role session is started.
const [distribution, repo, task, image] = process.argv.slice(2);
const dist = join(distribution, "ai-runner/dist");
const load = (path) => import(pathToFileURL(join(dist, path)).href);
const { prepareLocalExperimentContext } = await load(
  "infrastructure/config/local-context.js",
);
const { hash } = await load("infrastructure/config/repository.js");
const { prepareLocalContextRequest } = await load("domain/local-context.js");
const { prepared, verifyHead } = prepareLocalExperimentContext({
  repo,
  task,
  image,
  explicit: "team",
});
const outcome = prepareLocalContextRequest(
  prepared,
  {
    role: "planner",
    taskId: "plan-1",
    prompt: "Plan the lookup.",
    schema: {},
  },
  { observedHead: verifyHead(), attempt: 1 },
  hash,
);
process.stdout.write(JSON.stringify(outcome));
