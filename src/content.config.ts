import { defineCollection, reference } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { readFileSync } from 'node:fs';
import type { Loader } from 'astro/loaders';
import { frontmatterScalar, parseMeetupDate } from './utils/meetupDates.mjs';
import { validateFlow } from './utils/troubleshooting.mjs';

// Every collection is a folder under src/content/. A markdown entry's id is its
// file name without the extension, slugified (lower-cased, punctuation
// dropped); it is the entry's URL slug.
const markdown = (folder: string, base = './src/content') => glob({ pattern: '**/[^_]*.md', base: `${base}/${folder}` });
// The meetups and builds collections can be empty, and then nothing renders
// their detail pages, cards or share images. `npm run test:fixtures` sets
// CONTENT_FIXTURES=1 and builds into dist-fixtures/ with the entries in
// test/fixtures/content/ in place of those two folders, so they are rendered
// and checked. Nothing else sets the flag, so fixtures never reach dist/.
const FIXTURES_BASE = './test/fixtures/content';
const withFixtures = (folder: string) => markdown(folder, process.env.CONTENT_FIXTURES === '1' ? FIXTURES_BASE : undefined);
// A JSON entry's id is its file name exactly, minus the extension: it is the
// entry's anchor on its page, and src/utils/glossary.mjs builds links from the
// file name without slugifying it.
const json = (folder: string) =>
  glob({
    pattern: '**/[^_]*.json',
    base: `./src/content/${folder}`,
    generateId: ({ entry }) => entry.replace(/\.json$/, ''),
  });

// Links are rendered straight into href attributes, so only web addresses are
// accepted: `z.url()` alone also passes `javascript:` and `data:` URLs.
const webUrl = z.url({ protocol: /^https?$/ });
// A link an editor writes in page copy: a site path, an in-page anchor, a
// named `@links.` token (see src/utils/siteLinks.ts), or a web or mail address.
const SITE_HREF = /^(\/(?!\/)|#|@links\.|https?:\/\/|mailto:)/;
const siteHref = z.string().regex(SITE_HREF, 'must be a site path, an anchor, an @links. token, or an http(s) or mailto: address');

// A meetup's `date` and `endDate`. A value with no UTC offset (`2026-05-15`,
// `2026-05-15T18:00`) is Charleston time; `z.coerce.date()` would read it as
// UTC, the evening before. See parseMeetupDate.
const MEETUP_DATE_KEYS = ['date', 'endDate'];
const meetupDate = z.string().transform((value, ctx) => {
  const parsed = parseMeetupDate(value);
  if (parsed) return parsed;
  ctx.addIssue({
    code: 'custom',
    message: `"${value}" is not a date. Use "2026-05-15T18:00" (Charleston time), "2026-05-15" (all day), or a time with its UTC offset ("2026-05-15T18:00:00-04:00")`,
  });
  return z.NEVER;
});

// The YAML parser turns an unquoted date into a Date read as UTC before the
// schema runs, which loses whether the author wrote an offset. This puts the
// text from the file back, so quoted and unquoted dates mean the same thing.
const meetupsLoader = (): Loader => {
  const loader = withFixtures('meetups');
  return {
    ...loader,
    load: (context) =>
      loader.load({
        ...context,
        parseData: (props) => {
          const data: Record<string, unknown> = { ...props.data };
          let source: string | undefined;
          for (const key of MEETUP_DATE_KEYS) {
            if (!(data[key] instanceof Date)) continue;
            source ??= props.filePath ? readFileSync(props.filePath, 'utf8') : '';
            const text = frontmatterScalar(source, key);
            if (text === null) {
              throw new Error(`${props.filePath ?? props.id}: could not read \`${key}\` as written. Put the value in quotes, on the same line as \`${key}:\`.`);
            }
            data[key] = text;
          }
          return context.parseData({ ...props, data: data as typeof props.data });
        },
      }),
  };
};

// Meetups collection - community events and gatherings
const meetups = defineCollection({
  loader: meetupsLoader(),
  schema: z.object({
    title: z.string(),
    date: meetupDate,
    // The CMS saves a cleared field as an empty string.
    endDate: z.preprocess((value) => (value === '' || value === null ? undefined : value), meetupDate.optional()),
    location: z.string(),
    address: z.string().optional(),
    description: z.string(),
    featured: z.boolean().default(false),
    rsvpLink: webUrl.optional(),
    coordinates: z
      .object({
        lat: z.number(),
        lng: z.number(),
      })
      .optional(),
    maxAttendees: z.number().optional(),
    recurring: z
      .object({
        frequency: z.enum(['weekly', 'biweekly', 'monthly']),
        day: z.string().optional(),
      })
      .optional(),
  }),
});

// Guides collection - tutorials and how-to articles
const guides = defineCollection({
  loader: markdown('guides'),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']),
    category: z.enum([
      'getting-started',
      'preparedness',
      'hardware',
      'software',
      'network',
      'troubleshooting',
    ]),
    order: z.number().default(0),
    readingTime: z.number().optional(), // in minutes
    prerequisites: z.array(z.string()).default([]),
    lastUpdated: z.coerce.date().optional(),
    author: z.string().optional(),
    // Show the local mesh settings card (src/content/global/mesh.md) above the
    // guide, so channel settings are written down in one place only.
    meshSettings: z.boolean().default(false),
    // Include this guide in the field handbook (/handbook/ and its PDF). Keep
    // it to what someone needs in hand when the internet is down.
    handbook: z.boolean().default(false),
  }),
});

