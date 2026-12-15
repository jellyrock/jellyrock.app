// Unit tests for the social posts (scripts/social/, README: Posts on Mastodon, Bluesky, and
// Matrix): `npm run test:unit`. Every request goes to a stand-in for `fetch`, so nothing here
// reaches a real server or account. The last tests check the repo's own files in social/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { anyDue } from '../../scripts/social/due.ts';
import { toJpeg } from '../../scripts/social/images.ts';
import { judgeLogin, loginBody, readMatrixSettings, readTarget } from '../../scripts/social/matrix-token.ts';
import { Bluesky, Mastodon, Matrix, blueskyFacets, networksFromEnv } from '../../scripts/social/networks.ts';
import type { Fetch, Network, PreparedImage } from '../../scripts/social/networks.ts';
import {
  blueskyLength,
  carriesLink,
  loadAccounts,
  mastodonLength,
  parseAccounts,
  parsePost,
  readNewsNames,
  readPostFiles,
  releaseKind,
} from '../../scripts/social/post-file.ts';
import type { Accounts, Post } from '../../scripts/social/post-file.ts';
import { hasFailure, publish, summarize } from '../../scripts/social/run.ts';
import {
  LEAD_MS,
  NEWS_PAGE_GRACE_MS,
  parseState,
  postState,
  readLateWindowHours,
  readPostAt,
  readPostDefaults,
  stateKey,
  zonedTime,
} from '../../scripts/social/schedule.ts';

const ACCOUNTS_TEXT = `
site: https://example.test
post_time: '21:00'
time_zone: America/New_York
late_window_hours: 24
required_tags: ['#JellyRock', '#Jellyfin', '#Roku']
mastodon:
  server: https://mastodon.test
  max_characters: 500
bluesky:
  service: https://pds.test
  handle: jellyrock.test
matrix:
  homeserver: https://matrix.test
  room: '#room:matrix.test'
`;
const accounts: Accounts = parseAccounts(ACCOUNTS_TEXT);
const LINK = 'https://example.test/news/v9.10.0';
const HOUR = 60 * 60 * 1000;

const POST_TEXT = `
post_at: 2026-12-14T21:00:00-05:00
images:
  - screenshot: moviesLibraryGrid
    alt: A grid of movie posters.
mastodon: |
  JellyRock v9.10.0 is out.

  ${LINK}

  #JellyRock #Jellyfin #Roku
bluesky: |
  JellyRock v9.10.0 is out. ${LINK} #JellyRock #Jellyfin #Roku
matrix: |
  JellyRock v9.10.0 is out. What's new: ${LINK}
`;

const goodPost = (): Post => {
  const { post, errors } = parsePost('v9.10.0', POST_TEXT, accounts, new Set(['v9.10.0']));
  assert.deepEqual(errors, []);
  return post!;
};

// ------------------------------------------------------------- schedule.ts

test('post_at is read only with an explicit offset', () => {
  assert.equal(readPostAt('post_at: 2026-12-14T21:00:00-05:00\n')?.time, Date.parse('2026-12-15T02:00:00Z'));
  assert.equal(readPostAt("post_at: '2026-12-14T21:00-05:00' # 9 PM\n")?.time, Date.parse('2026-12-15T02:00:00Z'));
  assert.equal(readPostAt('post_at: 2026-12-15T02:00:00Z\n')?.text, '2026-12-15T02:00:00Z');
  assert.equal(readPostAt('post_at: 2026-12-14T21:00:00\n'), undefined);
  assert.equal(readPostAt('post_at: 2026-12-14 21:00\n'), undefined);
  assert.equal(readPostAt('post_at: tomorrow\n'), undefined);
  assert.equal(readPostAt('  post_at: 2026-12-14T21:00:00-05:00\n'), undefined);
  assert.equal(readPostAt('mastodon: hello\n'), undefined);
});

test('a bare date means the set time of day in the set time zone, in winter and in summer', () => {
  const defaults = readPostDefaults(ACCOUNTS_TEXT);
  assert.deepEqual(defaults, { postTime: '21:00', timeZone: 'America/New_York' });
  assert.equal(readPostAt('post_at: 2026-12-14\n', defaults)?.time, Date.parse('2026-12-14T21:00:00-05:00'));
  assert.equal(
    readPostAt('post_at: 2027-07-01 # a release\n', defaults)?.time,
    Date.parse('2027-07-01T21:00:00-04:00')
  );
  assert.equal(readPostAt('post_at: 2026-12-14\n', defaults)?.text, '2026-12-14');
  // The days the clocks change in New York.
  assert.equal(zonedTime('2027-03-14', '21:00', 'America/New_York'), Date.parse('2027-03-14T21:00:00-04:00'));
  assert.equal(zonedTime('2027-11-07', '21:00', 'America/New_York'), Date.parse('2027-11-07T21:00:00-05:00'));
  assert.equal(zonedTime('2026-12-14', '09:30', 'UTC'), Date.parse('2026-12-14T09:30:00Z'));
  // Not a real day, time, or zone, or no time of day to go by: unreadable, never a guess.
  assert.equal(readPostAt('post_at: 2027-02-31\n', defaults), undefined);
  assert.equal(zonedTime('2026-12-14', '25:00', 'America/New_York'), undefined);
  assert.equal(zonedTime('2026-12-14', '21:00', 'Mars/Olympus'), undefined);
  assert.equal(readPostAt('post_at: 2026-12-14\n'), undefined);
  assert.equal(readPostAt('post_at: 2026-12-14\n', readPostDefaults('site: x\n')), undefined);
});

