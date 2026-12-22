// Checks the submission forms in the built pages in dist/: the markup the
// form script and the submissions service both rely on. Run after
// `npm run build` (`npm run test:build`, as CI does).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { HONEYPOT_FIELD } from '../../services/submissions/specs.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(root, 'dist');
const skip = process.env.REQUIRE_DIST ? false : 'checks dist/ - run `npm run build && npm run test:build`';

const read = (path) => readFileSync(join(dist, path), 'utf8');
/** The `<form id="...">...</form>` block for one form. */
function form(html, id) {
  const start = html.indexOf(`<form id="${id}"`);
  assert.notEqual(start, -1, `${id} is missing`);
  return html.slice(start, html.indexOf('</form>', start));
}
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
/** Opening tags of the named controls, in document order. */
const controls = (html) => [...html.matchAll(/<(?:input|textarea|select)\b[^>]*>/g)].map((match) => match[0]);

// Each form is rendered only on the page that opens it.
const PAGES = {
  'guides/index.html': ['guide-form'],
  'meetups/index.html': ['meetup-form'],
  'resources/index.html': ['resource-form'],
  'builds/index.html': ['build-form'],
  'relay-sites/index.html': ['host-form'],
};
/** Every built page, as a path under dist/. */
const allPages = () => readdirSync(dist, { recursive: true }).filter((path) => path.endsWith('.html'));
const formIds = (html) => [...html.matchAll(/<form id="([^"]+)"/g)].map((match) => match[1]);

test('should name the trap field what the service looks for, and nothing autofill knows', { skip }, () => {
  for (const [path, ids] of Object.entries(PAGES)) {
    const html = read(path);
    for (const id of ids) {
      const traps = controls(form(html, id)).filter((tag) => /\sdata-honeypot[\s=>]/.test(tag));
      assert.equal(traps.length, 1, `${id} should have one trap field`);
      assert.equal(attr(traps[0], 'name'), HONEYPOT_FIELD);
      assert.equal(attr(traps[0], 'autocomplete'), 'off');
      assert.equal(attr(traps[0], 'tabindex'), '-1');
    }
  }
  // Words browsers and password managers match against their saved details.
  assert.doesNotMatch(HONEYPOT_FIELD, /name|mail|phone|tel|address|street|city|zip|post|country|company|org|web|url|site|user|pass|card/i);
});

test('should render the meetup fields in the order the config lists them', { skip }, () => {
  const names = controls(form(read('meetups/index.html'), 'meetup-form'))
    .map((tag) => attr(tag, 'name'))
    .filter((name) => name && name !== HONEYPOT_FIELD);
  assert.deepEqual(names, ['title', 'description', 'content', 'date', 'endDate', 'location', 'address', 'lat', 'lng', 'rsvpLink', 'maxAttendees', 'submitterEmail']);
});

test('should stack paired fields on a phone', { skip }, () => {
  const html = form(read('meetups/index.html'), 'meetup-form');
  const grids = [...html.matchAll(/class="([^"]*\bgrid\b[^"]*)"/g)].map((match) => match[1].split(/\s+/));
  assert.equal(grids.length, 2, 'the dates and the coordinates');
  for (const classes of grids) {
    assert.ok(classes.includes('grid-cols-1') && classes.includes('sm:grid-cols-2'), classes.join(' '));
    assert.ok(!classes.includes('grid-cols-2'), 'two columns only from the sm breakpoint up');
  }
});

test('should give every id once and point every reference at one', { skip }, () => {
  for (const path of Object.keys(PAGES)) {
    const html = read(path);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    assert.deepEqual(repeated, [], `${path} repeats ids`);
    const known = new Set(ids);
    for (const name of ['aria-describedby', 'aria-labelledby', 'for']) {
      for (const match of html.matchAll(new RegExp(`\\s${name}="([^"]+)"`, 'g'))) {
        for (const id of match[1].split(/\s+/)) assert.ok(known.has(id), `${path}: ${name}="${id}" points nowhere`);
      }
    }
  }
});

