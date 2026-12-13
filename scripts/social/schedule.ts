// When a social post is due. No dependencies: the workflow's first step (due.ts) runs this before
// anything is installed, so most runs end in seconds.

/** A run takes a post this long before its time, then waits for the minute. Longer than two of
 * the workflow's 30-minute cycles, so a post still goes out on time when GitHub starts one
 * scheduled run late or drops it. */
export const LEAD_MS = 65 * 60 * 1000;

/** Where the post files live, and where a run notes how far each post got. */
export const POSTS_DIR = 'social/posts';
export const STATE_FILE = '.social-state/state.json';

/** A post that keeps failing is tried this many times, then left for a person. */
export const MAX_TRIES = 6;

/** A post whose News page is still not live this long after its time counts as a failed try. */
export const NEWS_PAGE_GRACE_MS = 30 * 60 * 1000;
export const ACCOUNTS_FILE = 'social/accounts.yml';
export const DEFAULT_LATE_WINDOW_HOURS = 24;

/** A post file's name is its News post's name: v3.6.0.yml goes with /news/v3.6.0/. */
export const POST_NAME = /^[a-z0-9]+([.-][a-z0-9]+)*$/;

const POST_AT_LINE =
  /^post_at:[ \t]*(['"]?)(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))\1[ \t]*(?:#.*)?$/m;

/** The `post_at` of a post file, read from its own line: a date and time with an explicit offset,
 * as in 2026-12-14T21:00:00-05:00. Undefined when the line is missing or says anything else. */
export function readPostAt(fileText: string): { text: string; time: number } | undefined {
  const match = POST_AT_LINE.exec(fileText);
  if (!match) return undefined;
  const time = Date.parse(match[2]);
  return Number.isNaN(time) ? undefined : { text: match[2], time };
}

/** `late_window_hours` from social/accounts.yml, read from its own line. */
export function readLateWindowHours(accountsText: string): number {
  const match = /^late_window_hours:[ \t]*(\d+)[ \t]*(?:#.*)?$/m.exec(accountsText);
  return match ? Number(match[1]) : DEFAULT_LATE_WINDOW_HOURS;
}

export type PostState = 'upcoming' | 'due' | 'expired';

/** upcoming: its time is more than the lead away. due: from the lead before its time until the
 * late window ends. expired: later than that. */
export function postState(postAt: number, now: number, lateWindowMs: number): PostState {
  if (now < postAt - LEAD_MS) return 'upcoming';
  if (now > postAt + lateWindowMs) return 'expired';
  return 'due';
}

/**
 * What the runs remember between themselves, kept in the workflow's cache. It only saves work
 * and noise: losing it posts nothing twice, because every run looks at each account first.
 */
export interface State {
  /** Posts the runs are finished with: every account has the post, or the tries ran out. */
  settled: string[];
  /** Failed tries so far, for posts that are not settled. */
  tries: Record<string, number>;
}

/** How State names a post. It carries the time, so a post whose time is changed starts over. */
export const stateKey = (name: string, postAtText: string) => `${name} ${postAtText}`;

export function parseState(text: string | undefined): State {
  try {
    const raw = JSON.parse(text ?? '') as Partial<State>;
    return {
      settled: Array.isArray(raw.settled) ? raw.settled.filter((key) => typeof key === 'string') : [],
      tries: typeof raw.tries === 'object' && raw.tries !== null ? raw.tries : {},
    };
  } catch {
    return { settled: [], tries: {} };
  }
}