test('a post file with a bare date passes its checks', () => {
  const text = POST_TEXT.replace('2026-12-14T21:00:00-05:00', '2026-12-14');
  const { post, errors } = parsePost('v9.10.0', text, accounts, new Set(['v9.10.0']));
  assert.deepEqual(errors, []);
  assert.equal(post!.postAt, Date.parse('2026-12-15T02:00:00Z'));
  assert.equal(post!.postAtText, '2026-12-14');
});

test('a post is due from the lead before its time until the late window ends', () => {
  const at = Date.parse('2026-12-15T02:00:00Z');
  assert.equal(postState(at, at - LEAD_MS - 1, 24 * HOUR), 'upcoming');
  assert.equal(postState(at, at - LEAD_MS, 24 * HOUR), 'due');
  assert.equal(postState(at, at, 24 * HOUR), 'due');
  assert.equal(postState(at, at + 24 * HOUR, 24 * HOUR), 'due');
  assert.equal(postState(at, at + 24 * HOUR + 1, 24 * HOUR), 'expired');
});

test('the late window is read from the accounts file, with a default', () => {
  assert.equal(readLateWindowHours(ACCOUNTS_TEXT), 24);
  assert.equal(readLateWindowHours('late_window_hours: 6 # short\n'), 6);
  assert.equal(readLateWindowHours('site: x\n'), 72);
});

test('state that is missing or damaged reads as empty', () => {
  assert.deepEqual(parseState(undefined), { settled: [], tries: {} });
  assert.deepEqual(parseState('not json'), { settled: [], tries: {} });
  assert.deepEqual(parseState('{"settled":["a 1"],"tries":{"b 2":3}}'), { settled: ['a 1'], tries: { 'b 2': 3 } });
});

test('the first step finds due posts and skips settled ones', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-due-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const posts = path.join(dir, 'posts');
  const state = path.join(dir, 'state.json');
  fs.mkdirSync(posts);
  const at = Date.parse('2026-12-15T02:00:00Z');
  assert.deepEqual(anyDue(path.join(dir, 'missing'), state, at, 24 * HOUR), []);

  fs.writeFileSync(path.join(posts, 'v1.0.0.yml'), 'post_at: 2026-12-14T21:00:00-05:00\n');
  fs.writeFileSync(path.join(posts, 'later.yml'), 'post_at: 2026-12-20T21:00:00-05:00\n');
  fs.writeFileSync(path.join(posts, 'old.yml'), 'post_at: 2026-12-01T21:00:00-05:00\n');
  fs.writeFileSync(path.join(posts, 'notes.txt'), 'not a post');
  assert.deepEqual(anyDue(posts, state, at - LEAD_MS - 60_000, 24 * HOUR), []);
  assert.deepEqual(anyDue(posts, state, at - LEAD_MS + 60_000, 24 * HOUR), ['v1.0.0']);
  assert.deepEqual(anyDue(posts, state, at + 23 * HOUR, 24 * HOUR), ['v1.0.0']);
  assert.deepEqual(anyDue(posts, state, at + 25 * HOUR, 24 * HOUR), []);

  // Settled under this time: left alone. With a changed time it is looked at again.
  fs.writeFileSync(state, JSON.stringify({ settled: [stateKey('v1.0.0', '2026-12-14T21:00:00-05:00')], tries: {} }));
  assert.deepEqual(anyDue(posts, state, at, 24 * HOUR), []);
  fs.writeFileSync(path.join(posts, 'v1.0.0.yml'), 'post_at: 2026-12-14T21:05:00-05:00\n');
  assert.deepEqual(anyDue(posts, state, at, 24 * HOUR), ['v1.0.0']);

  // A bare date is read with the accounts file's time of day.
  fs.writeFileSync(path.join(posts, 'dated.yml'), 'post_at: 2026-12-14\n');
  const defaults = readPostDefaults(ACCOUNTS_TEXT);
  assert.deepEqual(anyDue(posts, state, at - HOUR, 24 * HOUR, defaults), []);
  assert.deepEqual(anyDue(posts, state, at + 60_000, 24 * HOUR, defaults), ['dated', 'v1.0.0']);
  fs.rmSync(path.join(posts, 'dated.yml'));

  // A file whose time can't be read is passed on, so the full run says what is wrong with it.
  fs.writeFileSync(path.join(posts, 'broken.yml'), 'post_at: soon\n');
  assert.deepEqual(anyDue(posts, state, at + 25 * HOUR, 24 * HOUR), ['broken']);
});

