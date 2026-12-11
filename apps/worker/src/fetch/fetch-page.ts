import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { FetchFailure, FetchPage, FetchResult, Validators } from './types.ts';
import { type AllowLocal, checkAddresses, checkUrl, type Lookup } from './url-guard.ts';

/** One budget per `fetchPage` call: every redirect hop and the body together (spec Decision 12). */
export const FETCH_BUDGET_MS = 20_000;
export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
const BOT_TOKEN = 'JobAlertsBot';
const BOT_VERSION = '0.1';
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export interface PageFetcherOptions {
  /** Public page that says what the bot is and how to contact us; goes in the User-Agent. */
  botInfoUrl: string;
  /** Milliseconds since the epoch. Injected so tests can use a fake clock. */
  now?: () => number;
  /** Resolves after `ms`; rejects when `signal` aborts. Injected so tests can use a fake clock. */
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
function fail(reason: FetchFailure, message: string, retryAfterSeconds?: number): Failed {
  return retryAfterSeconds === undefined
    ? { kind: 'failed', reason, message }
    : { kind: 'failed', reason, message, retryAfterSeconds };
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

/** Create the worker's page fetcher. */
export function createPageFetcher(options: PageFetcherOptions): { fetchPage: FetchPage } {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const allowLocal = options.allowLocal ?? false;
  const lookup = options.lookup ?? defaultLookup;
  const userAgent = `${BOT_TOKEN}/${BOT_VERSION} (+${options.botInfoUrl})`;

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

      const outcome = await timed(url, budget, headers, (response, abort) =>
        handlePage(url, response, abort, validators),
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
