---
status: draft # draft | approved | implemented | superseded
phase: MVP # Foundations | MVP | v1 | Mobile and polish | Later
packages: [worker, shared]
---

# Alert email

## Problem

The product's output is an email that lists the new jobs matching a watch, each with its title, link and the keyword it matched, and that never arrives twice. It must also carry a working one-click unsubscribe, because inbox providers require one and users need a way out. See the plan's MVP rows "Alert email with title, link and matched keyword" and "Pause, delete and one-click unsubscribe", the "Email" row of the recommended stack (Resend), and the risks "Duplicate or flood alerts" and "Emails land in spam".

## Scope

**In:**

- `renderAlertEmail(input)` in `apps/worker/src/notify/`: builds the subject, plain-text body and HTML body for one watch's unsent alerts.
- `sendAlertEmail(input)`: sends one rendered email through Resend's HTTP API with an idempotency key, and says whether a failure is temporary or permanent.
- Unsubscribe links: a signed, per-watch token in the email body and in the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (RFC 8058).
- `verifyUnsubscribeToken(token)` in `packages/shared`, so the API can check a token later without the worker.
- New worker env variables for Resend, the sender address, the app URL and the token secret.

**Out (and where it goes instead):**

- Loading unsent alerts, setting `sentAt`, the `send-alerts` job and its retries: `watch-check` (Decision 8 there, AC-11, AC-12, AC-26).
- The unsubscribe endpoint that receives the click and pauses the watch: `watch-management` (it owns pausing). Until it exists, M1 alerts go only to the developer (see Open questions).
- Magic-link sign-in emails: `auth-magic-link`.
- Daily digest: v1 (plan: "Daily digest option").
- Health alert emails when a page breaks: v1.
- SPF, DKIM and DMARC on the sending domain: a manual setup step in Resend and DNS, listed in the PR's Risks, not code.
- Bounce and complaint webhooks from Resend: v1.

## Behaviour

```ts
renderAlertEmail(input: {
  watch: { id: string; url: string };
  postings: Array<{ title: string; url: string; matchedKeywords: string[] }>;
  unsubscribeUrl: string;
}): { subject: string; text: string; html: string };

sendAlertEmail(input: {
  to: string;
  email: { subject: string; text: string; html: string };
  unsubscribeUrl: string;
  idempotencyKey: string;
}): Promise<{ ok: true; id: string } | { ok: false; permanent: boolean; message: string }>;
```

- **Subject:** `1 new job: <title>` for one posting, `<n> new jobs at <host>` for more, where `<host>` is the watch URL's host without `www.`. At most 120 characters, cut with `…`.
- **Body:** one entry per posting, in the order given, with its title, its URL as a link, and `Matched: <keywords>` (left out when the list is empty, which happens for a watch with no include keywords). Then a line naming the watched page, and an unsubscribe link. Titles, URLs and keywords are HTML-escaped in the HTML body. Only `http:` and `https:` posting URLs become links.
- **Sending:** `POST https://api.resend.com/emails` with Node's built-in `fetch` (no SDK, Decision 1), `from` set to `ALERT_FROM_EMAIL`, the `Idempotency-Key` header, and the `List-Unsubscribe: <url>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers. Requests time out after 10 seconds.
- **Idempotency key:** `alert/<watchId>/<sha256 of the sorted posting keys>`, built by the caller with `alertIdempotencyKey(watchId, postingKeys)`. Resend keeps a key for 24 hours, so a retry after "Resend accepted it, then the worker crashed" doesn't send a second email (closes the gap in `watch-check` Decision 8).
- **Failures:** a network error, a timeout, HTTP 429 or any 5xx is temporary (`permanent: false`), so `send-alerts` throws and BullMQ retries. Any other 4xx (such as 422 for an invalid address) is permanent: retrying can't help. `sendAlertEmail` never throws, and its `message` never contains the API key.
- **Unsubscribe token:** `<watchId>.<base64url HMAC-SHA256(watchId, UNSUBSCRIBE_SECRET)>`. The URL is `<APP_URL>/unsubscribe/<token>`. The token doesn't expire (Decision 3).

**Env (worker):** `RESEND_API_KEY` (secret, never logged), `ALERT_FROM_EMAIL` (e.g. `Job Alerts <alerts@example.com>`), `APP_URL` (http/https), `UNSUBSCRIBE_SECRET` (at least 32 characters). `.env.example` gets placeholders only.

## Acceptance criteria

Test files: `apps/worker/src/notify/render-alert-email.test.ts` and `apps/worker/src/notify/send-alert-email.test.ts` (fetch mocked; no request leaves the test). Token tests: `packages/shared/src/unsubscribe-token.test.ts`.

