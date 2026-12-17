// services/notes.ts — the note domain (D2 §4). Note CONTENT is the .md file on
// disk (the vault); these helpers keep the DB shadow (notes row + FTS index, and
// — wired in increment 3 — the file-derived link edges) in step. `scanFile` is the
// atom: read → parse → (writeback id) → upsert row → refresh FTS → reconcile links.
// The CRUD wrappers own the file (write it, then scan); `scanVault` (increment 2)
// drives `scanFile` over the whole vault for external edits.

import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'kysely';
import type { DB } from '../db.js';
import { allocateReadableId, newId } from '../ids.js';
import { type NoteJson, hashText, rowToNote } from '../schemas.js';
import type { VaultGit } from '../vault-git.js';
import { abs, vaultBase, vaultLocked, vaultRoot, withVaultLock } from '../vault.js';
import { checkIfMatch } from './concurrency.js';
import { reconcileFolders } from './folders.js';
import {
  type ExtractedLinks,
  editNoteText,
  extractLinks,
  injectFrontmatterId,
  parseNote,
  serializeNote,
  setFrontmatterId,
} from './markdown.js';
import { resolveReadable } from './readableIds.js';

// ---- FTS keyword index (derived, one row per note) -------------------------
async function refreshFts(
  db: DB,
  noteId: string,
  owner: string,
  title: string,
  body: string,
): Promise<void> {
  await sql`DELETE FROM notes_fts WHERE note_id = ${noteId}`.execute(db);
  await sql`INSERT INTO notes_fts (note_id, owner_id, title, body)
            VALUES (${noteId}, ${owner}, ${title}, ${body})`.execute(db);
}

// user text → a safe FTS5 MATCH expression: word-ish tokens, prefix-matched, AND-ed
function ftsQuery(q: string): string {
  return q
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}_]/gu, ''))
    .filter(Boolean)
    .map((t) => `${t}*`)
    .join(' ');
}

// ---- the scan atom ---------------------------------------------------------
// Index one vault file by its relative path. Returns the note, or null if the
// file is missing (scanVault turns that into a tombstone). Assigns + writes back
// a frontmatter id when the file lacks one.
// the folder row whose dir holds this note (null for a root-level note)
async function folderIdForPath(db: DB, owner: string, relPath: string): Promise<string | null> {
  const dir = path.dirname(relPath);
  if (dir === '.') return null;
  const row = await db
    .selectFrom('folders')
    .select('id')
    .where('owner_id', '=', owner)
    .where('path', '=', dir)
    .executeTakeFirst();
  return row?.id ?? null;
}

async function loadNoteLabels(db: DB, id: string): Promise<string[]> {
  return (
    await db
      .selectFrom('note_labels')
      .select('label_id')
      .where('note_id', '=', id)
      .orderBy('label_id')
      .execute()
  ).map((r) => r.label_id);
}

