/** Which addresses exist only on this machine or its network. */
import * as net from "node:net";

const PRIVATE_ADDRESSES = new net.BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
] as const) {
	PRIVATE_ADDRESSES.addSubnet(network, prefix, "ipv4");
}
PRIVATE_ADDRESSES.addAddress("::1", "ipv6");
PRIVATE_ADDRESSES.addSubnet("fc00::", 7, "ipv6");
PRIVATE_ADDRESSES.addSubnet("fe80::", 10, "ipv6");

/** Whether a third-party reader could reach this URL's host at all; anything else must not be sent to one. */
export function isPublicUrl(url: string): boolean {
	const host = new URL(url).hostname.replace(/^\[|\]$|\.$/g, "");
	const family = net.isIP(host);
	if (family !== 0) return !PRIVATE_ADDRESSES.check(host, family === 6 ? "ipv6" : "ipv4");
	return host.includes(".") && !/\.(local|localhost|internal|intranet|lan|home|corp|test)$/.test(host);
}
