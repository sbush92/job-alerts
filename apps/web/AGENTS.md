# apps/web — AGENTS.md

Next.js dashboard, mobile-first. Users sign in, manage watches and keywords, and see watch health.

Package: `@job-alerts/web`. Root rules in `/AGENTS.md` still apply.

## Commands

```bash
pnpm --filter @job-alerts/web dev
pnpm --filter @job-alerts/web test       # Vitest component/unit tests
pnpm test:e2e                            # Playwright (from root)
```

## Conventions

- Talk to `apps/api` over HTTP only. Never import from `packages/db` and never touch Redis.
- Use TanStack Query for server state, and React Hook Form with the shared Zod schemas for forms.
- Build UI from Tailwind and shadcn/ui. Add a shadcn component before writing a custom one.
- Default to Server Components. Add `"use client"` only where interactivity needs it.
- Design for mobile widths first. Inputs must be keyboard- and screen-reader-accessible.
- Use no PWA, push or Serwist work until the Mobile and polish phase.

## Testing

- Use Vitest for component logic. Playwright covers focused end-to-end flows only (sign-in, add watch, pause/delete), with the API mocked or seeded. E2E tests live in the root `e2e/` folder as `*.e2e.ts` and run in desktop and mobile Chromium. See `docs/testing.md`.

## Done also means

- The new UI has been checked at a narrow mobile viewport.
