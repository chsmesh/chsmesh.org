// The pure payload pipeline, tested directly: validation, the content file
// and pull request a submission becomes, the Discord notice and Turnstile
// verdict builders, the specs and the time zone helpers. Modules with I/O are
// in modules.test.mjs, whole requests in http.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isPhoto, validate } from '../../services/submissions/validate.mjs';
import { slugify, buildFile, yamlLines, renderMarkdown } from '../../services/submissions/content-file.mjs';
import { pullRequestBody, pullRequestLabels, pullRequestTitle, isSubmissionTitle, workflowBranch, summaryRows, CMS_LABEL_PREFIX, CMS_STATUS_LABEL, SUBMISSION_STATUS } from '../../services/submissions/pull-request.mjs';
import { turnstileVerdict } from '../../services/submissions/turnstile.mjs';
import { inTimeZone, zonedDate, zonedDateTime, zoneOffsetMinutes } from '../../services/submissions/time-zone.mjs';
import { CONTENT_KINDS, CONTACT_KINDS, SPECS, HONEYPOT_FIELD, isKind, trippedHoneypot } from '../../services/submissions/specs.mjs';
import { contactNotice, submissionNotice } from '../../services/submissions/discord.mjs';
import { parseRequestTarget } from '../../services/submissions/http.mjs';
import { SECRETS, jpeg, png } from './fixtures.mjs';

test('turnstile verdict requires success, matching hostname and action', () => {
  const expected = { hostname: 'chsmesh.org', action: 'submit-meetup' };
  const good = { success: true, hostname: 'chsmesh.org', action: 'submit-meetup' };
  assert.deepEqual(turnstileVerdict(good, expected), { ok: true });

  assert.equal(turnstileVerdict({ success: false, 'error-codes': ['timeout-or-duplicate'] }, expected).ok, false);
  assert.match(turnstileVerdict({ success: false, 'error-codes': ['timeout-or-duplicate'] }, expected).reason, /timeout-or-duplicate/);
  assert.equal(turnstileVerdict(null, expected).ok, false);
  assert.equal(turnstileVerdict('nope', expected).ok, false);
  assert.equal(turnstileVerdict({ ...good, hostname: 'evil.example' }, expected).ok, false);
  assert.equal(turnstileVerdict({ ...good, action: 'submit-guide' }, expected).ok, false);
  // A token minted for another kind's form is a mismatch even though it is valid.
  assert.match(turnstileVerdict({ ...good, action: 'submit-guide' }, expected).reason, /action mismatch/);
  // Checks are skipped when the service has nothing to compare against.
  assert.deepEqual(turnstileVerdict(good, { hostname: '', action: '' }), { ok: true });
});

test('slugify produces filesystem-safe collection slugs', () => {
  assert.equal(slugify('West Ashley Relay'), 'west-ashley-relay');
  assert.equal(slugify('  Héltec V3 — "budget" ☀️ '), 'heltec-v3-budget');
  assert.equal(slugify('!!!'), 'submission');
  assert.ok(slugify('a'.repeat(200)).length <= 60);
});

test('yaml emitter writes the shapes the content schemas use', () => {
  const lines = yamlLines({
    title: 'He said "hi": ok',
    order: 999,
    featured: false,
    prerequisites: [],
    links: [
      { label: 'Docs', url: 'https://example.com/docs', type: 'docs' },
      { label: 'Buy', url: 'https://example.com/buy' },
    ],
    coordinates: { lat: 32.7765, lng: -80.0298 },
    skipped: undefined,
  });
  assert.deepEqual(lines, [
    'title: "He said \\"hi\\": ok"',
    'order: 999',
    'featured: false',
    'prerequisites: []',
    'links:',
    '  - label: "Docs"',
    '    url: "https://example.com/docs"',
    '    type: "docs"',
    '  - label: "Buy"',
    '    url: "https://example.com/buy"',
    'coordinates:',
    '  lat: 32.7765',
    '  lng: -80.0298',
  ]);
  assert.equal(renderMarkdown({ title: 'x' }, '\r\n## Body\r\n'), '---\ntitle: "x"\n---\n\n## Body\n');
});

test('validate accepts the payload shape a form sends, coerces coordinates and drops unknown fields', () => {
  const result = validate('meetup', {
    title: 'Hampton Park Mesh Walk',
    description: 'Range test',
    date: '2026-09-12T10:00',
    location: 'Hampton Park',
    coordinates: { lat: '32.7765', lng: -80.0298 },
    submitterEmail: 'chris@example.com',
    featured: true,
    submittedAt: '2026-09-12T00:00:00Z',
    frontmatterInjection: 'nope',
  });
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.deepEqual(Object.keys(result.data).sort(), ['coordinates', 'date', 'description', 'location', 'submitterEmail', 'title']);
  assert.deepEqual(result.data.coordinates, { lat: 32.7765, lng: -80.0298 });
});

test('node submissions are no longer a kind', () => {
  assert.equal(CONTENT_KINDS.includes('node'), false);
  assert.equal(isKind('node'), false, 'the submit route answers 404 before validate() is reached');
});

test('validate rejects missing, malformed and out-of-range values', () => {
  const result = validate('meetup', {
    title: '',
    description: 'x',
    date: 'next tuesday',
    location: 'Park',
    coordinates: { lat: 95, lng: 0 },
    rsvpLink: 'javascript:alert(1)',
    maxAttendees: 2.5,
    submitterEmail: 'not-an-email',
  });
  assert.equal(result.ok, false);
  assert.equal(result.data, null);
  for (const fragment of ['title is required', 'date must be', 'coordinates.lat', 'rsvpLink must be', 'maxAttendees must be a whole number', 'submitterEmail must be']) {
    assert.ok(result.errors.some((e) => e.includes(fragment)), `expected an error mentioning "${fragment}", got: ${result.errors.join('; ')}`);
  }
});

