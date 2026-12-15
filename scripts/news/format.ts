// The fixed lines every release News post carries (README: News). The unit tests run
// newsFormatProblems() on every post in src/content/news/, so `npm run check` fails a post that
// drops or rewords one.
import fs from 'node:fs';
import path from 'node:path';

export const NEWS_DIR = 'src/content/news';

/** A release post is named for its version, written in full: v3.6.1.md. */
export const RELEASE_NAME = /^v\d+\.\d+\.\d+$/;

/** The second paragraph: who JellyRock is for, and where to get it. */
export const OPENING =
  "New to JellyRock? It's an open source Jellyfin client for Roku. [Install it on your Roku](/install/).";

/** The paragraph just before the support lines, alone: feature guides go in their own sections. */
export const releaseNotesLine = (version: string) =>
  `The [${version} release notes](https://github.com/jellyrock/jellyrock/releases/tag/${version}) list every change.`;

/** The last two paragraphs. */
export const SUPPORT = [
  "I build JellyRock on my own, in my spare time. If it's earned a spot on your home screen, here's how to say thanks.",
  '[Support JellyRock](/donate/)',
];

/** The body's paragraphs: the text after the front matter, split at blank lines. */
function paragraphs(text: string): string[] {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  return body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
}

/** What is missing or out of place in a release post. An empty list means it passes. */
export function newsFormatProblems(name: string, text: string): string[] {
  if (!RELEASE_NAME.test(name)) return [];
  const blocks = paragraphs(text);
  const problems: string[] = [];
  if (blocks[1] !== OPENING) problems.push(`the second paragraph must be, word for word: ${OPENING}`);
  const notes = releaseNotesLine(name);
  const tail = blocks.slice(-3);
  if (tail[0] !== notes)
    problems.push(`the paragraph before the support lines must be, alone and word for word: ${notes}`);
  if (tail[1] !== SUPPORT[0] || tail[2] !== SUPPORT[1])
    problems.push(`the post must end with these two paragraphs, word for word: ${SUPPORT.join(' / ')}`);
  return problems;
}

/** Every post in src/content/news/, by name (the file name without .md). */
export function readNewsPosts(dir = NEWS_DIR): { name: string; text: string }[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => ({ name: file.replace(/\.md$/, ''), text: fs.readFileSync(path.join(dir, file), 'utf8') }));
}
