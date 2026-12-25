import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

// The child uses Node's built-in TypeScript stripping. Resolve the project's
// emitted .js import convention against sources without compiling a second tree.
registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier.startsWith(".") &&
      specifier.endsWith(".js") &&
      context.parentURL
    ) {
      const target = new URL(
        specifier.replace(/\.js$/, ".ts"),
        context.parentURL,
      );
      if (target.protocol === "file:" && existsSync(fileURLToPath(target)))
        return next(target.href, context);
    }
    return next(specifier, context);
  },
});
