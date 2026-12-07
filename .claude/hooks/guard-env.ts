// PreToolUse hook: deny file tools and Bash commands that touch `.env` files.
// Fails closed: if this script throws, settings.json (onFailure: block) blocks the tool call.
import { readFileSync } from 'node:fs';

export const DENY_REASON =
  '.env files hold secrets; AGENTS.md: never read, print or modify them. ' +
  '.env.example is allowed; the user can run `! cp .env.example .env`.';

/** True for `.env` and `.env.*` file names, except `.env.example`. */
export function isEnvName(name: string): boolean {
  return (name === '.env' || name.startsWith('.env.')) && name !== '.env.example';
}

export function isEnvPath(path: string): boolean {
  return isEnvName(path.split(/[\\/]/).pop() ?? '');
}

const ENV_CANDIDATES = ['.env', '.env.local', '.env.production', '.env.development', '.env.test'];

/** Converts one glob segment to a regex source in which `*` and `?` also match dots. */
function segmentToRegex(base: string): string {
  let re = '';
  let braces = 0;
  for (let i = 0; i < base.length; i++) {
    const c = base[i]!;
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) re += '|';
    else if (c === '[') {
      const end = base.indexOf(']', i + 2);
      if (end === -1) {
        re += '\\[';
      } else {
        const body = base
          .slice(i + 1, end)
          .replace(/^!/, '^')
          .replace(/\\/g, '\\\\');
        re += `[${body}]`;
        i = end;
      }
    } else {
      re += c.replace(/[.+^${}()|\\\]]/g, '\\$&');
    }
  }
  return re + ')'.repeat(braces);
}

/**
 * True if a glob (Grep `glob`, ripgrep rules: a wildcard also matches a leading dot)
 * could match a `.env` or `.env.<x>` file. A last segment of only stars after a
 * directory prefix (`src/**`) is allowed.
 */
export function globMayMatchEnv(token: string): boolean {
  if (!/[*?[{]/.test(token)) return false;
  const parts = token.split(/[\\/]/);
  const base = parts.pop() ?? '';
  if (parts.length > 0 && /^\*+$/.test(base)) return false;
  try {
    const regex = new RegExp(`^${segmentToRegex(base)}$`);
    return ENV_CANDIDATES.some((name) => regex.test(name));
  } catch {
    return true; // fail closed on a pattern we can't parse
  }
}

/** Shell rule: a wildcard never matches a leading dot, so the file name must start with `.` or `[`. */
function shellGlobMayMatchEnv(word: string): boolean {
  const base = word.split(/[\\/]/).pop() ?? '';
  if (!base.startsWith('.') && !base.startsWith('[')) return false;
  return globMayMatchEnv(base);
}

/**
 * True if a dot-leading glob word, read with braces expanded, can match a `.env` file name:
 * `.env`, `.env.local`, `.env.production`, `.env.development.local`, or `.env.<suffix>` where
 * `<suffix>` is the word's own text after its last dot (so `.e*.staging` meets `.env.staging`).
 */
function dotGlobMayMatchEnv(base: string): boolean {
  const suffix = base.slice(base.lastIndexOf('.') + 1);
  const names = [...ENV_CANDIDATES, '.env.development.local', `.env.${suffix}`];
  try {
    const regex = new RegExp(`^${segmentToRegex(base)}$`);
    return names.some((name) => regex.test(name));
  } catch {
    return true; // fail closed on a pattern we can't parse
  }
}

/**
 * True if a shell command names a `.env` file. `--env-file[-if-exists]` values are allowed.
 * Quotes and backslashes are removed first, so `.e""nv` is read as `.env`. A word whose
 * file name starts with `.` and contains `*?[{` is denied only if it can match a `.env` name. Each brace-expansion option
 * (`{.env,x}`, `apps/{.env.local,}`) is checked as well as the whole word.
 */
export function bashNamesEnvFile(command: string): boolean {
  const withoutFlags = command.replace(/--env-file(?:-if-exists)?(?:=|\s+)\S+/g, ' ');
  const namesEnv = (word: string) => {
    const base = word.split('/').pop() ?? '';
    return (
      isEnvPath(word) ||
      (base.startsWith('.') && /[*?[{]/.test(base) && dotGlobMayMatchEnv(base)) ||
      shellGlobMayMatchEnv(word)
    );
  };
  return withoutFlags
    .replace(/['"\\]/g, '')
    .split(/[\s`;|&<>()=]+/)
    .some((word) => namesEnv(word) || word.split(/[{},]/).some(namesEnv));
}

export function shouldDeny(toolName: string, input: Record<string, unknown>): boolean {
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  switch (toolName) {
    case 'Read':
    case 'Edit':
    case 'Write':
      return isEnvPath(str(input.file_path));
    case 'NotebookEdit':
      return isEnvPath(str(input.notebook_path));
    case 'Grep':
      return isEnvPath(str(input.path)) || globMayMatchEnv(str(input.glob));
    case 'Bash':
      return bashNamesEnvFile(str(input.command));
    default:
      return false;
  }
}

if (import.meta.main) {
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8')) as {
      tool_name?: string;
      tool_input?: Record<string, unknown>;
    };
    if (shouldDeny(payload.tool_name ?? '', payload.tool_input ?? {})) {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: DENY_REASON,
          },
        }),
      );
    }
  } catch (error) {
    // Fail closed: exit 2 blocks the tool call.
    console.error(`guard-env: internal error: ${String(error)}`);
    process.exit(2);
  }
}
