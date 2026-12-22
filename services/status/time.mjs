// Time units, the hour bucket every rolling count is keyed by and the block
// infrastructure activity is kept in. Shared by the store, the traffic
// counter, the snapshot rows and the input checks.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * The start of the hour `t` falls in (epoch ms).
 * @param {number} t
 */
export const hourStart = (t) => Math.floor(t / HOUR) * HOUR;

// Infrastructure activity is kept (store.mjs, and its saved infraBlocks) and
// shown (summary.mjs) in 3-hour blocks.
export const BLOCK_HOURS = 3;

/**
 * The start of the activity block `t` falls in (epoch ms).
 * @param {number} t
 */
export const blockStart = (t) => Math.floor(t / (BLOCK_HOURS * HOUR)) * BLOCK_HOURS * HOUR;