// ------------------------------------------------------------ post-file.ts

test('Mastodon counts every link as 23 characters', () => {
  assert.equal(mastodonLength('abc'), 3);
  assert.equal(mastodonLength('See https://jellyrock.app/news/v3.6.0/ now'), 4 + 23 + 4);
  assert.equal(mastodonLength('Read https://example.test/a.'), 5 + 23 + 1);
  assert.equal(mastodonLength('hi @someone@example.social'), 'hi @someone'.length);
});

test('Bluesky counts the characters a reader sees', () => {
  assert.equal(blueskyLength('abc'), 3);
  assert.equal(blueskyLength('👨‍👩‍👧 ok'), 4);
});

test('a good post file passes, with its texts trimmed', () => {
  const post = goodPost();
  assert.equal(post.link, LINK);
  assert.equal(post.postAt, Date.parse('2026-12-15T02:00:00Z'));
  assert.equal(post.texts.matrix, `JellyRock v9.10.0 is out. What's new: ${LINK}`);
  assert.equal(post.texts.mastodon, `JellyRock v9.10.0 is out.\n\n${LINK}\n\n#JellyRock #Jellyfin #Roku`);
  assert.deepEqual(post.images, [{ screenshot: 'moviesLibraryGrid', alt: 'A grid of movie posters.' }]);
});

test('a News link counts with or without its trailing slash, but a longer address does not', () => {
  assert.equal(carriesLink(`New: ${LINK}`, LINK), true);
  assert.equal(carriesLink(`New: ${LINK}/ #JellyRock`, LINK), true);
  assert.equal(carriesLink(`<a href="${LINK}">`, LINK), true);
  assert.equal(carriesLink(`See ${LINK}.`, LINK), true);
  assert.equal(carriesLink(`New: ${LINK}0`, LINK), false);
  assert.equal(carriesLink(`New: ${LINK}/more`, LINK), false);
  assert.equal(carriesLink('New: https://example.test/news/v9x9x9', LINK), false);
});

const errorsFor = (text: string, name = 'v9.10.0', news = new Set(['v9.10.0'])) =>
  parsePost(name, text, accounts, news).errors.join('\n');

test('a post file is refused for each thing that would go wrong when posting', () => {
  assert.match(errorsFor(POST_TEXT, 'v9.10.0', new Set()), /no News post/);
  assert.match(errorsFor(POST_TEXT, 'V9'), /name the file/);
  assert.match(errorsFor(POST_TEXT.replace('-05:00', '')), /post_at must be/);
  assert.match(errorsFor(POST_TEXT.replace('mastodon:', 'mastadon:')), /"mastadon" is not a field/);
  assert.match(
    errorsFor(POST_TEXT.replaceAll(LINK, 'https://example.test/news/v9.9.8')),
    /mastodon: the text must contain the link/
  );
  assert.match(
    errorsFor(POST_TEXT.replaceAll(LINK, `${LINK}/`)),
    /mastodon: write the link without its trailing slash, as https:\/\/example\.test\/news\/v9\.10\.0$/m
  );
  assert.match(
    errorsFor(POST_TEXT.replace('#JellyRock #Jellyfin #Roku\nbluesky', '#Jellyfin #Roku\nbluesky')),
    /mastodon: the text must carry #JellyRock/
  );
  assert.match(
    errorsFor(POST_TEXT.replace('JellyRock v9.10.0 is out.\n', `${'x'.repeat(480)}\n`)),
    /mastodon: \d+ characters as Mastodon counts them, over the 500 limit/
  );
  assert.match(
    errorsFor(POST_TEXT.replace('bluesky: |\n  JellyRock', `bluesky: |\n  ${'x'.repeat(280)}`)),
    /bluesky: \d+ characters, over the 300 limit/
  );
  assert.match(errorsFor(POST_TEXT.replace('    alt: A grid of movie posters.\n', '')), /alt is missing/);
  assert.match(errorsFor(POST_TEXT.replace('moviesLibraryGrid', 'en_US/moviesLibraryGrid.webp')), /screenshot must be/);
  assert.match(errorsFor('post_at: 2026-12-14T21:00:00-05:00\n'), /there is no text/);
  assert.match(errorsFor('post_at: 2026-12-14T21:00:00-05:00\nmatrix: ""\n'), /matrix: the text is empty/);
  assert.match(errorsFor('mastodon: [unclosed'), /not readable as YAML/);
  assert.match(errorsFor('just words'), /expected post_at/);
  const five = Array.from({ length: 5 }, () => '  - screenshot: home\n    alt: Home.\n').join('');
  assert.match(
    errorsFor(POST_TEXT.replace(/images:\n(.*\n){2}/, `images:\n${five}`)),
    /5 pictures, over the limit of 4/
  );
});

