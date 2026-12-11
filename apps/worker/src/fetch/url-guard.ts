import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
// Unspecified, private (RFC 1918 and carrier-grade NAT), loopback and link-local.
blocked.addSubnet('0.0.0.0', 8, 'ipv4');
blocked.addSubnet('10.0.0.0', 8, 'ipv4');
blocked.addSubnet('100.64.0.0', 10, 'ipv4');
blocked.addSubnet('127.0.0.0', 8, 'ipv4');
blocked.addSubnet('169.254.0.0', 16, 'ipv4');
blocked.addSubnet('172.16.0.0', 12, 'ipv4');
blocked.addSubnet('192.168.0.0', 16, 'ipv4');
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
// IPv4-mapped IPv6 (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): no career page needs them, and
// they can hide a private IPv4 address such as 169.254.169.254.
blocked.addSubnet('::ffff:0:0', 96, 'ipv6');
blocked.addSubnet('64:ff9b::', 96, 'ipv6');

/**
 * Tests only. `true` skips every local and private address check; a list allows just those
 * addresses (for a local test server) and still refuses every other private one.
 */
export type AllowLocal = boolean | readonly string[];

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Lookup = (hostname: string) => Promise<ResolvedAddress[]>;

/** Strip IPv6 brackets and a trailing dot: `[::1]` → `::1`, `example.com.` → `example.com`. */
export function bareHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

/** True for a loopback, private, link-local or otherwise non-public IP address. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return blocked.check(address, 'ipv4');
  if (version === 6) return blocked.check(address, 'ipv6');
  return true;
}

/**
 * Parse a URL the worker may request: `http:` or `https:` only, and not a `localhost` name unless
 * `allowLocal` is `true`. Addresses are checked by `checkAddresses` before each request. Returns
 * an error message when the URL is refused.
 */
export function checkUrl(raw: string, allowLocal: AllowLocal): URL | string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `unsupported scheme ${url.protocol}`;
  }
  const host = bareHost(url.hostname);
  if (allowLocal !== true && (host === 'localhost' || host.endsWith('.localhost'))) {
    return `refusing local host ${url.hostname}`;
  }
  return url;
}

/**
 * Resolve the URL's host and check every address it resolves to. Returns `undefined` when all
 * are allowed, `{ refused }` when one is local or private, `{ lookupFailed }` when DNS fails.
 */
export async function checkAddresses(
  url: URL,
  allowLocal: AllowLocal,
  lookup: Lookup,
): Promise<undefined | { refused: string } | { lookupFailed: string }> {
  if (allowLocal === true) return undefined;
  const allowed = allowLocal === false ? [] : allowLocal;
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(bareHost(url.hostname));
  } catch (error) {
    return {
      lookupFailed: `DNS lookup for ${url.hostname} failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (addresses.length === 0) {
    return { lookupFailed: `DNS lookup for ${url.hostname} returned no addresses` };
  }
  const refused = addresses.find(
    ({ address }) => isPrivateAddress(address) && !allowed.includes(address),
  );
  if (refused) {
    return { refused: `refusing ${url.hostname}: it resolves to a local or private address` };
  }
  return undefined;
}
