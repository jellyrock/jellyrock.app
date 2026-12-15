// The three places a post goes: Mastodon, Bluesky, and a Matrix room. Each one can check its
// credentials, find a post it already made with a given link, and post. `fetch` is passed in, so
// the unit tests run every request against a stand-in and nothing here is tried on a real account.
import { carriesLink, findLinks, findTags } from './post-file.ts';
import type { Accounts, NetworkName } from './post-file.ts';

export type Fetch = typeof fetch;

/** A picture ready to upload. */
export interface PreparedImage {
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
  fileName: string;
  width: number;
  height: number;
  alt: string;
}

export interface Network {
  name: NetworkName;
  /** Checks the credentials and returns the account they belong to. Throws when they don't work. */
  verify(): Promise<string>;
  /** The address of a post this account already made that carries `link`, if there is one. */
  findPost(link: string): Promise<string | undefined>;
  /** Posts, and returns the new post's address. `key` is the same for every try of one post. */
  post(text: string, images: PreparedImage[], key: string): Promise<string>;
}

const TIMEOUT_MS = 30_000;

/** One request. Throws on any answer that is not a success, with the status and the start of the
 * body. Never puts a request header in an error, so no token reaches a log. */
async function request(
  fetchImpl: Fetch,
  what: string,
  url: string,
  init: RequestInit = {},
  { retry = false }: { retry?: boolean } = {}
): Promise<Response> {
  const attempt = async () => {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      throw new Error(`${what} failed: HTTP ${response.status}${body ? ` ${body}` : ''}`);
    }
    return response;
  };
  if (!retry) return attempt();
  try {
    return await attempt();
  } catch {
    // Reads are safe to try again. Posting is not: a post that failed is tried by the next run,
    // after a fresh look for it.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return attempt();
  }
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const withAuth = (init: RequestInit, token: string): RequestInit => ({
  ...init,
  headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
});

// ---------------------------------------------------------------- Mastodon

interface MastodonAccount {
  id: string;
  acct: string;
  url: string;
}

export class Mastodon implements Network {
  readonly name = 'mastodon';
  private account?: MastodonAccount;
  private readonly server: string;
  private readonly token: string;
  private readonly fetchImpl: Fetch;
  /** How long to wait between looks at a picture the server is still processing. */
  pollMs = 2000;

