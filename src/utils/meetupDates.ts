// Meetup date handling for the site build: reading a `date` or `endDate` out of
// frontmatter, deciding when a meetup is over, and formatting it.
//
// Meetups happen in Charleston. A value written without a UTC offset is a
// Charleston wall clock time, and every date is shown in Charleston time
// whatever zone the build machine or the visitor is in.
//
// This is the one site module that imports from services/: see "Code shared
// with the services" in the README for the rule.
import {
  SITE_TIME_ZONE,
  inTimeZone,
  zoneOffsetMinutes,
  zonedDate,
  zonedDateTime,
} from '../../services/submissions/time-zone.mjs';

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
 */
export function parseMeetupDate(input: unknown): Date | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  let zoned: { value: string } | null = null;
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
 * `source` is the whole file.
 */
export function frontmatterScalar(source: string, key: string): string | null {
  const frontmatter = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!frontmatter) return null;
  const line = new RegExp(`^${key}:[ \\t]+(.*)$`, 'm').exec(frontmatter[1] ?? '');
  if (!line) return null;
  const value = (line[1] ?? '').replace(/(^|\s)#.*$/, '').trim();
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return (quoted ? quoted[2] : value) || null;
}

/** The fields of a meetup entry that say when it happens. */
export interface MeetupDates {
  date: Date;
  endDate?: Date | undefined;
}

/** The calendar date (YYYY-MM-DD) in Charleston at `date`. */
export const meetupDay = (date: Date): string => zonedDate(date.getTime(), MEETUP_TIME_ZONE);

/** Charleston's offset from UTC at `date`, in minutes (-240 for EDT). */
export const meetupUtcOffsetMinutes = (date: Date): number => zoneOffsetMinutes(date.getTime(), MEETUP_TIME_ZONE);

const wallClock = (date: Date) => {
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
 */
export const isAllDayMeetup = (data: MeetupDates): boolean => !data.endDate && wallClock(data.date) === '00:00:00';

/**
 * When a meetup stops counting as upcoming: its `endDate`, or without one
 * DEFAULT_MEETUP_HOURS after it starts. An all-day meetup ends at midnight
 * in Charleston at the end of its day.
 */
export function meetupEndsAt(data: MeetupDates): Date {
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
 * A meetup is over when its end time passes, not when it starts. `nowMs` is
 * epoch milliseconds, as in meetupHasEnded (meetupStatus.ts), which
 * makes the same decision in the browser.
 */
export const isPastMeetup = (data: MeetupDates, nowMs: number = Date.now()): boolean =>
  meetupEndsAt(data).getTime() <= nowMs;

export const isUpcomingMeetup = (data: MeetupDates, nowMs: number = Date.now()): boolean => !isPastMeetup(data, nowMs);

/**
 * Meetups split at `nowMs` as the meetups index and the home page list them:
 * upcoming soonest first, past most recent first. A meetup stays upcoming
 * until it ends (isPastMeetup), so one that is running is still listed.
 */
export function splitMeetupsByTime<T extends { id: string; data: MeetupDates }>(
  meetups: T[],
  nowMs: number = Date.now()
): { upcoming: T[]; past: T[] } {
  const byDate = (a: T, b: T) => a.data.date.getTime() - b.data.date.getTime();
  const byId = (a: T, b: T) => a.id.localeCompare(b.id);
  return {
    upcoming: meetups.filter((m) => !isPastMeetup(m.data, nowMs)).sort((a, b) => byDate(a, b) || byId(a, b)),
    past: meetups.filter((m) => isPastMeetup(m.data, nowMs)).sort((a, b) => byDate(b, a) || byId(a, b)),
  };
}

/** "Friday, May 15, 2026". */
export const formatMeetupDate = (date: Date): string =>
  date.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: MEETUP_TIME_ZONE,
  });

/** "6:00 PM". */
export const formatMeetupTime = (date: Date): string =>
  date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: MEETUP_TIME_ZONE,
  });

/**
 * When a meetup starts, for a card: "Friday, May 15, 2026 at 6:00 PM", or the
 * date alone for an all-day meetup. No zone: the site is read in Charleston.
 * formatMeetupStartWithZone adds one for share cards.
 */
export const formatMeetupStart = (data: MeetupDates): string =>
  isAllDayMeetup(data) ? formatMeetupDate(data.date) : `${formatMeetupDate(data.date)} at ${formatMeetupTime(data.date)}`;

/**
 * When a meetup ends, for the line under its start: the time alone
 * ("9:00 PM") if it ends on the day it starts, otherwise the day as well
 * ("Sunday, May 17, 2026 at 2:00 PM"). Undefined without an `endDate`.
 */
export function formatMeetupEnd(data: MeetupDates): string | undefined {
  if (!data.endDate) return undefined;
  const time = formatMeetupTime(data.endDate);
  const sameDay = meetupDay(data.date) === meetupDay(data.endDate);
  return sameDay ? time : `${formatMeetupDate(data.endDate)} at ${time}`;
}

/**
 * When a meetup starts, as formatMeetupStart, with the zone abbreviation ("Saturday,
 * October 3, 2026 · 6:00 PM EDT"). For share cards, which are read outside
 * the site by people who may not assume Charleston time. An all-day meetup
 * gets the date alone.
 */
export function formatMeetupStartWithZone(data: MeetupDates): string {
  if (isAllDayMeetup(data)) return formatMeetupDate(data.date);
  const time = data.date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: MEETUP_TIME_ZONE,
  });
  return `${formatMeetupDate(data.date)} · ${time}`;
}