test('a bugfix release posts no pictures, and a feature release at most one', () => {
  assert.equal(releaseKind('v3.6.1'), 'bugfix');
  assert.equal(releaseKind('v3.7.0'), 'feature');
  assert.equal(releaseKind('v4.0.0'), 'feature');
  assert.equal(releaseKind('v3.6.10'), 'bugfix');
  assert.equal(releaseKind('roku-tips'), undefined);
  const bugfix = POST_TEXT.replaceAll('v9.10.0', 'v9.10.1');
  assert.match(errorsFor(bugfix, 'v9.10.1', new Set(['v9.10.1'])), /a bugfix release posts no pictures/);
  assert.deepEqual(
    parsePost('v9.10.1', bugfix.replace(/images:\n(.*\n){2}/, ''), accounts, new Set(['v9.10.1'])).errors,
    []
  );
  const two = '  - screenshot: home\n    alt: Home.\n'.repeat(2);
  assert.match(
    errorsFor(POST_TEXT.replace(/images:\n(.*\n){2}/, `images:\n${two}`)),
    /a feature release posts one picture, the News post's lead picture, not 2/
  );
  const tips = POST_TEXT.replaceAll('v9.10.0', 'roku-tips').replace(/images:\n(.*\n){2}/, `images:\n${two}`);
  assert.deepEqual(parsePost('roku-tips', tips, accounts, new Set(['roku-tips'])).errors, []);
});

test('a tag only counts as its own word', () => {
  const text = POST_TEXT.replace('#JellyRock #Jellyfin #Roku\nbluesky', '#JellyRockers #Jellyfin #Roku\nbluesky');
  assert.match(errorsFor(text), /mastodon: the text must carry #JellyRock/);
});

test('a Matrix-only post needs no tags or pictures', () => {
  const { errors } = parsePost('v9.10.0', `post_at: 2026-12-14T21:00:00-05:00\nmatrix: See ${LINK}\n`, accounts);
  assert.deepEqual(errors, []);
});

// ------------------------------------------------------------- networks.ts

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A stand-in for fetch: answers by "METHOD url-start", and records what was asked. */
function fakeFetch(routes: Record<string, (call: Call) => { status?: number; json?: unknown } | undefined>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    const call: Call = { method, url, headers: (init.headers ?? {}) as Record<string, string>, body };
    calls.push(call);
    const key = Object.keys(routes)
      .filter((route) => `${method} ${url}`.startsWith(route))
      .sort((a, b) => b.length - a.length)[0];
    const answer = key ? routes[key](call) : undefined;
    if (!answer) return new Response('no such route', { status: 404 });
    return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200 });
  }) as Fetch;
  return { fetchImpl, calls };
}

const image: PreparedImage = {
  bytes: new Uint8Array([1, 2, 3]),
  mimeType: 'image/jpeg',
  fileName: 'home.jpg',
  width: 1920,
  height: 1080,
  alt: 'Home.',
};

test('Mastodon: finds an earlier post by its link, and posts with pictures and a repeat-safe key', async () => {
  let looks = 0;
  const { fetchImpl, calls } = fakeFetch({
    'GET https://mastodon.test/api/v1/accounts/verify_credentials': () => ({
      json: { id: '42', acct: 'jellyrock', url: 'https://mastodon.test/@jellyrock' },
    }),
    'GET https://mastodon.test/api/v1/accounts/42/statuses': () => ({
      json: [
        { url: 'https://mastodon.test/@jellyrock/1', uri: 'x', content: '<p>Hello</p>' },
        {
          url: 'https://mastodon.test/@jellyrock/2',
          uri: 'y',
          content: `<p><a href="${LINK}">example.test/news</a></p>`,
        },
      ],
    }),
    'POST https://mastodon.test/api/v2/media': () => ({ status: 202, json: { id: 'm1' } }),
    'GET https://mastodon.test/api/v1/media/m1': () => ({ status: ++looks < 2 ? 206 : 200, json: { id: 'm1' } }),
    'POST https://mastodon.test/api/v1/statuses': () => ({
      json: { url: 'https://mastodon.test/@jellyrock/3', uri: 'z' },
    }),
  });
  const mastodon = new Mastodon(accounts, 'secret-token', fetchImpl);
  mastodon.pollMs = 1;
  assert.equal(await mastodon.verify(), 'https://mastodon.test/@jellyrock');
  assert.equal(await mastodon.findPost(LINK), 'https://mastodon.test/@jellyrock/2');
  assert.equal(await mastodon.findPost('https://example.test/news/other'), undefined);
  assert.equal(await mastodon.findPost('https://example.test/news/v9.9'), undefined);

  assert.equal(await mastodon.post('Hello', [image], 'key-1'), 'https://mastodon.test/@jellyrock/3');
  const upload = calls.find((call) => call.url.endsWith('/api/v2/media'))!;
  assert.equal((upload.body as FormData).get('description'), 'Home.');
  assert.equal(looks, 2);
  const status = calls.find((call) => call.url.endsWith('/api/v1/statuses'))!;
  assert.deepEqual(status.body, { status: 'Hello', media_ids: ['m1'], visibility: 'public', language: 'en' });
  assert.equal(status.headers['Idempotency-Key'], 'key-1');
  assert.ok(calls.every((call) => call.headers.Authorization === 'Bearer secret-token'));
});

