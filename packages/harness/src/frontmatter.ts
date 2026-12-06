/**
 * Split a Markdown file into flat `key: value` frontmatter (between `---` lines) and a body.
 * Frontmatter in this repo stays flat, so no YAML parser is needed.
 */
export function parseFrontmatter(
  file: string,
  source: string,
): { frontmatter: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!match) throw new Error(`${file}: missing --- frontmatter --- block`);
  const [, head = '', body = ''] = match;
  const frontmatter: Record<string, string> = {};
  for (const line of head.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const separator = line.indexOf(':');
    if (separator === -1) throw new Error(`${file}: frontmatter line is not "key: value": ${line}`);
    frontmatter[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return { frontmatter, body: body.trim() };
}
