import { ensureReadonlyRole } from '../readonly-role.ts';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  console.error('DATABASE_URL is required (copy .env.example to .env).');
  process.exit(1);
}

await ensureReadonlyRole({ databaseUrl });
console.log('Read-only role ready: job_alerts_readonly.');