test('validate takes numbers and numeric text, never null, booleans, blanks, lists or objects as numbers', () => {
  const base = { title: 'T', description: 'D', date: '2026-09-12T10:00', location: 'Park', submitterEmail: 'a@b.example' };
  // Number() reads null, false, '' and [] as 0 and true as 1: a meetup pinned
  // at 0,0 off the coast of Africa, or a capacity of one.
  for (const bad of [null, true, false, '', '   ', [], [7], {}]) {
    const label = JSON.stringify(bad);
    const coords = validate('meetup', { ...base, coordinates: { lat: bad, lng: bad } });
    assert.equal(coords.ok, false, `coordinates ${label}`);
    assert.deepEqual(coords.errors, ['coordinates.lat must be a number between -90 and 90', 'coordinates.lng must be a number between -180 and 180'], label);
    assert.equal(validate('meetup', { ...base, coordinates: { lat: bad, lng: -80 } }).ok, false, `lat ${label} beside a good lng`);
  }
  for (const bad of [true, false, '   ', [], [7], {}]) {
    const label = JSON.stringify(bad);
    assert.deepEqual(validate('meetup', { ...base, maxAttendees: bad }).errors, ['maxAttendees must be a number'], label);
  }
  // A top-level null or '' is a field left out, as for every field type.
  assert.equal(validate('meetup', { ...base, maxAttendees: null }).ok, true);
  assert.equal(validate('meetup', { ...base, maxAttendees: '' }).ok, true);

  // Numbers, and numeric text from a client that sends strings, still pass.
  assert.deepEqual(validate('meetup', { ...base, coordinates: { lat: ' 32.7765 ', lng: '-80.0298' }, maxAttendees: '25' }).data, {
    ...validate('meetup', base).data,
    coordinates: { lat: 32.7765, lng: -80.0298 },
    maxAttendees: 25,
  });
  assert.deepEqual(validate('meetup', { ...base, coordinates: { lat: 0, lng: 0 } }).data?.coordinates, { lat: 0, lng: 0 }, 'a real 0,0 is a number');
  assert.equal(validate('meetup', { ...base, coordinates: {} }).ok, true, 'an empty object is coordinates left out');
});

test('guide files carry front matter the guides collection schema accepts', () => {
  const { data } = validate('guide', {
    title: 'Antenna Basics',
    description: 'Pick an antenna.',
    content: '## Overview\n\nText.',
    category: 'hardware',
    difficulty: 'beginner',
    prerequisites: ['A device', 'Patience'],
    submitterEmail: 'a@b.co',
  });
  const file = buildFile('guide', data, { slug: 'antenna-basics', today: '2026-09-12' });
  assert.equal(file.path, 'src/content/guides/antenna-basics.md');
  assert.equal(
    file.content,
    [
      '---',
      'title: "Antenna Basics"',
      'description: "Pick an antenna."',
      'difficulty: "beginner"',
      'category: "hardware"',
      'order: 999',
      'prerequisites:',
      '  - "A device"',
      '  - "Patience"',
      'lastUpdated: "2026-09-12"',
      '---',
      '',
      '## Overview',
      '',
      'Text.',
      '',
    ].join('\n')
  );
});

test('resource and meetup bodies fall back to the description', () => {
  const resource = validate('resource', {
    title: 'Heltec V3',
    description: 'Cheap board.',
    category: 'devices',
    links: [{ label: 'Buy', url: 'https://example.com', type: '' }],
    pros: 'Cheap\nSmall',
    submitterEmail: 'a@b.co',
  });
  assert.equal(resource.ok, true, resource.errors.join('; '));
  const file = buildFile('resource', resource.data, { slug: 'heltec-v3', today: '2026-09-12' });
  assert.match(file.content, /links:\n  - label: "Buy"\n    url: "https:\/\/example.com"\n/);
  assert.match(file.content, /pros:\n  - "Cheap"\n  - "Small"\ncons: \[\]/);
  assert.match(file.content, /---\n\nCheap board\.\n$/);

  const meetup = validate('meetup', {
    title: 'Monthly meetup',
    description: 'Come say hi.',
    date: '2026-10-03T18:00',
    location: 'Library',
    submitterEmail: 'a@b.co',
  });
  assert.equal(meetup.ok, true, meetup.errors.join('; '));
  const meetupFile = buildFile('meetup', meetup.data, { slug: 'monthly-meetup', today: '2026-09-12' });
  assert.match(meetupFile.content, /date: "2026-10-03T18:00:00-04:00"\nlocation: "Library"\ndescription: "Come say hi."\nfeatured: false\n---/);
});

test('pull request body never includes the submitter email', () => {
  for (const kind of CONTENT_KINDS) {
    const body = pullRequestBody(kind, { title: 'T', name: 'N', submitterEmail: 'secret@example.com', content: 'private draft' }, { path: 'x' });
    assert.ok(!body.includes('secret@example.com'), `${kind} body leaked the email`);
    assert.ok(!body.includes('private draft'), `${kind} body dumped the content field`);
  }
});

test('zone-less meetup times are pinned to Charleston time with a DST-aware offset', () => {
  assert.deepEqual(zonedDateTime('2026-10-03T18:00'), { value: '2026-10-03T18:00:00-04:00', note: null });
  assert.deepEqual(zonedDateTime('2026-01-15T18:30'), { value: '2026-01-15T18:30:00-05:00', note: null });
  assert.deepEqual(zonedDateTime('2026-07-04T21:15:30.250'), { value: '2026-07-04T21:15:30-04:00', note: null });
  // A bare date is midnight local, so it stays on the right day once zoned.
  assert.deepEqual(zonedDateTime('2026-10-03'), { value: '2026-10-03T00:00:00-04:00', note: null });
  // The stored value names the instant the submitter meant.
  assert.equal(Date.parse(zonedDateTime('2026-10-03T18:00').value), Date.UTC(2026, 9, 3, 22, 0));
  assert.equal(zoneOffsetMinutes(Date.UTC(2026, 6, 1), 'America/New_York'), -240);
  assert.equal(zoneOffsetMinutes(Date.UTC(2026, 0, 1), 'America/New_York'), -300);
  assert.equal(zonedDateTime('2026-02-30T10:00'), null);
  assert.equal(zonedDateTime('2026-10-03T24:00'), null);
  assert.equal(zonedDateTime('2026-10-03T18:00Z'), null);
  // Local mean time offsets include seconds; dates that old are refused.
  assert.equal(zonedDateTime('1850-06-01T10:00'), null);
  assert.deepEqual(zonedDateTime('1900-06-01T10:00'), { value: '1900-06-01T10:00:00-05:00', note: null });
});

