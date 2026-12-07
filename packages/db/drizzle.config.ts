import { defineConfig } from 'drizzle-kit';

// `drizzle-kit generate` only diffs the schema against the committed migrations,
// so no database URL is needed. Apply migrations with `pnpm db:migrate`.
export default defineConfig({
  dialect: 'postgresql',
  casing: 'snake_case',
  schema: './src/schema.ts',
  out: './migrations',
});
