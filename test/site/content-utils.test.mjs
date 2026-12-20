// The site's TypeScript helpers that sit between the content collections and
// the pages: taxonomy labels, share cards and the meetup date re-exports.
// `astro:content` is a stand-in here (see support/astro-content.mjs), so each
// test says what the collections hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { entry, setContent } from './support/astro-content.mjs';
import * as meetupDates from '../../src/utils/meetupDates.mjs';
import { shareCardVersion } from '../../src/utils/ogImage.mjs';

const { createLabelMap, getTaxonomyData, getTaxonomyLabels } = await import('../../src/utils/taxonomy.ts');
const { guideShareCard, meetupShareCard } = await import('../../src/utils/shareCards.ts');
const meetups = await import('../../src/utils/meetups.ts');
const { getCtaClass } = await import('../../src/utils/cta.ts');

const TAXONOMY = {
  guideCategories: [
    { key: 'hardware', label: 'Hardware', description: 'Radios and antennas', icon: 'chip' },
    { key: 'network', label: 'The network' },
  ],
  guideDifficulties: [{ key: 'beginner', label: 'Beginner' }],
  resourceCategories: [{ key: 'devices', label: 'Devices' }],
  meetupStatuses: [{ key: 'upcoming', label: 'Upcoming' }],
  meetupBadges: [{ key: 'featured', label: 'Featured' }],
};

test('should turn a taxonomy list into a key to label map', () => {
  assert.deepEqual(createLabelMap(TAXONOMY.guideCategories), { hardware: 'Hardware', network: 'The network' });
  assert.deepEqual(createLabelMap([]), {});
  // A key written twice keeps the later label, as the CMS shows it last.
  assert.deepEqual(createLabelMap([{ key: 'a', label: 'First' }, { key: 'a', label: 'Second' }]), { a: 'Second' });
});

test('should read every label map from the default taxonomy entry', async () => {
  setContent({ taxonomies: { default: TAXONOMY, other: { guideCategories: [{ key: 'x', label: 'Wrong entry' }] } } });
  assert.deepEqual(await getTaxonomyData(), TAXONOMY);
  assert.deepEqual(await getTaxonomyLabels(), {
    guideCategories: { hardware: 'Hardware', network: 'The network' },
    guideDifficulties: { beginner: 'Beginner' },
    resourceCategories: { devices: 'Devices' },
    meetupStatuses: { upcoming: 'Upcoming' },
    meetupBadges: { featured: 'Featured' },
  });
});

test('should fail on a missing taxonomy entry, and give an empty map for an empty list', async () => {
  const empty = { guideCategories: {}, guideDifficulties: {}, resourceCategories: {}, meetupStatuses: {}, meetupBadges: {} };
  setContent({});
  await assert.rejects(getTaxonomyData(), /Missing taxonomy entry "default"/);
  await assert.rejects(getTaxonomyLabels(), /Missing taxonomy entry "default"/);

  // The schema defaults a list the file leaves out to [] (the stand-in for
  // astro:content does not apply it, so the entry spells that out).
  const lists = { guideCategories: [], guideDifficulties: [], resourceCategories: [], meetupStatuses: [], meetupBadges: [] };
  setContent({ taxonomies: { default: { ...lists, guideCategories: TAXONOMY.guideCategories } } });
  assert.deepEqual(await getTaxonomyLabels(), { ...empty, guideCategories: { hardware: 'Hardware', network: 'The network' } });
});

const LABELS = {
  guideCategories: { hardware: 'Hardware' },
  guideDifficulties: { beginner: 'Beginner' },
  resourceCategories: {},
  meetupStatuses: {},
  meetupBadges: {},
};
const guide = (data = {}) => entry('guides', 'first-node', { title: 'Your First Node', description: 'From box to mesh.', difficulty: 'beginner', category: 'hardware', ...data });

