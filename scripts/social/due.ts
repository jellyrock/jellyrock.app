// The workflow's first step: is any post due? Prints `due=true` or `due=false` (to
// $GITHUB_OUTPUT too), so a run with nothing to do stops before installing anything.
//
//   node scripts/social/due.ts
//
// It reads only each file's `post_at` line, and `late_window_hours`, `post_time`, and `time_zone`
// from social/accounts.yml. A
// post file without a readable `post_at` counts as due, so the full run reports what is wrong
// with it.
import fs from 'node:fs';
import path from 'node:path';
import {
  ACCOUNTS_FILE,
  POSTS_DIR,
  STATE_FILE,
  parseState,
  postState,
  readLateWindowHours,
  readPostAt,
  readPostDefaults,
  stateKey,
} from './schedule.ts';
import type { PostDefaults } from './schedule.ts';

const readIfThere = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);

/** The posts a full run should look at now: due, and not settled by an earlier run. */
export function anyDue(
  postsDir: string,
  stateFile: string,
  now: number,
  lateWindowMs: number,
  defaults: PostDefaults = {}
): string[] {
  if (!fs.existsSync(postsDir)) return [];
  const settled = new Set(parseState(readIfThere(stateFile)).settled);
  const due: string[] = [];
  for (const file of fs.readdirSync(postsDir).sort()) {
    if (!file.endsWith('.yml')) continue;
    const name = file.replace(/\.yml$/, '');
    const postAt = readPostAt(fs.readFileSync(path.join(postsDir, file), 'utf8'), defaults);
    if (!postAt) due.push(name);
    else if (!settled.has(stateKey(name, postAt.text)) && postState(postAt.time, now, lateWindowMs) === 'due')
      due.push(name);
  }
  return due;
}

if (import.meta.main) {
  const accountsText = readIfThere(ACCOUNTS_FILE) ?? '';
  const hours = readLateWindowHours(accountsText);
  const due = anyDue(POSTS_DIR, STATE_FILE, Date.now(), hours * 60 * 60 * 1000, readPostDefaults(accountsText));
  console.log(due.length ? `Due: ${due.join(', ')}` : 'No post is due.');
  console.log(`due=${due.length > 0}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `due=${due.length > 0}\n`);
}
