# Copilot Instructions for CHS Mesh

## Project Overview

CHS Mesh is an Astro-based static website for Charleston's Meshtastic community. It showcases live network status, community meetups, educational guides, and hardware resources. The site emphasizes off-grid communication and community-driven content.

**Tech Stack**: Astro 7, Tailwind CSS 4, TypeScript, Markdown (content). `package.json` is the source for exact versions.

Besides the static site there are two small Node services with no dependencies, each with its own Dockerfile, which nginx proxies under `/api/`:
- `services/submissions/`: the public submission forms and CMS sign-in (`docs/cms-and-submissions.md`).
- `services/status/`: the MQTT collector behind `/status` (`docs/status.md`).

### Astro 7 specifics (`astro.config.mjs`)
- **Node floor**: `engines.node` is `>=22.23.4`. CI and the Docker images run Node 22.
- **Markdown processor**: `markdown.processor` is `unified({ rehypePlugins })` from `@astrojs/markdown-remark`, because the site's rehype plugins (`src/build/rehypePlugins.ts`) need the remark/rehype pipeline and not Astro's default processor. Add a rehype plugin to that list, not to a top-level `markdown.rehypePlugins`.
- **`compressHTML: true`** is set on purpose: Astro 7's default (`'jsx'`) strips the whitespace between inline elements, and the templates rely on it being kept.
- **`trailingSlash: 'always'`**: internal links end in `/`.
- **No inline scripts**: `vite.build.assetsInlineLimit: 0` keeps scripts external because the CSP is `script-src 'self'`. Never add an inline `<script>` body or an inline event handler; CI fails the build if `dist/` contains one.
- **Images**: `passthroughImageService()`, so there is no `sharp` and no build-time resizing.

## Architecture & Data Flow

### Content Collections (Astro Content API)
Content is organized in `src/content/` with schema validation in `src/content.config.ts`:
- **meetups**: Community events with dates, locations, optional coordinates for map display. `src/content/meetups/` exists (kept in git by a `.gitkeep`) but holds no entries yet — add the first `.md` file there.
- **guides**: Tutorials with difficulty levels (beginner/intermediate/advanced) and categories (getting-started, preparedness, hardware, software, network, troubleshooting). Optional `readingTime`, `prerequisites`, `lastUpdated`, `meshSettings` (shows the local mesh settings card from `global/mesh.md`) and `handbook` (includes the guide in `/handbook/`). There is no `featured` field on guides.
- **resources**: Hardware specifications and community links, in `src/content/resources/`.
- **glossary**: JSON files, one per term (`term`, `definition` ≤ 200 chars, optional `explanation`, `aliases`, `related`). Rendered at `/glossary/`; the file name is the entry's anchor. `astro.config.mjs` reads them with `loadGlossaryTerms()` (`src/build/glossaryTerms.ts`) and passes them to `rehypeGlossaryLinks`, which links the first mention of each term or alias in guide markdown (never in headings, code or existing links).
- **troubleshooting**: JSON files, one per starting problem, rendered at `/troubleshooting/`; the file name is the problem's anchor. Each holds `steps` (`question` with `yes`/`no`, `fix` with an optional `next`, `ask`) that point at each other by `id`. The schema runs `validateFlow()` (`src/utils/troubleshooting.ts`), which rejects a dangling id, a loop, or an unreachable step; the page runs `validateFlows()`, which rejects a file name that cannot be an anchor and a `#<flow>` link to a problem that does not exist. Every step is in the HTML with the answers as anchor links, so the page works without JavaScript; `src/client/troubleshooter.ts` only narrows it to one step at a time. Change the tree in the JSON, never in the page.
- **taxonomies**: Display labels, descriptions, and icons for guide categories/difficulties, resource categories, and meetup statuses/badges. A single entry, `src/content/taxonomies/default.md`, read through `src/utils/taxonomy.ts`.
- **builds**: Member build gallery (`/builds/`). Entries in `src/content/builds/`, photos in `src/assets/builds/` referenced relative to the entry and validated with the `image()` schema helper. No entries yet, and `src/assets/builds/` does not exist until the first build adds it.
- **global**: Site metadata and per-page copy, as Markdown files in `src/content/global/`: site settings (`site.md`, `navigation.md`, `footer.md`), the local mesh settings (`mesh.md`), and one file per page. The schema is a discriminated union on the `type` frontmatter field, so each file must declare its `type`.

### Page Generation
- Static routes: `src/pages/` → predictable URLs (index.astro → /, about.astro → /about)
- Dynamic content routes: `[slug].astro` files generate pages from collections (e.g., `/guides/[slug]`, `/meetups/[slug]`)
- Dynamic routes use `getStaticPaths()` to generate all collection items at build time
- Uses `getCollection()` and `render()` from `astro:content` for content access

### Styling
- Tailwind CSS 4 with @tailwindcss/vite plugin configured in `astro.config.mjs`
- Global styles in `src/styles/global.css` (utility classes like `.btn-primary`, `.stat-card`, badge variants)
- Component-scoped styles use `<style>` tags in .astro files
- Grid-based layouts use Tailwind's grid system with responsive breakpoints (md:, lg:)

