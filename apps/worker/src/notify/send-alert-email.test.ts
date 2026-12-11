import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlertEmailSender } from './send-alert-email.ts';

const API_KEY = 're_test_SECRETAPIKEY_0123456789';
const FROM = 'Job Alerts <alerts@example.com>';

const input = {
  to: 'dev@example.com',
  email: {
    subject: '1 new job: Senior Engineer',
    text: 'Senior Engineer\nhttps://www.acme.com/jobs/42\nMatched: engineer',
    html: '<p><a href="https://www.acme.com/jobs/42">Senior Engineer</a></p>',
  },
  unsubscribeUrl: 'https://app.example.org/unsubscribe/watch-1.c2lnbmF0dXJl',
  idempotencyKey: 'alert/watch-1/abc123',
};

type FetchArgs = Parameters<typeof fetch>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeFetch(respond: (...args: FetchArgs) => Promise<Response>) {
  return vi.fn<typeof fetch>(respond);
}

function headerValue(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('alert-email', () => {
  it('AC-8: sends exactly one POST to Resend with auth, idempotency key, from, to, content and unsubscribe headers', async () => {
    const fetchMock = fakeFetch(() => Promise.resolve(jsonResponse(200, { id: 'abc' })));
    vi.stubGlobal('fetch', fetchMock);
    const sendAlertEmail = createAlertEmailSender({ apiKey: API_KEY, from: FROM });

    await sendAlertEmail(input);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    expect(headerValue(init, 'authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headerValue(init, 'idempotency-key')).toBe(input.idempotencyKey);
    expect(headerValue(init, 'content-type')).toContain('application/json');

    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      from: FROM,
      subject: input.email.subject,
      text: input.email.text,
      html: input.email.html,
    });
    expect([body.to].flat()).toEqual([input.to]);
    expect(body.headers).toEqual({
      'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('AC-8: uses an injected fetch instead of the global one', async () => {
    const globalFetch = fakeFetch(() => Promise.resolve(jsonResponse(200, { id: 'global' })));
    vi.stubGlobal('fetch', globalFetch);
    const injected = fakeFetch(() => Promise.resolve(jsonResponse(200, { id: 'abc' })));
    const sendAlertEmail = createAlertEmailSender({ apiKey: API_KEY, from: FROM, fetch: injected });

    await sendAlertEmail(input);

    expect(injected).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('AC-9: a 200 with { id: "abc" } gives { ok: true, id: "abc" }', async () => {
    const sendAlertEmail = createAlertEmailSender({
      apiKey: API_KEY,
      from: FROM,
      fetch: fakeFetch(() => Promise.resolve(jsonResponse(200, { id: 'abc' }))),
    });

    await expect(sendAlertEmail(input)).resolves.toEqual({ ok: true, id: 'abc' });
  });

  it.each([429, 500, 503])('AC-10: HTTP %i is a temporary failure', async (status) => {
    const sendAlertEmail = createAlertEmailSender({
      apiKey: API_KEY,
      from: FROM,
      fetch: fakeFetch(() =>
        Promise.resolve(jsonResponse(status, { name: 'error', message: 'try later' })),
      ),
    });

    const result = await sendAlertEmail(input);

    expect(result).toMatchObject({ ok: false, permanent: false });
  });

  it('AC-10: a network error is a temporary failure', async () => {
    const sendAlertEmail = createAlertEmailSender({
      apiKey: API_KEY,
      from: FROM,
      fetch: fakeFetch(() => Promise.reject(new TypeError('fetch failed'))),
    });

    const result = await sendAlertEmail(input);

    expect(result).toMatchObject({ ok: false, permanent: false });
  });

  it('AC-10: a request still pending after 10 seconds is aborted and is a temporary failure', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hanging = fakeFetch((_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
      });
    });
    const sendAlertEmail = createAlertEmailSender({ apiKey: API_KEY, from: FROM, fetch: hanging });

    let settled: unknown;
    const pending = sendAlertEmail(input).then((result) => {
      settled = result;
      return result;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBeUndefined();
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ ok: false, permanent: false });
  });

  it.each([400, 401, 403, 422])('AC-11: HTTP %i is a permanent failure', async (status) => {
    const sendAlertEmail = createAlertEmailSender({
      apiKey: API_KEY,
      from: FROM,
      fetch: fakeFetch(() =>
        Promise.resolve(jsonResponse(status, { name: 'validation_error', message: 'bad' })),
      ),
    });

    const result = await sendAlertEmail(input);

    expect(result).toMatchObject({ ok: false, permanent: true });
  });

  const echoesKey: Array<[string, () => Promise<Response>]> = [
    [
      'a 401 whose body echoes the key',
      () => Promise.resolve(jsonResponse(401, { message: `API key ${API_KEY} is invalid` })),
    ],
    [
      'a 500 whose body echoes the key',
      () => Promise.resolve(new Response(`boom ${API_KEY}`, { status: 500 })),
    ],
    [
      'a network error whose message holds the key',
      () => Promise.reject(new Error(`failed with Bearer ${API_KEY}`)),
    ],
    [
      'a 200 whose body is not JSON',
      () => Promise.resolve(new Response(`not json ${API_KEY}`, { status: 200 })),
    ],
    [
      'a fetch that throws synchronously',
      () => {
        throw new Error(`sync ${API_KEY}`);
      },
    ],
  ];

  it.each(echoesKey)(
    'AC-12: %s resolves without throwing and hides the API key',
    async (_name, respond) => {
      const sendAlertEmail = createAlertEmailSender({
        apiKey: API_KEY,
        from: FROM,
        fetch: fakeFetch(respond),
      });

      const result = await sendAlertEmail(input);

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(typeof result.message).toBe('string');
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.message).not.toContain(API_KEY);
      expect(result.message).not.toContain('SECRETAPIKEY');
    },
  );
});
