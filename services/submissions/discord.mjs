// Discord notices to the moderators' private channel. The webhook bodies
// (submissionNotice, contactNotice) are pure; createDiscordNotifier() posts
// them through an injected fetch.

import { SPECS } from './specs.mjs';
import { pullRequestLabels } from './pull-request.mjs';
import { UPSTREAM_TIMEOUT_MS } from './http.mjs';
import { errorMessage } from './util.mjs';

/** @import { Kind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */

/**
 * What the moderators are told about a content submission. `title` and
 * `email` are the submitter's text and are escaped before posting.
 * `prUrl` is null when GitHub's answer did not include it.
 * @typedef {{ kind: Kind, title: unknown, email: unknown, prUrl: string | null, labelled: boolean }} SubmissionNoticeInput
 */

// A contact-only offer's webhook call gives up sooner than other upstream
// calls: answer 502 ourselves rather than let nginx time out on a request
// Discord may still complete, which invites a duplicate retry.
const CONTACT_TIMEOUT_MS = 10_000;

// Discord caps an embed field value at 1024 characters and a title at 256.
const DISCORD_FIELD_MAX = 1024;
const DISCORD_TITLE_MAX = 256;

// Embed field values render Discord markdown. Escape it so submitter text
// shows as typed and cannot pose as a masked link ("[Verify](https://evil)").
/**
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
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
 * @param {SubmissionNoticeInput} notice
 */
export function submissionNotice({ kind, title, email, prUrl, labelled }) {
  const prefix = `New ${SPECS[kind].label.toLowerCase()} submission: `;
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${prefix}${discordText(title, DISCORD_TITLE_MAX - prefix.length)}`,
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
 * @param {Kind} kind
 * @param {SubmissionData} data
 * @param {{ suspect?: boolean }} [options]
 */
export function contactNotice(kind, data, { suspect = false } = {}) {
  const spec = SPECS[kind];
  if (!spec?.contactOnly) throw new Error(`${kind} is not a contact-only kind`);
  const fields = Object.entries(spec.contactLabels ?? {})
    .filter(([key]) => data[key] !== undefined)
    .map(([key, name]) => ({ name, value: discordText(data[key]) }));
  const title = `${suspect ? 'Possible spam - ' : ''}${spec.label}: ${discordText(data.area ?? data.name)}`;
  return {
    // Submitter text must never ping anyone in the moderators' channel.
    allowed_mentions: { parse: [] },
    embeds: [{ title: title.slice(0, DISCORD_TITLE_MAX), fields }],
  };
}

/**
 * @param {{ webhookUrl: string, fetch: typeof globalThis.fetch, log: Pick<Console, 'error'> }} options
 */
export function createDiscordNotifier({ webhookUrl, fetch, log }) {
  /**
   * @param {object} body
   * @param {number} timeoutMs
   */
  const post = (body, timeoutMs) =>
    fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

  return {
    /**
     * Announce a content submission's pull request. Resolves false when no
     * webhook is configured, Discord refused it, or the call failed or timed
     * out; it never rejects. The pull request is the record either way.
     * @param {SubmissionNoticeInput} notice
     * @returns {Promise<boolean>}
     */
    async notifySubmission({ kind, title, email, prUrl, labelled }) {
      if (!webhookUrl) return false;
      try {
        const res = await post(submissionNotice({ kind, title, email, prUrl, labelled }), UPSTREAM_TIMEOUT_MS);
        if (!res.ok) log.error(`Discord webhook responded ${res.status}`);
        return res.ok;
      } catch (error) {
        log.error(`Discord notification failed: ${errorMessage(error)}`);
        return false;
      }
    },

    // Contact-only kinds have no pull request to fall back on: the Discord
    // message is the only record, so a failed delivery must fail the request.
    /**
     * @param {Kind} kind
     * @param {SubmissionData} data
     * @param {{ suspect?: boolean }} [options]
     * @returns {Promise<void>}
     */
    async notifyContact(kind, data, { suspect = false } = {}) {
      const res = await post(contactNotice(kind, data, { suspect }), CONTACT_TIMEOUT_MS);
      if (!res.ok) throw new Error(`Discord webhook responded ${res.status}`);
    },
  };
}
