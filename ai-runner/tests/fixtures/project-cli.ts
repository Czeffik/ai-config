import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createWorkspace } from "./workspace.js";
import { draft, edit, review } from "./project-task.js";

export function projectCli() {
  return createWorkspace("project-cli-", (root) => {
    const repo = join(root, "repo"),
      home = join(root, "home"),
      bin = join(home, ".local", "bin");
    mkdirSync(repo);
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
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Task test");
    git("config", "user.email", "task@example.org");
    writeFileSync(
      join(repo, "AGENTS.md"),
      "Read the nested scope and verify edits.",
    );
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src/AGENTS.md"), "Preserve the nested contract.");
    writeFileSync(join(repo, "src/input.ts"), "old");
    git("add", ".");
    git("commit", "-qm", "Base");
    const path = "src/input.ts";
    const plan = {
      ...draft,
      steps: draft.steps.map((step) => ({
        ...step,
        files: [path],
        scope: [{ files: [path], subjects: ["code"] }],
      })),
    };
    const proposal = {
      ...edit,
      edits: [{ path, before: "old", after: "bad" }],
    };
    const fix = { ...edit, edits: [{ path, before: "bad", after: "new" }] };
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
fs.writeFileSync(root+"/submission-"+id,JSON.stringify({argv,cwd:process.cwd(),schema}));
const answers=JSON.parse(fs.readFileSync(root+"/answers.json","utf8"));
const context=JSON.parse(prompt.trim().split("\\n").at(-1));
const answer=answers[id]?.byStep?.[context.assignment.id]??answers[id];
if(context.role==="implementer")fs.writeFileSync(root+"/snapshot-"+id,fs.readFileSync("src/input.ts","utf8"));
const emit=obj=>console.log(JSON.stringify(obj));
emit({type:"thread.started",thread_id:"offline-"+id});
emit({type:"turn.started"});
emit({type:"item.completed",item:{type:"agent_message",id:"answer",text:JSON.stringify(answer)}});
emit({type:"turn.completed",usage:{input_tokens:31,cached_input_tokens:7,output_tokens:5}});
`,
      { mode: 0o700 },
    );
    const script = (answers: unknown[]) =>
      writeFileSync(join(home, "answers.json"), JSON.stringify(answers));
    script([plan, review, proposal, fix, review]);
    const recipe = {
      checks: [
        [
          process.execPath,
          "-e",
          "if(require('node:fs').readFileSync('src/input.ts','utf8')!=='new'){ console.error('expected new');process.exit(1) }",
        ],
      ],
    };
    const configure = (input: unknown = recipe) =>
      writeFileSync(join(repo, ".ai-runner.json"), JSON.stringify(input));
    function cli(...args: string[]) {
      const result = spawnSync(
        resolve("../bin/ai-runner"),
        ["--json", "task", ...args],
        {
          cwd: repo,
          env: {
            ...env,
            NODE_OPTIONS:
              "--import=" +
              new URL("./project-offline.mjs", import.meta.url).href,
          },
          encoding: "utf8",
          timeout: 20000,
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
    const prompt = (id: number) =>
      readFileSync(join(home, "call-" + id), "utf8");
    function submission(id: number) {
      const metadata: { argv: string[]; cwd: string; schema: unknown } =
        JSON.parse(readFileSync(join(home, "submission-" + id), "utf8"));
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
    };
  });
}
