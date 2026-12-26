import { beforeAll } from "vitest";
import { buildCli } from "../../fixtures/cli/workspace.js";
import "./target-drift.js";
import "./role-reservation.js";
import "./interruption.js";
import "./reporting.js";
import "./subscribers.js";
import "./working-day.js";

beforeAll(buildCli, 25_000);