## Key Workflows

### Adding Content
1. Create markdown file in `src/content/{collection}/` with YAML frontmatter matching schema
2. For guides: Must include `title`, `description`, `difficulty`, `category`; `order` determines page sort (default 0)
3. For meetups: Must include `title`, `date`, `location`, `description`; `endDate` and `coordinates` (for the map) are optional
4. Markdown content uses standard GFM syntax; rendered via Astro's render() function
5. Build automatically generates pages; no manual registration needed
6. A new field needs three edits that stay in step: the zod schema in `src/content.config.ts`, the CMS field in `public/admin/config.yml`, and the content files

### Adding Components
- All components in `src/components/` use .astro format (not JSX/React)
- Component naming: `PascalCase.astro` (e.g., `GuideCard.astro`, `MeetupCard.astro`)
- Import components and collections in page frontmatter (YAML before first ---)
- Use component props for data passing; define Props interface with TypeScript for type safety
- Example: `GuideCard.astro` accepts `{guide: CollectionEntry<'guides'>}` and destructures `guide.data` properties

### Development Commands
```bash
npm run dev        # Start localhost:4321 with hot reload
npm test           # node --test — every suite under test/ (the test/dist/ ones skip themselves)
npm run test:site  # the site and security suites only (what the CI `site` job runs)
npm run test:build # checks dist/ itself; run after `npm run build`
npm run test:submissions   # services/submissions
npm run test:status        # services/status
npm run check      # astro check (types plus content-collection schemas), then tsc on src/sw (the service worker), services/status and services/submissions
npm run build      # Generate dist/ for production (also emits sitemap-index.xml)
npm run build:pdf  # print the guide and handbook PDFs into dist/downloads/
npm run check:links        # internal link check of dist/ (needs lychee installed)
npm run preview    # Test built site locally
npm run astro ...  # Pass through Astro CLI commands
```

`check` is not part of `build`; CI runs both.

### Offline PDFs
- `npm run build:pdf` (`scripts/build-pdfs.mjs`, run after `npm run build`) prints every guide page and `/handbook/` to `dist/downloads/*.pdf` with headless Chromium. The Dockerfile and CI run it; the PDFs are never committed.
- `/handbook/` (`src/pages/handbook.astro`) bundles the guides with `handbook: true` in their frontmatter plus the glossary.
- Print output comes from the `@media print` block in `src/styles/global.css`. Mark screen-only elements with the `no-print` class.
- PDF file names and URLs come from `src/utils/downloads.ts`; never hand-write a `/downloads/...` path.

## Project-Specific Conventions

### Content Frontmatter Patterns
- Dates use ISO format. A meetup's `date` and `endDate` without a UTC offset are Charleston time (`"2026-02-15T18:00"`); a date on its own is an all-day meetup. See `parseMeetupDate` in `src/utils/meetupDates.ts`
- Difficulty badges: `badge-beginner` (green), `badge-intermediate` (yellow), `badge-advanced` (red)
- Featured items: `featured: true` sorts a resource first and highlights it, and puts a build on the home page. Guides have no such field, and no page reads a meetup's `featured`
- Ordering: `order` field controls sort precedence in collections (lower = earlier in list)

### Layout Structure
- All pages extend `src/layouts/Layout.astro`, which handles SEO metadata, header/footer
- Pass `title`, `description`, and `ogImage` props to Layout for page-specific metadata
- Header navigation comes from `src/content/global/navigation.md`; the footer (brand blurb, quick links, community links, copyright, trademark) comes from `src/content/global/footer.md`. Update the matching file — editing `navigation.md` does not change the footer.

### Component Composition
- Cards (GuideCard, MeetupCard, ResourceCard) expect collection item objects with `data` and `id` properties
- Category/difficulty/status labels: resolve them through `getTaxonomyLabels()` in `src/utils/taxonomy.ts`, which reads `src/content/taxonomies/default.md`. Never hand-write a local lookup object — component-private maps drifted from the authored taxonomy (a card said "Device" where the taxonomy says "Devices"). Cards resolve their own labels, so pages do not drill taxonomy props through them
- Upcoming vs. past meetups: list them with `splitMeetupsByTime()` from `src/utils/meetupDates.ts` (upcoming soonest first, past most recent first), or test one with `isPastMeetup()` (upcoming is `!isPastMeetup()`). They compare against `meetupEndsAt()` (`endDate`, or 3 hours after the start, or the end of the day for a date-only meetup), so an event that has started but not ended still counts as upcoming; a bare `data.date >= now` test would drop it from the listing mid-event. The pages are static, so also emit `data-ends-at` and the `data-meetup-*` attributes described in `src/client/meetupStatus.ts`, which re-decides past/upcoming in the browser
- Page copy: load it with `getGlobal(type)` from `src/utils/global.ts` rather than `getEntry('global', id)` plus `?? ''` fallbacks. Each entry's file is named after its `type` (`src/content/global/<type>.md`). It throws on a missing entry or a `type` field that does not match the file name, so an authoring mistake fails the build instead of rendering a blank heading
- Button links: render them with `<CtaLink cta={{ label, href, variant }} size? />` (`src/components/CtaLink.astro`). Pass a `ctaSchema` entry as it is: CtaLink resolves `@links.*` tokens and the trailing slash itself, and gives a link to another website the new-tab attributes, the icon and the screen-reader note. A plain text link from `resolveSiteLink()` renders with `SiteLink.astro`. For a `<button>` or an internal anchor that needs more than CtaLink offers, build the class with `getCtaClass(variant, size?)` from `src/utils/cta.ts` rather than hand-writing `btn-*` classes. Sort guides with `sortGuides()` (`src/utils/guideOrder.ts`), passing `await getGuideCategoryOrder()` (`src/utils/taxonomy.ts`) as the category order, and glossary entries with `sortGlossaryEntries()` (`src/utils/glossary.ts`)
- Relay host offers: the form on `/relay-sites/` uses the contact-only `host` kind, which the submissions service forwards to the moderators' Discord and never writes to the repository. Never add a street address field to it, and keep `areas.items` in `relay-sites.md` at neighborhood level

