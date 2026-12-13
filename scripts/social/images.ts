// Gets a post's pictures ready to upload: each screenshot from jellyrock/screenshots, as a JPEG
// small enough for Bluesky, with its size for the post's layout.
import sharp from 'sharp';
import type { PostImage } from './post-file.ts';
import type { Fetch, PreparedImage } from './networks.ts';

/** The English set of jellyrock/screenshots, as GitHub serves its files. */
const SCREENSHOTS_URL = 'https://raw.githubusercontent.com/jellyrock/screenshots/main/en_US';

/** Bluesky takes no picture over 1,000,000 bytes. */
export const MAX_IMAGE_BYTES = 1_000_000;

/** Re-encodes a picture as JPEG, stepping the quality down until it fits. Re-encoding also drops
 * any metadata the file carried. */
export async function toJpeg(source: Uint8Array, maxBytes = MAX_IMAGE_BYTES) {
  for (const quality of [88, 80, 70, 60, 50]) {
    const { data, info } = await sharp(source).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    if (data.byteLength <= maxBytes) return { bytes: new Uint8Array(data), width: info.width, height: info.height };
  }
  throw new Error(`the picture is over ${maxBytes} bytes even at low quality`);
}

export async function prepareImages(images: PostImage[], fetchImpl: Fetch = fetch): Promise<PreparedImage[]> {
  const prepared: PreparedImage[] = [];
  for (const image of images) {
    const url = `${SCREENSHOTS_URL}/${image.screenshot}.webp`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok)
      throw new Error(
        `screenshot "${image.screenshot}" could not be fetched (HTTP ${response.status}). Is it still in jellyrock/screenshots under that name?`
      );
    const jpeg = await toJpeg(new Uint8Array(await response.arrayBuffer()));
    prepared.push({ ...jpeg, mimeType: 'image/jpeg', fileName: `${image.screenshot}.jpg`, alt: image.alt });
  }
  return prepared;
}
