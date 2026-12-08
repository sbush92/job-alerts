# Specs

Every feature starts here: **spec → tests → code**. A spec says what the feature must do in terms someone can check. Each acceptance criterion becomes at least one test.

## Workflow

1. Copy `_template.md` to `docs/specs/<feature-slug>.md` (kebab-case, e.g. `watch-check.md`) and add it to the index below.
2. Fill in the spec with `status: draft`. List anything undecided under **Open questions**. Don't guess at product behaviour.
3. A human reviews it and sets `status: approved`. **Don't implement a draft spec.**
4. Write tests from the acceptance criteria first. They should fail.
5. Implement until the tests pass and `pnpm check` is green.
6. Set `status: implemented`. If later work changes the behaviour, update the spec in the same PR.

Small fixes that don't change behaviour (refactors, typos, dependency bumps) need no spec.

## Writing acceptance criteria

- Number them `AC-1`, `AC-2`, … and never renumber. If you drop one, mark it `~~AC-4~~ (removed: reason)`.
- Write each one as **Given / When / Then** with a value you can observe: a count, a stored field, an HTTP status, an email sent or not sent.
- Avoid "fast", "reliable", "user-friendly" and similar words unless they come with a number.
- Cover failure paths, not just the happy path.
- Each criterion names the test file that proves it.

## Linking tests to criteria

Put the spec slug in the outer `describe` and the criterion ID at the start of the test name:

```ts
describe('watch-check', () => {
  it('AC-1: stores postings and sends no email on the first successful check', async () => {
    // ...
  });
});
```

Then `grep -rn "AC-1:" apps packages` finds the proof for any criterion. A criterion with no matching test is not done.

## Status values

| Status        | Meaning                                                  |
| ------------- | -------------------------------------------------------- |
| `draft`       | Being written. May have open questions. Don't implement. |
| `approved`    | Reviewed by a human. Ready for tests and code.           |
| `implemented` | Every acceptance criterion has a passing test.           |
| `superseded`  | Replaced. Link the replacement at the top.               |

## Index

MVP specs, in rough build order. Write a spec just before you build the feature, not all at once.

| Spec                                                  | Phase       | Packages           | Status                               |
| ----------------------------------------------------- | ----------- | ------------------ | ------------------------------------ |
| [`fast-feedback`](fast-feedback.md)                   | Foundations | all                | approved (AC-9 pending first CI run) |
| [`test-pyramid`](test-pyramid.md)                     | Foundations | all                | implemented                          |
| [`subagents`](subagents.md)                           | Foundations | harness            | implemented                          |
| [`skills`](skills.md)                                 | Foundations | harness            | implemented                          |
| [`hooks`](hooks.md)                                   | Foundations | harness            | implemented                          |
| [`connected-tools`](connected-tools.md)               | Foundations | harness, db        | implemented                          |
| [`pr-loop`](pr-loop.md)                               | Foundations | harness            | implemented                          |
| [`guardrails`](guardrails.md)                         | Foundations | harness, db        | approved                             |
| [`learning-loop`](learning-loop.md)                   | Foundations | retro, harness     | implemented                          |
| [`retro-collect-accuracy`](retro-collect-accuracy.md) | Foundations | retro, harness     | implemented                          |
| [`review-assignment`](review-assignment.md)           | Foundations | harness            | approved (AC-5 pending after merge)  |
| [`monorepo-bootstrap`](monorepo-bootstrap.md)         | Foundations | shared, db, worker | implemented                          |
| [`watch-check`](watch-check.md)                       | MVP         | worker, db         | approved                             |
| `page-fetching`                                       | MVP         | worker             | not written                          |
| [`posting-extraction`](posting-extraction.md)         | MVP         | worker, shared     | draft                                |
| `keyword-matching`                                    | MVP         | shared             | not written                          |
| `alert-email`                                         | MVP         | worker             | not written                          |
| `auth-magic-link`                                     | MVP         | api, web           | not written                          |
| `watch-management`                                    | MVP         | api, web, shared   | not written                          |
| `watch-dashboard`                                     | MVP         | api, web           | not written                          |
