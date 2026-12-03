// Guards the glossary: the rehype plugin that auto-links terms in guides, and
// the seed entries it reads from src/content/glossary/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { glossaryLetter, glossarySearchText, loadGlossaryTerms } from '../../src/utils/glossary.mjs';
import { glossaryMatches } from '../../src/utils/glossaryClient.mjs';
import rehypeRaw from 'rehype-raw';
import { rehypeCanonicalLinks } from '../../src/utils/rehypeCanonicalLinks.mjs';
import { rehypeGlossaryLinks } from '../../src/utils/rehypeGlossaryLinks.mjs';
import { rehypeResourceBody } from '../../src/utils/rehypeResourceBody.mjs';
import { rehypeTableScroll } from '../../src/utils/rehypeTableScroll.mjs';
import { siteRehypePlugins } from '../../src/utils/rehypePlugins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const glossaryDir = path.join(repoRoot, 'src/content/glossary');

const TERMS = [
  { slug: 'lora', term: 'LoRa', definition: 'Long-range radio.', aliases: [] },
  { slug: 'node', term: 'Node', definition: 'One radio.', aliases: [] },
  { slug: 'router', term: 'Router', definition: 'A relay role.', aliases: [] },
  { slug: 'router-late', term: 'Router Late', definition: 'A patient relay role.', aliases: ['ROUTER_LATE'] },
  { slug: 'psk', term: 'PSK', definition: 'Channel key.', aliases: ['pre-shared key'] },
  { slug: 'mesh-network', term: 'Mesh network', definition: 'No central tower.', aliases: ['mesh'] },
  { slug: 'line-of-sight', term: 'Line of sight', definition: 'A clear path.', aliases: ['LOS'] },
  { slug: 'region', term: 'Region', definition: 'Legal frequencies.', aliases: ['LoRa region'] },
];

const GUIDE = { path: '/repo/src/content/guides/example.md' };

const text = (value) => ({ type: 'text', value });
const el = (tagName, ...children) => ({ type: 'element', tagName, properties: {}, children });
const root = (...children) => ({ type: 'root', children });

/** Run the plugin and return the tree. */
function link(tree, file = GUIDE, terms = TERMS) {
  rehypeGlossaryLinks({ terms })(tree, file);
  return tree;
}

/** Every glossary link in the tree, as [visible text, href]. */
function links(node, found = []) {
  if (node.type === 'element' && node.tagName === 'a' && node.properties.className?.includes('glossary-term')) {
    found.push([node.children.map((c) => c.value).join(''), node.properties.href]);
  }
  for (const child of node.children ?? []) links(child, found);
  return found;
}

const isTip = (node) => node.type === 'element' && node.properties.className?.includes('glossary-tip');

/** The tree flattened back to its text, without the tooltips the plugin adds. */
const flatten = (node) => (node.type === 'text' ? node.value : isTip(node) ? '' : (node.children ?? []).map(flatten).join(''));

/** Every element in the tree. */
function elements(node, found = []) {
  if (node.type === 'element') found.push(node);
  for (const child of node.children ?? []) elements(child, found);
  return found;
}

test('should link only the first occurrence of a term', () => {
  const tree = link(root(el('p', text('A LoRa radio. More LoRa here.')), el('p', text('And LoRa again.'))));

  assert.deepEqual(links(tree), [['LoRa', '/glossary/#lora']]);
  assert.equal(flatten(tree), 'A LoRa radio. More LoRa here.And LoRa again.');
});

test('should follow the link with its definition as a described-by tooltip', () => {
  const tree = link(root(el('p', text('Uses LoRa.'))));
  const [, anchor, tip, rest] = tree.children[0].children;

  assert.equal(anchor.tagName, 'a');
  assert.deepEqual(anchor.properties.className, ['glossary-term']);
  // Screen readers get the definition through aria-describedby; a
  // CSS-generated tooltip gave them nothing.
  assert.equal(anchor.properties.ariaDescribedBy, 'glossary-tip-example-lora');
  assert.equal(anchor.properties.dataDefinition, undefined);

  assert.equal(tip.tagName, 'span');
  assert.deepEqual(tip.properties, { id: 'glossary-tip-example-lora', className: ['glossary-tip'], role: 'tooltip' });
  assert.deepEqual(tip.children, [text('Long-range radio.')]);
  assert.deepEqual(rest, text('.'));
});

