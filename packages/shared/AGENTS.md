# packages/shared — AGENTS.md

Code shared by web, API and worker: Zod schemas, inferred types, queue job names and payloads, and pure domain logic such as keyword matching and posting-key generation.

Package: `@job-alerts/shared`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
pnpm --filter @job-alerts/shared test
pnpm --filter @job-alerts/shared typecheck
```

## Map

- `src/queue.ts`: queue names and job payload schemas (`WATCH_CHECK_QUEUE`, `watchCheckPayloadSchema`).
- `src/posting.ts`: `postingSchema` / `Posting` (key, title, absolute http(s) URL) and `postingKey(url)`, the stable key from the normalised URL.
- `src/unsubscribe-token.ts`: `createUnsubscribeToken(watchId, secret)` and `verifyUnsubscribeToken(token, secret)` (async, Web Crypto HMAC-SHA256, `<watchId>.<base64url signature>`, `null` when invalid; spec: `docs/specs/alert-email.md`).

## Conventions

- ESLint enforces that this package imports no Node built-ins, no `process` and no other workspace packages.
- Code here is pure and isomorphic. It has no Node-only APIs, no I/O, no DB, no Redis and no env access, because it runs in the browser too.
- Define the Zod schema first and derive types with `z.infer`. Don't hand-write duplicate interfaces.
- Queue job payloads are defined here so that producer and consumer can't drift apart.
- Breaking changes to a schema affect every app. Update all consumers in the same change.

## Testing

- Every pure function has table-driven Vitest tests. Keyword matching and posting-key stability need edge cases (case, punctuation, Unicode, empty lists).

## Done also means

- `pnpm check` passes across the whole repo, not just this package, because every app consumes it.
