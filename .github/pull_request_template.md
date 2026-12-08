## What changed and why

<!-- Behaviour that changed and the reason. -->

## Spec

<!-- Path to the approved spec, e.g. `docs/specs/<slug>.md`. The reviewer reads this line. -->

Spec: `docs/specs/<slug>.md`

## Acceptance criteria

| AC   | Test                          |
| ---- | ----------------------------- |
| AC-1 | `path/to/file.test.ts` (name) |

## Commands run

<!-- Exact commands and their results, including `pnpm check` and its exit code. -->

- `pnpm check` → <result>

## Migrations

<!-- New migration files (each needs human review), or "None". A human adds the `migration-reviewed` label after reading the SQL; agents never add it. -->

None

## Risks

<!-- Unresolved risks, skipped checks, follow-ups. Or "None". -->

None

## Reviewer checklist

<!-- For the human reviewer. Agents leave these unticked. -->

- [ ] Commits are signed (GitHub shows Verified).
- [ ] No secrets, credentials or `.env` files in the diff.
- [ ] A human read any migration SQL before the `migration-reviewed` label was added.
- [ ] Docs (`AGENTS.md`, specs) are updated with the behaviour.

---

A human merges this PR; agents never merge, enable auto-merge or approve.
