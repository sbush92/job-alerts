// The email sender the send-alerts job needs (docs/specs/watch-check.md, Decision 8). Content,
// unsubscribe and the Resend call belong to `alert-email`, which implements this.

/** One new posting that matched the watch's keywords. */
export interface AlertPosting {
  key: string;
  title: string;
  url: string;
  matchedKeywords: string[];
}

/** One email to the watch owner listing every unsent alert of one watch. */
export interface DeliverAlertsInput {
  to: string;
  watch: { id: string; url: string };
  postings: AlertPosting[];
}

/**
 * `permanent: true` means retrying can't help (e.g. an invalid recipient); otherwise the job
 * throws so BullMQ retries it.
 */
export type DeliverAlertsResult = { ok: true } | { ok: false; permanent: boolean; message: string };

export type DeliverAlerts = (input: DeliverAlertsInput) => Promise<DeliverAlertsResult>;
