// The schema.org data pages hand to search engines (src/utils/structuredData.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { guideArticleData, jsonLdText, localDateTime, meetupEventData, organizationData } from '../../src/utils/structuredData.mjs';
import { parseMeetupDate } from '../../src/utils/meetupDates.mjs';

const site = {
  title: 'CHS Mesh',
  description: "Charleston's Meshtastic community",
  links: { discord: 'https://discord.gg/example', github: 'https://github.com/chsmesh', repo: 'https://github.com/chsmesh/chsmesh.org' },
};
const siteUrl = 'https://chsmesh.org';

test('should describe the organization and the site on the home page', () => {
  const [organization, website] = organizationData(site, { siteUrl, logo: '/icons/icon-512.png' });

  assert.deepEqual(organization, {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'CHS Mesh',
    url: 'https://chsmesh.org/',
    description: "Charleston's Meshtastic community",
    logo: 'https://chsmesh.org/icons/icon-512.png',
    sameAs: ['https://discord.gg/example', 'https://github.com/chsmesh'],
  });
  assert.deepEqual(website, { '@context': 'https://schema.org', '@type': 'WebSite', name: 'CHS Mesh', url: 'https://chsmesh.org/' });
  assert.equal('sameAs' in organizationData({ ...site, links: undefined }, { siteUrl, logo: '/icons/icon-512.png' })[0], false);
});

test('should write a meetup as an Event in Charleston time', () => {
  const event = meetupEventData(
    {
      title: 'May Meetup',
      description: 'Bring a radio.',
      date: parseMeetupDate('2026-05-15T18:00'),
      endDate: parseMeetupDate('2026-05-15T21:00'),
      location: 'Charleston Library',
      address: '68 Calhoun St, Charleston, SC',
      coordinates: { lat: 32.78, lng: -79.93 },
    },
    { site, siteUrl, path: '/meetups/may-meetup/', image: '/og/meetups/may-meetup.png?v=abc' }
  );

  assert.deepEqual(event, {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: 'May Meetup',
    description: 'Bring a radio.',
    startDate: '2026-05-15T18:00:00-04:00',
    endDate: '2026-05-15T21:00:00-04:00',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    location: {
      '@type': 'Place',
      name: 'Charleston Library',
      address: '68 Calhoun St, Charleston, SC',
      geo: { '@type': 'GeoCoordinates', latitude: 32.78, longitude: -79.93 },
    },
    image: 'https://chsmesh.org/og/meetups/may-meetup.png?v=abc',
    url: 'https://chsmesh.org/meetups/may-meetup/',
    organizer: { '@type': 'Organization', name: 'CHS Mesh', url: 'https://chsmesh.org/' },
  });
});

test('should give an all-day meetup a date with no time, and leave out what is not known', () => {
  const event = meetupEventData(
    { title: 'Field Day', description: 'All day.', date: parseMeetupDate('2026-01-10'), location: 'Hampton Park' },
    { site, siteUrl, path: '/meetups/field-day/' }
  );

  assert.equal(event.startDate, '2026-01-10');
  assert.equal('endDate' in event, false);
  assert.equal('image' in event, false);
  assert.deepEqual(event.location, { '@type': 'Place', name: 'Hampton Park' });
});

test('should use the standard-time offset in winter', () => {
  assert.equal(localDateTime(parseMeetupDate('2026-01-10T18:30')), '2026-01-10T18:30:00-05:00');
  assert.equal(localDateTime(new Date('2026-07-04T23:00:00Z')), '2026-07-04T19:00:00-04:00');
});

test('should write a guide as an Article', () => {
  const options = { site, siteUrl, path: '/guides/antennas/', image: '/og/guides/antennas.png?v=abc', section: 'Hardware' };
  const article = guideArticleData(
    { title: 'Antennas', description: 'Which one to buy.', lastUpdated: new Date('2026-11-29'), author: 'KO4ABC' },
    options
  );

  assert.deepEqual(article, {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: 'Antennas',
    description: 'Which one to buy.',
    articleSection: 'Hardware',
    dateModified: '2026-11-29',
    author: { '@type': 'Person', name: 'KO4ABC' },
    publisher: { '@type': 'Organization', name: 'CHS Mesh', url: 'https://chsmesh.org/' },
    image: 'https://chsmesh.org/og/guides/antennas.png?v=abc',
    mainEntityOfPage: 'https://chsmesh.org/guides/antennas/',
  });

  const unsigned = guideArticleData({ title: 'Antennas', description: 'Which one to buy.' }, options);
  assert.deepEqual(unsigned.author, { '@type': 'Organization', name: 'CHS Mesh', url: 'https://chsmesh.org/' });
  assert.equal('dateModified' in unsigned, false);
});

test('should not let a value close the script element it is written into', () => {
  const text = jsonLdText({ name: '</script><script>alert(1)</script>' });
  assert.equal(text.includes('<'), false);
  assert.deepEqual(JSON.parse(text), { name: '</script><script>alert(1)</script>' });
});
