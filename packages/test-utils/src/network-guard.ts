import net from 'node:net';
import { isLocalHost, NetworkAccessBlockedError } from './network.ts';

/**
 * Vitest setup file for the unit and fixture tiers (wired in the root vitest.config.ts).
 * Blocks every outbound connection except to the local machine, so a test can't reach a
 * live career page, Resend or any other service. Use fixtures or mocks instead.
 */

const installed = Symbol.for('job-alerts.network-guard');

type ConnectTarget = { host: string; port: number | string | undefined } | { path: string };

// net.Socket#connect accepts (options), (port, host?), (path) or a normalized [options, cb] array.
function connectTarget(args: unknown[]): ConnectTarget {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (typeof first === 'string') return { path: first };
  if (typeof first === 'number') {
    return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: first };
  }
  const options = (first ?? {}) as { host?: string; port?: number | string; path?: string };
  if (options.path) return { path: options.path };
  return { host: options.host ?? 'localhost', port: options.port };
}

function install(): void {
  const state = globalThis as Record<symbol, boolean>;
  if (state[installed]) return;
  state[installed] = true;

  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = connectTarget(args);
    if ('host' in target && !isLocalHost(target.host)) {
      throw new NetworkAccessBlockedError(`${target.host}:${target.port ?? ''}`);
    }
    return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  // fetch would otherwise hide the error above inside a generic "fetch failed".
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!isLocalHost(url.hostname)) throw new NetworkAccessBlockedError(url.host);
    return originalFetch(input, init);
  };
}

install();
