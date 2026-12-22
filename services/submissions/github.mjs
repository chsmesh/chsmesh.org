// GitHub side of a content submission: the REST API client, and opening a
// pull request on a CMS workflow branch. Every call goes through the
// injected `fetch`, so the tests run it against a stub.

import crypto from 'node:crypto';
import { zonedDate } from './time-zone.mjs';
import { SPECS } from './specs.mjs';
import { buildFile, slugify } from './content-file.mjs';
import { isSubmissionTitle, pullRequestBody, pullRequestLabels, pullRequestTitle, workflowBranch } from './pull-request.mjs';
import { UPSTREAM_TIMEOUT_MS } from './http.mjs';
import { errorMessage, isPlainObject } from './util.mjs';

/** @import { ContentKind } from './specs.mjs' */
/** @import { SubmissionData } from './validate.mjs' */
/** @import { ContentFile } from './content-file.mjs' */

export const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
// Open pull requests are counted from one page of this size, the most GitHub
// returns at once.
const OPEN_PULLS_PAGE = 100;
// A failed label is retried once: the label is what puts the entry in the
// CMS Workflow view.
const LABEL_ATTEMPTS = 2;

/**
 * A GitHub call that GitHub answered with an error. `status` is GitHub's
 * response status, never one to pass on to the visitor.
 */
class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/**
 * The `sha` of a Git object in a GitHub response. A response without one
 * throws, like any other failed call, rather than send `undefined` on to
 * the next call.
 * @param {unknown} value
 * @param {string} what
 * @returns {string}
 */
function shaOf(value, what) {
  if (isPlainObject(value) && typeof value.sha === 'string') return value.sha;
  throw new Error(`GitHub returned no sha for ${what}`);
}

/**
 * The number and URL of the pull request GitHub says it opened, null for
 * either one the answer leaves out. It does not throw: by the time this is
 * read the pull request exists and is public, so the submission counts as
 * made (and against the rate limits) whatever the answer looked like.
 * @param {unknown} value
 * @returns {{ number: number | null, url: string | null }}
 */
function openedPullRequest(value) {
  /** @type {Record<string, unknown>} */
  const fields = isPlainObject(value) ? value : {};
  return {
    number: typeof fields.number === 'number' ? fields.number : null,
    url: typeof fields.html_url === 'string' ? fields.html_url : null,
  };
}

/**
 * The GitHub client the submit handler uses. `configured` says whether a
 * token is set, without which no pull request can be opened. `now` is the
 * clock that dates entries.
 * @param {{ token: string, repo: string, baseBranch: string,
 *   fetch: typeof globalThis.fetch, log: Pick<Console, 'error'>, now?: () => number }} options
 */
