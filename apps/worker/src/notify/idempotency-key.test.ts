import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { alertIdempotencyKey } from './idempotency-key.ts';

const keys = [
  'https://www.acme.com/jobs/1',
  'https://www.acme.com/jobs/2',
  'https://www.acme.com/jobs/3',
];

describe('alert-email', () => {
  it('AC-13: the same watch and posting keys in a different order give the same key', () => {
    const a = alertIdempotencyKey('watch-1', keys);
    const b = alertIdempotencyKey('watch-1', [keys[2]!, keys[0]!, keys[1]!]);

    expect(a).toBe(b);
  });

  it('AC-13: one more posting key gives a different key', () => {
    const a = alertIdempotencyKey('watch-1', keys);
    const b = alertIdempotencyKey('watch-1', [...keys, 'https://www.acme.com/jobs/4']);

    expect(a).not.toBe(b);
  });

  it('AC-13: the key is alert/<watchId>/<sha256 hex of the sorted keys joined by newlines>', () => {
    const expected = createHash('sha256')
      .update([...keys].sort().join('\n'))
      .digest('hex');

    expect(alertIdempotencyKey('watch-1', [keys[1]!, keys[2]!, keys[0]!])).toBe(
      `alert/watch-1/${expected}`,
    );
  });

  it('AC-13: a different watch id gives a different key for the same postings', () => {
    expect(alertIdempotencyKey('watch-1', keys)).not.toBe(alertIdempotencyKey('watch-2', keys));
  });

  it('AC-13: the input array is not reordered', () => {
    const input = [keys[2]!, keys[0]!, keys[1]!];
    const copy = [...input];
    alertIdempotencyKey('watch-1', input);

    expect(input).toEqual(copy);
  });
});