// Resources collection - device recommendations and external links
const resources = defineCollection({
  loader: markdown('resources'),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.enum([
      'devices',
      'accessories',
      'software',
      'firmware',
      'community',
    ]),
    order: z.number().default(0),
    featured: z.boolean().default(false),
    links: z
      .array(
        z.object({
          label: z.string(),
          url: webUrl,
          type: z.enum(['purchase', 'docs', 'download', 'community']).optional(),
        })
      )
      .default([]),
    priceRange: z.string().optional(),
    pros: z.array(z.string()).default([]),
    cons: z.array(z.string()).default([]),
    image: z.string().regex(SITE_HREF, 'must be a site path or an http(s) URL').optional(),
  }),
});

// Builds collection - the member build gallery at /builds/. Photos live in
// src/assets/builds/ and are referenced relative to the entry file, so they go
// through Astro's asset pipeline (hashed file names under /_astro/, intrinsic
// width and height on every <img>). Entries arrive through the public form
// (services/submissions, which strips photo metadata) or the CMS.
const builds = defineCollection({
  loader: withFixtures('builds'),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      // Name, handle or callsign to credit. Whatever the builder chose to give.
      builder: z.string(),
      description: z.string(),
      // When the build was added; the gallery lists newest first.
      date: z.coerce.date(),
      featured: z.boolean().default(false),
      // The first photo is the cover.
      photos: z
        .array(
          z.object({
            image: image(),
            alt: z.string(),
          })
        )
        .min(1)
        .max(6),
      hardware: z
        .array(
          z.object({
            name: z.string(),
            // Links the item to its entry on /resources/. Without it, an item
            // whose name is exactly a resource's title is linked anyway.
            resource: reference('resources').optional(),
          })
        )
        .default([]),
      // Neighborhood level only, never an address.
      area: z.string().optional(),
      // The node's name on the mesh, as listed on /status/.
      nodeName: z.string().optional(),
      // The node's entry on a mesh map, if the builder wants it linked.
      mapLink: webUrl.optional(),
    }),
});

// Glossary collection - plain-language definitions of mesh jargon. One JSON
// file per term; the file name is the entry's anchor on /glossary/. JSON (not
// markdown) so src/utils/glossary.mjs can read the terms for the auto-linking
// rehype plugin without a YAML parser.
const glossary = defineCollection({
  loader: json('glossary'),
  schema: z.object({
    term: z.string().min(1),
    // Shown in the hover tooltip on auto-linked terms, so it has to stay short.
    definition: z.string().min(1).max(200),
    // Optional longer explanation; blank lines separate paragraphs.
    explanation: z.string().optional(),
    // Other spellings that should auto-link to this entry.
    aliases: z.array(z.string()).default([]),
    // File names (without .json) of related entries.
    related: z.array(z.string()).default([]),
  }),
});

