// POST /api/submit/<kind>: the public form endpoint. Checks the request,
// takes a rate limit slot, reads and validates the payload, then either opens
// a pull request (content kinds) or forwards the offer to Discord
// (contact-only kinds).

import { KINDS, CONTACT_KINDS, SPECS, isKind, trippedHoneypot } from './specs.mjs';
import { validate } from './validate.mjs';
import { createRateLimiter, rateLimitKey } from './rate-limit.mjs';
import { errorMessage, errorStatus, isPlainObject } from './util.mjs';
import { clientIp, readJson, send } from './http.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { Kind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */

/**
 * Answer the request with `status` and `body`, handing the visitor's rate
 * limit slot back first.
 * @typedef {(status: number, body: object) => void} Refuse
 */

// Request body cap for every kind that does not set its own `maxBodyBytes`
// (only `build`, which carries photos). nginx enforces the same two limits.
const MAX_BODY_BYTES = 64 * 1024;
const HOUR_MS = 60 * 60 * 1000;
const CLIENT_LIMIT = { windowMs: HOUR_MS, max: 5 }; // accepted submissions per client per kind
// Every content submission is public on GitHub the moment its pull request
// opens, before a moderator has seen it. These two caps bound what a spammer
// with many addresses can put there: a ceiling on pull requests opened per
// hour by everyone together, and a refusal to open more while this many
// submissions are still waiting for review.
const GLOBAL_LIMIT = { windowMs: HOUR_MS, max: 20 };
const MAX_OPEN_SUBMISSIONS = 25;

const UNAVAILABLE = 'submissions are temporarily unavailable';

/**
 * The body of every 400: `error` says in one line what is wrong, and
 * `errors` lists the fields to fix, empty when editing the form would not
 * help (an unreadable body, a refused verification). Other refusals carry
 * `error` alone.
 * @param {string} error
 * @param {string[]} [errors]
 */
const badRequest = (error, errors = []) => ({ ok: false, error, errors });
const NOT_RECORDED = 'could not record the submission, please try again later';

/**
 * Build the submit route handler.
 *
 * @param {{ siteOrigin: string, githubToken: string, discordWebhookUrl: string }} config
 * @param {{ github: ReturnType<typeof import('./github.mjs').createGitHub>,
 *   discord: ReturnType<typeof import('./discord.mjs').createDiscordNotifier>,
 *   verifyTurnstile: (token: unknown, ip: string, kind: string) => Promise<boolean>,
 *   log: Pick<Console, 'log' | 'warn' | 'error'>, now: () => number }} deps
 * @returns {{ handle: (req: IncomingMessage, res: ServerResponse, kind: string | undefined) => Promise<void>, stop: () => void }}
 */