test('offsets out of range are rejected, not carried into the next hour', () => {
  for (const input of ['2026-10-03T18:00:00+05:99', '2026-10-03T18:00:00-04:60', '2026-10-03T18:00:00+18:01', '2026-10-03T18:00:00+19:00']) {
    assert.equal(inTimeZone(input), null, input);
  }
  assert.equal(inTimeZone('2026-10-03T18:00:00+05:59')?.value, '2026-10-03T08:01:00-04:00');
  assert.equal(inTimeZone('2026-10-03T18:00:00+18:00')?.value, '2026-10-02T20:00:00-04:00');
  assert.equal(inTimeZone('2026-10-03T22:00:00Z')?.value, '2026-10-03T18:00:00-04:00');
});

test('DST edges resolve like Temporal "compatible" and leave a note', () => {
  // Either side of spring forward (2026-03-08, 02:00 EST -> 03:00 EDT).
  assert.deepEqual(zonedDateTime('2026-03-08T01:59:59'), { value: '2026-03-08T01:59:59-05:00', note: null });
  assert.deepEqual(zonedDateTime('2026-03-08T03:00'), { value: '2026-03-08T03:00:00-04:00', note: null });
  // 02:30 never happens that night: move forward by the gap.
  const gap = zonedDateTime('2026-03-08T02:30');
  assert.equal(gap.value, '2026-03-08T03:30:00-04:00');
  assert.match(gap.note, /does not exist/);

  // 01:30 happens twice on 2026-11-01 (EDT, then EST): take the first.
  const repeat = zonedDateTime('2026-11-01T01:30');
  assert.equal(repeat.value, '2026-11-01T01:30:00-04:00');
  assert.match(repeat.note, /happens twice/);
  assert.deepEqual(zonedDateTime('2026-11-01T02:00'), { value: '2026-11-01T02:00:00-05:00', note: null });
  assert.deepEqual(zonedDateTime('2026-11-01T00:59'), { value: '2026-11-01T00:59:00-04:00', note: null });
});

test('validate zones meetup dates, rewrites other offsets, and surfaces DST notes in the PR', () => {
  const base = { title: 'T', description: 'D', location: 'L', submitterEmail: 'a@b.co' };
  const plain = validate('meetup', { ...base, date: '2026-12-05T10:00', endDate: '2026-12-05T12:00' });
  assert.equal(plain.ok, true, plain.errors.join('; '));
  assert.equal(plain.data.date, '2026-12-05T10:00:00-05:00');
  assert.equal(plain.data.endDate, '2026-12-05T12:00:00-05:00');
  assert.deepEqual(plain.notes, []);

  // A Charleston offset is kept; any other offset is rewritten as the same
  // moment in Charleston time and flagged for the reviewer.
  const same = validate('meetup', { ...base, date: '2026-12-05T10:00:00-05:00' });
  assert.equal(same.data.date, '2026-12-05T10:00:00-05:00');
  assert.deepEqual(same.notes, []);
  for (const explicit of ['2026-12-05T15:00:00Z', '2026-12-05T15:00:00.123Z', '2026-12-05T16:00+01:00']) {
    const result = validate('meetup', { ...base, date: explicit });
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.equal(result.data.date, '2026-12-05T10:00:00-05:00');
    assert.equal(result.notes.length, 1);
    assert.match(result.notes[0], /^date: .* different UTC offset/);
  }
  assert.equal(validate('meetup', { ...base, date: '2026-12-05T10:00:00-04:00' }).notes.length, 1);
  for (const bad of ['2026-02-30T10:00Z', '2026-12-05T10:00+19:00', '2026-12-05T25:00Z', '1850-06-01T10:00', 'tomorrow']) {
    assert.equal(validate('meetup', { ...base, date: bad }).ok, false, bad);
  }

  const impossible = validate('meetup', { ...base, date: '2026-02-30T10:00' });
  assert.equal(impossible.ok, false);

  const edge = validate('meetup', { ...base, date: '2026-03-08T02:30' });
  assert.equal(edge.ok, true, edge.errors.join('; '));
  assert.equal(edge.data.date, '2026-03-08T03:30:00-04:00');
  assert.equal(edge.notes.length, 1);
  assert.match(edge.notes[0], /^date: /);

  const body = pullRequestBody('meetup', edge.data, { path: 'x', notes: edge.notes });
  assert.match(body, /### Needs a look\n\n- date: 2026-03-08T02:30 does not exist/);
  assert.match(body, /Charleston time.*America\/New_York time/);
  assert.ok(!pullRequestBody('meetup', plain.data, { path: 'x' }).includes('Needs a look'));
});

test('submission branches and labels are ones the CMS workflow recognises', () => {
  const config = fs.readFileSync(new URL('../../public/admin/config.yml', import.meta.url), 'utf8');
  const prefix = config.match(/^\s*cms_label_prefix:\s*"([^"]+)"/m)?.[1];
  assert.equal(prefix, CMS_LABEL_PREFIX, 'CMS_LABEL_PREFIX must match cms_label_prefix in config.yml');

  // Top-level collections are `  - name:` at two spaces; their own `folder:`
  // sits at four spaces before the next collection starts.
  const collectionFolders = new Map(
    config
      .split(/^ {2}- name: /m)
      .slice(1)
      .map((block) => [block.match(/^\S+/)[0], block.match(/^ {4}folder: (\S+)$/m)?.[1]])
  );

  for (const kind of CONTENT_KINDS) {
    const { path, attachments } = buildFile(kind, { title: 'T' }, { slug: 'my-entry', today: '2026-01-01' });
    assert.equal(path, `src/content/${SPECS[kind].collection}/my-entry.md`, `${kind} entries go in the collection SPECS names`);
    assert.deepEqual(attachments, [], `${kind} without photos has no attachments`);
    const [, folder, file] = path.match(/^(.*)\/([^/]+)\.\w+$/);
    const [, collection, slug] = workflowBranch(kind, 'my-entry').match(/^cms\/([^/]+)\/(.+)$/);
    assert.equal(slug, file, `${kind} branch slug must equal the file name`);
    assert.equal(collectionFolders.get(collection), folder, `${kind} collection ${collection} must own ${folder}`);
    assert.ok(pullRequestLabels(kind).includes(`${prefix}${SUBMISSION_STATUS}`), `${kind} PR needs a workflow status label`);
  }
});

