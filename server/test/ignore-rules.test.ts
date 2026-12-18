// ignore-rules.test.ts — the matcher (src/ignore-rules.ts) against git itself. The scan asks the
// matcher and the history asks git, through the rules rewritten for its exclude file, so the two
// have to agree on every path or a note could show in tdx with no history, or the reverse. For
// each rule list below, the files the matcher keeps (walking the way the scan does, not entering
// an ignored folder) must be exactly the files git would add.

import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { cleanGlobs, countPerRule, excludeLines, makeMatcher } from '../src/ignore-rules.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-ignore-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const OWNER = 'owner-a';
const OTHER = 'owner-b';

// folders are the ones that end in `/`; every file gets its folders made
const TREE = [
  'Inbox.md',
  'Marketing/plan.md',
  'Archive/old.md',
  'Archive',
  'archive/lower.md',
  'Novel.scriv/Files/Data/1/content.rtf',
  'Novel.scriv/Notes.md',
  'Projects/Novel Two.scriv/x.md',
  'Projects/Books/First/Overview.md',
  'Projects/Books/First/Cover/front.jpg',
  'Projects/Books/First/Cover/notes.md',
  'Projects/Books/First/Archive/2019.md',
  'Projects/Books/First/Marketing/ad.md',
  'Projects/Books/Series/Two/Cover/back.md',
  'Projects/Books/Series/Two/Draft one.md',
  'Projects/Books/Series/Two/manuscript.docx',
  'Projects/Books/keep.docx',
  'Projects/Books/_Templates/Note Template.md',
  'Projects/Published/Covers/c.md',
  'Projects/Published/Covers/sub/d.md',
  'Projects/Published/Coversheet.md',
  'Projects/Marketing/plan.md',
  'Notes/a.md',
  'Notes/keep.md',
  'Notes/deeper/b.md',
  'R&D/idea.md',
  'a b/c d.md',
  'tmp',
  'deep/tmp/x.md',
  'Cover/top.md',
  'cover/lower.md',
  'x1.md',
  'xy.md',
  'x10.md',
  '#notes.md',
  'Drafts/one.md',
  'Draft.md',
];

const RULE_LISTS: string[][] = [
  ['*.scriv/'],
  ['/Projects/Books/**/Cover/', '/Projects/Books/**/Archive/', '/Projects/Books/_Templates/'],
  ['*.docx', '!keep.docx'],
  ['Marketing/'],
  ['/Projects/Published/Covers/'],
  ['Notes/*.md', '!Notes/keep.md'],
  ['**/tmp', 'a b/'],
  ['Archive'],
  ['Archive/'],
  ['*.docx', '!*.docx'],
  ['/Projects/Books/*/', '!/Projects/Books/First/'],
  ['[Cc]over/', 'x?.md', 'Draft*'],
  ['cover/'],
  ['Projects/**', '!Projects/Books/'],
  ['\\#notes.md', 'R&D/'],
  ['/Inbox.md', 'Notes/deeper'],
  ['**/Cover/**'],
  // only notes from one space, then folders to leave alone completely
  [
    '/Projects/**',
    '!/Projects/**/',
    '!/Projects/**/*.md',
    '/Projects/Books/_Templates/',
    '/Projects/**/Archive/',
    '*.scriv/',
  ],
  ['*.md', '!*/'],
  ['*.md'],
  [],
];

function build(root: string): void {
  for (const rel of TREE) {
    const full = path.join(root, rel);
    if (rel.endsWith('/')) fs.mkdirSync(full, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if (!fs.existsSync(full)) fs.writeFileSync(full, rel);
    }
  }
}

// what the scan would see: every file, not entering an ignored folder
function walk(root: string, globs: string[]): string[] {
  const m = makeMatcher(globs);
  const out: string[] = [];
  const go = (rel: string) => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (m.ignores(p, ent.isDirectory())) continue;
      if (ent.isDirectory()) go(p);
      else out.push(p);
    }
  };
  go('');
  return out.sort();
}

