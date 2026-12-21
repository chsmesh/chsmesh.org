/**
 * The numbers the status page's stats bar can show. `src/content.config.ts`
 * builds the status page's `stats[].key` enum from this list, and
 * renderStats in src/client/statusPage.ts fills in one tile per key;
 * test/site/status-page.test.mjs renders a tile for each key here, so a key
 * added without a renderer fails it.
 */
export const STATUS_STAT_KEYS = ['activeNodes', 'infrastructure', 'gatewaysOnline', 'packets24h', 'channelUtilization'] as const;

export type StatusStatKey = (typeof STATUS_STAT_KEYS)[number];
