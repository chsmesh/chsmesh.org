// Installed-app icons, built to /icons/<name>.png. See src/build/appIcons.ts.
import type { APIRoute, GetStaticPaths } from 'astro';
import { APP_ICONS, isAppIconName, renderAppIcon } from '../../build/appIcons.ts';

export const getStaticPaths = (() => Object.keys(APP_ICONS).map((name) => ({ params: { name } }))) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ params }) => {
  const { name } = params;
  if (!name || !isAppIconName(name)) return new Response(null, { status: 404 });
  return new Response(await renderAppIcon(name), { headers: { 'Content-Type': 'image/png' } });
};
