// The public launcher never selects a test provider. Only the fixture process
// imports this hook, and the CLI still exercises real taskTurn decoding.
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";

registerHooks({
  load(url, context, next) {
    if (url.endsWith("/config/project.js")) {
      const source = readFileSync(new URL(url), "utf8").replace(
        'import { taskLogin } from "../codex/project-task.js";',
        "const taskLogin=async()=>true;",
      );
      if (!source.includes("const taskLogin=async"))
        throw Error("Offline login fixture is unavailable");
      return { format: "module", shortCircuit: true, source };
    }
    const marker = process.env.HOME + "/interrupt";
    if (url.endsWith("/domain/project-flow.js") && existsSync(marker)) {
      const source = readFileSync(new URL(url), "utf8").replace(
        /if \(requests\.length\)\s+inspectCandidate\(t, ports\);/,
        "if (pending===" +
          JSON.stringify(readFileSync(marker, "utf8")) +
          ") process.exit(77); if(requests.length) inspectCandidate(t,ports);",
      );
      if (!source.includes("process.exit(77)"))
        throw Error("Interruption fixture drifted");
      return { format: "module", shortCircuit: true, source };
    }
    if (url.endsWith("/config/project-roles.js")) {
      const source = readFileSync(new URL(url), "utf8").replace(
        'import { taskTurn } from "../codex/project-task.js";',
        'import {createOfflineTaskTurn} from "../codex/project-task.js"; const taskTurn=createOfflineTaskTurn(process.env.HOME+"/.local/bin/codex",process.env.HOME);',
      );
      if (!source.includes("const taskTurn=createOfflineTaskTurn"))
        throw Error("Offline Codex fixture is unavailable");
      return { format: "module", shortCircuit: true, source };
    }
    const failure = process.env.HOME + "/docker-failure";
    if (
      url.endsWith("/checks/project.js") &&
      (process.env.AI_RUNNER_CHECKS_DOCKER !== "1" || existsSync(failure))
    ) {
      // Synthetic observations exercise the workflow without executing any
      // host command. The opted-in Docker run exercises the actual boundary.
      return {
        format: "module",
        shortCircuit: true,
        source: `
        import {existsSync, lstatSync, readFileSync} from "node:fs";
        import {join} from "node:path";
        const failure = ${JSON.stringify(existsSync(failure) ? readFileSync(failure, "utf8") : null)};
        export async function checkProjectReadiness(){
          return failure==="unavailable"
            ? {kind:"refused",reason:"Project check requires a trusted local Docker CLI and Unix socket."}
            : {kind:"ready"};
        }
        export async function runProjectGate({source,suite}){
          const omitted=join(process.env.HOME,"omitted-gate-paths.json");
          if(existsSync(omitted)){
            for(const path of JSON.parse(readFileSync(omitted,"utf8")))
              if(lstatSync(join(source,path),{throwIfNoEntry:false})) throw Error("Project gate copy contains an omitted path.");
          }
          if(failure==="lost-create") throw Error("Project check create is uncertain (timeout).");
          if(failure==="before-second" && suite?.id==="second")
            return {kind:"notStarted",reason:"Project check could not verify local Linux daemon resource bounds."};
          if(suite?.id==="orders"){
            const failed=readFileSync(source+"/src/orders.ts","utf8").includes("?? orders[0]");
            return {exit:failed?1:0,output:failed?"ok 1 - found\\nnot ok 2 - absent\\n17":"ok 1 - found\\nok 2 - absent",durationMs:1,
              observation:failed?null:{exit:0,digest:suite.expectedDigest,commandDigest:suite.commandDigest}};
          }
          const failed=readFileSync(source+"/src/input.ts","utf8")==="bad";
          return {exit:failed?1:0,output:failed?"expected new":"ok",durationMs:1,
            observation:failed||!suite?null:{exit:0,digest:suite.expectedDigest,commandDigest:suite.commandDigest}};
        }
      `,
      };
    }
    return next(url, context);
  },
});
