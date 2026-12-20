// schema.org data (JSON-LD) for search engines: the organization on the home
// page, an Event on each meetup, an Article on each guide. Layout.astro
// writes what a page passes as `structuredData` into a
// <script type="application/ld+json"> block. That is data, not a script, so
// the site's Content-Security-Policy (script-src 'self') allows it.
//
// No Astro imports, so test/site/structured-data.test.mjs can run it.
import { isAllDayMeetup, meetupDay, meetupUtcOffsetMinutes, type MeetupDates } from './meetupDates.ts';

const CONTEXT = 'https://schema.org';

type JsonLd = Record<string, unknown>;

/** Drop keys with no value, so an optional field leaves nothing behind. */
const compact = (object: JsonLd): JsonLd =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));

const absolute = (path: string, siteUrl: string | URL) => new URL(path, siteUrl).href;

/**
 * The text of a JSON-LD block. "<" is escaped so that no value, whatever an
 * editor typed, can close the <script> element it sits in.
 */
export const jsonLdText = (data: unknown): string => JSON.stringify(data).replace(/</g, '\\u003c');

/**
 * An instant as Charleston wall clock time with its UTC offset
 * ("2026-05-15T18:00:00-04:00"), which is how search engines ask for the
 * time of an event that happens in one place.
 */
export function localDateTime(date: Date): string {
  const offset = meetupUtcOffsetMinutes(date);
  const wall = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const sign = offset < 0 ? '-' : '+';
  const pad = (number: number) => String(Math.trunc(number)).padStart(2, '0');
  return `${wall}${sign}${pad(Math.abs(offset) / 60)}:${pad(Math.abs(offset) % 60)}`;
}

/** The reference other blocks use for the group itself. */
const organizationRef = (site: { title: string }, siteUrl: string | URL) => ({ '@type': 'Organization', name: site.title, url: absolute('/', siteUrl) });

/**
 * For the home page: who runs the site and where else to find them. `site` is
 * src/content/global/site.md, and `logo` is a site path.
 */
export function organizationData(
  site: { title: string; description: string; links?: Record<string, string | undefined> },
  { siteUrl, logo }: { siteUrl: string | URL; logo: string }
): JsonLd[] {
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

/** Where a page's JSON-LD is published, and the site it belongs to. */
interface PageContext {
  site: { title: string };
  siteUrl: string | URL;
  path: string;
  image?: string | undefined;
}

/** For a meetup page, from the entry's data. */
export function meetupEventData(
  meetup: MeetupDates & {
    title: string;
    description: string;
    location: string;
    address?: string | undefined;
    coordinates?: { lat: number; lng: number } | undefined;
  },
  { site, siteUrl, path, image }: PageContext
): JsonLd {
  const allDay = isAllDayMeetup(meetup);
  return compact({
    '@context': CONTEXT,
    '@type': 'Event',
    name: meetup.title,
    description: meetup.description,
    // A meetup written as a date on its own has no time to give.
    startDate: allDay ? meetupDay(meetup.date) : localDateTime(meetup.date),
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

/** For a guide page, from the entry's data. `section` is the guide's category label. */
export function guideArticleData(
  guide: { title: string; description: string; lastUpdated?: Date | undefined; author?: string | undefined },
  { site, siteUrl, path, image, section }: PageContext & { section?: string | undefined }
): JsonLd {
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
