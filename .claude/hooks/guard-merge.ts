// PreToolUse hook: deny Bash commands that merge, auto-merge or approve a PR, that push to `main`
// or rewrite history, or that add the `migration-reviewed` label. Merging and migration review are human steps. Prevents accidents; the `main` ruleset is the other layer.
// The label rule looks at what a command does: `-l`/`--label`/`--add-label` count only on
// `gh pr|issue create|new|edit`; `gh label` only for create, edit and clone; `gh api …/labels` only when it
// writes (POST/PUT/PATCH, a field flag or `--input`; DELETE and reads are fine; the last `-X`/`--method`
// wins, as in gh; a write with `--input` or a `-F`/`--field` value `key=@file` is denied, as it can't be read). A label denial gives
// LABEL_DENY_REASON, every other denial DENY_REASON.
// Fails closed: if this script throws, settings.json (onFailure: block) blocks the tool call.
//
// The command is read like the shell reads it (quotes, escapes, heredocs, separators), then rules
// apply to the argv of commands whose program is `gh` or `git`. Quoted text never counts.
// Shell keywords and grouping (`if`, `then`, `do`, `{`, `!` …), `VAR=value` assignments and the
// wrappers `env`, `command`, `exec`, `sudo`, `time`, `nohup`, `timeout` and `xargs` are skipped first.
// Known limits (as for guard-env): `gh` inside backticks, a quoted `$(…)` or `bash -c "…"`, a heredoc
// fed to a shell, `sudo -u x gh`, aliases and scripts, and a GraphQL query read from a file
// (`-F query=@file`) are not recognised.
import { readFileSync } from 'node:fs';

export const DENY_REASON =
  'merging is a human step; see AGENTS.md Pull requests. Agents never merge, enable auto-merge, ' +
  'approve a PR, push to main or force-push.';

export const LABEL_DENY_REASON =
  'adding the migration-reviewed label is a human step, done after a human reads the migration SQL; ' +
  'see AGENTS.md Guardrails. Agents never add it.';

const SEPARATORS = new Set([';', '|', '&', '(', ')']);

/** Split a shell command line into commands, each a list of unquoted, unescaped words. */
export function splitCommands(input: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let cur = '';
  let inWord = false;
  const heredocs: { delimiter: string; strip: boolean }[] = [];
  const n = input.length;
  let i = 0;

  const endWord = () => {
    if (inWord) words.push(cur);
    cur = '';
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  /** Read one shell word starting at `i` (quotes and escapes resolved); stops at unquoted space or operator. */
  const readWord = (): string => {
    let out = '';
    while (i < n) {
      const ch = input[i] as string;
      if (/\s/.test(ch) || SEPARATORS.has(ch) || ch === '<' || ch === '>') break;
      if (ch === "'") {
        const end = input.indexOf("'", i + 1);
        const stop = end < 0 ? n : end;
        out += input.slice(i + 1, stop);
        i = stop + 1;
      } else if (ch === '"') {
        i++;
        while (i < n && input[i] !== '"') {
          if (input[i] === '\\' && i + 1 < n && '"\\$`'.includes(input[i + 1] as string)) {
            out += input[i + 1];
            i += 2;
          } else out += input[i++];
        }
        i++;
      } else if (ch === '\\' && i + 1 < n) {
        out += input[i + 1];
        i += 2;
      } else {
        out += ch;
        i++;
      }
    }
    return out;
  };

  while (i < n) {
    const c = input[i] as string;
    if (c === "'" || c === '"' || c === '\\') {
      if (c === '\\' && input[i + 1] === '\n') {
        i += 2; // line continuation
        continue;
      }
      inWord = true;
      cur += readWord();
    } else if (c === '\n') {
      endCommand();
      i++;
      for (const { delimiter, strip } of heredocs.splice(0)) {
        while (i < n) {
          const nl = input.indexOf('\n', i);
          const end = nl < 0 ? n : nl;
          const line = input.slice(i, end);
          i = end + 1;
          if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break;
        }
      }
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
    } else if (SEPARATORS.has(c)) {
      endCommand();
      i++;
    } else if (c === '#' && !inWord) {
      while (i < n && input[i] !== '\n') i++;
    } else if (c === '<' && input[i + 1] === '<' && input[i + 2] !== '<') {
      endWord();
      i += 2;
      const strip = input[i] === '-';
      if (strip) i++;
      while (input[i] === ' ' || input[i] === '\t') i++;
      heredocs.push({ delimiter: readWord(), strip });
    } else {
      inWord = true;
      cur += c;
      i++;
    }
  }
  endCommand();
  return commands;
}

const WRAPPERS = new Set(['env', 'command', 'exec', 'sudo', 'time', 'nohup']);
const KEYWORDS = new Set([
  'if',
  'then',
  'do',
  'else',
  'elif',
  'while',
  'until',
  '!',
  '{',
  '}',
  '(',
  ')',
]);
const XARGS_VALUE_FLAGS = new Set(['-n', '-I', '-L', '-P', '-d', '-E', '-s', '-a']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** Drop leading shell keywords, `VAR=value` assignments and wrapper commands with their options. */
function stripPrefixes(words: string[]): string[] {
  let k = 0;
  const at = (j: number) => words[j] as string;
  while (k < words.length) {
    const w = at(k);
    if (KEYWORDS.has(w) || ASSIGNMENT.test(w)) k++;
    else if (w === 'timeout') {
      k++;
      while (k < words.length && at(k).startsWith('-')) {
        const flag = at(k);
        k += /^-[sk]$/.test(flag) ? 2 : 1;
      }
      k++; // the duration
    } else if (w === 'xargs') {
      k++;
      while (k < words.length && at(k).startsWith('-') && at(k) !== '-') {
        const flag = at(k);
        k += XARGS_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
    } else if (WRAPPERS.has(w)) {
      k++;
      while (k < words.length && (at(k).startsWith('-') || ASSIGNMENT.test(at(k)))) k++;
    } else break;
  }
  return words.slice(k);
}

/** Words that are not flags and not the value of a flag that takes one. */
function positionals(args: string[], valueFlags: Set<string>): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k] as string;
    if (a.startsWith('-') && a !== '-') {
      if (valueFlags.has(a)) k++;
    } else out.push(a);
  }
  return out;
}

