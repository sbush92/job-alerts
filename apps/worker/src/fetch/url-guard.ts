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
// IPv4-mapped IPv6 (::ffff:a.b.c.d): no career page needs it, and it can hide a private IPv4.
blocked.addSubnet('::ffff:0:0', 96, 'ipv6');

function isLocalHostname(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const version = isIP(host);
  if (version === 4) return blocked.check(host, 'ipv4');
  if (version === 6) return blocked.check(host, 'ipv6');
  return false;
}

/**
 * Parse a URL the worker may request: `http:` or `https:` only, and (unless `allowLocal`, for
 * tests) not a loopback, private or link-local host. Returns an error message when it is refused.
 * Host names are checked as written; they are not resolved through DNS.
 */
export function checkUrl(raw: string, allowLocal: boolean): URL | string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `unsupported scheme ${url.protocol}`;
  }
  if (!allowLocal && isLocalHostname(url.hostname)) {
    return `refusing local or private host ${url.hostname}`;
  }
  return url;
}
