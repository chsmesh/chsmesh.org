// The parts of the status page's script (src/client/statusPage.ts) that decide
// when to ask the status service and what to do when part of an answer cannot
// be shown. Kept free of page markup so test/site/status-polling.test.mjs can
// run them against fakes.

/**
 * Ask the status service for its summary. Rejects when there is no answer
 * within `timeoutMs`, the answer is not 2xx, or it is not JSON.
 *
 * The answer is unchecked: narrow it with parseSummary (statusSummary.ts)
 * before use.
 */
export async function fetchSummary(
  url: string,
  { timeoutMs = 10_000, fetch: fetchImpl = globalThis.fetch }: { timeoutMs?: number; fetch?: typeof fetch } = {}
): Promise<unknown> {
  // A phone with bars but no working connection never fails a request, it
  // just waits, and the page would sit on "Loading" for ever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run each renderer on its own, so one that throws (a field this script does
 * not expect, say) cannot take down the sections that did render. Returns the
 * names of the renderers that threw.
 */
export function renderEach<T>(
  renderers: Record<string, (summary: T) => void>,
  summary: T,
  report: (name: string, error: unknown) => void = () => {}
): string[] {
  const failed: string[] = [];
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

export interface PollingOptions {
  /**
   * Ask and show the answer. It should handle its own failures (statusPage.ts
   * shows the "unavailable" notice); one it lets through goes to `report`, and
   * polling carries on.
   */
  refresh: () => Promise<unknown>;
  /** Told of an error `refresh` let through. Logs it by default. */
  report?: (error: unknown) => void;
  intervalMs?: number;
  /** The page: whether it is visible, and the connection events. */
  win?: Pick<Window, 'addEventListener'> & { document: Pick<Document, 'hidden' | 'addEventListener'> };
  setInterval?: (callback: () => void, ms: number) => unknown;
  /** Read the time in ms; called on every refresh, so a function, not a value. */
  clock?: () => number;
}

/**
 * Call `refresh` now and then every `intervalMs`, but only while the page is
 * visible: a tab left open in the background asks for nothing. Coming back to
 * the tab refreshes at once if a turn was missed, and so does the connection
 * coming back or going away, so the page says which it is without a wait.
 */
export function startPolling({
  refresh,
  report = (error) => console.error('Status: refresh failed', error),
  intervalMs = 60_000,
  win = window,
  setInterval: setIntervalImpl = globalThis.setInterval,
  clock = Date.now,
}: PollingOptions): { refreshNow: () => Promise<unknown> } {
  const doc = win.document;
  let running: Promise<unknown> | null = null;
  let lastRun = -Infinity;

  /** One refresh at a time: a second call joins the one in flight. */
  const refreshNow = (): Promise<unknown> => {
    if (!running) {
      lastRun = clock();
      running = Promise.resolve()
        .then(refresh)
        .catch(report)
        .finally(() => {
          running = null;
        });
    }
    return running;
  };

  setIntervalImpl(() => {
    if (!doc.hidden) refreshNow();
  }, intervalMs);
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden && clock() - lastRun >= intervalMs) refreshNow();
  });
  win.addEventListener('online', refreshNow);
  win.addEventListener('offline', refreshNow);

  refreshNow();
  return { refreshNow };
}
