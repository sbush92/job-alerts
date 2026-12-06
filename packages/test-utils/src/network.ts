/** Pure helpers for the network guard. Importing this file installs nothing. */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '']);

export class NetworkAccessBlockedError extends Error {
  constructor(target: string) {
    super(
      `Network access blocked in tests: tried to reach ${target}. ` +
        'Unit and fixture tests must use test-fixtures/ or mocks (see docs/testing.md).',
    );
    this.name = 'NetworkAccessBlockedError';
  }
}

export function isLocalHost(host: string): boolean {
  const bare = host.toLowerCase().replace(/^\[|\]$/g, '');
  return LOCAL_HOSTS.has(bare) || bare.endsWith('.localhost');
}