  constructor(accounts: Accounts, token: string, fetchImpl: Fetch = fetch) {
    this.server = accounts.mastodon.server;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  private api(what: string, path: string, init: RequestInit = {}, options?: { retry?: boolean }) {
    return request(this.fetchImpl, `Mastodon: ${what}`, `${this.server}${path}`, withAuth(init, this.token), options);
  }

  private async me(): Promise<MastodonAccount> {
    if (!this.account) {
      const response = await this.api('checking the token', '/api/v1/accounts/verify_credentials', {}, { retry: true });
      this.account = (await response.json()) as MastodonAccount;
    }
    return this.account;
  }

  async verify() {
    const account = await this.me();
    return account.url ?? `@${account.acct}`;
  }

  async findPost(link: string) {
    const { id } = await this.me();
    const response = await this.api(
      'reading the latest posts',
      `/api/v1/accounts/${encodeURIComponent(id)}/statuses?limit=40&exclude_reblogs=true`,
      {},
      { retry: true }
    );
    const statuses = (await response.json()) as { url?: string; uri: string; content: string }[];
    // A post's content is HTML, and its link's address is in the href as written.
    const found = statuses.find((status) => carriesLink(status.content, link));
    return found ? (found.url ?? found.uri) : undefined;
  }

  async post(text: string, images: PreparedImage[], key: string) {
    const mediaIds: string[] = [];
    for (const image of images) {
      const form = new FormData();
      form.append('file', new Blob([image.bytes], { type: image.mimeType }), image.fileName);
      form.append('description', image.alt);
      const response = await this.api(`uploading ${image.fileName}`, '/api/v2/media', { method: 'POST', body: form });
      const media = (await response.json()) as { id: string };
      // 202: accepted and still being processed. It can't be attached until a look at it answers 200.
      if (response.status === 202) await this.waitForMedia(media.id, image.fileName);
      mediaIds.push(media.id);
    }
    const init = json({ status: text, media_ids: mediaIds, visibility: 'public', language: 'en' });
    // The server answers a second request with the same key with the first one's post.
    (init.headers as Record<string, string>)['Idempotency-Key'] = key;
    const response = await this.api('posting', '/api/v1/statuses', init);
    const status = (await response.json()) as { url?: string; uri: string };
    return status.url ?? status.uri;
  }

  private async waitForMedia(id: string, fileName: string) {
    for (let look = 0; look < 30; look++) {
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
      const response = await this.api(`waiting for ${fileName}`, `/api/v1/media/${encodeURIComponent(id)}`);
      if (response.status === 200) return;
    }
    throw new Error(`Mastodon: ${fileName} was still being processed after a minute`);
  }
}

// ----------------------------------------------------------------- Bluesky

/** Where anyone can read an account's posts without signing in. */
const BLUESKY_PUBLIC_API = 'https://public.api.bsky.app';

interface BlueskyFacet {
  index: { byteStart: number; byteEnd: number };
  features: (
    { $type: 'app.bsky.richtext.facet#link'; uri: string } | { $type: 'app.bsky.richtext.facet#tag'; tag: string }
  )[];
}

/** Marks a text's links and tags for Bluesky, which shows neither as a link unless the post says
 * where each one is, counted in UTF-8 bytes. */
export function blueskyFacets(text: string): BlueskyFacet[] {
  const bytes = (characters: number) => Buffer.byteLength(text.slice(0, characters));
  const facets: BlueskyFacet[] = [
    ...findLinks(text).map(({ url, start, end }) => ({
      index: { byteStart: bytes(start), byteEnd: bytes(end) },
      features: [{ $type: 'app.bsky.richtext.facet#link' as const, uri: url }],
    })),
    ...findTags(text).map(({ tag, start, end }) => ({
      index: { byteStart: bytes(start), byteEnd: bytes(end) },
      // The tag is given without its #.
      features: [{ $type: 'app.bsky.richtext.facet#tag' as const, tag: tag.slice(1) }],
    })),
  ];
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

interface BlueskyFeedItem {
  post: {
    uri: string;
    author: { handle: string };
    record: { text?: string; facets?: { features?: { uri?: string }[] }[] };
  };
}

export class Bluesky implements Network {
  readonly name = 'bluesky';
  private session?: { did: string; handle: string; accessJwt: string };
  private readonly service: string;
  private readonly handle: string;
  private readonly appPassword: string;
  private readonly fetchImpl: Fetch;

  constructor(accounts: Accounts, appPassword: string, fetchImpl: Fetch = fetch) {
    this.service = accounts.bluesky.service;
    this.handle = accounts.bluesky.handle;
    this.appPassword = appPassword;
    this.fetchImpl = fetchImpl;
  }

  private async signIn() {
    if (!this.session) {
      const response = await request(
        this.fetchImpl,
        'Bluesky: signing in',
        `${this.service}/xrpc/com.atproto.server.createSession`,
        json({ identifier: this.handle, password: this.appPassword })
      );
      this.session = (await response.json()) as { did: string; handle: string; accessJwt: string };
    }
    return this.session;
  }

  async verify() {
    const session = await this.signIn();
    return `https://bsky.app/profile/${session.handle}`;
  }

  /** Reads the account's posts from the public API, so looking never signs in. Bluesky limits
   * sign-ins per day, and a run looks far more often than it posts. */
  async findPost(link: string) {
    const response = await request(
      this.fetchImpl,
      'Bluesky: reading the latest posts',
      `${BLUESKY_PUBLIC_API}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(this.handle)}&limit=100`,
      {},
      { retry: true }
    );
    const { feed } = (await response.json()) as { feed: BlueskyFeedItem[] };
    const found = feed.find(
      ({ post }) =>
        post.author.handle.toLowerCase() === this.handle &&
        (carriesLink(post.record.text ?? '', link) ||
          (post.record.facets ?? []).some((facet) =>
            (facet.features ?? []).some((feature) => feature.uri !== undefined && carriesLink(feature.uri, link))
          ))
    );
    return found ? this.postUrl(found.post.uri) : undefined;
  }

  async post(text: string, images: PreparedImage[]) {
    const { did, accessJwt } = await this.signIn();
    const embedded: unknown[] = [];
    for (const image of images) {
      const response = await request(
        this.fetchImpl,
        `Bluesky: uploading ${image.fileName}`,
        `${this.service}/xrpc/com.atproto.repo.uploadBlob`,
        withAuth({ method: 'POST', headers: { 'Content-Type': image.mimeType }, body: image.bytes }, accessJwt)
      );
      const { blob } = (await response.json()) as { blob: unknown };
      embedded.push({ alt: image.alt, image: blob, aspectRatio: { width: image.width, height: image.height } });
    }
    const facets = blueskyFacets(text);
    const record = {
      $type: 'app.bsky.feed.post',
      text,
      createdAt: new Date().toISOString(),
      langs: ['en'],
      ...(facets.length ? { facets } : {}),
      ...(embedded.length ? { embed: { $type: 'app.bsky.embed.images', images: embedded } } : {}),
    };
    const response = await request(
      this.fetchImpl,
      'Bluesky: posting',
      `${this.service}/xrpc/com.atproto.repo.createRecord`,
      withAuth(json({ repo: did, collection: 'app.bsky.feed.post', record }), accessJwt)
    );
    const { uri } = (await response.json()) as { uri: string };
    return this.postUrl(uri);
  }

  /** at://did/app.bsky.feed.post/<key> as the address a browser opens. */
  private postUrl(uri: string) {
    return `https://bsky.app/profile/${this.handle}/post/${uri.split('/').pop()}`;
  }
}

// ------------------------------------------------------------------ Matrix

export class Matrix implements Network {
  readonly name = 'matrix';
  private joined?: { userId: string; roomId: string };
  private readonly homeserver: string;
  private readonly room: string;
  private readonly token: string;
  private readonly fetchImpl: Fetch;

  constructor(accounts: Accounts, token: string, fetchImpl: Fetch = fetch) {
    this.homeserver = accounts.matrix.homeserver;
    this.room = accounts.matrix.room;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  private api(what: string, path: string, init: RequestInit = {}, options?: { retry?: boolean }) {
    const url = `${this.homeserver}/_matrix/client/v3${path}`;
    return request(this.fetchImpl, `Matrix: ${what}`, url, withAuth(init, this.token), options);
  }

  /** Who the token belongs to, and the room's id. Throws when that account is not in the room:
   * joining is left to a person. */
  private async where() {
    if (!this.joined) {
      const retry = { retry: true };
      const whoami = await this.api('checking the token', '/account/whoami', {}, retry);
      const { user_id: userId } = (await whoami.json()) as { user_id: string };
      let roomId = this.room;
      if (roomId.startsWith('#')) {
        const found = await this.api('finding the room', `/directory/room/${encodeURIComponent(roomId)}`, {}, retry);
        roomId = ((await found.json()) as { room_id: string }).room_id;
      }
      const rooms = await this.api('reading the joined rooms', '/joined_rooms', {}, retry);
      const { joined_rooms: joinedRooms } = (await rooms.json()) as { joined_rooms: string[] };
      if (!joinedRooms.includes(roomId))
        throw new Error(`Matrix: ${userId} is not in ${this.room}. Join the room as that account.`);
      this.joined = { userId, roomId };
    }
    return this.joined;
  }

  async verify() {
    const { userId } = await this.where();
    return `${userId} in ${this.room}`;
  }

  async findPost(link: string) {
    const { userId, roomId } = await this.where();
    // The account's own latest messages in the room, newest first.
    const filter = encodeURIComponent(JSON.stringify({ senders: [userId], types: ['m.room.message'] }));
    const response = await this.api(
      'reading the latest messages',
      `/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=50&filter=${filter}`,
      {},
      { retry: true }
    );
    const { chunk } = (await response.json()) as {
      chunk: { event_id: string; sender: string; content?: { body?: unknown } }[];
    };
    const found = chunk.find(
      (event) =>
        event.sender === userId && typeof event.content?.body === 'string' && carriesLink(event.content.body, link)
    );
    return found ? this.eventUrl(roomId, found.event_id) : undefined;
  }

  async post(text: string, _images: PreparedImage[], key: string) {
    const { roomId } = await this.where();
    // The server treats a second send with the same transaction id as the first one.
    const response = await this.api(
      'posting',
      `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(key)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msgtype: 'm.text', body: text }),
      }
    );
    const { event_id: eventId } = (await response.json()) as { event_id: string };
    return this.eventUrl(roomId, eventId);
  }

  private eventUrl(roomId: string, eventId: string) {
    return `https://matrix.to/#/${roomId}/${eventId}`;
  }
}

/** The secret each network's token comes from. */
export const SECRET_NAMES: Record<NetworkName, string> = {
  mastodon: 'MASTODON_ACCESS_TOKEN',
  bluesky: 'BLUESKY_APP_PASSWORD',
  matrix: 'MATRIX_ACCESS_TOKEN',
};

/** The networks whose secret is set. */
export function networksFromEnv(
  accounts: Accounts,
  env: Record<string, string | undefined>,
  fetchImpl: Fetch = fetch
): Partial<Record<NetworkName, Network>> {
  const networks: Partial<Record<NetworkName, Network>> = {};
  const secret = (name: NetworkName) => env[SECRET_NAMES[name]]?.trim() || undefined;
  const mastodon = secret('mastodon');
  const bluesky = secret('bluesky');
  const matrix = secret('matrix');
  if (mastodon) networks.mastodon = new Mastodon(accounts, mastodon, fetchImpl);
  if (bluesky) networks.bluesky = new Bluesky(accounts, bluesky, fetchImpl);
  if (matrix) networks.matrix = new Matrix(accounts, matrix, fetchImpl);
  return networks;
}
