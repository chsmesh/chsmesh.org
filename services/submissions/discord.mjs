// Discord webhook bodies for the moderators' channel. Pure, no I/O.

import { SPECS } from './specs.mjs';
import { pullRequestLabels } from './pull-request.mjs';

// Discord caps an embed field value at 1024 characters and a title at 256.
const DISCORD_FIELD_MAX = 1024;

// Embed field values render Discord markdown. Escape it so submitter text
// shows as typed and cannot pose as a masked link ("[Verify](https://evil)").
function discordText(value, max = DISCORD_FIELD_MAX) {
  const escaped = String(value).replace(/[\\`*_~|[\]()<>]/g, '\\$&');
  if (escaped.length <= max) return escaped;
  // Do not end on half an escape or half a surrogate pair.
  return `${escaped.slice(0, max - 1).replace(/(\\|[\uD800-\uDBFF])$/, '')}…`;
}

/**
 * Build the Discord webhook body announcing a content submission's pull
 * request. The title and email are the submitter's text, so they are escaped
 * and can never mention anyone.
 */
export function submissionNotice({ kind, title, email, prUrl, labelled }) {
  const prefix = `New ${SPECS[kind].label.toLowerCase()} submission: `;
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${prefix}${discordText(title, 256 - prefix.length)}`,
        url: prUrl,
        fields: [
          { name: 'Pull request', value: prUrl },
          { name: 'Submitter email', value: discordText(email) },
          ...(labelled
            ? []
            : [{ name: 'Not in the CMS', value: `Labelling failed. Add the \`${pullRequestLabels(kind)[0]}\` label on GitHub to show it under In review.` }]),
        ],
      },
    ],
  };
}

/**
 * Build the Discord webhook body for a contact-only submission. Everything the
 * submitter typed goes to the private channel and nowhere else.
 *
 * `suspect` marks an offer that tripped the honeypot. Unlike content
 * submissions it is still delivered, flagged, because nothing else records it.
 */
export function contactNotice(kind, data, { suspect = false } = {}) {
  const spec = SPECS[kind];
  if (!spec?.contactOnly) throw new Error(`${kind} is not a contact-only kind`);
  const fields = Object.entries(spec.contactLabels)
    .filter(([key]) => data[key] !== undefined)
    .map(([key, name]) => ({ name, value: discordText(data[key]) }));
  const title = `${suspect ? 'Possible spam - ' : ''}${spec.label}: ${discordText(data.area ?? data.name)}`;
  return {
    // Submitter text must never ping anyone in the moderators' channel.
    allowed_mentions: { parse: [] },
    embeds: [{ title: title.slice(0, 256), fields }],
  };
}
