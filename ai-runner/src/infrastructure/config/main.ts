import {
  CliError,
  required,
  runCli,
  type Execute,
} from "../../interfaces/cli/cli.js";
import { modelPreview } from "./models.js";

const execute: Execute = async (request) => {
  if (request.operation === "models")
    return modelPreview(request.args[0]!, required(request, "provider"));
  const uid = process.getuid?.();
  if (uid === undefined || uid !== process.geteuid?.())
    throw new CliError(
      "unauthorized",
      "Run the CLI as the authenticated local account, without privilege switching.",
    );
  const { projectCommand } = await import("./project.js");
  return projectCommand(request);
};

process.exitCode = await runCli(process.argv.slice(2), execute, {
  output: (message) => {
    process.stdout.write(message);
  },
  error: (message) => {
    process.stderr.write(message);
  },
});
