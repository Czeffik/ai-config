// The public launcher never selects a test provider. Only the fixture process
// imports this hook, and the CLI still exercises real taskTurn decoding.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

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
    if (url.endsWith("/config/project-roles.js")) {
      const source = readFileSync(new URL(url), "utf8").replace(
        'import { taskTurn } from "../codex/project-task.js";',
        'import {createOfflineTaskTurn} from "../codex/project-task.js"; const taskTurn=createOfflineTaskTurn(process.env.HOME+"/.local/bin/codex",process.env.HOME);',
      );
      if (!source.includes("const taskTurn=createOfflineTaskTurn"))
        throw Error("Offline Codex fixture is unavailable");
      return { format: "module", shortCircuit: true, source };
    }
    return next(url, context);
  },
});
