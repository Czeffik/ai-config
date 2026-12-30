import type {
  LocalContextCommand,
  LocalGuidanceDocument,
} from "../../src/domain/local-context.js";
import {
  guidanceDistributionFixture,
  markdownSections,
} from "./guidance-distribution.js";
import acceptance from "./local-context-acceptance.json" with { type: "json" };

export { modelFixture, sha256 } from "./guidance-distribution.js";

const walletPaths = acceptance.fixtures.wallet.fullScopePaths;

export const walletScope = walletPaths;
export const fixtureHead = acceptance.base;

export function localContextFixture(
  layout: "orders" | "wallet" = "orders",
): LocalContextCommand {
  const wallet = layout === "wallet";
  const { documents, models } = guidanceDistributionFixture();
  return {
    explicit: "team",
    distribution: {
      version: 1,
      documents,
    },
    models,
    project: {
      head: fixtureHead,
      paths: wallet
        ? [
            ...walletPaths,
            "src/main/java/desk/domain/WalletService.java",
            "src/test/java/PublicChecks.java",
          ]
        : ["src/Orders.java", "test/OrdersTest.java"],
      documents: [],
      obligations: wallet
        ? [
            { path: walletPaths[0]!, kind: "entry-point-or-adapter" },
            { path: walletPaths[1]!, kind: "entry-point-or-adapter" },
            { path: walletPaths[1]!, kind: "complete-flow" },
            { path: walletPaths[1]!, kind: "durability" },
          ]
        : [],
      ...(wallet
        ? {
            taskRequirements: {
              retainPreviousFileOnWriteFailure: true,
              commits: true,
            },
          }
        : {}),
    },
    task: wallet ? "Charge and refund purchases." : "Find an order by number.",
    image: "local/java-check:fixture",
    limits: { sessions: 24, seconds: 240 },
  };
}

export function localGuidance(
  path: string,
  text: string,
  directives: LocalGuidanceDocument["directives"] = [],
): LocalGuidanceDocument {
  return { path, text, sections: markdownSections(text), directives };
}