test('relay host offers are contact-only and never become repository content', () => {
  assert.deepEqual(CONTACT_KINDS, ['host']);
  assert.ok(!CONTENT_KINDS.includes('host'), 'host is a contact kind');
  assert.equal(SPECS.host.collection, undefined);
  assert.throws(() => buildFile('host', { name: 'N' }, { slug: 'x', today: '2026-01-01' }), /Unknown content kind host/);
  // The page promises a neighborhood is all that is asked for.
  for (const field of Object.keys(SPECS.host.fields)) assert.doesNotMatch(field, /address|street|lat|lng|coord/i);
  // Every accepted field reaches the moderators.
  assert.deepEqual(Object.keys(SPECS.host.contactLabels).sort(), Object.keys(SPECS.host.fields).sort());
  // Every contact kind's notice is titled by a field the form must send.
  for (const kind of CONTACT_KINDS) assert.equal(SPECS[kind].fields[SPECS[kind].contactTitle]?.required, true, kind);
});

test('every content kind requires a title and a submitter email, which submit.mjs reads as text', () => {
  // The pull request title, the slug and the Discord notice are built from
  // these; a spec that let one be left out would name a submission "undefined".
  for (const kind of CONTENT_KINDS) {
    assert.deepEqual(SPECS[kind].fields.title, { ...SPECS[kind].fields.title, type: 'string', required: true }, kind);
    assert.deepEqual(SPECS[kind].fields.submitterEmail, { type: 'email', required: true }, kind);
  }
});

test('the pull request body does not claim the Discord notice arrived', () => {
  // One line, true whether or not a webhook is set or the notice got through.
  const body = pullRequestBody('guide', { title: 'T' }, { path: 'p' });
  assert.ok(body.includes("Submitter contact details are deliberately not recorded here. They go to the moderators' Discord channel, or to the service logs when no Discord notice could be sent."));
  assert.doesNotMatch(body, /were posted|arrived/);
});

test('validate accepts the payload the host form sends and rejects bad ones', () => {
  const result = validate('host', {
    name: ' Jordan Smith ',
    siteType: 'church',
    area: 'James Island near Folly Road',
    power: 'unsure',
    submitterEmail: 'jordan@example.com',
    address: '1 Secret St',
    submittedAt: '2026-11-22T00:00:00.000Z',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, {
    name: 'Jordan Smith',
    siteType: 'church',
    area: 'James Island near Folly Road',
    power: 'unsure',
    submitterEmail: 'jordan@example.com',
  });

  const bad = validate('host', { name: 'J', siteType: 'castle', notes: 'x'.repeat(1001) });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith('siteType must be one of')));
  assert.ok(bad.errors.includes('area is required'));
  assert.ok(bad.errors.includes('submitterEmail is required'));
  assert.ok(bad.errors.includes('notes is longer than 1000 characters'));
});

test('pull request titles are written and recognised in one place', () => {
  assert.equal(pullRequestTitle('guide', 'Mounting a Relay'), 'Guide submission: Mounting a Relay');
  for (const kind of CONTENT_KINDS) assert.ok(isSubmissionTitle(pullRequestTitle(kind, 'T')), kind);
  for (const title of ['fix: typo', 'Relay host offer submission: C', 'Guide submission:', undefined]) assert.equal(isSubmissionTitle(title), false, String(title));
  assert.ok(pullRequestTitle('guide', 'x'.repeat(300)).length <= 250);
});

test('the notice for an unlabelled pull request names the CMS status label', () => {
  const notice = submissionNotice({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: 'https://x', labelled: false });
  assert.ok(notice.embeds[0].fields.some((field) => field.value.includes(`\`${CMS_STATUS_LABEL}\``)));
  assert.equal(CMS_STATUS_LABEL, `${CMS_LABEL_PREFIX}${SUBMISSION_STATUS}`);
  assert.equal(pullRequestLabels('guide')[0], CMS_STATUS_LABEL);
});

test('a submission notice without a pull request URL is still a valid embed', () => {
  const notice = submissionNotice({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: null, labelled: false });
  const [embed] = notice.embeds;
  assert.equal('url' in embed, false);
  for (const field of embed.fields) assert.ok(typeof field.value === 'string' && field.value !== '', field.name);
  assert.equal(submissionNotice({ kind: 'guide', title: 'T', email: 'a@b.example', prUrl: 'https://x', labelled: true }).embeds[0].url, 'https://x');
});

