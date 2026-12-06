# apps/api — AGENTS.md

Fastify HTTP API. It handles magic-link auth, watch CRUD (URL, include/exclude keywords, pause/delete), unsubscribe, and dashboard reads (last checked, last change, status).

Package: `@job-alerts/api`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
pnpm --filter @job-alerts/api dev
pnpm --filter @job-alerts/api test
```

## Conventions

- Every route validates its body, params and query with a Zod schema from `packages/shared`. Responses are typed from the same schemas.
- One route plugin per resource. Handlers stay thin, and logic lives in plain functions that can be tested without Fastify.
- Scope every query to the authenticated user. Never return another user's watches.
- The API never fetches career pages or sends alert emails. That is worker work: enqueue or persist, then return.
- Log with Pino (the request logger), never `console`. Don't log email addresses, tokens or keywords.
- Errors use one consistent JSON error shape. Don't leak stack traces.

## Testing

- Test routes through `fastify.inject()`, covering success, validation failure and auth failure.
- Mock the queue. Use a test database for integration tests, never a shared one.

## Done also means

- Every new or changed route has an auth test and a validation test.
