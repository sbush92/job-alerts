import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseFrontmatter } from './frontmatter.ts';

export const REPO_ROOT = join(import.meta.dirname, '../../..');
export const AGENTS_DIR = join(REPO_ROOT, '.claude/agents');

export interface AgentDefinition {
  /** File name without `.md`. */
  file: string;
  frontmatter: Record<string, string>;
  /** Tools from the comma-separated `tools` field; empty when the field is missing. */
  tools: string[];
  body: string;
}

/**
 * Parse a Claude Code agent file: `---` frontmatter of flat `key: value` lines, then a
 * Markdown body. Agent files in this repo keep frontmatter flat so no YAML parser is needed.
 */
export function parseAgent(file: string, source: string): AgentDefinition {
  const { frontmatter, body } = parseFrontmatter(file, source);
  const tools = (frontmatter['tools'] ?? '')
    .split(',')
    .map((tool) => tool.trim())
    .filter(Boolean);
  return { file, frontmatter, tools, body };
}

/** Every agent definition in `.claude/agents/`, sorted by file name. */
export function loadAgents(dir: string = AGENTS_DIR): AgentDefinition[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => parseAgent(basename(name, '.md'), readFileSync(join(dir, name), 'utf8')));
}
