// Time units and the hour bucket every rolling count is keyed by. Shared by
// the traffic counter, the snapshot rows and the input checks.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * The start of the hour `t` falls in (epoch ms).
 * @param {number} t
 */
export const hourStart = (t) => Math.floor(t / HOUR) * HOUR;
