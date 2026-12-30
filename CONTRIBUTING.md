# Contributing to CHS Mesh

Thank you for your interest in contributing to CHS Mesh! We welcome contributions from the Charleston community.

## Ways to Contribute

**No GitHub account? Use the Submit buttons on the site.** Each one opens a
short form. A moderator reviews what you send before it is published, and
your email address is never made public.

- **Write a guide**: "Submit a Guide" on the [Guides](https://chsmesh.org/guides/) page
- **Add a meetup**: "Submit a Meetup" on the [Meetups](https://chsmesh.org/meetups/) page
- **Suggest a resource**: "Submit a Resource" on the [Resources](https://chsmesh.org/resources/) page, for a radio, accessory, app or community link
- **Share your build**: "Share Your Build" on the [Member Builds](https://chsmesh.org/builds/) page, with photos of your node
- **Offer a relay site**: the "I can host" form on the [Host a Relay](https://chsmesh.org/relay-sites/) page, if you have a roof, tower or tall building. Offers go privately to the moderators and are never published

Other ways to help:

- **Fix or improve a page**: every guide ends with an "Edit this Guide" link that opens the file on GitHub
- **Nominate infrastructure**: suggest fixed routers and rooftop nodes for the Network Status page (see [Network Nodes](#network-nodes))
- **Report bugs** and **suggest features**: open a [GitHub issue](https://github.com/chsmesh/chsmesh.org/issues)

## Three Ways In

| Route | Who it is for | GitHub account |
| --- | --- | --- |
| The forms on the site | Anyone | Not needed |
| The CMS at [chsmesh.org/admin/](https://chsmesh.org/admin/) | Editors with write access to the repository | Needed |
| Fork and pull request | Code changes, or editing content files directly | Needed |

All three end in a pull request, so every change is reviewed the same way.
[docs/cms-and-submissions.md](docs/cms-and-submissions.md) explains the forms
and the CMS.

### Fork and Pull Request

1. **Fork the repository** on GitHub
2. **Clone your fork** locally and run `npm install` (Node.js 22.23.4 or newer)
3. **Create a feature branch**: `git checkout -b feature/your-feature-name`
4. **Make your changes** and preview them with `npm run dev`
5. **Commit with clear messages**: `git commit -m 'Add: description of changes'`
6. **Push to your fork**: `git push origin feature/your-feature-name`
7. **Open a Pull Request** on the main repository

## Content Contribution Guidelines

### Guides

- Use clear, beginner-friendly language
- Include step-by-step instructions
- Add relevant screenshots or diagrams when helpful
- Test procedures before submitting
- Specify difficulty level: `beginner`, `intermediate`, or `advanced`
- Use standard categories: `getting-started`, `preparedness`, `hardware`, `software`, `network`, or `troubleshooting`
- Do not write setup steps that spell out the local region, preset or channel key. Those values live in `src/content/global/mesh.md`; set `meshSettings: true` in the guide's frontmatter to show them as a card with the channel QR code

### Glossary Terms

- Guides link the first mention of each glossary term to `/glossary/` automatically, so do not hand-link terms
- Add a term as a `.json` file in `src/content/glossary/` (or through the CMS): `term`, a `definition` of 200 characters at most, and optionally `explanation`, `aliases`, and `related`
- Write the definition for someone who has never used a radio; it is also the tooltip readers see in guides
- Check that an alias is not a common word with another meaning - it will be linked wherever it first appears

### Troubleshooting Steps

- The troubleshooter at `/troubleshooting/` is data: one `.json` file per problem in `src/content/troubleshooting/` (or use the CMS). The README shows the format
- Each question must have a yes or no answer, and every path must end in a fix or in "ask in Discord" with a list of what to include in the post
- Keep a fix short: one paragraph on the likely cause, then numbered instructions. Link to the guide section that covers it instead of repeating it
- `npm run check` and `npm test` report a step that leads nowhere, loops, or cannot be reached

### Meetup Events

- Provide accurate date and location information
- Include event description and agenda
- Optionally add coordinates for map display
- Update location if meetup moves
- Archive past events in content (don't delete)

### Network Nodes

There is no node directory to submit to. The [Network Status](https://chsmesh.org/status/)
page lists every node a gateway hears, so a node appears there on its own once it
is in range of a gateway. It shows on the map only if it also broadcasts a
position on LongFast. To have a fixed router or rooftop node
listed under Infrastructure, ask in the Discord or open a pull request against
`services/status/infrastructure.json` (see `docs/status.md`).

### Builds

- Use the "Share Your Build" form; it resizes your photos and removes their location data before they are sent
- Give a neighborhood, never an address, and check that no photo shows a house number, street sign or license plate
- One to six photos; the first is the cover

### Relay Sites

- Offer a site through the form on the Host a Relay page, not in an issue or pull request: this repository is public
- The list of areas that need coverage is in `src/content/global/relay-sites.md`. Keep it at neighborhood level

### Resources

- Link to official sources when possible
- Include radio specifications and pricing (if applicable)
- Provide download links to firmware and drivers
- Update outdated information
- Note any regional availability restrictions

## Code Style

- Use TypeScript for any new components
- Follow Tailwind CSS conventions (no custom CSS unless necessary)
- Keep component logic simple and focused
- Comment complex logic
- Test locally with `npm run dev` before submitting

## Pull Request Process

1. Update relevant documentation
2. Include a clear description of changes
3. Reference any related issues with `Fixes #123`
4. Ensure `npm test` passes locally
5. Ensure `npm run build` succeeds locally, then `npm run test:build` (it checks the built site in `dist/`)
6. Ensure `npm run check` (Astro type and content-schema check, plus the service worker's type check) passes locally
7. Add screenshots for UI changes
8. Wait for feedback and review

CI (`.github/workflows/ci.yml`) runs the tests, `npm run build`, an internal
link check of the build and `npm run check` on every pull request. When the
pull request changes anything outside the content paths, it also builds the
Docker images and smoke tests the served site. Running these locally first
saves a round trip.

Claude also reviews pull requests and leaves comments on anything it finds:
automatically for branches in this repository, and on a maintainer's request
for pull requests from forks. See "Claude code review" in the README.

A link to a page or `#anchor` that does not exist fails CI. With
[lychee](https://lychee.cli.rs/guides/getting-started/) installed, `npm run check:links`
runs the same check locally after a build. Links to other sites are checked
weekly rather than on pull requests; see "Link checking" in the README.

## Code of Conduct

- Treat all community members with respect
- Provide constructive feedback
- Report inappropriate behavior to maintainers
- Focus on the contribution, not the contributor

## Questions?

- Ask in the [CHS Mesh Discord](https://discord.gg/8Btn3fck2U)
- Open a [GitHub issue](https://github.com/chsmesh/chsmesh.org/issues), or comment on a relevant one

## License

By contributing, you agree that your code will be licensed under the MIT
License ([LICENSE-CODE](LICENSE-CODE)) and your content (guides, glossary
entries, page copy, documentation and images) under CC-BY-SA-4.0
([LICENSE](LICENSE)).

Thank you for helping make CHS Mesh better.
