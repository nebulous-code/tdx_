// services/folders.ts — note "folders" = managed vault subdirs. The on-disk dir is
// where a folder's notes live; this row shadows it with icon/color. Identity is held
// in a hidden `.tdx-folder.json` marker inside the dir, so an external rename/move
// carries the folder's id + styling with it (the .obsidian precedent). Folders nest
// (parent_id) and `path` mirrors the dir relative to the owner's vault root.

import fs from 'node:fs';
import path from 'node:path';
import type { Updateable } from 'kysely';
import type { DB, FoldersTable } from '../db.js';
import { DEFAULT_GLYPH, coerceGlyph } from '../glyphs.js'; // a.9 — the picker is the source of truth
import { allocateReadableId, newId } from '../ids.js';
import { rowToFolder } from '../schemas.js';
import { type VaultProblem, abs, isUnder, problemText, vaultLocked, vaultRoot } from '../vault.js';
import { checkIfMatch } from './concurrency.js';

const MARKER = '.tdx-folder.json';

// one path segment: strip filesystem-illegal chars (no slashes → single level)
function sanitizeSeg(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|#^[\]]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 120) || 'untitled'
  );
}

interface Marker {
  id: string;
  color: string;
  glyph: string;
}
function readMarker(owner: string, relDir: string): Marker | null {
  try {
    const m = JSON.parse(fs.readFileSync(abs(owner, path.join(relDir, MARKER)), 'utf8'));
    return m && typeof m.id === 'string' ? m : null;
  } catch {
    return null;
  }
}
function writeMarker(owner: string, relDir: string, m: Marker): void {
  fs.mkdirSync(abs(owner, relDir), { recursive: true });
  fs.writeFileSync(abs(owner, path.join(relDir, MARKER)), `${JSON.stringify(m, null, 2)}\n`);
}

// first free dir segment under a parent (Name, Name 2, …) — avoids dir collisions
function uniqueSeg(owner: string, baseRel: string, seg: string): string {
  for (let n = 1; ; n++) {
    const cand = n === 1 ? seg : `${seg} ${n}`;
    const rel = baseRel ? path.join(baseRel, cand) : cand;
    if (!fs.existsSync(abs(owner, rel))) return cand;
  }
}

// `archived` = its directory is gone. The row is kept, unseen, so the color and icon are still
// there if the directory comes back (see reconcileFolders).
export async function listFolders(db: DB, owner: string) {
  const rows = await db
    .selectFrom('folders')
    .selectAll()
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .orderBy('position')
    .orderBy('id')
    .execute();
  return rows.map(rowToFolder);
}

export async function getFolder(db: DB, owner: string, id: string) {
  const row = await db
    .selectFrom('folders')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .executeTakeFirst();
  return row ? rowToFolder(row) : null;
}

export interface FolderCreateInput {
  id?: string;
  name: string;
  parentId?: string | null;
  color?: string;
  glyph?: string;
  collapsed?: boolean;
  position?: number;
}
export interface FolderPatch {
  name?: string;
  parentId?: string | null;
  color?: string;
  glyph?: string;
  collapsed?: boolean;
  position?: number;
}

async function createFolderUnlocked(db: DB, owner: string, input: FolderCreateInput) {
  vaultRoot(owner);
  const id = input.id ?? newId();
  const now = new Date().toISOString();
  const color = input.color ?? '#ffb000';
  const glyph = input.glyph ?? DEFAULT_GLYPH.folder; // schema-validated on the way in (a.9)
  let baseRel = '';
  if (input.parentId) {
    const parent = await db
      .selectFrom('folders')
      .select('path')
      .where('id', '=', input.parentId)
      .where('owner_id', '=', owner)
      .executeTakeFirst();
    baseRel = parent?.path ?? '';
  }
  const seg = uniqueSeg(owner, baseRel, sanitizeSeg(input.name));
  const relDir = baseRel ? path.join(baseRel, seg) : seg;
  writeMarker(owner, relDir, { id, color, glyph });
  const m = await db
    .selectFrom('folders')
    .select((eb) => eb.fn.max('position').as('m'))
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  await db
    .insertInto('folders')
    .values({
      id,
      owner_id: owner,
      parent_id: input.parentId ?? null,
      name: input.name,
      path: relDir,
      color,
      glyph,
      collapsed: input.collapsed ? 1 : 0,
      position: input.position ?? Number(m?.m ?? 0) + 1,
      archived: 0,
      created_at: now,
      updated_at: now,
      readable_id: await allocateReadableId(db, owner, 'folder'),
    })
    .execute();
  return (await getFolder(db, owner, id))!;
}
export const createFolder = vaultLocked(createFolderUnlocked);

