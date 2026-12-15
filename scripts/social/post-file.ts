// Reads and checks the files in social/ (README: Posts on Mastodon, Bluesky, and Matrix):
// social/accounts.yml and one social/posts/<name>.yml per News post. The unit tests run the same
// checks on every post file, so a post that is too long or has no link fails its pull request.
import fs from 'node:fs';
import path from 'node:path';
import { CORE_SCHEMA, load } from 'js-yaml';
import { ACCOUNTS_FILE, DEFAULT_LATE_WINDOW_HOURS, POSTS_DIR, POST_NAME, readPostAt } from './schedule.ts';

export const NETWORKS = ['mastodon', 'bluesky', 'matrix'] as const;
export type NetworkName = (typeof NETWORKS)[number];

export interface Accounts {
  site: string;
  timeZone: string;
  /** The time of day a post with a bare date goes out, as HH:MM in `timeZone`. */
  postTime: string;
  lateWindowHours: number;
  requiredTags: string[];
  mastodon: { server: string; maxCharacters: number };
  bluesky: { service: string; handle: string };
  matrix: { homeserver: string; room: string };
}

export interface PostImage {
  /** A screenshot's name in jellyrock/screenshots, English set, without `.webp`. */
  screenshot: string;
  alt: string;
}

export interface Post {
  name: string;
  /** The News page every text links to. Each account is searched for it before posting. */
  link: string;
  postAt: number;
  postAtText: string;
  images: PostImage[];
  texts: Partial<Record<NetworkName, string>>;
}

/** Bluesky's limits for one post, and for the pictures on it. */
export const BLUESKY_MAX_GRAPHEMES = 300;
export const BLUESKY_MAX_BYTES = 3000;
export const MAX_IMAGES = 4;
/** Mastodon's limit for a picture's description. */
export const MAX_ALT_CHARACTERS = 1500;
/** What Mastodon counts for a link, whatever its length. */
const MASTODON_LINK_LENGTH = 23;

const URL_PATTERN = /https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]]/g;

/** The links in a text, with where each starts and ends, counted in characters. */
export function findLinks(text: string): { url: string; start: number; end: number }[] {
  return [...text.matchAll(URL_PATTERN)].map((m) => ({ url: m[0], start: m.index, end: m.index + m[0].length }));
}

