// The pull request a content submission opens: the branch and labels the CMS
// Workflow view recognises, and the body a moderator reviews. Pure, no I/O.

import { SITE_TIME_ZONE } from './time-zone.mjs';
import { SPECS } from './specs.mjs';
import { formatBytes, isPlainObject } from './util.mjs';
import { isPhoto } from './validate.mjs';

/** @import { Kind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */

// Sveltia CMS lists a pull request in its Workflow view only when the head
// branch is `cms/<collection>/<slug>`, with the slug equal to the file name,
// and the PR carries a `<cms_label_prefix><status>` label. Keep these in step
// with `cms_label_prefix` in public/admin/config.yml.
export const CMS_LABEL_PREFIX = 'cms/';
export const SUBMISSION_STATUS = 'pending_review';

/**
 * @param {Kind} kind
 * @param {string} slug
 */
export function workflowBranch(kind, slug) {
  return `cms/${SPECS[kind].collection}/${slug}`;
}

/**
 * @param {Kind} kind
 * @returns {string[]}
 */
export function pullRequestLabels(kind) {
  return [`${CMS_LABEL_PREFIX}${SUBMISSION_STATUS}`, 'submission', kind];
}

// Submitter text goes into the pull request as an inline code span, so GitHub
// renders it literally: no @mentions, no issue references or closing
// keywords, no masked links. The fence is one backtick longer than any run in
// the text, and pipes are escaped for the table cell.
/** @param {unknown} value */
function codeSpan(value) {
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text.replace(/\|/g, '\\|')}${pad}${fence}`;
}

/**
 * The rows of the pull request body's field table: each field's name and its
 * value as a code span.
 * @param {SubmissionData} data
 * @returns {[string, string][]}
 */
export function summaryRows(data) {
  /** @type {[string, string][]} */
  const rows = [];
  for (const [key, value] of Object.entries(data)) {
    if (key === 'submitterEmail' || key === 'content') continue;
    if (key === 'photos' && Array.isArray(value)) {
      const photos = value.filter(isPhoto);
      const list = photos.map((photo) => `${photo.type} ${photo.width}x${photo.height}, ${formatBytes(photo.bytes.length)}`).join('; ');
      rows.push([key, `${photos.length} (${list}), metadata stripped`]);
      continue;
    }
    const text = Array.isArray(value)
      ? value.map((v) => (isPlainObject(v) && 'url' in v ? `${v.label} <${v.url}>` : String(v))).join(', ')
      : isPlainObject(value)
        ? Object.entries(value).map(([k, v]) => `${k}=${v}`).join(', ')
        : String(value);
    const shown = text.length > 300 ? `${text.slice(0, 299).replace(/[\uD800-\uDBFF]$/, '')}…` : text;
    rows.push([key, codeSpan(shown)]);
  }
  return rows;
}

/**
 * @param {Kind} kind
 * @param {SubmissionData} data
 * @param {{ path: string, hasContact: boolean, notes?: string[] }} context
 * @returns {string}
 */
export function pullRequestBody(kind, data, { path, hasContact, notes = [] }) {
  const rows = summaryRows(data)
    .map(([key, value]) => `| ${key} | ${value} |`)
    .join('\n');
  return [
    `## ${SPECS[kind].label} submission`,
    '',
    'Submitted through the public form on chsmesh.org. Review the file below, edit it here or under **In review** in the CMS Workflow view, and merge or publish from the CMS to make it live.',
    '',
    `File: \`${path}\``,
    '',
    '| Field | Value |',
    '| --- | --- |',
    rows,
    '',
    ...(notes.length ? ['### Needs a look', '', ...notes.map((note) => `- ${note}`), ''] : []),
    '### Review checklist',
    '',
    '- [ ] Content is accurate, appropriate, and not a duplicate',
    '- [ ] Links resolve and point where they claim to',
    '- [ ] The body has no raw HTML beyond plain formatting',
    kind === 'meetup'
      ? `- [ ] Date and time are right. The form asks for Charleston time; the service stored it as ${SITE_TIME_ZONE} time with that date's UTC offset`
      : null,
    ...(kind === 'build'
      ? [
          "- [ ] Photos are the submitter's own and show the build",
          '- [ ] No photo gives away a private address: house numbers, street signs, licence plates, a recognisable view of a home',
          '- [ ] Nobody identifiable appears who has not plainly agreed to',
          '- [ ] The area, if given, is a neighborhood and not an address',
        ]
      : []),
    '- [ ] `npm run check` passes on this branch (CI runs it)',
    '',
    hasContact
      ? "Submitter contact details were posted to the moderators' channel and are deliberately not recorded here."
      : 'Submitter contact details were not forwarded (no DISCORD_WEBHOOK_URL configured); check the service logs.',
    '',
    '🤖 Opened automatically by the chsmesh.org submissions service.',
  ]
    .filter((line) => line !== null)
    .join('\n');
}