test('should give tooltips ids that stay unique when guides share a page', () => {
  // The handbook renders every guide on one page, and each links "LoRa" once.
  const one = link(root(el('p', text('A LoRa node.'))), { path: '/repo/src/content/guides/first-guide.md' });
  const two = link(root(el('p', text('A LoRa node.'))), { path: 'C:\\repo\\src\\content\\guides\\second guide.md' });

  const ids = [one, two].flatMap((tree) => elements(tree).filter(isTip).map((tip) => tip.properties.id));
  assert.deepEqual(ids, [
    'glossary-tip-first-guide-lora',
    'glossary-tip-first-guide-node',
    'glossary-tip-second-guide-lora',
    'glossary-tip-second-guide-node',
  ]);
  for (const tree of [one, two]) {
    for (const anchor of elements(tree).filter((node) => node.tagName === 'a')) {
      assert.ok(ids.includes(anchor.properties.ariaDescribedBy));
    }
  }
});

test('should add no tooltip for an entry without a definition', () => {
  const terms = [{ slug: 'lora', term: 'LoRa', definition: '', aliases: [] }];
  const tree = link(root(el('p', text('Uses LoRa.'))), GUIDE, terms);

  assert.deepEqual(links(tree), [['LoRa', '/glossary/#lora']]);
  assert.equal(elements(tree).filter(isTip).length, 0);
  assert.equal(tree.children[0].children[1].properties.ariaDescribedBy, undefined);
});

test('should treat a term and its aliases as one entry', () => {
  const tree = link(root(el('p', text('Share the pre-shared key. The PSK is secret.'))));

  assert.deepEqual(links(tree), [['pre-shared key', '/glossary/#psk']]);
});

test('should match case-insensitively and keep the author\'s casing', () => {
  const tree = link(root(el('p', text('Any lora radio is a NODE.'))));

  assert.deepEqual(links(tree), [
    ['lora', '/glossary/#lora'],
    ['NODE', '/glossary/#node'],
  ]);
});

test('should match a plural and include the "s" in the link', () => {
  const tree = link(root(el('p', text('Messages hop between nodes.'))));

  assert.deepEqual(links(tree), [['nodes', '/glossary/#node']]);
});

test('should only match whole words', () => {
  const tree = link(root(el('p', text('Meshtastic_XXXX uses ROUTER_LATEST and nodejs, not routers2.'))));

  assert.deepEqual(links(tree), []);
});

test('should prefer the longest term where names overlap', () => {
  const tree = link(root(el('p', text('Pick Router Late on the mesh network, or Router.'))));

  assert.deepEqual(links(tree), [
    ['Router Late', '/glossary/#router-late'],
    ['mesh network', '/glossary/#mesh-network'],
    ['Router', '/glossary/#router'],
  ]);
});

test('should match an all-capitals name only as written', () => {
  const tree = link(root(el('p', text('Packet loss near Los Angeles, psk or not. With LOS and a PSK it works.'))));

  assert.deepEqual(links(tree), [
    ['LOS', '/glossary/#line-of-sight'],
    ['PSK', '/glossary/#psk'],
  ]);
});

test('should skip names inside hostnames, file names, addresses and compounds', () => {
  const tree = link(
    root(el('p', text('Open node.meshtastic.org, save lora.bin, mail router@example.com, try a non-node. A LoRa-based node.')))
  );

  assert.deepEqual(links(tree), [['node', '/glossary/#node']]);
});

test('should leave a hyphenated compound alone at either end', () => {
  // Only a leading hyphen used to count, so these linked "node" and "mesh".
  const tree = link(root(el('p', text('A node-to-node link is mesh-network-wide, router-grade and Router-Late-ish.'))));

  assert.deepEqual(links(tree), []);
});

test('should still link a term next to a dash or a hyphen that joins nothing', () => {
  const tree = link(root(el('p', text('The router - or a node- relays; LoRa\u2014long range.'))));

  assert.deepEqual(links(tree), [
    ['router', '/glossary/#router'],
    ['node', '/glossary/#node'],
    ['LoRa', '/glossary/#lora'],
  ]);
});

test('should fall back to a shorter name when the longer one is already linked', () => {
  const tree = link(root(el('p', text('Set your region. Then check the LoRa region setting.'))));

  assert.deepEqual(links(tree), [
    ['region', '/glossary/#region'],
    ['LoRa', '/glossary/#lora'],
  ]);
});

test('should match a multi-word term across a line break', () => {
  const tree = link(root(el('p', text('Choose Router\nLate here.'))));

  assert.deepEqual(links(tree), [['Router\nLate', '/glossary/#router-late']]);
});

