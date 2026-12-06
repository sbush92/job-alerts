import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isLocalHost, NetworkAccessBlockedError } from './network.ts';

// These tests rely on the guard being installed by the root vitest.config.ts,
// which is the point: they fail if the wiring is removed.
describe('test-pyramid', () => {
  let server: http.Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  it('AC-1: blocks fetch to a non-local host with an error naming the host', async () => {
    const attempt = fetch('https://careers.example.com/jobs');
    await expect(attempt).rejects.toBeInstanceOf(NetworkAccessBlockedError);
    await expect(fetch('https://api.resend.com/emails')).rejects.toThrow(
      /tried to reach api\.resend\.com.*test-fixtures\/ or mocks/,
    );
  });

  it('AC-1: blocks raw TCP and http.request to a non-local host', () => {
    expect(() => http.get('http://careers.example.com/jobs')).toThrow(/careers\.example\.com:80/);
    expect(() => net.connect(443, 'example.com')).toThrow(NetworkAccessBlockedError);
    expect(() => net.connect({ host: '93.184.215.14', port: 443 })).toThrow(/93\.184\.215\.14:443/);
  });

  it('AC-2: allows connections to localhost and 127.0.0.1', async () => {
    server = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const viaIp = await fetch(`http://127.0.0.1:${port}/`);
    expect(await viaIp.text()).toBe('ok');
    const viaName = await fetch(`http://localhost:${port}/`).catch((error: unknown) => error);
    // localhost may resolve to ::1 first; any outcome except the guard's error is fine.
    expect(viaName).not.toBeInstanceOf(NetworkAccessBlockedError);
  });

  it.each([
    ['localhost', true],
    ['LOCALHOST', true],
    ['127.0.0.1', true],
    ['::1', true],
    ['[::1]', true],
    ['api.localhost', true],
    ['example.com', false],
    ['localhost.example.com', false],
    ['10.0.0.5', false],
  ])('AC-2: isLocalHost(%s) is %s', (host, expected) => {
    expect(isLocalHost(host)).toBe(expected);
  });
});
