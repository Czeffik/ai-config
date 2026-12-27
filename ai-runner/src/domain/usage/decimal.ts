export function decimalScale(value: string): number {
  return value.split(".")[1]?.length ?? 0;
}

export function scaledInteger(value: string, scale: number): bigint {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
}

export function decimal(value: bigint, scale: number): string {
  if (!scale) return value.toString();
  const digits = value.toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? `.${fraction}` : "");
}

export function addAmounts(values: readonly string[]): string {
  const scale = values.reduce(
    (maximum, value) => Math.max(maximum, decimalScale(value)),
    0,
  );
  const total = values.reduce(
    (sum, value) => sum + scaledInteger(value, scale),
    0n,
  );
  return decimal(total, scale);
}
