import http from 'node:http';
import { type AddressInfo, isIP } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPageFetcher } from './fetch-page.ts';
import type { FetchResult, Validators } from './types.ts';

const BOT_INFO_URL = 'https://github.com/example/job-alerts#readme';
const EMPTY: Validators = { etag: null, lastModified: null, contentHash: null };
const GAP_MS = 10_000;
const TIMEOUT_MS = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Fake clock. A `sleep` called with an AbortSignal is a deadline timer (the 20 s budget, Decision
// 12): it stays pending until `advance` reaches it, and rejects when aborted, like
// `timers/promises`. A `sleep` without a signal is a per-host gap wait: it moves the clock forward
// and resolves at once.
// ---------------------------------------------------------------------------------------------

interface Timer {
  due: number;
  resolve: () => void;
}

function createClock(start = Date.parse('2026-12-10T00:00:00Z')) {
  let current = start;
  const timers = new Set<Timer>();
  const fire = () => {
    for (const timer of [...timers]) {
      if (timer.due <= current) {
        timers.delete(timer);
        timer.resolve();
      }
    }
  };
  return {
    now: () => current,
    sleep(ms: number, signal?: AbortSignal): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason as Error);
          return;
        }
        const timer: Timer = { due: current + Math.max(0, ms), resolve };
        timers.add(timer);
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              timers.delete(timer);
              reject(signal.reason as Error);
            },
            { once: true },
          );
        } else {
          current = Math.max(current, timer.due);
          setImmediate(fire);
        }
      });
    },
    advance(ms: number) {
      current += ms;
      fire();
    },
  };
}

type Clock = ReturnType<typeof createClock>;

// ---------------------------------------------------------------------------------------------
// Local test server on 127.0.0.1. Every request is recorded with the fake clock's time.
// ---------------------------------------------------------------------------------------------

interface SeenRequest {
  path: string;
  host: string;
  headers: http.IncomingHttpHeaders;
  at: number;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface TestServer {
  origin: string;
  port: number;
  requests: SeenRequest[];
  pageRequests: (path: string) => SeenRequest[];
  robotsRequests: () => SeenRequest[];
}

const openServers: http.Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    openServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** Routes by path. `/robots.txt` defaults to 404 (allow all) unless a route is given. */
async function startServer(routes: Record<string, Handler>, clock?: Clock): Promise<TestServer> {
  const requests: SeenRequest[] = [];
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://placeholder').pathname;
    requests.push({
      path,
      host: req.headers.host ?? '',
      headers: req.headers,
      at: clock?.now() ?? 0,
    });
    const route = routes[path];
    if (route) return route(req, res);
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    requests,
    pageRequests: (path) => requests.filter((r) => r.path === path),
    robotsRequests: () => requests.filter((r) => r.path === '/robots.txt'),
  };
}

const html =
  (body: string, headers: Record<string, string> = {}): Handler =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  };

const status =
  (code: number, headers: Record<string, string> = {}): Handler =>
  (_req, res) => {
    res.writeHead(code, { 'content-type': 'text/plain', ...headers }).end(`status ${code}`);
  };

const redirect =
  (location: string, code = 302): Handler =>
  (_req, res) => {
    res.writeHead(code, { location }).end();
  };

const robots =
  (text: string): Handler =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' }).end(text);
  };

type Lookup = (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

function fetcher(
  clock: Clock = createClock(),
  options: { allowLocal?: boolean | string[]; lookup?: Lookup } = {},
) {
  return createPageFetcher({
    botInfoUrl: BOT_INFO_URL,
    now: clock.now,
    sleep: clock.sleep,
    allowLocal: options.allowLocal ?? true,
    ...(options.lookup ? { lookup: options.lookup } : {}),
  });
}

/** Fake DNS: IP literals resolve to themselves, names from `table`, anything else fails. */
function fakeLookup(table: Record<string, string[]>) {
  const calls: string[] = [];
  const lookup: Lookup = (hostname) => {
    calls.push(hostname);
    const bare = hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(bare) ? [bare] : table[bare];
    if (!addresses) {
      return Promise.reject(
        Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
      );
    }
    return Promise.resolve(
      addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }) as const),
    );
  };
  return { lookup, calls };
}

