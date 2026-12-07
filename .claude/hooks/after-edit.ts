// PostToolUse hook (Edit|Write): format the file with Prettier, then typecheck its package.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import * as prettier from 'prettier';

const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
const payload = JSON.parse(readFileSync(0, 'utf8')) as { tool_input?: { file_path?: string } };
const given = payload.tool_input?.file_path;

async function format(file: string): Promise<void> {
  const info = await prettier.getFileInfo(file, { ignorePath: join(root, '.prettierignore') });
  if (info.ignored || !info.inferredParser) return;
  try {
    const source = readFileSync(file, 'utf8');
    const options = (await prettier.resolveConfig(file)) ?? {};
    const output = await prettier.format(source, { ...options, filepath: file });
    if (output !== source) writeFileSync(file, output);
  } catch {
    // Unparseable file: leave it for the agent to fix.
  }
}

function nearestTsconfig(file: string): string | undefined {
  let dir = dirname(file);
  while (dir.startsWith(root)) {
    const candidate = join(dir, 'tsconfig.json');
    if (existsSync(candidate)) return candidate;
    if (dir === root) break;
    dir = dirname(dir);
  }
  return undefined;
}

/** Returns error lines as `file:line:col - error TSxxxx: message`, or [] when clean. */
function typecheck(tsconfig: string): string[] {
  const res = spawnSync(
    join(root, 'node_modules/.bin/tsc'),
    ['-p', tsconfig, '--pretty', 'false'],
    { cwd: dirname(tsconfig), encoding: 'utf8' },
  );
  if (res.error) {
    return [`after-edit: could not run tsc (${res.error.message}); run pnpm typecheck manually`];
  }
  if (res.status === 0) return [];
  if (res.status === null) {
    return [`after-edit: tsc was terminated (signal ${res.signal ?? 'unknown'})`];
  }
  return `${res.stdout}${res.stderr}`
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.replace(/^(.+?)\((\d+),(\d+)\): /, '$1:$2:$3 - '));
}

const target = given ? resolve(root, given) : undefined;
if (target && target.startsWith(root + sep) && existsSync(target)) {
  const file = target;
  await format(file);
  if (/\.tsx?$/.test(file)) {
    const tsconfig = nearestTsconfig(file);
    const errors = tsconfig ? typecheck(tsconfig) : [];
    if (errors.length > 0) {
      console.error(errors.join('\n'));
      process.exit(2);
    }
  }
}