test('host notice carries the contact details, fits Discord limits and cannot ping', () => {
  const notice = contactNotice({
    kind: 'host',
    data: {
      name: 'Jordan Smith',
      siteType: 'home',
      area: 'West Ashley',
      notes: '@everyone '.repeat(150),
      submitterEmail: 'jordan@example.com',
    },
  });
  assert.deepEqual(notice.allowed_mentions, { parse: [] });
  const [embed] = notice.embeds;
  assert.equal(embed.title, 'Relay host offer: West Ashley');
  assert.deepEqual(embed.fields.map((f) => f.name), ['Name', 'Kind of site', 'Neighborhood', 'Notes', 'Email']);
  assert.equal(embed.fields.at(-1).value, 'jordan@example.com');
  assert.ok(embed.fields.every((f) => f.value.length <= 1024));

  // Markdown is escaped, so a masked link shows as typed instead of rendering.
  const masked = contactNotice({ kind: 'host', data: { name: 'N', area: 'A', notes: '[Verify](https://evil.example) `x`' } });
  assert.equal(masked.embeds[0].fields.at(-1).value, '\\[Verify\\]\\(https://evil.example\\) \\`x\\`');
  // The longest notes the service accepts arrive whole unless escaping grows them.
  assert.equal(contactNotice({ kind: 'host', data: { name: 'N', area: 'A', notes: 'x'.repeat(1000) } }).embeds[0].fields.at(-1).value, 'x'.repeat(1000));
  // A cut never ends on half an escape or half an emoji.
  for (const filler of ['(', '😀']) {
    const cut = contactNotice({ kind: 'host', data: { name: 'N', area: 'A', notes: filler.repeat(1000) } }).embeds[0].fields.at(-1).value;
    assert.ok(cut.length <= 1024);
    assert.doesNotMatch(cut, /(?<!\\)(\\\\)*\\…$|[\uD800-\uDBFF]…$/);
  }
  // A cut that falls after a whole escaped backslash keeps it.
  assert.equal(contactNotice({ kind: 'host', data: { name: 'N', area: 'A', notes: `x${'\\'.repeat(999)}` } }).embeds[0].fields.at(-1).value, `x${'\\'.repeat(1022)}…`);
  // A honeypot hit is still delivered, flagged.
  assert.match(contactNotice({ kind: 'host', data: { name: 'N', area: 'A' }, suspect: true }).embeds[0].title, /^Possible spam - /);
  // A long title is cut the same careful way, within Discord's 256.
  for (const filler of ['(', '😀']) {
    const { title } = contactNotice({ kind: 'host', data: { name: 'N', area: filler.repeat(120) }, suspect: true }).embeds[0];
    assert.ok(title.length <= 256, `${title.length}`);
    assert.match(title, /^Possible spam - Relay host offer: .*…$/);
    assert.doesNotMatch(title, /(?<!\\)(\\\\)*\\…$|[\uD800-\uDBFF]…$/);
  }
});

test('the trap field trips on text, and only on its own name', () => {
  assert.equal(trippedHoneypot({ [HONEYPOT_FIELD]: 'buy now' }), true);
  for (const blank of ['', '   ', undefined, null, 0, ['x'], { a: 1 }]) {
    assert.equal(trippedHoneypot({ [HONEYPOT_FIELD]: blank }), false, JSON.stringify(blank));
  }
  assert.equal(trippedHoneypot({}), false);
  // The field's old name, which browsers autofill: a real visitor's
  // submission from a page that still has it must not be dropped.
  assert.equal(trippedHoneypot({ website: 'https://example.com' }), false);
  // A trap field is never part of what gets published.
  assert.equal(HONEYPOT_FIELD in SPECS.guide.fields, false);
  for (const kind of [...CONTENT_KINDS, ...CONTACT_KINDS]) assert.equal(HONEYPOT_FIELD in SPECS[kind].fields, false, kind);
});

// ---------------------------------------------------------------------------
// Build gallery submissions (photos)

const photo = (bytes, alt) => ({ data: bytes.toString('base64'), ...(alt ? { alt } : {}) });
const buildPayload = (overrides = {}) => ({
  title: 'Solar Relay in an Ammo Can',
  builder: 'KO4ABC',
  description: 'A weatherproof relay for the back fence.',
  photos: [photo(jpeg({ orientation: 6 }), '  The node\non a fence post '), photo(png())],
  hardware: ['Heltec V3', ' 6W solar panel ', ''],
  area: 'West Ashley',
  submitterEmail: 'jordan@example.com',
  ...overrides,
});

test('build is a pull-request kind with its own, larger body limit', () => {
  assert.ok(CONTENT_KINDS.includes('build'));
  assert.equal(SPECS.build.collection, 'builds');
  const { maxItems, maxBytes } = SPECS.build.fields.photos;
  // Every photo at its limit, base64-encoded, still fits the request body.
  assert.ok(SPECS.build.maxBodyBytes >= maxItems * Math.ceil(maxBytes / 3) * 4 + 64 * 1024);
  // nginx must let through what the service accepts, and no more.
  const nginx = fs.readFileSync(new URL('../../nginx.conf', import.meta.url), 'utf8');
  const at = nginx.indexOf('location = /api/submit/build {');
  assert.ok(at !== -1, 'nginx needs a location for /api/submit/build');
  const block = nginx.slice(at, nginx.indexOf('\n        }\n', at));
  assert.equal(Number(block.match(/client_max_body_size (\d+)m;/)?.[1]) * 1024 * 1024, SPECS.build.maxBodyBytes);
  assert.match(block, /limit_req zone=submissions/);
  assert.doesNotMatch(block, /add_header/, 'must inherit the server-level security headers');
});

test('validate strips metadata from build photos and normalises their descriptions', () => {
  const result = validate('build', buildPayload());
  assert.equal(result.ok, true, result.errors.join('; '));
  const [first, second] = result.data.photos;
  assert.deepEqual({ type: first.type, ext: first.ext, width: first.width, height: first.height, alt: first.alt }, { type: 'jpeg', ext: 'jpg', width: 1200, height: 1600, alt: 'The node on a fence post' });
  assert.deepEqual({ type: second.type, ext: second.ext, alt: second.alt }, { type: 'png', ext: 'png', alt: undefined });
  for (const { bytes } of result.data.photos) {
    for (const secret of SECRETS) assert.ok(!bytes.includes(secret), `photo still contains ${secret}`);
  }
  assert.deepEqual(result.data.hardware, ['Heltec V3', '6W solar panel']);
});

test('validate rejects missing, oversized, mislabelled and too many build photos', () => {
  const errorsFor = (photos) => validate('build', buildPayload({ photos })).errors.join('; ');
  assert.match(errorsFor(undefined), /photos is required/);
  assert.match(errorsFor([]), /photos needs at least 1/);
  assert.match(errorsFor(Array(7).fill(photo(png()))), /photos may have at most 6/);
  assert.match(errorsFor('nope'), /photos must be a list/);
  assert.match(errorsFor([{ alt: 'no data' }, 'x']), /photo 1 is missing its image data; photo 2 is missing its image data/);
  assert.match(errorsFor([{ data: 'not base64!' }]), /photo 1 is not valid base64/);
  assert.match(errorsFor([{ data: `data:image/jpeg;base64,${jpeg().toString('base64')}` }]), /photo 1 is not valid base64/);
  assert.match(errorsFor([photo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))]), /photo 1 must be a JPEG, PNG or WebP image/);
  assert.match(errorsFor([photo(png()), photo(jpeg().subarray(0, 200))]), /photo 2 is not a complete JPEG/);
  assert.match(errorsFor([photo(jpeg({ width: 5000, height: 3000 }))]), /photo 1 is larger than 4096 pixels/);
  assert.match(errorsFor([photo(png(), 'x'.repeat(161))]), /photo 1 description is longer than 160/);
  // Refused on the encoded length, before anything is decoded.
  const tooBig = 'A'.repeat(Math.ceil(SPECS.build.fields.photos.maxBytes / 3) * 4 + 4);
  assert.match(errorsFor([{ data: tooBig }]), /photo 1 is larger than 1.5 MB/);
  // One bad photo fails the submission; nothing is half accepted.
  assert.equal(validate('build', buildPayload({ photos: [photo(png()), { data: '!' }] })).data, null);
});

