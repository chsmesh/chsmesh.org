// Guards meetup dates: a value written without a UTC offset is Charleston
// time (not UTC, which is the evening before), a meetup stays upcoming until
// it is over, and the browser script that re-decides past/upcoming agrees
// with the build.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MEETUP_HOURS,
  formatMeetupDate,
  formatMeetupStartWithZone,
  formatMeetupEnd,
  formatMeetupStart,
  formatMeetupTime,
  frontmatterScalar,
  isAllDayMeetup,
  isPastMeetup,
  isUpcomingMeetup,
  meetupEndsAt,
  parseMeetupDate,
  splitMeetupsByTime,
} from '../../src/utils/meetupDates.ts';
import { meetupHasEnded, msUntilNextMeetupEnd } from '../../src/client/meetupStatus.ts';

const iso = (value) => parseMeetupDate(value)?.toISOString() ?? null;
const meetup = (date, endDate) => ({ date: parseMeetupDate(date), ...(endDate ? { endDate: parseMeetupDate(endDate) } : {}) });

test('should read a date on its own as that day in Charleston', () => {
  // The README example. Read as UTC it was Thursday, May 14 at 8:00 PM.
  const data = meetup('2026-05-15');
  assert.equal(data.date.toISOString(), '2026-05-15T04:00:00.000Z');
  assert.equal(formatMeetupDate(data.date), 'Friday, May 15, 2026');
  assert.equal(formatMeetupStart(data), 'Friday, May 15, 2026');
  assert.equal(formatMeetupStartWithZone(data), 'Friday, May 15, 2026');
});

test('should read a time with no offset as Charleston time, in summer and winter', () => {
  assert.equal(iso('2026-05-15T18:00:00'), '2026-05-15T22:00:00.000Z'); // EDT
  assert.equal(iso('2026-05-15T18:00'), '2026-05-15T22:00:00.000Z');
  assert.equal(iso('2026-12-05T18:00'), '2026-12-05T23:00:00.000Z'); // EST
  const data = meetup('2026-05-15T18:00:00');
  assert.equal(formatMeetupStart(data), 'Friday, May 15, 2026 at 6:00 PM');
  assert.equal(formatMeetupStartWithZone(data), 'Friday, May 15, 2026 · 6:00 PM EDT');
  assert.equal(formatMeetupStartWithZone(meetup('2026-12-05T18:00')), 'Saturday, December 5, 2026 · 6:00 PM EST');
});

test('should keep the instant of a value that carries an offset', () => {
  // What the CMS and the submissions service write.
  assert.equal(iso('2026-10-03T18:00:00-04:00'), '2026-10-03T22:00:00.000Z');
  assert.equal(iso('2026-12-05T18:00:00-05:00'), '2026-12-05T23:00:00.000Z');
  assert.equal(iso('2026-05-15T22:00:00Z'), '2026-05-15T22:00:00.000Z');
  assert.equal(iso('2026-05-15T22:00:00.000Z'), '2026-05-15T22:00:00.000Z');
  // Another zone's offset is still the same moment, shown in Charleston time.
  assert.equal(iso('2026-05-15T15:00:00-07:00'), '2026-05-15T22:00:00.000Z');
  assert.equal(formatMeetupTime(parseMeetupDate('2026-05-15T15:00:00-07:00')), '6:00 PM');
});

test('should accept the spellings YAML allows for a timestamp', () => {
  assert.equal(iso('2026-05-15 18:00:00'), '2026-05-15T22:00:00.000Z');
  assert.equal(iso('2026-05-15t18:00:00z'), '2026-05-15T18:00:00.000Z');
  assert.equal(iso('2026-05-15 18:00:00 -04:00'), '2026-05-15T22:00:00.000Z');
  assert.equal(iso('2026-05-15T18:00:00-0400'), '2026-05-15T22:00:00.000Z');
  assert.equal(iso('  2026-05-15  '), '2026-05-15T04:00:00.000Z');
});

