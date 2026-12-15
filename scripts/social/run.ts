// Posts the files in social/posts/ to Mastodon, Bluesky, and Matrix (README: Posts on Mastodon,
// Bluesky, and Matrix). The workflow .github/workflows/social-posts.yml runs it.
//
//   node scripts/social/run.ts post [name] [--late]   post what is due (a run by hand may name one post)
//   node scripts/social/run.ts check                  check each account's token, post nothing
//   node scripts/social/run.ts preview [name]         print each post as it would go out, with no network
//
// A post goes out when its time has come, its News page is live, and the account has no post with
// that News link yet. That last look is what keeps a post from going out twice, and it also
// means a post made by hand counts.
import fs from 'node:fs';
import path from 'node:path';
import { prepareImages } from './images.ts';
import { SECRET_NAMES, networksFromEnv } from './networks.ts';
import type { Fetch, Network, PreparedImage } from './networks.ts';
import {
  NETWORKS,
  blueskyLength,
  formatTime,
  loadAccounts,
  mastodonLength,
  newsPage,
  parsePost,
  readNewsNames,
  readPostFiles,
} from './post-file.ts';
import type { Accounts, NetworkName, Post } from './post-file.ts';
import { MAX_TRIES, NEWS_PAGE_GRACE_MS, STATE_FILE, parseState, postState, stateKey } from './schedule.ts';

const LABELS: Record<NetworkName, string> = { mastodon: 'Mastodon', bluesky: 'Bluesky', matrix: 'Matrix' };

export type Outcome =
  { state: 'posted'; url: string } | { state: 'already'; url: string } | { state: 'failed'; error: string };

export interface PostReport {
  name: string;
  /** What happened to the post as a whole, when no network was tried. */
  note?: string;
  /** The note describes a problem, which counts as a failed try. */
  noteIsFailure?: boolean;
  outcomes: Partial<Record<NetworkName, Outcome>>;
  /** Every network has the post, so the next runs can leave it alone. */
  finished: boolean;
  /** The tries ran out, so the next runs leave it alone too. */
  gaveUp?: boolean;
}

export const hasFailure = (report: PostReport) =>
  report.noteIsFailure === true || Object.values(report.outcomes).some((outcome) => outcome.state === 'failed');
const hasPosted = (report: PostReport) => Object.values(report.outcomes).some((outcome) => outcome.state === 'posted');