const taxonomyItem = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
});

// Taxonomies - labels and icons for categories, difficulties, statuses
const taxonomies = defineCollection({
  loader: markdown('taxonomies'),
  schema: z.object({
    guideCategories: z.array(taxonomyItem).default([]),
    guideDifficulties: z.array(taxonomyItem).default([]),
    resourceCategories: z.array(taxonomyItem).default([]),
    meetupStatuses: z.array(taxonomyItem).default([]),
    meetupBadges: z.array(taxonomyItem).default([]),
  }),
});

const linkSchema = z.object({
  label: z.string(),
  href: siteHref,
  external: z.boolean().optional(),
});

// Troubleshooting collection - the decision trees behind /troubleshooting/.
// One JSON file per starting problem; the file name is the flow's anchor on
// the page. Steps point at each other by id. The shape is checked here field
// by field, and validateFlow (src/utils/troubleshooting.mjs) checks that the
// steps join up, so a broken tree fails `npm run check` and the build.
const stepId = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower-case letters, numbers and single hyphens, e.g. "antenna-attached"');

const troubleshooting = defineCollection({
  loader: json('troubleshooting'),
  schema: z
    .object({
      // The problem in the visitor's words, e.g. "I can't see any other nodes".
      title: z.string().min(1),
      summary: z.string().min(1),
      order: z.number().default(0),
      // The id of the first question.
      start: stepId,
      steps: z
        .array(
          z.discriminatedUnion('type', [
            // A yes/no check. Each answer names the step it leads to.
            z.object({
              type: z.literal('question'),
              id: stepId,
              question: z.string().min(1),
              // How to find the answer, e.g. where the setting is in the app.
              help: z.string().optional(),
              yes: stepId,
              no: stepId,
            }),
            // Something to try. `next` is the check to go on to if it did not
            // help; without it the fix ends the path.
            z.object({
              type: z.literal('fix'),
              id: stepId,
              title: z.string().min(1),
              body: z.string().min(1),
              steps: z.array(z.string()).default([]),
              // `#<flow file name>` links to another problem on the page.
              links: z.array(linkSchema).default([]),
              // The CMS saves a cleared field as an empty string.
              next: z.preprocess((value) => (value === '' || value === null ? undefined : value), stepId.optional()),
            }),
            // The end of a path with nothing left to check: ask in Discord,
            // with a list of what to put in the post.
            z.object({
              type: z.literal('ask'),
              id: stepId,
              title: z.string().min(1),
              body: z.string().min(1),
              include: z.array(z.string()).min(1),
            }),
          ])
        )
        .min(1),
    })
    .check((ctx) => {
      for (const message of validateFlow(ctx.value)) {
        ctx.issues.push({ code: 'custom', message, path: ['steps'], input: ctx.value });
      }
    }),
});

const ctaSchema = z.object({
  label: z.string(),
  href: siteHref,
  variant: z.enum(['primary', 'secondary', 'outline', 'ghost']).optional(),
});

