// vault.ts — the notes vault. Note *content* lives as raw .md files here; the DB
// only shadows them. App-managed: dirs created on boot if missing. Overridable via
// VAULT_DIR (read lazily so tests can point at a temp dir before the first scan).
//
// Multi-tenant: each owner gets their OWN subdir (vault/<owner_id>/). All paths must
// go through abs(owner, …), which also asserts the resolved path stays inside that
// owner's root — defense-in-depth against a `..`/traversal path slipping through.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Matcher } from './ignore-rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// the shared base dir holding every owner's vault subdir. Resolved to an ABSOLUTE
// path so a relative VAULT_DIR (e.g. `data/vault` in dev) still satisfies abs()'s
// within-root check (which compares the resolved-absolute candidate against root).
export function vaultBase(): string {
  const dir = path.resolve(process.env.VAULT_DIR || path.join(__dirname, '..', 'data', 'vault'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// one owner's vault root
export function vaultRoot(owner: string): string {
  const dir = path.join(vaultBase(), owner);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Everything that changes an owner's vault (a scan, a note or folder write) runs one at a time.
// Each is several steps over a file and its rows, and scans start on their own: one landing
// between another's steps could index a note twice, or claim a folder being created.
// Not re-entrant: a locked function must not call another locked one.
const queues = new Map<string, Promise<unknown>>();
export function withVaultLock<T>(owner: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(owner) ?? Promise.resolve()).then(fn);
  queues.set(
    owner,
    run.catch(() => undefined), // a failure must not block whatever is next
  );
  return run;
}
export function vaultLocked<D, A extends unknown[], R>(
  fn: (db: D, owner: string, ...args: A) => Promise<R>,
): (db: D, owner: string, ...args: A) => Promise<R> {
  return (db, owner, ...args) => withVaultLock(owner, () => fn(db, owner, ...args));
}

// absolute path for an owner-relative note path, asserted to stay within the owner's root
export function abs(owner: string, relPath: string): string {
  const root = vaultRoot(owner);
  const p = path.resolve(root, relPath);
  if (p !== root && !p.startsWith(root + path.sep)) {
    throw new Error(`vault path escapes its root: ${relPath}`);
  }
  return p;
}

export interface VaultProblem {
  path: string;
  error: string;
}
export interface VaultWalk {
  files: string[]; // every .md, relative to the owner's root
  dirs: string[]; // every subdir, parents before their children
  unreadable: VaultProblem[]; // couldn't be listed or opened: what's inside is unknown, not gone
}
// `ignored` is the owner's ignore rules: an ignored folder isn't entered, and an ignored note
// isn't listed, so the scan never sees either (docs/IGNORE_RULES.md).
export function walkVault(owner: string, ignored?: Matcher): VaultWalk {
  const root = vaultRoot(owner);
  const out: VaultWalk = { files: [], dirs: [], unreadable: [] };
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      // a dir can be listed without being enterable (read but no execute permission), and then
      // nothing in it can be looked at: not knowing is different from being gone
      fs.accessSync(path.join(root, rel), fs.constants.X_OK);
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (err) {
      if (!rel) throw err; // the vault itself: nothing can be said about any of it
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        out.unreadable.push({ path: rel, error: problemText(err) });
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue; // skip dotfiles/dirs (e.g. .obsidian)
      if (ent.isSymbolicLink()) continue; // don't follow symlinks out of the vault
      const p = path.join(rel, ent.name);
      const isNote = ent.isFile() && ent.name.endsWith('.md');
      if ((ent.isDirectory() || isNote) && ignored?.ignores(p, ent.isDirectory())) continue;
      // a name that isn't UTF-8 comes back altered, so the path leads nowhere
      if (ent.name.includes('\uFFFD') && !fs.existsSync(path.join(root, p))) {
        out.unreadable.push({ path: p, error: 'its name is not valid UTF-8' });
        continue;
      }
      if (ent.isDirectory()) {
        out.dirs.push(p);
        walk(p);
      } else if (isNote) out.files.push(p);
    }
  };
  walk('');
  return out;
}
export function isUnder(dirs: VaultProblem[], relPath: string): boolean {
  return dirs.some((d) => relPath === d.path || relPath.startsWith(`${d.path}/`));
}
export function problemText(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM') return 'permission denied';
  if (code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return 'its id belongs to a note of another user';
  return (err as Error).message;
}
