import { existsSync } from "node:fs";
import { join } from "node:path";
import { moveMainAtRoleBoundary } from "./role-drift.mjs";

// The next foreground must resume with stable refs, even if it retries the review.
const witness = join(process.cwd(), "review-reservation.json");
if (!existsSync(witness))
  moveMainAtRoleBoundary(
    join(process.cwd(), "repo"),
    "pinned-ordinary-review",
    witness,
    null,
  );
