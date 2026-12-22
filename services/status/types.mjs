// The status service's plain data shapes and the store's options, shared by
// the modules that build them (store.mjs, locations.mjs) and the one that
// renders them (summary.mjs).
// Types only: the other modules reference it through JSDoc `@import`, which
// Node never loads.

/** @import { HeardBy } from './links.mjs' */
/** @import { Bounds } from './sanitize.mjs' */

/**
 * A site listed in infrastructure.json, checked by cleanInfrastructure
 * (locations.mjs): `id` is a lower-case node id, `name` and `area` are its
 * public labels, and `role` is shown until the node reports its own.
 * @typedef {{ id: string, name?: string, area?: string, role?: string }} InfrastructureSite
 */

/**
 * A node heard on the mesh. Names are cleaned (cleanName), the position is
 * rounded and inside the region, and `heardBy` holds its gateway links (see
 * links.mjs). Times are epoch ms.
 * @typedef {object} MeshNode
 * @property {string} id
 * @property {string | null} longName
 * @property {string | null} shortName
 * @property {string | null} role
 * @property {string | null} hw
 * @property {number} firstHeard
 * @property {number} lastHeard
 * @property {{ lat: number, lon: number, at: number } | null} pos
 * @property {Telemetry | null} telemetry
 * @property {HeardBy} heardBy
 */

/**
 * A node's latest device metrics, in percent (null: not reported), and when
 * they arrived.
 * @typedef {{ channelUtilization: number | null, airUtilTx: number | null, at: number }} Telemetry
 */

/**
 * A gateway: when it last uploaded, and how many uploads it made in each
 * hour, keyed by the hour's start (epoch ms).
 * @typedef {{ lastUpload: number, uploads: Record<string, number> }} Gateway
 */

/**
 * The store's limits and windows (see DEFAULTS in store.mjs).
 * `positionBounds` null turns the regional check off.
 * @typedef {object} StoreOptions
 * @property {number} retentionDays
 * @property {number} activeHours
 * @property {number} gatewayOnlineMinutes
 * @property {number} routerUpHours
 * @property {number} dedupeMinutes
 * @property {number} unseenGraceDays
 * @property {number} maxNodes
 * @property {number} maxGateways
 * @property {number} maxHeardBy
 * @property {number} maxSeen
 * @property {number} maxSnapshotNodes
 * @property {Bounds | null} positionBounds
 */

export {};
