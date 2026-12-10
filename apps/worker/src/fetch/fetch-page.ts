import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { setTimeout as delay } from 'node:timers/promises';
import robotsParser from 'robots-parser';
import type { FetchFailure, FetchPage, FetchResult, Validators } from './types.ts';
import { type AllowLocal, checkAddresses, checkUrl, type Lookup } from './url-guard.ts';

/** Minimum time between two page requests to one host (spec Decision 3). */
export const HOST_GAP_MS = 10_000;
/**
 * One budget per `fetchPage` call: robots.txt, every redirect hop and the body together, not
 * counting per-host gap waits (spec Decision 12).
 */
export const FETCH_BUDGET_MS = 20_000;
export const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** RFC 9309: parse at least the first 500 KiB of robots.txt. */
const MAX_ROBOTS_BYTES = 500 * 1024;
const ROBOTS_TOKEN = 'JobAlertsBot';
const BOT_VERSION = '0.1';
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export interface PageFetcherOptions {
  /** Public page that says what the bot is and how to contact us; goes in the User-Agent. */
  botInfoUrl: string;
  /** Milliseconds since the epoch. Injected so tests can use a fake clock. */
  now?: () => number;
  /**
   * Resolves after `ms`; rejects when `signal` aborts. Injected so tests can use a fake clock.
   * Called with a signal for the budget deadline, without one for the per-host gap wait.
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Resolves a host name to every address. Default: `node:dns/promises` with `all: true`. */
  lookup?: Lookup;
  /**
   * Tests only: `true` skips the local and private address checks; a list allows just those
   * addresses (a local test server) past them.
   */
  allowLocal?: AllowLocal;
}

/** Network time one `fetchPage` call has used so far. */
interface Budget {
  usedMs: number;
}

type Failed = Extract<FetchResult, { kind: 'failed' }>;
interface Redirect {
  redirect: string | null;
}
interface RobotsRules {
  isDisallowed(url: string, ua?: string): boolean | undefined;
}

const ALLOW_ALL: RobotsRules = { isDisallowed: () => false };

function fail(reason: FetchFailure, message: string, retryAfterSeconds?: number): Failed {
  return retryAfterSeconds === undefined
    ? { kind: 'failed', reason, message }
    : { kind: 'failed', reason, message, retryAfterSeconds };
}

function isFailed(value: unknown): value is Failed {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'failed';
}

function isRedirect(value: unknown): value is Redirect {
  return typeof value === 'object' && value !== null && 'redirect' in value;
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  return `${error.message}${cause}`;
}