async function setNoteLabels(
  db: DB,
  owner: string,
  noteId: string,
  labels: string[],
): Promise<void> {
  await db.deleteFrom('note_labels').where('note_id', '=', noteId).execute();
  if (!labels.length) return;
  const owned = await db
    .selectFrom('labels')
    .select('id')
    .where('owner_id', '=', owner)
    .where('id', 'in', labels)
    .execute();
  if (owned.length) {
    await db
      .insertInto('note_labels')
      .values(owned.map((o) => ({ note_id: noteId, label_id: o.id })))
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

export async function scanFile(db: DB, owner: string, relPath: string): Promise<NoteJson | null> {
  const absPath = abs(owner, relPath);
  let raw: string;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
  const parsed = parseNote(raw);
  let id = parsed.id;
  if (!id) {
    id = newId();
    fs.writeFileSync(absPath, injectFrontmatterId(raw, id)); // gentle writeback
  }
  const title = path.basename(relPath, '.md'); // the filename IS the title (Obsidian model)
  const mtime = fs.statSync(absPath).mtime.toISOString();
  const now = new Date().toISOString();
  // `review:` frontmatter is the note's "due" for queries; mirror it to a column. Keep it
  // OUT of the generic frontmatter JSON (it has its own column), like the managed `id`.
  const reviewAt = parsed.frontmatter.review || null;
  const extraFm: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.frontmatter)) if (k !== 'review') extraFm[k] = v;
  const fmJson = Object.keys(extraFm).length ? JSON.stringify(extraFm) : null;
  const folderId = await folderIdForPath(db, owner, relPath);

  // owner-scoped lookup: a foreign note with the same frontmatter id is NOT ours to update
  const existing = await db
    .selectFrom('notes')
    .select('id')
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  if (existing) {
    await db
      .updateTable('notes')
      .set({
        path: relPath,
        folder_id: folderId,
        title,
        mtime,
        frontmatter: fmJson,
        review_at: reviewAt,
        tombstoned: 0,
        updated_at: now,
      })
      .where('id', '=', id)
      .where('owner_id', '=', owner)
      .execute();
  } else {
    await db
      .insertInto('notes')
      .values({
        id,
        owner_id: owner,
        path: relPath,
        folder_id: folderId,
        title,
        mtime,
        frontmatter: fmJson,
        review_at: reviewAt,
        tombstoned: 0,
        created_at: now,
        updated_at: now,
        readable_id: await allocateReadableId(db, owner, 'note'),
      })
      .execute();
  }
  await refreshFts(db, id, owner, title, parsed.body);
  await reconcileFileLinks(db, owner, id, extractLinks(parsed.body));
  return getNote(db, owner, id);
}

// ---- file-derived links (content edges → note_links) -----------------------
// Resolve an Obsidian-style [[Name]] to a note id (by title or filename); null if
// missing/dangling (it re-resolves on a later scan once the target exists).
async function resolveNoteName(db: DB, owner: string, name: string): Promise<string | null> {
  const rows = await db
    .selectFrom('notes')
    .select(['id', 'path', 'title'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  const lc = name.toLowerCase();
  const hit = rows.find(
    (r) => r.title.toLowerCase() === lc || path.basename(r.path, '.md').toLowerCase() === lc,
  );
  return hit ? hit.id : null;
}

const relFor = (target: 'task' | 'event' | 'note'): string => ['note', target].sort().join('-');

async function targetExists(
  db: DB,
  owner: string,
  type: 'task' | 'event',
  id: string,
): Promise<boolean> {
  const t = type === 'task' ? 'tasks' : 'events';
  const row = await db
    .selectFrom(t)
    .select('id')
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .where('archived', '=', 0)
    .executeTakeFirst();
  return !!row;
}

// Replace a note's content edges to exactly match what's written in its file now.
// Only materialize edges to existing, owned targets (dangling [[task:bad]] / unknown
// names are skipped). getLinksFor surfaces these alongside the app-asserted links.
export async function reconcileFileLinks(
  db: DB,
  owner: string,
  noteId: string,
  parsed: ExtractedLinks,
): Promise<void> {
  await db
    .deleteFrom('note_links')
    .where('owner_id', '=', owner)
    .where('origin_note_id', '=', noteId)
    .execute();

  const targets: { target_type: 'task' | 'event' | 'note'; target_id: string }[] = [];
  for (const id of parsed.tasks) {
    if (await targetExists(db, owner, 'task', id))
      targets.push({ target_type: 'task', target_id: id });
  }
  for (const id of parsed.events) {
    if (await targetExists(db, owner, 'event', id))
      targets.push({ target_type: 'event', target_id: id });
  }
  for (const name of parsed.notes) {
    const id = await resolveNoteName(db, owner, name);
    if (id && id !== noteId) targets.push({ target_type: 'note', target_id: id }); // no self-links
  }
  // readable-id wikilinks ([[t_0001]] / [[n_0002]]) — resolve to the owner's UUID. Only
  // same-owner targets become content edges (a username-prefixed cross-user ref won't).
  for (const tok of parsed.readables) {
    const r = await resolveReadable(db, owner, tok);
    if (!r || r.ownerId !== owner) continue;
    if (r.kind !== 'task' && r.kind !== 'event' && r.kind !== 'note') continue;
    if (r.kind === 'note' && r.id === noteId) continue; // no self-link
    if (!targets.some((t) => t.target_type === r.kind && t.target_id === r.id))
      targets.push({ target_type: r.kind, target_id: r.id });
  }

  const now = new Date().toISOString();
  for (const t of targets) {
    await db
      .insertInto('note_links')
      .values({
        id: newId(),
        owner_id: owner,
        origin_note_id: noteId,
        target_type: t.target_type,
        target_id: t.target_id,
        rel: relFor(t.target_type),
        created_at: now,
      })
      .execute();
  }
}

// ---- scanVault: drive scanFile over the whole vault ------------------------
// Enumerate *.md, (re)index changed files, then detect deletions → tombstone.
// `incremental` skips files whose mtime matches the row; `full` rescans all.
// Triggers: the sync button, window focus, and a timer (vault-scan.ts) → incremental.
function walkMd(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue; // skip dotfiles/dirs (e.g. .obsidian)
      if (ent.isSymbolicLink()) continue; // don't follow symlinks out of the vault
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.md')) out.push(path.relative(root, full));
    }
  };
  walk(root);
  return out;
}

