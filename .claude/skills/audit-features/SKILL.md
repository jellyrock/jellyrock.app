---
name: audit-features
description: 'Audits what the marketing site claims about JellyRock against the upstream app, and opens a PR that advances the audit watermark (.audit/features-watermark.json). It checks what the app''s feature catalog cannot: the three hand-written project cards, the icons in src/data/feature-icons.json, and capabilities shipped with no feature page upstream. Use when the feature-drift watcher opens a "Feature audit needed" issue, when an upstream release ships, or on demand.'
model: opus
effort: high
user-invocable: true
allowed-tools: Read, Edit, Write, Grep, Glob, Bash(./scripts/feature-drift-detect.sh:*), Bash(./scripts/feature-icons-check.sh:*), Bash(npm test:*), Bash(npm run check:*), Bash(npm run fix:*), Bash(npm run build:*), Bash(gh api:*), Bash(gh release:*), Bash(gh pr:*), Bash(gh issue:*), Bash(git:*), Bash(jq:*), Bash(date:*)
---

# /audit-features: keep the site's own claims honest against the app

A run audits the site's own claims against the app's releases since the last audit and opens one PR that advances the watermark. The feature cards come from the app's feature catalog with no edit here; three things stay outside it and drift: the three hand-written project cards in `src/data/features.ts` (Blazing Fast & Silky Smooth, Self-Hosted Weblate, Free & Open Source), the icon per catalog slug, and capabilities the app ships with no feature page, which the site cannot show.

**Watch for:** a catalog feature's card is never added or reworded here: its wording is fixed on its feature page upstream, and a missing capability gets a page upstream. The watermark always advances, even on a no-op audit, or the watcher re-fires on the same releases forever.

## Get the delta

```bash
./scripts/feature-drift-detect.sh digest
```

It prints the audited watermark, the latest upstream release, any icons to fix, and the released changelog sections between them with dependency noise removed. Note both versions. If it says "In sync", report that and stop, unless the user asked for a re-check. When only icons need fixing, do [Check the icons](#check-the-icons), [Advance the watermark](#advance-the-watermark) and [Check and open the PR](#check-and-open-the-pr): the watermark rewrite is then a no-op, so the PR carries just the icons.

## Check the icons

```bash
./scripts/feature-icons-check.sh
```

It builds the site and prints each slug with no icon, and each icon whose slug the catalog dropped. Exit 2 means the build failed and nothing was checked: fix the build (usually the Node version) and run it again, never read that as a pass. For a missing icon, pick a `tabler:` name that fits the feature's pitch and check it exists before adding it to `src/data/feature-icons.json`, or the build breaks:

```bash
jq -e --arg k "{{icon-name}}" '.icons[$k]' node_modules/@iconify-json/tabler/icons.json >/dev/null && echo OK || echo MISSING
```

Remove an entry whose slug is gone.

## Read the delta for the project cards and missing pages

For each delta entry, ask two questions:

1. **Does it change a claim in a project card?** For example, a license change, the Weblate instance moving, or ads or tracking added. Verify against the source (the app's `LICENSE`, its README, `translate.jellyrock.app`), never memory or changelog prose, and edit the card in `PROJECT_CARDS` if the claim no longer holds. In a card, never type a count, version or spec (counts come from the catalog's `app` fields, which the site already reads), state a differentiator positively without naming the official Jellyfin client negatively, and follow the house voice (`.claude/rules/writing-style.md`), which no check reads in site copy: no em dashes, and no words that age ("new", "now", "recently").
2. **Is it a user-facing capability with no feature page?** List the catalog's slugs (`jq -r '.features[].slug' src/data/upstream/feature-catalog.json`) and the upstream pages (`docs/user/*.md`, `docs/user/features/*.md`). When a capability a prospective user would care about has neither a page nor a section of an existing page, propose a page in an issue on jellyrock/jellyrock: what it does, the PRs that shipped it, the server version it needs, and why it matters to a user. Most entries are fixes, refactors, CI or internal work: skip them.

## Advance the watermark

Write the latest tag from [Get the delta](#get-the-delta) and today's date (`date +%F`) to `.audit/features-watermark.json`, keeping its `note`. Do this even when nothing else changed.

## Check and open the PR

Run `npm run check`; on failure run `npm run fix` and check again. Then `npm run build && npm run build:visual && npm test` (needs Docker). The screenshot tests don't show the project cards, so no baseline should change; if one does, find out why before refreshing it. Then branch, commit, push and open the PR. Its body lists the changes, the upstream issues opened, the notable entries skipped, and `Closes #{{tracking-issue}}`. On a no-op audit the PR says "No changes needed for v{{watermark}}..v{{latest}}".

## What this skill does not do

- Change a feature card's wording or add a feature: edit or add the feature page in jellyrock/jellyrock.
- Change the homepage's pinned features: that is a product decision, made by editing `PINNED_SLUGS` in its own PR.
- Change a screenshot: screenshots come from upstream at build time.
