// The fixed lines of a release News post (scripts/news/format.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPENING, SUPPORT, newsFormatProblems, readNewsPosts, releaseNotesLine } from '../../scripts/news/format.ts';

const post = (...body: string[]) =>
  ['---', "title: 'JellyRock v9.9.9'", '---', '', ...body.flatMap((block) => [block, ''])].join('\n');

const GOOD = post(
  'JellyRock v9.9.9 is out.',
  OPENING,
  '## Something new',
  'A [guide](https://docs.example.test/guide/) goes in its section.',
  releaseNotesLine('v9.9.9'),
  ...SUPPORT
);

test('a release post with its three fixed lines passes', () => {
  assert.deepEqual(newsFormatProblems('v9.9.9', GOOD), []);
});

test('a post that is not a release has no fixed lines', () => {
  assert.deepEqual(newsFormatProblems('roadmap-2027', post('Plans.')), []);
});

test('each fixed line is checked, word for word and in its place', () => {
  assert.match(
    newsFormatProblems('v9.9.9', GOOD.replace(OPENING, 'New to JellyRock? Install it.')).join('\n'),
    /second paragraph/
  );
  assert.match(newsFormatProblems('v9.9.8', GOOD).join('\n'), /v9\.9\.8 release notes/);
  const shared = GOOD.replace(
    releaseNotesLine('v9.9.9'),
    `The [guide](https://docs.example.test/guide/) covers it, and ${releaseNotesLine('v9.9.9').replace('The [', 'the [')}`
  );
  assert.match(newsFormatProblems('v9.9.9', shared).join('\n'), /alone and word for word/);
  assert.match(newsFormatProblems('v9.9.9', GOOD.replace(`\n${SUPPORT[1]}\n`, '\n')).join('\n'), /must end with/);
});

test('every release post in src/content/news/ has its fixed lines', () => {
  const problems = readNewsPosts().flatMap(({ name, text }) =>
    newsFormatProblems(name, text).map((problem) => `src/content/news/${name}.md: ${problem}`)
  );
  assert.deepEqual(problems, []);
});