test('should follow the clocks across a daylight saving change', () => {
  // 2026: clocks go forward on March 8 and back on November 1.
  assert.equal(iso('2026-03-07T18:00'), '2026-03-07T23:00:00.000Z'); // EST, the day before
  assert.equal(iso('2026-03-08T18:00'), '2026-03-08T22:00:00.000Z'); // EDT, the day of
  assert.equal(iso('2026-10-31T18:00'), '2026-10-31T22:00:00.000Z'); // EDT
  assert.equal(iso('2026-11-01T18:00'), '2026-11-01T23:00:00.000Z'); // EST
  assert.equal(iso('2026-03-08'), '2026-03-08T05:00:00.000Z');
  assert.equal(iso('2026-11-01'), '2026-11-01T04:00:00.000Z');
  // 02:30 does not exist on March 8; it moves forward, as the service does.
  assert.equal(iso('2026-03-08T02:30'), '2026-03-08T07:30:00.000Z');
  // 01:30 happens twice on November 1; the first one is meant.
  assert.equal(iso('2026-11-01T01:30'), '2026-11-01T05:30:00.000Z');
});

test('should reject what is not a date', () => {
  for (const value of ['', 'May 15, 2026', '2026-02-30', '2026-13-01', '2026-05-15T25:00', '2026-05-15T18', '15/05/2026', '2026-05-15T18:00+99:00', '2026-05-15T18:00+05:99', '2026-05-15T18:00-0460']) {
    assert.equal(parseMeetupDate(value), null, value);
  }
  assert.equal(parseMeetupDate(new Date()), null);
  assert.equal(parseMeetupDate(undefined), null);
});

test('should read a date as it was written in the frontmatter', () => {
  const file = (lines) => `---\ntitle: "A meetup"\n${lines}\nlocation: "Somewhere"\nnested:\n  date: 1999-01-01\n---\n\ndate: 2000-01-01\n`;
  assert.equal(frontmatterScalar(file('date: 2026-05-15'), 'date'), '2026-05-15');
  assert.equal(frontmatterScalar(file('date: 2026-05-15T18:00:00'), 'date'), '2026-05-15T18:00:00');
  assert.equal(frontmatterScalar(file('date:   2026-05-15 18:00:00 -04:00   # doors at six'), 'date'), '2026-05-15 18:00:00 -04:00');
  assert.equal(frontmatterScalar(file('date: "2026-05-15"'), 'date'), '2026-05-15');
  assert.equal(frontmatterScalar(file("date: '2026-05-15'"), 'date'), '2026-05-15');
  assert.equal(frontmatterScalar(file('date: 2026-05-15\nendDate: 2026-05-16T12:00'), 'endDate'), '2026-05-16T12:00');
  assert.equal(frontmatterScalar(file('date: 2026-05-15').replaceAll('\n', '\r\n'), 'date'), '2026-05-15');
  assert.equal(frontmatterScalar(file('date: 2026-05-15'), 'endDate'), null);
  assert.equal(frontmatterScalar('No frontmatter.\ndate: 2026-05-15\n', 'date'), null);
});

test('should end a meetup at its end date', () => {
  const data = meetup('2026-05-15T18:00', '2026-05-15T21:00');
  assert.equal(meetupEndsAt(data).toISOString(), '2026-05-16T01:00:00.000Z');
  assert.equal(isPastMeetup(data, Date.parse('2026-05-16T00:59:59Z')), false);
  assert.equal(isUpcomingMeetup(data, Date.parse('2026-05-16T00:59:59Z')), true);
  assert.equal(isPastMeetup(data, Date.parse('2026-05-16T01:00:00Z')), true);
});

test('should give a meetup with no end date a default length, not end it as it starts', () => {
  const data = meetup('2026-05-15T18:00');
  assert.equal(DEFAULT_MEETUP_HOURS, 3);
  assert.equal(meetupEndsAt(data).toISOString(), '2026-05-16T01:00:00.000Z'); // 9 PM
  assert.equal(isPastMeetup(data, Date.parse('2026-05-15T22:00:00Z')), false, 'as it starts');
  assert.equal(isPastMeetup(data, Date.parse('2026-05-15T23:30:00Z')), false, 'while it runs');
  assert.equal(isPastMeetup(data, Date.parse('2026-05-16T01:00:00Z')), true, 'three hours on');
});

test('should keep a date-only meetup upcoming for the whole of its day', () => {
  const data = meetup('2026-05-15');
  assert.equal(isAllDayMeetup(data), true);
  assert.equal(meetupEndsAt(data).toISOString(), '2026-05-16T04:00:00.000Z');
  // 8 PM the evening before, when it used to flip to "Past".
  assert.equal(isPastMeetup(data, Date.parse('2026-05-15T00:00:00Z')), false);
  assert.equal(isPastMeetup(data, Date.parse('2026-05-16T03:59:00Z')), false, '11:59 PM that day');
  assert.equal(isPastMeetup(data, Date.parse('2026-05-16T04:00:00Z')), true, 'midnight');
  // A day the clocks change is 23 or 25 hours long.
  assert.equal(meetupEndsAt(meetup('2026-03-08')).toISOString(), '2026-03-09T04:00:00.000Z');
  assert.equal(meetupEndsAt(meetup('2026-11-01')).toISOString(), '2026-11-02T05:00:00.000Z');
  // Midnight with an end date is a real start time.
  assert.equal(isAllDayMeetup(meetup('2026-05-15', '2026-05-15T02:00')), false);
  assert.equal(isAllDayMeetup(meetup('2026-05-15T18:00')), false);
});

