// Browser side of the status page (src/pages/status.astro): fills its blocks
// from the status service's summary, draws the map, and switches between the
// data view and the "unavailable" / "offline" notice. Leaflet and the window
// are passed in, so test/site/status-page.test.mjs can run it against
// a fake DOM.
import type * as Leaflet from 'leaflet';
import { element } from './dom.ts';
import { fetchSummary, renderEach, startPolling } from './statusPolling.ts';
import { isPaused, parseSummary, type Summary } from './statusSummary.ts';

const SUMMARY_URL = '/api/status/summary';

/** One renderer per `data-live` block in the page, plus `stats` for the tiles in the bar. */
export const RENDERER_NAMES = ['stats', 'infrastructure', 'hourly', 'hops', 'gateways', 'nodes', 'map'] as const;

/**
 * The `data-status` blocks status.astro always renders. setUpStatusPage
 * throws without one, and test/build/client-markup.test.mjs checks the built
 * page has each.
 */
export const STATUS_PARTS = [
  'updated',
  'band',
  'main',
  'stats',
  'notice',
  'unavailable',
  'offline',
  'retry',
  'paused',
  'infrastructure',
  'hourly',
  'hourly-axis',
  'hops',
  'gateways',
  'nodes',
] as const;

/** The element setUpStatusPage draws the map in, also always rendered. */
export const STATUS_MAP_SELECTOR = '#status-map';

