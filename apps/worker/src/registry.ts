import type { Db } from '@job-alerts/db';
import type { z } from 'zod';

export interface Logger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  debug(...args: unknown[]): void;
}

/** Everything a processor may use. Processors never read env or global state. */
export interface Deps {
  db: Db;
  logger: Logger;
  clock: () => Date;
}

export interface ProcessorEntry<Payload = unknown> {
  schema: z.ZodType<Payload>;
  process(payload: Payload, deps: Deps): Promise<void>;
}

/** Queue name to processor. */
export type Registry = Record<string, ProcessorEntry<never>>;

/**
 * Build a registry entry whose `process` payload type is inferred from `schema`.
 *
 * The one cast lives here: a `ProcessorEntry<P>` is not assignable to `ProcessorEntry<never>`
 * because `schema` is covariant in P while `process` is contravariant. This is sound because the
 * runtime only calls `process` with the output of `schema.parse`.
 */
export function defineProcessor<S extends z.ZodType>(entry: {
  schema: S;
  process: (payload: z.output<S>, deps: Deps) => Promise<void>;
}): ProcessorEntry<never> {
  return entry as unknown as ProcessorEntry<never>;
}
