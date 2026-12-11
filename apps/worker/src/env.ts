import { z } from 'zod';

/** Public page about the bot, sent in the User-Agent (page-fetching Decision 5). */
export const botInfoUrlSchema = z.url({ protocol: /^https?$/ });

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  BOT_INFO_URL: botInfoUrlSchema,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validate the worker's environment. The error names each invalid variable and never
 * includes its value, because URLs here carry passwords.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;
  const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`Invalid or missing environment variables: ${names.join(', ')}`);
}
