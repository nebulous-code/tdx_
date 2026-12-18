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
import { IgnoredPathError, readMatcher, refuseIgnored } from '../ignore-rules.js';
import { rowToFolder } from '../schemas.js';
import { CantMoveError, isCrossMount, refuseMounts } from '../vault-mounts.js';
import { type VaultProblem, abs, isUnder, problemText, vaultLocked, vaultRoot } from '../vault.js';
import { checkIfMatch } from './concurrency.js';
import { catchUp } from './notes.js'; // a cycle, fine: only called at run time

const MARKER = '.tdx-folder.json';
const DEFAULT_COLOR = '#ffb000';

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
    if (!m || typeof m.id !== 'string') return null;
    // anyone can edit this file, and a color that isn't text would stop the whole scan
    return { ...m, color: typeof m.color === 'string' ? m.color : DEFAULT_COLOR };
  } catch {
    return null;
  }
}
// The dir must exist. Making it here would bring back one that was just renamed or deleted
// outside tdx, as an empty folder holding the id of the real one.
function writeMarker(owner: string, relDir: string, m: Marker): void {
  fs.writeFileSync(abs(owner, path.join(relDir, MARKER)), `${JSON.stringify(m, null, 2)}\n`);
}

// first free dir segment under a parent (Name, Name 2, …) — avoids dir collisions. `keep` is the
// folder's own current path, which never counts as one (as in uniqueFile in notes.ts)
function uniqueSeg(owner: string, baseRel: string, seg: string, keep?: string): string {
  for (let n = 1; ; n++) {
    const cand = n === 1 ? seg : `${seg} ${n}`;
    const rel = baseRel ? path.join(baseRel, cand) : cand;
    if (rel === keep || !fs.existsSync(abs(owner, rel))) return cand;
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

// The folder's row, with its path checked first: see currentRow in notes.ts.
// For callers that hold the vault lock.
export async function currentFolder(db: DB, owner: string, id: string) {
  const load = () =>
    db
      .selectFrom('folders')
      .selectAll()
      .where('id', '=', id)
      .where('owner_id', '=', owner)
      .where('archived', '=', 0)
      .executeTakeFirst();
  const row = await load();
  if (!row) return null;
  // no readable marker in a dir that's there = this folder, with its marker lost
  const found = readMarker(owner, row.path)?.id;
  if (found === id || (!found && fs.existsSync(abs(owner, row.path)))) return row;
  await catchUp(db, owner);
  return (await load()) ?? null;
}

// tdx is about to put a folder at a path that is free on disk. If a folder is still recorded
// there, its directory was deleted or moved outside tdx and no scan has seen it yet: catch up, so
// the path is free in the rows too, for the folder and for the notes that were inside it.
async function releasePath(db: DB, owner: string, relDir: string): Promise<void> {
  const recordedThere = async () =>
    (
      await db
        .selectFrom('folders')
        .select(['id', 'path'])
        .where('owner_id', '=', owner)
        .where('archived', '=', 0)
        .execute()
    ).filter((r) => r.path === relDir || r.path.startsWith(`${relDir}/`));
  if (!(await recordedThere()).length) return;
  await catchUp(db, owner);
  // only when catching up couldn't (the whole vault is empty)
  for (const r of await recordedThere())
    await db
      .updateTable('folders')
      .set({ archived: 1, updated_at: new Date().toISOString() })
      .where('id', '=', r.id)
      .execute();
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
  const color = input.color ?? DEFAULT_COLOR;
  const glyph = input.glyph ?? DEFAULT_GLYPH.folder; // schema-validated on the way in (a.9)
  let baseRel = '';
  if (input.parentId) {
    const parent = await currentFolder(db, owner, input.parentId);
    baseRel = parent?.path ?? '';
  }
  const seg = uniqueSeg(owner, baseRel, sanitizeSeg(input.name));
  const relDir = baseRel ? path.join(baseRel, seg) : seg;
  await refuseIgnored(db, owner, relDir, true);
  await releasePath(db, owner, relDir);
  fs.mkdirSync(abs(owner, relDir), { recursive: true });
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
      parent_id: input.parentId || null, // validation turns null into ''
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
  await releasePath(db, owner, newRel); // first: a scan after the move would see it half done
  try {
    fs.renameSync(abs(owner, oldRel), abs(owner, newRel));
  } catch (err) {
    if (!isCrossMount(err)) throw err;
    throw new CantMoveError(
      `"${path.basename(oldRel)}" can't be moved there, because that is a separate mount. tdx moves single notes between mounts, not folders.`,
    );
  }
  const reprefix = (p: string) => (p === oldRel ? newRel : newRel + p.slice(oldRel.length));
  const folders = await db
    .selectFrom('folders')
    .select(['id', 'path'])
    .where('owner_id', '=', owner)
    .where('archived', '=', 0) // one deleted earlier at this path isn't what is moving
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

// A folder can't be renamed or moved to where the owner's rules would hide it, or anything in it
// that tdx shows: the next scan would take those out of tdx.
async function refuseIgnoredSubtree(db: DB, owner: string, oldRel: string, newRel: string) {
  if (oldRel === newRel) return;
  const ignored = await readMatcher(db, owner);
  const moved = (p: string) => newRel + p.slice(oldRel.length);
  if (ignored.ignores(newRel, true)) throw new IgnoredPathError(newRel);
  const inside = (p: string) => p.startsWith(`${oldRel}/`);
  const folders = await db
    .selectFrom('folders')
    .select('path')
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .execute();
  for (const f of folders)
    if (inside(f.path) && ignored.ignores(moved(f.path), true))
      throw new IgnoredPathError(moved(f.path));
  const notes = await db
    .selectFrom('notes')
    .select('path')
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  for (const n of notes)
    if (inside(n.path) && ignored.ignores(moved(n.path), false))
      throw new IgnoredPathError(moved(n.path));
}

async function updateFolderUnlocked(
  db: DB,
  owner: string,
  id: string,
  patch: FolderPatch,
  ifMatch?: string,
) {
  // the new parent first: finding that it moved runs a scan, which can change this path too
  if (patch.parentId) await currentFolder(db, owner, patch.parentId);
  const row = await currentFolder(db, owner, id);
  if (!row) return null;
  checkIfMatch(ifMatch, row.updated_at);

  // a name or parent change relocates the dir on disk + re-paths the subtree
  const renaming = patch.name !== undefined && sanitizeSeg(patch.name) !== path.basename(row.path);
  // validation turns a null parentId into '', and older rows can hold one: both mean top level
  const parentId = (patch.parentId !== undefined ? patch.parentId : row.parent_id) || null;
  const reparenting = parentId !== (row.parent_id || null);
  let newPath = row.path;
  if (renaming || reparenting) {
    let baseRel = '';
    if (parentId) {
      const parent = await currentFolder(db, owner, parentId);
      baseRel = parent?.path ?? '';
    }
    const seg = uniqueSeg(owner, baseRel, sanitizeSeg(patch.name ?? row.name), row.path);
    newPath = baseRel ? path.join(baseRel, seg) : seg;
    if (newPath !== row.path) refuseMounts(owner, row.path);
    await refuseIgnoredSubtree(db, owner, row.path, newPath);
    await moveSubtreePaths(db, owner, row.path, newPath);
  }

  const set: Updateable<FoldersTable> = { updated_at: new Date().toISOString(), path: newPath };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.parentId !== undefined) set.parent_id = parentId;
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

  // keep the on-disk marker's styling in step (the dir can be gone, see writeMarker)
  const fresh = (await getFolder(db, owner, id))!;
  if (fs.existsSync(abs(owner, fresh.path)))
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
  const row = await currentFolder(db, owner, id);
  if (!row) return false;
  refuseMounts(owner, row.path);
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
  } catch (err) {
    // still there (`force` already allows for one that's gone), so the next scan would bring it back
    throw new CantMoveError(
      `"${row.name}" couldn't be deleted: ${problemText(err).split(', ')[0]}.`,
    );
  }
  await db.deleteFrom('folders').where('id', '=', id).where('owner_id', '=', owner).execute();
  return true;
}
export const deleteFolder = vaultLocked(deleteFolderUnlocked);

// Reconcile folder ROWS from the vault dirs, and set each note's folder_id from its path's dir.
// The id in a dir's marker says which folder it is, so a known id at a new path is a rename.
// Called by scanVault after files are indexed. `unreadable` dirs couldn't be listed, so folders
// inside them are left as they are. `noteFiles` are the note files the scan found. Returns the
// folders whose marker couldn't be written.
export async function reconcileFolders(
  db: DB,
  owner: string,
  walked: string[],
  unreadable: VaultProblem[],
  noteFiles: string[],
): Promise<VaultProblem[]> {
  // indexing takes a while, and a dir can be renamed or deleted in the meantime
  const present = walked.filter((d) => fs.existsSync(abs(owner, d)));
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
  const dirs = foldersToShow(owner, present, noteFiles, unreadable, rows);
  const markers = new Map(dirs.map((d) => [d, readMarker(owner, d)]));

  // 1. which folder each dir is
  const ids = new Map<string, string>();
  const styles = new Map<string, { color: string; glyph: string }>(); // for new rows
  const mint = (dir: string) => {
    const m = markers.get(dir);
    const id = newId();
    const color = m?.color ?? DEFAULT_COLOR;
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
        // a folder already known here stays that folder: the copy landed on it, or an earlier
        // scan gave it an id that couldn't be written to its marker
        const known = rowByPath.get(dir);
        if (known && !known.archived && !dirsById.has(known.id)) {
          tryWriteMarker(dir, { id: known.id, color: known.color, glyph: known.glyph });
          ids.set(dir, known.id);
        } else mint(dir);
        continue;
      }
      const m = markers.get(dir)!;
      ids.set(dir, id);
      styles.set(dir, {
        color: m.color,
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

// A folder with no note anywhere under it is left alone, like an ignored one: no row and no
// marker (docs/IGNORE_RULES.md, "Folders with no notes"). A synced space can hold many that only
// keep images or documents, and each would fill the sidebar. A folder tdx already knows stays,
// told by a row at its path or by its marker (which outlasts a rebuilt database), so one just made
// in tdx doesn't vanish before anything is put in it, and one deleted and synced back empty
// returns with its styling. One that can't be read, or holds
// something that can't, may hold notes. Every folder kept brings the folders above it.
function foldersToShow(
  owner: string,
  present: string[],
  notes: string[],
  unreadable: VaultProblem[],
  rows: { path: string }[],
): string[] {
  const keep = new Set<string>();
  const withParents = (dir: string) => {
    for (let d = dir; d && d !== '.' && !keep.has(d); d = path.dirname(d)) keep.add(d);
  };
  for (const n of notes) withParents(path.dirname(n));
  const known = new Set(rows.map((r) => r.path));
  for (const d of present) {
    if (
      known.has(d) ||
      fs.existsSync(abs(owner, path.join(d, MARKER))) ||
      isUnder(unreadable, d) ||
      unreadable.some((u) => u.path.startsWith(`${d}/`))
    )
      withParents(d);
  }
  return present.filter((d) => keep.has(d));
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
