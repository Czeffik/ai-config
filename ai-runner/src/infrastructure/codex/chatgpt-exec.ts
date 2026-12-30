import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type ExecModelChoice = Readonly<{ model: string; effort?: string }>;

export function chatGptExecutable() {
  const home = homedir();
  return {
    executable: join(home, ".local/bin/codex"),
    env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: tmpdir() },
    loginArgs: ["-c", 'forced_login_method="chatgpt"', "login", "status"],
  };
}

export function chatGptExecArgs(
  choice: ExecModelChoice,
  sandbox: readonly string[],
) {
  return [
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    ...sandbox,
    "--model",
    choice.model,
    ...(choice.effort === undefined
      ? []
      : ["-c", `model_reasoning_effort="${choice.effort}"`]),
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"',
  ];
}
