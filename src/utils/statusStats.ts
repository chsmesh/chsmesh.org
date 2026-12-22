/**
 * The numbers the status page's stats bar can show. `src/content.config.ts`
 * builds the status page's `stats[].key` enum from this list, and
 * statValues in src/client/statusPage.ts gives one tile's text per key,
 * typed by StatusStatKey, so a key added here without a value there fails
 * `npm run check`; test/site/status-page.test.mjs renders a tile for each key.
 */
export const STATUS_STAT_KEYS = ['activeNodes', 'infrastructure', 'gatewaysOnline', 'packets24h', 'channelUtilization'] as const;

export type StatusStatKey = (typeof STATUS_STAT_KEYS)[number];
