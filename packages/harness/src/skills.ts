import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './agents.ts';
import { parseFrontmatter } from './frontmatter.ts';

export const SKILLS_DIR = join(REPO_ROOT, '.claude/skills');

export type SkillDefinition = {
  /** Directory name under `.claude/skills/`. */
  dir: string;
  frontmatter: Record<string, string>;
  body: string;
};

/** Every skill in `.claude/skills/<dir>/SKILL.md`, sorted by directory name. */
export function loadSkills(dir: string = SKILLS_DIR): SkillDefinition[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const file = join(dir, name, 'SKILL.md');
      if (!existsSync(file)) throw new Error(`${name}: SKILL.md is missing`);
      return { dir: name, ...parseFrontmatter(`${name}/SKILL.md`, readFileSync(file, 'utf8')) };
    });
}
