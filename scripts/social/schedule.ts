// When a social post is due. No dependencies: the workflow's first step (due.ts) runs this before
// anything is installed, so most runs end in seconds.

/** A run takes a post this long before its time, then waits for the minute. It covers a start
 * that arrives a little early, for example from a server whose clock runs ahead. */
export const LEAD_MS = 10 * 60 * 1000;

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

/** What a post file's bare date means: that day, at this time, in this time zone. Both come from
 * social/accounts.yml (`post_time` and `time_zone`). */
export interface PostDefaults {
  postTime?: string;
  timeZone?: string;
}

const POST_AT_LINE =
  /^post_at:[ \t]*(['"]?)(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))?)\1[ \t]*(?:#.*)?$/m;

/** How far a time zone's clock is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(timeZone: string, instant: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - instant;
}

/** The instant a clock in `timeZone` shows `date` (2026-12-14) and `time` (21:00). Undefined when
 * the date, the time, or the zone is not a real one. */
export function zonedTime(date: string, time: string, timeZone: string): number | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!day || !clock) return undefined;
  const wall = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), Number(clock[1]), Number(clock[2]));
  // A day that does not exist, like February 31, rolls over into another month.
  if (new Date(wall).toISOString().slice(0, 10) !== date) return undefined;
  try {
    // Twice: the first guess can sit on the other side of a daylight saving change.
    const guess = wall - zoneOffset(timeZone, wall);
    return wall - zoneOffset(timeZone, guess);
  } catch {
    return undefined;
  }
}

/** The `post_at` of a post file, read from its own line. Either a date, as in 2026-12-14, which
 * means `postTime` that day in `timeZone`, or a date and time with an explicit offset, as in
 * 2026-12-14T21:00:00-05:00. Undefined when the line is missing or says anything else. */
export function readPostAt(fileText: string, defaults: PostDefaults = {}): { text: string; time: number } | undefined {
  const match = POST_AT_LINE.exec(fileText);
  if (!match) return undefined;
  const text = match[2];
  const time = text.includes('T')
    ? Date.parse(text)
    : defaults.postTime && defaults.timeZone
      ? zonedTime(text, defaults.postTime, defaults.timeZone)
      : undefined;
  return time === undefined || Number.isNaN(time) ? undefined : { text, time };
}

/** `post_time` and `time_zone` from social/accounts.yml, each read from its own line. */
export function readPostDefaults(accountsText: string): PostDefaults {
  const value = (key: string) =>
    new RegExp(`^${key}:[ \\t]*(['"]?)([^'"#\\s]+)\\1[ \\t]*(?:#.*)?$`, 'm').exec(accountsText)?.[2];
  return { postTime: value('post_time'), timeZone: value('time_zone') };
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
