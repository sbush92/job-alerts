import { createHash } from 'node:crypto';

// Idempotency key for one alert email (docs/specs/alert-email.md, AC-13).

/**
 * Builds `alert/<watchId>/<sha256 hex of the sorted posting keys joined by \n>`.
 * The order of `postingKeys` doesn't matter, and the input array isn't changed.
 */
export function alertIdempotencyKey(watchId: string, postingKeys: readonly string[]): string {
  const digest = createHash('sha256')
    .update([...postingKeys].sort().join('\n'))
    .digest('hex');
  return `alert/${watchId}/${digest}`;
}
