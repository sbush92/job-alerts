import { watchCheckPayloadSchema } from '@job-alerts/shared';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { defineProcessor, type Deps, type Registry } from './registry.ts';

describe('monorepo-bootstrap', () => {
  it('AC-7: defineProcessor infers the payload type from the schema', async () => {
    const entry = defineProcessor({
      schema: watchCheckPayloadSchema,
      process: async (payload, deps) => {
        expectTypeOf(payload).toEqualTypeOf<{ watchId: string }>();
        expectTypeOf(deps).toEqualTypeOf<Deps>();
      },
    });
    expect(entry.schema).toBe(watchCheckPayloadSchema);
    expect(typeof entry.process).toBe('function');
  });

  it('AC-7: an entry whose process expects a different payload type is a type error', () => {
    defineProcessor({
      schema: watchCheckPayloadSchema,
      // @ts-expect-error process expects { n: number }, the schema yields { watchId: string }
      process: async (_payload: { n: number }) => {},
    });
    defineProcessor({
      schema: z.strictObject({ n: z.number() }),
      // @ts-expect-error process expects { watchId: string }, the schema yields { n: number }
      process: async (_payload: { watchId: string }) => {},
    });
  });

  it('AC-7: the result can be placed in a Registry, next to entries with other payloads', () => {
    const registry: Registry = {
      'watch-check': defineProcessor({
        schema: watchCheckPayloadSchema,
        process: async () => {},
      }),
      other: defineProcessor({
        schema: z.strictObject({ n: z.number() }),
        process: async () => {},
      }),
    };
    expect(Object.keys(registry)).toEqual(['watch-check', 'other']);
  });
});