export function createSubmitHandler(config, { github, discord, verifyTurnstile, log, now }) {
  const clientLimiter = createRateLimiter({ ...CLIENT_LIMIT, now });
  const globalLimiter = createRateLimiter({ ...GLOBAL_LIMIT, now });
  const sweeper = setInterval(() => {
    clientLimiter.sweep();
    globalLimiter.sweep();
  }, HOUR_MS);
  sweeper.unref();

  // Pull requests being opened right now. They are not in GitHub's list yet, so
  // simultaneous submissions count each other toward the cap.
  let opening = 0;

  // Why the request cannot be a submission at all, as the arguments for
  // send() after `res`, or null when it may go on.
  /**
   * @param {IncomingMessage} req
   * @param {Kind} kind
   * @param {boolean} contactOnly
   * @returns {[status: number, body: object, headers?: Record<string, string>] | null}
   */
  function refusal(req, kind, contactOnly) {
    if (!contactOnly && !KINDS.includes(kind)) return [404, { ok: false, error: 'unknown submission kind' }];
    if (req.method !== 'POST') return [405, { ok: false, error: 'method not allowed' }, { allow: 'POST' }];
    const origin = req.headers.origin;
    if (config.siteOrigin && origin && origin !== config.siteOrigin) return [403, { ok: false, error: 'cross-origin submissions are not accepted' }];
    if (contactOnly ? !config.discordWebhookUrl : !config.githubToken) return [503, { ok: false, error: UNAVAILABLE }];
    return null;
  }

  /**
   * @param {ServerResponse} res
   * @param {Kind} kind
   * @param {SubmissionData} data
   * @param {{ suspect: boolean, refuse: Refuse }} options
   */
  async function forwardContact(res, kind, data, { suspect, refuse }) {
    try {
      await discord.notifyContact({ kind, data, suspect });
      // The offer's details stay out of the logs; Discord has them.
      log.log(`Forwarded ${kind} offer to the moderators' channel`);
      return send(res, 200, { ok: true });
    } catch (error) {
      log.error(`Could not forward ${kind} offer: ${errorMessage(error)}`);
      return refuse(502, { ok: false, error: NOT_RECORDED });
    }
  }

  /**
   * @param {ServerResponse} res
   * @param {Kind} kind
   * @param {{ data: SubmissionData, notes: string[] }} submission
   * @param {() => void} refundClient hands the visitor's rate limit slot back
   */
  async function openSubmission(res, kind, { data, notes }, refundClient) {
    const refundGlobal = globalLimiter.take('pr');
    if (!refundGlobal) {
      log.warn(`Refused ${kind} submission: ${GLOBAL_LIMIT.max} pull requests already opened this hour`);
      refundClient();
      return send(res, 503, { ok: false, error: 'we are receiving a lot of submissions right now, please try again later' });
    }
    opening += 1;
    let opened = false;
    try {
      if ((await github.countOpenSubmissions()) + opening - 1 >= MAX_OPEN_SUBMISSIONS) {
        log.warn(`Refused ${kind} submission: ${MAX_OPEN_SUBMISSIONS} submissions are already waiting for review`);
        return send(res, 503, { ok: false, error: 'our review queue is full right now, please try again in a few days' });
      }
      const pr = await github.openPullRequest(kind, data, notes);
      opened = true;
      const notified = await discord.notifySubmission({ kind, title: pr.title, email: data.submitterEmail, prUrl: pr.url, labelled: pr.labelled });
      if (!notified) log.log(`Submission PR #${pr.number} (${kind}) from ${data.submitterEmail}`);
      return send(res, 200, { ok: true, pullRequest: pr.url });
    } catch (error) {
      // Logged for the operator; the visitor gets a generic 502.
      log.error(`Submission failed (${kind}): ${errorMessage(error)}`);
      if (!res.headersSent) send(res, 502, { ok: false, error: NOT_RECORDED });
    } finally {
      opening -= 1;
      // Nothing was published: neither the visitor nor the hourly total pays.
      if (!opened) {
        refundClient();
        refundGlobal();
      }
    }
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string | undefined} kind the last segment of the path
   */
  async function handle(req, res, kind) {
    if (!isKind(kind)) return send(res, 404, { ok: false, error: 'unknown submission kind' });
    const contactOnly = CONTACT_KINDS.includes(kind);
    const refused = refusal(req, kind, contactOnly);
    if (refused) return send(res, ...refused);

    const ip = clientIp(req);
    const limitKey = `${kind}:${rateLimitKey(ip)}`;
    // The slot is taken before anything is awaited, so simultaneous requests
    // cannot all see room, and handed back if the submission is not accepted:
    // a typo, a failed check or an outage on our side does not cost a real
    // visitor one of their submissions. nginx bounds the attempts.
    const refundClient = clientLimiter.take(limitKey);
    if (!refundClient) return send(res, 429, { ok: false, error: 'too many submissions, try again later' });
    /** @type {Refuse} */
    const refuse = (status, body) => {
      refundClient();
      return send(res, status, body);
    };

    let payload;
    try {
      payload = await readJson(req, SPECS[kind].maxBodyBytes ?? MAX_BODY_BYTES);
    } catch (error) {
      const status = errorStatus(error) ?? 400;
      return refuse(status, status === 400 ? badRequest(errorMessage(error)) : { ok: false, error: errorMessage(error) });
    }

    // validate() refuses a body that is not an object too, but checking here
    // spares Cloudflare a siteverify call for a request that cannot succeed.
    if (!isPlainObject(payload)) return refuse(400, badRequest('body must be a JSON object'));

    // Honeypot: the real form never fills the trap field (HONEYPOT_FIELD in
    // specs.mjs); bots do. Pretend success.
    // A contact-only offer has no other record and its form is all identity
    // fields a browser may autofill, so it is delivered flagged instead.
    const honeypot = trippedHoneypot(payload);
    if (honeypot && !contactOnly) {
      log.log(`Dropped honeypot submission (${kind}) from ${ip}`);
      return send(res, 200, { ok: true });
    }
    // The form sends the widget token as `turnstileToken`; accept Cloudflare's
    // default field name too for anyone posting the raw form encoding.
    if (!(await verifyTurnstile(payload.turnstileToken ?? payload['cf-turnstile-response'], ip, kind))) {
      return refuse(400, badRequest('verification failed, please retry'));
    }

    const { ok, errors, notes, data } = validate(kind, payload);
    if (!ok) return refuse(400, badRequest('some fields need fixing', errors));

    if (contactOnly) return forwardContact(res, kind, data, { suspect: honeypot, refuse });
    return openSubmission(res, kind, { data, notes }, refundClient);
  }

  return { handle, stop: () => clearInterval(sweeper) };
}