/** Host names of every URL handed to `fetch`. */
function fetchedHosts(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map(
    ([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname,
  );
}

function expectKind<K extends FetchResult['kind']>(
  result: FetchResult,
  kind: K,
): asserts result is Extract<FetchResult, { kind: K }> {
  expect(result.kind, JSON.stringify(result).slice(0, 300)).toBe(kind);
}

/** Poll real time until `condition` holds (the fake clock does not drive the test server). */
async function waitFor(condition: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const PAGE =
  '<!doctype html><html><body><h1>Careers at Café Ltd</h1><ul><li>Engineer</li></ul></body></html>';

describe('page-fetching', () => {
  // ---------------------------------------------------------------- Fetched

  it('AC-1: a 200 text/html page with ETag and Last-Modified is fetched with body, url, type and validators', async () => {
    const server = await startServer({
      '/careers': html(PAGE, { etag: '"v1"', 'last-modified': 'Wed, 09 Dec 2026 10:00:00 GMT' }),
    });

    const result = await fetcher().fetchPage({
      url: `${server.origin}/careers`,
      validators: EMPTY,
    });

    expectKind(result, 'fetched');
    expect(result.body).toBe(PAGE);
    expect(result.url).toBe(`${server.origin}/careers`);
    expect(result.contentType).toMatch(/^text\/html/);
    expect(result.validators.etag).toBe('"v1"');
    expect(result.validators.lastModified).toBe('Wed, 09 Dec 2026 10:00:00 GMT');
    expect(result.validators.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('AC-2: after two redirects, url is the last URL in the chain', async () => {
    const server = await startServer({
      '/a': redirect('/b'),
      '/b': redirect('/c', 301),
      '/c': html(PAGE),
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/a`, validators: EMPTY });

    expectKind(result, 'fetched');
    expect(result.url).toBe(`${server.origin}/c`);
    expect(server.pageRequests('/c')).toHaveLength(1);
  });

  it('AC-3: every request carries a JobAlertsBot User-Agent with the BOT_INFO_URL', async () => {
    const server = await startServer({
      '/robots.txt': robots('User-agent: *\nAllow: /\n'),
      '/a': redirect('/careers'),
      '/careers': html(PAGE),
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/a`, validators: EMPTY });

    expectKind(result, 'fetched');
    expect(server.requests.map((r) => r.path).sort()).toEqual(['/a', '/careers', '/robots.txt']);
    for (const request of server.requests) {
      const userAgent = request.headers['user-agent'] ?? '';
      expect(userAgent, request.path).toMatch(/^JobAlertsBot\//);
      expect(userAgent, request.path).toContain(BOT_INFO_URL);
    }
  });

  // ---------------------------------------------------------------- Not modified

  it('AC-4: stored etag and lastModified are sent as conditional headers, and a 304 is not-modified', async () => {
    const server = await startServer({ '/careers': status(304) });
    const validators: Validators = {
      etag: '"v7"',
      lastModified: 'Tue, 08 Dec 2026 09:00:00 GMT',
      contentHash: 'a'.repeat(64),
    };

    const result = await fetcher().fetchPage({ url: `${server.origin}/careers`, validators });

    const [request] = server.pageRequests('/careers');
    expect(request?.headers['if-none-match']).toBe('"v7"');
    expect(request?.headers['if-modified-since']).toBe('Tue, 08 Dec 2026 09:00:00 GMT');
    expectKind(result, 'not-modified');
    expect(result.validators).toEqual(validators);
  });

  it('AC-5: a 200 whose body matches the stored contentHash is not-modified', async () => {
    const server = await startServer({ '/careers': html(PAGE) });
    const { fetchPage } = fetcher();
    const first = await fetchPage({ url: `${server.origin}/careers`, validators: EMPTY });
    expectKind(first, 'fetched');

    const second = await fetchPage({
      url: `${server.origin}/careers`,
      validators: first.validators,
    });

    expect(server.pageRequests('/careers')).toHaveLength(2);
    expectKind(second, 'not-modified');
    expect(second.validators.contentHash).toBe(first.validators.contentHash);
  });

  it('AC-6: a 200 with one changed byte is fetched with a different contentHash', async () => {
    let body = PAGE;
    const server = await startServer({ '/careers': (req, res) => html(body)(req, res) });
    const { fetchPage } = fetcher();
    const first = await fetchPage({ url: `${server.origin}/careers`, validators: EMPTY });
    expectKind(first, 'fetched');

    body = PAGE.replace('Engineer', 'Engineeq');
    const second = await fetchPage({
      url: `${server.origin}/careers`,
      validators: first.validators,
    });

    expectKind(second, 'fetched');
    expect(second.body).toBe(body);
    expect(second.validators.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.validators.contentHash).not.toBe(first.validators.contentHash);
  });

  // ---------------------------------------------------------------- robots.txt

  it('AC-7: robots.txt disallowing the path for JobAlertsBot gives robots-disallowed and no page request', async () => {
    const server = await startServer({
      '/robots.txt': robots('User-agent: JobAlertsBot\nDisallow: /jobs\n'),
      '/jobs': html(PAGE),
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/jobs`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.reason).toBe('robots-disallowed');
    expect(server.pageRequests('/jobs')).toHaveLength(0);
  });

  it('AC-8: a JobAlertsBot group that allows the path wins over a * group that disallows it', async () => {
    const server = await startServer({
      '/robots.txt': robots('User-agent: *\nDisallow: /\n\nUser-agent: JobAlertsBot\nAllow: /\n'),
      '/jobs': html(PAGE),
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/jobs`, validators: EMPTY });

    expectKind(result, 'fetched');
    expect(server.pageRequests('/jobs')).toHaveLength(1);
  });

  it('AC-9: robots.txt returning 404 allows the page', async () => {
    const server = await startServer({ '/robots.txt': status(404), '/jobs': html(PAGE) });

    const result = await fetcher().fetchPage({ url: `${server.origin}/jobs`, validators: EMPTY });

    expectKind(result, 'fetched');
    expect(server.robotsRequests()).toHaveLength(1);
  });

  it('AC-10: robots.txt returning 500 gives robots-disallowed and no page request', async () => {
    const server = await startServer({ '/robots.txt': status(500), '/jobs': html(PAGE) });

    const result = await fetcher().fetchPage({ url: `${server.origin}/jobs`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.reason).toBe('robots-disallowed');
    expect(server.pageRequests('/jobs')).toHaveLength(0);
  });

  it('AC-11: robots.txt is requested once per origin within 24 hours, and again after', async () => {
    const clock = createClock();
    const server = await startServer({
      '/robots.txt': robots('User-agent: *\nAllow: /\n'),
      '/one': html(PAGE),
      '/two': html(PAGE),
    });
    const { fetchPage } = fetcher(clock);

    expectKind(await fetchPage({ url: `${server.origin}/one`, validators: EMPTY }), 'fetched');
    expectKind(await fetchPage({ url: `${server.origin}/two`, validators: EMPTY }), 'fetched');
    expect(server.robotsRequests()).toHaveLength(1);

    clock.advance(DAY_MS + 1000);
    expectKind(await fetchPage({ url: `${server.origin}/one`, validators: EMPTY }), 'fetched');
    expect(server.robotsRequests()).toHaveLength(2);
  });

  it('AC-12: a redirect to another origin whose robots.txt disallows the target gives robots-disallowed', async () => {
    const other = await startServer({
      '/robots.txt': robots('User-agent: *\nDisallow: /target\n'),
      '/target': html(PAGE),
    });
    const server = await startServer({ '/jump': redirect(`${other.origin}/target`) });

    const result = await fetcher().fetchPage({ url: `${server.origin}/jump`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.reason).toBe('robots-disallowed');
    expect(other.robotsRequests()).toHaveLength(1);
    expect(other.pageRequests('/target')).toHaveLength(0);
  });

  // ---------------------------------------------------------------- Rate limit

  it('AC-13: two fetches to one host started together are at least the per-host gap apart', async () => {
    const clock = createClock();
    const server = await startServer({ '/one': html(PAGE), '/two': html(PAGE) }, clock);
    const { fetchPage } = fetcher(clock);

    const results = await Promise.all([
      fetchPage({ url: `${server.origin}/one`, validators: EMPTY }),
      fetchPage({ url: `${server.origin}/two`, validators: EMPTY }),
    ]);

    for (const result of results) expectKind(result, 'fetched');
    const times = [...server.pageRequests('/one'), ...server.pageRequests('/two')]
      .map((r) => r.at)
      .sort((a, b) => a - b);
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(GAP_MS);
  });

  it("AC-13: fetches to two different hosts don't wait for each other", async () => {
    const clock = createClock();
    const server = await startServer({ '/one': html(PAGE), '/two': html(PAGE) }, clock);
    const { fetchPage } = fetcher(clock);

    const results = await Promise.all([
      fetchPage({ url: `http://127.0.0.1:${server.port}/one`, validators: EMPTY }),
      fetchPage({ url: `http://localhost:${server.port}/two`, validators: EMPTY }),
    ]);

    for (const result of results) expectKind(result, 'fetched');
    const [one] = server.pageRequests('/one');
    const [two] = server.pageRequests('/two');
    expect(one?.host).toBe(`127.0.0.1:${server.port}`);
    expect(two?.host).toBe(`localhost:${server.port}`);
    expect(Math.abs(two!.at - one!.at)).toBeLessThan(GAP_MS);
  });

  // ---------------------------------------------------------------- Failures

  it('AC-14: a server that does not respond within 20 seconds gives timeout', async () => {
    const clock = createClock();
    const server = await startServer({
      '/slow': () => {
        // Never answers.
      },
    });

    const pending = fetcher(clock).fetchPage({ url: `${server.origin}/slow`, validators: EMPTY });
    await waitFor(() => server.pageRequests('/slow').length === 1);
    clock.advance(TIMEOUT_MS);
    const result = await pending;

    expectKind(result, 'failed');
    expect(result.reason).toBe('timeout');
  });

  it('AC-15: a refused connection gives network', async () => {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const result = await fetcher().fetchPage({
      url: `http://127.0.0.1:${port}/careers`,
      validators: EMPTY,
    });

    expectKind(result, 'failed');
    expect(result.reason).toBe('network');
  });

  it('AC-16: 404 gives http-4xx and 500 gives http-5xx, each naming the status code', async () => {
    const server = await startServer({ '/missing': status(404), '/broken': status(500) });
    const { fetchPage } = fetcher();

    const missing = await fetchPage({ url: `${server.origin}/missing`, validators: EMPTY });
    const broken = await fetchPage({ url: `${server.origin}/broken`, validators: EMPTY });

    expectKind(missing, 'failed');
    expect(missing.reason).toBe('http-4xx');
    expect(missing.message).toContain('404');
    expectKind(broken, 'failed');
    expect(broken.reason).toBe('http-5xx');
    expect(broken.message).toContain('500');
  });

  it('AC-17: a 429 with Retry-After: 120 fails with retryAfterSeconds 120', async () => {
    const server = await startServer({ '/busy': status(429, { 'retry-after': '120' }) });

    const result = await fetcher().fetchPage({ url: `${server.origin}/busy`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.retryAfterSeconds).toBe(120);
  });

  it('AC-18: a chain of 6 redirects gives too-many-redirects', async () => {
    const routes: Record<string, Handler> = { '/r6': html(PAGE) };
    for (let i = 0; i < 6; i++) routes[`/r${i}`] = redirect(`/r${i + 1}`);
    const server = await startServer(routes);

    const result = await fetcher().fetchPage({ url: `${server.origin}/r0`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.reason).toBe('too-many-redirects');
    expect(server.pageRequests('/r6')).toHaveLength(0);
  });

  it('AC-18: a chain of exactly 5 redirects is still followed', async () => {
    const routes: Record<string, Handler> = { '/r5': html(PAGE) };
    for (let i = 0; i < 5; i++) routes[`/r${i}`] = redirect(`/r${i + 1}`);
    const server = await startServer(routes);

    const result = await fetcher().fetchPage({ url: `${server.origin}/r0`, validators: EMPTY });

    expectKind(result, 'fetched');
    expect(result.url).toBe(`${server.origin}/r5`);
  });

  it('AC-19: a body over 5 MB gives too-large and reading stops soon after 5 MB', async () => {
    const TOTAL = 50 * MB;
    const chunk = Buffer.alloc(64 * 1024, 'a');
    let written = 0;
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    const server = await startServer({
      '/huge': (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.on('close', finished);
        const pump = () => {
          while (written < TOTAL && !res.destroyed) {
            written += chunk.length;
            if (!res.write(chunk)) {
              res.once('drain', pump);
              return;
            }
          }
          if (written >= TOTAL) res.end();
        };
        pump();
      },
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/huge`, validators: EMPTY });
    await done;

    expectKind(result, 'failed');
    expect(result.reason).toBe('too-large');
    // Loose bound: socket buffers let the server write somewhat past 5 MB before backpressure.
    expect(written).toBeLessThan(20 * MB);
  });

  it('AC-20: a 200 application/pdf response gives unsupported-content-type', async () => {
    const server = await startServer({
      '/doc': (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.7');
      },
    });

    const result = await fetcher().fetchPage({ url: `${server.origin}/doc`, validators: EMPTY });

    expectKind(result, 'failed');
    expect(result.reason).toBe('unsupported-content-type');
  });

  it.each([
    'file:///etc/passwd',
    'http://localhost/careers',
    'http://10.0.0.1/careers',
    'http://169.254.169.254/latest/meta-data/',
  ])('AC-21: %s without allow-local gives invalid-url and makes no request', async (url) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = await fetcher(createClock(), { allowLocal: false }).fetchPage({
      url,
      validators: EMPTY,
    });

    expectKind(result, 'failed');
    expect(result.reason).toBe('invalid-url');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('AC-21: a local server URL without allow-local gives invalid-url and the server sees nothing', async () => {
    const server = await startServer({ '/careers': html(PAGE) });

    const result = await fetcher(createClock(), { allowLocal: false }).fetchPage({
      url: `${server.origin}/careers`,
      validators: EMPTY,
    });

    expectKind(result, 'failed');
    expect(result.reason).toBe('invalid-url');
    expect(server.requests).toHaveLength(0);
  });

  it('AC-22: fetchPage resolves with kind failed, never throwing, for every failure', async () => {
    const server = await startServer({
      '/robots.txt': robots('User-agent: JobAlertsBot\nDisallow: /blocked\n'),
      '/blocked': html(PAGE),
      '/missing': status(404),
      '/broken': status(500),
      '/busy': status(503, { 'retry-after': '30' }),
      '/doc': (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.7');
      },
      '/loop': redirect('/loop'),
    });
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const cases: Array<{ url: string; allowLocal: boolean }> = [
      { url: 'not a url', allowLocal: true },
      { url: 'ftp://example.com/careers', allowLocal: true },
      { url: 'http://10.0.0.1/', allowLocal: false },
      { url: `${server.origin}/blocked`, allowLocal: true },
      { url: `http://127.0.0.1:${closedPort}/`, allowLocal: true },
      { url: `${server.origin}/missing`, allowLocal: true },
      { url: `${server.origin}/broken`, allowLocal: true },
      { url: `${server.origin}/busy`, allowLocal: true },
      { url: `${server.origin}/doc`, allowLocal: true },
      { url: `${server.origin}/loop`, allowLocal: true },
    ];

    for (const { url, allowLocal } of cases) {
      const promise = fetcher(createClock(), { allowLocal }).fetchPage({ url, validators: EMPTY });
      await expect(promise, url).resolves.toMatchObject({ kind: 'failed' });
    }
  });

  // ---------------------------------------------------------------- Review fixes

  describe('Review fixes', () => {
    it.each([
      ['loopback.test', '127.0.0.1'],
      ['private.test', '10.0.0.1'],
      ['metadata.test', '169.254.169.254'],
      ['loopback6.test', '::1'],
      ['nat64-metadata.test', '64:ff9b::a9fe:a9fe'],
    ])(
      'AC-26: %s resolving to %s without allow-local gives invalid-url and no request',
      async (hostname, address) => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const dns = fakeLookup({ [hostname]: [address] });

        const result = await fetcher(createClock(), {
          allowLocal: false,
          lookup: dns.lookup,
        }).fetchPage({ url: `http://${hostname}/careers`, validators: EMPTY });

        expectKind(result, 'failed');
        expect(result.reason).toBe('invalid-url');
        expect(dns.calls).toContain(hostname);
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it('AC-27: a host name resolving to one public and one private address gives invalid-url', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const dns = fakeLookup({ 'mixed.test': ['93.184.215.14', '10.0.0.1'] });

      const result = await fetcher(createClock(), {
        allowLocal: false,
        lookup: dns.lookup,
      }).fetchPage({ url: 'http://mixed.test/careers', validators: EMPTY });

      expectKind(result, 'failed');
      expect(result.reason).toBe('invalid-url');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('AC-28: a redirect to a host name resolving to a private address gives invalid-url, with no request to it', async () => {
      const server = await startServer({ '/jump': redirect('http://internal.test/careers') });
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const dns = fakeLookup({ 'internal.test': ['10.0.0.1'] });

      const result = await fetcher(createClock(), {
        allowLocal: ['127.0.0.1', '::1'],
        lookup: dns.lookup,
      }).fetchPage({ url: `${server.origin}/jump`, validators: EMPTY });

      expect(server.pageRequests('/jump')).toHaveLength(1);
      expectKind(result, 'failed');
      expect(result.reason).toBe('invalid-url');
      expect(fetchedHosts(fetchSpy)).not.toContain('internal.test');
    });

    it('AC-29: a host name whose DNS lookup fails gives network', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const dns = fakeLookup({});

      const result = await fetcher(createClock(), {
        allowLocal: false,
        lookup: dns.lookup,
      }).fetchPage({ url: 'http://nowhere.test/careers', validators: EMPTY });

      expectKind(result, 'failed');
      expect(result.reason).toBe('network');
      expect(dns.calls).toContain('nowhere.test');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('AC-30: robots.txt after 12 s and the page 12 s later exceed the one 20 s budget', async () => {
      const clock = createClock();
      const held: Partial<Record<'robots' | 'page', http.ServerResponse>> = {};
      const server = await startServer({
        '/robots.txt': (_req, res) => {
          held.robots = res;
        },
        '/careers': (_req, res) => {
          held.page = res;
        },
      });

      const pending = fetcher(clock).fetchPage({
        url: `${server.origin}/careers`,
        validators: EMPTY,
      });

      await waitFor(() => held.robots !== undefined);
      clock.advance(12_000);
      held
        .robots!.writeHead(200, { 'content-type': 'text/plain' })
        .end('User-agent: *\nAllow: /\n');

      await waitFor(() => held.page !== undefined);
      clock.advance(12_000);
      // Answer after the budget has run out; a fetcher that already gave up never reads this.
      await new Promise((resolve) => setImmediate(resolve));
      if (!held.page!.destroyed) {
        held.page!.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
      }
      const result = await pending;

      expectKind(result, 'failed');
      expect(result.reason).toBe('timeout');
    });

    it("AC-31: a fetch's wait for the per-host gap doesn't count toward its 20 s budget", async () => {
      const clock = createClock();
      // Every request takes 5 s of fake time.
      const slow =
        (handler: Handler): Handler =>
        (req, res) => {
          clock.advance(5_000);
          handler(req, res);
        };
      const server = await startServer(
        {
          '/robots.txt': slow(robots('User-agent: *\nAllow: /\n')),
          '/one': slow(html(PAGE)),
          '/two': slow(html(PAGE)),
        },
        clock,
      );
      const { fetchPage } = fetcher(clock);

      const [one, two] = await Promise.all([
        fetchPage({ url: `${server.origin}/one`, validators: EMPTY }),
        fetchPage({ url: `${server.origin}/two`, validators: EMPTY }),
      ]);

      expectKind(one, 'fetched');
      expectKind(two, 'fetched');
      const times = [...server.pageRequests('/one'), ...server.pageRequests('/two')]
        .map((r) => r.at)
        .sort((a, b) => a - b);
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(GAP_MS);
    });
  });
});
