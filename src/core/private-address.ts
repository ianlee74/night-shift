import net from "node:net";

/**
 * Whether an IP address is on this PC or a private network, or is one no public server has. Used to
 * keep addresses a stranger or a model picked away from what sits next to the PC. It takes an address,
 * not a name: look the name up first and check every address it has.
 */
const blocked = new net.BlockList();
for (const [a, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(a, bits, "ipv4");
for (const [a, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) blocked.addSubnet(a, bits, "ipv6");

/** The IPv4 address inside an IPv6 one that only wraps it (mapped, compatible, NAT64 or 6to4), if any. */
function wrapped(v6: string): string | null {
  const url = new URL(`http://[${v6}]/`).hostname.slice(1, -1); // the one short spelling of it
  const [head, tail] = url.includes("::") ? url.split("::") : [url, ""];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const g = [...h, ...Array(8 - h.length - t.length).fill("0"), ...t].map((x) => parseInt(x, 16));
  const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  const zero = (n: number) => g.slice(0, n).every((x) => x === 0);
  if ((zero(5) && g[5] === 0xffff) || zero(6)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!);
  return null;
}

export function isPrivateAddress(ip: string): boolean {
  const a = ip.replace(/%.*$/, "");
  const kind = net.isIP(a);
  if (!kind) return true; // not an address at all: nothing to vouch for
  if (kind === 4) return blocked.check(a, "ipv4");
  if (blocked.check(a, "ipv6")) return true;
  const v4 = wrapped(a);
  return v4 !== null && blocked.check(v4, "ipv4");
}
