import type { Registry } from './registry.ts';

// No product processor yet: `watch-check` registers the first one, keyed by WATCH_CHECK_QUEUE.
export const registry: Registry = {};