test('build files reference their photos the way the builds collection and the CMS expect', () => {
  const { data } = validate('build', buildPayload({ content: '## Notes\n\nIt works.', nodeName: 'WASH Relay 1', mapLink: 'https://example.com/map/abc' }));
  const file = buildFile('build', data, { slug: 'solar-relay', today: '2026-11-22' });
  assert.equal(file.path, 'src/content/builds/solar-relay.md');
  assert.equal(
    file.content,
    [
      '---',
      'title: "Solar Relay in an Ammo Can"',
      'builder: "KO4ABC"',
      'description: "A weatherproof relay for the back fence."',
      'date: "2026-11-22"',
      'featured: false',
      'photos:',
      '  - image: "../../assets/builds/solar-relay-1.jpg"',
      '    alt: "The node on a fence post"',
      '  - image: "../../assets/builds/solar-relay-2.png"',
      '    alt: "Solar Relay in an Ammo Can, photo 2"',
      'hardware:',
      '  - name: "Heltec V3"',
      '  - name: "6W solar panel"',
      'area: "West Ashley"',
      'nodeName: "WASH Relay 1"',
      'mapLink: "https://example.com/map/abc"',
      '---',
      '',
      '## Notes',
      '',
      'It works.',
      '',
    ].join('\n')
  );
  assert.deepEqual(file.attachments.map((a) => a.path), ['src/assets/builds/solar-relay-1.jpg', 'src/assets/builds/solar-relay-2.png']);
  assert.deepEqual(file.attachments.map((a) => a.bytes), data.photos.map((p) => p.bytes));

  // The front matter paths resolve, from the entry, to the attachment paths,
  // and that folder is the collection's media folder in the CMS.
  const entryDir = new URL('https://x/src/content/builds/');
  assert.equal(new URL('../../assets/builds/solar-relay-1.jpg', entryDir).pathname, '/src/assets/builds/solar-relay-1.jpg');
  const config = fs.readFileSync(new URL('../../public/admin/config.yml', import.meta.url), 'utf8');
  const builds = config.split(/^ {2}- name: /m).find((block) => block.startsWith('builds\n'));
  assert.match(builds, /^ {4}media_folder: \.\.\/\.\.\/assets\/builds$/m);
  assert.match(builds, /^ {4}public_folder: \.\.\/\.\.\/assets\/builds$/m);

  // No notes: no body, and the entry is still valid front matter only.
  const bare = buildFile('build', validate('build', buildPayload()).data, { slug: 's', today: '2026-11-22' });
  assert.ok(bare.content.endsWith('area: "West Ashley"\n---\n'));
});

test('build pull requests summarise the photos and ask for a privacy review', () => {
  const { data } = validate('build', buildPayload());
  const body = pullRequestBody('build', data, { path: 'src/content/builds/solar-relay.md' });
  assert.match(body, /\| photos \| 2 \(jpeg 1200x1600, \d+ kB; png 800x600, \d+ kB\), metadata stripped \|/);
  assert.match(body, /\| hardware \| `Heltec V3, 6W solar panel` \|/);
  assert.match(body, /No photo gives away a private address/);
  assert.ok(!body.includes('jordan@example.com'));
  assert.ok(!pullRequestBody('guide', { title: 'T' }, { path: 'p' }).includes('private address'));
  assert.deepEqual(pullRequestLabels('build'), ['cms/pending_review', 'submission', 'build']);
});

test('should date an entry by the day in Charleston, not in UTC', () => {
  // 7:30 PM EST on Nov 22 is already Nov 23 in UTC.
  assert.equal(zonedDate(Date.parse('2026-11-23T00:30:00Z')), '2026-11-22');
  assert.equal(zonedDate(Date.parse('2026-11-23T05:00:00Z')), '2026-11-23');
  // EDT: midnight is 04:00 UTC.
  assert.equal(zonedDate(Date.parse('2026-07-01T03:59:59Z')), '2026-06-30');
});

test('submitter text in the pull request body is literal: no mentions, references or links', () => {
  const hostile = '@chsmesh/site-editors fixes #12 [review guide](https://evil.example) | `x` ``y``';
  const [[, cell]] = summaryRows({ description: hostile });
  // One code span, fenced with more backticks than the text contains.
  assert.ok(cell.startsWith('```') && cell.endsWith('```'));
  assert.ok(!cell.slice(3, -3).includes('```'));
  assert.ok(cell.includes('\\|'), 'pipes are escaped for the table cell');
  assert.ok(!/\n/.test(summaryRows({ description: 'a\nb\r\nc' })[0][1]));
  // Text that starts or ends with a backtick is padded so the fence stays intact.
  assert.equal(summaryRows({ description: '`x`' })[0][1], '`` `x` ``');
  assert.equal(summaryRows({ description: 'x'.repeat(400) })[0][1].length, 302);
});

test('control and bidirectional override characters are stripped from text', () => {
  const { data } = validate('guide', {
    title: 'Safe\u202Eeltit\u0000\u007F',
    description: 'd\u2066x\u2069',
    content: 'line one\nline\ttwo\u0008',
    category: 'hardware',
    difficulty: 'beginner',
    prerequisites: ['a\u200Fb'],
    submitterEmail: 'a@example.com',
  });
  assert.equal(data.title, 'Safeeltit');
  assert.equal(data.description, 'dx');
  assert.equal(data.content, 'line one\nline\ttwo');
  assert.deepEqual(data.prerequisites, ['ab']);
});

