import { z } from 'zod';

/** Queue that carries one check of one watch. */
export const WATCH_CHECK_QUEUE = 'watch-check';

export const watchCheckPayloadSchema = z.strictObject({ watchId: z.uuid() });

export type WatchCheckPayload = z.infer<typeof watchCheckPayloadSchema>;
