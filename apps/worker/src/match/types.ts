// The keyword match the watch-check job needs (docs/specs/watch-check.md). It has the same shape as
// `matchPosting` in `@job-alerts/shared` (docs/specs/keyword-matching.md), which the worker passes
// in once that package exports it.

export interface Keywords {
  include: string[];
  exclude: string[];
}

/** `matches` is true when an include keyword matches (or none are set) and no exclude keyword does. */
export interface MatchResult {
  matches: boolean;
  /** The include keywords that matched, for the alert email. Empty when `matches` is false. */
  matchedKeywords: string[];
}

/** Matches one posting against a watch's keywords. Pure and synchronous. */
export type MatchPosting = (posting: { title: string }, keywords: Keywords) => MatchResult;