test('should tie help text, length limits and autofill hints to their fields', { skip }, () => {
  const builds = read('builds/index.html');
  const byName = (html) => Object.fromEntries(controls(html).map((tag) => [attr(tag, 'name') ?? attr(tag, 'id'), tag]));

  const meetup = byName(form(read('meetups/index.html'), 'meetup-form'));
  assert.equal(attr(meetup.date, 'aria-describedby'), 'meetup-form-date-help');
  assert.equal(attr(meetup.submitterEmail, 'autocomplete'), 'email');

  const build = byName(form(builds, 'build-form'));
  assert.equal(attr(build.title, 'maxlength'), '120');
  assert.equal(attr(build.builder, 'autocomplete'), 'name');
  assert.match(build['build-form-photos'], /\srequired[\s>]/, 'the photo input is required until a photo is held');

  const host = byName(form(read('relay-sites/index.html'), 'host-form'));
  assert.equal(attr(host.name, 'autocomplete'), 'name');
  assert.equal(attr(host.phone, 'autocomplete'), 'tel');

  // 16px controls: iOS Safari zooms in on anything smaller.
  for (const tag of controls(builds).filter((tag) => attr(tag, 'name') && !/data-honeypot/.test(tag) && attr(tag, 'type') !== 'hidden')) {
    const classes = (attr(tag, 'class') ?? '').split(/\s+/);
    if (!classes.includes('w-full')) continue; // not one of the form's controls
    assert.ok(classes.includes('text-base') && !classes.includes('text-sm'), tag);
  }
});

test('should offer the categories and difficulties the taxonomy lists', { skip }, () => {
  /** The [value, label] pairs of a select in a form, placeholder left out. */
  const options = (html, formId, name) => {
    const start = html.indexOf(`<select id="${formId}-${name}"`);
    assert.notEqual(start, -1, `${formId} has no ${name} select`);
    const select = html.slice(start, html.indexOf('</select>', start));
    return [...select.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map((match) => [match[1], match[2]]);
  };
  const guides = form(read('guides/index.html'), 'guide-form');
  assert.deepEqual(options(guides, 'guide-form', 'category'), [
    ['getting-started', 'Getting Started'],
    ['preparedness', 'Preparedness'],
    ['hardware', 'Hardware'],
    ['software', 'Software'],
    ['network', 'Network'],
    ['troubleshooting', 'Troubleshooting'],
  ]);
  assert.deepEqual(options(guides, 'guide-form', 'difficulty'), [
    ['beginner', 'Beginner - No prior experience needed'],
    ['intermediate', 'Intermediate - Some experience required'],
    ['advanced', 'Advanced - Technical knowledge required'],
  ]);
  assert.deepEqual(options(form(read('resources/index.html'), 'resource-form'), 'resource-form', 'category'), [
    ['devices', 'Devices'],
    ['accessories', 'Accessories'],
    ['software', 'Software'],
    ['firmware', 'Firmware'],
    ['community', 'Community'],
  ]);
});

test('should give each form a heading the dialog can be named after', { skip }, () => {
  for (const [path, ids] of Object.entries(PAGES)) {
    if (path === 'relay-sites/index.html') continue;
    for (const id of ids) {
      assert.match(read(path), new RegExp(`<h2[^>]*\\sid="${id}-heading"[^>]*data-modal-title|<h2[^>]*data-modal-title[^>]*\\sid="${id}-heading"`), id);
    }
  }
  // On its own page the host form sits under an h2 section heading.
  assert.match(read('relay-sites/index.html'), /<h3[^>]*\sid="host-form-heading"/);
});

test('should render each form only on the page that opens it', { skip }, () => {
  for (const path of allPages()) {
    const html = read(path);
    assert.deepEqual(formIds(html), PAGES[path] ?? [], path);
    // A page without a form loads neither the form script nor the dialog script.
    if (!PAGES[path]) assert.doesNotMatch(html, /(SubmissionForm|Modal)\.astro[^"]*\.js/, path);
    // Every button that opens a dialog has that dialog on its page.
    for (const match of html.matchAll(/\sdata-modal-open="([^"]+)"/g)) {
      assert.match(html, new RegExp(`<div id="${match[1]}"[^>]*role="dialog"`), `${path}: ${match[1]}`);
    }
  }
});

test('should not ask Cloudflare for Turnstile until a form is used', { skip }, () => {
  for (const path of allPages()) {
    assert.doesNotMatch(read(path), /<script[^>]+challenges\.cloudflare\.com/, `${path} loads Turnstile with the page`);
  }
  // Only the form script knows where Turnstile lives, and only form pages
  // load that script (checked above).
  const bundles = readdirSync(join(dist, '_astro')).filter((file) => file.endsWith('.js') && read(`_astro/${file}`).includes('challenges.cloudflare.com'));
  assert.ok(bundles.length > 0, 'the form script loads Turnstile');
  for (const file of bundles) assert.match(file, /^SubmissionForm\.astro/, `${file} refers to Turnstile`);
});

test('should load one layout script on a page with nothing else on it', { skip }, () => {
  const scripts = [...read('404.html').matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, scripts.join(', '));
  assert.match(scripts[0], /^\/_astro\/Layout\./);
});