// what git would add, with both owners' notes under one vault and only OWNER's rules
function gitKeeps(vault: string, globs: string[]): { mine: string[]; other: string[] } {
  const gitDir = path.join(tmp, `git-${Math.random().toString(36).slice(2)}`);
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: vault };
  execFileSync('git', ['init', '--quiet'], { env, cwd: vault });
  fs.writeFileSync(
    path.join(gitDir, 'info', 'exclude'),
    `${excludeLines(OWNER, globs).join('\n')}\n`,
  );
  const out = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], {
    env,
    cwd: vault,
  })
    .toString()
    .split('\0')
    .filter(Boolean);
  fs.rmSync(gitDir, { recursive: true, force: true });
  const under = (o: string) =>
    out
      .filter((p) => p.startsWith(`${o}/`))
      .map((p) => p.slice(o.length + 1))
      .sort();
  return { mine: under(OWNER), other: under(OTHER) };
}

test('the matcher and git agree on every path, for every rule list', () => {
  const vault = path.join(tmp, 'vault');
  build(path.join(vault, OWNER));
  build(path.join(vault, OTHER));
  const everything = walk(path.join(vault, OWNER), []);
  for (const globs of RULE_LISTS) {
    const ours = walk(path.join(vault, OWNER), globs);
    const git = gitKeeps(vault, globs);
    assert.deepStrictEqual(ours, git.mine, `rules ${JSON.stringify(globs)}`);
    // one user's rules leave every other user's notes alone
    assert.deepStrictEqual(
      git.other,
      everything,
      `rules ${JSON.stringify(globs)} reached ${OTHER}`,
    );
  }
});

test('the rule lists hide what they are meant to', () => {
  const root = path.join(tmp, 'vault', OWNER);
  const kept = (globs: string[]) => new Set(walk(root, globs));
  // anchored under one folder: the same names elsewhere are untouched
  const books = kept(RULE_LISTS[1]);
  assert.ok(!books.has('Projects/Books/First/Cover/notes.md'));
  assert.ok(!books.has('Projects/Books/Series/Two/Cover/back.md'));
  assert.ok(!books.has('Projects/Books/_Templates/Note Template.md'));
  assert.ok(books.has('Cover/top.md'));
  assert.ok(books.has('Archive/old.md'));
  assert.ok(books.has('Projects/Books/First/Overview.md'));
  // a bare folder name reaches everywhere, which is why the doc says to anchor
  const marketing = kept(['Marketing/']);
  assert.ok(!marketing.has('Marketing/plan.md'));
  assert.ok(!marketing.has('Projects/Marketing/plan.md'));
  // case counts
  const lower = kept(['cover/']);
  assert.ok(lower.has('Cover/top.md'));
  assert.ok(!lower.has('cover/lower.md'));
  // `!` brings a file back
  const docx = kept(['*.docx', '!keep.docx']);
  assert.ok(docx.has('Projects/Books/keep.docx'));
  assert.ok(!docx.has('Projects/Books/Series/Two/manuscript.docx'));
});

test('cleanGlobs keeps order and repeats, and drops blanks, comments and lone slashes', () => {
  assert.deepStrictEqual(
    cleanGlobs(['*.md', '', '  # note', '!keep.md', '*.md', '/', '!/', '  Notes/', 3, 'a\nb']),
    ['*.md', '!keep.md', '*.md', 'Notes/', 'a', 'b'],
  );
  assert.deepStrictEqual(cleanGlobs('*.md'), []);
});

test('excludeLines ties each pattern to the owner folder', () => {
  assert.deepStrictEqual(
    excludeLines('u1', ['*.scriv/', '/Top/', 'A/B', '!keep.md', '!/Top/x.md', '**/tmp']),
    ['/u1/**/*.scriv/', '/u1/Top/', '/u1/A/B', '!/u1/**/keep.md', '!/u1/Top/x.md', '/u1/**/tmp'],
  );
});

test('countPerRule counts each rule on its own, a folder once, and what a `!` rule brings back', () => {
  const paths = [
    { rel: 'Notes', isDir: true },
    { rel: 'Notes/a.md', isDir: false },
    { rel: 'Notes/keep.md', isDir: false },
    { rel: 'b.docx', isDir: false },
  ];
  assert.deepStrictEqual(
    countPerRule(['Notes/', '*.docx', 'Gone/', '!keep.md'], paths),
    [1, 1, 0, 0],
  );
  assert.deepStrictEqual(countPerRule(['*.md', '!keep.md'], paths), [2, 1]);
});
