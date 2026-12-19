// @effect-diagnostics nodeBuiltinImport:off - prototype address validation without network access.
import * as NodeNet from "node:net";

interface VpnDestination {
  environmentId: string;
  executionHost: string;
  routes: readonly string[];
  dnsDomains: readonly string[];
}

function network(cidr: string) {
  const [address, prefixText, extra] = cidr.split("/");
  if (!address || prefixText === undefined || extra !== undefined || !/^\d+$/.test(prefixText))
    throw new Error("Invalid network declaration");
  const version = NodeNet.isIP(address);
  const bits = version === 4 ? 32 : version === 6 ? 128 : 0;
  const prefix = Number(prefixText);
  if (!bits || prefix > bits || address.includes("%") || (address.includes(".") && version === 6))
    throw new Error("Unsupported network declaration");
  let value = 0n;
  if (version === 4) {
    for (const octet of address.split(".")) value = (value << 8n) | BigInt(octet);
  } else {
    const halves = address.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const groups =
      halves.length === 2
        ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
        : left;
    for (const group of groups) value = (value << 16n) | BigInt(`0x${group}`);
  }
  const size = 1n << BigInt(bits - prefix);
  const first = (value / size) * size;
  return { version, first, last: first + size - 1n, defaultRoute: prefix === 0 };
}

function domain(value: string) {
  const normalized = value.toLowerCase().replace(/\.$/, "");
  if (normalized === "" || normalized === ".") return "";
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
      normalized,
    )
  )
    throw new Error("Invalid DNS domain declaration");
  return normalized;
}

export function assessVpnPlacement(destinations: readonly VpnDestination[]) {
  const parsed = destinations.map((destination) => ({
    ...destination,
    networks: destination.routes.map(network),
    domains: destination.dnsDomains.map(domain),
  }));
  const conflicts: { environments: [string, string]; reasons: string[] }[] = [];
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i]!;
      const b = parsed[j]!;
      if (a.executionHost !== b.executionHost) continue;
      const reasons = ["shared-network-boundary"];
      if (
        a.networks.some((x) =>
          b.networks.some((y) => x.version === y.version && x.first <= y.last && y.first <= x.last),
        )
      )
        reasons.push("overlapping-routes");
      if (a.networks.some((x) => x.defaultRoute) || b.networks.some((x) => x.defaultRoute))
        reasons.push("default-route");
      if (
        a.domains.some((x) =>
          b.domains.some((y) => !x || !y || x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`)),
        )
      )
        reasons.push("ambiguous-dns");
      conflicts.push({ environments: [a.environmentId, b.environmentId], reasons });
    }
  }
  return {
    decision: conflicts.length
      ? ("separate-network-boundaries-required" as const)
      : ("runtime-verification-required" as const),
    conflicts,
    isolationProven: false as const,
  };
}
