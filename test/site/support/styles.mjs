// The site's whole stylesheet as one text: src/styles/global.css with each
// local `@import './x.css';` replaced by that file, as Tailwind inlines them
// at build time. Tests that look for a rule then find it whichever file it
// lives in.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STYLES = new URL('../../../src/styles/', import.meta.url);

/** @param {string} [name] */
export function readStyles(name = 'global.css') {
  const text = readFileSync(fileURLToPath(new URL(name, STYLES)), 'utf8');
  return text.replace(/^@import '\.\/([\w-]+\.css)';$/gm, (_, file) => readStyles(file));
}
