// Screenshot comparison of the main pages at desktop and phone size, so a dependency bump that
// changes how the site looks (Tailwind, Astro, fonts, the shared-ui header) turns CI red.
//
// - Images are masked: the app screenshots are pulled from jellyrock/screenshots at build time and
//   change there without a PR here. site.spec.ts already checks every image renders.
// - The mask hides pixels but keeps each tile's box, so the /screenshots/ page grows with the number
//   of screens and groups upstream lists. That page gets its gallery pinned to a fixed height in the test only.
// - The pages are built from the committed test catalogs, the app's at the date stored in it
//   (dist-visual/, scripts/build-visual.sh), so feature cards, "New" labels, the homepage's
//   newest-feature line and /companion-plugin/ all show and are compared, and live catalog content
//   never moves a baseline.
// - Reduced motion is emulated so the scroll-reveal fade can't leave a section mid-animation.
//
// Baselines live in tests/e2e/__screenshots__ and only match inside the Playwright image CI uses.
// After a deliberate design change, refresh them: `npm run test:visual:update` (README).
import { test, expect } from '@playwright/test';
import { scrollThrough } from '../../src/shared-ui/testing/checks';

const pages = [
  { name: 'home', path: '/' },
  { name: 'features', path: '/features/' },
  { name: 'feature-trickplay', path: '/features/trickplay/' },
  { name: 'faq', path: '/faq/' },
  { name: 'news-post', path: '/news/v3.6.1/' },
  { name: 'companion-plugin', path: '/companion-plugin/' },
  { name: 'screenshots', path: '/screenshots/' },
  { name: 'install', path: '/install/' },
  { name: 'contact', path: '/contact/' },
  { name: 'donate', path: '/donate/' },
  { name: 'privacy', path: '/privacy/' },
  { name: 'not-found', path: '/404.html' },
];

test.use({ reducedMotion: 'reduce' });

for (const { name, path } of pages) {
  test(`${name} looks the same @visual`, async ({ page }) => {
    await page.goto(path);
    if (name === 'screenshots') {
      // The gallery is the element that holds every section. One section's first row is enough to cover the layout.
      await page.addStyleTag({
        content: '[data-gallery] { height: 30rem !important; min-height: 0 !important; overflow: hidden !important; }',
      });
    }
    await scrollThrough(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`${name}.png`, {
      fullPage: true,
      mask: [page.locator('img')],
    });
  });
}
