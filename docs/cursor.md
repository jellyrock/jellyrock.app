# Cursor

Live state that survives between Claude Code sessions: in-flight non-project work, open followups, background jobs currently running, and the recurring-attention cadences. This is the "where am I, what's queued, what's due?" surface `/catchup` reads first.

Tracked projects are kept outside this repo, on the maintainer's machine (`/start-project` finds where); they have their own PLANs, statuses, and lifecycle skills (`/start-project` / `/resume-project` / `/end-session`). This cursor doc is for everything else: ad-hoc work between projects, followups captured via `/log followup` for next session, and the cadences that aren't crontabbed but still need human attention.

**Last updated**: 2026-12-02

## In-flight non-project work

Nothing currently in flight outside the tracked projects.

## Open followups

> Captured via `/log followup`, closed via `/done`, both through `.claude/skills/log/journal.sh`. Group by category (one `### Category` heading per area). Each followup is a `####` heading ending in its `[fid: …]` and `[captured …]` markers, with its body below it; refer to one by its fid, never by its position. Keep each a self-contained "what + why + where" so a future session can act on it cold.

None open.

### Dependencies

#### Remove Renovate's npm allow-remote workaround once npm fixes lock writes for bundled packages `[fid: renovate-npm-allow-remote-workaround]` `[captured 2026-11-10]` `[waits-on: after:2026-12-10]`

`renovate.json`'s `npm` block sets `npmrc: allow-remote=all` (commit 3688674). npm 12 refuses its own fetch of a package that declares `bundleDependencies` when it writes a lock file (npm/cli#9800), which broke every tailwindcss lock update (#178). The setting is a recorded workaround, tracked for removal: it relaxes npm 12's remote-fetch guard for Renovate's runs.

Not now: it waits on npm/cli#9819, or another fix for #9800, shipping in an npm release that `packageManager` pins. Check the npm changelog for it on the re-check date.

Fix: delete the `npm` block from `renovate.json`, then confirm the next tailwind bump's lock update passes without it (no "Artifact update problem" comment, CI green).

### Tests

#### The /screenshots/ visual test's image masks cover the page footer `[fid: visual-test-masks-cover-footer]` `[captured 2026-12-02]` `[touches: tests/e2e/visual.spec.ts, tests/e2e/__screenshots__/desktop/screenshots.png, tests/e2e/__screenshots__/phone/screenshots.png]`

On the /screenshots/ page, the visual test pins the gallery to a fixed height so the baseline does not grow with the number of screens upstream lists. `[data-gallery]` in `tests/e2e/visual.spec.ts` is clamped to 30rem with overflow hidden. Playwright paints its image masks over the whole image box and ignores that clipping, so the pink mask boxes spill over the page footer in `tests/e2e/__screenshots__/desktop/screenshots.png` and `phone/screenshots.png`. The baselines from before the jellyrock/screenshots change show the same overflow.

Why it matters: the footer on that page is hidden under the masks, so a footer regression there would not show in the comparison. Other pages still compare the footer.

Not now: the fix needs a choice of approach, for example masking only the images inside the visible area, hiding the images past the first row in the test, or clipping with a CSS rule that masks respect. It also needs a baseline refresh in the CI image, reviewed on its own.

Closes when: the screenshots baselines show the footer uncovered and the gallery still pinned.

## Batch jobs

Nothing currently running. (Long-running ingest, restores, migrations, or builds land here while in flight so `/catchup` can surface them.)

## Recurring cadences

None. Deploys, the Feature drift watch and Renovate run on their own schedules. The feature audit starts from the watcher's "Feature audit needed" issue, which `/catchup` shows.
