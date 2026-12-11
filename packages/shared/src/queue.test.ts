import { describe, expect, it } from 'vitest';
import {
  SEND_ALERTS_QUEUE,
  sendAlertsPayloadSchema,
  WATCH_CHECK_QUEUE,
  watchCheckPayloadSchema,
} from './queue.ts';

const UUID_V7 = '0194f3a2-7c1e-7b52-9d4a-3f6e8a1b2c3d';

describe('monorepo-bootstrap', () => {
  it('AC-5: names the watch-check queue', () => {
    expect(WATCH_CHECK_QUEUE).toBe('watch-check');
  });

  it('AC-5: parses { watchId: <uuid> }', () => {
    expect(watchCheckPayloadSchema.safeParse({ watchId: UUID_V7 })).toMatchObject({
      success: true,
      data: { watchId: UUID_V7 },
    });
  });

  it.each([
    ['missing watchId', {}],
    ['non-UUID string', { watchId: 'abc' }],
    ['number', { watchId: 123 }],
    ['null', { watchId: null }],
    ['extra key', { watchId: UUID_V7, extra: 1 }],
    ['not an object', UUID_V7],
  ])('AC-5: rejects %s', (_label, input) => {
    expect(watchCheckPayloadSchema.safeParse(input).success).toBe(false);
  });
});

describe('watch-check', () => {
  it('watch-check send-alerts queue: names the send-alerts queue', () => {
    expect(SEND_ALERTS_QUEUE).toBe('send-alerts');
  });

  it('watch-check send-alerts queue: parses { watchId: <uuid> }', () => {
    expect(sendAlertsPayloadSchema.safeParse({ watchId: UUID_V7 })).toMatchObject({
      success: true,
      data: { watchId: UUID_V7 },
    });
  });

  it.each([
    ['missing watchId', {}],
    ['non-UUID string', { watchId: 'abc' }],
    ['null', { watchId: null }],
    ['extra key', { watchId: UUID_V7, extra: 1 }],
    ['not an object', UUID_V7],
  ])('watch-check send-alerts queue: rejects %s', (_label, input) => {
    expect(sendAlertsPayloadSchema.safeParse(input).success).toBe(false);
  });
});
