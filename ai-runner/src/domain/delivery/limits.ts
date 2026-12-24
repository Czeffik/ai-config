/** Budget can deny a start; it never replaces plan, identity or evidence checks. */
export function budgetStatus(
  spent: string | null,
  budget: string,
): "available" | "unknown" | "exhausted" {
  if (spent === null) return "unknown";
  const [whole = "0", fraction = ""] = spent.split(".");
  const [limit = "0", limitFraction = ""] = budget.split(".");
  if (whole.length !== limit.length)
    return whole.length < limit.length ? "available" : "exhausted";
  if (whole !== limit) return whole < limit ? "available" : "exhausted";
  const scale = Math.max(fraction.length, limitFraction.length);
  return fraction.padEnd(scale, "0") < limitFraction.padEnd(scale, "0")
    ? "available"
    : "exhausted";
}
