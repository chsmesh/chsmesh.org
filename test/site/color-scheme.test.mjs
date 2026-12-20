// Guards the light and dark themes: the page says it supports both, the dark
// token block in src/styles/theme-dark.css exists and its colours are readable,
// and components keep naming tokens instead of writing colours of their own
// (a hard-coded colour does not change with the theme).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { readStyles } from './support/styles.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

const css = readStyles();
const layout = read('src/layouts/Layout.astro');

/** The text between the brace that follows `start` and its matching brace. */
function block(source, start) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing: ${start}`);
  const open = source.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (depth === 0) return source.slice(open + 1, i);
  }
  throw new Error(`unclosed block: ${start}`);
}

/** Custom properties declared in a block, as { '--name': 'value' }. */
const declarations = (text) =>
  Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));

const DARK_QUERY = '@media screen and (prefers-color-scheme: dark)';
const darkBlock = block(css, DARK_QUERY);
const light = { ...declarations(block(css, '@theme')), ...declarations(block(css, ':root {')) };
const dark = { ...light, ...declarations(block(darkBlock, ':root {')) };

/** A token's hex value in the dark theme, following one var() to another token. */
function darkHex(name) {
  let value = dark[`--color-${name}`];
  const alias = value?.match(/^var\((--[\w-]+)\)$/);
  if (alias) value = dark[alias[1]];
  assert.match(value ?? '', /^#[0-9a-f]{6}$/, `--color-${name} is not a hex colour in the dark theme`);
  return value;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the page declares both colour schemes', () => {
  assert.match(layout, /<meta name="color-scheme" content="light dark" \/>/);
  assert.match(block(css, ':root {'), /color-scheme:\s*light dark;/);
});

test('the browser toolbar colour follows the scheme', () => {
  const metas = [...layout.matchAll(/<meta name="theme-color" content="(#[0-9a-f]{6})" media="\(prefers-color-scheme: (light|dark)\)" \/>/g)];
  assert.deepEqual(metas.map((m) => m[2]).sort(), ['dark', 'light']);
  const darkMeta = metas.find((m) => m[2] === 'dark')[1];
  assert.equal(darkMeta, darkHex('surface'), 'the dark toolbar colour is the header colour');
});

test('the dark theme is one block right after the light tokens', () => {
  assert.equal(css.split('prefers-color-scheme: dark').length - 1, 1, 'one dark block, so the theme stays in one place');
  assert.ok(css.indexOf('@theme') < css.indexOf(DARK_QUERY));
  assert.ok(css.indexOf(DARK_QUERY) < css.indexOf('/* Base styles */'));
  for (const scale of ['neutral', 'primary', 'secondary', 'accent']) {
    for (const step of [50, 100, 200, 300, 400, 600, 700, 800, 900]) {
      const name = `--color-${scale}-${step}`;
      assert.notEqual(dark[name], light[name], `${name} has no dark value`);
    }
  }
  assert.notEqual(dark['--color-surface'], light['--color-surface']);
});

test('filled brand areas get the light scales back in the dark theme', () => {
  // White text sits on these in both schemes, so inside them a token must
  // mean what it means in the light theme.
  const start = darkBlock.indexOf('.hero,');
  assert.notEqual(start, -1);
  const selector = darkBlock.slice(start, darkBlock.indexOf('{', start));
  for (const part of ['.hero', 'body > footer', '.btn-primary', '.bg-primary-700']) {
    assert.ok(selector.includes(part), `${part} is not in the light-scale rule`);
  }
  const restored = declarations(block(darkBlock, '.hero,'));
  for (const [name, value] of Object.entries(restored)) {
    assert.equal(value, light[name], `${name} is restored to a value that is not its light one`);
  }
  for (const name of Object.keys(declarations(block(darkBlock, ':root {')))) {
    if (/^--color-(neutral|primary|secondary|accent)-\d+$/.test(name)) {
      assert.ok(name in restored, `${name} is changed for dark but not restored on brand fills`);
    }
  }
});

test('print and the PDF build stay light', () => {
  assert.ok(css.includes(DARK_QUERY), 'the dark block applies to screens only');
  assert.match(css, /@media print \{\s*:root \{\s*color-scheme: light;/);
});

test('dark text colours meet WCAG AA on dark backgrounds', () => {
  const backgrounds = ['neutral-50', 'surface', 'neutral-100'];
  const text = ['neutral-500', 'neutral-600', 'neutral-700', 'neutral-800', 'neutral-900', 'primary-600', 'primary-700', 'primary-800', 'accent-600', 'accent-700', 'red-700', 'green-800'];
  const pairs = [
    ...backgrounds.flatMap((bg) => text.map((fg) => [fg, bg])),
    // Small print on cards (node ids on the status page).
    ['neutral-400', 'surface'],
    ['neutral-400', 'neutral-50'],
    // Tinted panels, badges and alerts.
    ['primary-700', 'primary-50'],
    ['primary-800', 'primary-100'],
    ['neutral-700', 'primary-50'],
    ['neutral-600', 'primary-50'],
    ['secondary-800', 'secondary-50'],
    ['secondary-800', 'secondary-100'],
    ['accent-800', 'accent-50'],
    ['accent-800', 'accent-100'],
    ['neutral-800', 'accent-50'],
    ['success-800', 'success-50'],
    ['success-800', 'success-100'],
    ['warning-800', 'warning-50'],
    ['warning-800', 'warning-100'],
    ['danger-800', 'danger-50'],
    ['danger-800', 'danger-100'],
    ['red-700', 'red-50'],
    ['yellow-800', 'yellow-100'],
    ['code-text', 'code-bg'],
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrast(darkHex(fg), darkHex(bg));
    assert.ok(ratio >= 4.5, `${fg} on ${bg} is ${ratio.toFixed(2)}:1, below 4.5:1`);
  }
  assert.ok(contrast('#ffffff', darkHex('tooltip-bg')) >= 4.5, 'white on the tooltip');
});

test('dark interface colours meet 3:1', () => {
  const pairs = [
    // Chart bars, dots and focus rings.
    ['primary-500', 'surface'],
    ['primary-500', 'neutral-50'],
    ['primary-400', 'surface'],
    ['accent-400', 'accent-50'],
    ['success-500', 'surface'],
    // Outline button border, and the border of a form field.
    ['primary-700', 'neutral-50'],
    ['neutral-300', 'surface'],
    // Map markers against their ring.
    ['map-marker', 'map-marker-ring'],
    ['map-marker-infra', 'map-marker-ring'],
    ['map-site-gateway', 'map-marker-ring'],
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrast(darkHex(fg), darkHex(bg));
    assert.ok(ratio >= 3, `${fg} on ${bg} is ${ratio.toFixed(2)}:1, below 3:1`);
  }
});

test('the stylesheet names tokens after the token blocks', () => {
  const rest = css.slice(css.indexOf('/* Base styles */'));
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b/gi) ?? [], [], 'hex colours belong in the token blocks at the top');
});

test('components and pages do not hard-code colours', () => {
  // Colours that must not follow the theme, each for a stated reason.
  const allowed = [
    // A QR code has to stay dark on light to scan.
    ['src/components/MeshSettings.astro', /fill="#(fff|000)"/],
    // Toolbar colours: a <meta> cannot read a CSS variable.
    ['src/layouts/Layout.astro', /<meta name="theme-color"/],
    // The white a transparent photo is flattened onto before it is uploaded.
    ['src/client/form/photoField.ts', /context\.fillStyle = '#ffffff'/],
  ];
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(astro|ts|mjs)$/.test(entry.name)) files.push(relative(root, path).replaceAll('\\', '/'));
    }
  };
  for (const dir of ['src/client', 'src/components', 'src/layouts', 'src/pages']) walk(join(root, dir));

  const found = [];
  for (const file of files) {
    // Share images and app icons are drawn at build time and are always light;
    // the CMS at /admin/ is not themed.
    if (/^src\/pages\/(og|icons|admin)\//.test(file)) continue;
    read(file)
      .split('\n')
      .forEach((line, index) => {
        if (allowed.some(([path, pattern]) => path === file && pattern.test(line))) return;
        // A hex colour, or `white` / `black` as a CSS value.
        if (/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b(?![\w-])/i.test(line.replace(/(href|id|for)="#[^"]*"/g, '')) || /^\s*[\w-]+:\s*(white|black);/.test(line)) {
          found.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(found, [], 'use a token from src/styles/theme.css instead');
});

test('the status map markers and the Turnstile widget follow the theme', () => {
  const status = read('src/client/statusPageClient.ts');
  assert.match(status, /className: n\.infrastructure \? 'map-marker map-marker-infra' : 'map-marker'/);
  assert.match(css, /\.map-marker \{\s*stroke: var\(--color-map-marker-ring\);\s*fill: var\(--color-map-marker\);/);
  assert.match(read('src/client/form/formTurnstile.ts'), /theme: 'auto'/);
});
