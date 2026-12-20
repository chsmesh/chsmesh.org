// @ts-check
// Turns a lychee JSON report into a Markdown checklist of the external links
// lychee skipped: the allowlist in lychee.toml, plus the few hosts lychee
// never checks (example.com and the like). A person has to open those by hand. Used by `scripts/check-links.sh manual`.
//
//   node scripts/link-review-checklist.mjs report.json
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * dist/resources/index.html -> /resources/
 *
 * @param {string} input
 */
const pagePath = (input) =>
  '/' + input.replace(/^(.*\/)?dist\//, '').replace(/index\.html$/, '');

/**
 * The checklist lines for a parsed lychee report: one per external link that
 * nothing verified, sorted by URL, naming the pages that link to it.
 *
 * @param {{ excluded_map?: Record<string, { url: string }[]> }} report
 * @returns {string[]}
 */
export function reviewChecklist(report) {
  /** @type {Map<string, Set<string>>} url -> pages that link to it */
  const links = new Map();
  for (const [input, entries] of Object.entries(report.excluded_map ?? {})) {
    for (const { url } of entries) {
      // The excluded list also holds non-http links (the external check skips
      // them by scheme) and the site's own URLs (covered by the internal
      // check). What is left is an external link nothing verified.
      if (!/^https?:\/\//.test(url) || /^https:\/\/chsmesh\.org(\/|$)/.test(url)) continue;
      let pages = links.get(url);
      if (!pages) links.set(url, (pages = new Set()));
      pages.add(pagePath(input));
    }
  }

  return [...links.keys()].sort().map((url) => {
    const pages = [...(links.get(url) ?? [])].sort().map((page) => `\`${page}\``).join(', ');
    return `- [ ] ${url} (on ${pages})`;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/link-review-checklist.mjs report.json');
    process.exit(1);
  }
  for (const line of reviewChecklist(JSON.parse(readFileSync(file, 'utf8')))) console.log(line);
}
