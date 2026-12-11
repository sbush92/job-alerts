---
status: implemented
phase: MVP
packages: [worker, db]
---

# Watch check

## Problem

The product's core promise is a keyword-matched email soon after a job appears, with no duplicates and no missed postings. A watch check is the single job that delivers this: one run per watch per poll. See the plan's "What happens on each check" section and the MVP rows "Baseline on first fetch", "Diff against stored postings and match keywords" and "Alert email".

## Scope

**In:**

- Running the steps of one check in order: fetch → extract → diff → match → alert.
- Baseline on the first successful check.
- Storing postings and deduplicating them by stable key.
- Deciding which postings trigger an alert, and making sure each one alerts at most once.
- Updating the watch's health fields (status, timestamps, failure count, last posting count).
- Recording alerts in an outbox and delivering them with a separate `send-alerts` job (Decision 8).

**Out (and where it goes instead):**

- How pages are fetched (robots.txt, User-Agent, rate limits, ETag): `page-fetching`.
- How postings are extracted and how the stable key is built: `posting-extraction`.
- Keyword rules (case, whole words, all-or-any): `keyword-matching`.
- Email content, unsubscribe, sending to unsubscribed users: `alert-email`.
- Scheduling, poll frequency and repeatable jobs: `watch-management`.
- The worker runtime, `user` and `watch` tables: `monorepo-bootstrap`.
- Health alert emails to users: v1.

## Behaviour

A BullMQ job `watch-check` with payload `{ watchId }` (schema in `packages/shared`) runs these steps:

1. Load the watch. If it is paused or deleted, stop without doing anything.
2. Fetch the page. If the result is _not modified_ (HTTP 304 or identical content hash), record the check and stop.
3. Extract postings. Each posting has a stable `key`, a `title` and a `url`.
4. If the watch has no baseline yet, store every posting as a baseline, set `baselinedAt` and stop. No alerts.
5. Otherwise, postings whose key isn't stored for this watch are **new**. Store them all.
6. Match the new postings against the watch's keywords. Store the new postings and an unsent alert row for each match **in one transaction**.
7. If the watch has any unsent alerts, enqueue a `send-alerts` job for it (one job per watch, so duplicates merge).

The `send-alerts` job loads the watch's unsent alerts, sends **one** email listing them, and sets `sentAt`. On a temporary send failure it throws, so BullMQ retries it with exponential backoff. Fetch, extract and email are injected dependencies, so the processors can be tested with fakes. The worker registers `watch-check` only once real fetch, extract and email implementations exist (Decision 5).

Proposed data (final shape is set in `packages/db`):

- **watch** (health columns added to the `monorepo-bootstrap` table): `status` (`ok` | `failing` | `empty`), `baselinedAt`, `lastCheckedAt` (last attempt), `lastSucceededAt` (last successful fetch, including not modified), `lastChangedAt` (new postings last found), `lastPostingCount` (null until the first successful extraction), `consecutiveFailures`, `lastError`
- **posting:** `watchId`, `key`, `title`, `url`, `firstSeenAt`, `lastSeenAt`, unique on (`watchId`, `key`)
- **alert:** `watchId`, `postingKey`, `matchedKeywords`, `sentAt` (null = unsent, the outbox), unique on (`watchId`, `postingKey`)

## Acceptance criteria

Test file: `apps/worker/src/jobs/watch-check.test.ts`. Fetch, clock and email are mocked; pages come from `test-fixtures/careers-pages/`.

### Baseline

- **AC-1:** Given a watch with no baseline, when a check succeeds and extracts N postings, then N postings are stored, `baselinedAt` is set and **0** emails are sent.
- **AC-2:** Given a watch with no baseline, when a check extracts 0 postings, then `baselinedAt` is still set, and a posting that appears on the next check is treated as new.
- **AC-3:** Given a watch with no baseline, when the first check fails, then `baselinedAt` stays empty and the next successful check is the baseline (AC-1 applies).

### No change

- **AC-4:** Given a baselined watch, when the fetch reports _not modified_, then extraction doesn't run, no posting or alert rows are written, `lastCheckedAt` is updated and `lastChangedAt` is unchanged.

### New postings

- **AC-5:** Given a baselined watch, when a check finds a new posting that matches the keywords, then the posting is stored, exactly **1** email is sent to the watch owner containing its title, URL and matched keyword(s), and `lastChangedAt` is updated.
- **AC-6:** Given a baselined watch, when a check finds a new posting that matches no include keyword, then the posting is stored and **0** emails are sent.
- **AC-7:** Given a baselined watch, when a new posting matches an include keyword _and_ an exclude keyword, then the posting is stored and **0** emails are sent.
- **AC-8:** Given a baselined watch, when one check finds several new matching postings, then **1** email is sent that lists all of them. (Decision 1.)

### Duplicates

- **AC-9:** Given a posting that is already stored, when it appears again on a later check, then no new posting row is created, its `lastSeenAt` is updated and **0** emails are sent for it.
- **AC-10:** Given a posting that has disappeared from the page, when it reappears with the same key, then **0** emails are sent for it.
- **AC-11:** Given a check that recorded an alert, when the same job is retried (e.g. a BullMQ retry after a crash), then the total emails sent for that posting is still **1**.
- **AC-12:** Given the alert row exists but the email send failed, when the `send-alerts` job retries, then the email is sent and `sentAt` is set, with a total of **1** delivered email. (Decision 8; test file `apps/worker/src/jobs/send-alerts.test.ts`.)

### Failures

