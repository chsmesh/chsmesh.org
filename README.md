# CHS Mesh - Charleston's Mesh Radio Community Hub

A community-driven static website showcasing Charleston's mesh radio network. Built with [Astro](https://astro.build) and [Tailwind CSS](https://tailwindcss.com), this site features live network status, community meetups, educational guides, and hardware resources.

**Live Site**: [chsmesh.org](https://chsmesh.org)

## About CHS Mesh

CHS Mesh promotes off-grid communication resilience and community collaboration through LoRa mesh radio. The local network runs on Meshtastic today, and the group is open to MeshCore and other LoRa mesh projects. Our website documents:

- **Community Meetups**: Scheduled gatherings for testing, learning, and networking
- **Educational Guides**: Beginner-to-advanced tutorials covering setup, hardware, and troubleshooting
- **Hardware Resources**: Radio specifications and software links
- **Glossary and Troubleshooter**: Plain-language definitions at `/glossary`, linked from the guides, and step-by-step fault finding at `/troubleshooting`
- **Member Builds**: A gallery of members' nodes at `/builds`
- **Relay Sites**: A "help wanted" page at `/relay-sites` that lists the neighborhoods needing coverage and lets building owners offer a site; offers go privately to the moderators and are never published
- **Network Status**: Live health of the LoCoMesh network at `/status` - infrastructure, gateways, activity, channel load, and a list and map of the nodes gateways hear (the map shows those that broadcast a position) - from the status service (see [docs/status.md](docs/status.md))

## Tech Stack

- **Framework**: [Astro 7](https://astro.build)
- **Styling**: [Tailwind CSS 4](https://tailwindcss.com)
- **Language**: TypeScript
- **Content**: Markdown with YAML frontmatter

## Getting Started

### Prerequisites

- Node.js 22.23.4 or newer (the `engines` floor in `package.json`). CI and the
  Docker images run Node 22, so that is the tested version.
- npm. The lockfile is `package-lock.json` and `package.json` uses an npm
  `overrides` block, so other package managers are not supported.

### Installation

```bash
git clone https://github.com/chsmesh/chsmesh.org.git
cd chsmesh.org
npm install
```

### Development

```bash
npm run dev
```

Visit `http://localhost:4321` to see your changes live.

### Building for Production

```bash
npm run check     # astro check (TypeScript and content-collection schemas), then tsc on src/sw (the service worker), services/status and services/submissions
npm run build     # static output in dist/
npm run preview   # serve dist/ locally
```

`npm run check` is a separate gate, not part of `npm run build`; CI runs both.

### Offline PDFs

Every guide has a "Download PDF" link, and `/handbook/` bundles the guides
marked `handbook: true` with the whole glossary into one field handbook. The
PDFs are **not in git and not produced by `npm run build`**: a second step
prints the built pages with headless Chromium into `dist/downloads/`.

```bash
npx playwright-core install chromium-headless-shell   # once
npm run build && npm run build:pdf
```

The `Dockerfile` runs both, so the production image always has the PDFs; under
`npm run dev` and after a plain `npm run build` the download links 404. Set
`PDF_CHROMIUM_PATH` to print with an already-installed Chromium or Chrome
instead of the downloaded one.

The PDFs use the site's print stylesheet (`src/styles/print.css`), which also makes the browser's own "Print / Save
as PDF" clean on every page. Add the `no-print` class to anything that should
stay off paper. File names and URLs live in `src/utils/downloads.ts`.

### Offline mode

After one visit, the guides, the field handbook, the glossary and the other
core pages open without a connection, and the site can be installed to a
phone's home screen. Nothing is committed for this; `npm run build` writes it:

| Piece | Where |
| --- | --- |
| Service worker, `/sw.js` | Written into `dist/` when the build finishes by `src/integrations/offline.ts`, from the worker in `src/sw/service-worker.js` |
| Web app manifest | `public/manifest.webmanifest` |
| App icons, `/icons/*.png` | Drawn at build time from the favicon mark (`src/build/appIcons.ts`) |
| "Available offline" badge and offline banner | `src/components/OfflineIndicator.astro` and `Layout.astro`, driven by `src/client/offlineUi.ts` |
| Page for a URL that was never saved | `src/pages/offline.astro`, copy in `src/content/global/offline.md` |

How it behaves:

- **At install** the worker saves every built page except `/admin/` and
  `/status/`, with the CSS, scripts and images those pages use
  (`npm run test:build` fails if any one file is 500 kB or more). The PDFs
  and the build gallery's photos are not included.
- **Anything else a visitor opens** - a meetup page, a downloaded PDF - is
  saved as they go, in a second cache that deploys do not clear. After each
  deploy the worker drops the hashed `/_astro/` files in it that no saved page
  uses any more.
- **Pages are network first**, so an edit shows as soon as it is deployed. The
  saved copy is used when the request fails, the server answers 5xx, or there
  is no answer within three seconds (a phone with signal but no connection).
  A page that was never saved gets ten seconds, then the offline page.
- **Updates**: `sw.js` carries a fingerprint of everything it saves. A deploy
  that changes any of it changes `sw.js`, and each visitor's browser then
  updates its copy in the background on their next visit. nginx serves
  `sw.js` with `Cache-Control: no-cache` for this reason. `sw.js` also lists a
  hash for every page, so the browser downloads only the files that changed
  and copies the rest from what it already holds.
- **Open tabs** keep working through an update. The previous version's hashed
  `/_astro/` files are kept for one more version, for a tab that still shows
  a page from before the deploy.
- **Never cached**: `/api/` (forms, live status data) and `/admin/`.
- **Pages that need a connection**: forms mark their submit button as
  unavailable while the browser is offline. `/status/` shows an offline
  notice in place of its numbers and loads them once the connection is back;
  it never gets the "Available offline" badge. `LIVE_ONLY_PAGES` in
  `src/utils/offlineContract.ts` lists such pages, and keeps them out of both
  the badge and the install download.

A new page is saved automatically. To keep one out of the install download,
add it to `NOT_PRECACHED` in `src/integrations/offline.ts` (or, for a page
that is only a frame around live data, to `LIVE_ONLY_PAGES`).

**Removing offline mode.** Deleting the integration is not enough: a worker
already on a visitor's device keeps serving its saved pages whenever they are
offline. Change `offline()` to `offline({ retired: true })` in
`astro.config.mjs`, and `setUpOffline({ enabled: false })` in `Layout.astro`.
The build then writes a `sw.js` that deletes the saved files and unregisters
the worker (`src/sw/retired-service-worker.js`). Leave that file deployed.

`npm run dev` has no service worker (and removes one left on that port by a
preview). To try offline mode locally, serve a build: `npm run build && npm run
preview`, load a page, then switch DevTools to offline.

The build also emits a sitemap:
[`@astrojs/sitemap`](https://docs.astro.build/en/guides/integrations-guide/sitemap/)
is registered in `astro.config.mjs`, so `dist/` gets `sitemap-index.xml` and
`sitemap-0.xml`, generated from the configured `site: 'https://chsmesh.org'`
origin. `public/robots.txt` allows all crawlers and points at that index.

Search engines also get schema.org data (JSON-LD) in the page `<head>`: the
organization on the home page, an `Event` on each meetup and an `Article` on
each guide. `src/utils/structuredData.ts` builds it from the same content
the page shows. A page's `<title>` is its own title followed by the site name
from `src/content/global/site.md`; a title that already names the site, as the
home page's `pageTitle` does, is used as written.

### Site-wide pages and assets

| Path | Purpose |
| --- | --- |
| `src/pages/404.astro` | Builds to `dist/404.html`; nginx serves it through `error_page 404` |
| `public/robots.txt` | Crawler policy plus the `Sitemap:` pointer |
| `public/og-image.png` | 1200×630 default Open Graph / Twitter card, used by `Layout.astro` when a page passes no `ogImage` |
| `public/manifest.webmanifest`, `src/pages/icons/` | Web app manifest and its generated icons; see [Offline mode](#offline-mode) |
| `src/pages/og/` | Per-page 1200×630 share cards, built to `/og/guides/<slug>.png` and `/og/meetups/<slug>.png` and used as that page's `og:image` |

Each guide and meetup gets its own share card, so a link pasted into Discord,
Signal or Facebook shows the guide's title, difficulty and category, or the
meetup's title, date and time (Charleston time) and venue. The cards are drawn
at build time by `src/build/ogImage.ts` (Satori for layout, the WebAssembly
build of resvg for the PNG) with the Inter font from `@fontsource/inter`, all
read from `node_modules`, so the build fetches nothing. Apps cache a share
image by its URL, so each `og:image` URL ends in a `?v=` fingerprint of the
card's content: an edited title or a rescheduled meetup gets a fresh image.
Characters outside Latin and Latin Extended (emoji, arrows, other scripts)
are left off the card, as the bundled fonts cannot draw them.

## Environment variables

The submission forms POST to the same-origin submissions service at
`/api/submit/<kind>`; see [docs/cms-and-submissions.md](docs/cms-and-submissions.md)
for that service, the CMS at `/admin/`, and their configuration.

| Variable | Used by |
| --- | --- |
| `PUBLIC_SUBMIT_BASE` | Path prefix the forms POST to. Optional; defaults to `/api/submit`. Must be a same-origin path that nginx and the submissions service route. |
| `PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile widget on the forms. Empty disables it. |

The status service (`services/status`) reads `STATUS_MQTT_PASSWORD` and a few
optional `STATUS_*` variables at runtime; see [docs/status.md](docs/status.md).

**Local development**: copy the template and fill in the values you need.

```bash
cp .env.example .env
npm run dev
```

**Docker**: the variables are `ARG`s in the `Dockerfile`, so pass them at build
time with `--build-arg`, or via `build.args` in `docker-compose.yml`.

Because the site is static, these values are **baked into the generated HTML/JS
at build time**. They are public by design — never put a secret in a `PUBLIC_*`
variable. Changing one therefore requires a rebuild and, for production, a
redeploy; changing the running container's environment has no effect.

## Project Structure

```
src/
├── build/              # Build-time only: rehype plugins, share image, icon and QR rendering
├── client/             # Runs in the browser: scripts behind each page's <script> blocks
│   └── form/           # The submission form's browser modules
├── components/         # Astro components
├── content.config.ts   # Zod schemas and loaders for every collection
├── content/
│   ├── glossary/       # Glossary terms (JSON, one per term) — auto-linked from guides
│   ├── troubleshooting/ # Troubleshooter decision trees (JSON, one per problem)
│   ├── guides/         # Tutorial content (Markdown)
│   ├── meetups/        # Community events (Markdown) — no entries yet (.gitkeep)
│   ├── resources/      # Hardware and software resources (Markdown)
│   ├── builds/         # Member build gallery (Markdown) — no entries yet (.gitkeep)
│   ├── taxonomies/     # Category/difficulty/status labels and icons (default.md)
│   └── global/         # Site configuration and page copy, one Markdown file per page or shared block
├── integrations/       # Build hooks (writes the offline service worker)
├── layouts/            # Page templates
├── pages/              # Static and dynamic routes
├── styles/             # Global Tailwind CSS
├── sw/                 # Service worker source (see Offline mode)
└── utils/              # Shared content and data helpers (pages, build and browser)
services/
├── submissions/        # Form submissions and CMS sign-in (see docs/cms-and-submissions.md)
└── status/             # Collector behind /status (see docs/status.md)
test/                   # node:test suites: site/, security/, submissions/, status/, and
                        # dist/ and dist-fixtures/, which check the built site;
                        # fixtures/ holds the meetups and builds CONTENT_FIXTURES=1 loads
```

Two collections are defined and routed but currently hold no entries:

- **meetups** — `src/content/meetups/` exists and is kept in git by a `.gitkeep`
  file; it just has no entries. Add the first `.md` file there. The `/meetups`
  and `/meetups/<slug>` routes are already wired up.
- **builds** — the member build gallery at `/builds` and `/builds/<slug>`.
  Entries normally arrive through the "Share Your Build" form on `/builds`,
  which uploads photos and opens a pull request; see
  [docs/cms-and-submissions.md](docs/cms-and-submissions.md#build-photos).
  Build photos go in `src/assets/builds/`, which does not exist until the
  first build adds it.

There is no node directory to maintain: `/status` maps the nodes gateways
actually hear, and `/map` redirects there. Fixed infrastructure is listed in
`services/status/infrastructure.json` (see [docs/status.md](docs/status.md)).

`src/content/global/` holds the site settings (`site.md`, `navigation.md`,
`footer.md`), the local mesh settings shown in guides (`mesh.md`), and one
file of copy per page (`home.md`, `about.md`, `guides.md` and so on). Each
one carries a `type` field that selects its branch of the discriminated-union
schema in `src/content.config.ts`.

### Where code lives

`src/` modules are sorted by where they run. Ask which runtimes import a
module, and put it in the folder for that answer:

| Folder | Holds | May import |
| --- | --- | --- |
| `src/client/` | Code that ships to the browser: modules an Astro `<script>` block imports, and their browser-only helpers. The submission form's modules sit together in `src/client/form/`. | `src/utils/` |
| `src/build/` | Code that runs only while the site is built and never ships: the rehype plugins (`astro.config.mjs` loads `rehypePlugins.ts`), and the renderers for share images, app icons and QR codes (Satori, resvg, qrcode-generator). | `src/utils/` |
| `src/integrations/` | Astro integrations, the build hooks `astro.config.mjs` registers (`offline.ts` writes the service worker and its file list). Build-only, like `src/build/`. | `src/utils/`, `src/build/` |
| `src/utils/` | Everything shared: the content and data helpers that pages and components call while rendering, and any module that more than one runtime imports. | `src/utils/` only |

Neither `src/client/` nor `src/build/` imports the other, `src/client/` does
not import `src/integrations/` or the reverse, and `src/utils/`
imports nothing outside itself (save the one service file described under
"Code shared with the services"), so a build-only dependency cannot reach the
browser bundle by way of a shared helper. A schema building block a
`src/utils/` module needs, such as the CTA variants, lives in `src/utils/`
and `src/content.config.ts` imports it, not the other way round. An Astro `<script>` block is browser code, so it
may not import `src/build/` or `src/integrations/` either; `test/site/module-layout.test.mjs` checks
all of this. Astro components stay in `src/components/`, and
`src/integrations/` keeps its name because Astro calls these hooks
integrations.

Edge cases:

- **Used by the browser and the build.** A module goes to `src/utils/`.
  `troubleshooting.ts` (the content schema and `troubleshooter.ts` both use
  it), `downloads.ts` (`astro.config.mjs`, `scripts/build-pdfs.mjs` and
  the handbook page's link rewriting in `src/client/handbookLinks.ts`) and
  `form/formContract.ts` (`SubmissionForm.astro` and `src/client/form/`)
  are examples. The form's two modules sit in `src/utils/form/`, mirroring
  `src/client/form/`; the rest of `src/utils/` stays flat until another
  theme grows past a few files.
- **Only pages use it.** Shared still means `src/utils/`:
  `form/formConfigs.ts` is read only by the pages that render a form. A `src/utils/` module that
  imports a Node built-in or an `astro:*` virtual module (`astro:content`
  runs only while pages render) must never be imported from `src/client/`
  or an Astro `<script>` block, directly or through another module;
  `test/site/module-layout.test.mjs` checks this too. Reading files with
  `node:fs` at build time belongs in `src/build/` (`glossaryTerms.ts` reads
  the glossary entries for `astro.config.mjs`).
- **Small data next to a renderer.** `appIconPaths.ts` (icon names and URLs)
  stays in `src/utils/`, apart from `src/build/appIcons.ts`, so
  `Layout.astro` can link an icon without loading the renderer.
  `ogImageSize.ts` (the share card size) does the same for
  `src/build/ogImage.ts`.
  `test/site/offline.test.mjs` fails if `Layout.astro` imports `appIcons` or
  `ogImage`.

Names in `src/client/`:

- **No `Client` suffix.** The folder already says the module runs in the
  browser.
- **Same name as another folder's module.** Name the browser module after
  what it does instead: `glossaryUi.ts` beside `utils/glossary.ts`,
  `offlineUi.ts` beside `integrations/offline.ts`, and `statusPage.ts`,
  `statusPolling.ts` and `statusSummary.ts` for the three parts of the status
  page. A module may share its name with the one component it drives
  (`modal.ts` and `Modal.astro`, `form/submissionForm.ts` and
  `SubmissionForm.astro`).

Browser entry points, the function an Astro `<script>` calls once to attach
behaviour to the page's markup:

- **Name.** `setUp<Feature>`, for example `setUpTroubleshooter` or
  `setUpModals`.
- **Arguments.** One options object. The page comes in through two keys with
  the same name everywhere: `root`, the markup to work on (default
  `document`), and `win` (default `window`). Settings and test doubles sit
  in the same object: `setUpOffline({ enabled })`,
  `setUpStatusPage({ L, win, fetchSummary })`. An entry point takes only the
  keys it uses. When it needs one container element rather than the whole
  page (`setUpTroubleshooter`, `setUpGlossarySearch`), `root` is required,
  and the `<script>` finds the element and passes it.
- **Missing markup.** Markup the build always renders for a feature (a
  SubmissionForm's own nodes, the picker of a configured photos field, the
  status page's blocks) is a broken template when it is missing: the
  function throws. `setUpSubmissionForms` catches that per form (as it
  does a config block that does not parse), logs it and shuts that form (no native post, a disabled button, a note in its
  error box), so the other forms on the page still work. Markup that is absent on
  purpose, such as the troubleshooter's flows or the glossary list when
  there is no content and the page shows its empty note instead, makes the
  function do nothing.
- **Other verbs.** `init*` is a factory that builds one widget and returns
  its handle (`initPhotoField`, `initDynamicArrayFields`,
  `initFormTurnstile`). `startPolling` is a timer helper and `track` sends
  one analytics event. They attach nothing to the markup, so they keep names
  that say what they do.

### TypeScript and plain JavaScript

Modules under `src/` are TypeScript (`.ts`). Node strips the types when it
loads them, so the unit tests, `astro.config.mjs` and `scripts/*.mjs` import
them directly with no build step. That only works for erasable syntax: no
`enum`, `namespace` or constructor parameter properties (`tsconfig.json` sets
`erasableSyntaxOnly`, so `npm run check` rejects them). Import another module
with its `.ts` extension.

Plain `.mjs` is kept for files Node runs as entry points, or that are copied
on their own: `astro.config.mjs`, `scripts/*.mjs` (the Dockerfile copies
`check-lockfile.mjs` before `npm install`), the tests, and the services under
`services/`, which are separate Node programs with their own Docker images.
The service worker (`src/sw/*.js`) is plain JavaScript, because the build
copies it into `dist/sw.js` as it is.

`scripts/*.mjs`, the service worker and the two services are checked
JavaScript: their JSDoc types are enforced, so annotate new parameters there.
Each script starts
with `// @ts-check` (after any `#!` line), as `astro.config.mjs` does, and
`astro check` covers it. The service worker runs in a worker, not a page, so
the root `tsconfig.json` leaves `src/sw/` out and `src/sw/tsconfig.json`
checks it with the WebWorker library instead of the DOM one. The constants
the build writes in front of it are declared in `src/sw/build-constants.d.ts`,
and `src/sw/worker-scope.d.ts` gives `self` the service worker members the
files use. The services run on Node, so the root `tsconfig.json` leaves
`services/` out too, and `services/status/tsconfig.json` and
`services/submissions/tsconfig.json` check each one with the Node types and
no DOM. Shapes a service passes between its modules are JSDoc `@typedef`s in
the module that owns them (the status service's node, gateway and site
records in `types.mjs`, the validated submission data in `validate.mjs`),
brought in elsewhere with `/** @import { Name } from './module.mjs' */`. `npm run check`
runs all of these checks.

### Code shared with the services

The site imports one file from `services/`:
`services/submissions/time-zone.mjs`, the meetup time zone and its date
helpers, through `src/utils/meetupDates.ts` only. Any other site module
that needs a zone helper gets it from `meetupDates.ts`. `.dockerignore`
lets that one file into the site's image build and keeps the rest of
`services/` out, so a site import of any other service file breaks the
Docker build. A value the site needs from another service file (the form
honeypot name, the photo size limit) is copied, with a "keep in step"
comment and a test that compares the two copies. The submission forms'
field names, length limits and fixed select options in
`src/utils/form/formConfigs.ts` restate the service's `SPECS`
(`services/submissions/specs.mjs`), and `test/site/form-spec.test.mjs`
compares them form by form. Each form's Turnstile action comes from `turnstileAction` in
`src/utils/form/formContract.ts`, and `test/site/turnstile-action.test.mjs` runs
it through the service's own token check.

The guide and resource category and difficulty keys follow the same rule.
`src/content/taxonomies/default.md` owns them: it sets each key's label,
icon and order, and the submission forms build their options from it. Three
copies are checked against it key for key: the content schema's enums
(`src/utils/taxonomyKeys.ts`) and the CMS select options
(`public/admin/config.yml`) by `test/site/taxonomy-keys.test.mjs`, and the
submission service's `SPECS` (`services/submissions/specs.mjs`) by
`test/submissions/taxonomy.test.mjs`. To add a key, add it to the taxonomy,
then to each copy.

### Adding Content

**Guides**: Create a `.md` file in `src/content/guides/` with frontmatter:
```yaml
---
title: "Guide Title"
description: "Brief description"
difficulty: "beginner" # or intermediate/advanced
category: "getting-started" # or preparedness/hardware/software/network/troubleshooting
order: 1                 # lower numbers list first
readingTime: 5           # optional, minutes
prerequisites:           # optional
  - "A Meshtastic radio"
lastUpdated: 2026-05-15  # optional; the date the content was last reviewed
meshSettings: false      # optional; true shows the local mesh settings card above the guide
handbook: false          # optional; true includes the guide in /handbook/ and its PDF
---
```
`src/content.config.ts` is the reference for every collection's fields.

**Meetups**: Create a `.md` file in `src/content/meetups/` (the directory already exists, kept by a `.gitkeep`; it simply has no entries yet):
```yaml
---
title: "Event Name"
date: "2026-05-15T18:00"    # Charleston time
endDate: "2026-05-15T21:00" # optional; without it the meetup is taken to last 3 hours
location: "Charleston, SC"
description: "Brief description of the event"
coordinates:
  lat: 32.7765
  lng: -79.9311
---
```
Write `date` and `endDate` as Charleston wall clock time with no UTC offset; the
build works out daylight or standard time for that date. A value that carries
an offset (`"2026-05-15T18:00:00-04:00"`, which is what the CMS and the
submission form save) is read as exactly that moment. A date on its own
(`"2026-05-15"`) is an all-day meetup, shown without a time.

**Glossary terms**: Add a `.json` file to `src/content/glossary/`. The file name
(lower-case, hyphenated) becomes the entry's anchor on `/glossary/`:
```json
{
  "term": "Hop limit",
  "definition": "One or two plain sentences, 200 characters at most.",
  "explanation": "Optional longer text. Blank lines separate paragraphs.",
  "aliases": ["hop count"],
  "related": ["hop", "traceroute"]
}
```
The first mention of each term or alias in a guide links to its entry
automatically (`src/build/rehypeGlossaryLinks.ts`), with the short definition
as a hover tooltip. Matching ignores case (except for an alias written in all capitals, which
must match exactly) and accepts a plural "s"; headings, code and existing links
are skipped. A file name starting with `_` is treated as a draft. Restart `npm run dev` after editing the
glossary to see the links change in guides.

**Troubleshooting flows**: The troubleshooter at `/troubleshooting/` is built
from `src/content/troubleshooting/`, one `.json` file per starting problem. The
file name becomes the problem's anchor (`/troubleshooting/#no-nodes`). A flow is
a list of steps that point at each other by `id`:
```json
{
  "title": "I can't see any other nodes",
  "summary": "One sentence that helps someone recognize their problem.",
  "order": 1,
  "start": "antenna",
  "steps": [
    { "type": "question", "id": "antenna", "question": "Is the antenna attached?",
      "help": "Optional: how to check.", "yes": "ask", "no": "attach-antenna" },
    { "type": "fix", "id": "attach-antenna", "title": "Attach the antenna",
      "body": "Why this is the likely cause.", "steps": ["Turn the radio off.", "Screw the antenna on."],
      "links": [{ "label": "Setup guide", "href": "/guides/initial-setup/" }], "next": "ask" },
    { "type": "ask", "id": "ask", "title": "Ask in Discord",
      "body": "Nothing is left to check.", "include": ["Your radio model"] }
  ]
}
```
A `question` leads to one step for yes and another for no. A `fix` is something
to try; `next` is the check to go on to if it did not help, and a fix without it
ends the path. An `ask` ends the path with what to put in a Discord post. A link
of the form `#<file name>` sends the visitor to another problem. The schema runs
`validateFlow` (`src/utils/troubleshooting.ts`), so `npm run check` and the
build fail when a step leads to an id that does not exist, a path loops, or a
step cannot be reached; `validateFlows` in the same module fails the build
when a file name is not lower-case words joined by single hyphens or a
`#<file name>` link names no problem. Without JavaScript the page lists every step in file
order with the answers as links between them; the script in
`src/client/troubleshooter.ts` narrows that to one step at a time. The
labels around the steps are in `src/content/global/troubleshooting.md`.

## Deployment

### Docker

A multi-stage Dockerfile is included for containerized builds:

```bash
docker build -t chsmesh .
docker run --read-only \
  --tmpfs /var/cache/nginx --tmpfs /var/run --tmpfs /tmp \
  -p 8080:8080 chsmesh
```

The nginx container runs as a non-root user and listens on port **8080**
internally; the example above maps it to host port 8080. The `--tmpfs` mounts
are required: nginx runs as an unprivileged user and keeps its pid file and
temp directories under `/tmp` (see the top of `nginx.conf`), so with
`--read-only` and no writable `/tmp` it exits immediately. The other two mounts
match the compose files. `docker-compose.yml`
provides the same mounts and maps host 8081 to container 8080 so it can run
alongside another local service; `docker compose up --build` is the simpler
path. Compose publishes the port on `127.0.0.1` only; set `SITE_BIND` in
`.env` to reach it from another machine.

### nginx security headers — read before editing `nginx.conf`

Every security response header (`Content-Security-Policy`,
`Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`,
`X-XSS-Protection`, `Referrer-Policy`, `Permissions-Policy`,
`Cross-Origin-Opener-Policy`) lives in
**`security-headers.conf`**, which the `Dockerfile` copies to
`/etc/nginx/security-headers.conf` and `nginx.conf` `include`s once in the
`server` block.

**nginx does not inherit `add_header` into a `location` block that declares an
`add_header` of its own.** A location that sets even a single header of its own
silently drops *every* header from the enclosing server block — no warning, no
config error, just responses with no security headers. So **every `location`
that uses `add_header` must re-include the file**:

```nginx
location ^~ /_astro/ {
    expires 1y;
    add_header Cache-Control "public, immutable" always;
    include /etc/nginx/security-headers.conf;   # required, or this location ships zero security headers
}
```

Every caching location and `/admin/` do this today.
`test/security/nginx-headers.test.mjs`
parses `nginx.conf` into blocks and fails `npm test` if any location uses
`add_header` without the include, so a new caching location cannot quietly
regress this.

Related behaviours worth knowing:

- **HSTS is conditional by design.** `Strict-Transport-Security` comes from a
  `map` on `$http_x_forwarded_proto` and is empty unless the TLS edge forwards
  `X-Forwarded-Proto: https`. A plain HTTP request straight to the container
  correctly gets no HSTS header — that is not a missing header.
- **`X-XSS-Protection` is `0` by design.** The legacy XSS auditor it
  controlled is gone from current browsers and was itself exploitable in
  `1; mode=block`; the CSP does that job.
- **`Cross-Origin-Opener-Policy` varies by path.** It is `same-origin` for
  pages, `same-origin-allow-popups` on `/admin/` and absent on `/api/`. The
  CMS sign-in popup goes through `/api/auth`, GitHub and `/api/auth/callback`
  and then posts the token to `window.opener`; a stricter policy on either
  side nulls the opener and sign-in hangs. Test CMS sign-in after touching
  the `$coop_policy` map in `nginx.conf`.
- **The CSP `connect-src` is `'self'` plus `https://stats.sendtrl.com`.** The
  forms only POST to the same-origin `/api/` path; the one extra origin outside
  `/admin/` is the self-hosted Umami analytics instance, which also appears in
  `script-src` so its tracker can load.

### Analytics

`src/client/analytics.ts` loads the cookieless Umami tracker from the layout.
It loads only on `chsmesh.org` (so local dev and previews stay out of the
stats), and is skipped entirely for visitors who send Do Not Track or Global
Privacy Control. Besides page views it records three events:

| Event | When | Data |
| --- | --- | --- |
| `form-open` | A submission modal is opened | `form` (form id, e.g. `guide-form`) |
| `form-submit` | A submission succeeds | `form` (same form id) |
| `resource-click` | A link on a resource card is clicked | `resource`, `link` (link type, `other` if unset) |

The About page FAQ describes this to visitors; update it if the events change.

### Legacy `.md` URL redirects

The live site previously served guide and meetup URLs carrying the `.md`
extension (`/guides/what-is-meshtastic.md/`), because the legacy content
collections of the time kept the extension in `entry.id`. The pages now
emit clean URLs, so `nginx.conf` holds two permanent redirects that keep old
links, bookmarks, and search results working:

```nginx
rewrite "^/guides/(.+)\.md/?$"  /guides/$1/  permanent;
rewrite "^/meetups/(.+)\.md/?$" /meetups/$1/ permanent;
```

They return **301**, with or without the trailing slash. CI smoke tests the
guides rewrite against the running container. Do not drop these without first
checking inbound links.

### Continuous integration

`.github/workflows/ci.yml` runs on pull requests and on pushes to `main`, as
separate jobs:

- **`site`**: `npm ci`, `npm run test:site` (every `*.test.mjs` outside
  `test/submissions/`, `test/status/`, `test/dist/` and
  `test/dist-fixtures/`), `npm run build`, `npm run test:build` (the suites
  in `test/dist/`, which check `dist/` itself:
  every guide and meetup page must point at a share image the build emitted,
  and the service worker must list the guides and only files that exist),
  `npm run test:fixtures` (builds again into `dist-fixtures/` with the test
  meetups and builds in `test/fixtures/`, and checks their detail pages, cards
  and share images, so those templates are rendered even while the real
  collections are empty; the fixtures load only when `CONTENT_FIXTURES=1`),
  a check that `dist/` has no inline executable `<script>` tags (the CSP would
  block them), `npm run check`, `npm run build:pdf` with a check that every
  guide and the handbook got a PDF, and an internal link check of `dist/`
  (`npm run check:links`, see [Link checking](#link-checking)).
- **`submissions`**: the service tests in `test/submissions/` on Node 22, the
  service's runtime version (`npm run test:submissions`). Locally, `npm test`
  runs every suite, except that the ones under `test/dist/` skip themselves
  there; run them with `npm run build && npm run test:build`.
- **`submissions-image`**: builds `services/submissions/Dockerfile` and checks
  that the container answers `/healthz`.
- **`status`**: the status service tests in `test/status/` on Node 22
  (`npm run test:status`).
- **`status-image`**: builds `services/status/Dockerfile` and checks that the
  container answers `/healthz` and serves an empty `/api/status/summary`.
- **`container`**: builds the site's Docker image and smoke tests the running
  container:
  - `/` returns 200 with `Content-Security-Policy` and
    `Strict-Transport-Security` headers (the request is sent with
    `X-Forwarded-Proto: https` so HSTS applies)
  - `/guides/what-is-meshtastic/` returns 200
  - a guide PDF and the handbook PDF under `/downloads/` return 200 as
    `application/pdf`
  - `/guides/what-is-meshtastic.md/` returns **301** to
    `/guides/what-is-meshtastic/`, covering the legacy redirects above
  - an unknown URL returns a real 404, and a hashed `/_astro/` asset is
    served immutable, both with the security headers
  - `/api/healthz` returns **502** with the security headers when no
    submissions container is running, and nginx keeps serving the site
  - the image also starts under a plain `docker run` with no tmpfs mounts
- **`ci-ok`**: always runs and fails if any other job failed or was
  cancelled. This is the one required status check on `main`.

On pull requests, `submissions-image`, `status-image` and `container` run only when the pull
request changes a file outside the content paths (`src/content/**`,
`public/images/**`, `src/assets/builds/**`, and `docs/**/*.md`). A content-only pull request, such as
a CMS draft, runs `site` and `submissions` and skips the image builds; a
skipped job counts as passing in `ci-ok`. Pushes to `main` and pull requests
from a `release/**` branch always run every job. Every test suite also runs
once on Node 24, the version after the one the site ships on.

#### Claude code review

`.github/workflows/claude-code-review.yml` has Claude review a pull request
once, when it is opened, reopened or marked ready, following
`.github/claude-review/REVIEW.md`. It posts inline comments and a summary
comment. Bigger changes, and changes to the services, nginx, the images, the
workflows, the service worker, the CMS or the content schema, get a deeper
review split over subagents. It is not a required check.

- Comment `@claude review` on a pull request to review it again, or
  `@claude review deep` for the deeper review. Only people with write access
  can ask.
- Add the `review:deep` label to force the deeper review (remove and re-add it
  to run again).
- Dependabot pull requests, pull requests from forks and `cms/` branches (CMS
  drafts and form submissions) are not reviewed automatically; ask with a
  comment if you want one.

The job fails if the review ended without reporting a result, or without
reading every changed file, so a green check means the review actually ran.
It needs the Claude GitHub App on the repository and a
`CLAUDE_CODE_OAUTH_TOKEN` secret (from `claude setup-token`).

CI does **not** push or deploy images. A separate workflow,
`.github/workflows/deploy.yml`, starts the release once CI has passed on
`main`; see [Release and deploy (Komodo)](#release-and-deploy-komodo).

### Link checking

[lychee](https://lychee.cli.rs/) checks the links in the built site, in two
modes run by `scripts/check-links.sh`, plus a checklist for the links neither
can cover:

- **Internal** (`npm run check:links`): offline, against `dist/`. Covers links
  between pages, assets, `#fragment` anchors, canonical URLs and the sitemap.
  It runs in the CI `site` job, so a broken internal link fails the pull
  request.
- **External** (`npm run check:links:external`): requests every outbound link.
  `.github/workflows/links.yml` runs it every Monday (and on demand from the
  Actions tab), outside CI and the `ci-ok` check, so a third-party outage
  never blocks a merge. When links are broken it opens an issue labelled
  `broken-links`, or updates the open one, and closes it once every link
  passes again.
- **Manual review** (`npm run check:links:manual`): AliExpress, Amazon and
  Silicon Labs answer automated requests the same way whether or not the page
  exists, so they are on the allowlist (`exclude`) in `lychee.toml` and the
  external check **does not check them at all**. Instead, on the 1st of each
  month `links.yml` opens a "Manual link review" issue labelled `link-review`:
  a checklist of those links and the pages they are on, for a person to open
  in a browser. If the previous month's issue is still open it gets a
  reminder comment rather than a second issue.

GitHub disables scheduled workflows in a public repository after 60 days
without a commit. If the repository goes quiet for that long, re-enable
`links.yml` from the Actions tab, or both the weekly check and the monthly
review stop silently.

All three need `npm run build` first and
[lychee installed](https://lychee.cli.rs/guides/getting-started/) locally. The internal check
also needs `npm run build:pdf`, because pages link to the PDFs in
`dist/downloads/`. Settings live
in `lychee.toml`. Discord invites are checked through Discord's invite API, because the
`discord.gg` page answers 200 even for an expired invite.

### Release and deploy (Komodo)

Image build/publish and production deployment live in [Komodo](https://komo.do),
outside this repository. Three Komodo Builds clone `main` and push to
`ghcr.io/chsmesh`: `chsmesh` (this Dockerfile, with the production `PUBLIC_*`
build args), `chsmesh-submissions` (`services/submissions/Dockerfile`) and
`chsmesh-status` (`services/status/Dockerfile`). The
`chsmesh` Komodo Stack runs the images on the production host from
`docker-compose.komodo.yml`: the site joins the Docker network shared with
Traefik, which terminates TLS, and the submissions service stays on the
stack's private network, as does the status service. The stack's environment
(secrets come from Komodo Variables) is interpolated into the compose file, so
each service receives only the variables listed under its `environment`: the
submissions service its GitHub, Discord, Turnstile and OAuth settings, the
status service its own `STATUS_*` variables, including
`STATUS_MQTT_PASSWORD`.

Releases are automatic. When CI passes on a push to `main` (including commits
the CMS makes), `.github/workflows/deploy.yml` calls an n8n webhook, which
runs the `chsmesh-release` Action over the private network Komodo lives on
and waits for it: the Action builds the images from that commit and redeploys
the stack, and the Deploy job passes or fails with it. To release by hand, run
the Deploy workflow from the Actions tab; it releases `main` as it is then.
The site container listens on port 8080 and the Traefik service label must
point at that port.

#### Which commit gets released

The commit CI passed, and only that one:

1. **GitHub** sends the commit as the `sha` claim of a short-lived signed
   token. n8n checks the signature, refuses a call that names no commit, and
   passes the commit to Komodo.
2. **The `chsmesh-release` Action** pins the `chsmesh` Repo in Komodo to that
   commit. The three Builds and the Stack all read that Repo, so the images
   and the compose file come from the same commit. It builds the submissions
   and status images, then the site image, and stops at the first failure.
3. **Tags.** Komodo pushes each image as `latest`, as a version number and
   under the short hash of the commit (for example `1665eb2`). The Action
   checks that all three builds report the commit it asked for, writes that
   short hash to the Komodo Variable `CHSMESH_IMAGE_TAG`, and deploys the
   stack. `docker-compose.komodo.yml` takes its image tags from that variable
   (the stack environment has `CHSMESH_IMAGE_TAG=[[CHSMESH_IMAGE_TAG]]`), so
   the three services always run images built from one commit. If a build
   fails, the variable is not touched and production stays as it was.
4. **Afterwards** the Action clears the pin, so a build or deploy started by
   hand in Komodo follows `main` as before, and the Deploy job requests `/`,
   `/sw.js` and `/api/status/summary` on https://chsmesh.org and compares
   `/version.json` with the commit it released. The image build writes that
   file (`scripts/write-version.mjs`) from the checkout's `.git`. If n8n gives
   up waiting (HTTP 504), the job keeps watching for up to 8 minutes and
   passes once the site serves the released commit.

Releases run one at a time, in the order their commits reached `main`. If a
newer commit fails CI, the last one that passed is still released. Re-running
an old Deploy run after `main` has moved on releases nothing, so an old commit
cannot go back into production by accident.

What this does not cover:

- The images are built again in Komodo, not promoted from CI, and the
  Dockerfile uses `npm install`, so the deployed image is built from the
  tested commit but is not the tested artifact. Promoting CI's image would
  mean CI pushing to GHCR with `packages: write`; that is a separate decision.
- Only the site image reports its commit. The two services are checked for
  answering (`/api/status/summary`), not for their version; the Action's own
  check of what each build reports covers that inside Komodo.

#### Rolling back

Every release leaves its images in GHCR under the commit's short hash, so
going back needs no rebuild:

1. Find the tag of the release you want: the short hash of its commit, as
   shown on the Builds in Komodo or in the `chsmesh-release` Action's log
   ("Released ... as image tag ...").
2. In Komodo, run the `chsmesh-release` Action with the argument
   `rollback=<tag>`. It sets `CHSMESH_IMAGE_TAG` to that tag and redeploys
   the stack.

The compose file comes from `main` during a rollback, not from the older
commit. The next release from `main` moves production forward again, so
revert or fix the bad commit before merging anything else. Keep the last
several commit tags when pruning images in GHCR.

To move forward again without waiting for a new commit, run the Action with
`rollback=<tag>` naming the newer release. Running a single Build by hand in
Komodo pushes an image but does not change `CHSMESH_IMAGE_TAG`, so the stack
keeps running the release it was on; release through the Action.

### Self-hosting without Komodo

`docker-compose.server.yml` runs the whole site on any Docker host from a
checkout of this repository: it builds the nginx site image, the
submissions service and the status service from source (base images are pinned by digest) and needs
no registry, so a fork can be hosted the same way.

```bash
git clone https://github.com/chsmesh/chsmesh.org.git && cd chsmesh.org
cp .env.example .env      # set SITE_ORIGIN, GITHUB_TOKEN, TURNSTILE_SECRET and the rest
scripts/server-update.sh  # build the three images and start them
```

Rerun `scripts/server-update.sh` to update: it fast-forwards the checkout,
rebuilds, and restarts what changed (`SKIP_GIT_PULL=1` deploys the checkout as
it is). See [docs/cms-and-submissions.md](docs/cms-and-submissions.md) for the
`.env` values, the GitHub token and the OAuth App.

The site listens on host port 8081 over plain HTTP, published on
`127.0.0.1` only. Put a reverse proxy that terminates TLS in front of it on
the same host (Caddy, Traefik, nginx), pointed at `127.0.0.1:8081`, and have
it send `X-Forwarded-Proto: https`, which turns on HSTS, and
`X-Forwarded-For`, which nginx trusts from private addresses for per-visitor
rate limits.

The loopback default matters: Docker publishes ports through its own iptables
rules, ahead of host firewalls such as ufw, so a port published on all
interfaces is reachable from the network over plain HTTP, around the TLS
proxy. If the proxy runs on another machine, or in a container that reaches
the site through the Docker bridge gateway, set `SITE_BIND` in `.env` to the
one private address it should listen on (see `.env.example`) and firewall
that address yourself.

Each service receives only its own variables from `.env`, listed under
`environment` in the compose file; a variable the compose file does not name
never reaches a container. The submissions and status containers also run
under memory and process limits (`mem_limit`, `pids_limit`), sized together
with the upload limits in `nginx.conf`.

## Contributing

No GitHub account is needed to add content: use the Submit buttons on the
site (a guide, a meetup, a resource, a build, or an offer to host a relay).
Editors with write access use the CMS at `/admin/`. For code, or to edit
files directly, fork the repository and open a pull request.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the details.

## Community

- **Discord (Charleston)**: [CHS Mesh Discord](https://discord.gg/8Btn3fck2U)
- **Discord (Global)**: [Official Meshtastic Discord](https://discord.gg/meshtastic)
- **GitHub Issues**: Report bugs or request features
- **Meetups**: Check the [meetups page](https://chsmesh.org/meetups/) for upcoming gatherings

## License

Copyright © 2026 CHS Mesh contributors.

Everything in this repository — code and content alike — is licensed under the
[Creative Commons Attribution-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-sa/4.0/)
(CC-BY-SA-4.0). This is a single license, not a dual-license split.
[LICENSE](LICENSE) holds the license's full, unmodified legal text, so that
GitHub and other tools can identify it.

You are free to use, modify, and distribute this project with appropriate
attribution and under the same license. By contributing, you agree to license
your contribution under it too.

Meshtastic® is a registered trademark of Meshtastic LLC. CHS Mesh is an
independent community group, not affiliated with or endorsed by the Meshtastic
project.

**Open question**: CC-BY-SA-4.0 is a content license and [Creative Commons does
not recommend it for software](https://creativecommons.org/faq/#can-i-apply-a-creative-commons-license-to-software).
Whether to relicense the code portion (for example MIT or Apache-2.0) while
keeping CC-BY-SA-4.0 for the guides and documentation is an open discussion, not
a decision — relicensing would need sign-off from past contributors. Open an
issue if you have a view.

## Acknowledgments

Built with support from the Meshtastic and wider LoRa mesh community and local Charleston tech enthusiasts.
