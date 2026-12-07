import { describe, expect, it } from 'vitest';
import { loadAgents, parseAgent, type AgentDefinition } from './agents.ts';

const EXPECTED = ['implementer', 'planner', 'reviewer', 'test-writer'];
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

describe('subagents', () => {
  const agents = loadAgents();
  const byName = new Map(agents.map((agent) => [agent.file, agent]));
  const agent = (name: string): AgentDefinition => {
    const found = byName.get(name);
    if (!found) throw new Error(`.claude/agents/${name}.md is missing`);
    return found;
  };

  it('AC-1: defines exactly planner, test-writer, implementer and reviewer', () => {
    expect(agents.map((a) => a.file)).toEqual(EXPECTED);
  });

  it.each(EXPECTED)('AC-1: %s has name, description, tools, model and a body', (name) => {
    const { frontmatter, body } = agent(name);
    expect(frontmatter['name']).toBe(name);
    expect(frontmatter['description']?.length).toBeGreaterThan(40);
    expect(frontmatter['tools']).toBeTruthy();
    expect(frontmatter['model']).toMatch(/^(opus|sonnet|haiku|inherit)$/);
    expect(body.length).toBeGreaterThan(200);
  });

  it('AC-1: uses opus to judge and sonnet to build (Decision 1)', () => {
    expect(agent('planner').frontmatter['model']).toBe('opus');
    expect(agent('reviewer').frontmatter['model']).toBe('opus');
    expect(agent('test-writer').frontmatter['model']).toBe('sonnet');
    expect(agent('implementer').frontmatter['model']).toBe('sonnet');
  });

  it.each(['planner', 'reviewer'])('AC-2: %s cannot edit files', (name) => {
    for (const tool of [...EDIT_TOOLS, 'Agent']) expect(agent(name).tools).not.toContain(tool);
  });

  it.each(['test-writer', 'implementer'])('AC-2: %s can edit files', (name) => {
    expect(agent(name).tools).toEqual(expect.arrayContaining(['Edit', 'Write']));
  });

  it.each(EXPECTED)('AC-3: %s lists tools explicitly and cannot start subagents', (name) => {
    const { tools } = agent(name);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools).not.toContain('Agent');
    expect(tools).not.toContain('Task');
    expect(tools).not.toContain('*');
  });

  it('AC-4: reviewer reads the diff itself and judges only diff, spec and AGENTS.md', () => {
    const { body } = agent('reviewer');
    expect(body).toMatch(/git diff/);
    expect(body).toMatch(/only (from )?the diff, the spec and (the )?`?AGENTS\.md/i);
    expect(body).toMatch(/ignore .*(explanation|reasoning|summary)/i);
    expect(body).toMatch(/MISSING/);
    expect(body).toMatch(/blocking/);
    expect(body).toMatch(/changes requested/);
  });

  it('AC-5: implementer never edits tests, fixtures or acceptance criteria', () => {
    const { body } = agent('implementer');
    expect(body).toMatch(/\*\.test\.ts/);
    expect(body).toMatch(/test-fixtures/);
    expect(body).toMatch(/acceptance criteria/i);
    expect(body).toMatch(/stop and report/i);
  });

  it.each(EXPECTED)('AC-6: %s points to AGENTS.md and defines its output', (name) => {
    const { body } = agent(name);
    expect(body).toMatch(/AGENTS\.md/);
    expect(body).toMatch(/^## Output/m);
  });

  it('AC-1: parseAgent rejects files without frontmatter and reads comma-separated tools', () => {
    expect(() => parseAgent('x', 'no frontmatter')).toThrow(/frontmatter/);
    const parsed = parseAgent('x', '---\nname: x\ntools: Read, Grep,Glob\n---\nBody');
    expect(parsed.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(parsed.body).toBe('Body');
  });
});
