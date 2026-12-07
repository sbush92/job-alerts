import type { TestProject } from 'vitest/node';
import { prepareTestDatabase } from './packages/db/src/admin.ts';

// Runs once per `pnpm test:int`: creates a fresh `<dev database>_test` database, migrates it,
// and hands its URL to tests through `inject()`. The dev database named in .env is never touched.
export default async function setup(project: TestProject): Promise<void> {
  try {
    process.loadEnvFile();
  } catch {
    // No .env: fall back to variables already in the environment.
  }
  const devUrl = process.env['DATABASE_URL'];
  const redisUrl = process.env['REDIS_URL'];
  if (!devUrl) throw new Error('DATABASE_URL is required (copy .env.example to .env).');
  if (!redisUrl) throw new Error('REDIS_URL is required (copy .env.example to .env).');

  const { testDatabaseUrl, devDatabaseName } = await prepareTestDatabase({
    databaseUrl: devUrl,
  });

  project.provide('databaseUrl', testDatabaseUrl);
  project.provide('devDatabaseName', devDatabaseName);
  project.provide('redisUrl', redisUrl);
}
