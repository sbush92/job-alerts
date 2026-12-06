import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

/** Default location of the saved career pages. See docs/testing.md for the format. */
export const CAREERS_PAGES_DIR = join(import.meta.dirname, '../../../test-fixtures/careers-pages');

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const httpUrl = z.url({ protocol: /^https?$/ });

export const fixtureMetaSchema = z.strictObject({
  source: z.enum(['synthetic', 'captured']),
  url: httpUrl,
  capturedAt: z.iso.date(),
  contentType: z.enum(['text/html', 'application/json']),
  strategy: z.enum(['json-feed', 'schema-org', 'css-selectors']),
  notes: z.string().optional(),
});

export const expectedPostingSchema = z.strictObject({
  title: z.string().trim().min(1),
  url: httpUrl,
});

export const expectedPostingsSchema = z.strictObject({
  postings: z.array(expectedPostingSchema),
});

export type FixtureMeta = z.infer<typeof fixtureMetaSchema>;
export type ExpectedPosting = z.infer<typeof expectedPostingSchema>;

export interface CareersPageFixture {
  slug: string;
  meta: FixtureMeta;
  /** The saved response body, exactly as stored. */
  body: string;
  /** The postings a correct extractor returns, in page order. */
  expected: ExpectedPosting[];
}

const BODY_FILE: Record<FixtureMeta['contentType'], string> = {
  'text/html': 'page.html',
  'application/json': 'page.json',
};

/** Every fixture slug (one directory each), sorted. */
export function listFixtures(root: string = CAREERS_PAGES_DIR): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function issues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

/** Every problem with one fixture directory, as readable messages. Empty means valid. */
export function checkFixture(slug: string, root: string = CAREERS_PAGES_DIR): string[] {
  const dir = join(root, slug);
  const problems: string[] = [];
  if (!SLUG.test(slug)) problems.push('directory name must be kebab-case');

  let meta: FixtureMeta | undefined;
  const metaPath = join(dir, 'fixture.json');
  if (!existsSync(metaPath)) {
    problems.push('fixture.json is missing');
  } else {
    try {
      const parsed = fixtureMetaSchema.safeParse(readJson(metaPath));
      if (parsed.success) meta = parsed.data;
      else problems.push(`fixture.json is invalid: ${issues(parsed.error)}`);
    } catch (error) {
      problems.push(`fixture.json is not valid JSON: ${(error as Error).message}`);
    }
  }

  if (meta) {
    const bodyFile = BODY_FILE[meta.contentType];
    const bodyPath = join(dir, bodyFile);
    if (!existsSync(bodyPath)) {
      problems.push(`${bodyFile} is missing (contentType is ${meta.contentType})`);
    } else {
      const body = readFileSync(bodyPath, 'utf8');
      if (body.trim() === '') problems.push(`${bodyFile} is empty`);
      if (meta.contentType === 'application/json') {
        try {
          JSON.parse(body);
        } catch (error) {
          problems.push(`${bodyFile} is not valid JSON: ${(error as Error).message}`);
        }
      }
    }
  }

  const expectedPath = join(dir, 'expected.json');
  if (!existsSync(expectedPath)) {
    problems.push('expected.json is missing');
  } else {
    try {
      const parsed = expectedPostingsSchema.safeParse(readJson(expectedPath));
      if (!parsed.success) problems.push(`expected.json is invalid: ${issues(parsed.error)}`);
    } catch (error) {
      problems.push(`expected.json is not valid JSON: ${(error as Error).message}`);
    }
  }

  return problems;
}

/** Load one saved career page with its metadata and expected postings. */
export function loadFixture(slug: string, root: string = CAREERS_PAGES_DIR): CareersPageFixture {
  const slugs = listFixtures(root);
  if (!slugs.includes(slug)) {
    throw new Error(
      `Unknown fixture "${slug}". Fixtures in ${root}: ${slugs.join(', ') || '(none)'}`,
    );
  }
  const problems = checkFixture(slug, root);
  if (problems.length > 0) {
    throw new Error(`Fixture "${slug}" is invalid: ${problems.join('; ')}`);
  }
  const dir = join(root, slug);
  const meta = fixtureMetaSchema.parse(readJson(join(dir, 'fixture.json')));
  return {
    slug,
    meta,
    body: readFileSync(join(dir, BODY_FILE[meta.contentType]), 'utf8'),
    expected: expectedPostingsSchema.parse(readJson(join(dir, 'expected.json'))).postings,
  };
}