const GH_VALUE_FLAGS = new Set(['-R', '--repo', '--hostname']);
const GH_API_VALUE_FLAGS = new Set([
  '-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '-q', '--jq',
  '-t', '--template', '--input', '--hostname', '--cache', '-p', '--preview',
]); // prettier-ignore
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const GIT_PUSH_VALUE_FLAGS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

const REVIEW_LABEL = /migration-reviewed/i;

/** Values given to `--add-label` / `--label` / `-l` (separate or `=` form), comma lists included. */
function labelsAdded(args: string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k] as string;
    if (/^(--add-label|--label|-l)$/.test(a)) out.push(args[k + 1] ?? '');
    else {
      const m = /^(?:--add-label|--label)=(.*)$/s.exec(a);
      if (m) out.push(m[1] as string);
    }
  }
  return out.flatMap((v) => v.split(','));
}

/** The HTTP method given to `gh api` (`-X POST`, `-XPOST`, `--method POST`, `--method=POST`), upper-cased. The last one wins, as in gh. */
function apiMethod(args: string[]): string | undefined {
  let method: string | undefined;
  for (let k = 0; k < args.length; k++) {
    const a = args[k] as string;
    if (a === '-X' || a === '--method') {
      method = (args[++k] ?? '').toUpperCase();
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(a)) {
      k++; // the value of another flag is never a method
      continue;
    }
    const m = /^(?:--method=|-X=?)(.+)$/s.exec(a);
    if (m) method = (m[1] as string).toUpperCase();
  }
  return method;
}

/** True when a `-F`/`--field` value (separate, `=` or attached form) reads from a file (`key=@file`). */
function fieldReadsFile(args: string[]): boolean {
  for (let k = 0; k < args.length; k++) {
    const a = args[k] as string;
    if (a === '-F' || a === '--field') {
      if ((args[k + 1] ?? '').includes('=@')) return true;
      continue;
    }
    const m = /^(?:--field=|-F)(.+)$/s.exec(a);
    if (m && (m[1] as string).includes('=@')) return true;
  }
  return false;
}

const API_FIELD_FLAG = /^(?:-[fF]|--field|--raw-field|--input)(?:=|$)|^-[fF]./s;
const API_INPUT_FLAG = /^--input(?:=|$)/;