// Global content - site metadata, navigation, and page copy
const global = defineCollection({
  loader: markdown('global'),
  schema: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('navigation'),
      title: z.string().optional(),
      links: z.array(linkSchema),
    }),
    z.object({
      type: z.literal('site'),
      title: z.string(),
      description: z.string(),
      links: z.record(z.string(), z.string()).optional(),
    }),
    z.object({
      type: z.literal('home'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
        ctas: z.array(ctaSchema).default([]),
      }),
      stats: z
        .array(
          z.object({
            value: z.string(),
            label: z.string(),
          })
        )
        .default([]),
      intro: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      features: z
        .array(
          z.object({
            title: z.string(),
            description: z.string(),
            icon: z.string(),
            // Optional link under the card's text.
            // nullish: the CMS may save a removed object as null.
            link: linkSchema.nullish(),
          })
        )
        .default([]),
      meetupsSection: z.object({
        heading: z.string(),
        cta: ctaSchema,
      }),
      guidesSection: z.object({
        heading: z.string(),
        cta: ctaSchema,
      }),
      // Featured builds from the gallery; hidden while none is featured.
      buildsSection: z.object({
        heading: z.string(),
        cta: ctaSchema,
      }),
      cta: z.object({
        heading: z.string(),
        body: z.string(),
        ctas: z.array(ctaSchema).default([]),
      }),
    }),
    z.object({
      type: z.literal('about'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      mission: z.object({
        heading: z.string(),
        intro: z.string(),
        leadIn: z.string(),
        bullets: z
          .array(
            z.object({
              title: z.string(),
              description: z.string(),
            })
          )
          .default([]),
        outro: z.string(),
      }),
      getInvolved: z.object({
        heading: z.string(),
        cards: z
          .array(
            z.object({
              title: z.string(),
              description: z.string(),
              icon: z.string().optional(),
              cta: ctaSchema,
            })
          )
          .default([]),
      }),
      community: z.object({
        heading: z.string(),
        intro: z.string(),
        roles: z
          .array(
            z.object({
              name: z.string(),
              description: z.string(),
            })
          )
          .default([]),
        ctaText: z.string(),
        ctaLabel: z.string(),
        ctaHref: z.string(),
      }),
      faqs: z
        .array(
          z.object({
            question: z.string(),
            answer: z.string(),
          })
        )
        .default([]),
      contactCta: z.object({
        heading: z.string(),
        body: z.string(),
        ctas: z.array(ctaSchema).default([]),
      }),
    }),
    z.object({
      type: z.literal('relay-sites'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
        ctas: z.array(ctaSchema).default([]),
      }),
      intro: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      hosting: z.object({
        heading: z.string(),
        body: z.string(),
        points: z
          .array(
            z.object({
              title: z.string(),
              description: z.string(),
            })
          )
          .default([]),
      }),
      hosts: z.object({
        heading: z.string(),
        body: z.string(),
        items: z
          .array(
            z.object({
              title: z.string(),
              description: z.string(),
            })
          )
          .default([]),
      }),
      // Neighborhood level only. Never list an address, a building name or
      // anything else that identifies a host or a prospective host.
      areas: z.object({
        heading: z.string(),
        body: z.string(),
        updated: z.coerce.date().optional(),
        updatedLabel: z.string(),
        empty: z.string(),
        items: z
          .array(
            z.object({
              name: z.string(),
              need: z.string(),
            })
          )
          .default([]),
      }),
      offer: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      faq: z.object({
        heading: z.string(),
        items: z
          .array(
            z.object({
              question: z.string(),
              answer: z.string(),
            })
          )
          .default([]),
      }),
      contactCta: z.object({
        heading: z.string(),
        body: z.string(),
        ctas: z.array(ctaSchema).default([]),
      }),
    }),
    z.object({
      type: z.literal('status'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      scope: z.string(),
      stats: z
        .array(
          z.object({
            key: z.enum(['activeNodes', 'infrastructure', 'gatewaysOnline', 'packets24h', 'channelUtilization']),
            label: z.string(),
          })
        )
        .default([]),
      infrastructure: z.object({ heading: z.string(), body: z.string() }),
      activity: z.object({ heading: z.string(), body: z.string() }),
      hops: z.object({ heading: z.string(), body: z.string() }),
      map: z.object({
        heading: z.string(),
        body: z.string(),
        // Link under the map, to the relay host recruiting page.
        // nullish: the CMS may save a removed object as null.
        cta: ctaSchema.nullish(),
      }),
      gateways: z.object({ heading: z.string(), body: z.string() }),
      nodes: z.object({ heading: z.string() }),
      // Other projects' maps, for a wider view than our own gateways give.
      externalMaps: z.object({
        heading: z.string(),
        links: z.array(linkSchema).default([]),
      }),
      // Shown in place of the numbers when the service does not answer.
      unavailable: z.object({ heading: z.string(), body: z.string() }),
      // Button in that notice (and the offline one) that asks again.
      retryLabel: z.string(),
      // Shown instead when the visitor's device has no connection.
      offline: z.object({ heading: z.string(), body: z.string() }),
      // Shown when the service answers but is not receiving uploads.
      paused: z.object({ heading: z.string(), body: z.string() }),
    }),
    z.object({
      // What a radio needs to join the local mesh. The one place these
      // settings are written down: guides marked `meshSettings: true` show
      // them as a card (src/components/MeshSettings.astro) instead of
      // repeating them.
      type: z.literal('mesh'),
      heading: z.string(),
      // Not `body`: the CMS writes a top-level field of that name as the
      // file's markdown content, not into the frontmatter.
      intro: z.string(),
      // When someone last checked these against the live mesh.
      reviewed: z.coerce.date().optional(),
      reviewedLabel: z.string(),
      settings: z
        .array(
          z.object({
            label: z.string(),
            value: z.string(),
            note: z.string().optional(),
          })
        )
        .default([]),
      channelsHeading: z.string(),
      channelLabels: z.object({
        name: z.string(),
        slot: z.string(),
        key: z.string(),
        primary: z.string(),
        secondary: z.string(),
      }),
      channels: z
        .array(
          z.object({
            name: z.string(),
            slot: z.enum(['primary', 'secondary']),
            // As typed into the app. Only ever a key the mesh already
            // publishes; a private channel's key does not belong here.
            key: z.string(),
            note: z.string().optional(),
          })
        )
        .min(1),
      // One-tap import. `url` is a Meshtastic channel link; the QR code is
      // drawn from it at build time. test/site/mesh-settings.test.mjs checks
      // that it agrees with the settings and channels listed above.
      share: z.object({
        heading: z.string(),
        body: z.string(),
        url: z.url().startsWith('https://meshtastic.org/e/'),
        buttonLabel: z.string(),
        qrAlt: z.string(),
        warning: z.string().optional(),
      }),
    }),
    z.object({
      type: z.literal('guides'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
        cta: ctaSchema,
      }),
      contribute: z.object({
        heading: z.string(),
        body: z.string(),
        cta: ctaSchema,
      }),
    }),
    z.object({
      type: z.literal('builds'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      submitLabel: z.string(),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      contribute: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      // Labels on /builds/<slug>/.
      detail: z.object({
        backLabel: z.string(),
        builderLabel: z.string(),
        hardwareHeading: z.string(),
        areaLabel: z.string(),
        nodeLabel: z.string(),
        mapLinkLabel: z.string(),
        moreHeading: z.string(),
      }),
    }),
    z.object({
      type: z.literal('glossary'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      alsoKnownAsLabel: z.string(),
      relatedLabel: z.string(),
      // Accessible name of the A-Z bar.
      indexLabel: z.string(),
      // The link at the end of the A-Z bar.
      backToTopLabel: z.string(),
      // The search box above the list (src/utils/glossaryClient.mjs).
      search: z.object({
        label: z.string(),
        placeholder: z.string(),
        // `{count}` and `{total}` are replaced with numbers.
        count: z.string(),
        // Shown when nothing matches.
        empty: z.string(),
      }),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
      }),
    }),
    z.object({
      // The troubleshooter at /troubleshooting/. The trees themselves are the
      // `troubleshooting` collection; this is the copy around them.
      type: z.literal('troubleshooting'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      intro: z.string(),
      problemsHeading: z.string(),
      yesLabel: z.string(),
      noLabel: z.string(),
      // Followed by a step number, e.g. "go to step 4". Only shown where the
      // page lists every step: without JavaScript, and in print.
      goToLabel: z.string(),
      stepLabel: z.string(),
      fixLabel: z.string(),
      // The link from a fix to the next check.
      stillStuckLabel: z.string(),
      askLabel: z.string(),
      includeHeading: z.string(),
      discordLabel: z.string(),
      // Heading over the answers given so far.
      trailHeading: z.string(),
      // Trail entry for a fix, followed by its title, e.g. "Tried: ...".
      triedLabel: z.string(),
      startOverLabel: z.string(),
      otherProblemLabel: z.string(),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
      }),
    }),
    z.object({
      type: z.literal('guides-detail'),
      backLabel: z.string(),
      // First link of the breadcrumb, to the guides index.
      breadcrumbLabel: z.string(),
      prerequisitesHeading: z.string(),
      relatedHeading: z.string(),
      // The "Download PDF" button in the guide header.
      download: z.object({
        label: z.string(),
        hint: z.string(),
      }),
      feedback: z.object({
        question: z.string(),
        // Button to the Discord invite (`links.discord` in site.md); left out
        // when blank.
        discordLabel: z.string().optional(),
        reportLabel: z.string(),
        // `{title}` is replaced with the guide's title.
        reportUrlTemplate: z.string(),
        improveLabel: z.string(),
        // `{path}` is replaced with the guide's file path in the repo.
        improveUrl: z.string(),
      }),
    }),
    z.object({
      type: z.literal('handbook'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      intro: z.string(),
      downloadLabel: z.string(),
      // Followed by the build date, e.g. "Generated November 22, 2026".
      generatedLabel: z.string(),
      contentsHeading: z.string(),
      glossaryHeading: z.string(),
      // The callout on the guides index.
      promo: z.object({
        heading: z.string(),
        body: z.string(),
        downloadLabel: z.string(),
        viewLabel: z.string(),
      }),
    }),
    z.object({
      // Offline reading: the /offline/ fallback page and the labels the
      // service worker's UI uses on every page.
      type: z.literal('offline'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      savedHeading: z.string(),
      savedBody: z.string(),
      guidesLabel: z.string(),
      // Badge shown on a page once it is saved on the visitor's device.
      indicatorLabel: z.string(),
      // Strip under the header while the browser has no connection.
      bannerText: z.string(),
      // Strip under the header when the device is online but the site was
      // slow or failing, so the visitor got a saved copy or the offline page.
      slowSavedText: z.string(),
      slowUnsavedText: z.string(),
      retryLabel: z.string(),
    }),
    z.object({
      type: z.literal('meetups'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      upcomingHeading: z.string(),
      pastHeading: z.string(),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
        cta: ctaSchema,
      }),
      host: z.object({
        heading: z.string(),
        body: z.string(),
        cta: ctaSchema,
      }),
    }),
    z.object({
      type: z.literal('meetups-detail'),
      backLabel: z.string(),
      dateTimeHeading: z.string(),
      locationHeading: z.string(),
      openMapsLabel: z.string(),
      rsvpLabel: z.string(),
      maxAttendeesLabel: z.string(),
      recurringLabel: z.string(),
      mapHeading: z.string(),
      mapBody: z.string(),
      mapCtaLabel: z.string(),
    }),
    z.object({
      type: z.literal('resources'),
      pageTitle: z.string(),
      pageDescription: z.string(),
      hero: z.object({
        title: z.string(),
        subtitle: z.string(),
        size: z.enum(['small', 'large']).optional(),
      }),
      empty: z.object({
        heading: z.string(),
        body: z.string(),
        cta: ctaSchema,
      }),
      quickStart: z.object({
        heading: z.string(),
        body: z.string(),
      }),
      disclaimer: z.object({
        body: z.string(),
      }),
    }),
    z.object({
      type: z.literal('footer'),
      brandName: z.string(),
      about: z.object({
        title: z.string(),
        body: z.string(),
      }),
      quickLinks: z.object({
        heading: z.string(),
        links: z.array(linkSchema).default([]),
      }),
      community: z.object({
        heading: z.string(),
        links: z.array(linkSchema).default([]),
      }),
      legal: z.object({
        copyright: z.string(),
        trademark: z.string(),
      }),
    }),
  ]),
});

export const collections = {
  meetups,
  guides,
  resources,
  builds,
  glossary,
  troubleshooting,
  taxonomies,
  global,
};
