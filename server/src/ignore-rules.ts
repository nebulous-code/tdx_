// ignore-rules.ts — each user's ignore rules (docs/IGNORE_RULES.md): `.gitignore` patterns for
// what tdx leaves alone in their notes. The scan, the folder rules, the preview and the version
// history all ask this module, so they agree on every path. The matching itself is the vendored
// `ignore` package (src/vendor/README.md); a test holds it to `git check-ignore`.

import type { DB } from './db.js';
import ignore from './vendor/ignore.cjs';

export interface Matcher {
  // `rel` is relative to the owner's notes, with `/` between segments; `isDir` because a pattern
  // ending in `/` only matches a folder. A path under an ignored folder is ignored too.
  ignores(rel: string, isDir: boolean): boolean;
}

// A blank line or a comment means nothing to git, so neither is kept. Order is kept because a
// `!` line only undoes the lines above it, so the same lines in another order mean something else.
export function cleanGlobs(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((g): g is string => typeof g === 'string')
    .flatMap((g) => g.split(/\r?\n/))
    .map((g) => g.trimStart())
    .filter((g) => g.trim().length > 0 && !g.startsWith('#'))
    .filter((g) => g.replace(/^!/, '').replace(/\//g, '').trim().length > 0); // `/` alone names nothing
}

export function makeMatcher(globs: readonly string[]): Matcher {
  if (!globs.length) return { ignores: () => false };
  // case counts, as in git on Linux (the package ignores case unless told otherwise)
  const ig = ignore({ ignoreCase: false }).add([...globs]);
  return {
    ignores(rel, isDir) {
      if (!rel) return false; // the notes folder itself
      return ig.ignores(isDir ? `${rel}/` : rel);
    },
  };
}

// For each rule, how many of the given paths it would leave alone on its own, counting a folder
// once rather than everything in it. A rule that counts nothing is worth pointing out: its folder
// may have been renamed, or the pattern mistyped. A `!` rule counts what it brings back from the
// rules above it (git can't bring anything back from inside a folder still left alone, and
// neither can this count).
export function countPerRule(
  globs: readonly string[],
  paths: readonly { rel: string; isDir: boolean }[],
): number[] {
  const outermost = (hit: (rel: string, isDir: boolean) => boolean) =>
    paths.filter((p) => {
      if (!hit(p.rel, p.isDir)) return false;
      const cut = p.rel.lastIndexOf('/');
      return cut < 0 || !hit(p.rel.slice(0, cut), true);
    }).length;
  return globs.map((g, i) => {
    if (!g.startsWith('!')) {
      const alone = makeMatcher([g]);
      return outermost((rel, isDir) => alone.ignores(rel, isDir));
    }
    const above = makeMatcher(globs.slice(0, i));
    const through = makeMatcher(globs.slice(0, i + 1));
    return outermost((rel, isDir) => above.ignores(rel, isDir) && !through.ignores(rel, isDir));
  });
}

// One user's rules as lines of the history's exclude file, which is read from the top of the
// whole vault, where each user's notes are one folder down. Each line is tied to that folder, so
// one user's rules never touch another's notes: an anchored pattern (a `/` at the start or in the
// middle) starts from `/<owner>/`, and any other matches at any depth under it.
export function excludeLines(owner: string, globs: readonly string[]): string[] {
  return globs.map((line) => {
    const negative = line.startsWith('!');
    let p = negative ? line.slice(1) : line;
    const body = p.replace(/\/+$/, ''); // a trailing `/` only says "a folder"
    const anchored = body.includes('/');
    if (anchored) p = p.replace(/^\/+/, '');
    return `${negative ? '!' : ''}/${owner}/${anchored ? '' : '**/'}${p}`;
  });
}

export function parseGlobs(raw: string | null | undefined): string[] {
  try {
    return cleanGlobs(JSON.parse(raw ?? '[]'));
  } catch {
    return []; // malformed: nothing ignored rather than nothing shown
  }
}

export async function readGlobs(db: DB, owner: string): Promise<string[]> {
  const row = await db
    .selectFrom('users')
    .select('ignore_rules')
    .where('id', '=', owner)
    .executeTakeFirst();
  return parseGlobs(row?.ignore_rules);
}

export async function readMatcher(db: DB, owner: string): Promise<Matcher> {
  return makeMatcher(await readGlobs(db, owner));
}

// A note or folder tdx was asked to create, rename or move to a place its owner's rules cover.
// Refused, because the next scan would take it out of tdx again.
export class IgnoredPathError extends Error {
  constructor(rel: string) {
    super(
      `Your ignore rules cover "${rel.slice(rel.lastIndexOf('/') + 1)}", so tdx would hide it.`,
    );
  }
}

export async function refuseIgnored(
  db: DB,
  owner: string,
  rel: string,
  isDir: boolean,
): Promise<void> {
  if ((await readMatcher(db, owner)).ignores(rel, isDir)) throw new IgnoredPathError(rel);
}
