// schema.org data (JSON-LD) for search engines: the organization on the home
// page, an Event on each meetup, an Article on each guide. Layout.astro
// writes what a page passes as `structuredData` into a
// <script type="application/ld+json"> block. That is data, not a script, so
// the site's Content-Security-Policy (script-src 'self') allows it.
//
// Plain .mjs with no Astro imports so test/site/structured-data.test.mjs can
// run it.
import { isAllDayMeetup, MEETUP_TIME_ZONE } from './meetupDates.mjs';
import { zonedDate, zoneOffsetMinutes } from '../../services/submissions/time-zone.mjs';

const CONTEXT = 'https://schema.org';

/** Drop keys with no value, so an optional field leaves nothing behind. */
const compact = (object) =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));

const absolute = (path, siteUrl) => new URL(path, siteUrl).href;

/**
 * The text of a JSON-LD block. "<" is escaped so that no value, whatever an
 * editor typed, can close the <script> element it sits in.
 *
 * @param {unknown} data
 */
export const jsonLdText = (data) => JSON.stringify(data).replace(/</g, '\\u003c');

/**
 * An instant as Charleston wall clock time with its UTC offset
 * ("2026-05-15T18:00:00-04:00"), which is how search engines ask for the
 * time of an event that happens in one place.
 *
 * @param {Date} date
 */
export function localDateTime(date) {
  const offset = zoneOffsetMinutes(date.getTime(), MEETUP_TIME_ZONE);
  const wall = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const sign = offset < 0 ? '-' : '+';
  const pad = (number) => String(Math.trunc(number)).padStart(2, '0');
  return `${wall}${sign}${pad(Math.abs(offset) / 60)}:${pad(Math.abs(offset) % 60)}`;
}

/**
 * The reference other blocks use for the group itself.
 *
 * @param {{ title: string }} site
 * @param {string | URL} siteUrl
 */
const organizationRef = (site, siteUrl) => ({ '@type': 'Organization', name: site.title, url: absolute('/', siteUrl) });

/**
 * For the home page: who runs the site and where else to find them.
 *
 * @param {{ title: string, description: string, links?: Record<string, string> }} site
 *   src/content/global/site.md
 * @param {{ siteUrl: string | URL, logo: string }} options `logo` is a site path.
 */
export function organizationData(site, { siteUrl, logo }) {
  const sameAs = [site.links?.discord, site.links?.github].filter(Boolean);
  return [
    compact({
      '@context': CONTEXT,
      ...organizationRef(site, siteUrl),
      description: site.description,
      logo: absolute(logo, siteUrl),
      sameAs: sameAs.length > 0 ? sameAs : undefined,
    }),
    { '@context': CONTEXT, '@type': 'WebSite', name: site.title, url: absolute('/', siteUrl) },
  ];
}

/**
 * For a meetup page.
 *
 * @param {{
 *   title: string, description: string, date: Date, endDate?: Date, location: string,
 *   address?: string, coordinates?: { lat: number, lng: number }
 * }} meetup The entry's data.
 * @param {{ site: { title: string }, siteUrl: string | URL, path: string, image?: string }} options
 */
export function meetupEventData(meetup, { site, siteUrl, path, image }) {
  const allDay = isAllDayMeetup(meetup);
  return compact({
    '@context': CONTEXT,
    '@type': 'Event',
    name: meetup.title,
    description: meetup.description,
    // A meetup written as a date on its own has no time to give.
    startDate: allDay ? zonedDate(meetup.date.getTime(), MEETUP_TIME_ZONE) : localDateTime(meetup.date),
    endDate: meetup.endDate ? localDateTime(meetup.endDate) : undefined,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    location: compact({
      '@type': 'Place',
      name: meetup.location,
      address: meetup.address,
      geo: meetup.coordinates
        ? { '@type': 'GeoCoordinates', latitude: meetup.coordinates.lat, longitude: meetup.coordinates.lng }
        : undefined,
    }),
    image: image ? absolute(image, siteUrl) : undefined,
    url: absolute(path, siteUrl),
    organizer: organizationRef(site, siteUrl),
  });
}

/**
 * For a guide page.
 *
 * @param {{ title: string, description: string, lastUpdated?: Date, author?: string }} guide The entry's data.
 * @param {{ site: { title: string }, siteUrl: string | URL, path: string, image?: string, section?: string }} options
 *   `section` is the guide's category label.
 */
export function guideArticleData(guide, { site, siteUrl, path, image, section }) {
  const organization = organizationRef(site, siteUrl);
  return compact({
    '@context': CONTEXT,
    '@type': 'Article',
    headline: guide.title,
    description: guide.description,
    articleSection: section,
    dateModified: guide.lastUpdated ? guide.lastUpdated.toISOString().slice(0, 10) : undefined,
    author: guide.author ? { '@type': 'Person', name: guide.author } : organization,
    publisher: organization,
    image: image ? absolute(image, siteUrl) : undefined,
    mainEntityOfPage: absolute(path, siteUrl),
  });
}
