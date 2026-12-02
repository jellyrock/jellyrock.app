// Unit tests for the screenshot gallery builder: `npm run test:unit` (Node's own test runner, which
// runs TypeScript as is). Strings stand in for images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGallery, flattenGallery } from '../../src/utils/screenshot-gallery.ts';
import type { ScreenshotManifest } from '../../src/utils/screenshot-gallery.ts';

const manifest = (): ScreenshotManifest => ({
  groups: [
    {
      id: 'browse',
      title: 'Browse',
      screens: [
        { name: 'home', caption: 'Home screen' },
        { name: 'movies', caption: 'Movies library' },
      ],
    },
    { id: 'play', title: 'Playback', screens: [{ name: 'osd', caption: 'On-screen display' }] },
  ],
});

const images = () =>
  new Map([
    ['home', 'home.webp'],
    ['movies', 'movies.webp'],
    ['osd', 'osd.webp'],
  ]);

test('returns groups and screens in manifest order, with captions', () => {
  const groups = buildGallery(manifest(), images());
  assert.deepEqual(
    groups.map((g) => [g.id, g.title]),
    [
      ['browse', 'Browse'],
      ['play', 'Playback'],
    ]
  );
  assert.deepEqual(groups[0].screens, [
    { name: 'home', caption: 'Home screen', src: 'home.webp' },
    { name: 'movies', caption: 'Movies library', src: 'movies.webp' },
  ]);
});

test('flattenGallery keeps group order', () => {
  const flat = flattenGallery(buildGallery(manifest(), images()));
  assert.deepEqual(
    flat.map((s) => s.name),
    ['home', 'movies', 'osd']
  );
});

test('throws when the manifest is missing', () => {
  assert.throws(() => buildGallery(undefined, images()), /Screenshots \(jellyrock\/screenshots\):.*missing/);
});

test('throws when groups is missing or empty', () => {
  assert.throws(() => buildGallery({}, images()), /no groups/);
  assert.throws(() => buildGallery({ groups: [] }, images()), /no groups/);
});

test('throws when a group has no screens', () => {
  const m = manifest();
  m.groups![1].screens = [];
  assert.throws(() => buildGallery(m, images()), /group "play" has no screens/);
});

test('throws when a grouped screen has no image', () => {
  const imgs = images();
  imgs.delete('movies');
  assert.throws(() => buildGallery(manifest(), imgs), /screen "movies" in group "browse" has no image/);
});

test('throws when a screen is in two groups', () => {
  const m = manifest();
  m.groups![1].screens.push({ name: 'home', caption: 'Home again' });
  assert.throws(() => buildGallery(m, images()), /screen "home" is in two groups/);
});

test('throws when a caption is empty', () => {
  const m = manifest();
  m.groups![0].screens[1].caption = '';
  assert.throws(() => buildGallery(m, images()), /screen "movies" in group "browse" has an empty caption/);
});

test('throws when an image is in no group, naming each', () => {
  const imgs = images();
  imgs.set('zeta', 'z.webp');
  imgs.set('alpha', 'a.webp');
  assert.throws(() => buildGallery(manifest(), imgs), /images in no group: alpha, zeta/);
});