/** The reason a `gh` command is denied, or undefined when it is allowed. */
function ghReason(args: string[]): string | undefined {
  const pos = positionals(args, GH_VALUE_FLAGS);
  // Only a human adds the `migration-reviewed` label (removing it and reading it are allowed).
  // `new` is gh's built-in alias of `create` for both `pr` and `issue`.
  if (
    (pos[0] === 'pr' || pos[0] === 'issue') &&
    (pos[1] === 'create' || pos[1] === 'new' || pos[1] === 'edit')
  ) {
    if (labelsAdded(args).some((l) => REVIEW_LABEL.test(l))) return LABEL_DENY_REASON;
  }
  if (pos[0] === 'label') {
    if (pos[1] === 'clone') return LABEL_DENY_REASON; // copies labels, including this one
    if ((pos[1] === 'create' || pos[1] === 'edit') && args.some((a) => REVIEW_LABEL.test(a)))
      return LABEL_DENY_REASON;
    return undefined;
  }
  if (pos[0] === 'pr') {
    if (pos[1] === 'merge') return DENY_REASON;
    if (
      pos[1] === 'review' &&
      args.some((a) => a === '-a' || a === '--approve' || a.startsWith('--approve='))
    )
      return DENY_REASON;
    return undefined;
  }
  if (pos[0] === 'api') {
    const paths = positionals(args, GH_API_VALUE_FLAGS).slice(1);
    if (paths.some((p) => /\/pulls\/\d+\/merge\b/.test(p) || /\/merges\b/.test(p)))
      return DENY_REASON;
    const method = apiMethod(args);
    if (method !== 'DELETE' && paths.some((p) => /\/labels\b/.test(p))) {
      // A field or input flag makes gh send a POST; --input can't be read, so it is denied outright.
      const writes =
        method === 'POST' ||
        method === 'PUT' ||
        method === 'PATCH' ||
        args.some((a) => API_FIELD_FLAG.test(a));
      if (
        writes &&
        (args.some((a) => API_INPUT_FLAG.test(a)) ||
          fieldReadsFile(args) ||
          args.some((a) => REVIEW_LABEL.test(a)))
      )
        return LABEL_DENY_REASON;
    }
    if (args.some((a) => /mergePullRequest|enablePullRequestAutoMerge/.test(a))) return DENY_REASON;
  }
  return undefined;
}

function isMainRef(arg: string): boolean {
  const ref = arg.replace(/^\+/, '');
  return (
    ref === 'main' ||
    ref === 'refs/heads/main' ||
    ref.endsWith(':main') ||
    ref.endsWith(':refs/heads/main')
  );
}

function gitDenied(args: string[]): boolean {
  const pos = positionals(args, GIT_VALUE_FLAGS);
  if (pos[0] !== 'push') return false;
  const rest = args.slice(args.indexOf('push') + 1);
  for (const arg of rest) {
    if (
      arg === '--force' ||
      arg.startsWith('--force-with-lease') ||
      arg === '--mirror' ||
      arg === '--all'
    )
      return true;
    if (/^-[a-zA-Z]+$/.test(arg) && arg.includes('f')) return true;
  }
  return positionals(rest, GIT_PUSH_VALUE_FLAGS).some(
    (arg) => arg.startsWith('+') || isMainRef(arg),
  );
}

function commandReason(words: string[]): string | undefined {
  const argv = stripPrefixes(words);
  const program = (argv[0] ?? '').split('/').pop();
  const args = argv.slice(1);
  if (program === 'gh') return ghReason(args);
  if (program === 'git') return gitDenied(args) ? DENY_REASON : undefined;
  return undefined;
}

/** The deny reason for a Bash command line, or undefined when it is allowed. */
export function denyReason(command: string): string | undefined {
  for (const words of splitCommands(command)) {
    const reason = commandReason(words);
    if (reason) return reason;
  }
  return undefined;
}

export function bashMergesOrForces(command: string): boolean {
  return denyReason(command) !== undefined;
}

if (import.meta.main) {
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8')) as {
      tool_name?: string;
      tool_input?: Record<string, unknown>;
    };
    const command = payload.tool_input?.['command'];
    const reason =
      (payload.tool_name ?? 'Bash') === 'Bash' && typeof command === 'string'
        ? denyReason(command)
        : undefined;
    if (reason) {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason,
          },
        }),
      );
    }
  } catch (error) {
    // Fail closed: exit 2 blocks the tool call.
    console.error(`guard-merge: internal error: ${String(error)}`);
    process.exit(2);
  }
}
