// GitHub side of a content submission: the REST API client, and opening a
// pull request on a CMS workflow branch. Every call goes through the
// injected `fetch`, so the tests run it against a stub.

import crypto from 'node:crypto';
import { zonedDate } from './time-zone.mjs';
import { KINDS, SPECS } from './specs.mjs';
import { buildFile, slugify } from './content-file.mjs';
import { pullRequestBody, pullRequestLabels, workflowBranch } from './pull-request.mjs';
import { UPSTREAM_TIMEOUT_MS } from './http.mjs';

export const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
// GitHub refuses pull request titles over 256 characters.
const PR_TITLE_MAX = 250;
// Open pull requests are counted from one page of this size, the most GitHub
// returns at once.
const OPEN_PULLS_PAGE = 100;
// A failed label is retried once: the label is what puts the entry in the
// CMS Workflow view.
const LABEL_ATTEMPTS = 2;

// Pull request titles this service writes, `<Label> submission: <title>`.
const SUBMISSION_TITLE_RE = new RegExp(`^(${KINDS.map((kind) => SPECS[kind].label).join('|')}) submission: `);

/**
 * @param {{ token: string, repo: string, baseBranch: string, hasContact: boolean,
 *   fetch: typeof globalThis.fetch, log: Pick<Console, 'error'> }} options
 *   `hasContact` says whether the submitter's details go to Discord, which
 *   the pull request body mentions.
 */