test('should show the day as well when a meetup ends on another day', () => {
  assert.equal(formatMeetupEnd(meetup('2026-05-15T18:00', '2026-05-15T21:00')), '9:00 PM');
  assert.equal(formatMeetupEnd(meetup('2026-05-15T18:00', '2026-05-17T14:00')), 'Sunday, May 17, 2026 at 2:00 PM');
  // The same day in Charleston, though the end is already the 16th in UTC.
  assert.equal(formatMeetupEnd(meetup('2026-05-15T18:00', '2026-05-15T23:30')), '11:30 PM');
  assert.equal(formatMeetupEnd(meetup('2026-05-15T18:00')), undefined);
});

test('should format the same on a build machine in any time zone', () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(iso('2026-05-15T18:00'), '2026-05-15T22:00:00.000Z', zone);
      assert.equal(formatMeetupStart(meetup('2026-05-15')), 'Friday, May 15, 2026', zone);
      assert.equal(formatMeetupStart(meetup('2026-05-15T18:00')), 'Friday, May 15, 2026 at 6:00 PM', zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('should decide in the browser what the build would', () => {
  const data = meetup('2026-05-15T18:00');
  const endsAt = meetupEndsAt(data).toISOString();
  for (const now of ['2026-05-15T22:00:00Z', '2026-05-16T00:59:59Z', '2026-05-16T01:00:00Z', '2026-06-01T00:00:00Z']) {
    assert.equal(meetupHasEnded(endsAt, Date.parse(now)), isPastMeetup(data, Date.parse(now)), now);
  }
  // A missing or mangled attribute leaves the page as built.
  assert.equal(meetupHasEnded(undefined, Date.now()), false);
  assert.equal(meetupHasEnded('soon', Date.now()), false);
});

test('should wait for the next meetup on the page to end', () => {
  const now = Date.parse('2026-05-15T22:00:00Z');
  assert.equal(msUntilNextMeetupEnd(['2026-05-10T00:00:00Z', '2026-05-16T01:00:00Z', '2026-05-15T23:00:00Z', undefined, 'soon'], now), 60 * 60 * 1000);
  assert.equal(msUntilNextMeetupEnd(['2026-05-10T00:00:00Z'], now), null);
  assert.equal(msUntilNextMeetupEnd([], now), null);
});

test('should list upcoming meetups soonest first and past ones most recent first', () => {
  const entry = (id, date, endDate) => ({ id, data: meetup(date, endDate) });
  const meetups = [
    entry('later', '2026-06-20T18:00'),
    entry('old', '2026-03-01T18:00'),
    entry('b-soon', '2026-06-01T18:00'),
    entry('a-soon', '2026-06-01T18:00'),
    entry('running', '2026-05-15T12:00', '2026-05-15T20:00'),
    entry('recent', '2026-05-01T18:00'),
    entry('just-ended', '2026-05-15T09:00', '2026-05-15T11:00'),
  ];
  // Noon, May 15 in Charleston: 'running' has started but not ended, and
  // 'just-ended' ends at 11:00 Charleston time.
  const nowMs = Date.parse('2026-05-15T16:00:00Z');
  const { upcoming, past } = splitMeetupsByTime(meetups, nowMs);
  assert.deepEqual(upcoming.map((m) => m.id), ['running', 'a-soon', 'b-soon', 'later']);
  assert.deepEqual(past.map((m) => m.id), ['just-ended', 'recent', 'old']);

  // A meetup whose end is exactly now is past, as isPastMeetup decides.
  const atEnd = splitMeetupsByTime([entry('edge', '2026-05-15T09:00', '2026-05-15T12:00')], nowMs);
  assert.deepEqual([atEnd.upcoming.length, atEnd.past.map((m) => m.id)], [0, ['edge']]);
  assert.deepEqual(meetups[0].id, 'later', 'the input is not reordered');
});