test('Mastodon: an error names the status and never the token', async () => {
  const { fetchImpl } = fakeFetch({
    'GET https://mastodon.test/api/v1/accounts/verify_credentials': () => ({
      status: 401,
      json: { error: 'The access token is invalid' },
    }),
  });
  const mastodon = new Mastodon(accounts, 'secret-token', fetchImpl);
  await assert.rejects(mastodon.verify(), (error: Error) => {
    assert.match(error.message, /Mastodon: checking the token failed: HTTP 401/);
    assert.doesNotMatch(error.message, /secret-token/);
    return true;
  });
});

test('Bluesky marks links and tags by their place in bytes', () => {
  const text = `Café ✨ ${LINK} #JellyRock`;
  const facets = blueskyFacets(text);
  const bytes = Buffer.from(text);
  const slice = (facet: (typeof facets)[number]) =>
    bytes.subarray(facet.index.byteStart, facet.index.byteEnd).toString();
  assert.equal(facets.length, 2);
  assert.equal(slice(facets[0]), LINK);
  assert.deepEqual(facets[0].features, [{ $type: 'app.bsky.richtext.facet#link', uri: LINK }]);
  assert.equal(slice(facets[1]), '#JellyRock');
  assert.deepEqual(facets[1].features, [{ $type: 'app.bsky.richtext.facet#tag', tag: 'JellyRock' }]);
});

test('Bluesky: looks without signing in, and posts with pictures, links, and tags marked', async () => {
  const { fetchImpl, calls } = fakeFetch({
    'GET https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed': () => ({
      json: {
        feed: [
          {
            post: {
              uri: 'at://did:plc:other/app.bsky.feed.post/aaa',
              author: { handle: 'other.test' },
              record: { text: LINK },
            },
          },
          {
            post: {
              uri: 'at://did:plc:me/app.bsky.feed.post/bbb',
              author: { handle: 'jellyrock.test' },
              record: { text: `New: ${LINK}` },
            },
          },
        ],
      },
    }),
    'POST https://pds.test/xrpc/com.atproto.server.createSession': () => ({
      json: { did: 'did:plc:me', handle: 'jellyrock.test', accessJwt: 'jwt' },
    }),
    'POST https://pds.test/xrpc/com.atproto.repo.uploadBlob': () => ({
      json: { blob: { $type: 'blob', ref: { $link: 'cid' } } },
    }),
    'POST https://pds.test/xrpc/com.atproto.repo.createRecord': () => ({
      json: { uri: 'at://did:plc:me/app.bsky.feed.post/ccc' },
    }),
  });
  const bluesky = new Bluesky(accounts, 'app-password', fetchImpl);
  assert.equal(await bluesky.findPost(LINK), 'https://bsky.app/profile/jellyrock.test/post/bbb');
  assert.equal(await bluesky.findPost('https://example.test/news/other'), undefined);
  assert.equal(await bluesky.findPost('https://example.test/news/v9.9'), undefined);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.headers.Authorization === undefined));

  const text = `Out now. ${LINK} #JellyRock`;
  assert.equal(await bluesky.post(text, [image]), 'https://bsky.app/profile/jellyrock.test/post/ccc');
  const session = calls.find((call) => call.url.endsWith('createSession'))!;
  assert.deepEqual(session.body, { identifier: 'jellyrock.test', password: 'app-password' });
  const upload = calls.find((call) => call.url.endsWith('uploadBlob'))!;
  assert.equal(upload.headers['Content-Type'], 'image/jpeg');
  assert.equal(upload.headers.Authorization, 'Bearer jwt');
  const created = calls.find((call) => call.url.endsWith('createRecord'))!.body as {
    repo: string;
    collection: string;
    record: Record<string, unknown>;
  };
  assert.equal(created.repo, 'did:plc:me');
  assert.equal(created.collection, 'app.bsky.feed.post');
  assert.equal(created.record.text, text);
  assert.deepEqual(created.record.langs, ['en']);
  assert.equal((created.record.facets as unknown[]).length, 2);
  assert.deepEqual(created.record.embed, {
    $type: 'app.bsky.embed.images',
    images: [
      { alt: 'Home.', image: { $type: 'blob', ref: { $link: 'cid' } }, aspectRatio: { width: 1920, height: 1080 } },
    ],
  });
});