// Move a folder's dir from oldRel → newRel on disk and re-prefix every descendant
// folder + note path in the DB (the dir move already relocated the files).
async function moveSubtreePaths(db: DB, owner: string, oldRel: string, newRel: string) {
  if (oldRel === newRel) return;
  fs.renameSync(abs(owner, oldRel), abs(owner, newRel));
  const reprefix = (p: string) => (p === oldRel ? newRel : newRel + p.slice(oldRel.length));
  const folders = await db
    .selectFrom('folders')
    .select(['id', 'path'])
    .where('owner_id', '=', owner)
    .execute();
  for (const f of folders) {
    if (f.path === oldRel || f.path.startsWith(`${oldRel}/`)) {
      await db
        .updateTable('folders')
        .set({ path: reprefix(f.path) })
        .where('id', '=', f.id)
        .execute();
    }
  }
  const notes = await db
    .selectFrom('notes')
    .select(['id', 'path'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  for (const n of notes) {
    if (n.path.startsWith(`${oldRel}/`)) {
      await db
        .updateTable('notes')
        .set({ path: reprefix(n.path) })
        .where('id', '=', n.id)
        .execute();
    }
  }
}

async function updateFolderUnlocked(
  db: DB,
  owner: string,
  id: string,
  patch: FolderPatch,
  ifMatch?: string,
) {
  const row = await db
    .selectFrom('folders')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .executeTakeFirst();
  if (!row) return null;
  checkIfMatch(ifMatch, row.updated_at);

  // a name or parent change relocates the dir on disk + re-paths the subtree
  const renaming = patch.name !== undefined && sanitizeSeg(patch.name) !== path.basename(row.path);
  const reparenting = patch.parentId !== undefined && (patch.parentId ?? null) !== row.parent_id;
  let newPath = row.path;
  if (renaming || reparenting) {
    let baseRel = '';
    const parentId = patch.parentId !== undefined ? patch.parentId : row.parent_id;
    if (parentId) {
      const parent = await db
        .selectFrom('folders')
        .select('path')
        .where('id', '=', parentId)
        .where('owner_id', '=', owner)
        .executeTakeFirst();
      baseRel = parent?.path ?? '';
    }
    const seg = uniqueSeg(owner, baseRel, sanitizeSeg(patch.name ?? row.name));
    newPath = baseRel ? path.join(baseRel, seg) : seg;
    await moveSubtreePaths(db, owner, row.path, newPath);
  }

  const set: Updateable<FoldersTable> = { updated_at: new Date().toISOString(), path: newPath };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.parentId !== undefined) set.parent_id = patch.parentId;
  if (patch.color !== undefined) set.color = patch.color;
  if (patch.glyph !== undefined) set.glyph = patch.glyph;
  if (patch.collapsed !== undefined) set.collapsed = patch.collapsed ? 1 : 0;
  if (patch.position !== undefined) set.position = patch.position;
  await db
    .updateTable('folders')
    .set(set)
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .execute();

  // keep the on-disk marker's styling in step
  const fresh = (await getFolder(db, owner, id))!;
  writeMarker(owner, fresh.path, { id, color: fresh.color, glyph: fresh.glyph });
  return fresh;
}
export const updateFolder = vaultLocked(updateFolderUnlocked);

// Anything in the directory besides tdx's marker and what file managers leave behind. The rows
// don't know about images, copies, or a note that has no id yet, and deleting removes it all.
function holdsFiles(owner: string, relDir: string): boolean {
  const litter = new Set([MARKER, '.DS_Store', 'Thumbs.db']);
  try {
    return fs.readdirSync(abs(owner, relDir)).some((f) => !litter.has(f));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'; // can't look → don't delete
  }
}

// Delete an EMPTY folder — removes the dir + marker + row.
// Returns 'not-empty' if it still holds anything (caller → 409).
async function deleteFolderUnlocked(
  db: DB,
  owner: string,
  id: string,
): Promise<boolean | 'not-empty'> {
  const row = await db
    .selectFrom('folders')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .executeTakeFirst();
  if (!row) return false;
  const sub = await db
    .selectFrom('folders')
    .select('id')
    .where('owner_id', '=', owner)
    .where('parent_id', '=', id)
    .where('archived', '=', 0)
    .executeTakeFirst();
  const note = await db
    .selectFrom('notes')
    .select('id')
    .where('owner_id', '=', owner)
    .where('folder_id', '=', id)
    .where('tombstoned', '=', 0)
    .executeTakeFirst();
  if (sub || note || holdsFiles(owner, row.path)) return 'not-empty';
  try {
    fs.rmSync(abs(owner, row.path), { recursive: true, force: true });
  } catch {
    /* dir already gone */
  }
  await db.deleteFrom('folders').where('id', '=', id).where('owner_id', '=', owner).execute();
  return true;
}
export const deleteFolder = vaultLocked(deleteFolderUnlocked);

// Reconcile folder ROWS from the vault dirs, and set each note's folder_id from its path's dir.
// The id in a dir's marker says which folder it is, so a known id at a new path is a rename.
// Called by scanVault after files are indexed. `unreadable` dirs couldn't be listed, so folders
// inside them are left as they are. Returns the folders whose marker couldn't be written.
export async function reconcileFolders(
  db: DB,
  owner: string,
  dirs: string[],
  unreadable: VaultProblem[],
): Promise<VaultProblem[]> {
  const problems: VaultProblem[] = [];
  // a marker that can't be written doesn't stop the scan: the folder is still known by its path
  const tryWriteMarker = (dir: string, m: Marker) => {
    try {
      writeMarker(owner, dir, m);
    } catch (err) {
      problems.push({ path: dir, error: problemText(err) });
    }
  };
  const now = new Date().toISOString();
  const rows = await db.selectFrom('folders').selectAll().where('owner_id', '=', owner).execute();
  const rowById = new Map(rows.map((r) => [r.id, r]));
  // the folder last known at a path: a live one before one whose dir had gone
  const rowByPath = new Map(
    [...rows].sort((a, b) => b.archived - a.archived).map((r) => [r.path, r]),
  );
  const markers = new Map(dirs.map((d) => [d, readMarker(owner, d)]));

  // 1. which folder each dir is
  const ids = new Map<string, string>();
  const styles = new Map<string, { color: string; glyph: string }>(); // for new rows
  const mint = (dir: string) => {
    const m = markers.get(dir);
    const id = newId();
    const color = m?.color ?? '#ffb000';
    // COERCE, don't trust: .tdx-folder.json lives in the user's own vault, so its glyph never
    // passed through a request schema. Anything not in the picker's list becomes the default,
    // or a hand-edited marker could smuggle a glyph past the a.9 lock.
    const glyph = coerceGlyph(m?.glyph, DEFAULT_GLYPH.folder);
    tryWriteMarker(dir, { id, color, glyph });
    ids.set(dir, id);
    styles.set(dir, { color, glyph });
  };
  const dirsById = new Map<string, string[]>();
  for (const [dir, m] of markers) if (m) dirsById.set(m.id, [...(dirsById.get(m.id) ?? []), dir]);
  for (const [id, withId] of dirsById) {
    const row = rowById.get(id);
    let original: string | null;
    if (row && (withId.includes(row.path) || isUnder(unreadable, row.path))) original = row.path;
    else if (row || !(await ownedByAnother(db, owner, id))) original = withId[0];
    else original = null;
    // the rest are copies made outside tdx, marker and all: each becomes its own folder
    for (const dir of withId) {
      if (dir !== original) {
        mint(dir);
        continue;
      }
      const m = markers.get(dir)!;
      ids.set(dir, id);
      styles.set(dir, {
        color: m.color ?? '#ffb000',
        glyph: coerceGlyph(m.glyph, DEFAULT_GLYPH.folder),
      });
    }
  }
  const taken = new Set(ids.values());
  for (const [dir, m] of markers) {
    if (m || isUnder(unreadable, dir)) continue;
    // A known folder whose marker is gone (a sync client that skips dotfiles downloaded the
    // space again) gets it back from the row, or a later outside rename would lose its styling.
    // Not if another dir carries the id: that dir is this folder, renamed, and this one is new.
    // An unreadable marker isn't missing, so it's left alone.
    const row = rowByPath.get(dir);
    if (!row || taken.has(row.id)) {
      mint(dir);
      continue;
    }
    ids.set(dir, row.id);
    if (!fs.existsSync(abs(owner, path.join(dir, MARKER))))
      tryWriteMarker(dir, { id: row.id, color: row.color, glyph: row.glyph });
  }

  // 2. the rows. First release every path that's changing hands, because a live folder owns its
  // path: two folders may have swapped names. A folder with no dir left stays archived.
  const dirOf = new Map([...ids].map(([dir, id]) => [id, dir]));
  for (const r of rows) {
    if (r.archived || dirOf.get(r.id) === r.path || isUnder(unreadable, r.path)) continue;
    await db
      .updateTable('folders')
      .set({ archived: 1, updated_at: now })
      .where('id', '=', r.id)
      .execute();
  }
  let position = Math.max(0, ...rows.map((r) => r.position));
  for (const dir of dirs) {
    const id = ids.get(dir);
    if (!id) continue; // couldn't be listed
    const parentId = ids.get(path.dirname(dir)) ?? null;
    const row = rowById.get(id);
    if (!row) {
      await db
        .insertInto('folders')
        .values({
          id,
          owner_id: owner,
          parent_id: parentId,
          name: path.basename(dir),
          path: dir,
          ...styles.get(dir)!,
          collapsed: 0,
          position: ++position,
          archived: 0,
          created_at: now,
          updated_at: now,
          readable_id: await allocateReadableId(db, owner, 'folder'),
        })
        .execute();
    } else if (row.path !== dir || row.parent_id !== parentId || row.archived) {
      // the name can hold characters a dir can't, so it only changes when the dir's does
      const renamed = path.basename(row.path) !== path.basename(dir);
      await db
        .updateTable('folders')
        .set({
          path: dir,
          parent_id: parentId,
          name: renamed ? path.basename(dir) : row.name,
          archived: 0,
          updated_at: now,
        })
        .where('id', '=', id)
        .execute();
    }
  }

  // set folder_id on each live note from its path's directory
  const notes = await db
    .selectFrom('notes')
    .select(['id', 'path', 'folder_id'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  for (const n of notes) {
    const dir = path.dirname(n.path);
    if (isUnder(unreadable, dir)) continue;
    const fid = ids.get(dir) ?? null;
    if (fid !== n.folder_id) {
      await db.updateTable('notes').set({ folder_id: fid }).where('id', '=', n.id).execute();
    }
  }
  return problems;
}

// folder ids are unique across users, so a marker copied from another user's vault can't be used
async function ownedByAnother(db: DB, owner: string, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('folders')
    .select('id')
    .where('id', '=', id)
    .where('owner_id', '!=', owner)
    .executeTakeFirst();
  return !!row;
}
