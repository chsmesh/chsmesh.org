// What the status service (services/status) answers at /api/status/summary:
// summary.mjs buildSnapshot builds the snapshot from the store's state and
// server.mjs adds `collector` to every answer. The status page (src/client/statusPage.ts) reads only the
// fields typed here.
//
// Statuses, site kinds and icons are open-ended on purpose: a newer service
// may send a value this page does not know, and the page shows it with a
// fallback label instead of breaking an open or cached page.

export interface Position {
  lat: number;
  lon: number;
}

/** Health of an infrastructure site or a map site. Known today: 'up', 'stale', 'down', 'unseen'. */
type HealthStatus = string;

/**
 * A fixed router listed in services/status/infrastructure.json, one row of the
 * infrastructure table. Unlike Site, it is listed whether or not it has a spot
 * on the map.
 */
export interface InfrastructureSite {
  id: string;
  name: string;
  area: string | null;
  role: string | null;
  status: HealthStatus;
  lastHeard: string | null;
  lastHeardSource?: 'gateway' | 'feeder' | null;
  activity: number[];
  activityPct: number;
  channelUtilization: number | null;
  pos: Position | null;
}

export interface MeshNode {
  id: string;
  name: string | null;
  shortName: string | null;
  role: string | null;
  hw: string | null;
  lastHeard: string;
  hops: number | null;
  gateways: number;
  pos: Position | null;
  infrastructure: boolean;
}

/**
 * A router or gateway whose owner opted in to an approximate spot on the map
 * (services/status/site-locations.json); pos is already rounded by the service.
 */
export interface Site {
  id: string;
  name: string;
  /** Known today: 'router', 'gateway', 'both'. */
  kind: string;
  /** Known today: 'router', 'gateway'. Anything else is drawn at gateway size. */
  icon: string;
  badge: boolean;
  status: HealthStatus;
  lastHeard: string | null;
  pos: Position;
  radiusM: number;
}

export interface Gateway {
  id: string;
  name: string;
  online: boolean;
  lastUpload: string;
  uploads24h: number;
}

export interface Summary {
  generatedAt: string;
  lastMessageAt: string | null;
  /**
   * The service's link to the MQTT server. Known today: 'connected',
   * 'connecting', 'disabled'; only 'connected' means data is arriving.
   */
  collector: { mqtt: string };
  totals: {
    activeNodes: number;
    infrastructureUp: number;
    infrastructureTotal: number;
    infrastructureUnseen?: number;
    gatewaysOnline: number;
    packets24h: number;
    channelUtilizationMedian: number | null;
  };
  hops: number[];
  hourly: { hour: string; packets: number }[];
  blockHours: number;
  infrastructure: InfrastructureSite[];
  sites?: Site[];
  gateways: Gateway[];
  nodes: MeshNode[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** Whether `value` has the fields parseSummary checks; see there. */
function isSummary(value: unknown): value is Summary {
  if (!isRecord(value)) return false;
  const { generatedAt, lastMessageAt, collector } = value;
  return (
    isTime(generatedAt) &&
    (lastMessageAt === null || isTime(lastMessageAt)) &&
    isRecord(collector) &&
    typeof collector.mqtt === 'string'
  );
}

/**
 * Narrow an answer from the service to a Summary, or throw.
 *
 * Checked here: the fields the page reads outside the section renderers
 * (generatedAt, lastMessageAt, collector), where a bad value would break the
 * whole page. The sections themselves are not checked one field at a time:
 * each is drawn by its own renderer under renderEach (statusPolling.ts), so a
 * section the page cannot read is hidden and the rest still shows.
 * test/site/status-page.test.mjs checks the real service's answer passes and
 * has every field declared here.
 */
export function parseSummary(value: unknown): Summary {
  if (!isSummary(value)) throw new Error('not a status summary');
  return value;
}

// The service can answer while it is cut off from the MQTT server. Its
// snapshot then ages into "stale" and "down" on its own, so say that the gap
// is in the data. Both times come from the service, so a wrong clock on the
// visitor's device does not matter.
const PAUSED_AFTER_MS = 30 * 60_000;

/**
 * True when the data has stopped flowing: the collector is not connected
 * (connecting, or disabled for want of a password), or it is connected but
 * nothing has arrived for PAUSED_AFTER_MS. A collector that has never heard a
 * message (lastMessageAt null) is judged by its connection alone.
 */
export const isPaused = (s: Summary): boolean =>
  s.collector.mqtt !== 'connected' ||
  (s.lastMessageAt !== null && Date.parse(s.generatedAt) - Date.parse(s.lastMessageAt) > PAUSED_AFTER_MS);
