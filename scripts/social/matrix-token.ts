// Makes the Matrix token the social posts use, and stores it as the repository secret
// MATRIX_ACCESS_TOKEN without showing it (README: Posts on Mastodon, Bluesky, and Matrix).
// Run it once, from your own computer, signed in to the GitHub CLI:
//
//   node scripts/social/matrix-token.ts
//
// It asks for the Matrix account's user name and password, signs in, and hands the token
// straight to `gh secret set`. The password and the token are never printed or written to a file.
//
// Why a password sign-in: a token copied out of a Matrix app is tied to that app's session. On
// servers that run the Matrix Authentication Service (matrix.org since April 2025), such a token
// lasts minutes to hours, and the app keeps swapping it for a new one. A password sign-in that
// does not ask for a refresh token gets a session of its own, with a token that has no expiry.
// It works until that session is signed out.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { ACCOUNTS_FILE } from './schedule.ts';

const SECRET = 'MATRIX_ACCESS_TOKEN';
const DEFAULT_REPO = 'jellyrock/jellyrock.app';
const DEVICE_NAME = 'JellyRock release posts (GitHub Actions)';

/** What a sign-in answer means for an unattended job. */
export function judgeLogin(answer: unknown): { token: string } | { problem: string } {
  const body = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
  if (typeof body.access_token !== 'string' || !body.access_token) return { problem: 'the server sent no token' };
  if (body.expires_in_ms !== undefined || body.refresh_token !== undefined)
    return {
      problem:
        'the server gave this token an expiry, so it would stop working by itself. Nothing was stored. ' +
        "This server may not offer a lasting token for a password sign-in: check with the server's administrator.",
    };
  return { token: body.access_token };
}

/** The sign-in request. It leaves out `refresh_token`, which is what would make the token expire. */
export const loginBody = (user: string, password: string) => ({
  type: 'm.login.password',
  identifier: { type: 'm.id.user', user },
  password,
  initial_device_display_name: DEVICE_NAME,
});

/** `matrix:` settings from social/accounts.yml, read without a YAML library so this script runs
 * before `npm ci`. */
export function readMatrixSettings(accountsText: string): { homeserver?: string; room?: string } {
  const block = /^matrix:\s*\n((?:[ \t]+.*\n?)*)/m.exec(accountsText)?.[1] ?? '';
  const value = (key: string) => {
    const match = new RegExp(`^[ \\t]+${key}:[ \\t]*(?:'([^']*)'|"([^"]*)"|([^#\\s]+))`, 'm').exec(block);
    return (match?.[1] ?? match?.[2] ?? match?.[3])?.replace(/\/+$/, '');
  };
  return { homeserver: value('homeserver'), room: value('room') };
}

/** Reads a line from the terminal without showing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let answer = '';
    const done = (finish: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
      finish();
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done(() => resolve(answer));
        if (char === '\u0003') return done(() => reject(new Error('Stopped. Nothing was stored.')));
        if (char === '\u007f' || char === '\b') answer = answer.slice(0, -1);
        else if (char >= ' ') answer += char;
      }
    };
    stdin.on('data', onData);
  });
}

async function matrix(homeserver: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${homeserver}/_matrix/client/v3${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, body };
}

/** Hands the token to `gh secret set` on its standard input, so it is never an argument. */
function storeSecret(token: string, repo: string): Promise<boolean> {
  return new Promise((resolve) => {
    const gh = spawn('gh', ['secret', 'set', SECRET, '--repo', repo], { stdio: ['pipe', 'inherit', 'inherit'] });
    gh.on('error', () => resolve(false));
    gh.on('close', (code) => resolve(code === 0));
    gh.stdin.end(token);
  });
}

async function main(argv: string[]): Promise<number> {
  const repoFlag = argv.indexOf('--repo');
  const repo = repoFlag >= 0 ? argv[repoFlag + 1] : DEFAULT_REPO;
  if (!repo) throw new Error('--repo needs a repository, as in --repo owner/name');
  if (!process.stdin.isTTY)
    throw new Error('Run this in a terminal, so the password can be typed without being shown.');

  const settings = readMatrixSettings(fs.existsSync(ACCOUNTS_FILE) ? fs.readFileSync(ACCOUNTS_FILE, 'utf8') : '');
  if (!settings.homeserver)
    throw new Error(`${ACCOUNTS_FILE} has no matrix homeserver. Run this from the repository's top folder.`);
  const { homeserver, room } = settings;

  // Check the GitHub CLI before asking for anything, so a password is never typed for nothing.
  if (spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status !== 0)
    throw new Error(
      'The GitHub CLI is not installed or not signed in. Install it from https://cli.github.com, run `gh auth login`, then run this again.'
    );

  console.log(`This signs in to ${homeserver} and stores the token as the secret ${SECRET} in ${repo}.`);
  console.log(
    'Use the account that should post in the room. If its server is not the one above, change social/accounts.yml first.\n'
  );
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const user = (await prompt.question('Matrix user name (like jellyrockbot or @jellyrockbot:matrix.org): ')).trim();
  prompt.close();
  if (!user) throw new Error('No user name given. Nothing was stored.');
  const password = await askHidden('Password (not shown): ');
  if (!password) throw new Error('No password given. Nothing was stored.');

  const login = await matrix(homeserver, '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(loginBody(user, password)),
  });
  if (!login.ok) {
    const reason = typeof login.body.error === 'string' ? ` ${login.body.error}` : '';
    throw new Error(
      `The sign-in was refused (HTTP ${login.status}).${reason}\n` +
        'If the account signs in through another service and has no password, set a password in its account settings first.'
    );
  }
  const judged = judgeLogin(login.body);
  const token = typeof login.body.access_token === 'string' ? login.body.access_token : '';
  const authorized = { headers: { Authorization: `Bearer ${token}` } };
  if ('problem' in judged) {
    // Don't leave a session behind that nothing will use.
    if (token) await matrix(homeserver, '/logout', { method: 'POST', ...authorized }).catch(() => undefined);
    throw new Error(`Signed in, but ${judged.problem}`);
  }

  const userId = typeof login.body.user_id === 'string' ? login.body.user_id : user;
  if (!(await storeSecret(judged.token, repo))) {
    await matrix(homeserver, '/logout', { method: 'POST', ...authorized }).catch(() => undefined);
    throw new Error(
      `Signed in as ${userId}, but \`gh secret set\` failed, so the new session was signed out again. Nothing was stored.`
    );
  }
  console.log(`\nStored. ${SECRET} in ${repo} now holds a token for ${userId}.`);

  // Posting needs the account to be in the room. Say so now, not on release night.
  if (room) {
    const found = await matrix(homeserver, `/directory/room/${encodeURIComponent(room)}`, authorized);
    const joined = await matrix(homeserver, '/joined_rooms', authorized);
    const rooms = Array.isArray(joined.body.joined_rooms) ? joined.body.joined_rooms : [];
    if (found.ok && joined.ok && !rooms.includes(found.body.room_id))
      console.log(`Heads up: ${userId} is not in ${room} yet. Join the room with that account before the first post.`);
  }
  console.log(
    `The session shows in the account's device list as "${DEVICE_NAME}". Signing that session out ends the token.`
  );
  console.log('To test it: Actions > Social posts > Run workflow > mode "check".');
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`\n${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  );
}
