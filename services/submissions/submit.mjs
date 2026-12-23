// POST /api/submit/<kind>: the public form endpoint. Checks the request,
// takes a rate limit slot, reads and validates the payload, then either opens
// a pull request (content kinds) or forwards the offer to Discord
// (contact-only kinds).

import { SPECS, isContactKind, isKind, trippedHoneypot } from './specs.mjs';
import { validate } from './validate.mjs';
import { createRateLimiter, rateLimitKey } from './rate-limit.mjs';
import { UpstreamError, errorDetail, isPlainObject } from './util.mjs';
import { RequestBodyError, clientIp, readJson, sendJson } from './http.mjs';

/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { ContactKind, ContentKind, Kind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */
/** @import { TurnstileOutcome } from './turnstile.mjs' */

/**
 * Hand the visitor's rate limit slot back, then answer the request with
 * `status` and `body`. Every refusal after the slot is taken goes through
 * this; the slot is handed back at most once however often it is called.
 * @typedef {(status: number, body: ErrorBody) => void} RefundAndSend
 */

/**
 * The body of every refusal; badRequestBody() says what a 400's holds.
 * @typedef {{ ok: false, error: string, errors?: string[] }} ErrorBody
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
const VERIFICATION_UNAVAILABLE = 'could not reach the verification service, please try again later';
const NOT_RECORDED = 'could not record the submission, please try again later';

/**
 * The body of every 400: `error` says in one line what is wrong, and
 * `errors` lists the fields to fix, empty when editing the form would not
 * help (an unreadable body, a refused verification). Other refusals carry
 * `error` alone.
 * @param {string} error
 * @param {string[]} [errors]
 * @returns {ErrorBody}
 */
const badRequestBody = (error, errors = []) => ({ ok: false, error, errors });

/**
 * Build the submit route handler. `siteOrigin` is readConfig()'s. The github
 * and discord clients hold the secrets and say whether they are configured,
 * so the handler never sees a token or webhook URL.
 *
 * @param {{ siteOrigin: string,
 *   github: ReturnType<typeof import('./github.mjs').createGitHubClient>,
 *   discord: ReturnType<typeof import('./discord.mjs').createDiscordNotifier>,
 *   verifyTurnstile: (token: unknown, ip: string, kind: Kind) => Promise<TurnstileOutcome>,
 *   log: Pick<Console, 'log' | 'warn' | 'error'>, now: () => number }} options
 * @returns {{ handle: (req: IncomingMessage, res: ServerResponse, kind: string | undefined) => Promise<void>, stop: () => void }}
 */
export function createSubmitHandler({ siteOrigin, github, discord, verifyTurnstile, log, now }) {
  const clientLimiter = createRateLimiter({ ...CLIENT_LIMIT, now });
  const globalLimiter = createRateLimiter({ ...GLOBAL_LIMIT, now });
  const sweeper = setInterval(() => {
    clientLimiter.sweep();
    globalLimiter.sweep();
  }, HOUR_MS);
  sweeper.unref();

  // Pull requests being opened right now. They are not in GitHub's list yet, so
  // simultaneous submissions count each other toward the cap. A submission
  // leaves this count once openPullRequest() settles, not after the Discord
  // notice, since by then GitHub lists its pull request.
  let opening = 0;

  /**
   * Why the request cannot be a submission at all, as the arguments for
   * sendJson() after `res`, or null when it may go on. Checked before a rate
   * limit slot is taken.
   * @param {IncomingMessage} req
   * @param {Kind} kind
   * @returns {[status: number, body: object, headers?: Record<string, string>] | null}
   */
  function preflightError(req, kind) {
    if (req.method !== 'POST') return [405, { ok: false, error: 'method not allowed' }, { allow: 'POST' }];
    const origin = req.headers.origin;
    // Deliberately lets through a request with no Origin header. Browsers
    // send one on every cross-site POST, so this stops another site's form;
    // a client that omits it is not a browser (curl, a script, a monitor),
    // and Turnstile, which every submission must pass, is what stops those.
    if (siteOrigin && origin && origin !== siteOrigin) return [403, { ok: false, error: 'cross-origin submissions are not accepted' }];
    if (!(isContactKind(kind) ? discord : github).configured) return [503, { ok: false, error: UNAVAILABLE }];
    return null;
  }

  /**
   * @param {ServerResponse} res
   * @param {ContactKind} kind
   * @param {SubmissionData} data
   * @param {{ suspect: boolean, refundAndSend: RefundAndSend }} options
   */
  async function forwardContact(res, kind, data, { suspect, refundAndSend }) {
    try {
      await discord.notifyContact({ kind, data, suspect });
    } catch (error) {
      // Only Discord failing is an outage. Anything else is a bug, for
      // handle() to refund and server.mjs to log and answer 500.
      if (!(error instanceof UpstreamError)) throw error;
      log.error(`Could not forward ${kind} offer: ${errorDetail(error)}`);
      return refundAndSend(502, { ok: false, error: NOT_RECORDED });
    }
    // The offer's details stay out of the logs; Discord has them.
    log.log(`Forwarded ${kind} offer to the moderators' channel`);
    return sendJson(res, 200, { ok: true });
  }

  /**
   * @param {ServerResponse} res
   * @param {ContentKind} kind
   * @param {{ data: SubmissionData, notes: string[] }} submission
   * @param {{ refundAndSend: RefundAndSend }} options
   */
  async function openSubmission(res, kind, { data, notes }, { refundAndSend }) {
    // Every content kind's spec requires both (helpers.test.mjs holds SPECS
    // to it), so validate() has already checked them; read them once here
    // and pass them on typed.
    const { title, submitterEmail: email } = data;
    if (typeof title !== 'string' || typeof email !== 'string') {
      log.error(`Refused ${kind} submission: its spec lets title or submitterEmail be left out`);
      return refundAndSend(500, { ok: false, error: 'internal error' });
    }
    const refundGlobal = globalLimiter.take('pr');
    if (!refundGlobal) {
      log.warn(`Refused ${kind} submission: ${GLOBAL_LIMIT.max} pull requests already opened this hour`);
      return refundAndSend(503, { ok: false, error: 'we are receiving a lot of submissions right now, please try again later' });
    }
    /**
     * Refuse without having published anything: neither the visitor nor the
     * hourly total pays.
     * @type {RefundAndSend}
     */
    const refundAllAndSend = (status, body) => {
      refundGlobal();
      refundAndSend(status, body);
    };
    // The others in flight are read before GitHub's list is asked for, not
    // after: one that finishes while the list is fetched may be missing from
    // that list and would then be counted nowhere. Each one counted here is
    // either still unlisted or counted twice, which errs towards refusing.
    const othersInFlight = opening;
    opening += 1;
    let pr;
    try {
      if ((await github.countOpenSubmissions()) + othersInFlight >= MAX_OPEN_SUBMISSIONS) {
        log.warn(`Refused ${kind} submission: ${MAX_OPEN_SUBMISSIONS} submissions are already waiting for review`);
        return refundAllAndSend(503, { ok: false, error: 'our review queue is full right now, please try again in a few days' });
      }
      pr = await github.openPullRequest(kind, data, { title, notes });
    } catch (error) {
      // GitHub failing is an outage: logged for the operator, and the visitor
      // gets a generic 502. Anything else (building the file or the pull
      // request body, say) is a bug: nothing was published, so the hourly
      // slot goes back here, the visitor's in handle(), and server.mjs logs
      // it with its stack and answers 500.
      if (!(error instanceof UpstreamError)) {
        refundGlobal();
        throw error;
      }
      log.error(`Submission failed (${kind}): ${errorDetail(error)}`);
      return refundAllAndSend(502, { ok: false, error: NOT_RECORDED });
    } finally {
      opening -= 1;
    }
    // The pull request is public now, so the submission counts against
    // both limits whatever happens next. notifySubmission never rejects.
    const notified = await discord.notifySubmission({ kind, title, email, prUrl: pr.url, labelled: pr.labelled });
    if (!notified) {
      // The only record of the email that ties it to the pull request.
      const where = pr.url ?? (pr.number !== null ? `PR #${pr.number}` : 'GitHub sent no pull request URL or number; look among the open pull requests');
      log.log(`Submission (${kind}) from ${email}: ${where}`);
    }
    // `pullRequest` is left out, not sent as null, when GitHub's answer had no URL.
    return sendJson(res, 200, { ok: true, ...(pr.url ? { pullRequest: pr.url } : {}) });
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string | undefined} kind the last segment of the path
   */
  async function handle(req, res, kind) {
    if (!isKind(kind)) return sendJson(res, 404, { ok: false, error: 'unknown submission kind' });
    const preflight = preflightError(req, kind);
    if (preflight) return sendJson(res, ...preflight);

    const ip = clientIp(req);
    const limitKey = `${kind}:${rateLimitKey(ip)}`;
    // The slot is taken before anything is awaited, so simultaneous requests
    // cannot all see room, and handed back if the submission is not accepted:
    // a typo, a failed check or an outage on our side does not cost a real
    // visitor one of their submissions. nginx bounds the attempts.
    const refundClient = clientLimiter.take(limitKey);
    if (!refundClient) return sendJson(res, 429, { ok: false, error: 'too many submissions, try again later' });
    try {
      return await accept(req, res, kind, { ip, refundClient });
    } catch (error) {
      // A bug anywhere past this point (reading the body, Turnstile, an image
      // parser, building the pull request) is not the visitor's doing: hand
      // the slot back and let server.mjs log it and answer 500. A refund
      // already made is not made twice.
      refundClient();
      throw error;
    }
  }

  /**
   * Everything after the visitor's rate limit slot is taken: read, check and
   * deliver the submission. Every refusal hands the slot back; a throw is a
   * bug, which handle() refunds.
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {Kind} kind
   * @param {{ ip: string, refundClient: () => void }} slot
   */
  async function accept(req, res, kind, { ip, refundClient }) {
    /** @type {RefundAndSend} */
    const refundAndSend = (status, body) => {
      refundClient();
      sendJson(res, status, body);
    };

    let payload;
    try {
      payload = await readJson(req, SPECS[kind].maxBodyBytes ?? MAX_BODY_BYTES);
    } catch (error) {
      // readJson rejects only with a RequestBodyError, whose status and
      // message are meant for the client. Anything else is a bug, for
      // handle() to refund and server.mjs to log and answer 500.
      if (!(error instanceof RequestBodyError)) throw error;
      const { status, message } = error;
      return refundAndSend(status, status === 400 ? badRequestBody(message) : { ok: false, error: message });
    }

    // Before the siteverify call, so a request that cannot succeed costs
    // Cloudflare nothing; trippedHoneypot() and validate() rely on it.
    if (!isPlainObject(payload)) return refundAndSend(400, badRequestBody('body must be a JSON object'));

    // Honeypot: the real form never fills the trap field (HONEYPOT_FIELD in
    // specs.mjs); bots do. Pretend success.
    // A contact-only offer has no other record and its form is all identity
    // fields a browser may autofill, so it is delivered flagged instead.
    const honeypot = trippedHoneypot(payload);
    if (honeypot && !isContactKind(kind)) {
      log.log(`Dropped honeypot submission (${kind}) from ${ip}`);
      return sendJson(res, 200, { ok: true });
    }
    const verification = await verifyTurnstile(payload.turnstileToken, ip, kind);
    // Cloudflare being unreachable is an outage on our side, answered like
    // any other; only a refused token is the visitor's to retry.
    if (verification === 'unavailable') return refundAndSend(502, { ok: false, error: VERIFICATION_UNAVAILABLE });
    if (verification === 'rejected') return refundAndSend(400, badRequestBody('verification failed, please retry'));

    const { ok, errors, notes, data } = validate(kind, payload);
    if (!ok) return refundAndSend(400, badRequestBody('some fields need fixing', errors));

    if (isContactKind(kind)) return forwardContact(res, kind, data, { suspect: honeypot, refundAndSend });
    return openSubmission(res, kind, { data, notes }, { refundAndSend });
  }

  return { handle, stop: () => clearInterval(sweeper) };
}