const matrixRoutes = (joined: string[]) => ({
  'GET https://matrix.test/_matrix/client/v3/account/whoami': () => ({ json: { user_id: '@bot:matrix.test' } }),
  'GET https://matrix.test/_matrix/client/v3/directory/room/%23room%3Amatrix.test': () => ({
    json: { room_id: '!abc:matrix.test' },
  }),
  'GET https://matrix.test/_matrix/client/v3/joined_rooms': () => ({ json: { joined_rooms: joined } }),
  'GET https://matrix.test/_matrix/client/v3/rooms/!abc%3Amatrix.test/messages': () => ({
    json: {
      chunk: [
        { event_id: '$1', sender: '@bot:matrix.test', content: { body: 'Hello' } },
        { event_id: '$2', sender: '@bot:matrix.test', content: { body: `New: ${LINK}` } },
      ],
    },
  }),
  'PUT https://matrix.test/_matrix/client/v3/rooms/!abc%3Amatrix.test/send/m.room.message/': () => ({
    json: { event_id: '$3' },
  }),
});

test('Matrix: finds the room, an earlier message, and sends with a repeat-safe id', async () => {
  const { fetchImpl, calls } = fakeFetch(matrixRoutes(['!abc:matrix.test']));
  const matrix = new Matrix(accounts, 'secret-token', fetchImpl);
  assert.equal(await matrix.verify(), '@bot:matrix.test in #room:matrix.test');
  assert.equal(await matrix.findPost(LINK), 'https://matrix.to/#/!abc:matrix.test/$2');
  assert.equal(await matrix.findPost('https://example.test/news/other'), undefined);
  assert.equal(await matrix.findPost('https://example.test/news/v9.9'), undefined);
  const look = calls.find((call) => call.url.includes('/messages?'))!;
  assert.deepEqual(JSON.parse(new URL(look.url).searchParams.get('filter')!), {
    senders: ['@bot:matrix.test'],
    types: ['m.room.message'],
  });

  assert.equal(
    await matrix.post('Hello room', [], 'jellyrock-news-v9.10.0'),
    'https://matrix.to/#/!abc:matrix.test/$3'
  );
  const sent = calls.find((call) => call.method === 'PUT')!;
  assert.ok(sent.url.endsWith('/send/m.room.message/jellyrock-news-v9.10.0'));
  assert.deepEqual(sent.body, { msgtype: 'm.text', body: 'Hello room' });
});