test('should build a guide\'s share card from its title, description and labelled badges', () => {
  const share = guideShareCard(guide(), LABELS);
  assert.deepEqual(share.card, { kind: 'Guide', badges: ['Beginner', 'Hardware'], title: 'Your First Node', description: 'From box to mesh.' });
  assert.equal(share.alt, 'CHS Mesh guide: Your First Node (Beginner, Hardware)');
  assert.equal(share.path, `/og/guides/first-node.png?v=${shareCardVersion(share.card)}`);
  assert.match(share.path, /^\/og\/guides\/first-node\.png\?v=[\w-]+$/);
});

test('should fall back to the raw key for a badge the taxonomy does not label', () => {
  const share = guideShareCard(guide({ difficulty: 'expert', category: 'antennas' }), LABELS);
  assert.deepEqual(share.card.badges, ['expert', 'antennas']);
  assert.equal(share.alt, 'CHS Mesh guide: Your First Node (expert, antennas)');
});

test('should change the share image address when what the card shows changes', () => {
  const version = (share) => new URL(share.path, 'https://chsmesh.org').searchParams.get('v');
  const before = guideShareCard(guide(), LABELS);
  assert.equal(version(guideShareCard(guide(), LABELS)), version(before), 'the same card keeps its address');
  assert.notEqual(version(guideShareCard(guide({ title: 'Your Second Node' }), LABELS)), version(before));
  assert.notEqual(version(guideShareCard(guide({ description: 'Changed.' }), LABELS)), version(before));
  assert.notEqual(version(guideShareCard(guide(), { ...LABELS, guideDifficulties: { beginner: 'Easy' } })), version(before), 'a relabelled badge is a different picture');
});

test('should build a meetup\'s share card with when and where', () => {
  const data = { title: 'Monthly Meetup', date: new Date('2026-12-12T15:00:00Z'), location: 'Brittlebank Park' };
  const share = meetupShareCard(entry('meetups', 'december', data));
  const when = meetupDates.formatMeetupDateTime(data);
  assert.ok(when.length > 0);
  assert.deepEqual(share.card, {
    kind: 'Meetup',
    title: 'Monthly Meetup',
    details: [
      { icon: 'calendar', text: when },
      { icon: 'pin', text: 'Brittlebank Park' },
    ],
  });
  assert.equal(share.alt, `CHS Mesh meetup: Monthly Meetup. ${when}, at Brittlebank Park`);
  assert.equal(share.path, `/og/meetups/december.png?v=${shareCardVersion(share.card)}`);
  // A moved meetup gets a new image address, so no cache shows the old time.
  const moved = meetupShareCard(entry('meetups', 'december', { ...data, date: new Date('2026-12-19T15:00:00Z') }));
  assert.notEqual(moved.path, share.path);
});

test('should hand pages the meetup date helpers under utils/meetups', () => {
  const names = Object.keys(meetups).sort();
  assert.ok(names.length >= 10);
  for (const name of names) assert.equal(meetups[name], meetupDates[name], `${name} must be the meetupDates.mjs export`);
  for (const name of ['formatMeetupDateTime', 'isPastMeetup', 'isUpcomingMeetup', 'parseMeetupDate', 'MEETUP_TIME_ZONE']) {
    assert.ok(names.includes(name), `${name} is used by the pages`);
  }
});

test('should pick button classes for a call to action by variant and size', () => {
  assert.equal(getCtaClass(), 'btn-primary');
  assert.equal(getCtaClass('primary', 'lg'), 'btn-primary btn-lg');
  assert.equal(getCtaClass('outline', 'sm'), 'btn-outline btn-sm');
  assert.equal(getCtaClass('ghost'), 'btn-ghost');
  assert.match(getCtaClass('secondary', 'lg'), /^btn btn-lg /);
  // Not a variant ctaSchema allows (getCtaClass's type refuses it), but a bad value at run time is still a button.
  assert.equal(getCtaClass('something-new'), 'btn-primary', 'an unknown variant is still a button');
});