export interface RunOptions {
  accounts: Accounts;
  networks: Partial<Record<NetworkName, Network>>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: Fetch;
  images?: (post: Post) => Promise<PreparedImage[]>;
  /** A run by hand for one post: also posts when the late window has passed. */
  late?: boolean;
  log?: (line: string) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Is the post's News page being served? */
async function newsPageLive(link: string, fetchImpl: Fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(link, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    return response.status === 200;
  } catch {
    return false;
  }
}

/** Takes one post as far as it can go now. */
export async function publish(post: Post, options: RunOptions): Promise<PostReport> {
  const { accounts, networks } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const report: PostReport = { name: post.name, outcomes: {}, finished: false };
  const when = formatTime(post.postAt, accounts);

  const state = postState(post.postAt, now(), accounts.lateWindowHours * 60 * 60 * 1000);
  if (state === 'upcoming') {
    report.note = `scheduled for ${when}`;
    return report;
  }
  if (state === 'expired' && !options.late) {
    report.note = `its time, ${when}, passed more than ${accounts.lateWindowHours} hours ago, so it is left alone`;
    return report;
  }
  if (!(await newsPageLive(newsPage(post.link), fetchImpl))) {
    report.note = `waiting: ${post.link} is not live yet`;
    if (now() > post.postAt + NEWS_PAGE_GRACE_MS) {
      report.note = `FAILED: ${post.link} is still not live, past the post's time, ${when}`;
      report.noteIsFailure = true;
    }
    return report;
  }

  // Look at every account before posting to any, so a post goes out to all of them together.
  const toPost: { name: NetworkName; network: Network }[] = [];
  for (const name of NETWORKS) {
    if (post.texts[name] === undefined) continue;
    const network = networks[name];
    if (!network) {
      report.outcomes[name] = { state: 'failed', error: `the secret ${SECRET_NAMES[name]} is not set` };
      continue;
    }
    try {
      const existing = await network.findPost(post.link);
      if (existing) report.outcomes[name] = { state: 'already', url: existing };
      else toPost.push({ name, network });
    } catch (error) {
      // Without a look at the account, a post could go out twice. Leave it for the next run.
      report.outcomes[name] = { state: 'failed', error: message(error) };
    }
  }

  if (toPost.length) {
    let images: PreparedImage[] = [];
    try {
      const wantsImages = toPost.some(({ name }) => name !== 'matrix') && post.images.length > 0;
      if (wantsImages) images = await (options.images ?? ((p) => prepareImages(p.images, fetchImpl)))(post);
    } catch (error) {
      for (const { name } of toPost) report.outcomes[name] = { state: 'failed', error: message(error) };
      return report;
    }
    const wait = post.postAt - now();
    let waited = false;
    if (wait > 0) {
      log(`${post.name}: everything is ready. Waiting ${Math.ceil(wait / 1000)} seconds for ${when}.`);
      await sleep(wait);
      waited = true;
    }
    for (const { name, network } of toPost) {
      try {
        // The wait can be long. Look once more, in case the post was made by hand meanwhile.
        const existing = waited ? await network.findPost(post.link) : undefined;
        if (existing) {
          report.outcomes[name] = { state: 'already', url: existing };
          continue;
        }
        const url = await network.post(
          post.texts[name]!,
          name === 'matrix' ? [] : images,
          `jellyrock-news-${post.name}`
        );
        report.outcomes[name] = { state: 'posted', url };
      } catch (error) {
        report.outcomes[name] = { state: 'failed', error: message(error) };
      }
    }
  }

  report.finished = NETWORKS.every((name) => {
    const outcome = report.outcomes[name];
    return post.texts[name] === undefined || outcome?.state === 'posted' || outcome?.state === 'already';
  });
  return report;
}

const GAVE_UP = `. Gave up after ${MAX_TRIES} tries: fix what failed, then run the workflow by hand for this post`;

/** One line per post, for the notification and the log. */
export function summarize(reports: PostReport[]): string {
  return reports
    .map((report) => {
      if (report.note) return `${report.name}: ${report.note}${report.gaveUp ? GAVE_UP : ''}`;
      const parts = NETWORKS.filter((name) => report.outcomes[name]).map((name) => {
        const outcome = report.outcomes[name]!;
        if (outcome.state === 'posted') return `${LABELS[name]} posted`;
        if (outcome.state === 'already') return `${LABELS[name]} already there`;
        return `${LABELS[name]} FAILED`;
      });
      return `${report.name}: ${parts.join(', ')}${report.gaveUp ? GAVE_UP : ''}`;
    })
    .join('; ');
}

function markdownReport(reports: PostReport[]): string {
  const lines: string[] = ['## Social posts', ''];
  for (const report of reports) {
    lines.push(`### ${report.name}`, '');
    if (report.note) lines.push(report.note, '');
    for (const name of NETWORKS) {
      const outcome = report.outcomes[name];
      if (!outcome) continue;
      if (outcome.state === 'posted') lines.push(`- **${LABELS[name]}:** posted, ${outcome.url}`);
      else if (outcome.state === 'already') lines.push(`- **${LABELS[name]}:** already there, ${outcome.url}`);
      else lines.push(`- **${LABELS[name]}:** failed. ${outcome.error}`);
    }
    if (report.gaveUp)
      lines.push('', `Gave up after ${MAX_TRIES} tries. Fix what failed, then run the workflow by hand for this post.`);
    lines.push('');
  }
  return lines.join('\n');
}

function output(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT)
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value.replace(/[\r\n]+/g, ' ')}\n`);
}

function summary(markdown: string) {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

/** Reads every post file. A file with an error stops the run: nothing posts from a repository
 * whose post files don't pass their checks. */
function loadPosts(accounts: Accounts): Post[] {
  const newsNames = readNewsNames();
  const posts: Post[] = [];
  const problems: string[] = [];
  for (const { name, text } of readPostFiles()) {
    const { post, errors } = parsePost(name, text, accounts, newsNames);
    for (const error of errors) problems.push(`social/posts/${name}.yml: ${error}`);
    if (post && !errors.length) posts.push(post);
  }
  if (problems.length)
    throw new Error(`These post files need fixing before anything is posted:\n${problems.join('\n')}`);
  return posts;
}

function preview(posts: Post[], accounts: Accounts) {
  if (!posts.length) return console.log('There are no post files in social/posts/.');
  for (const post of posts) {
    console.log(`\n=== ${post.name}: ${formatTime(post.postAt, accounts)} (${post.postAtText}) ===`);
    for (const name of NETWORKS) {
      const text = post.texts[name];
      if (text === undefined) continue;
      const count =
        name === 'mastodon'
          ? ` (${mastodonLength(text)} of ${accounts.mastodon.maxCharacters} as Mastodon counts)`
          : name === 'bluesky'
            ? ` (${blueskyLength(text)} of 300)`
            : '';
      console.log(`\n--- ${LABELS[name]}${count} ---\n${text}`);
    }
    for (const image of post.images) console.log(`\n--- Picture: ${image.screenshot} ---\n${image.alt}`);
  }
}

async function check(networks: Partial<Record<NetworkName, Network>>): Promise<boolean> {
  const lines = ['## Account check', ''];
  const failed: string[] = [];
  for (const name of NETWORKS) {
    const network = networks[name];
    if (!network) {
      lines.push(`- **${LABELS[name]}:** not set up. The secret ${SECRET_NAMES[name]} is not set.`);
      continue;
    }
    try {
      lines.push(`- **${LABELS[name]}:** the token works, for ${await network.verify()}`);
    } catch (error) {
      failed.push(LABELS[name]);
      lines.push(`- **${LABELS[name]}:** the token does not work. ${message(error)}`);
    }
  }
  summary(lines.join('\n'));
  output('summary', failed.length ? `Token check FAILED for ${failed.join(', ')}` : 'Token check passed');
  output('notify', failed.length ? 'true' : 'false');
  return failed.length === 0;
}

async function main(argv: string[]): Promise<number> {
  const [mode = 'post', ...rest] = argv;
  const late = rest.includes('--late');
  const only = rest.find((arg) => !arg.startsWith('--'));
  const accounts = loadAccounts();

  if (mode === 'check') return (await check(networksFromEnv(accounts, process.env))) ? 0 : 1;

  let posts = loadPosts(accounts);
  if (only) {
    posts = posts.filter((post) => post.name === only);
    if (!posts.length) throw new Error(`There is no social/posts/${only}.yml`);
  }
  if (mode === 'preview') {
    preview(posts, accounts);
    return 0;
  }
  if (mode !== 'post') throw new Error(`Unknown mode "${mode}". Use post, check, or preview.`);
  if (late && !only) throw new Error('--late needs the name of one post');

  const state = parseState(fs.existsSync(STATE_FILE) ? fs.readFileSync(STATE_FILE, 'utf8') : undefined);
  const before = JSON.stringify(state);
  const networks = networksFromEnv(accounts, process.env);
  const reports: PostReport[] = [];
  let notify = false;
  for (const post of posts) {
    const key = stateKey(post.name, post.postAtText);
    // A run by hand for one post looks at it again, settled or not.
    if (state.settled.includes(key) && !only) continue;
    const report = await publish(post, { accounts, networks, late });
    reports.push(report);
    if (report.finished) {
      if (!state.settled.includes(key)) state.settled.push(key);
      delete state.tries[key];
    } else if (hasFailure(report)) {
      const tries = (state.tries[key] ?? 0) + 1;
      state.tries[key] = tries;
      if (tries >= MAX_TRIES && !only) {
        state.settled.push(key);
        delete state.tries[key];
        report.gaveUp = true;
      }
      // Say so the first time and the last, not at every try in between.
      if (tries === 1 || report.gaveUp || only) notify = true;
    }
    if (hasPosted(report)) notify = true;
  }
  const stateChanged = JSON.stringify(state) !== before;
  if (stateChanged) {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  }

  const acted = reports.filter((report) => !report.note || report.noteIsFailure);
  const failed = reports.some(hasFailure);
  summary(reports.length ? markdownReport(reports) : 'No post needed anything.');
  output('summary', summarize(acted.length ? acted : reports) || 'No post needed anything');
  output('notify', notify ? 'true' : 'false');
  output('posted', reports.some(hasPosted) ? 'true' : 'false');
  output('state_changed', stateChanged ? 'true' : 'false');
  return failed ? 1 : 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(message(error));
      output('summary', message(error).split('\n')[0]);
      output('notify', 'true');
      process.exit(1);
    }
  );
}
