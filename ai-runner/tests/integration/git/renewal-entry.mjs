import { registerHooks } from "node:module";

// Use the CLI build already selected for this test. The CLI's parameter
// properties cannot run with Node's native type stripping.
const fixtures = new URL("./", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(fixtures)) {
      if (specifier === "./renewal.js") return next("./renewal.ts");
      if (specifier.startsWith("../../../src/"))
        return next(specifier.replace("../../../src/", "../../../dist/"));
    }
    return next(specifier);
  },
});
await import("./renewal-process.ts");
