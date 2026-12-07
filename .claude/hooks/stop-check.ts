// Stop hook: run the project check when the working tree has changes; block the stop once on failure.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const cwd = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const payload = JSON.parse(readFileSync(0, 'utf8')) as { stop_hook_active?: boolean };

const status = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
if (status.status !== 0 || status.stdout.trim() === '') process.exit(0);

const command = process.env.JOB_ALERTS_STOP_CHECK || 'pnpm check';
const res = spawnSync(command, {
  cwd,
  shell: true,
  encoding: 'utf8',
  timeout: 170_000,
  maxBuffer: 64 * 1024 * 1024,
});
if (res.status === 0) process.exit(0);

const tail = `${res.stdout}${res.stderr}`.trimEnd().split('\n').slice(-60).join('\n');
if (payload.stop_hook_active) {
  console.log(
    JSON.stringify({
      systemMessage: `pnpm check is still failing after one retry: ${tail.split('\n').slice(-5).join(' | ')}`,
    }),
  );
  process.exit(0);
}
console.error(`${command} failed; fix these errors before finishing. Last output:\n${tail}`);
process.exit(2);