/** The hashtags in a text: `#` and the word after it, where the `#` starts the text or follows a space. */
export function findTags(text: string): { tag: string; start: number; end: number }[] {
  const tags: { tag: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(/(^|\s)(#[\p{L}\p{N}_]+)/gu)) {
    const start = m.index + m[1].length;
    // A tag of digits only is not a tag anywhere.
    if (!/^#\d+$/.test(m[2])) tags.push({ tag: m[2], start, end: start + m[2].length });
  }
  return tags;
}

/** A text's length as Mastodon counts it: every link is 23, and a mention is counted without its server. */
export function mastodonLength(text: string): number {
  const counted = text
    .normalize('NFC')
    .replace(URL_PATTERN, 'x'.repeat(MASTODON_LINK_LENGTH))
    .replace(/(^|[^\w/])@(\w+)@[\w.-]+\w/g, '$1@$2');
  return [...counted].length;
}

/** A text's length as Bluesky counts it: the characters a reader sees. */
export function blueskyLength(text: string): number {
  return [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseYaml = (text: string): unknown => load(text, { schema: CORE_SCHEMA });

export function parseAccounts(text: string): Accounts {
  const raw = parseYaml(text);
  if (!isRecord(raw)) throw new Error(`${ACCOUNTS_FILE}: expected settings, found none`);
  const string = (owner: Record<string, unknown>, key: string, where: string): string => {
    const value = owner[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${ACCOUNTS_FILE}: ${where}${key} is missing`);
    return value.trim();
  };
  const section = (key: string): Record<string, unknown> => {
    const value = raw[key];
    if (!isRecord(value)) throw new Error(`${ACCOUNTS_FILE}: ${key} is missing`);
    return value;
  };
  const url = (value: string, where: string): string => {
    if (!/^https:\/\/[^/\s]+$/.test(value))
      throw new Error(`${ACCOUNTS_FILE}: ${where} must be https://host, with no path`);
    return value;
  };
  const tags = raw.required_tags ?? [];
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string' || !/^#[\p{L}\p{N}_]+$/u.test(tag)))
    throw new Error(`${ACCOUNTS_FILE}: required_tags must be a list of tags, each starting with #`);
  const mastodon = section('mastodon');
  const bluesky = section('bluesky');
  const matrix = section('matrix');
  const maxCharacters = mastodon.max_characters ?? 500;
  if (typeof maxCharacters !== 'number' || !Number.isInteger(maxCharacters) || maxCharacters < 1)
    throw new Error(`${ACCOUNTS_FILE}: mastodon.max_characters must be a whole number`);
  const lateWindowHours = raw.late_window_hours ?? DEFAULT_LATE_WINDOW_HOURS;
  if (typeof lateWindowHours !== 'number' || !Number.isInteger(lateWindowHours) || lateWindowHours < 0)
    throw new Error(`${ACCOUNTS_FILE}: late_window_hours must be a whole number`);
  const timeZone = string(raw, 'time_zone', '');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new Error(`${ACCOUNTS_FILE}: time_zone "${timeZone}" is not a time zone name`);
  }
  const postTime = string(raw, 'post_time', '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(postTime))
    throw new Error(`${ACCOUNTS_FILE}: post_time must be a time of day in quotes, as in '21:00'`);
  return {
    site: url(string(raw, 'site', ''), 'site'),
    timeZone,
    postTime,
    lateWindowHours,
    requiredTags: tags as string[],
    mastodon: { server: url(string(mastodon, 'server', 'mastodon.'), 'mastodon.server'), maxCharacters },
    bluesky: {
      service: url(string(bluesky, 'service', 'bluesky.'), 'bluesky.service'),
      handle: string(bluesky, 'handle', 'bluesky.').replace(/^@/, '').toLowerCase(),
    },
    matrix: {
      homeserver: url(string(matrix, 'homeserver', 'matrix.'), 'matrix.homeserver'),
      room: string(matrix, 'room', 'matrix.'),
    },
  };
}

export const loadAccounts = (file = ACCOUNTS_FILE): Accounts => parseAccounts(fs.readFileSync(file, 'utf8'));

/** A News post's link as the posts write it, with no trailing slash. The server redirects it to
 * the page at `newsPage()`. */
export const newsLink = (accounts: Accounts, name: string) => `${accounts.site}/news/${name}`;

/** The address the server answers with the News page itself: the link with its trailing slash. */
export const newsPage = (link: string) => `${link}/`;

/** Does the text carry `link` as a whole link? A trailing slash counts too, as in a post made by
 * hand or before the posts dropped it, but a longer address does not: v3.6.10 is not v3.6.1. */
export const carriesLink = (text: string, link: string) =>
  findLinks(text).some(({ url }) => url === link || url === newsPage(link));

const POST_KEYS = new Set(['post_at', 'images', ...NETWORKS]);

/**
 * A post named for a release is a bugfix release when only its third number changes (v3.6.1),
 * and a feature release otherwise (v3.7.0). Any other post is neither, and keeps the plain limit.
 */
export function releaseKind(name: string): 'bugfix' | 'feature' | undefined {
  const match = /^v\d+\.\d+\.(\d+)$/.exec(name);
  if (!match) return undefined;
  return Number(match[1]) > 0 ? 'bugfix' : 'feature';
}

export interface ParsedPost {
  /** Present when the file could be read far enough to act on. Never post from a file with errors. */
  post?: Post;
  errors: string[];
}

/**
 * Reads one post file and checks it.
 *
 * `newsNames` is the News posts the site has (file names without `.md`): a post must go with one.
 * Leave it out to skip that check.
 */
export function parsePost(name: string, fileText: string, accounts: Accounts, newsNames?: Set<string>): ParsedPost {
  const errors: string[] = [];
  if (!POST_NAME.test(name)) errors.push('name the file like its News post, as in v3.6.0.yml');
  if (newsNames && !newsNames.has(name))
    errors.push(`there is no News post src/content/news/${name}.md for this file to go with`);

  let raw: unknown;
  try {
    raw = parseYaml(fileText);
  } catch (error) {
    return { errors: [...errors, `not readable as YAML: ${(error as Error).message.split('\n')[0]}`] };
  }
  if (!isRecord(raw)) return { errors: [...errors, 'expected post_at and at least one text'] };

  for (const key of Object.keys(raw))
    if (!POST_KEYS.has(key)) errors.push(`"${key}" is not a field. The fields are: ${[...POST_KEYS].join(', ')}`);

  const postAt = readPostAt(fileText, accounts);
  if (!postAt)
    errors.push(
      `post_at must be on its own line, as a date (post_at: 2026-12-14, which means ${accounts.postTime} that day in ${accounts.timeZone}) or a date and time with its offset (post_at: 2026-12-14T21:00:00-05:00)`
    );
  else if (raw.post_at !== postAt.text) errors.push('post_at appears more than once, or not at the top level');

  const link = newsLink(accounts, name);
  const texts: Post['texts'] = {};
  for (const network of NETWORKS) {
    const value = raw[network];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${network}: the text is empty`);
      continue;
    }
    const text = value.trim();
    texts[network] = text;
    const links = findLinks(text).map((found) => found.url);
    if (links.includes(newsPage(link)))
      errors.push(`${network}: write the link without its trailing slash, as ${link}`);
    else if (!links.includes(link)) errors.push(`${network}: the text must contain the link ${link}`);
  }
  if (Object.keys(texts).length === 0 && !NETWORKS.some((network) => raw[network] !== undefined))
    errors.push(`there is no text. Add at least one of: ${NETWORKS.join(', ')}`);

  if (texts.mastodon !== undefined) {
    const length = mastodonLength(texts.mastodon);
    if (length > accounts.mastodon.maxCharacters)
      errors.push(
        `mastodon: ${length} characters as Mastodon counts them, over the ${accounts.mastodon.maxCharacters} limit`
      );
  }
  if (texts.bluesky !== undefined) {
    const length = blueskyLength(texts.bluesky);
    if (length > BLUESKY_MAX_GRAPHEMES)
      errors.push(`bluesky: ${length} characters, over the ${BLUESKY_MAX_GRAPHEMES} limit`);
    if (Buffer.byteLength(texts.bluesky) > BLUESKY_MAX_BYTES)
      errors.push(`bluesky: over the ${BLUESKY_MAX_BYTES} byte limit`);
  }
  for (const network of ['mastodon', 'bluesky'] as const) {
    const text = texts[network];
    if (text === undefined) continue;
    const present = new Set(findTags(text).map((found) => found.tag.toLowerCase()));
    const missing = accounts.requiredTags.filter((tag) => !present.has(tag.toLowerCase()));
    if (missing.length) errors.push(`${network}: the text must carry ${missing.join(', ')}`);
  }

  const images: PostImage[] = [];
  const rawImages = raw.images ?? [];
  if (!Array.isArray(rawImages)) errors.push('images must be a list');
  else {
    if (rawImages.length > MAX_IMAGES)
      errors.push(`images: ${rawImages.length} pictures, over the limit of ${MAX_IMAGES}`);
    rawImages.forEach((image, index) => {
      const where = `images[${index + 1}]`;
      if (!isRecord(image)) return errors.push(`${where}: expected screenshot and alt`);
      for (const key of Object.keys(image))
        if (key !== 'screenshot' && key !== 'alt') errors.push(`${where}: "${key}" is not a field`);
      const { screenshot, alt } = image;
      if (typeof screenshot !== 'string' || !/^[A-Za-z0-9]+$/.test(screenshot))
        return errors.push(`${where}: screenshot must be a screenshot's name without .webp, as in moviesLibraryGrid`);
      if (typeof alt !== 'string' || !alt.trim())
        return errors.push(`${where}: alt is missing. Every picture needs one`);
      if ([...alt.trim()].length > MAX_ALT_CHARACTERS)
        return errors.push(`${where}: alt is over ${MAX_ALT_CHARACTERS} characters`);
      images.push({ screenshot, alt: alt.trim() });
    });
    if (rawImages.length && texts.mastodon === undefined && texts.bluesky === undefined)
      errors.push('images: only Mastodon and Bluesky posts take pictures, and this file has neither');
    const release = releaseKind(name);
    if (release === 'bugfix' && rawImages.length)
      errors.push('images: a bugfix release posts no pictures, only its link card. Remove images');
    if (release === 'feature' && rawImages.length > 1)
      errors.push(`images: a feature release posts one picture, the News post's lead picture, not ${rawImages.length}`);
  }

  if (!postAt) return { errors };
  return { post: { name, link, postAt: postAt.time, postAtText: postAt.text, images, texts }, errors };
}

/** Every post file, by name. */
export function readPostFiles(dir = POSTS_DIR): { name: string; text: string }[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.yml'))
    .sort()
    .map((file) => ({ name: file.replace(/\.yml$/, ''), text: fs.readFileSync(path.join(dir, file), 'utf8') }));
}

/** The names of the site's News posts. */
export function readNewsNames(dir = 'src/content/news'): Set<string> {
  if (!fs.existsSync(dir)) return new Set();
  return new Set(
    fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.md'))
      .map((file) => file.replace(/\.md$/, ''))
  );
}

/** A time as the run summaries show it, in the configured time zone. */
export function formatTime(time: number, accounts: Accounts): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: accounts.timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(time);
}