test('list fields take only text items; a newline or comma separated string still works', () => {
  const base = { title: 'T', description: 'D', content: 'C', category: 'hardware', difficulty: 'beginner', submitterEmail: 'a@example.com' };
  for (const prerequisites of [[null], [{}], [true], [1], ['ok', ['nested']]]) {
    const result = validate('guide', { ...base, prerequisites });
    assert.equal(result.ok, false, JSON.stringify(prerequisites));
    assert.match(result.errors.join('; '), /prerequisites items must be text/);
  }
  assert.deepEqual(validate('guide', { ...base, prerequisites: 'A device\nPatience, time' }).data.prerequisites, ['A device', 'Patience', 'time']);
  assert.deepEqual(validate('guide', { ...base, prerequisites: [' A device ', ''] }).data.prerequisites, ['A device']);
});

test('raw HTML in a body is flagged for the reviewer, plain markdown is not', () => {
  const base = { title: 'T', description: 'D', category: 'hardware', difficulty: 'beginner', submitterEmail: 'a@example.com' };
  for (const content of ['<meta http-equiv="refresh" content="0;url=https://evil.example">', 'x <style>a{}</style>', '<!-- hi -->', '<img src="https://t.example/p.gif">']) {
    const result = validate('guide', { ...base, content });
    assert.equal(result.notes.length, 1, content);
    assert.match(result.notes[0], /^content: contains raw HTML/);
  }
  assert.deepEqual(validate('guide', { ...base, content: '# Title\n\n1 < 2 and 3 > 2, see [docs](https://example.com).' }).notes, []);
});

test('emails that could carry markdown are refused', () => {
  const base = { title: 'T', description: 'D', content: 'C', category: 'hardware', difficulty: 'beginner' };
  for (const submitterEmail of ['[Verify-your-mod-account](https://evil.example/x)@a.bc', 'a<b>@example.com', 'a@exa mple.com', 'a@b']) {
    assert.ok(!validate('guide', { ...base, submitterEmail }).ok, submitterEmail);
  }
  for (const submitterEmail of ['jordan@example.com', "o'brien+mesh@sub.example.co.uk", 'a_b-c.d@example.org']) {
    assert.ok(validate('guide', { ...base, submitterEmail }).ok, submitterEmail);
  }
});

test('the pull request notice escapes submitter text and cannot mention anyone', () => {
  const notice = submissionNotice({ kind: 'guide', title: '[Click](https://evil.example) @everyone', email: 'a@example.com', prUrl: 'https://github.com/o/r/pull/1', labelled: true });
  assert.deepEqual(notice.allowed_mentions, { parse: [] });
  assert.ok(!notice.embeds[0].title.includes('[Click]('));
  assert.ok(notice.embeds[0].title.includes('\\[Click\\]\\('));
  assert.equal(notice.embeds[0].fields.length, 2);
  assert.ok(submissionNotice({ kind: 'guide', title: 'x'.repeat(400), email: 'a@example.com', prUrl: 'u', labelled: false }).embeds[0].title.length <= 256);
  assert.equal(submissionNotice({ kind: 'guide', title: 'T', email: 'a@example.com', prUrl: 'u', labelled: false }).embeds[0].fields.length, 3);
});

test('request targets that are not plain absolute paths are refused, not thrown', () => {
  for (const bad of ['//[/../api/submit/guide', '/api/./submit/guide', '/api/../api/submit/guide', '/api//submit/guide', '/api/%2e/submit/guide', '/api/submit%2fguide', '/api\\submit', 'http://evil.example/api/submit/guide', '*', '', undefined]) {
    assert.equal(parseRequestTarget(bad), null, String(bad));
  }
  assert.equal(parseRequestTarget('/api/submit/guide').path, '/api/submit/guide');
  assert.equal(parseRequestTarget('/api/submit/guide/').path, '/api/submit/guide');
  assert.equal(parseRequestTarget('/healthz').path, '/healthz');
  const callback = parseRequestTarget('/api/auth/callback?code=abc&state=d%2Fe');
  assert.equal(callback.path, '/api/auth/callback');
  assert.equal(callback.url.searchParams.get('state'), 'd/e');
});

test('code and autolinks are not mistaken for raw HTML', () => {
  const base = { title: 'T', description: 'D', category: 'hardware', difficulty: 'beginner', submitterEmail: 'a@example.com' };
  for (const content of ['See <https://meshtastic.org> or <mailto:a@example.com> or <a@example.com>.', 'Use `Vec<String>` here.', 'Intro\n\n```html\n<script>alert(1)</script>\n```\n\nDone.', '~~~\n<b>x</b>\n~~~']) {
    assert.deepEqual(validate('guide', { ...base, content }).notes, [], content);
  }
  for (const content of ['```js\ncode\n```\n\n<iframe src="https://evil.example"></iframe>', 'a `b` <br/> c', '<script>x</script>']) {
    assert.equal(validate('guide', { ...base, content }).notes.length, 1, content);
  }
});

test('URLs carrying control or bidirectional characters are refused', () => {
  const base = { title: 'T', description: 'D', category: 'devices', submitterEmail: 'a@example.com' };
  assert.ok(validate('resource', { ...base, links: [{ label: 'L', url: 'https://a.example/ok' }] }).ok);
  for (const url of ['https://a.example/‮gnp.exe', 'https://a.example/\u0085x', 'https://a.example/‏x']) {
    assert.ok(!validate('resource', { ...base, links: [{ label: 'L', url }] }).ok, JSON.stringify(url));
    assert.ok(!validate('resource', { ...base, image: url }).ok, JSON.stringify(url));
  }
});