### Content

- **AC-1:** Given one posting "Senior Engineer" matched by `engineer`, when rendered, then the subject is `1 new job: Senior Engineer`, and both bodies contain the title, the posting URL and `Matched: engineer`.
- **AC-2:** Given 3 postings from `https://www.acme.com/careers`, when rendered, then the subject is `3 new jobs at acme.com` and the bodies list the 3 postings in the order given.
- **AC-3:** Given a posting with no matched keywords, when rendered, then no `Matched:` line appears for it.
- **AC-4:** Given a title `<script>alert(1)</script> & Co`, when rendered, then the HTML body contains `&lt;script&gt;` and `&amp; Co`, and no `<script>` tag.
- **AC-5:** Given a posting URL `javascript:alert(1)`, when rendered, then the HTML body has no `href` with that URL.
- **AC-6:** Given a title of 200 characters and one posting, when rendered, then the subject is at most 120 characters and ends with `…`.
- **AC-7:** Given any input, when rendered, then both bodies contain the unsubscribe URL and the watched page's URL.

### Sending

- **AC-8:** Given a rendered email, when sent, then exactly 1 request goes to `https://api.resend.com/emails` with `Authorization: Bearer <key>`, the `Idempotency-Key` header, `from` = `ALERT_FROM_EMAIL`, `to`, subject, text and HTML, and the headers `List-Unsubscribe: <unsubscribeUrl>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- **AC-9:** Given Resend answers 200 with `{ "id": "abc" }`, when sent, then the result is `{ ok: true, id: "abc" }`.
- **AC-10:** Given Resend answers 429, 500 or 503, or the request fails with a network error or runs past 10 seconds, when sent, then the result is `ok: false` with `permanent: false`.
- **AC-11:** Given Resend answers 400, 401, 403 or 422, when sent, then the result is `ok: false` with `permanent: true`.
- **AC-12:** Given any failure, then `sendAlertEmail` resolves without throwing and `message` doesn't contain the API key.
- **AC-13:** Given the same watch id and the same posting keys in a different order, when `alertIdempotencyKey` is built twice, then both keys are equal. Given one more posting key, then the key differs.

### Unsubscribe token

- **AC-14:** Given a token made for watch W with secret S, when verified with S, then the result is W.
- **AC-15:** Given a token whose watch id or signature was changed by one character, or one made with another secret, when verified, then the result is `null`.

### Environment

- **AC-16:** Given the worker env without `RESEND_API_KEY`, `ALERT_FROM_EMAIL`, `APP_URL` or `UNSUBSCRIBE_SECRET`, or with an `UNSUBSCRIBE_SECRET` under 32 characters, when parsed, then `parseEnv` throws an error naming each bad variable and never its value. (Test file `apps/worker/src/env.test.ts`.)

## Decisions

Proposed in this draft; to be confirmed by the product owner.

1. **No Resend SDK.** One `fetch` call covers the API, keeps the dependency list short (`AGENTS.md`: prefer existing tooling), and lets the existing network-guard tests mock it.
2. **One email per check, listing every new match** (already `watch-check` Decision 1). This spec only renders and sends it.
3. **Unsubscribe is per watch and doesn't expire.** The link pauses that one watch, which fits "Pause, delete and one-click unsubscribe". A link in an old email still works, as inbox providers expect.

## Open questions

- [ ] What does unsubscribe do: pause the one watch, or stop all of the user's alerts? Default: **pause that watch** (Decision 3).
- [ ] The unsubscribe endpoint belongs to the API, which doesn't exist yet. Is it OK for M1 alerts to go only to you, with the link pointing at a page that isn't live yet? Default: **yes**; `watch-management` builds the endpoint before any second user (M2).
- [ ] Which sending address and domain? Default: **a subdomain you own, such as `alerts.<your domain>`, verified in Resend with SPF and DKIM**. You set this up in Resend; the code only reads `ALERT_FROM_EMAIL`.
- [ ] Should the email be plain or lightly styled? Default: **plain**: a simple HTML list and a text version, no images or tracking pixels.

## Dependencies

- `watch-check` (approved): its `send-alerts` job calls `renderAlertEmail` and `sendAlertEmail`, throws when `permanent` is false, and decides what to store for a permanent failure.
- `keyword-matching` (approved): supplies `matchedKeywords`.
- `posting-extraction` (implemented): supplies posting titles, URLs and keys.
- `watch-management`: will serve `/unsubscribe/<token>` with `verifyUnsubscribeToken` and pause the watch.
- `monorepo-bootstrap`: worker env parsing.
