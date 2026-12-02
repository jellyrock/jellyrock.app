import type { ImageMetadata } from 'astro';
import { buildGallery, flattenGallery } from './screenshot-gallery';
import type { Screenshot as GalleryScreenshot, ScreenshotManifest } from './screenshot-gallery';

export type Screenshot = GalleryScreenshot<ImageMetadata>;

/**
 * Locale rendered on the site. jellyrock/screenshots holds screenshots per locale
 * (`<locale>/<screen>.webp` for en_US, fr, de, pt, es). Only the
 * gallery locale `en_US` holds the full `screens` set; every other locale holds
 * only the curated `storeScreens` subset — so a future per-language picker must
 * render all `screens` for en_US but only `storeScreens` for fr/de/pt/es, or it
 * will 404. The picker is deferred — see
 * https://github.com/jellyrock/jellyrock.app/issues/41. When it lands, the glob
 * below has to stay a static literal (Vite requirement), so adding locales means
 * one eager-glob per locale keyed by this constant, not a rewrite.
 */
export const LOCALE = 'en_US';

// `import.meta.glob` needs a static string literal, so both the locale and the
// extension are hardcoded here — the manifest's `format` field can't drive the
// pattern. The filename→id strip below stays extension-agnostic so only this one
// literal needs touching if the format ever changes again.
const screenshotGlobs = import.meta.glob<{ default: ImageMetadata }>(
  '../assets/images/jellyrock/screenshots/en_US/*.webp',
  { eager: true }
);

// Single-file glob (not a static import): a missing manifest reaches buildGallery(), which fails
// the build with a clear message.
const manifestGlobs = import.meta.glob<{ default: ScreenshotManifest }>(
  '../assets/images/jellyrock/screenshots/screenshots.json',
  { eager: true }
);

const byName = new Map<string, ImageMetadata>();
for (const [filepath, mod] of Object.entries(screenshotGlobs)) {
  const name =
    filepath
      .split('/')
      .pop()
      ?.replace(/\.(png|webp)$/, '') ?? '';
  if (name) byName.set(name, mod.default);
}

/** The manifest's groups in order, each with its screens and captions. */
export const screenshotGroups = buildGallery(Object.values(manifestGlobs)[0]?.default, byName);

/** Every English screenshot, in group order. */
export const screenshots: Screenshot[] = flattenGallery(screenshotGroups);

/**
 * Curated homepage teaser. The full gallery lives on `/screenshots`; the homepage
 * shows a small set chosen to span content types the Roku store listing can't
 * (TV, music, search), so it promises breadth rather than echoing the store
 * screens. `home` is intentionally absent — it's the hero image. Order is honored.
 */
const HOMEPAGE_TEASER_SCREENS = [
  'libraryGrid',
  'movieDetails',
  'seriesDetails',
  'musicArtistDetails',
  'search',
  'trickplay',
];

function buildHomepageScreenshots(): Screenshot[] {
  const byName = new Map(screenshots.map((s) => [s.name, s]));
  const curated = HOMEPAGE_TEASER_SCREENS.map((name) => byName.get(name)).filter(
    (s): s is Screenshot => s !== undefined
  );

  // If upstream renames/drops enough curated screens that the teaser thins out,
  // fall back to the first gallery screens (minus the `home` hero) so the
  // homepage never renders an empty or near-empty gallery.
  if (curated.length < 4) {
    return screenshots.filter((s) => s.name !== 'home').slice(0, HOMEPAGE_TEASER_SCREENS.length);
  }
  return curated;
}

/** Curated subset rendered in the homepage "See JellyRock in action" gallery. */
export const homepageScreenshots: Screenshot[] = buildHomepageScreenshots();
