// The installed-app icons named in public/manifest.webmanifest and the iOS
// home-screen icon, drawn at build time from the same mark as
// public/favicon.svg and served from /icons/<name>.png
// (src/pages/icons/[name].png.ts). Generated rather than committed so the
// sizes cannot drift from the favicon.
import { APP_ICON_SPECS, type AppIconName, type AppIconShape } from '../utils/appIconPaths.ts';
import { svgToPng } from './ogImage.ts';

const TEAL = '#0d9488';

// public/favicon.svg without its round background.
// test/site/offline.test.mjs checks the two stay in step.
export const MARK = `
  <circle cx="64" cy="64" r="8" fill="white" />
  <path d="M80.5 47.5a24 24 0 0 1 0 33.9" stroke="white" stroke-width="6" stroke-linecap="round" fill="none" />
  <path d="M47.5 47.5a24 24 0 0 0 0 33.9" stroke="white" stroke-width="6" stroke-linecap="round" fill="none" />
  <path d="M92.3 35.7a40 40 0 0 1 0 56.6" stroke="white" stroke-width="6" stroke-linecap="round" fill="none" />
  <path d="M35.7 35.7a40 40 0 0 0 0 56.6" stroke="white" stroke-width="6" stroke-linecap="round" fill="none" />`;

const svg = (background: string, scale: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${background}` +
  `<g transform="translate(64 64) scale(${scale}) translate(-64 -64)">${MARK}</g></svg>`;

// The favicon as is: a disc on a transparent square.
const round = svg(`<circle cx="64" cy="64" r="60" fill="${TEAL}" />`, 1);
// Full-bleed square for platforms that cut their own shape out of the icon
// (Android adaptive icons, iOS). The mark is shrunk to stay inside the
// central 80% circle that every mask keeps.
const square = svg(`<rect width="128" height="128" fill="${TEAL}" />`, 0.78);

const SHAPES: Record<AppIconShape, string> = { round, square };

export const APP_ICONS = Object.fromEntries(
  Object.entries(APP_ICON_SPECS).map(([name, { size, shape }]) => [name, { size, svg: SHAPES[shape] }])
) as Record<AppIconName, { size: number; svg: string }>;

export const isAppIconName = (name: string): name is AppIconName => Object.hasOwn(APP_ICONS, name);

export const renderAppIcon = (name: AppIconName) => svgToPng(APP_ICONS[name].svg, APP_ICONS[name].size);