export function createGitHubClient({ token, repo, baseBranch, fetch, log, now = Date.now }) {
  const repoPath = `/repos/${repo}`;
  const baseRef = encodeURIComponent(baseBranch);

  /**
   * One REST call. A GET answered 404 is null; any other error status throws
   * a GitHubError. Every failure, a timeout or an unreadable answer too, says
   * which call failed.
   * @param {string} path
   * @param {{ method?: string, body?: unknown }} [options]
   * @returns {Promise<unknown>}
   */
  async function request(path, { method = 'GET', body } = {}) {
    try {
      return await fetchGitHub(path, method, body);
    } catch (error) {
      if (error instanceof GitHubError) throw error;
      throw new Error(`GitHub ${method} ${path} failed: ${errorMessage(error)}`, { cause: error });
    }
  }

  /**
   * The bare call behind request(): the fetch, its headers and the status
   * rules. Use request(), which says which call failed.
   * @param {string} path
   * @param {string} method
   * @param {unknown} body
   * @returns {Promise<unknown>}
   */
  async function fetchGitHub(path, method, body) {
    const res = await fetch(`${GITHUB_API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': GITHUB_API_VERSION,
        'user-agent': 'chsmesh-submissions',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw new GitHubError(`GitHub ${method} ${path} responded ${res.status}: ${text}`, res.status);
    }
    return res.status === 204 ? null : res.json();
  }

  /**
   * Write the entry and its attachments (photos) to `branch` as one commit on
   * top of `baseSha`, through the Git data API: the contents API takes one
   * file per commit and would leave a half-written entry if a later upload
   * failed.
   * @param {string} branch
   * @param {string} baseSha
   * @param {ContentFile} file
   * @param {string} message
   */
  async function commitWithAttachments(branch, baseSha, file, message) {
    const { attachments } = file;
    const [baseCommit, ...blobs] = await Promise.all([
      request(`${repoPath}/git/commits/${baseSha}`),
      ...attachments.map((attachment) =>
        request(`${repoPath}/git/blobs`, { method: 'POST', body: { content: attachment.bytes.toString('base64'), encoding: 'base64' } })
      ),
    ]);
    if (!baseCommit) throw new Error(`base commit ${baseSha} not found`);
    const tree = await request(`${repoPath}/git/trees`, {
      method: 'POST',
      body: {
        base_tree: shaOf(isPlainObject(baseCommit) ? baseCommit.tree : undefined, `the tree of ${baseSha}`),
        tree: [
          { path: file.path, mode: '100644', type: 'blob', content: file.content },
          ...attachments.map((attachment, index) => ({ path: attachment.path, mode: '100644', type: 'blob', sha: shaOf(blobs[index], attachment.path) })),
        ],
      },
    });
    const commit = await request(`${repoPath}/git/commits`, { method: 'POST', body: { message, tree: shaOf(tree, 'the new tree'), parents: [baseSha] } });
    await request(`${repoPath}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: shaOf(commit, 'the new commit') } });
  }

  /**
   * How many public submissions are waiting for review. Read from GitHub so
   * the figure survives a restart, and recognised by the title this service
   * gives its pull requests rather than by label: labelling can fail, and an
   * unlabelled submission is still public. A count that cannot be read
   * throws, so the submission is refused rather than let past the cap.
   * @returns {Promise<number>}
   */
  async function countOpenSubmissions() {
    const open = await request(`${repoPath}/pulls?state=open&base=${baseRef}&per_page=${OPEN_PULLS_PAGE}`);
    if (!Array.isArray(open)) throw new Error('could not list open pull requests');
    return open.filter((pr) => isPlainObject(pr) && isSubmissionTitle(pr.title)).length;
  }

  /**
   * Is `slug` free, and what is the base branch's commit? The CMS ties a
   * branch to its entry by slug, so the slug must be free both on the base
   * branch and among open workflow branches (another pending submission or
   * CMS draft with the same title). Photos are named after the slug too. The
   * commit would silently replace a file already at one of those paths (an
   * editor's upload, say), so a taken photo name moves the slug the same way
   * a taken entry name does. Each path is asked for by name (at most six): a
   * directory listing stops at 1000 entries and would miss a collision in a
   * large gallery.
   * @param {ContentKind} kind
   * @param {SubmissionData} data
   * @param {string} slug
   * @param {string} today
   * @returns {Promise<{ baseSha: string, taken: boolean }>}
   */
  async function probeSlug(kind, data, slug, today) {
    const probe = buildFile(kind, data, { slug, today });
    const [existingFile, existingBranch, base, ...existingPhotos] = await Promise.all([
      request(`${repoPath}/contents/${probe.path}?ref=${baseRef}`),
      request(`${repoPath}/git/ref/heads/${workflowBranch(kind, slug)}`),
      request(`${repoPath}/git/ref/heads/${baseRef}`),
      ...probe.attachments.map((attachment) => request(`${repoPath}/contents/${attachment.path}?ref=${baseRef}`)),
    ]);
    if (!base) throw new Error(`base branch ${baseBranch} not found`);
    const baseSha = shaOf(isPlainObject(base) ? base.object : undefined, `base branch ${baseBranch}`);
    return { baseSha, taken: Boolean(existingFile || existingBranch || existingPhotos.some(Boolean)) };
  }

  /**
   * Create the workflow branch for `wanted`, or for `suffixed` when the probe
   * found `wanted` taken or the branch turns out to exist already. Returns
   * the slug the branch was created for.
   * @param {ContentKind} kind
   * @param {{ wanted: string, suffixed: string, taken: boolean }} slugs
   * @param {string} baseSha
   * @returns {Promise<string>}
   */
  async function createWorkflowBranch(kind, { wanted, suffixed, taken }, baseSha) {
    /** @param {string} slug */
    const createBranch = (slug) => request(`${repoPath}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${workflowBranch(kind, slug)}`, sha: baseSha } });
    if (taken) {
      await createBranch(suffixed);
      return suffixed;
    }
    try {
      await createBranch(wanted);
      return wanted;
    } catch (error) {
      // 422: a simultaneous submission with the same title took the slug
      // between the probe and now.
      if (!(error instanceof GitHubError && error.status === 422)) throw error;
      await createBranch(suffixed);
      return suffixed;
    }
  }

  /**
   * Commit the file to `branch` and open its pull request. On any failure the
   * branch is deleted: a branch without a pull request in the CMS's namespace
   * would reserve the slug and could collide with an editor's draft.
   * @param {ContentKind} kind
   * @param {SubmissionData} data
   * @param {{ title: string, notes: string[], discordConfigured: boolean }} review
   * @param {{ file: ContentFile, branch: string, baseSha: string, slug: string }} target
   */
  async function commitAndOpen(kind, data, { title, notes, discordConfigured }, { file, branch, baseSha, slug }) {
    try {
      const message = `content(${SPECS[kind].collection}): add ${slug} from public submission`;
      if (file.attachments.length) {
        await commitWithAttachments(branch, baseSha, file, message);
      } else {
        await request(`${repoPath}/contents/${file.path}`, {
          method: 'PUT',
          body: { message, content: Buffer.from(file.content, 'utf8').toString('base64'), branch },
        });
      }
      return await request(`${repoPath}/pulls`, {
        method: 'POST',
        body: {
          title: pullRequestTitle(kind, title),
          head: branch,
          base: baseBranch,
          body: pullRequestBody(kind, data, { path: file.path, discordConfigured, notes }),
        },
      });
    } catch (error) {
      await request(`${repoPath}/git/refs/heads/${branch}`, { method: 'DELETE' }).catch((cleanup) =>
        log.error(`Could not delete orphaned branch ${branch}: ${errorMessage(cleanup)}`)
      );
      throw error;
    }
  }

  /**
   * Add the CMS status labels. A failure is logged, not thrown: the pull
   * request is open and public either way, and the Discord notice tells the
   * moderators to add the label by hand when this returns false.
   * @param {ContentKind} kind
   * @param {number} number
   * @returns {Promise<boolean>}
   */
  async function labelPullRequest(kind, number) {
    for (let attempt = 1; attempt <= LABEL_ATTEMPTS; attempt++) {
      try {
        await request(`${repoPath}/issues/${number}/labels`, { method: 'POST', body: { labels: pullRequestLabels(kind) } });
        return true;
      } catch (error) {
        log.error(`Could not label PR #${number} (attempt ${attempt}); it will not appear in the CMS Workflow view: ${errorMessage(error)}`);
      }
    }
    return false;
  }

  /**
   * Open the pull request for a validated content submission. `title` is the
   * entry's title (data.title, read as text); `notes` are what the reviewer
   * should look at; `discordConfigured` says whether a Discord webhook is
   * set, so the submitter's details will be sent there (after the pull
   * request opens), which the pull request body mentions.
   *
   * Resolves once the pull request is open. `url` and `number` are null when
   * GitHub's answer left them out: the pull request exists all the same.
   * `labelled` says whether the CMS status labels were added.
   * @param {ContentKind} kind
   * @param {SubmissionData} data
   * @param {{ title: string, notes?: string[], discordConfigured: boolean }} review
   * @returns {Promise<{ url: string | null, number: number | null, labelled: boolean }>}
   */
  async function openPullRequest(kind, data, { title, notes = [], discordConfigured }) {
    const today = zonedDate(now());
    const wanted = slugify(title);
    const suffixed = `${wanted}-${crypto.randomBytes(3).toString('hex')}`;
    const { baseSha, taken } = await probeSlug(kind, data, wanted, today);
    const slug = await createWorkflowBranch(kind, { wanted, suffixed, taken }, baseSha);
    const file = buildFile(kind, data, { slug, today });
    const pr = openedPullRequest(await commitAndOpen(kind, data, { title, notes, discordConfigured }, { file, branch: workflowBranch(kind, slug), baseSha, slug }));
    // Without a number there is nothing to label; the Discord notice then
    // asks the moderators to add the label by hand.
    const labelled = pr.number !== null && (await labelPullRequest(kind, pr.number));
    return { url: pr.url, number: pr.number, labelled };
  }

  return { configured: Boolean(token), countOpenSubmissions, openPullRequest };
}