export function createGitHub({ token, repo, baseBranch, hasContact, fetch, log }) {
  const repoPath = `/repos/${repo}`;
  const baseRef = encodeURIComponent(baseBranch);

  /** One REST call. A GET answered 404 is null; any other failure throws with `status`. */
  async function request(path, { method = 'GET', body } = {}) {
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
      throw Object.assign(new Error(`GitHub ${method} ${path} responded ${res.status}: ${text}`), { status: res.status });
    }
    return res.status === 204 ? null : res.json();
  }

  // Write the entry and its attachments (photos) to `branch` as one commit on
  // top of `baseSha`, through the Git data API: the contents API takes one file
  // per commit and would leave a half-written entry if a later upload failed.
  async function commitWithAttachments(branch, baseSha, file, message) {
    const [baseCommit, ...blobs] = await Promise.all([
      request(`${repoPath}/git/commits/${baseSha}`),
      ...file.attachments.map((attachment) =>
        request(`${repoPath}/git/blobs`, { method: 'POST', body: { content: attachment.bytes.toString('base64'), encoding: 'base64' } })
      ),
    ]);
    if (!baseCommit) throw new Error(`base commit ${baseSha} not found`);
    const tree = await request(`${repoPath}/git/trees`, {
      method: 'POST',
      body: {
        base_tree: baseCommit.tree.sha,
        tree: [
          { path: file.path, mode: '100644', type: 'blob', content: file.content },
          ...file.attachments.map((attachment, index) => ({ path: attachment.path, mode: '100644', type: 'blob', sha: blobs[index].sha })),
        ],
      },
    });
    const commit = await request(`${repoPath}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [baseSha] } });
    await request(`${repoPath}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha } });
  }

  // How many public submissions are waiting for review. Read from GitHub so the
  // figure survives a restart, and recognised by the title this service gives
  // its pull requests rather than by label: labelling can fail, and an
  // unlabelled submission is still public. A count that cannot be read throws,
  // so the submission is refused rather than let past the cap.
  async function openSubmissionCount() {
    const open = await request(`${repoPath}/pulls?state=open&base=${baseRef}&per_page=${OPEN_PULLS_PAGE}`);
    if (!Array.isArray(open)) throw new Error('could not list open pull requests');
    return open.filter((pr) => SUBMISSION_TITLE_RE.test(pr.title ?? '')).length;
  }

  // The CMS ties a branch to its entry by slug, so the slug must be free both
  // on the base branch and among open workflow branches (another pending
  // submission or CMS draft with the same title). Photos are named after the
  // slug too. The commit would silently replace a file already at one of
  // those paths (an editor's upload, say), so a taken photo name moves the
  // slug the same way a taken entry name does. Each path is asked for by name
  // (at most six): a directory listing stops at 1000 entries and would miss a
  // collision in a large gallery. Returns the base branch ref and whether the
  // slug is taken.
  async function probeSlug(kind, data, slug, today) {
    const probe = buildFile(kind, data, { slug, today });
    const [existingFile, existingBranch, base, ...existingPhotos] = await Promise.all([
      request(`${repoPath}/contents/${probe.path}?ref=${baseRef}`),
      request(`${repoPath}/git/ref/heads/${workflowBranch(kind, slug)}`),
      request(`${repoPath}/git/ref/heads/${baseRef}`),
      ...(probe.attachments ?? []).map((attachment) => request(`${repoPath}/contents/${attachment.path}?ref=${baseRef}`)),
    ]);
    if (!base) throw new Error(`base branch ${baseBranch} not found`);
    return { base, taken: Boolean(existingFile || existingBranch || existingPhotos.some(Boolean)) };
  }

  // Create the workflow branch for `slug`, or for `slug-<shortId>` when the
  // name is taken. Returns the slug the branch was created for.
  async function createWorkflowBranch(kind, slug, shortId, baseSha) {
    const createBranch = (name) => request(`${repoPath}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${name}`, sha: baseSha } });
    try {
      await createBranch(workflowBranch(kind, slug));
      return slug;
    } catch (error) {
      // 422: a simultaneous submission with the same title took the slug
      // between the probe and now.
      if (error.status !== 422 || slug.endsWith(`-${shortId}`)) throw error;
      const suffixed = `${slug}-${shortId}`;
      await createBranch(workflowBranch(kind, suffixed));
      return suffixed;
    }
  }

  // Commit the file to `branch` and open its pull request. On any failure the
  // branch is deleted: a branch without a pull request in the CMS's namespace
  // would reserve the slug and could collide with an editor's draft.
  async function commitAndOpen(kind, data, notes, { file, branch, baseSha, slug }) {
    try {
      const message = `content(${SPECS[kind].collection}): add ${slug} from public submission`;
      if (file.attachments?.length) {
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
          title: `${SPECS[kind].label} submission: ${file.title}`.slice(0, PR_TITLE_MAX),
          head: branch,
          base: baseBranch,
          body: pullRequestBody(kind, data, { path: file.path, hasContact, notes }),
        },
      });
    } catch (error) {
      await request(`${repoPath}/git/refs/heads/${branch}`, { method: 'DELETE' }).catch((cleanup) =>
        log.error(`Could not delete orphaned branch ${branch}: ${cleanup.message}`)
      );
      throw error;
    }
  }

  // Add the CMS status labels. A failure is logged, not thrown: the pull
  // request is open and public either way, and the Discord notice tells the
  // moderators to add the label by hand when this returns false.
  async function labelPullRequest(kind, number) {
    for (let attempt = 1; attempt <= LABEL_ATTEMPTS; attempt++) {
      try {
        await request(`${repoPath}/issues/${number}/labels`, { method: 'POST', body: { labels: pullRequestLabels(kind) } });
        return true;
      } catch (error) {
        log.error(`Could not label PR #${number} (attempt ${attempt}); it will not appear in the CMS Workflow view: ${error.message}`);
      }
    }
    return false;
  }

  /** Open the pull request for a validated content submission. */
  async function openPullRequest(kind, data, notes = []) {
    const today = zonedDate();
    const shortId = crypto.randomBytes(3).toString('hex');
    const wanted = slugify(data.name ?? data.title);
    const { base, taken } = await probeSlug(kind, data, wanted, today);
    const slug = await createWorkflowBranch(kind, taken ? `${wanted}-${shortId}` : wanted, shortId, base.object.sha);
    const file = buildFile(kind, data, { slug, today });
    const pr = await commitAndOpen(kind, data, notes, { file, branch: workflowBranch(kind, slug), baseSha: base.object.sha, slug });
    const labelled = await labelPullRequest(kind, pr.number);
    return { url: pr.html_url, number: pr.number, title: file.title, labelled };
  }

  return { request, openSubmissionCount, openPullRequest };
}
