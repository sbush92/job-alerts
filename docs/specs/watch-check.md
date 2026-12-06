---
status: approved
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
- Updating the watch's health fields (status, timestamps, failure count).

**Out (and where it goes instead):**

- How pages are fetched (robots.txt, User-Agent, rate limits, ETag): `page-fetching`.
- How postings are extracted and how the stable key is built: `posting-extraction`.
- Keyword rules (case, whole words, all-or-any): `keyword-matching`.
- Email content, unsubscribe, sending to unsubscribed users: `alert-email`.
- Scheduling, poll frequency and repeatable jobs: `monorepo-bootstrap` / `watch-management`.
- Health alert emails to users: v1.

## Behaviour

A BullMQ job `watch-check` with payload `{ watchId }` (schema in `packages/shared`) runs these steps:

1. Load the watch. If it is paused or deleted, stop without doing anything.
2. Fetch the page. If the result is *not modified* (HTTP 304 or identical content hash), record the check and stop.
3. Extract postings. Each posting has a stable `key`, a `title` and a `url`.
4. If the watch has no baseline yet, store every posting as a baseline, set `baselinedAt` and stop. No alerts.
5. Otherwise, postings whose key isn't stored for this watch are **new**. Store them all.
6. Match the new postings against the watch's keywords. Record an alert for each match and send it.

Proposed data (final shape is set in `packages/db`):

- **watch:** `status` (`ok` | `failing` | `empty`), `baselinedAt`, `lastCheckedAt`, `lastChangedAt`, `consecutiveFailures`, `lastError`
- **posting:** `watchId`, `key`, `title`, `url`, `firstSeenAt`, `lastSeenAt`, unique on (`watchId`, `key`)
- **alert:** `watchId`, `postingKey`, `matchedKeywords`, `sentAt`, unique on (`watchId`, `postingKey`)

## Acceptance criteria

Test file: `apps/worker/src/jobs/watch-check.test.ts`. Fetch, clock and email are mocked; pages come from `test-fixtures/careers-pages/`.

### Baseline

- **AC-1:** Given a watch with no baseline, when a check succeeds and extracts N postings, then N postings are stored, `baselinedAt` is set and **0** emails are sent.
- **AC-2:** Given a watch with no baseline, when a check extracts 0 postings, then `baselinedAt` is still set, and a posting that appears on the next check is treated as new.
- **AC-3:** Given a watch with no baseline, when the first check fails, then `baselinedAt` stays empty and the next successful check is the baseline (AC-1 applies).

### No change

- **AC-4:** Given a baselined watch, when the fetch reports *not modified*, then extraction doesn't run, no posting or alert rows are written, `lastCheckedAt` is updated and `lastChangedAt` is unchanged.

### New postings

- **AC-5:** Given a baselined watch, when a check finds a new posting that matches the keywords, then the posting is stored, exactly **1** email is sent to the watch owner containing its title, URL and matched keyword(s), and `lastChangedAt` is updated.
- **AC-6:** Given a baselined watch, when a check finds a new posting that matches no include keyword, then the posting is stored and **0** emails are sent.
- **AC-7:** Given a baselined watch, when a new posting matches an include keyword *and* an exclude keyword, then the posting is stored and **0** emails are sent.
- **AC-8:** Given a baselined watch, when one check finds several new matching postings, then **1** email is sent that lists all of them. (Decision 1.)

### Duplicates

- **AC-9:** Given a posting that is already stored, when it appears again on a later check, then no new posting row is created, its `lastSeenAt` is updated and **0** emails are sent for it.
- **AC-10:** Given a posting that has disappeared from the page, when it reappears with the same key, then **0** emails are sent for it.
- **AC-11:** Given a check that recorded an alert, when the same job is retried (e.g. a BullMQ retry after a crash), then the total emails sent for that posting is still **1**.
- **AC-12:** Given the alert row exists but the email send failed, when the job retries, then the email is sent and `sentAt` is set, with a total of **1** delivered email.

### Failures

- **AC-13:** Given any watch, when the fetch fails (network error, timeout, HTTP 4xx/5xx or robots.txt disallow), then no postings change, **0** emails are sent, `consecutiveFailures` goes up by 1, `lastError` is recorded, and the job completes without throwing.
- **AC-14:** Given a watch with 2 consecutive failures, when the 3rd consecutive check fails, then `status` becomes `failing`. (Decision 2.)
- **AC-15:** Given a `failing` watch, when a check succeeds, then `status` becomes `ok`, `consecutiveFailures` is reset to 0 and `lastError` is cleared.
- **AC-16:** Given a baselined watch whose last successful check found at least 1 posting, when a check extracts **0** postings, then stored postings are kept, **0** emails are sent and `status` becomes `empty` (a suspected broken extractor, not "all jobs removed").

### Disappeared postings

- **AC-18:** Given a stored posting, when a successful check doesn't find it on the page, then the posting row is kept and its `lastSeenAt` is unchanged. (Decision 3.)

### Keyword changes

- **AC-19:** Given a stored posting that didn't match the old keywords, when the user changes keywords so that it matches and the next check finds it again, then **0** emails are sent for it. Only postings first seen after the change can alert. (Decision 4.)

### Paused

- **AC-17:** Given a paused watch, when its check runs, then the fetch isn't called and no watch, posting or alert data changes.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **One email per check** listing all new matching postings, not one email per posting (AC-8).
2. **3 consecutive failed checks** set `status` to `failing` (AC-14).
3. **Disappeared postings are kept.** `lastSeenAt` stops updating, and nothing is deleted in the MVP (AC-18).
4. **Keyword changes don't alert on stored postings.** Only postings first seen after the change can alert (AC-19).

## Dependencies

- `page-fetching`: provides fetch results, including *not modified* and failure types.
- `posting-extraction`: provides postings with stable keys.
- `keyword-matching`: the include/exclude decision.
- `alert-email`: sending, content and unsubscribe handling.
- `packages/db`: watch, posting and alert tables with the unique constraints above.
