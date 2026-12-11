// Sends one rendered alert email through Resend's HTTP API (docs/specs/alert-email.md, AC-8..AC-12).

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;

export interface AlertEmailSenderOptions {
  /** Resend API key. Never logged and never put in a result message. */
  apiKey: string;
  /** `from` address, e.g. `Job Alerts <alerts@example.com>` (ALERT_FROM_EMAIL). */
  from: string;
  /** Defaults to the global `fetch`, looked up at send time. */
  fetch?: typeof fetch;
  /** Defaults to 10 seconds. */
  timeoutMs?: number;
}

export interface SendAlertEmailInput {
  to: string;
  email: { subject: string; text: string; html: string };
  unsubscribeUrl: string;
  idempotencyKey: string;
}

export type SendAlertEmailResult =
  { ok: true; id: string } | { ok: false; permanent: boolean; message: string };

export type SendAlertEmail = (input: SendAlertEmailInput) => Promise<SendAlertEmailResult>;

/**
 * Returns `sendAlertEmail`, bound to one API key and sender. It never throws: a network error,
 * a timeout, HTTP 429 or 5xx is temporary (`permanent: false`); any other 4xx is permanent.
 */
export function createAlertEmailSender(options: AlertEmailSenderOptions): SendAlertEmail {
  const { apiKey, from, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const redact = (message: string) => (apiKey ? message.replaceAll(apiKey, '[redacted]') : message);

  return async function sendAlertEmail(input) {
    const doFetch = options.fetch ?? globalThis.fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Resend request timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    try {
      const response = await doFetch(RESEND_EMAILS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': input.idempotencyKey,
        },
        body: JSON.stringify({
          from,
          to: [input.to],
          subject: input.email.subject,
          text: input.email.text,
          html: input.email.html,
          headers: {
            'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await readErrorDetail(response);
        const permanent =
          response.status >= 400 && response.status < 500 && response.status !== 429;
        return {
          ok: false,
          permanent,
          message: redact(`Resend answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`),
        };
      }

      const body: unknown = await response.json();
      const id = (body as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || id === '') {
        // Resend accepted the request; a retry with the same idempotency key won't send twice.
        return { ok: false, permanent: false, message: 'Resend answered 2xx without an email id' };
      }
      return { ok: true, id };
    } catch (error) {
      const reason = controller.signal.aborted
        ? `Resend request timed out after ${timeoutMs} ms`
        : `Resend request failed: ${error instanceof Error ? error.message : String(error)}`;
      return { ok: false, permanent: false, message: redact(reason) };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Resend's error `message`, or a short slice of the body. Never throws. */
async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      if (typeof parsed.message === 'string') return parsed.message.slice(0, 200);
    } catch {
      // Not JSON: fall through to the raw text.
    }
    return text.slice(0, 200);
  } catch {
    return '';
  }
}
