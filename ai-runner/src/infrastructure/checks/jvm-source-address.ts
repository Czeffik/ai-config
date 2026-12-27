import { BlockList, isIPv4 } from "node:net";

// IANA special-purpose, local, multicast and reserved ranges are outside this
// adapter's public unicast policy. Refuse the whole answer set on any mismatch.
const excluded = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  excluded.addSubnet(network, bits, "ipv4");

export function selectPublicJvmSourceIpv4(
  answers: readonly string[],
): string | null {
  return answers.every(
    (answer) => isIPv4(answer) && !excluded.check(answer, "ipv4"),
  )
    ? (answers[0] ?? null)
    : null;
}
