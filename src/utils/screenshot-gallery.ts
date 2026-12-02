// Pure gallery builder: no Vite or Astro imports, so the unit tests run it under Node.

export interface ScreenshotManifest {
  galleryLocale?: string;
  screens?: string[];
  groups?: { id: string; title: string; screens: { name: string; caption: string }[] }[];
}

export interface Screenshot<T> {
  name: string;
  caption: string;
  src: T;
}

export interface ScreenshotGroup<T> {
  id: string;
  title: string;
  screens: Screenshot<T>[];
}

const PREFIX = 'Screenshots (jellyrock/screenshots):';

/**
 * Join the manifest's groups to the images by screen name. The manifest promises every listed
 * screen has an image and every image is listed, so a mismatch fails the build rather than
 * deploying a broken gallery; the deploy keeps the last good site.
 */
export function buildGallery<T>(
  manifest: ScreenshotManifest | undefined,
  images: Map<string, T>
): ScreenshotGroup<T>[] {
  if (!manifest) throw new Error(`${PREFIX} screenshots.json is missing.`);
  const groups = manifest.groups;
  if (!groups || groups.length === 0) throw new Error(`${PREFIX} screenshots.json has no groups.`);

  const placed = new Map<string, string>();
  const result = groups.map((group) => {
    if (!group.screens || group.screens.length === 0) {
      throw new Error(`${PREFIX} group "${group.id}" has no screens.`);
    }
    const screens = group.screens.map(({ name, caption }) => {
      const src = images.get(name);
      if (src === undefined) {
        throw new Error(`${PREFIX} screen "${name}" in group "${group.id}" has no image.`);
      }
      const earlier = placed.get(name);
      if (earlier !== undefined) {
        throw new Error(`${PREFIX} screen "${name}" is in two groups ("${earlier}" and "${group.id}").`);
      }
      placed.set(name, group.id);
      if (!caption || caption.trim() === '') {
        throw new Error(`${PREFIX} screen "${name}" in group "${group.id}" has an empty caption.`);
      }
      return { name, caption, src };
    });
    return { id: group.id, title: group.title, screens };
  });

  const ungrouped = [...images.keys()].filter((name) => !placed.has(name)).sort();
  if (ungrouped.length > 0) {
    throw new Error(`${PREFIX} images in no group: ${ungrouped.join(', ')}.`);
  }
  return result;
}

/** Every screen, in group order. */
export function flattenGallery<T>(groups: ScreenshotGroup<T>[]): Screenshot<T>[] {
  return groups.flatMap((group) => group.screens);
}