test('should skip headings, code and existing links', () => {
  const existing = { type: 'element', tagName: 'a', properties: { href: '/guides/x/' }, children: [text('about LoRa')] };
  const tree = link(
    root(
      el('h2', text('LoRa basics')),
      el('h3', el('strong', text('Node roles'))),
      el('table', el('tr', el('th', text('Node')), el('th', text('LoRa')))),
      el('p', el('code', text('lora.region')), text(' and '), existing),
      el('pre', el('code', text('set router'))),
      el('p', text('Finally a LoRa mention, in '), el('strong', text('a node')), text('.'))
    )
  );

  assert.deepEqual(links(tree), [
    ['LoRa', '/glossary/#lora'],
    ['node', '/glossary/#node'],
  ]);
  // The first eligible mention is the one in the last paragraph.
  assert.equal(tree.children[5].children[1].tagName, 'a');
});

test('should leave content outside the guides collection alone', () => {
  for (const file of [{ path: '/repo/src/content/meetups/june.md' }, { path: '/repo/src/content/resources/heltec-v3.md' }, {}, undefined]) {
    // Called directly: `link` would swap an undefined file for its default.
    const tree = root(el('p', text('A LoRa node.')));
    rehypeGlossaryLinks({ terms: TERMS })(tree, file);
    assert.deepEqual(links(tree), [], `linked terms in ${JSON.stringify(file)}`);
  }
});

test('should do nothing with an empty glossary', () => {
  const tree = root(el('p', text('A LoRa node.')));
  assert.doesNotThrow(() => link(tree, GUIDE, []));
  assert.deepEqual(links(tree), []);
});

test('should not treat regex characters in a term as a pattern', () => {
  const terms = [{ slug: 'cpp', term: 'C++ (beta)', definition: 'x', aliases: ['a.b'] }];
  const tree = link(root(el('p', text('Not axb, but C++ (beta) is.'))), GUIDE, terms);

  assert.deepEqual(links(tree), [['C++ (beta)', '/glossary/#cpp']]);
});

test('should name the file when a glossary entry is not valid JSON', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'ok.json'), '{"term":"OK","definition":"Fine."}');
  fs.writeFileSync(path.join(dir, '_draft.json'), '{"term":"Draft","definition":"Not yet."}');
  assert.deepEqual(loadGlossaryTerms(dir).map((entry) => entry.slug), ['ok']);

  fs.writeFileSync(path.join(dir, 'hop.json'), '{"term":');
  assert.throws(() => loadGlossaryTerms(dir), /hop\.json is not valid JSON/);

  fs.writeFileSync(path.join(dir, 'hop.json'), 'null');
  assert.throws(() => loadGlossaryTerms(dir), /hop\.json must be a JSON object/);
});

test('should read entries in subfolders, with the id the collection gives them', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'radio/units'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.cache'));
  fs.writeFileSync(path.join(dir, 'node.json'), '{"term":"Node","definition":"One radio."}');
  fs.writeFileSync(path.join(dir, 'radio/snr.json'), '{"term":"SNR","definition":"Signal against noise."}');
  fs.writeFileSync(path.join(dir, 'radio/units/dbm.json'), '{"term":"dBm","definition":"Power."}');
  fs.writeFileSync(path.join(dir, 'radio/_draft.json'), '{"term":"Draft","definition":"Not yet."}');
  fs.writeFileSync(path.join(dir, 'radio/notes.txt'), 'not an entry');
  fs.writeFileSync(path.join(dir, '.cache/old.json'), '{"term":"Old","definition":"Gone."}');

  const terms = loadGlossaryTerms(dir);
  // Same ids as the collection's `**/[^_]*.json` glob: the path, no extension.
  assert.deepEqual(terms.map((entry) => entry.slug), ['node', 'radio/snr', 'radio/units/dbm']);

  // A nested entry used to show on /glossary/ and never link from a guide.
  const tree = link(root(el('p', text('Check the SNR.'))), GUIDE, terms);
  assert.deepEqual(links(tree), [['SNR', '/glossary/#radio/snr']]);
  const tip = elements(tree).find(isTip);
  assert.equal(tip.properties.id, 'glossary-tip-example-radio-snr');
});

test('should build the search text from the term, its aliases and the definition', () => {
  assert.equal(
    glossarySearchText({ term: 'PSK', definition: 'The  channel\nkey.', aliases: ['pre-shared key'] }),
    'psk pre-shared key the channel key.'
  );
  assert.equal(glossarySearchText({ term: 'Node', definition: 'One radio.' }), 'node one radio.');
});

