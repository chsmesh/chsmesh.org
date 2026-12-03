// Installed-app icons, built to /icons/<name>.png. See src/utils/appIcons.mjs.
import type { APIRoute, GetStaticPaths } from 'astro';
import { APP_ICONS, renderAppIcon } from '../../utils/appIcons.mjs';

export const getStaticPaths = (() => Object.keys(APP_ICONS).map((name) => ({ params: { name } }))) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ params }) => {
  const { name } = params;
  if (!name || !(name in APP_ICONS)) return new Response(null, { status: 404 });
  return new Response(await renderAppIcon(name), { headers: { 'Content-Type': 'image/png' } });
};
