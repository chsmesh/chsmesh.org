// Discord notices to the moderators' private channel. The webhook bodies
// (submissionNotice, contactNotice) are pure; createDiscordNotifier() posts
// them through an injected fetch.

import { SPECS } from './specs.mjs';
import { CMS_STATUS_LABEL } from './pull-request.mjs';
import { UPSTREAM_TIMEOUT_MS } from './http.mjs';
import { UpstreamError, errorDetail, truncate } from './util.mjs';

/** @import { ContactKind, ContentKind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */

/**
 * What the moderators are told about a content submission. `title` and
 * `email` are the submitter's text and are escaped before posting.
 * `prUrl` is null when GitHub's answer did not include it.
 * @typedef {{ kind: ContentKind, title: string, email: string, prUrl: string | null, labelled: boolean }} SubmissionNoticeInput
 */

/**
 * What the moderators are told about a contact-only offer: everything the
 * submitter sent. `suspect` marks an offer that tripped the honeypot.
 * @typedef {{ kind: ContactKind, data: SubmissionData, suspect?: boolean }} ContactNoticeInput
 */

/**
 * The webhook body: one embed, and no mentions. Discord refuses the whole
 * message when a field value is empty or not a string.
 * @typedef {{ name: string, value: string }} EmbedField
 * @typedef {{ allowed_mentions: { parse: [] }, embeds: [{ title: string, url?: string, fields: EmbedField[] }] }} WebhookBody
 */

// A contact-only offer's webhook call gives up sooner than other upstream
// calls: answer 502 ourselves rather than let nginx time out on a request
// Discord may still complete, which invites a duplicate retry.
const CONTACT_TIMEOUT_MS = 10_000;

// Discord caps an embed field value at 1024 characters and a title at 256.
const DISCORD_FIELD_MAX = 1024;
const DISCORD_TITLE_MAX = 256;

const NO_PR_URL = 'GitHub did not return the pull request URL; look for it among the open pull requests.';

/**
 * Submitter text for an embed, at most `max` characters. Embed text renders
 * Discord markdown, so it is escaped to show as typed and so it cannot pose
 * as a masked link ("[Verify](https://evil)"). A cut never ends on half an
 * escape or half a surrogate pair.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
function discordText(value, max = DISCORD_FIELD_MAX) {
  const cut = truncate(String(value).replace(/[\\`*_~|[\]()<>]/g, '\\$&'), max);
  // Escapes come in pairs, so an odd run of backslashes before the ellipsis
  // ends in half of one.
  const backslashes = /\\*(?=…$)/.exec(cut)?.[0].length ?? 0;
  return backslashes % 2 ? `${cut.slice(0, -2)}…` : cut;
}

/**
 * Build the Discord webhook body announcing a content submission's pull
 * request. The title and email are the submitter's text, so they are escaped
 * and can never mention anyone.
 * @param {SubmissionNoticeInput} notice
 * @returns {WebhookBody}
 */
export function submissionNotice({ kind, title, email, prUrl, labelled }) {
  const prefix = `New ${SPECS[kind].label.toLowerCase()} submission: `;
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${prefix}${discordText(title, DISCORD_TITLE_MAX - prefix.length)}`,
        ...(prUrl ? { url: prUrl } : {}),
        fields: [
          { name: 'Pull request', value: prUrl ?? NO_PR_URL },
          { name: 'Submitter email', value: discordText(email) },
          ...(labelled ? [] : [{ name: 'Not in the CMS', value: `Labelling failed. Add the \`${CMS_STATUS_LABEL}\` label on GitHub to show it under In review.` }]),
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
 * @param {ContactNoticeInput} notice
 * @returns {WebhookBody}
 */
export function contactNotice({ kind, data, suspect = false }) {
  const spec = SPECS[kind];
  const fields = Object.entries(spec.contactLabels)
    .filter(([key]) => data[key] !== undefined)
    .map(([key, name]) => ({ name, value: discordText(data[key]) }));
  const prefix = `${suspect ? 'Possible spam - ' : ''}${spec.label}: `;
  return {
    // Submitter text must never ping anyone in the moderators' channel.
    allowed_mentions: { parse: [] },
    embeds: [{ title: `${prefix}${discordText(data[spec.contactTitle], DISCORD_TITLE_MAX - prefix.length)}`, fields }],
  };
}

/**
 * The Discord client the submit handler uses. `configured` says whether a
 * webhook is set: without one a content submission's notice is skipped and a
 * contact-only offer cannot be delivered.
 * @param {{ webhookUrl: string, fetch: typeof globalThis.fetch, log: Pick<Console, 'error'> }} options
 */
export function createDiscordNotifier({ webhookUrl, fetch, log }) {
  /**
   * @param {WebhookBody} body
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
    configured: Boolean(webhookUrl),

    /**
     * Announce a content submission's pull request. Resolves false when no
     * webhook is configured, Discord refused it, or the call failed or timed
     * out; it never rejects. The pull request is the record either way.
     * @param {SubmissionNoticeInput} notice
     * @returns {Promise<boolean>}
     */
    async notifySubmission(notice) {
      if (!webhookUrl) return false;
      try {
        const res = await post(submissionNotice(notice), UPSTREAM_TIMEOUT_MS);
        if (!res.ok) log.error(`Discord webhook responded ${res.status}`);
        return res.ok;
      } catch (error) {
        log.error(`Discord notification failed: ${errorDetail(error)}`);
        return false;
      }
    },

    /**
     * Forward a contact-only offer. Contact-only kinds have no pull request to
     * fall back on: the Discord message is the only record, so a failed
     * delivery rejects with an UpstreamError and fails the request. A missing
     * webhook rejects with a plain Error: submit.mjs checks `configured`
     * first, so reaching the call without one is a bug.
     * @param {ContactNoticeInput} notice
     * @returns {Promise<void>}
     */
    async notifyContact(notice) {
      if (!webhookUrl) throw new Error('Discord webhook is not configured');
      // Built outside the try: a fault in the notice is a bug, not an outage.
      const body = contactNotice(notice);
      let res;
      try {
        res = await post(body, CONTACT_TIMEOUT_MS);
      } catch (error) {
        throw new UpstreamError('Discord webhook call failed', { cause: error });
      }
      if (!res.ok) throw new UpstreamError(`Discord webhook responded ${res.status}`);
    },
  };
}
