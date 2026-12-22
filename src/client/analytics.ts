// Self-hosted, cookieless Umami analytics. The origin is allowed in the CSP
// script-src and connect-src (security-headers.conf).
export const ANALYTICS_SRC = 'https://stats.sendtrl.com/s.js';
const ANALYTICS_WEBSITE_ID = 'cb56023c-10d8-4a6f-9975-d45737f9e58c';

/** The privacy signals read from `navigator`; a fake will do in tests. */
export interface TrackingNavigator {
  doNotTrack?: unknown;
  msDoNotTrack?: unknown;
  globalPrivacyControl?: unknown;
}

/** Old browsers put Do Not Track on `window`. */
export interface TrackingWindow {
  doNotTrack?: unknown;
}

/**
 * True when the visitor has asked not to be tracked, through Do Not Track or
 * Global Privacy Control.
 */
export function trackingOptedOut(nav: TrackingNavigator, win: TrackingWindow = {}): boolean {
  if (nav.globalPrivacyControl === true) return true;
  return [nav.doNotTrack, nav.msDoNotTrack, win.doNotTrack].some((v) => v === '1' || v === 1 || v === 'yes');
}

// Only the live site reports. Local dev, previews and other hosts stay out of
// the production stats.
const ANALYTICS_HOSTS = ['chsmesh.org', 'www.chsmesh.org'];

export function shouldLoadAnalytics(hostname: string, nav: TrackingNavigator, win?: TrackingWindow): boolean {
  return ANALYTICS_HOSTS.includes(hostname) && !trackingOptedOut(nav, win);
}

// Events recorded while the tracker is still downloading, sent once it loads.
const MAX_PENDING = 20;

type TrackEvent = [name: string, data: Record<string, string> | undefined];

/** The page once the tracker has loaded: it defines `umami`. */
type AnalyticsWindow = Window & { umami?: { track: (name: string, data?: Record<string, string>) => void } };

/**
 * The tracker each page is waiting for, keyed by its window. Only a page that
 * setUpAnalytics started loading the tracker in has an entry.
 */
const loadingTrackers = new WeakMap<Window, { loading: boolean; pending: TrackEvent[] }>();

/**
 * Load the tracker on the live site unless the visitor opted out. An
 * opted-out browser never contacts the analytics origin at all. A second call
 * for the same page does nothing.
 */
export function setUpAnalytics({ win = window }: { win?: Window } = {}) {
  if (loadingTrackers.has(win)) return;
  // lib.dom no longer declares window.doNotTrack, which older Safari and IE set.
  if (!shouldLoadAnalytics(win.location.hostname, win.navigator, win as TrackingWindow)) return;
  const tracker = { loading: true, pending: [] as TrackEvent[] };
  loadingTrackers.set(win, tracker);
  const script = win.document.createElement('script');
  script.defer = true;
  script.src = ANALYTICS_SRC;
  script.dataset.websiteId = ANALYTICS_WEBSITE_ID;
  script.addEventListener('load', () => {
    tracker.loading = false;
    for (const [name, data] of tracker.pending.splice(0)) track(win, name, data);
  });
  script.addEventListener('error', () => {
    tracker.loading = false;
    tracker.pending = [];
  });
  win.document.head.append(script);
}

/**
 * Record a custom event from the page in `win`. Events sent while the tracker
 * is still loading are held and sent when it arrives. Does nothing when the
 * tracker is not in use (opted out, blocked, or not the live site), and never
 * throws into the caller.
 */
export function track(win: Window, name: string, data?: Record<string, string>): void {
  try {
    const { umami } = win as AnalyticsWindow;
    if (umami) {
      umami.track(name, data);
      return;
    }
    const tracker = loadingTrackers.get(win);
    if (tracker?.loading && tracker.pending.length < MAX_PENDING) tracker.pending.push([name, data]);
  } catch {
    // Analytics must never break the page.
  }
}
