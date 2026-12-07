import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { run } from '../cli.ts';

const execFileAsync = promisify(execFile);

const result = await run(process.argv.slice(2), async (args) => {
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 32 * 1024 * 1024 });
  return stdout;
});

process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