test('Matrix: an account that is not in the room is an error, not a join', async () => {
  const { fetchImpl, calls } = fakeFetch(matrixRoutes([]));
  const matrix = new Matrix(accounts, 'secret-token', fetchImpl);
  await assert.rejects(matrix.verify(), /is not in #room:matrix.test/);
  assert.ok(calls.every((call) => call.method === 'GET'));
});

test('only the networks whose secret is set are used', () => {
  assert.deepEqual(Object.keys(networksFromEnv(accounts, {})), []);
  assert.deepEqual(Object.keys(networksFromEnv(accounts, { MASTODON_ACCESS_TOKEN: ' ', MATRIX_ACCESS_TOKEN: 'x' })), [
    'matrix',
  ]);
});

// ------------------------------------------------------------------ run.ts

/** A network that remembers what it was asked. */
function fakeNetwork(name: Network['name'], existing?: string, fail?: 'find' | 'post') {
  const posted: { text: string; images: PreparedImage[]; key: string }[] = [];
  const network: Network = {
    name,
    verify: async () => name,
    findPost: async () => {
      if (fail === 'find') throw new Error(`${name} is down`);
      return existing;
    },
    post: async (text, images, key) => {
      if (fail === 'post') throw new Error(`${name} said no`);
      posted.push({ text, images, key });
      return `https://${name}.test/new`;
    },
  };
  return { network, posted };
}

const live = fakeFetch({ [`GET ${LINK}/`]: () => ({ json: {} }) }).fetchImpl;
const notLive = fakeFetch({}).fetchImpl;
const AT = Date.parse('2026-12-15T02:00:00Z');

test('a post goes to every network at its time, once the News page is live', async () => {
  const mastodon = fakeNetwork('mastodon');
  const bluesky = fakeNetwork('bluesky');
  const matrix = fakeNetwork('matrix');
  const slept: number[] = [];
  let now = AT - 5 * 60 * 1000;
  const report = await publish(goodPost(), {
    accounts,
    networks: { mastodon: mastodon.network, bluesky: bluesky.network, matrix: matrix.network },
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
    fetchImpl: live,
    images: async () => [image],
    log: () => {},
  });
  assert.deepEqual(slept, [5 * 60 * 1000]);
  assert.equal(report.finished, true);
  assert.equal(hasFailure(report), false);
  assert.equal(mastodon.posted.length, 1);
  assert.deepEqual(mastodon.posted[0].images, [image]);
  assert.equal(mastodon.posted[0].key, 'jellyrock-news-v9.10.0');
  assert.equal(bluesky.posted.length, 1);
  assert.deepEqual(matrix.posted[0].images, []);
  assert.equal(summarize([report]), 'v9.10.0: Mastodon posted, Bluesky posted, Matrix posted');
});

test('a post made by hand during the wait is not posted again', async () => {
  const mastodon = fakeNetwork('mastodon');
  let looks = 0;
  mastodon.network.findPost = async () => (++looks > 1 ? 'https://mastodon.test/by-hand' : undefined);
  let now = AT - 5 * 60 * 1000;
  const report = await publish(goodPost(), {
    accounts,
    networks: { mastodon: mastodon.network },
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    fetchImpl: live,
    images: async () => [image],
    log: () => {},
  });
  assert.equal(mastodon.posted.length, 0);
  assert.deepEqual(report.outcomes.mastodon, { state: 'already', url: 'https://mastodon.test/by-hand' });
});

test('a post that is already on an account is not posted there again', async () => {
  const mastodon = fakeNetwork('mastodon', 'https://mastodon.test/old');
  const bluesky = fakeNetwork('bluesky', 'https://bsky.test/old');
  const matrix = fakeNetwork('matrix');
  const report = await publish(goodPost(), {
    accounts,
    networks: { mastodon: mastodon.network, bluesky: bluesky.network, matrix: matrix.network },
    now: () => AT + HOUR,
    fetchImpl: live,
    images: async () => assert.fail('a Matrix post needs no pictures'),
    log: () => {},
  });
  assert.equal(report.finished, true);
  assert.equal(mastodon.posted.length + bluesky.posted.length, 0);
  assert.equal(matrix.posted.length, 1);
  assert.equal(summarize([report]), 'v9.10.0: Mastodon already there, Bluesky already there, Matrix posted');
});

test('when an account cannot be looked at, nothing is posted there', async () => {
  const mastodon = fakeNetwork('mastodon', undefined, 'find');
  const bluesky = fakeNetwork('bluesky', undefined, 'post');
  const report = await publish(goodPost(), {
    accounts,
    networks: { mastodon: mastodon.network, bluesky: bluesky.network },
    now: () => AT + HOUR,
    fetchImpl: live,
    images: async () => [image],
    log: () => {},
  });
  assert.equal(report.finished, false);
  assert.equal(hasFailure(report), true);
  assert.equal(mastodon.posted.length, 0);
  assert.deepEqual(report.outcomes.mastodon, { state: 'failed', error: 'mastodon is down' });
  assert.deepEqual(report.outcomes.bluesky, { state: 'failed', error: 'bluesky said no' });
  assert.deepEqual(report.outcomes.matrix, { state: 'failed', error: 'the secret MATRIX_ACCESS_TOKEN is not set' });
});

test('a post waits for its time, its News page, and stops after its late window', async () => {
  const mastodon = fakeNetwork('mastodon');
  const run = (now: number, fetchImpl: Fetch, late = false) =>
    publish(goodPost(), {
      accounts,
      networks: { mastodon: mastodon.network },
      now: () => now,
      fetchImpl,
      images: async () => [image],
      late,
      log: () => {},
    });

  const upcoming = await run(AT - LEAD_MS - 60_000, live);
  assert.match(upcoming.note!, /^scheduled for Mon, Dec 14, 2026, 9:00 PM EST$/);
  const waiting = await run(AT, notLive);
  assert.match(waiting.note!, /^waiting: /);
  assert.equal(hasFailure(waiting), false);
  const stuck = await run(AT + NEWS_PAGE_GRACE_MS + 1, notLive);
  assert.match(stuck.note!, /^FAILED: .* is still not live/);
  assert.equal(hasFailure(stuck), true);
  const expired = await run(AT + 25 * HOUR, live);
  assert.match(expired.note!, /passed more than 24 hours ago/);
  assert.equal(mastodon.posted.length, 0);

  // A run by hand for one post may post it late.
  const late = await run(AT + 25 * HOUR, live, true);
  assert.equal(late.outcomes.mastodon?.state, 'posted');
});

// --------------------------------------------------------------- images.ts

test('a picture becomes a JPEG that fits the size limit', async () => {
  const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
  const jpeg = await toJpeg(new Uint8Array(png));
  assert.deepEqual([jpeg.width, jpeg.height], [640, 360]);
  assert.deepEqual([...jpeg.bytes.subarray(0, 2)], [0xff, 0xd8]);
  await assert.rejects(toJpeg(new Uint8Array(png), 10), /over 10 bytes/);
});

// ------------------------------------------------------- the repo's own files

test('social/accounts.yml is readable', () => {
  const real = loadAccounts();
  assert.equal(real.site, 'https://jellyrock.app');
  assert.ok(real.requiredTags.includes('#JellyRock'));
});

test('every file in social/posts/ passes its checks', () => {
  const real = loadAccounts();
  const news = readNewsNames();
  const problems = readPostFiles().flatMap(({ name, text }) =>
    parsePost(name, text, real, news).errors.map((error) => `social/posts/${name}.yml: ${error}`)
  );
  assert.deepEqual(problems, []);
});

test('the v3.6.0 texts measure as they were counted by hand', () => {
  const mastodon = [
    'JellyRock is an open source Jellyfin client for Roku, and v3.6.0 redesigns its library screens.',
    "The old Star (*) menu is replaced. A library's views are now tabs across the top, with a new Favorites tab. Sort and Filter are buttons above the grid, and filters work together.",
    'Pick how many posters fit in a row, 3 to 11, under the settings icon. Star opens that menu too.',
    "SyncPlay's new engine keeps a group in step more steadily.",
    'https://jellyrock.app/news/v3.6.0/',
    '#JellyRock #Jellyfin #Roku #SelfHosted',
  ].join('\n\n');
  assert.equal([...mastodon].length, 508);
  assert.equal(mastodonLength(mastodon), 497);
});

// ------------------------------------------------------------ matrix-token.ts

test('the Matrix sign-in asks for no refresh token, and a token with an expiry is refused', () => {
  const body = loginBody('bot', 'pw');
  assert.equal(body.type, 'm.login.password');
  assert.ok(!('refresh_token' in body));
  assert.deepEqual(judgeLogin({ access_token: 'abc', user_id: '@bot:matrix.test' }), { token: 'abc' });
  assert.match((judgeLogin({ access_token: 'abc', expires_in_ms: 300000 }) as { problem: string }).problem, /expiry/);
  assert.match((judgeLogin({ access_token: 'abc', refresh_token: 'r' }) as { problem: string }).problem, /expiry/);
  assert.match((judgeLogin({}) as { problem: string }).problem, /no token/);
});

test('a second Matrix token goes to the secret and repository the run names, in a session of its own', () => {
  const posts = readTarget([]);
  assert.deepEqual(posts, {
    secret: 'MATRIX_ACCESS_TOKEN',
    repo: 'jellyrock/jellyrock.app',
    deviceName: 'JellyRock release posts (GitHub Actions)',
  });
  const reader = readTarget(['--secret', 'MATRIX_READ_TOKEN', '--repo', 'example-org/reader']);
  assert.equal(reader.secret, 'MATRIX_READ_TOKEN');
  assert.equal(reader.repo, 'example-org/reader');
  assert.notEqual(reader.deviceName, posts.deviceName);
  assert.match(reader.deviceName, /MATRIX_READ_TOKEN in example-org\/reader/);
  assert.deepEqual(readTarget(['--repo', 'example-org/reader', '--secret', 'MATRIX_READ_TOKEN']), reader);

  // No device_id: sending one would sign in to an existing session and end its token.
  const body = loginBody('bot', 'pw', reader.deviceName);
  assert.ok(!('device_id' in body));
  assert.ok(!('refresh_token' in body));
  assert.equal(body.initial_device_display_name, reader.deviceName);

  assert.throws(() => readTarget(['--secret']), /needs a value/);
  assert.throws(() => readTarget(['--secret', '--repo', 'a/b']), /needs a value/);
  assert.throws(() => readTarget(['--secret', 'lower case']), /secret name/);
  assert.throws(() => readTarget(['--secret', 'GITHUB_TOKEN']), /secret name/);
  assert.throws(() => readTarget(['--repo', 'no-owner']), /owner\/name/);
  assert.throws(() => readTarget(['--repo', 'a/b; rm -rf x']), /owner\/name/);
  assert.throws(() => readTarget(['--room', 'x']), /Unknown option/);
});

test('the Matrix settings are read from the accounts file', () => {
  assert.deepEqual(readMatrixSettings(ACCOUNTS_TEXT), { homeserver: 'https://matrix.test', room: '#room:matrix.test' });
  assert.deepEqual(readMatrixSettings('site: x\n'), { homeserver: undefined, room: undefined });
});
