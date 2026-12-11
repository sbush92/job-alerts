import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Alert email (docs/specs/alert-email.md). The API key and secret are never logged.
  RESEND_API_KEY: z.string().min(1),
  ALERT_FROM_EMAIL: z.string().min(1),
  APP_URL: z.url({ protocol: /^https?$/ }),
  UNSUBSCRIBE_SECRET: z.string().min(32),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validate the worker's environment. The error names each invalid variable and never
 * includes its value, because URLs here carry passwords and the
 * alert email variables hold an API key and a signing secret.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;
  const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`Invalid or missing environment variables: ${names.join(', ')}`);
}
