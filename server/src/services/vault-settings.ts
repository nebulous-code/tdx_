// services/vault-settings.ts — each user's ignore rules (docs/IGNORE_RULES.md) and the server's
// history size cap. The rules are stored with the user (users.ignore_rules, a JSON array kept in
// order) and decide what tdx leaves alone in that user's notes: the scan, the folders and the
// history. The size cap is one setting for the server, in backup_config.vault_ignore_rules, and
// only affects history.

import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { DB } from '../db.js';
import { cleanGlobs, countPerRule, makeMatcher, readGlobs } from '../ignore-rules.js';
import { vaultRoot } from '../vault.js';
import { countHiddenNotes, scanVault } from './notes.js';

const PREVIEW_CAP = 500;

export interface IgnoreSettings {
  globs: string[];
  maxBytes: number | null;
  hiddenNotes: number; // archived notes whose files are still there, left alone by the rules
}

export function parseMaxBytes(raw: string | null | undefined): number | null {
  try {
    const m = JSON.parse(raw ?? 'null')?.maxBytes;
    return typeof m === 'number' && m > 0 ? Math.floor(m) : null;
  } catch {
    return null;
  }
}

function readMaxBytes(app: FastifyInstance): number | null {
  return parseMaxBytes(app.backups.getConfig().vault_ignore_rules);
}

export async function readIgnoreSettings(
  app: FastifyInstance,
  owner: string,
): Promise<IgnoreSettings> {
  const globs = await readGlobs(app.db, owner);
  return {
    globs,
    maxBytes: readMaxBytes(app),
    hiddenNotes: await countHiddenNotes(app.db, owner, makeMatcher(globs)),
  };
}

export class NotAdminError extends Error {
  constructor() {
    super('only an admin can change the size cap');
  }
}

// Saves the user's list, and the size cap if it was sent and changed (an admin's call only).
// Then a scan, so notes the new rules cover leave tdx now, and the history's exclude file, so
// the next snapshot follows the rules.
export async function writeIgnoreSettings(
  app: FastifyInstance,
  owner: string,
  isAdmin: boolean,
  input: { globs: string[]; maxBytes?: number | null },
): Promise<IgnoreSettings> {
  if (input.maxBytes !== undefined) {
    const maxBytes =
      typeof input.maxBytes === 'number' && input.maxBytes > 0 ? Math.floor(input.maxBytes) : null;
    if (maxBytes !== readMaxBytes(app)) {
      if (!isAdmin) throw new NotAdminError();
      app.backups.updateConfig({ vault_ignore_rules: JSON.stringify({ maxBytes }) });
    }
  }
  await app.db
    .updateTable('users')
    .set({ ignore_rules: JSON.stringify(cleanGlobs(input.globs)) })
    .where('id', '=', owner)
    .execute();
  await scanVault(app.db, owner, 'incremental');
  app.vaultGit.writeExclude();
  app.vaultGit.scheduleSnapshot();
  return readIgnoreSettings(app, owner);
}

// ---- preview ------------------------------------------------------------
export interface IgnorePreview {
  notes: number; // notes in tdx now that the rules would take out
  folders: number; // folders in tdx now that the rules would hide
  rules: { pattern: string; matches: number }[]; // a rule matching nothing is worth a look
  paths: string[]; // what the rules leave alone: a folder once, not everything in it
  truncated: boolean;
}

// Everything in the owner's notes the scan could see (no dotfiles, no symlinks), ignored or not.
function everything(owner: string): { rel: string; isDir: boolean }[] {
  const root = vaultRoot(owner);
  const out: { rel: string; isDir: boolean }[] = [];
  const walk = (rel: string) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        out.push({ rel: p, isDir: true });
        walk(p);
      } else if (ent.isFile()) out.push({ rel: p, isDir: false });
    }
  };
  walk('');
  return out;
}

export async function previewIgnore(
  db: DB,
  owner: string,
  input: { globs: string[] },
): Promise<IgnorePreview> {
  const globs = cleanGlobs(input.globs);
  const m = makeMatcher(globs);
  const all = everything(owner);

  const paths: string[] = [];
  for (const p of all) {
    // only the outermost: a folder stands for everything in it
    const parent = p.rel.includes('/') ? p.rel.slice(0, p.rel.lastIndexOf('/')) : '';
    if (!m.ignores(p.rel, p.isDir) || (parent && m.ignores(parent, true))) continue;
    paths.push(p.isDir ? `${p.rel}/` : p.rel);
  }

  const notes = await db
    .selectFrom('notes')
    .select('path')
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  const folders = await db
    .selectFrom('folders')
    .select('path')
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .execute();

  const counts = countPerRule(globs, all);
  return {
    notes: notes.filter((n) => m.ignores(n.path, false)).length,
    folders: folders.filter((f) => m.ignores(f.path, true)).length,
    rules: globs.map((pattern, i) => ({ pattern, matches: counts[i] })),
    paths: paths.slice(0, PREVIEW_CAP),
    truncated: paths.length > PREVIEW_CAP,
  };
}
