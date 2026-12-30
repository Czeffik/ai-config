import type { TaskChoice } from "../../domain/project-task.js";

export function chatGptExecArgs(choice: TaskChoice) {
  return [
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    "--model",
    choice.model,
    "-c",
    `model_reasoning_effort="${choice.effort}"`,
    "-c",
    'model_provider="openai"',
    "-c",
    'forced_login_method="chatgpt"',
  ];
}