- **AC-13:** Given any watch, when the fetch fails (network error, timeout, HTTP 4xx/5xx or robots.txt disallow), then no postings change, **0** emails are sent, `consecutiveFailures` goes up by 1, `lastError` is recorded, and the job completes without throwing.
- **AC-14:** Given a watch with 2 consecutive failures, when the 3rd consecutive check fails, then `status` becomes `failing`. (Decision 2.)
- **AC-15:** Given a `failing` watch, when a check succeeds, then `status` becomes `ok`, `consecutiveFailures` is reset to 0 and `lastError` is cleared.
- **AC-16:** Given a baselined watch whose last successful check found at least 1 posting, when a check extracts **0** postings, then stored postings are kept, **0** emails are sent and `status` becomes `empty` (a suspected broken extractor, not "all jobs removed").
- **AC-27:** Given any watch, when extraction returns `ok: false` (`unsupported-page` or `layout-changed`), then no postings change, **0** emails are sent, `consecutiveFailures` goes up by 1, `lastError` is set to the extraction `message`, `lastSucceededAt` is unchanged, and 3 consecutive failures set `status` to `failing`, as for a fetch failure. (Decision 9.)

### Disappeared postings

- **AC-18:** Given a stored posting, when a successful check doesn't find it on the page, then the posting row is kept and its `lastSeenAt` is unchanged. (Decision 3.)

### Keyword changes

- **AC-19:** Given a stored posting that didn't match the old keywords, when the user changes keywords so that it matches and the next check finds it again, then **0** emails are sent for it. Only postings first seen after the change can alert. (Decision 4.)

### Health timestamps and counts

- **AC-20:** Given any watch that isn't paused, when a check fails, then `lastCheckedAt` is updated and `lastSucceededAt` is unchanged. When a check succeeds or reports _not modified_, both are updated. (Decision 6.)
- **AC-21:** Given a watch with `status` `empty` and `lastPostingCount` N ≥ 1, when the next check also extracts **0** postings, then `status` stays `empty` and `lastPostingCount` stays N. When a later check extracts ≥ 1 posting, `status` becomes `ok` and `lastPostingCount` is set to the new count. (Decision 7.)
- **AC-22:** Given a `failing` watch, when the fetch reports _not modified_, then `status` becomes `ok`, `consecutiveFailures` is reset to 0 and `lastError` is cleared. (Decision 6.)
- **AC-23:** Given a watch with no baseline, when the first successful check extracts **0** postings, then `status` is `ok`, not `empty`, and `lastPostingCount` is 0.

### Alert outbox

- **AC-24:** Given new matching postings, when storing the alert rows fails, then none of that check's new posting rows are stored either, so the next check treats them as new again. (Decision 8; integration test `apps/worker/src/store/watch-check-store.int.test.ts`.)
- **AC-25:** Given a successful check that leaves the watch with unsent alerts (new ones, or older ones whose send failed), when the check finishes, then exactly one `send-alerts` job is queued for that watch, even if the check runs twice. (Decision 8.)
- **AC-26:** Given unsent alerts and a temporary email failure, when `send-alerts` runs, then it throws so BullMQ retries it, and `sentAt` stays null. (Decision 8; test file `apps/worker/src/jobs/send-alerts.test.ts`.)

### Paused

- **AC-17:** Given a paused watch, when its check runs, then the fetch isn't called and no watch, posting or alert data changes.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **One email per check** listing all new matching postings, not one email per posting (AC-8).
2. **3 consecutive failed checks** set `status` to `failing` (AC-14).
3. **Disappeared postings are kept.** `lastSeenAt` stops updating, and nothing is deleted in the MVP (AC-18).
4. **Keyword changes don't alert on stored postings.** Only postings first seen after the change can alert (AC-19).

Resolved with the product owner on 2026-12-06, after planning surfaced them:

5. **Done with injected dependencies.** This spec is `implemented` when every criterion passes with fakes for fetch, extract, match and email, **and** the real database store passes its integration tests. The worker registers `watch-check` only when real fetch, extract and email implementations exist. A dependency spec that changes one of these interfaces updates this spec's tests in the same PR.
6. **Attempts and successes are tracked separately.** `lastCheckedAt` is every attempt, `lastSucceededAt` every successful fetch (including _not modified_), `lastChangedAt` when new postings were found. _Not modified_ is a success: it resets failures and clears `failing` (AC-20, AC-22).
7. **`lastPostingCount` detects a suspect empty page.** It updates only on successful, non-suspect extractions, so a run of empty checks keeps `status` `empty` until postings return. An empty result is not a fetch failure (AC-16, AC-21, AC-23).
8. **Alerts use an outbox and a separate `send-alerts` job.** New postings and unsent alert rows are written in one transaction. `watch-check` enqueues `send-alerts` (one per watch) whenever unsent alerts exist. `send-alerts` throws on temporary failures so BullMQ retries it, without refetching the career page. Permanent failures and the idempotency key that closes the "crash after Resend accepted it" gap belong to `alert-email` (AC-11, AC-12, AC-24 to AC-26).

Resolved with the product owner on 2026-12-09, from `posting-extraction`:

9. **An extraction failure is a failed check.** When `extract` returns `ok: false`, the check counts as failed, exactly like a fetch failure (AC-13, AC-14, AC-27). Otherwise an unsupported page would baseline 0 postings and look healthy.

## Dependencies

- `page-fetching`: provides fetch results, including _not modified_ and failure types.
- `posting-extraction`: provides postings with stable keys.
- `keyword-matching`: the include/exclude decision.
- `alert-email`: sending, content and unsubscribe handling.
- `monorepo-bootstrap`: packages, worker runtime, `user` and `watch` tables.
- `packages/db`: health columns, posting and alert tables with the unique constraints above, in this spec's own migration.