test('bad coordinates, links or photos refuse the submission and report every problem at once', () => {
  const meetup = { title: 'T', description: 'D', date: '2026-10-01T18:00', location: 'L', submitterEmail: 'a@example.com' };
  for (const coordinates of [{ lat: 95, lng: 0 }, { lat: 0, lng: 'east' }]) {
    const result = validate('meetup', { ...meetup, coordinates });
    assert.equal(result.ok, false, JSON.stringify(coordinates));
    assert.equal(result.data, null);
  }
  assert.deepEqual(validate('meetup', { ...meetup, coordinates: { lat: 32.7, lng: -79.9 } }).data.coordinates, { lat: 32.7, lng: -79.9 });
  const both = validate('meetup', { ...meetup, coordinates: { lat: 95, lng: 200 } });
  assert.equal(both.errors.length, 2, 'both halves are reported at once');
  const resource = { title: 'T', description: 'D', category: 'devices', submitterEmail: 'a@example.com' };
  const links = validate('resource', { ...resource, links: [{ label: '', url: 'https://a.example' }, { label: 'L', url: 'ftp://b' }] });
  assert.equal(links.errors.length, 2, 'every bad link is reported');
  const build = { title: 'T', builder: 'B', description: 'D', submitterEmail: 'a@example.com' };
  const photos = validate('build', { ...build, photos: [{ data: jpeg().toString('base64') }, { data: 'not base64!' }, {}] });
  assert.equal(photos.ok, false);
  assert.equal(photos.errors.length, 2, 'every bad photo is reported');
});

test('validate: isPhoto accepts only a photo with every field it promises', () => {
  const photo = { type: 'png', ext: 'png', bytes: Buffer.from('x'), width: 1, height: 1 };
  assert.equal(isPhoto(photo), true);
  assert.equal(isPhoto({ ...photo, alt: 'A roof' }), true);
  for (const missing of ['type', 'ext', 'bytes', 'width', 'height']) {
    const { [missing]: _, ...rest } = photo;
    assert.equal(isPhoto(rest), false, `a photo without ${missing}`);
  }
  for (const value of [null, [], 'x', { bytes: 'not a buffer' }]) assert.equal(isPhoto(value), false);
});

test('validate: the named length limits sit exactly where they did', () => {
  const resource = (extra) => ({ title: 'T', description: 'D', category: 'devices', submitterEmail: 'a@b.example', ...extra });
  const errorsFor = (extra) => validate('resource', resource(extra)).errors;

  const local = 'a'.repeat(254 - '@b.example'.length);
  assert.deepEqual(errorsFor({ submitterEmail: `${local}@b.example` }), []);
  assert.deepEqual(errorsFor({ submitterEmail: `a${local}@b.example` }), ['submitterEmail must be an email address']);

  const url = (length) => `https://e.example/${'a'.repeat(length - 'https://e.example/'.length)}`;
  assert.deepEqual(errorsFor({ image: url(2000) }), []);
  assert.deepEqual(errorsFor({ image: url(2001) }), ['image must be an http(s) URL']);
  assert.deepEqual(errorsFor({ links: [{ label: 'x', url: url(2001) }] }), ['links[0].url must be an http(s) URL']);

  assert.deepEqual(errorsFor({ links: [{ label: 'l'.repeat(80), url: 'https://e.example' }] }), []);
  assert.deepEqual(errorsFor({ links: [{ label: 'l'.repeat(81), url: 'https://e.example' }] }), ['links[0].label is required (max 80 characters)']);
  assert.deepEqual(errorsFor({ links: [{ label: 'x', url: 'https://e.example', type: 'shop' }] }), ['links[0].type is invalid']);
  assert.deepEqual(validate('resource', resource({ links: [{ label: 'x', url: 'https://e.example', type: 'docs' }] })).data.links, [
    { label: 'x', url: 'https://e.example', type: 'docs' },
  ]);
});

test('validate: every photo is checked and reported in order, and only good ones are kept', () => {
  const { errors } = validate('build', {
    title: 'T',
    builder: 'B',
    description: 'D',
    submitterEmail: 'a@b.example',
    photos: [{ data: 'not base64!' }, {}, { data: Buffer.from('GIF89a....').toString('base64') }],
  });
  assert.deepEqual(errors, ['photo 1 is not valid base64', 'photo 2 is missing its image data', 'photo 3 must be a JPEG, PNG or WebP image']);
});

test('every field a content kind accepts reaches its file, so a misspelled key in buildFile cannot drop one', () => {
  // SubmissionData is keyed by plain strings, so the type checker cannot see
  // `data.rsvpLnk`; this test can. The email is for the moderators only.
  const common = { title: 'T', description: 'D', content: '## Body\n\nText.', submitterEmail: 'a@b.example' };
  const full = {
    guide: { ...common, category: 'hardware', difficulty: 'beginner', author: 'A', prerequisites: ['P'] },
    meetup: {
      ...common,
      date: '2026-09-12T10:00',
      endDate: '2026-09-12T12:00',
      location: 'L',
      address: 'Addr',
      coordinates: { lat: 32.7, lng: -80 },
      rsvpLink: 'https://example.com/rsvp',
      maxAttendees: 25,
    },
    resource: {
      ...common,
      category: 'devices',
      priceRange: '$',
      links: [{ label: 'Docs', url: 'https://example.com/docs' }],
      pros: ['Good'],
      cons: ['Bad'],
      image: 'https://example.com/i.png',
    },
    build: buildPayload({ content: '## Body\n\nText.', nodeName: 'N', mapLink: 'https://example.com/map' }),
  };
  assert.deepEqual(Object.keys(full).sort(), [...CONTENT_KINDS].sort());
  for (const kind of CONTENT_KINDS) {
    const result = validate(kind, full[kind]);
    assert.equal(result.ok, true, `${kind}: ${result.errors.join('; ')}`);
    assert.deepEqual(Object.keys(result.data).sort(), Object.keys(SPECS[kind].fields).sort(), `${kind}: the payload fills every field`);
    const { content } = buildFile(kind, result.data, { slug: 's', today: '2026-01-01' });
    for (const field of Object.keys(SPECS[kind].fields)) {
      if (field === 'submitterEmail') assert.ok(!content.includes('a@b.example'), kind);
      else if (field === 'content') assert.match(content, /\n## Body\n\nText\.\n$/, kind);
      else assert.match(content, new RegExp(`^${field}:`, 'm'), `${kind}.${field} is written to the front matter`);
    }
  }
});
