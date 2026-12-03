// Meetup date handling for the site build: reading a `date` or `endDate` out of
// frontmatter, deciding when a meetup is over, and formatting it. Plain .mjs
// so `node --test` can import it (test/site/meetups.test.mjs);
// src/utils/meetups.ts re-exports it for the pages.
//
// Meetups happen in Charleston. A value written without a UTC offset is a
// Charleston wall clock time, and every date is shown in Charleston time
// whatever zone the build machine or the visitor is in.
import { SITE_TIME_ZONE, inTimeZone, zonedDate, zonedDateTime } from '../../services/submissions/time-zone.mjs';

export const MEETUP_TIME_ZONE = SITE_TIME_ZONE;

/** How long a meetup with a start time but no `endDate` is taken to last. */
export const DEFAULT_MEETUP_HOURS = 3;

const HOUR_MS = 60 * 60 * 1000;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
// YAML allows a space for the `T` and before the offset, and `+0400` is a
// common hand-written offset.
const DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)[ ]?(?:([Zz])|([+-]\d{2}):?(\d{2}))?$/;

/**
 * Read a meetup `date` or `endDate` as an instant.
 *
 * - `2026-05-15` is midnight in Charleston at the start of that day;
 * - `2026-05-15T18:00` is 6 PM in Charleston, with that date's UTC offset
 *   (daylight or standard time) worked out from the tz database;
 * - `2026-05-15T18:00:00-04:00` or `...Z` is the instant it says.
 *
 * `new Date()` would read the first two as UTC, which is the evening before
 * in Charleston. Returns null for anything that is not a real date.
 *
 * @param {unknown} input
 * @returns {Date | null}
 */
export function parseMeetupDate(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  let zoned = null;
  if (DATE_ONLY_RE.test(text)) {
    zoned = zonedDateTime(text, MEETUP_TIME_ZONE);
  } else {
    const match = DATE_TIME_RE.exec(text);
    if (!match) return null;
    const [, day, time, utc, offsetHours, offsetMinutes] = match;
    const local = `${day}T${time}`;
    if (utc) zoned = inTimeZone(`${local}Z`, MEETUP_TIME_ZONE);
    else if (offsetHours) zoned = inTimeZone(`${local}${offsetHours}:${offsetMinutes}`, MEETUP_TIME_ZONE);
    else zoned = zonedDateTime(local, MEETUP_TIME_ZONE);
  }
  return zoned ? new Date(zoned.value) : null;
}

/**
 * The text of a top-level scalar in a markdown file's frontmatter, without
 * quotes or a trailing comment, or null if the key is not there.
 *
 * Astro's YAML parser turns an unquoted `date: 2026-05-15T18:00:00` into a
 * Date read as UTC before the schema sees it, and by then nothing says
 * whether the author wrote an offset. The meetups loader
 * (src/content.config.ts) uses this to hand the schema the text instead.
 *
 * @param {string} source The whole file.
 * @param {string} key
 * @returns {string | null}
 */
export function frontmatterScalar(source, key) {
  const frontmatter = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!frontmatter) return null;
  const line = new RegExp(`^${key}:[ \\t]+(.*)$`, 'm').exec(frontmatter[1]);
  if (!line) return null;
  const value = line[1].replace(/(^|\s)#.*$/, '').trim();
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return (quoted ? quoted[2] : value) || null;
}

/**
 * @typedef {object} MeetupDates
 * @property {Date} date
 * @property {Date} [endDate]
 */

const wallClock = (/** @type {Date} */ date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: MEETUP_TIME_ZONE,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  return parts
    .filter((part) => part.type !== 'literal')
    .map((part) => part.value)
    .join(':');
};

/**
 * A meetup with no `endDate` that starts at midnight in Charleston was
 * written as a date on its own (`2026-05-15`): the day is known, the time is
 * not. It is shown without a time and runs for the whole day.
 *
 * @param {MeetupDates} data
 */
export const isAllDayMeetup = (data) => !data.endDate && wallClock(data.date) === '00:00:00';

/**
 * When a meetup stops counting as upcoming: its `endDate`, or without one
 * DEFAULT_MEETUP_HOURS after it starts. An all-day meetup ends at midnight
 * in Charleston at the end of its day.
 *
 * @param {MeetupDates} data
 * @returns {Date}
 */
export function meetupEndsAt(data) {
  if (data.endDate) return data.endDate;
  if (isAllDayMeetup(data)) {
    // 36 hours after midnight is the next day whether or not the clocks
    // change in between; that day's own midnight has the right offset.
    const nextDay = zonedDateTime(zonedDate(data.date.getTime() + 36 * HOUR_MS, MEETUP_TIME_ZONE), MEETUP_TIME_ZONE);
    if (nextDay) return new Date(nextDay.value);
  }
  return new Date(data.date.getTime() + DEFAULT_MEETUP_HOURS * HOUR_MS);
}

/**
 * A meetup is over when its end time passes, not when it starts.
 *
 * @param {MeetupDates} data
 * @param {Date} [now]
 */
export const isPastMeetup = (data, now = new Date()) => meetupEndsAt(data) <= now;

/**
 * @param {MeetupDates} data
 * @param {Date} [now]
 */
export const isUpcomingMeetup = (data, now = new Date()) => !isPastMeetup(data, now);

/** "Friday, May 15, 2026". @param {Date} date */
export const formatMeetupDate = (date) =>
  date.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: MEETUP_TIME_ZONE,
  });

/** "6:00 PM". @param {Date} date */
export const formatMeetupTime = (date) =>
  date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: MEETUP_TIME_ZONE,
  });

/**
 * When a meetup starts, for a card: "Friday, May 15, 2026 at 6:00 PM", or the
 * date alone for an all-day meetup.
 *
 * @param {MeetupDates} data
 */
export const formatMeetupStart = (data) =>
  isAllDayMeetup(data) ? formatMeetupDate(data.date) : `${formatMeetupDate(data.date)} at ${formatMeetupTime(data.date)}`;

/**
 * When a meetup ends, for the line under its start: the time alone
 * ("9:00 PM") if it ends on the day it starts, otherwise the day as well
 * ("Sunday, May 17, 2026 at 2:00 PM"). Undefined without an `endDate`.
 *
 * @param {MeetupDates} data
 */
export function formatMeetupEnd(data) {
  if (!data.endDate) return undefined;
  const time = formatMeetupTime(data.endDate);
  const sameDay = zonedDate(data.date.getTime(), MEETUP_TIME_ZONE) === zonedDate(data.endDate.getTime(), MEETUP_TIME_ZONE);
  return sameDay ? time : `${formatMeetupDate(data.endDate)} at ${time}`;
}

/**
 * Start date and time on one line, with the zone abbreviation ("Saturday,
 * October 3, 2026 · 6:00 PM EDT"). For share cards, which are read outside
 * the site by people who may not assume Charleston time. An all-day meetup
 * gets the date alone.
 *
 * @param {MeetupDates} data
 */
export function formatMeetupDateTime(data) {
  if (isAllDayMeetup(data)) return formatMeetupDate(data.date);
  const time = data.date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: MEETUP_TIME_ZONE,
  });
  return `${formatMeetupDate(data.date)} · ${time}`;
}