test('should match a search on every word typed, in any order and case', () => {
  const psk = glossarySearchText({ term: 'PSK', definition: 'The channel key.', aliases: ['pre-shared key'] });

  assert.equal(glossaryMatches(psk, ''), true);
  assert.equal(glossaryMatches(psk, '   '), true);
  assert.equal(glossaryMatches(psk, 'psk'), true);
  assert.equal(glossaryMatches(psk, 'Pre-Shared'), true);
  assert.equal(glossaryMatches(psk, ' key  channel '), true);
  assert.equal(glossaryMatches(psk, 'chan'), true);
  assert.equal(glossaryMatches(psk, 'key router'), false);
  assert.equal(glossaryMatches(psk, 'snr'), false);
});

test('should define the terms the guides lean on', () => {
  const slugs = new Set(loadGlossaryTerms(glossaryDir).map((entry) => entry.slug));
  for (const slug of ['dbi', 'frequency-slot', 'secondary-channel', 'airtime', 'client-hidden', 'favorite-node']) {
    assert.ok(slugs.has(slug), `missing glossary entry "${slug}"`);
  }
});

test('should file terms under their first letter', () => {
  assert.equal(glossaryLetter('nRF52'), 'N');
  assert.equal(glossaryLetter(' dBm'), 'D');
  assert.equal(glossaryLetter('915 MHz'), '#');
});

test('should register the glossary plugin ahead of the canonical-link plugin', () => {
  // Comments are stripped so that prose mentioning a plugin cannot satisfy this.
  const config = fs.readFileSync(path.join(repoRoot, 'astro.config.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');

  assert.match(
    config,
    /rehypePlugins:\s*siteRehypePlugins\(\{\s*glossaryTerms\s*\}\)/,
    'the site plugin list must be registered, with the glossary terms'
  );

  // Raw HTML is parsed first so the plugins see elements; guides are then
  // auto-linked, and the generated links canonicalized afterwards.
  assert.deepEqual(siteRehypePlugins({ glossaryTerms: TERMS }), [
    rehypeRaw,
    [rehypeGlossaryLinks, { terms: TERMS }],
    rehypeCanonicalLinks,
    rehypeResourceBody,
    rehypeTableScroll,
  ]);
});

test('should ship a seed glossary whose entries are consistent', () => {
  const entries = fs
    .readdirSync(glossaryDir, { recursive: true })
    .map((name) => String(name).replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({ slug: name.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(glossaryDir, name), 'utf8')) }));
  const slugs = new Set(entries.map((entry) => entry.slug));

  assert.ok(entries.length >= 30, `expected about 30 seed terms, found ${entries.length}`);
  assert.equal(loadGlossaryTerms(glossaryDir).length, entries.length);

  const problems = [];
  const names = new Map();
  for (const entry of entries) {
    // The slug is the anchor on /glossary/, so it has to be URL-safe.
    if (!/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/.test(entry.slug)) problems.push(`${entry.slug}: file name is not a lower-case slug`);
    if (!entry.term) problems.push(`${entry.slug}: missing term`);
    if (!entry.definition || entry.definition.length > 200) problems.push(`${entry.slug}: definition must be 1-200 characters`);

    for (const related of entry.related ?? []) {
      if (!slugs.has(related)) problems.push(`${entry.slug}: related term "${related}" does not exist`);
      if (related === entry.slug) problems.push(`${entry.slug}: lists itself as related`);
    }

    // Two entries claiming one name would make the auto-link target arbitrary.
    for (const name of [entry.term, ...(entry.aliases ?? [])]) {
      const key = String(name).trim().toLowerCase();
      if (names.has(key)) problems.push(`"${name}" is claimed by both ${names.get(key)} and ${entry.slug}`);
      names.set(key, entry.slug);
    }
  }

  assert.deepEqual(problems, []);
});

test('should scroll smoothly only where it helps', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'src/styles/global.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const smooth = [...css.matchAll(/([^{}]*)\{[^{}]*scroll-behavior:\s*smooth[^{}]*\}/g)].map((match) => match[1].trim());

  // Not on /glossary/, where a deep link would scroll thousands of pixels
  // before the term is in view; and never for visitors who asked for less motion.
  assert.deepEqual(smooth, ['html:not(:has(.glossary-index))']);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*html:not\(:has\(\.glossary-index\)\) \{\s*scroll-behavior: smooth;/);
});
