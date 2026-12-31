import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inject } from "vitest";
import { createWorkspace } from "./workspace.js";
import { draft, edit, review, environment } from "./project-task.js";
import type { Assignment } from "../../src/domain/project-flow.js";
import type { ProjectTask } from "../../src/domain/project-task.js";

export function projectCli() {
  return createWorkspace("project-cli-", (root) => {
    const repo = join(root, "repo"),
      home = join(root, "home"),
      bin = join(home, ".local", "bin");
    const seed = inject("projectRepository");
    if (!seed)
      throw Error("Add this test path to the project repository setup.");
    cpSync(seed, repo, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: root,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    function git(...args: string[]) {
      return execFileSync("/usr/bin/git", args, {
        cwd: repo,
        env,
        encoding: "utf8",
      }).trim();
    }
    const path = "src/input.ts";
    const plan = {
      ...draft,
      steps: draft.steps.map((step) => ({
        ...step,
        files: [path, "src/input.test.cjs"],
        scope: [
          { files: [path, "src/input.test.cjs"], subjects: ["code" as const] },
        ],
      })),
    };
    const proposal = {
      ...edit,
      writes: {
        [path]: "bad",
        "src/input.test.cjs":
          "if(require('node:fs').readFileSync('src/input.ts','utf8')!=='new'){ console.error('expected new');process.exit(1) }process.stdout.write('ok')",
      },
    };
    const fix = { ...edit, support: null, writes: { [path]: "new" } };
    const executable = join(bin, "codex");
    writeFileSync(
      executable,
      `#!${process.execPath}
const fs=require("node:fs"),root=process.env.HOME;
if(fs.existsSync(root+"/terminal.cjs"))require(root+"/terminal.cjs");
if(process.argv.includes("login")){console.error("Logged in using ChatGPT");process.exit(0);}
const prompt=fs.readFileSync(0,"utf8");
let id=0;
for(;;){
 try {fs.writeFileSync(root+"/call-"+id,prompt,{flag:"wx"});break;}
 catch(e){if(e.code!=="EEXIST") throw e;id++;}
}
const argv=process.argv.slice(2);
const schemaFlag=argv.indexOf("--output-schema");
const schema=schemaFlag===-1?null:JSON.parse(fs.readFileSync(argv[schemaFlag+1],"utf8"));
const entries=fs.readdirSync(".");
fs.writeFileSync(root+"/submission-"+id,JSON.stringify({argv,cwd:process.cwd(),schema,entries}));
const answers=JSON.parse(fs.readFileSync(root+"/answers.json","utf8"));
const context=JSON.parse(prompt.trim().split("\\n").at(-1));
const answer=answers[id]?.byStep?.[context.assignment.id]??answers[id];
if(context.role==="implementer")fs.writeFileSync(root+"/snapshot-"+id,fs.readFileSync("src/input.ts","utf8"));
const emit=obj=>console.log(JSON.stringify(obj));
emit({type:"thread.started",thread_id:"offline-"+id});
emit({type:"turn.started"});
if(answer?.writes){
 const changes=Object.entries(answer.writes).map(([path,content])=>({path,kind:content===null?"delete":fs.existsSync(path)?"update":"add"}));
 const item={type:"file_change",id:"edit",changes};
 emit({type:"item.started",item:{...item,status:"in_progress"}});
 for(const [path,content] of Object.entries(answer.writes)){
   if(content===null)fs.unlinkSync(path);
   else fs.writeFileSync(path,content,{mode:0o644});
 }
 emit({type:"item.completed",item:{...item,status:"completed"}});
 delete answer.writes;
}
emit({type:"item.completed",item:{type:"agent_message",id:"answer",text:JSON.stringify(answer)}});
emit({type:"turn.completed",usage:{input_tokens:31,cached_input_tokens:7,output_tokens:5}});
`,
      { mode: 0o700 },
    );
    const script = (answers: unknown[]) =>
      writeFileSync(join(home, "answers.json"), JSON.stringify(answers));
    script([plan, review, proposal, fix, review]);
    const recipe = {
      checks: [["/usr/local/bin/node", "src/input.test.cjs"]],
      environment: {
        ...environment,
        suites: [
          {
            ...environment.suites[0]!,
            probe: [
              "/usr/local/bin/node",
              "-e",
              "if(require('fs').readFileSync('src/input.ts','utf8')==='new')process.stdout.write('ok')",
            ],
          },
        ],
      },
    };
    const configure = (input: unknown = recipe) =>
      writeFileSync(join(repo, ".ai-runner.json"), JSON.stringify(input));
    const roleEnv = {
      ...env,
      NODE_OPTIONS:
        "--import=" + new URL("./project-offline.mjs", import.meta.url).href,
      AI_RUNNER_CHECKS_DOCKER:
        process.env.AI_RUNNER_CHECKS_DOCKER ??
        (process.env.AI_RUNNER_CHECKS_IMAGE ? "1" : "0"),
    };
    function cli(...args: string[]) {
      const result = spawnSync(
        resolve("../bin/ai-runner"),
        ["--json", "task", ...args],
        {
          cwd: repo,
          env: roleEnv,
          encoding: "utf8",
          timeout: 90000,
        },
      );
      return {
        status: result.status,
        error: result.stderr,
        data: result.stdout ? JSON.parse(result.stdout) : null,
      };
    }
    function ok(...args: string[]) {
      const result = cli(...args);
      if (result.status !== 0) throw Error(JSON.stringify(result));
      return result.data;
    }
    function turn(task: ProjectTask, assignment: Assignment) {
      const observed = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
import { readFileSync } from "node:fs";
import { projectRoles } from "./dist/infrastructure/config/project-roles.js";
import { projectSettings } from "./dist/infrastructure/config/project-sources.js";
const { task, assignment, directory } = JSON.parse(readFileSync(0, "utf8"));
const { launcher } = projectSettings(task.project.models);
const result = await projectRoles(directory).ask({ ...task, launcher }, assignment, "fixture");
console.log(JSON.stringify(result));
`,
        ],
        {
          env: roleEnv,
          input: JSON.stringify({ task, assignment, directory: home }),
          encoding: "utf8",
          timeout: 8000,
        },
      );
      return JSON.parse(observed) as {
        sessionId: string | null;
        error?: string;
      };
    }
    const prompt = (id: number) =>
      readFileSync(join(home, "call-" + id), "utf8");
    function submission(id: number) {
      const metadata: {
        argv: string[];
        cwd: string;
        schema: unknown;
        entries: string[];
      } = JSON.parse(readFileSync(join(home, "submission-" + id), "utf8"));
      return { ...metadata, prompt: prompt(id) };
    }
    return {
      repo,
      home,
      git,
      script,
      plan,
      configure,
      cli,
      ok,
      prompt,
      submission,
      turn,
      env: roleEnv,
      recipe,
    };
  });
}
