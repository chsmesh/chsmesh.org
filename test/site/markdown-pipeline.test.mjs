// Guards the site's rehype plugins against inline HTML in markdown. The other
// tests hand the plugins a hast tree built by hand; these render markdown
// through Astro's real pipeline, where HTML an author types arrives as `raw`
// nodes unless something has parsed it first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import { siteRehypePlugins } from '../../src/utils/rehypePlugins.mjs';

const TERMS = [
  { slug: 'node', term: 'Node', definition: 'One radio.', aliases: [] },
  { slug: 'client', term: 'Client', definition: 'The default role.', aliases: [] },
  { slug: 'router', term: 'Router', definition: 'A relay role.', aliases: [] },
  { slug: 'mesh-network', term: 'Mesh network', definition: 'No central tower.', aliases: ['mesh'] },
];

const GUIDE = pathToFileURL('/repo/src/content/guides/example.md');

/** Render markdown the way the site does: Astro's pipeline plus the site's rehype plugins. */
async function render(markdown, { fileURL = GUIDE, terms = TERMS } = {}) {
  const processor = await createMarkdownProcessor({
    rehypePlugins: siteRehypePlugins({ glossaryTerms: terms }),
  });
  return (await processor.render(markdown, { fileURL })).code;
}

const NODE_LINK = '<a href="/glossary/#node" class="glossary-term" aria-describedby="glossary-tip-example-node">';
const NODE_TIP = '<span id="glossary-tip-example-node" class="glossary-tip" role="tooltip">One radio.</span>';

test('should leave an HTML link written in markdown whole', async () => {
  const html = await render('See <a href="/guides/initial-setup/">the node setup</a> page.');

  assert.equal(html, '<p>See <a href="/guides/initial-setup/">the node setup</a> page.</p>');
});

test('should canonicalize the href of an HTML link written in markdown', async () => {
  const html = await render('See <a href="/guides/initial-setup">the setup</a> page.');

  assert.equal(html, '<p>See <a href="/guides/initial-setup/">the setup</a> page.</p>');
});

test('should still link a term that follows an HTML link', async () => {
  const html = await render('See <a href="/guides/initial-setup">the node setup</a>, then name your node.');

  assert.equal(
    html,
    `<p>See <a href="/guides/initial-setup/">the node setup</a>, then name your ${NODE_LINK}node</a>${NODE_TIP}.</p>`,
  );
});

for (const tag of ['kbd', 'code', 'samp']) {
  test(`should not link a term inside an HTML <${tag}>`, async () => {
    const html = await render(`Press <${tag}>Client</${tag}> to continue.`);

    assert.equal(html, `<p>Press <${tag}>Client</${tag}> to continue.</p>`);
  });
}

test('should not link a term inside an HTML block the skip list names', async () => {
  const html = await render(
    [
      '<details>',
      '<summary>About the router</summary>',
      '',
      'Body text.',
      '',
      '</details>',
      '',
      '<button type="button">Add a node</button>',
      '',
      '<h2>Every client</h2>',
    ].join('\n'),
  );

  assert.doesNotMatch(html, /glossary-term/);
  assert.match(html, /<summary>About the router<\/summary>/);
  assert.match(html, /<button type="button">Add a node<\/button>/);
});

test('should link a term in prose inside an HTML block', async () => {
  const html = await render('<details>\n<summary>More</summary>\n\nEach node relays.\n\n</details>');

  assert.match(html, new RegExp(`<p>Each ${NODE_LINK}node</a>${NODE_TIP} relays\\.</p>`));
});

test('should leave script and style written in markdown untouched', async () => {
  const html = await render('<script>const node = "router";</script>\n\n<style>.client { color: red }</style>');

  assert.doesNotMatch(html, /glossary-term/);
  assert.match(html, /<script>const node = "router";<\/script>/);
  assert.match(html, /<style>\.client \{ color: red \}<\/style>/);
});

test('should render plain markdown the same as before', async () => {
  const html = await render(
    'A [setup](/guides/initial-setup) for your node.\n\n## Node names\n\n`node` and **mesh**.\n\n```sh\nmeshtastic --info # node\n```',
  );

  assert.match(html, new RegExp(`<p>A <a href="/guides/initial-setup/">setup</a> for your ${NODE_LINK}node</a>${NODE_TIP}\\.</p>`));
  assert.match(html, /<h2 id="node-names">Node names<\/h2>/);
  assert.match(html, /<code>node<\/code> and <strong><a href="\/glossary\/#mesh-network"/);
  // The highlighted code block is left to Shiki.
  assert.match(html, /<pre class="astro-code/);
  assert.equal(html.match(/class="glossary-term"/g)?.length, 2);
});

test('should leave inline HTML alone outside guides apart from canonical links', async () => {
  const html = await render('Bring a node. <a href="/guides/initial-setup">Setup</a>.', {
    fileURL: pathToFileURL('/repo/src/content/meetups/example.md'),
  });

  assert.equal(html, '<p>Bring a node. <a href="/guides/initial-setup/">Setup</a>.</p>');
});