const defaultLookup: Lookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, signal ? { signal } : {});

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** Read at most `limit` bytes. Past that, stop reading and abort the request. */
async function readBody(
  response: Response,
  limit: number,
  abort: () => void,
): Promise<{ bytes: Buffer; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: Buffer.alloc(0), truncated: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = limit - total;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      abort();
      await reader.cancel().catch(() => undefined);
      return { bytes: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(value);
    total += value.byteLength;
  }
  return { bytes: Buffer.concat(chunks), truncated: false };
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Retry-After as delta-seconds or an HTTP date. */
function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

/**
 * Create the worker's page fetcher. The robots.txt cache and the per-host rate limit belong to
 * the returned instance, so one worker process should share one fetcher.
 */
export function createPageFetcher(options: PageFetcherOptions): { fetchPage: FetchPage } {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const allowLocal = options.allowLocal ?? false;
  const lookup = options.lookup ?? defaultLookup;
  const userAgent = `${ROBOTS_TOKEN}/${BOT_VERSION} (+${options.botInfoUrl})`;

  const robotsCache = new Map<string, { expires: number; rules: Promise<RobotsRules | Failed> }>();
  const hostQueues = new Map<string, Promise<void>>();
  const lastRequestAt = new Map<string, number>();

  /**
   * One HTTP request inside the fetch's budget: resolve and check the host's addresses, send it,
   * and let `onResponse` handle the response, body included. Its time is added to `budget`.
   */
  async function timed<T>(
    url: URL,
    budget: Budget,
    headers: Record<string, string>,
    onResponse: (response: Response, abort: () => void) => Promise<T>,
  ): Promise<T | Failed> {
    const remaining = FETCH_BUDGET_MS - budget.usedMs;
    const timeout = () =>
      fail('timeout', `fetching ${url.href} ran past the ${FETCH_BUDGET_MS / 1000} s budget`);
    if (remaining <= 0) return timeout();
    const startedAt = now();
    const request = new AbortController();
    const timer = new AbortController();
    let timedOut = false;
    sleep(remaining, timer.signal).then(
      () => {
        timedOut = true;
        request.abort();
      },
      () => undefined,
    );
    try {
      const check = await checkAddresses(url, allowLocal, lookup);
      if (timedOut) return timeout();
      if (check && 'refused' in check) return fail('invalid-url', check.refused);
      if (check) return fail('network', check.lookupFailed);
      const response = await fetch(url, { headers, redirect: 'manual', signal: request.signal });
      return await onResponse(response, () => request.abort());
    } catch (error) {
      if (timedOut) return timeout();
      return fail('network', `request to ${url.href} failed: ${describeError(error)}`);
    } finally {
      timer.abort();
      budget.usedMs += Math.max(0, now() - startedAt);
    }
  }

  /** Run `request` after earlier requests to `host` and at least HOST_GAP_MS after the last one. */
  async function throttled<T>(host: string, request: () => Promise<T>): Promise<T> {
    const previous = hostQueues.get(host) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => mine);
    hostQueues.set(host, tail);
    await previous;
    try {
      const last = lastRequestAt.get(host);
      if (last !== undefined) {
        const wait = last + HOST_GAP_MS - now();
        if (wait > 0) await sleep(wait);
      }
      lastRequestAt.set(host, now());
      return await request();
    } finally {
      release();
      if (hostQueues.get(host) === tail) hostQueues.delete(host);
    }
  }

  async function loadRobots(origin: string, budget: Budget): Promise<RobotsRules | Failed> {
    const robotsUrl = new URL('/robots.txt', origin);
    let target = robotsUrl;
    for (let redirects = 0; ; redirects++) {
      const outcome = await timed(
        target,
        budget,
        { 'user-agent': userAgent, accept: 'text/plain' },
        async (response, abort): Promise<RobotsRules | Failed | Redirect> => {
          if (REDIRECT_CODES.has(response.status)) {
            await discard(response);
            return { redirect: response.headers.get('location') };
          }
          if (response.status >= 500) {
            await discard(response);
            return fail(
              'robots-disallowed',
              `robots.txt for ${origin} answered HTTP ${response.status}, so nothing is allowed until it recovers`,
            );
          }
          if (response.status < 200 || response.status >= 300) {
            // Any 4xx (and anything else unexpected) means robots.txt is unavailable: allow all.
            await discard(response);
            return ALLOW_ALL;
          }
          const { bytes } = await readBody(response, MAX_ROBOTS_BYTES, abort);
          return robotsParser(robotsUrl.href, new TextDecoder().decode(bytes));
        },
      );
      if (!isRedirect(outcome)) return outcome;
      // RFC 9309: after too many redirects, robots.txt counts as unavailable.
      if (redirects >= MAX_REDIRECTS || outcome.redirect === null) return ALLOW_ALL;
      let next: URL;
      try {
        next = new URL(outcome.redirect, target);
      } catch {
        return ALLOW_ALL;
      }
      const checked = checkUrl(next.href, allowLocal);
      if (typeof checked === 'string') {
        return fail('robots-disallowed', `robots.txt for ${origin} redirects to a refused URL`);
      }
      target = checked;
    }
  }

  /** Cached for ROBOTS_TTL_MS per origin. Failures (5xx, network, timeout) are not cached. */
  function robotsFor(url: URL, budget: Budget): Promise<RobotsRules | Failed> {
    const key = url.origin;
    const cached = robotsCache.get(key);
    if (cached && cached.expires > now()) return cached.rules;
    const entry = { expires: now() + ROBOTS_TTL_MS, rules: loadRobots(key, budget) };
    robotsCache.set(key, entry);
    void entry.rules.then((rules) => {
      if (isFailed(rules) && robotsCache.get(key) === entry) robotsCache.delete(key);
    });
    return entry.rules;
  }

  async function handlePage(
    url: URL,
    response: Response,
    abort: () => void,
    validators: Validators,
  ): Promise<FetchResult | Redirect> {
    const { status } = response;
    if (status === 304) {
      await discard(response);
      return { kind: 'not-modified', validators };
    }
    if (REDIRECT_CODES.has(status)) {
      await discard(response);
      return { redirect: response.headers.get('location') };
    }
    if (status >= 400) {
      await discard(response);
      const retryAfter =
        status === 429 || status === 503
          ? parseRetryAfter(response.headers.get('retry-after'), now())
          : undefined;
      return fail(
        status >= 500 ? 'http-5xx' : 'http-4xx',
        `HTTP ${status} from ${url.href}`,
        retryAfter,
      );
    }
    if (status < 200 || status >= 300) {
      await discard(response);
      return fail('network', `unexpected HTTP ${status} from ${url.href}`);
    }

    const header = response.headers.get('content-type') ?? '';
    const contentType = (header.split(';')[0] ?? '').trim().toLowerCase();
    if (!HTML_TYPES.has(contentType)) {
      await discard(response);
      return fail(
        'unsupported-content-type',
        `${contentType || 'no content type'} from ${url.href} is not HTML`,
      );
    }

    const { bytes, truncated } = await readBody(response, MAX_BODY_BYTES, abort);
    if (truncated) {
      return fail('too-large', `${url.href} is larger than ${MAX_BODY_BYTES / 1024 / 1024} MB`);
    }
    const next: Validators = {
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
      contentHash: createHash('sha256').update(bytes).digest('hex'),
    };
    if (next.contentHash === validators.contentHash) {
      return { kind: 'not-modified', validators: next };
    }
    return {
      kind: 'fetched',
      body: decode(bytes, header),
      url: url.href,
      contentType,
      validators: next,
    };
  }

  async function run(raw: string, validators: Validators): Promise<FetchResult> {
    const headers: Record<string, string> = {
      'user-agent': userAgent,
      accept: 'text/html,application/xhtml+xml',
    };
    if (validators.etag !== null) headers['if-none-match'] = validators.etag;
    if (validators.lastModified !== null) headers['if-modified-since'] = validators.lastModified;

    const budget: Budget = { usedMs: 0 };
    let target = raw;
    for (let redirects = 0; ; redirects++) {
      const url = checkUrl(target, allowLocal);
      if (typeof url === 'string') return fail('invalid-url', url);

      const rules = await robotsFor(url, budget);
      if (isFailed(rules)) return rules;
      if (rules.isDisallowed(url.href, ROBOTS_TOKEN) === true) {
        return fail(
          'robots-disallowed',
          `robots.txt disallows ${url.pathname} for ${ROBOTS_TOKEN}`,
        );
      }

      const outcome = await throttled(url.hostname, () =>
        timed(url, budget, headers, (response, abort) =>
          handlePage(url, response, abort, validators),
        ),
      );
      if (!isRedirect(outcome)) return outcome;
      if (outcome.redirect === null) {
        return fail('network', `redirect from ${url.href} has no Location header`);
      }
      if (redirects >= MAX_REDIRECTS) {
        return fail('too-many-redirects', `more than ${MAX_REDIRECTS} redirects from ${raw}`);
      }
      try {
        target = new URL(outcome.redirect, url).href;
      } catch {
        return fail('invalid-url', `redirect from ${url.href} has an invalid Location`);
      }
    }
  }

  /** Download one career page. Never throws: every problem is a `failed` result. */
  async function fetchPage(input: { url: string; validators: Validators }): Promise<FetchResult> {
    try {
      return await run(input.url, input.validators);
    } catch (error) {
      return fail('network', `unexpected error: ${describeError(error)}`);
    }
  }

  return { fetchPage };
}
