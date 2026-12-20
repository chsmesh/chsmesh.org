// The parts of the status page's script (src/utils/statusPageClient.ts) that decide
// when to ask the status service and what to do when part of an answer cannot
// be shown. Kept free of page markup so test/site/status-client.test.mjs can
// run them against fakes.

/**
 * Ask the status service for its summary. Rejects when there is no answer
 * within `timeoutMs`, the answer is not 2xx, or it is not a JSON object.
 *
 * @param {string} url
 * @param {{ timeoutMs?: number, fetch?: typeof fetch }} [options]
 * @returns {Promise<unknown>} the answer, unchecked beyond being an object:
 *   narrow it with parseSummary (statusSummary.ts) before use
 */
export async function fetchSummary(url, { timeoutMs = 10_000, fetch: fetchImpl = globalThis.fetch } = {}) {
  // A phone with bars but no working connection never fails a request, it
  // just waits, and the page would sit on "Loading" for ever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const summary = await res.json();
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) throw new Error('not a summary');
    return summary;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run each renderer on its own, so one that throws (a field this script does
 * not expect, say) cannot take down the sections that did render.
 *
 * @template T
 * @param {Record<string, (summary: T) => void>} renderers
 * @param {T} summary
 * @param {(name: string, error: unknown) => void} [report]
 * @returns {string[]} names of the renderers that threw
 */
export function renderEach(renderers, summary, report = () => {}) {
  const failed = [];
  for (const [name, render] of Object.entries(renderers)) {
    try {
      render(summary);
    } catch (error) {
      failed.push(name);
      report(name, error);
    }
  }
  return failed;
}

/**
 * Call `refresh` now and then every `intervalMs`, but only while the page is
 * visible: a tab left open in the background asks for nothing. Coming back to
 * the tab refreshes at once if a turn was missed, and so does the connection
 * coming back or going away, so the page says which it is without a wait.
 *
 * @param {{
 *   refresh: () => Promise<unknown>,
 *   intervalMs?: number,
 *   document?: Pick<Document, 'hidden' | 'addEventListener'>,
 *   window?: Pick<Window, 'addEventListener'>,
 *   setInterval?: typeof setInterval,
 *   now?: () => number,
 * }} options
 * @returns {{ refreshNow: () => Promise<void> }}
 */
export function startPolling({
  refresh,
  intervalMs = 60_000,
  document: doc = globalThis.document,
  window: win = globalThis.window,
  setInterval: every = globalThis.setInterval,
  now = Date.now,
}) {
  let running = null;
  let lastRun = -Infinity;

  /** One refresh at a time: a second call joins the one in flight. */
  const refreshNow = () => {
    if (!running) {
      lastRun = now();
      running = Promise.resolve()
        .then(refresh)
        .catch(() => {})
        .finally(() => {
          running = null;
        });
    }
    return running;
  };

  every(() => {
    if (!doc.hidden) refreshNow();
  }, intervalMs);
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden && now() - lastRun >= intervalMs) refreshNow();
  });
  win.addEventListener('online', refreshNow);
  win.addEventListener('offline', refreshNow);

  refreshNow();
  return { refreshNow };
}