export interface NoteCopy {
  path: string;
  noteId: string;
  notePath: string;
}
export interface ScanSummary {
  scanned: number;
  updated: number;
  tombstoned: number;
  copies: NoteCopy[]; // files left alone because another file is the note with their id
}

// null when the file is gone: anything outside tdx can remove one in the middle of a scan
function mtimeOf(owner: string, relPath: string): Date | null {
  return fs.statSync(abs(owner, relPath), { throwIfNoEntry: false })?.mtime ?? null;
}

// How long an automatic scan leaves a new note alone. Giving it an id edits the file, which
// would collide with someone still typing it in another program or on another device.
const NEW_NOTE_WAIT_MS = 15 * 60_000;

// No id yet and changed too recently. A time slightly ahead is another device's clock, so it
// waits too; one further ahead is wrong, and waiting for it to pass could take forever.
function stillBeingWritten(owner: string, relPath: string): boolean {
  if (idOnDisk(owner, relPath)) return false;
  const mtime = mtimeOf(owner, relPath);
  return !mtime || Math.abs(Date.now() - mtime.getTime()) < NEW_NOTE_WAIT_MS;
}

export class EmptyVaultError extends Error {
  constructor() {
    super('the notes folder is empty or missing');
  }
}

function idOnDisk(owner: string, relPath: string): string | null {
  try {
    return parseNote(fs.readFileSync(abs(owner, relPath), 'utf8')).id;
  } catch {
    return null; // missing or unreadable
  }
}

// When several files carry one id, exactly one of them is the note: the file at the row's
// recorded path if it's still there with that id, else the most recently modified. The rest
// are copies (a sync conflict, a `cp`) and must not be indexed, or whichever was scanned last
// would take over the note. `files` need only hold the files about to be scanned: a recorded
// file that hasn't changed is checked on disk.
async function findCopies(db: DB, owner: string, files: string[]): Promise<NoteCopy[]> {
  const byId = new Map<string, string[]>();
  for (const f of files) {
    const id = idOnDisk(owner, f);
    if (id) byId.set(id, [...(byId.get(id) ?? []), f]);
  }
  const rows = await db
    .selectFrom('notes')
    .select(['id', 'path'])
    .where('owner_id', '=', owner)
    .execute();
  const recorded = new Map(rows.map((r) => [r.id, r.path]));
  const mtime = (f: string) => mtimeOf(owner, f)?.getTime() ?? 0;

  const copies: NoteCopy[] = [];
  for (const [noteId, paths] of byId) {
    const home = recorded.get(noteId);
    const notePath =
      home && (paths.includes(home) || idOnDisk(owner, home) === noteId)
        ? home
        : paths.reduce((a, b) => (mtime(b) > mtime(a) ? b : a));
    for (const p of paths) if (p !== notePath) copies.push({ path: p, noteId, notePath });
  }
  return copies;
}

