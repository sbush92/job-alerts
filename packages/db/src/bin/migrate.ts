import { runMigrations } from '../migrate.ts';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  console.error('DATABASE_URL is required (copy .env.example to .env).');
  process.exit(1);
}

await runMigrations({ databaseUrl });
console.log('Migrations applied.');