## Common Patterns & Examples

### Filtering & Sorting Collections
```astro
const allGuides = await getCollection('guides');
const home = await getGlobal('home');
const featured = sortGuides(allGuides, await getGuideCategoryOrder())
  .filter((g) => g.data.category === home.guidesSection.category)
  .slice(0, 3);
```

### Rendering Dynamic Content
```astro
const { guide } = Astro.props;
const { Content } = await render(guide);
// Use <Content /> component to render markdown HTML
```

### Where code lives

Modules under `src/` are sorted by runtime; README.md "Where code lives" has
the rules and edge cases. Browser code goes in `src/client/` (the submission
form in `src/client/form/`), build-time-only code (rehype plugins, image and
QR rendering) in `src/build/`, and helpers that pages, build code or browser
code share in `src/utils/`. A browser entry point is
`setUp<Feature>({ root, win, ...settings })`, called once from an Astro
`<script>`.

### Shared Utilities (`src/utils/`)

Enum-to-label maps, meetup date logic, page-copy loading, and CTA classes are
centralized. Reach for these instead of re-deriving them in a component:

```astro
---
import { getTaxonomyLabels } from '../utils/taxonomy.ts';
import { splitMeetupsByTime } from '../utils/meetupDates.ts';
import { getGlobal } from '../utils/global.ts';
import CtaLink from '../components/CtaLink.astro';

// Display labels, straight from src/content/taxonomies/default.md.
// Shape: { guideCategories, guideDifficulties, resourceCategories,
//          meetupStatuses, meetupBadges }, each a Record<string, string>.
const labels = await getTaxonomyLabels();
const difficultyLabel = labels.guideDifficulties[guide.data.difficulty];

// End-date aware: a running event stays "upcoming" until meetupEndsAt() passes.
// Upcoming soonest first, past most recent first.
const { upcoming, past } = splitMeetupsByTime(allMeetups);

// Required page copy; throws if the entry is missing or its `type` disagrees.
const guidesPage = await getGlobal('guides');

---

<!-- The CTA as authored: CtaLink resolves its href and handles new tabs. -->
<CtaLink cta={guidesPage.contribute.cta} size="lg" />
```

Badge *color* classes (`badge-beginner` / `badge-intermediate` /
`badge-advanced`) are still plain Tailwind utility names from
`src/styles/global.css` — only the human-readable text comes from the taxonomy.

### Utility Class Naming
- Buttons: `.btn-primary` (colored), `.btn` (secondary)
- Spacing: `.container-wide` for page padding/centering
- Responsive grids: `grid grid-cols-2 md:grid-cols-4` pattern for mobile-first layouts
- Stats cards: `.stat-card` with `.stat-value` and `.stat-label` child classes

## External Dependencies & Integration Points

- **Astro Content API**: Core data layer; schema validation prevents invalid frontmatter
- **Tailwind CSS**: All styling; no custom CSS classes outside `src/styles/global.css` except component-scoped styles
- **Site Config** (`astro.config.mjs`): `site: 'https://chsmesh.org'` sets canonical URLs for SEO and is the origin `@astrojs/sitemap` uses for `sitemap-index.xml`
- **Community Links**: `src/content/global/site.md` has one `links` map (Discord, GitHub, and repo) — there is no separate `social` list. Page copy refers to them with `@links.<key>` tokens, resolved by `resolveHref()` in `src/utils/siteLinks.ts`; used in footer/nav and in CTA hrefs
- **nginx** (`nginx.conf` + `security-headers.conf`): security headers live in the include, and **any `location` that declares an `add_header` must re-`include` `security-headers.conf`** or it serves none of them — see the deployment section of `README.md`

## Debugging & Troubleshooting

- Build errors usually indicate schema violations in frontmatter - validate against `src/content.config.ts` schema
- Dynamic routes not generating? Check `getStaticPaths()` returns correct `params` and `props` objects
- Styling issues? Verify Tailwind class names are spelled correctly; check responsive breakpoint syntax
- Collection queries return empty? Confirm markdown files are in `src/content/{collection}/` directory with correct schema

---
Version numbers are deliberately not repeated here: read them from `package.json`.
