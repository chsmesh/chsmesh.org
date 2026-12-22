// The size of a share card (Open Graph / Twitter image): the default
// public/og-image.png and the per-page cards src/build/ogImage.ts draws. Kept
// apart from that renderer so Layout.astro can state the size in its
// og:image:width/height tags without loading the renderer into every page.

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