/** How long ago `iso` was, in words. */
export function formatTimeAgo(iso: string | null, nowMs: number = Date.now()): string {
  if (!iso) return 'never';
  const s = (nowMs - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return 'unknown';
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

const STATUS: Record<string, { label: string; badge: string } | undefined> = {
  up: { label: 'Up', badge: 'bg-green-100 text-green-800' },
  stale: { label: 'Stale', badge: 'bg-yellow-100 text-yellow-800' },
  down: { label: 'Down', badge: 'bg-red-100 text-red-800' },
  unseen: { label: 'Not yet seen', badge: 'bg-neutral-100 text-neutral-600' },
};
const SITE_KIND: Record<string, string | undefined> = { router: 'Router', gateway: 'MQTT gateway', both: 'Router and MQTT gateway' };

// Fall back for a value this page does not know, so a newer service cannot
// break a page that is already open or cached.
const statusLabel = (status: string) => STATUS[status]?.label ?? status;
const statusBadge = (status: string) => STATUS[status]?.badge ?? 'bg-neutral-100 text-neutral-600';
const kindLabel = (kind: string) => SITE_KIND[kind] ?? kind;

/** Builds an element in the status page's document. */
type MakeElement = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];

/**
 * The map: sites with their shaded areas, nodes with a position, and a legend
 * while there are sites. It fits itself to what it shows the first time there
 * is anything to show, and is left where the visitor moved it after that.
 */
function createStatusMap(L: typeof Leaflet, mapEl: HTMLElement, el: MakeElement) {
  const map = L.map(mapEl, { scrollWheelZoom: false }).setView([32.84, -79.97], 10);
  const layer = L.layerGroup().addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  let fitted = false;

  // A site's marker, built from fixed parts only; names from the mesh go in
  // the popup as text. The legend shows the same boxes.
  const siteBox = (icon: string, badge: boolean) => {
    const box = el('span', `map-site map-site-${icon}`);
    if (badge) box.append(el('span', 'map-site-badge'));
    return box;
  };

  function siteMarkerIcon(icon: string, badge: boolean) {
    const size = icon === 'router' ? 18 : 12;
    return L.divIcon({ html: siteBox(icon, badge), className: 'map-site-icon', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  }

  function legendRow(swatch: HTMLElement, text: string) {
    const row = el('div', 'map-legend-row');
    const key = el('span', 'map-legend-key');
    key.append(swatch);
    row.append(key, el('span', '', text));
    return row;
  }

  let legend: Leaflet.Control | null = null;
  function showLegend(on: boolean) {
    if (!on) {
      legend?.remove();
      legend = null;
      return;
    }
    if (legend) return;
    legend = new L.Control({ position: 'bottomleft' });
    legend.onAdd = () => {
      const box = el('div', 'map-legend');
      box.append(
        legendRow(siteBox('router', false), 'Router'),
        legendRow(siteBox('gateway', false), 'MQTT gateway'),
        legendRow(siteBox('router', true), 'Router and gateway'),
        legendRow(el('span', 'map-legend-area'), 'Approximate area')
      );
      return box;
    };
    legend.addTo(map);
  }

  function renderMap(s: Summary) {
    layer.clearLayers();
    const sites = s.sites ?? [];
    const placed = new Set(sites.map((site) => site.id));
    // The shaded areas count when the map first fits, so a coarse one is not cut off.
    const areas = sites.map((site) =>
      L.circle([site.pos.lat, site.pos.lon], { radius: site.radiusM, className: 'map-site-area', interactive: false }).addTo(layer)
    );
    const siteMarkers = sites.map((site) => {
      const popup = el('div');
      popup.append(
        el('strong', '', site.name),
        el('div', '', `${kindLabel(site.kind)} · ${statusLabel(site.status)}${site.lastHeard ? ` · ${formatTimeAgo(site.lastHeard)}` : ''}`),
        el('div', 'text-xs', 'Approximate location, shared by its owner')
      );
      return L.marker([site.pos.lat, site.pos.lon], { icon: siteMarkerIcon(site.icon, site.badge), keyboard: false, title: site.name })
        .bindPopup(popup)
        .addTo(layer);
    });
    showLegend(sites.length > 0);
    const markers = s.nodes.flatMap((n) => {
      if (!n.pos || placed.has(n.id)) return [];
      // Node names come from the mesh, so build the popup as text.
      const popup = el('div');
      popup.append(el('strong', '', n.name ?? n.id), el('div', '', `${n.role ?? 'unknown role'} · ${formatTimeAgo(n.lastHeard)}`));
      const marker = L.circleMarker([n.pos.lat, n.pos.lon], {
        radius: n.infrastructure ? 8 : 6,
        // Colours come from the stylesheet (.map-marker), so they follow the theme.
        className: n.infrastructure ? 'map-marker map-marker-infra' : 'map-marker',
        weight: 2,
        fillOpacity: 0.9,
      })
        .bindPopup(popup)
        .addTo(layer);
      return [marker];
    });
    const all: Leaflet.Layer[] = [...areas, ...siteMarkers, ...markers];
    if (all.length && !fitted) {
      map.fitBounds(L.featureGroup(all).getBounds(), { padding: [40, 40], maxZoom: 12 });
      fitted = true;
    }
  }

  return { render: renderMap, invalidateSize: () => map.invalidateSize() };
}

interface Options {
  L: typeof Leaflet;
  win?: Window;
  /** Resolves to the service's answer, unchecked. */
  fetchSummary?: (url: string) => Promise<unknown>;
  startPolling?: typeof startPolling;
}

/** Set up the status page and start asking the service. Throws if the page lacks a block it always renders. */
export function setUpStatusPage({
  L,
  win = window,
  fetchSummary: fetchSummaryImpl = fetchSummary,
  startPolling: startPollingImpl = startPolling,
}: Options) {
  const doc = win.document;

  const required = (selector: string): HTMLElement => {
    const found = doc.querySelector<HTMLElement>(selector);
    if (!found) throw new Error(`Status page: no element matches ${selector}`);
    return found;
  };
  const part = (name: (typeof STATUS_PARTS)[number]) => required(`[data-status="${name}"]`);

  const el: MakeElement = (tag, className = '', text = '') => element(tag, className, text, doc);

  const updated = part('updated');
  const band = part('band');
  const main = part('main');
  const statsGrid = part('stats');
  const notice = part('notice');
  const unavailable = part('unavailable');
  const offlineNote = part('offline');
  const retry = part('retry');
  const paused = part('paused');
  const infrastructureBody = part('infrastructure');
  const hourlyChart = part('hourly');
  const hourlyAxis = part('hourly-axis');
  const hopsList = part('hops');
  const gatewaysList = part('gateways');
  const nodesBody = part('nodes');
  const mapEl = required(STATUS_MAP_SELECTOR);
  // Only rendered when the page has other maps to list.
  const elsewhere = doc.querySelector<HTMLElement>('[data-status="elsewhere"]');

  const statTiles = () => doc.querySelectorAll<HTMLElement>('[data-stat]');
  const liveBlocks = () => doc.querySelectorAll<HTMLElement>('[data-live], [data-live-group]');
  const hourLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric' });

  function renderStats(s: Summary) {
    const values: Record<string, string> = {
      activeNodes: String(s.totals.activeNodes),
      // Sites not yet seen are not counted against the network.
      infrastructure: `${s.totals.infrastructureUp} / ${s.totals.infrastructureTotal - (s.totals.infrastructureUnseen ?? 0)}`,
      gatewaysOnline: String(s.totals.gatewaysOnline),
      packets24h: s.totals.packets24h.toLocaleString(),
      channelUtilization: s.totals.channelUtilizationMedian === null ? '–' : `${s.totals.channelUtilizationMedian}%`,
    };
    statTiles().forEach((node) => {
      node.textContent = values[node.dataset.stat ?? ''] ?? '–';
    });
  }

  function renderInfrastructure(s: Summary) {
    infrastructureBody.replaceChildren(
      ...s.infrastructure.map((r) => {
        const tr = el('tr', 'hover:bg-neutral-50');
        const name = el('td', 'px-4 py-3 font-medium', r.name);
        const area = el('td', 'px-4 py-3 text-neutral-600', r.area ?? '–');
        const status = el('td', 'px-4 py-3');
        status.append(el('span', `inline-block px-2 py-0.5 rounded-full text-xs font-medium ${statusBadge(r.status)}`, statusLabel(r.status)));
        const heard = el('td', 'px-4 py-3 text-neutral-500', formatTimeAgo(r.lastHeard) + (r.lastHeardSource === 'feeder' ? ' · heard by a feeder' : ''));
        const util = el('td', 'px-4 py-3 text-neutral-600', r.channelUtilization === null ? '–' : `${r.channelUtilization}%`);
        const bars = el('td', 'px-4 py-3');
        const strip = el('div', 'flex gap-px');
        strip.title = `Heard in ${r.activityPct}% of ${s.blockHours}-hour blocks`;
        r.activity.forEach((v) => strip.append(el('span', `inline-block w-1.5 h-4 rounded-sm ${v ? 'bg-primary-500' : 'bg-neutral-200'}`)));
        bars.append(strip);
        tr.append(name, area, status, heard, util, bars);
        return tr;
      })
    );
  }

  function renderHourly(s: Summary) {
    const max = Math.max(1, ...s.hourly.map((h) => h.packets));
    hourlyChart.replaceChildren(
      ...s.hourly.map((h) => {
        const bar = el('div', 'flex-1 bg-primary-500 rounded-t');
        bar.style.height = `${Math.max(2, (h.packets / max) * 100)}%`;
        bar.title = `${hourLabel(h.hour)}: ${h.packets} packets`;
        return bar;
      })
    );
    const tick = (h: { hour: string } | undefined) => el('span', '', h ? hourLabel(h.hour) : '');
    hourlyAxis.replaceChildren(tick(s.hourly[0]), tick(s.hourly[Math.floor(s.hourly.length / 2)]), el('span', '', 'now'));
  }

  function renderHops(s: Summary) {
    const total = s.hops.reduce((a, b) => a + b, 0) || 1;
    hopsList.replaceChildren(
      ...s.hops.map((n, i) => {
        const li = el('li', 'flex items-center gap-2');
        li.append(el('span', 'w-20 text-neutral-600', i === 0 ? 'Direct' : `${i} hop${i > 1 ? 's' : ''}`));
        const track = el('span', 'flex-1 h-3 bg-neutral-100 rounded');
        const fill = el('span', 'block h-3 bg-primary-500 rounded');
        fill.style.width = `${(n / total) * 100}%`;
        track.append(fill);
        li.append(track, el('span', 'w-12 text-right text-neutral-500', `${Math.round((n / total) * 100)}%`));
        return li;
      })
    );
  }

  function renderGateways(s: Summary) {
    if (!s.gateways.length) {
      gatewaysList.replaceChildren(el('li', 'text-neutral-500', 'No gateways have uploaded in the last 24 hours.'));
      return;
    }
    gatewaysList.replaceChildren(
      ...s.gateways.map((g) => {
        const li = el('li', 'flex items-center justify-between gap-2');
        const left = el('span', 'flex items-center gap-2');
        left.append(el('span', `inline-block w-2 h-2 rounded-full ${g.online ? 'bg-green-500' : 'bg-neutral-300'}`), el('span', '', g.name));
        li.append(left, el('span', 'text-neutral-500', `${g.uploads24h.toLocaleString()} uploads`));
        li.title = `Last upload ${formatTimeAgo(g.lastUpload)}`;
        return li;
      })
    );
  }

  function renderNodes(s: Summary) {
    nodesBody.replaceChildren(
      ...s.nodes.map((n) => {
        const tr = el('tr', 'hover:bg-neutral-50');
        const name = el('td', 'px-4 py-3');
        name.append(el('span', 'font-medium', n.name ?? n.id));
        if (n.name) name.append(el('span', 'ml-2 text-xs text-neutral-400', n.id));
        tr.append(
          name,
          el('td', 'px-4 py-3 text-neutral-600', n.role ? n.role.replaceAll('_', ' ').toLowerCase() : '–'),
          el('td', 'px-4 py-3 text-neutral-600', n.hw ?? '–'),
          el('td', 'px-4 py-3 text-neutral-600', n.hops === null ? '–' : String(n.hops)),
          el('td', 'px-4 py-3 text-neutral-600', String(n.gateways)),
          el('td', 'px-4 py-3 text-neutral-500', formatTimeAgo(n.lastHeard))
        );
        return tr;
      })
    );
  }

  const statusMap = createStatusMap(L, mapEl, el);

  // --- Data and failure views ----------------------------------------------

  const renderers: Record<(typeof RENDERER_NAMES)[number], (s: Summary) => void> = {
    stats: renderStats,
    infrastructure: renderInfrastructure,
    hourly: renderHourly,
    hops: renderHops,
    gateways: renderGateways,
    nodes: renderNodes,
    map: statusMap.render,
  };

  // When the page last showed an answer from the service, as the visitor's
  // clock time. Empty until the first one.
  let shownAt = '';

  function showData(s: Summary) {
    notice.hidden = true;
    statsGrid.hidden = false;
    band.classList.replace('bg-primary-50', 'bg-white');
    band.style.minHeight = '';
    main.style.minHeight = '';
    // Shown before rendering: the map cannot size itself while it is hidden.
    liveBlocks().forEach((block) => (block.hidden = false));
    if (elsewhere) elsewhere.hidden = true;
    statusMap.invalidateSize();

    const failed: string[] = renderEach(renderers, s, (name, error) => console.error(`Status: could not show "${name}"`, error));
    if (failed.includes('stats')) statTiles().forEach((node) => (node.textContent = '–'));
    doc.querySelectorAll<HTMLElement>('[data-live]').forEach((block) => {
      block.hidden = failed.includes(block.dataset.live ?? '');
    });
    paused.classList.toggle('hidden', !isPaused(s));

    shownAt = new Date(s.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    updated.textContent =
      `Updated ${new Date(s.generatedAt).toLocaleTimeString()} · ` +
      (s.lastMessageAt ? `last upload ${formatTimeAgo(s.lastMessageAt)}` : 'waiting for the first upload') +
      (failed.length ? ' · some sections could not be shown' : '');
  }

  function showFailure() {
    const offline = win.navigator.onLine === false;
    // A refresh that fails leaves the last answer up, with its time.
    if (shownAt) {
      updated.textContent = `${offline ? 'You are offline' : 'Could not refresh'} · showing the picture from ${shownAt}`;
      return;
    }
    updated.textContent = offline ? 'You are offline' : 'Live status unavailable';
    unavailable.hidden = offline;
    offlineNote.hidden = !offline;
    if (!notice.hidden) return;

    // Nothing to show: put the notice where the tiles were and take the empty
    // tables, charts and map away. The bar keeps its height and the section
    // still reaches the bottom of the screen, so what stays does not jump.
    band.style.minHeight = `${band.offsetHeight}px`;
    main.style.minHeight = `${Math.max(0, win.innerHeight - (main.getBoundingClientRect().top + win.scrollY))}px`;
    band.classList.replace('bg-white', 'bg-primary-50');
    statsGrid.hidden = true;
    notice.hidden = false;
    liveBlocks().forEach((block) => (block.hidden = true));
    if (elsewhere) elsewhere.hidden = false;
    paused.classList.add('hidden');
  }

  async function refresh() {
    try {
      showData(parseSummary(await fetchSummaryImpl(SUMMARY_URL)));
    } catch (error) {
      console.error('Status: could not refresh', error);
      showFailure();
    }
  }

  const poller = startPollingImpl({ refresh, win });

  const retryLabel = retry.textContent ?? '';
  retry.addEventListener('click', async () => {
    if (retry.getAttribute('aria-disabled') === 'true') return;
    retry.setAttribute('aria-disabled', 'true');
    retry.textContent = 'Checking…';
    await poller.refreshNow();
    retry.removeAttribute('aria-disabled');
    retry.textContent = retryLabel;
    // The button goes away with the notice; keep focus on the page.
    if (notice.hidden && doc.activeElement === retry) updated.focus();
  });

  return { refresh: poller.refreshNow };
}
