// pnpm fixture:capture <url> <name> <strategy>
// Saves a live career page as a fixture in test-fixtures/careers-pages/<name>/ (docs/testing.md).
// A live request: check the site's terms first. It goes through the worker's fetcher, so it
// obeys robots.txt and sends the bot's User-Agent.
import { join } from 'node:path';
import { botInfoUrlSchema } from '../env.ts';
import { captureFixture, FIXTURE_STRATEGIES, isFixtureStrategy } from '../fetch/capture-fixture.ts';
import { createPageFetcher } from '../fetch/fetch-page.ts';

const usage = `Usage: pnpm fixture:capture <url> <name> <strategy>\n  strategy: ${FIXTURE_STRATEGIES.join(' | ')}`;

const [url, name, strategy] = process.argv.slice(2).filter((arg) => arg !== '--');
if (!url || !name || !strategy) {
  console.error(usage);
  process.exit(1);
}
if (!isFixtureStrategy(strategy)) {
  console.error(`Unknown strategy "${strategy}".\n${usage}`);
  process.exit(1);
}
const botInfoUrl = botInfoUrlSchema.safeParse(process.env['BOT_INFO_URL']);
if (!botInfoUrl.success) {
  console.error('BOT_INFO_URL is missing or not an http(s) URL (copy it from .env.example).');
  process.exit(1);
}

const { fetchPage } = createPageFetcher({ botInfoUrl: botInfoUrl.data });
try {
  const dir = await captureFixture({
    url,
    name,
    strategy,
    root: join(import.meta.dirname, '../../../../test-fixtures/careers-pages'),
    fetchPage,
    now: Date.now,
  });
  console.log(`Saved ${dir}. Now write expected.json by reading the page.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
