---
status: implemented # draft | approved | implemented | superseded
phase: MVP # Foundations | MVP | v1 | Mobile and polish | Later
packages: [shared]
---

# Keyword matching

## Problem

A watch alerts only on new jobs the user cares about, so the worker needs one clear rule for whether a posting matches the watch's include and exclude keywords. The same rule must run in the browser later, so the dashboard can preview matches. See the plan's MVP rows "Add a watch: page URL, include keywords, exclude keywords" and "Diff against stored postings and match keywords", and the open question "Should alerts include jobs that match only some keywords, or require all of them?".

## Scope

**In:**

- A pure `matchPosting(posting, keywords)` function in `packages/shared/src/keywords.ts` that says whether a posting matches and which include keywords matched.
- A Zod schema for a watch's keyword lists, so the API (later) and the worker validate them the same way.
- The rules for case, word boundaries, punctuation, Unicode and empty lists.

**Out (and where it goes instead):**

- Calling the matcher during a check, storing `matchedKeywords` on the alert row: `watch-check` (AC-5 to AC-7).
- Editing keywords in the UI and API: `watch-management`.
- Location, remote and seniority filters: v1 (plan: "Location, remote and seniority filters").
- Matching on the job description or other fields: not planned for MVP; postings only carry `title` and `url` (`posting-extraction`).
- Regular expressions, wildcards or boolean queries typed by users: not planned.
- Stemming or synonyms ("engineer" matching "engineering"): not planned for MVP (see Open questions).
- Resume-based scoring: Later tier.

## Behaviour

```ts
keywordListSchema; // z.array(keyword).max(20), where keyword is a trimmed string of 1 to 50 characters
watchKeywordsSchema; // { include: keywordList, exclude: keywordList }

matchPosting(
  posting: { title: string },
  keywords: { include: string[]; exclude: string[] },
): { matches: boolean; matchedKeywords: string[] };
```

Rules:

1. **Normalise** the title and each keyword the same way: Unicode NFKC, lower case (locale-independent), and every run of characters that isn't a letter or digit becomes one space. `C++` and `C#` are kept as written (Decision 3).
2. A keyword **matches** when its normalised words appear in the normalised title as whole, consecutive words. `java` matches "Senior Java Developer" but not "JavaScript Developer". `machine learning` matches "Machine-Learning Engineer".
3. **Any include keyword** is enough (Decision 1). An empty include list matches every posting (Decision 2).
4. **Any exclude keyword** that matches makes the result `matches: false`, even if include keywords matched.
5. `matchedKeywords` lists the include keywords that matched, as the user typed them, in the order of the include list. It is empty when `matches` is false.

The function is synchronous, pure and has no Node-only APIs, so it runs in the browser too (`packages/shared` rule).

## Acceptance criteria

Test file: `packages/shared/src/keywords.test.ts` (table-driven).

### Matching

- **AC-1:** Given include `["engineer"]`, when the title is "Senior Software Engineer", then `matches` is true and `matchedKeywords` is `["engineer"]`.
- **AC-2:** Given include `["Engineer"]`, when the title is "SENIOR ENGINEER", then `matches` is true (case is ignored).
- **AC-3:** Given include `["java"]`, when the title is "JavaScript Developer", then `matches` is false (whole words only).
- **AC-4:** Given include `["machine learning"]`, when the titles are "Machine-Learning Engineer" and "Machine Vision and Learning Lead", then the first matches and the second doesn't (words must be consecutive).
- **AC-5:** Given include `["c++"]` and `["c#"]`, when the titles are "C++ Developer", "C# Developer" and "C Developer", then "C++ Developer" matches only `c++`, "C# Developer" matches only `c#`, and "C Developer" matches neither.
- **AC-6:** Given include `["café"]`, when the title is "CAFÉ Manager" or "Café Manager" written with a combining accent, then both match (Unicode normalisation).

### Include and exclude

- **AC-7:** Given include `["engineer", "developer"]`, when the title is "Frontend Developer", then `matches` is true and `matchedKeywords` is `["developer"]` (any include keyword is enough).
- **AC-8:** Given include `["engineer", "developer"]`, when the title is "Software Engineer / Developer", then `matchedKeywords` is `["engineer", "developer"]` in include-list order.
- **AC-9:** Given include `["engineer"]` and exclude `["senior"]`, when the title is "Senior Engineer", then `matches` is false and `matchedKeywords` is empty.
- **AC-10:** Given include `[]` and exclude `[]`, when any title is checked, then `matches` is true and `matchedKeywords` is empty.
- **AC-11:** Given include `[]` and exclude `["intern"]`, when the titles are "Engineering Intern" and "Engineer", then the first doesn't match and the second does.
- **AC-12:** Given include `["engineer"]`, when the title is empty or only punctuation, then `matches` is false.

### Validation

- **AC-13:** Given keyword lists, when parsed with `watchKeywordsSchema`, then keywords are trimmed, and an empty or whitespace-only keyword, a keyword over 50 characters, or a list over 20 keywords is rejected with an error naming the list.
- **AC-14:** Given a keyword made only of punctuation (for example `"--"`), when parsed, then it is rejected, because it would normalise to nothing.
- **AC-15:** Given duplicate keywords that differ only in case or spacing (`"Engineer"`, `" engineer "`), when parsed, then the list keeps the first one only.

## Decisions

Resolved with the product owner on 2026-12-10 (the drafted defaults were accepted).

1. **Any include keyword matches** (OR), not all of them (AND). This answers the plan's open question. Users list alternatives ("engineer", "developer") far more often than they need every word; AND is still possible by typing a phrase.
2. **An empty include list means "every new posting".** Without this, a watch with only exclude keywords would never alert.
3. **`+` and `#` stay part of a word** when they end a token that starts with a letter (`c++`, `c#`, `f#`), so common language names work. Every other symbol is a separator.

## Open questions

None. Resolved on 2026-12-10 with the drafted defaults: any include keyword (Decision 1), an empty include list alerts on every posting (Decision 2), no plural matching in MVP, and at most 20 keywords of 50 characters per list (AC-13).

## Dependencies

- `watch-check` (approved): calls `matchPosting` for each new posting and stores `matchedKeywords` on the alert row (AC-5 to AC-7).
- `posting-extraction` (draft): supplies `title`.
- `monorepo-bootstrap`: `watch.includeKeywords` and `watch.excludeKeywords` columns already exist as `text[]`.
- `watch-management`: will use `watchKeywordsSchema` to validate keyword edits in the API.