// `auto` = nobody asked for this scan (the timer, window focus). It differs in two ways: a note
// with no id waits (see stillBeingWritten), and a vault that has lost every note is taken for a
// folder that isn't there right now rather than for a deletion, so nothing is archived.
export function scanVault(
  db: DB,
  owner: string,
  mode: 'incremental' | 'full' = 'incremental',
  opts: { auto?: boolean } = {},
): Promise<ScanSummary> {
  return withVaultLock(owner, () => scanVaultUnlocked(db, owner, mode, opts.auto ?? false));
}

async function scanVaultUnlocked(
  db: DB,
  owner: string,
  mode: 'incremental' | 'full',
  auto: boolean,
): Promise<ScanSummary> {
  const live = await db
    .selectFrom('notes')
    .select(['path', 'mtime'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  const byPath = new Map(live.map((r) => [r.path, r.mtime]));
  const files = walkMd(vaultRoot(owner));
  if (auto && live.length && !files.length) throw new EmptyVaultError();

  const changed = files.filter((relPath) => {
    const unchanged = mtimeOf(owner, relPath)?.toISOString() === byPath.get(relPath);
    if (unchanged && mode !== 'full') return false;
    return !(auto && stillBeingWritten(owner, relPath));
  });
  const copies = await findCopies(db, owner, changed);
  const isCopy = new Set(copies.map((c) => c.path));

  let updated = 0;
  for (const relPath of changed) {
    if (isCopy.has(relPath)) continue;
    // resolves moves (upsert by frontmatter id); null = the file went away since the walk
    if (await scanFile(db, owner, relPath)) updated++;
  }

  // deletion detection — runs AFTER scanning so a move (path rewrite) isn't misread
  let tombstoned = 0;
  const fresh = await db
    .selectFrom('notes')
    .select(['id', 'path'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .execute();
  for (const r of fresh) {
    if (fs.existsSync(abs(owner, r.path))) continue;
    await db
      .updateTable('notes')
      .set({ tombstoned: 1, updated_at: new Date().toISOString() })
      .where('id', '=', r.id)
      .execute();
    await sql`DELETE FROM notes_fts WHERE note_id = ${r.id}`.execute(db);
    await db
      .deleteFrom('note_links')
      .where('owner_id', '=', owner)
      .where('origin_note_id', '=', r.id)
      .execute();
    tombstoned++;
  }
  // reconcile folder entities from the on-disk dirs + set each note's folder_id
  await reconcileFolders(db, owner);
  return { scanned: files.length, updated, tombstoned, copies };
}

// ---- file-owning CRUD ------------------------------------------------------
// The title IS the filename (Obsidian model). Strip characters illegal in a
// filename or in a [[wikilink]] target so names stay portable + linkable; the
// hidden frontmatter id carries identity, so renames never break links.
function sanitizeName(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|#^[\]]/g, '') // filesystem- + wikilink-illegal characters
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '') // no leading/trailing dots or spaces
      .slice(0, 120) || 'untitled'
  );
}
// First free `Name.md`, `Name 2.md`, … (Obsidian-style). `keep` is the note's own
// current path, which never counts as a collision (a no-op rename stays put).
function uniqueFile(owner: string, name: string, keep?: string): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${name}.md` : `${name} ${n}.md`;
    if (candidate === keep || !fs.existsSync(abs(owner, candidate))) return candidate;
  }
}

// resolve a folderId → its vault-relative dir ('' for root / unknown)
async function folderBaseRel(db: DB, owner: string, folderId?: string | null): Promise<string> {
  if (!folderId) return '';
  const f = await db
    .selectFrom('folders')
    .select('path')
    .where('id', '=', folderId)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  return f?.path ?? '';
}

async function createNoteUnlocked(
  db: DB,
  owner: string,
  input: {
    title: string;
    body?: string;
    folderId?: string | null;
    reviewAt?: string | null;
    labels?: string[];
  },
): Promise<NoteJson> {
  vaultRoot(owner); // ensure the owner's dir exists
  const id = newId();
  const baseRel = await folderBaseRel(db, owner, input.folderId);
  const name = sanitizeName(input.title);
  const relPath = uniqueFile(owner, baseRel ? path.join(baseRel, name) : name);
  const frontmatter = input.reviewAt ? { review: input.reviewAt } : undefined;
  fs.writeFileSync(abs(owner, relPath), serializeNote({ id, body: input.body ?? '', frontmatter }));
  const note = (await scanFile(db, owner, relPath))!;
  if (input.labels?.length) {
    await setNoteLabels(db, owner, id, input.labels);
    return (await getNote(db, owner, id))!;
  }
  return note;
}
export const createNote = vaultLocked(createNoteUnlocked);

// Editing the title renames the file on disk (identity is the frontmatter id, so
// links survive). Only the body and the managed `id:`/`review:` lines are rewritten; the rest
// of the file stays exactly as written. `ifMatch` is the bodyHash the caller read: if the body
// on disk is no longer that, throws PreconditionFailed and writes nothing.
async function updateNoteUnlocked(
  db: DB,
  owner: string,
  id: string,
  patch: {
    title?: string;
    body?: string;
    folderId?: string | null;
    reviewAt?: string | null;
    labels?: string[];
  },
  ifMatch?: string,
): Promise<NoteJson | null> {
  const row = await db
    .selectFrom('notes')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  if (!row || row.tombstoned) return null;
  const oldRel = row.path;
  const wantName =
    patch.title !== undefined ? sanitizeName(patch.title) : path.basename(oldRel, '.md');
  // a folderId change moves the file into that folder's dir (default: keep current dir)
  let baseRel = path.dirname(oldRel);
  if (baseRel === '.') baseRel = '';
  if (patch.folderId !== undefined) baseRel = await folderBaseRel(db, owner, patch.folderId);
  const newRel = uniqueFile(owner, baseRel ? path.join(baseRel, wantName) : wantName, oldRel);
  // read, check and write with no await in between, so nothing in tdx can slip in
  const raw = fs.readFileSync(abs(owner, oldRel), 'utf8');
  checkIfMatch(ifMatch, hashText(parseNote(raw).body));
  const content = editNoteText(raw, { id, body: patch.body, review: patch.reviewAt });
  // Write content in place, then atomically rename — so a crash never leaves two
  // files sharing one frontmatter id (the old write-new + unlink-old window).
  if (content !== raw) fs.writeFileSync(abs(owner, oldRel), content);
  if (newRel !== oldRel) fs.renameSync(abs(owner, oldRel), abs(owner, newRel));
  const note = await scanFile(db, owner, newRel);
  if (patch.labels !== undefined) {
    await setNoteLabels(db, owner, id, patch.labels);
    return getNote(db, owner, id);
  }
  return note;
}
export const updateNote = vaultLocked(updateNoteUnlocked);

async function deleteNoteUnlocked(db: DB, owner: string, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('notes')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  if (!row) return false;
  try {
    fs.unlinkSync(abs(owner, row.path));
  } catch {
    /* already gone — tombstone anyway */
  }
  await db
    .updateTable('notes')
    .set({ tombstoned: 1, updated_at: new Date().toISOString() })
    .where('id', '=', id)
    .execute();
  await sql`DELETE FROM notes_fts WHERE note_id = ${id}`.execute(db);
  await db
    .deleteFrom('note_links')
    .where('owner_id', '=', owner)
    .where('origin_note_id', '=', id)
    .execute();
  return true;
}
export const deleteNote = vaultLocked(deleteNoteUnlocked);

// ---- version control (docs/VAULT_VERSION_CONTROL.md) -----------------------

// Raw note row incl. tombstoned — for resolving a note's path where getNote's tombstone
// filter would hide it (history / restore / unarchive / purge all need the file path).
async function noteRow(db: DB, owner: string, id: string) {
  return db
    .selectFrom('notes')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
}

// The note's vault-relative path regardless of tombstone (getNote hides archived notes),
// owner-scoped — for the history endpoints. null = no such note for this owner.
export async function noteRelPath(db: DB, owner: string, id: string): Promise<string | null> {
  const row = await noteRow(db, owner, id);
  return row ? row.path : null;
}

// Feature A — roll a note back to a past version. Fetch the version's text, stamp it with
// the note's CURRENT id (setFrontmatterId: a pre-id version can't fork a new note, and no
// duplicate id line), write the file, reconcile the DB shadow. scanFile clears tombstoned,
// so this doubles as the un-archive path. The write lands as a new commit on the next
// debounced snapshot — non-destructive and itself reversible.
export async function restoreNoteVersion(
  db: DB,
  vaultGit: VaultGit,
  owner: string,
  id: string,
  ref: string,
): Promise<NoteJson | null> {
  const row = await noteRow(db, owner, id);
  if (!row) return null;
  const text = await vaultGit.versionText(owner, row.path, ref);
  const absPath = abs(owner, row.path);
  await withVaultLock(owner, async () => {
    fs.mkdirSync(path.dirname(absPath), { recursive: true }); // folder may be gone if the note was archived
    fs.writeFileSync(absPath, setFrontmatterId(text, id));
    await scanFile(db, owner, row.path);
  });
  vaultGit.scheduleSnapshot();
  return getNote(db, owner, id);
}

export interface ArchivedNote {
  id: string;
  title: string;
  path: string;
  readableId: string | null;
  updatedAt: string;
}

// Feature B — the archive: soft-deleted (tombstoned) notes, recoverable from git history.
export async function listArchived(db: DB, owner: string): Promise<ArchivedNote[]> {
  const rows = await db
    .selectFrom('notes')
    .select(['id', 'title', 'path', 'readable_id', 'updated_at'])
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 1)
    .orderBy('updated_at', 'desc')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    path: r.path,
    readableId: r.readable_id,
    updatedAt: r.updated_at,
  }));
}

// Feature B — bring a soft-deleted note back: restore its most-recent LIVE version (the
// newest commit where the file still existed — not HEAD, which is the deletion itself).
export async function unarchiveNote(
  db: DB,
  vaultGit: VaultGit,
  owner: string,
  id: string,
): Promise<NoteJson | null> {
  const row = await noteRow(db, owner, id);
  if (!row || !row.tombstoned) return null;
  const ref = await vaultGit.lastLiveRef(owner, row.path);
  if (!ref) return null; // no committed version to recover
  return restoreNoteVersion(db, vaultGit, owner, id, ref);
}

// Feature B — permanent delete: obliterate every version of the note's file from git
// history (space / secret scrubbing), then hard-delete the DB row + FTS + links + labels.
// The only place a note row is truly removed. The route requires the note be archived first.
export async function purgeNote(
  db: DB,
  vaultGit: VaultGit,
  owner: string,
  id: string,
): Promise<boolean> {
  const row = await noteRow(db, owner, id);
  if (!row) return false;
  await vaultGit.purgePath(owner, row.path); // history rewrite + gc (commit loop paused)
  await sql`DELETE FROM notes_fts WHERE note_id = ${id}`.execute(db);
  await db
    .deleteFrom('note_links')
    .where('owner_id', '=', owner)
    .where((eb) =>
      eb.or([
        eb('origin_note_id', '=', id),
        eb.and([eb('target_type', '=', 'note'), eb('target_id', '=', id)]),
      ]),
    )
    .execute();
  await db.deleteFrom('note_labels').where('note_id', '=', id).execute();
  await db.deleteFrom('notes').where('id', '=', id).where('owner_id', '=', owner).execute();
  return true;
}

// One-time, idempotent migration to the per-owner vault layout: move any legacy
// flat file (vault/<path>) into its owner's subdir (vault/<owner_id>/<path>), based
// on the DB rows. Re-runs are no-ops once files live under their owner. Run at boot.
export async function migrateVaultLayout(db: DB): Promise<number> {
  const base = vaultBase();
  const rows = await db
    .selectFrom('notes')
    .select(['owner_id', 'path'])
    .where('tombstoned', '=', 0)
    .execute();
  let moved = 0;
  for (const r of rows) {
    const flat = path.join(base, r.path); // legacy location
    const dest = path.join(base, r.owner_id, r.path);
    if (flat === dest) continue;
    try {
      if (fs.existsSync(flat) && !fs.existsSync(dest)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(flat, dest);
        moved++;
      }
    } catch {
      /* skip a file we can't move; a later scan tombstones it if truly gone */
    }
  }
  return moved;
}

// ---- reads -----------------------------------------------------------------
export async function getNote(db: DB, owner: string, id: string): Promise<NoteJson | null> {
  const row = await db
    .selectFrom('notes')
    .selectAll()
    .where('id', '=', id)
    .where('owner_id', '=', owner)
    .executeTakeFirst();
  if (!row || row.tombstoned) return null;
  let body = '';
  try {
    body = parseNote(fs.readFileSync(abs(owner, row.path), 'utf8')).body;
  } catch {
    /* file vanished out from under us — return empty body */
  }
  return rowToNote(row, body, await loadNoteLabels(db, id));
}

export interface NoteListItem {
  id: string;
  path: string;
  title: string;
  mtime: string;
  createdAt: string;
  updatedAt: string;
  folderId: string | null;
  readableId: string | null;
  labels: string[];
}
export async function listNotes(db: DB, owner: string): Promise<NoteListItem[]> {
  const rows = await db
    .selectFrom('notes')
    .selectAll()
    .where('owner_id', '=', owner)
    .where('tombstoned', '=', 0)
    .orderBy('updated_at', 'desc')
    .execute();
  // labels per (live) note in a single pass — mirrors bootstrap's task-label batch
  const nls = await db
    .selectFrom('note_labels')
    .innerJoin('notes', 'notes.id', 'note_labels.note_id')
    .select(['note_labels.note_id', 'note_labels.label_id'])
    .where('notes.owner_id', '=', owner)
    .where('notes.tombstoned', '=', 0)
    .orderBy('note_labels.label_id')
    .execute();
  const byNote = new Map<string, string[]>();
  for (const nl of nls) {
    const a = byNote.get(nl.note_id) ?? [];
    a.push(nl.label_id);
    byNote.set(nl.note_id, a);
  }
  return rows.map((r) => ({
    id: r.id,
    path: r.path,
    title: r.title,
    mtime: r.mtime,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    folderId: r.folder_id,
    readableId: r.readable_id,
    labels: byNote.get(r.id) ?? [],
  }));
}

export interface NoteSearchHit {
  id: string;
  title: string;
  snippet: string;
}
// Every live note's title + body straight from the FTS index — no per-file disk reads.
// The unified query uses this to evaluate predicates in memory (the body is already
// duplicated in notes_fts), so only the notes that actually MATCH get read from disk to
// build the full entity. (Evaluation sees the indexed body; a not-yet-synced external
// edit reconciles on the next sync, same as the rest of the index.)
export interface NoteForQuery {
  id: string;
  readableId: string | null;
  title: string;
  body: string;
  reviewAt: string | null;
  createdAt: string;
  updatedAt: string;
  folderId: string | null;
}
export async function notesForQuery(db: DB, owner: string): Promise<NoteForQuery[]> {
  // title+body from the FTS index, dates from the notes row (for due:review / created: / edited:)
  const res = await sql<NoteForQuery>`
    SELECT f.note_id AS id, n.readable_id AS "readableId", f.title, f.body,
           n.review_at AS "reviewAt", n.created_at AS "createdAt", n.updated_at AS "updatedAt",
           n.folder_id AS "folderId"
    FROM notes_fts f JOIN notes n ON n.id = f.note_id
    WHERE f.owner_id = ${owner} AND n.tombstoned = 0`.execute(db);
  return res.rows;
}

export async function searchNotes(db: DB, owner: string, q: string): Promise<NoteSearchHit[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const res = await sql<{ id: string; title: string; snippet: string }>`
    SELECT note_id AS id, title,
           snippet(notes_fts, 3, '[', ']', '…', 12) AS snippet
    FROM notes_fts
    WHERE owner_id = ${owner} AND notes_fts MATCH ${match}
    LIMIT 50`.execute(db);
  return res.rows;
}
