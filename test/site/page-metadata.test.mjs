// Search results cut a title at about 60 characters and a description at
// about 155. Page copy and guides are edited in the CMS, so check the lengths
// here instead of relying on whoever writes them to count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const content = fileURLToPath(new URL('../../src/content/', import.meta.url));

// Layout.astro appends this to every page title except the home page's.
const TITLE_SUFFIX = ' | CHS Mesh';
const MAX_TITLE = 60;
const MAX_DESCRIPTION = 155;

/** A top-level, single-line frontmatter value, without its quotes. */
function scalar(source, key) {
  const frontmatter = source.split(/^---$/m)[1] ?? '';
  const match = frontmatter.match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'm'));
  if (!match) return null;
  return match[1].trim().replace(/^(["'])(.*)\1$/, '$2');
}

function entries(folder, titleKey, descriptionKey) {
  return readdirSync(join(content, folder))
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const source = readFileSync(join(content, folder, name), 'utf8');
      return { file: `${folder}/${name}`, title: scalar(source, titleKey), description: scalar(source, descriptionKey) };
    })
    .filter((entry) => entry.title !== null && entry.description !== null);
}

const pages = [...entries('global', 'pageTitle', 'pageDescription'), ...entries('guides', 'title', 'description')];

test('should find the page copy and the guides', () => {
  assert.ok(pages.some((page) => page.file === 'global/guides.md'));
  assert.ok(pages.some((page) => page.file.startsWith('guides/')));
});

test('should keep every page title within a search result', () => {
  for (const { file, title } of pages) {
    const length = (title + TITLE_SUFFIX).length;
    assert.ok(length <= MAX_TITLE, `${file}: "${title}${TITLE_SUFFIX}" is ${length} characters, over ${MAX_TITLE}`);
  }
});

test('should keep every page description within a search result', () => {
  for (const { file, description } of pages) {
    assert.ok(
      description.length <= MAX_DESCRIPTION,
      `${file}: the description is ${description.length} characters, over ${MAX_DESCRIPTION}`
    );
  }
});
