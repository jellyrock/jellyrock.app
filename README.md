# jellyrock.app

[![Homepage](https://img.shields.io/badge/homepage-jellyrock.app-4f46e5 'Homepage')](https://jellyrock.app)
[![License](https://img.shields.io/github/license/jellyrock/jellyrock.app 'License')](./LICENSE.md)
[![build](https://img.shields.io/github/actions/workflow/status/jellyrock/jellyrock.app/deploy.yml?logo=github&branch=main 'build')](https://github.com/jellyrock/jellyrock.app/actions/workflows/deploy.yml?query=branch%3Amain)

Marketing + landing site for [JellyRock](https://github.com/jellyrock/jellyrock),
a Jellyfin client for Roku. Deployed at **[jellyrock.app](https://jellyrock.app)**.

## Tech stack

| Piece     | Choice                                                                       | Why                                                                                                       |
| --------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Framework | [Astro 7](https://astro.build/)                                              | Static-first, islands architecture, great DX.                                                             |
| Styling   | [Tailwind CSS 4](https://tailwindcss.com/)                                   | Utility-first, matches starter template.                                                                  |
| Starter   | Forked from [AstroWind](https://github.com/arthelokyo/astrowind)             | Good opinionated defaults; we stripped blog/pricing/services/landing variants.                            |
| Icons     | [`astro-icon`](https://github.com/natemoo-re/astro-icon) with the Tabler set | Inline SVGs, zero runtime cost.                                                                           |
| Images    | Astro `<Image>` + `sharp`                                                    | Build-time optimization + responsive `srcset`.                                                            |
| Shared UI | [`jellyrock/shared-ui`](https://github.com/jellyrock/shared-ui)              | Header/footer/tokens shared with the docs sites.                                                          |
| Analytics | [Umami](https://analytics.jellyrock.app) (self-hosted)                       | Privacy-respecting; see [`src/components/common/Analytics.astro`](src/components/common/Analytics.astro). |
| Hosting   | Caddy `file_server` on the JellyRock VPS                                     | See [`jellyrock/infra`](https://github.com/jellyrock/infra).                                              |

## How deploys work

```text
push to main  ─▶  .github/workflows/deploy.yml
(or upstream          │
 content-update)      ├─ gates: .github/workflows/ci.yml   (same as every PR)
                      │    ├─ check: npm run check + npm run build  (Astro → dist/)
                      │    │        + scripts/check-catalog-builds.sh (test catalogs)
                      │    │        + npm run build:visual (screenshot-test build)
                      │    └─ browser-tests: Playwright on that dist/, screenshots on the
                      │             screenshot-test build, and the test-catalog build
                      ├─ rsync the tested dist/ → VPS:/opt/jellyrock/homepage/
                      │       └─ Caddy serves jellyrock.app
                      ├─ scripts/verify-live.sh   (live pages, assets and headers match)
                      └─ Gotify: deploy ok / FAILED (also when the tests fail)
```

Nothing reaches the VPS unless the checks and browser tests pass, and the
files deployed are the exact build that was tested. A running deploy is never
cancelled; a newer push waits for it.

Required repo secrets (org-level, shared with sibling deploy repos):

- `DEPLOY_SSH_KEY` — private key authorized on VPS `jellyrock@`
- `VPS_KNOWN_HOSTS` — pre-verified `ssh-keyscan` output
- `VPS_HOST`, `VPS_USER` — deploy target

## Local development

```bash
nvm use                  # Node from .nvmrc
npm install -g "$(node -p 'require("./package.json").packageManager')"  # the npm CI and Renovate use
npm ci
npm run dev              # http://localhost:4321
npm run build            # production build → dist/
npm run preview          # preview the build
npm run check            # astro-check + eslint + prettier + unit tests
npm run test:unit        # unit tests only (Node's test runner; Node 24, as .nvmrc says)
npm run fix              # eslint --fix + prettier --write
npm test                 # browser tests, as CI runs them (needs Docker and a build)
```

### Files fetched from upstream

The build copies files from four repos and keeps the copies between builds.
All of them are gitignored.

| Copy                                                                                 | From                                                  | Kept current by                  |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------- | -------------------------------- |
| `src/assets/images/jellyrock/screenshots/`                                           | jellyrock/screenshots, `main`                         | checking upstream on every build |
| `src/assets/images/jellyrock/branding/` and `src/data/upstream/feature-catalog.json` | jellyrock/jellyrock, `main`                           | checking upstream on every build |
| `src/data/upstream/plugin-catalog.json`                                              | jellyrock/jellyfin-plugin-jellyrock, `main`           | checking upstream on every build |
| `src/shared-ui/`                                                                     | jellyrock/shared-ui, the release `SHARED_UI_REF` pins | the pin, with no network check   |

The upstream check is a clone that downloads no file contents, and git's hash
of each copied path says whether it changed. It adds under a second to a build.
When nothing changed, the build prints `JellyRock assets: up to date.` When
something did, it replaces that copy, so files upstream deleted or renamed go
too. What each copy holds is recorded beside it (`src/data/upstream/*.fetched.json`,
`src/shared-ui/.fetched.json`). When upstream can't be reached, the build warns
and uses the copy it has.

To fetch everything again, delete the copies:

```bash
rm -rf src/assets/images/jellyrock src/data/upstream src/shared-ui
```

To preview screenshots before they are upstream, copy them into
`src/assets/images/jellyrock/screenshots/en_US/` and build with
`UPSTREAM_FROM_CACHE=1`. Without it, the next upstream change to the
screenshots replaces the folder, and your files with it.

### Build settings

Environment variables the build and the tests read. A normal build needs none.

| Variable                      | What it does                                                                                       | Set by                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `UPSTREAM_FROM_CACHE=1`       | Builds from the upstream copies already fetched, without checking upstream. With no copy, fetches. | CI's check job, so all its builds use the same upstream content. You, to preview files copied in by hand.    |
| `SHARED_UI_FROM_RELEASE=1`    | Uses the pinned shared-ui release even when `../shared-ui` exists.                                 | `scripts/shared-ui-bump.sh`, `scripts/feature-icons-check.sh`, and the command `npm test` prints when needed |
| `FEATURE_CATALOG_PATH=<file>` | Builds from this app feature catalog instead of the fetched one.                                   | `scripts/build-visual.sh`, `scripts/check-catalog-builds.sh`                                                 |
| `PLUGIN_CATALOG_PATH=<file>`  | Builds from this Companion plugin catalog instead of the fetched one.                              | `scripts/build-visual.sh`, `scripts/check-catalog-builds.sh`                                                 |
| `FEATURE_BUILD_DATE=<date>`   | Decides which features count as new as of this date (any date `new Date()` reads) instead of now.  | `scripts/build-visual.sh`, from the test catalog's `_buildDate`                                              |
| `DIST_DIR=<dir>`              | Runs the browser tests against this build instead of `dist/`.                                      | `npm run test:visual`, CI's browser-tests job                                                                |

CI sets two more on its own: `CI` makes Playwright retry once, fail on a
`test.only` and report to GitHub, and `GITHUB_ACTIONS` turns feature-catalog
warnings into annotations on the run.

## Browser tests

CI opens the built site in a real browser (Playwright, Chromium) at desktop and
phone size before anything merges or deploys. They exist so a dependency bump
that breaks the site turns CI red instead of reaching jellyrock.app. The site
is served the way production serves it: same security headers (including the
strict CSP), same redirects and 404 handling. The server and the checks every
JellyRock site shares (each sitemap page loads cleanly, links and anchors
resolve, a missing page is a 404) come from shared-ui's
[`testing/`](https://github.com/jellyrock/shared-ui/tree/main/testing), which
the build fetches into `src/shared-ui/testing/`; this repo keeps its own config,
page list, screenshots, production headers and site-specific tests.

| Test file                                              | Fails when                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`tests/e2e/site.spec.ts`](tests/e2e/site.spec.ts)     | (shared) Any page in the sitemap has a script error, something the CSP blocks, a failed or cross-origin request, a broken image, sideways scrolling on a phone, or a missing header/footer; an internal link or anchor is broken; a feature card, or the Companion page's table or cards, differs from what the build says it rendered (`/feature-cards.json`, `/companion-cards.json`); the scroll-reveal stops working |
| [`tests/e2e/visual.spec.ts`](tests/e2e/visual.spec.ts) | A page looks different from its approved screenshot in [`tests/e2e/__screenshots__/`](tests/e2e/__screenshots__/) (built from the committed test catalogs, the app's at a fixed date, so live content never moves a baseline; app screenshots masked)                                                                                                                                                                    |

```bash
npm run build                # the functional tests run against dist/
npm run build:visual         # the screenshot tests run against dist-visual/ (test catalog, fixed date)
npm test                     # everything, inside the same Playwright image CI uses
npm run test:e2e             # functional tests only, with a local browser
                             # (first time: npx playwright install chromium)
npm run test:visual          # screenshot tests only (Docker)
npm run test:visual:update   # accept the current look as the new baseline (Docker)
```

**When CI goes red,** open the failed run's **playwright-report** artifact and
its `index.html`: each failure shows the error, and each screenshot failure
shows expected, actual and a diff.

**After a deliberate design or content change** (including an edit to a
hand-written feature card from `/audit-features`), the screenshot tests go red as intended. Check
the diff is what you meant, run `npm run build:visual && npm run test:visual:update`,
and commit the updated PNGs in the same PR. shared-ui releases refresh them
for you; see [shared-ui updates](#shared-ui-updates).

Screenshots only match inside the Playwright image, because fonts render
differently between machines, which is why those commands run through Docker
([`scripts/playwright-docker.sh`](scripts/playwright-docker.sh)). They also
need the shared-ui release this repo pins: a build that linked your local
`../shared-ui` makes the script stop and print the command that rebuilds with
the release. The image is
pinned in `.github/workflows/ci.yml`, and Renovate moves it together with
`@playwright/test` in one PR.

The production headers the tests use are a copy of the Caddy config in
`jellyrock/infra`, kept in
[`tests/support/production-headers.json`](tests/support/production-headers.json).
After every deploy, `scripts/verify-live.sh` compares them with the live site
and fails the deploy if they drifted.

On the first build, [`src/utils/fetch-shared-ui.ts`](src/utils/fetch-shared-ui.ts)
shallow-clones [`jellyrock/shared-ui`](https://github.com/jellyrock/shared-ui)
into `src/shared-ui/`. No setup required — this is the same path CI uses.

### Iterating on shared-ui locally (opt-in)

If you're actively editing `shared-ui` (nav data, tokens, the header/footer
components) and want edits to hot-reload in this site without a
commit-push-rebuild cycle, clone it as a sibling directory:

```bash
git clone https://github.com/jellyrock/shared-ui.git ../shared-ui
```

When `../shared-ui/` exists, the fetch script symlinks `src/shared-ui/` to it
instead of cloning. Vite then picks up every save instantly. Remove the sibling,
or build with `SHARED_UI_FROM_RELEASE=1`, to go back to the pinned release.

> [!CAUTION]
> The symlink points at your local working tree — you can ship a build
> referencing shared-ui commits that aren't pushed yet. Always push
> `shared-ui` before pushing consumer sites that depend on the change.

### shared-ui updates

A shared-ui change is reviewed once, on its own PR, and reaches this site with
no further clicks when it looks exactly as reviewed:

```text
shared-ui PR ─▶ consumer-preview.yml: builds this site with the change, runs these
   │            browser tests, shows which screenshots change (diffs in its
   │            jellyrock.app-report artifact) and saves them as the approved set
   ▼ merge
shared-ui release.yml: tags vX.Y.Z, then notifies this repo
   ▼
.github/workflows/shared-ui-bump.yml → scripts/shared-ui-bump.sh:
   bumps SHARED_UI_REF, regenerates the screenshots, opens "update shared-ui to vX.Y.Z"
   ├─ identical to the approved set → auto-merge on green check + browser-tests → deploy
   └─ anything else → PR left open; its description says why (no preview, or which
      screenshots differ, e.g. this site changed since the preview)
```

When a bump stops for review, compare the PNGs in the PR's **Files changed**
tab and merge it. To retry or catch up on a release: Actions → **shared-ui
bump** → Run workflow, or locally `scripts/shared-ui-bump.sh vX.Y.Z --dry-run`.
Renovate also tracks the pin, but only opens a PR if no bump has landed 3 days
after a release.

## Feature cards

The cards on `/` and `/features/` are built from the app's feature catalog,
[`docs/feature-catalog.json`](https://github.com/jellyrock/jellyrock/blob/main/docs/feature-catalog.json)
in jellyrock/jellyrock, generated there from its feature pages. The build copies
it from the same clone as the screenshots and checks it before any page builds
([`src/data/catalog.ts`](src/data/catalog.ts)). A new feature page upstream
reaches the site with no change here: jellyrock/jellyrock sends `content-update`
when the catalog changes, and that deploys.

- **Wording** (title, pitch, what a feature needs) comes from the catalog as it
  is. To change it, edit the feature page in jellyrock/jellyrock.
- **Here:** an icon per slug in
  [`src/data/feature-icons.json`](src/data/feature-icons.json), and in
  [`src/data/features.ts`](src/data/features.ts) the homepage's pinned slugs
  and the three hand-written cards that are claims about the project.
- **A slug with no icon** gets a default icon and a build warning, never a
  failure. The daily feature-drift watcher also opens its tracking issue for it,
  so `/audit-features` adds the icon to `src/data/feature-icons.json`.
- **Feature pages:** each released feature has a page at `/features/<slug>/`
  ([`src/pages/features/[slug].astro`](src/pages/features/[slug].astro)), and
  its card links there. The page leads with the guide's opening paragraph
  (`intro`), never the pitch as well, since both say what the feature does: the
  pitch is the line on the cards and in link previews. Then the gallery screens
  the guide lists (`screenshots`), what it needs (the Roku OS floor, then the
  guide's What you need list, `needs`), a button to its guide on
  docs.jellyrock.app, and the install card. How to use a feature, and what to do
  when it doesn't work, stay in the guide.
- **FAQ:** [`src/pages/faq.astro`](src/pages/faq.astro) answers questions people
  ask before they install. It reads the Roku OS floor, the server range, and the
  language count from the catalog. Never add a question about price.
- **New:** a feature released in the last 90 days shows "New in vX.Y" and
  appears in the homepage's **New in JellyRock**. A weekly deploy expires it.
- **A catalog the site can't use** (unreadable, or a `schema` other than 1)
  fails the build, so the live site stays as it is. Update
  [`src/data/catalog.ts`](src/data/catalog.ts) for the new shape.

### The Companion plugin page

`/companion-plugin/` is built the same way from the JellyRock Companion
plugin's catalog,
[`docs/feature-catalog.json`](https://github.com/jellyrock/jellyfin-plugin-jellyrock/blob/main/docs/feature-catalog.json)
in jellyrock/jellyfin-plugin-jellyrock
([`src/data/plugin-catalog.ts`](src/data/plugin-catalog.ts), page data in
[`src/data/companion.ts`](src/data/companion.ts)): the **Do I need it?** table
from each capability's `http` and `https`, a card per capability with the
JellyRock version it needs, and the Jellyfin server it installs on
(`plugin.server`). Unreleased capabilities are left out. The install steps stay
on docs.jellyrock.app; the page links them. The plugin repo sends
`content-update` when its catalog changes, and that deploys. The same rule
applies: unreadable, or a `schema` other than 1, fails the build.

### Tests and local builds

The screenshot tests don't use the live catalogs: they compare a build from
[`tests/fixtures/feature-catalog.json`](tests/fixtures/feature-catalog.json),
judged as of the date stored in it, and
[`tests/fixtures/plugin-catalog.json`](tests/fixtures/plugin-catalog.json)
(`npm run build:visual`), so every card, label, the homepage's newest-feature
line and the Companion page is compared and stays put. To make the baselines
show today's features, run
[`scripts/refresh-test-catalog.sh`](scripts/refresh-test-catalog.sh), then
`npm run build:visual && npm run test:visual:update`.

Locally, the build checks the catalogs it fetched before against upstream and
fetches them again when they changed
([Files fetched from upstream](#files-fetched-from-upstream)). To build from another catalog,
such as an edited copy, set `FEATURE_CATALOG_PATH` (the app's) or
`PLUGIN_CATALOG_PATH` (the plugin's).
[`scripts/check-catalog-builds.sh`](scripts/check-catalog-builds.sh) does that
in CI to prove a new feature can't block a deploy and an unusable catalog of
either kind can't reach one.

## Updating content

| Task                                          | File(s)                                                                                                                                                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit hero, install steps, CTAs                | [`src/pages/index.astro`](src/pages/index.astro), [`src/pages/install.astro`](src/pages/install.astro)                                                                                               |
| Edit feature cards                            | The feature page in jellyrock/jellyrock; icons, homepage pins and the hand-written cards in [`src/data/features.ts`](src/data/features.ts). See [Feature cards](#feature-cards)                      |
| Add/replace screenshots                       | In jellyrock/screenshots (a reviewed pull request there), which the build copies ([Files fetched from upstream](#files-fetched-from-upstream)). To preview one first, see that section               |
| Change screenshot order, sections or captions | The `groups` in jellyrock/screenshots' `screenshots.json`                                                                                                                                            |
| Update donate / contact / privacy / terms     | [`src/pages/donate.astro`](src/pages/donate.astro), [`src/pages/contact.astro`](src/pages/contact.astro), [`src/pages/privacy.md`](src/pages/privacy.md), [`src/pages/terms.md`](src/pages/terms.md) |
| Publish a News post                           | A Markdown file in [`src/content/news/`](src/content/news/). See [News](#news)                                                                                                                       |
| Post a News post to social media              | A YAML file in `social/posts/`. See [Posts on Mastodon, Bluesky, and Matrix](#posts-on-mastodon-bluesky-and-matrix)                                                                                  |
| Swap Umami website ID                         | [`src/components/common/Analytics.astro`](src/components/common/Analytics.astro)                                                                                                                     |
| Change header/footer links                    | Edit in [`jellyrock/shared-ui`](https://github.com/jellyrock/shared-ui) (affects all sites)                                                                                                          |
| Update branding assets                        | In jellyrock/jellyrock's `resources/branding/`, which the build copies ([Files fetched from upstream](#files-fetched-from-upstream))                                                                 |

### News

Each post on [`/news/`](https://jellyrock.app/news/) is one Markdown file in
[`src/content/news/`](src/content/news/). The file name is the post's address:
`v3.6.0.md` is `/news/v3.6.0/`. Use lowercase letters, digits, dots and hyphens.
For a release, use the version, written in full.

The file starts with these fields ([`src/content.config.ts`](src/content.config.ts)
checks them):

```yaml
---
title: 'JellyRock v3.6.0: library tabs, a grid you size, and a new SyncPlay engine'
description: 'One or two sentences. /news/ shows them under the title, and so do link previews.'
date: 2026-12-12
image: ~/assets/images/jellyrock/screenshots/en_US/moviesLibraryGrid.webp # optional: the picture /news/ and link previews show
---
```

- Start the body at the first paragraph. The page adds the title as its heading, so sections
  start at `##`.
- For a picture, use a screenshot from jellyrock/screenshots, which the build copies
  ([Files fetched from upstream](#files-fetched-from-upstream)):
  `![What the picture shows](~/assets/images/jellyrock/screenshots/en_US/moviesLibraryGrid.webp)`.
  The post then shows that screenshot as it is upstream today. If it is renamed or deleted
  there, the build fails and names the missing file.
- A picture that is not a screenshot goes in a folder beside the post, named like the file
  (`v3.6.0/`), with a relative path: `![What the picture shows](./v3.6.0/chart.webp)`.
- The build resizes both kinds.
- Link to this site's pages by path, with the trailing slash: `/install/`, `/donate/`. Readers
  see only the link text, and a link without the slash would cost them a redirect. A full
  address that people read and share, like the News link in the short posts, goes without the
  slash: `https://jellyrock.app/news/v3.6.1`.
- `/news/` lists posts newest first, by `date`.

Pictures follow the sections:

- A section about a change you can see gets one screenshot of that exact screen, in that
  section. A change you can't see gets none, and no post gets a picture only to fill space.
- Find the screen by its caption in the gallery in
  [jellyrock/screenshots' README](https://github.com/jellyrock/screenshots#readme), which is
  built from the app's screen list (`tests/rta/screens.js` in jellyrock/jellyrock). Then open
  the picture and check that it shows the change as released. When no screenshot does, the
  draft says which screen is missing instead of using another.
- Start the alt text from the screen's caption, then describe what the reader sees.
- The `image` field is the post's lead picture. A feature release's short posts use the same
  one ([Posts on Mastodon, Bluesky, and Matrix](#posts-on-mastodon-bluesky-and-matrix)).

A release post (one named for its version) has two fixed lines, word for word, with the
version changed. [`scripts/news/format.ts`](scripts/news/format.ts) holds them, and
`npm run check` fails a release post that drops, rewords, or moves one:

```markdown
JellyRock v3.6.1 is out. (Your own first paragraph.)

New to JellyRock? It's an open source Jellyfin client for Roku. [Install it on your Roku](/install/).

(Your sections.)

The [v3.6.1 release notes](https://github.com/jellyrock/jellyrock/releases/tag/v3.6.1) list every change.
```

- The opening is always the second paragraph.
- The release notes line stands alone, and ends the post. A link to a feature's guide goes in
  the section about that feature, never in this line.
- The post asks for nothing after it: the install card under every News post closes the page.

### Posts on Mastodon, Bluesky, and Matrix

A News post can bring its short posts with it. Add a file to `social/posts/`, named like the
News post (`v3.6.0.yml` goes with `src/content/news/v3.6.0.md`), in the same pull request:

```yaml
# The day the posts go out, at 9 PM Eastern (post_time and time_zone in social/accounts.yml).
# For another time of day, write it in full with its offset: 2026-12-14T10:00:00-05:00.
post_at: 2026-12-14

# Optional, for Mastodon and Bluesky. A screenshot's name in jellyrock/screenshots
# (en_US, without .webp), and its alt text. A feature release takes one, the News post's lead
# picture. A bugfix release takes none, so its posts show the link card. Any other post takes
# up to 4.
images:
  - screenshot: moviesLibraryGrid
    alt: A movie library in JellyRock, shown as a grid of posters with tabs across the top.

# Leave a network out to skip it. Each text must contain the News link, written without a
# trailing slash: it looks cleaner, and the server redirects it to the page.
mastodon: |
  JellyRock v3.6.0 redesigns the library screens.

  https://jellyrock.app/news/v3.6.0

  #JellyRock #Jellyfin #Roku
bluesky: |
  JellyRock v3.6.0 redesigns the library screens.

  https://jellyrock.app/news/v3.6.0

  #JellyRock #Jellyfin #Roku
matrix: |
  JellyRock v3.6.0 is out. What's new: https://jellyrock.app/news/v3.6.0
```

[`social-posts.yml`](.github/workflows/social-posts.yml) posts a file when all three are true:

- Its time has come.
- Its News page answers on the live site.
- The account has no post with that News link yet, with or without a trailing slash. The run
  looks at each account first, and posts nothing to an account it could not look at. That is
  what keeps a post from going out twice, and it means a post you made by hand counts.

Three things start the workflow. Each one says "post what is due", so none changes between
releases, and on a day without a post the run ends in seconds:

- **A call from outside, at 9 PM Eastern every day.** One cron line on a server that is always
  on ([The 9 PM start](#the-9-pm-start)). This is what posts on time.
- **Each deploy of `main` that succeeds.** A pull request that merges after its `post_at` posts
  as soon as its News page is live, without waiting for 9 PM. A post that is not due yet still
  waits for its time.
- **GitHub's own schedule, once an hour, as the backup.** GitHub starts scheduled runs late at
  busy times and sometimes drops them for hours, which is why it is not a main start. It posts
  what a missed start left behind, and its Gotify line says so when it did.

A post goes out for up to `late_window_hours` after its `post_at`
([`social/accounts.yml`](social/accounts.yml), 72). Past that the post is left alone, and only
a run by hand with `late` ticked posts it. To change a post's time, change `post_at` before it
has gone out. A post that is out is never edited or deleted from here.

`npm run check` reads every post file and names what is wrong: a text over its limit (500
characters on Mastodon, where a link counts as 23, and 300 on Bluesky), a missing link or tag,
a picture without alt text, pictures on a bugfix release or more than one on a feature
release, or no News post of that name. To read the posts as they will go
out, with their counts: `node scripts/social/run.ts preview`.

When a network fails, the next runs try it again, 6 times in all, and post only where the post
is still missing. The run's summary in the Actions tab says what happened, and the Gotify
channel the deploys use gets a line when a post goes out or fails.

**Run it by hand:** Actions > Social posts > Run workflow. `check` tests each account's token
and posts nothing (it also runs by itself every Monday). `preview` prints the posts. `post`
with a post's name looks at that post again, and with `late` ticked it posts past the late
window.

**One-time setup.** Nothing posts until these three repository secrets exist (Settings >
Secrets and variables > Actions). A network without its secret is skipped by `check` and
fails a post that names it.

| Secret                  | Where it comes from                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `MASTODON_ACCESS_TOKEN` | On the Mastodon server, signed in as the posting account: Preferences > Development > New application, with only `read:accounts`, `read:statuses`, `write:statuses`, and `write:media` ticked. Copy "Your access token". |
| `BLUESKY_APP_PASSWORD`  | In Bluesky, signed in as the posting account: Settings > Privacy and security > App passwords > Add app password. Leave direct messages unticked.                                                                        |
| `MATRIX_ACCESS_TOKEN`   | Run `node scripts/social/matrix-token.ts` on your own computer, signed in to the GitHub CLI. It asks for the posting account's user name and password, and stores the token as the secret without showing it.            |

For the first two, `gh secret set MASTODON_ACCESS_TOKEN --repo jellyrock/jellyrock.app` asks
for the value without showing it. The accounts themselves (server, handle, room) are in
[`social/accounts.yml`](social/accounts.yml).

GitHub switches off scheduled workflows in a public repository after 60 days without a
commit, and sends an email first. That stops the backup and the Monday check, not the 9 PM
start. Switch it back on under Actions > Social posts.

#### The 9 PM start

The server needs a GitHub token that can start workflows in this repository and nothing else
GitHub lets you leave out. Create it on GitHub: your profile picture > Settings > Developer
settings > Personal access tokens > Fine-grained tokens > Generate new token.

- **Resource owner:** the organization that owns this repository.
- **Expiration:** no expiration, or a date you put in your calendar. When it expires, the
  backup schedule still posts, later.
- **Repository access:** Only select repositories, and this repository alone.
- **Permissions:** Repository permissions > Actions > Read and write. Nothing else.

GitHub has no narrower grant: "Actions: write" on one repository is the smallest that can
start a workflow, and it is not limited to this workflow. If the token leaked, its holder
could start, cancel, or switch off any workflow in this repository, delete its run history,
and approve workflow runs for pull requests from forks. They could not read or change code,
secrets, settings, or anything in another repository, and could not make this workflow post
anything but a post file that is on `main`. Delete the token on the same GitHub page to end
it.

Store it on the server in a file only you can read. This asks for it without showing it:

```sh
bash -c 'mkdir -p ~/.config/jellyrock && umask 077 && read -rsp "Token: " t && printf %s "$t" > ~/.config/jellyrock/social-posts-token'
```

Then add this one line with `crontab -e`. It looks every hour whether it is 9 PM in New York,
so it stays right through daylight saving whatever the server's own time zone is:

```text
0 * * * * [ "$(TZ=America/New_York date +\%H)" = 21 ] && curl -fsS -m 30 -o /dev/null -X POST -H "Authorization: Bearer $(cat "$HOME/.config/jellyrock/social-posts-token")" -H "Accept: application/vnd.github+json" -d '{"ref":"main"}' https://api.github.com/repos/jellyrock/jellyrock.app/actions/workflows/social-posts.yml/dispatches
```

To move the time of day, change the `21` here and `post_time` in
[`social/accounts.yml`](social/accounts.yml) together.

#### The Matrix token

`scripts/social/matrix-token.ts` is a small sign-in helper that comes with this workflow. Run
it once, after the workflow is on `main`, from this repository's top folder on your own
computer, with the [GitHub CLI](https://cli.github.com) signed in:

```sh
node scripts/social/matrix-token.ts
```

It asks for the posting account's user name and password, signs in to the server named in
`social/accounts.yml`, and hands the token straight to `gh secret set`. The password and the
token are never shown, printed, or written to a file.

A token copied out of a Matrix app stops working within hours on
matrix.org, because the app keeps swapping it for a new one. The script signs in with the
password instead, without asking for a refresh token, which gives a session of its own whose
token has no expiry. It lasts until that session is signed out, so leave the session named
"JellyRock release posts (GitHub Actions)" in the account's device list alone. The posting
account must be in the room. If the Monday check ever fails for Matrix, run the script again.

Another job that uses the same Matrix account, for example one that reads the room from
another repository, gets a token of its own from a second run. Name the secret and the
repository to store it in:

```sh
node scripts/social/matrix-token.ts --secret <SECRET_NAME> --repo <owner/name>
```

Every run starts a new session and leaves the earlier ones working. The second session shows
in the device list as "JellyRock <SECRET_NAME> in <owner/name> (GitHub Actions)". Signing one
session out ends its token and no other.

### Adding short videos (future)

`screenshots.astro` currently globs `*.png`. For a mixed gallery:

1. Drop `.mp4` / `.webm` files alongside the PNGs.
2. Broaden the glob to `*.{png,mp4,webm}` and branch on extension to render
   `<video autoplay muted loop playsinline>` vs `<Image>`.
3. For YouTube embeds, add [`astro-embed`](https://github.com/delucis/astro-embed)
   (`npm install astro-embed`) and use `<YouTube id="..." />`.

Keep file sizes tight (prefer `.webm` @ 720p, <2 MB) since videos bypass Astro's
image pipeline.

## Modifications from AstroWind

We inherited AstroWind's structure; deltas worth knowing about:

- Removed the blog (posts, category/tag/RSS routes), `about`, `pricing`,
  `services`, the landing layout, the Decap CMS admin page and the widgets
  only they used — JellyRock doesn't sell anything or blog (yet). See
  [Restoring a template page](#restoring-a-template-page).
- Replaced Google Analytics + Splitbee integrations with a single self-hosted
  Umami snippet, and dropped the template's unused dependencies
  (`@astrolib/analytics`, Partytown, RSS, `astro-embed`, the
  `flat-color-icons` set).
- Dropped the two integrations that only supported Astro ≤5: `@astrolib/seo`
  ([`Metadata.astro`](src/components/common/Metadata.astro) writes the SEO tags
  itself) and `@astrojs/tailwind` (Tailwind 4 runs through its Vite plugin,
  `@tailwindcss/vite`, configured in CSS in
  [`src/assets/styles/tailwind.css`](src/assets/styles/tailwind.css)).
- Replaced bundled header/footer with shared components from
  [`jellyrock/shared-ui`](https://github.com/jellyrock/shared-ui) via
  [`src/layouts/PageLayout.astro`](src/layouts/PageLayout.astro).
- Feature cards come from the app's feature catalog (see [Feature cards](#feature-cards))
  instead of YAML frontmatter.

### Restoring a template page

The git tag `template-pages-archive` marks the last commit that still had the
AstroWind pages, with this site's styling tweaks. To start a new page from one,
restore it from the tag (the paths are listed in the commit after the tag):

```bash
git fetch origin tag template-pages-archive
git checkout template-pages-archive -- src/pages/about.astro
```

A restored page may need porting to the Astro version in use by then, and may
import widgets removed since (`widgets/Features.astro` and `ui/ItemGrid.astro`
went with the catalog-driven cards): restore those from the tag the same way. For a
fresh, maintained copy instead, start from upstream
[AstroWind](https://github.com/arthelokyo/astrowind).

## License

[MIT](LICENSE.md) — JellyRock-authored code plus retained AstroWind copyright
notice from the upstream template.
