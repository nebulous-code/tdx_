// vault-outside-changes.test.ts — files and folders moved, swapped, copied, broken or deleted by
// something other than tdx, and what the next scan makes of them.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  createFolder,
  deleteFolder,
  getFolder,
  listFolders,
  reconcileFolders,
  updateFolder,
} from '../src/services/folders.js';
import { parseNote } from '../src/services/markdown.js';
import {
  createNote,
  deleteNote,
  getNote,
  restoreNoteVersion,
  scanVault,
  updateNote,
} from '../src/services/notes.js';
import type { VaultGit } from '../src/vault-git.js';
import { buildTestApp, createAndLogin } from './support/app.js';

const VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-outside-'));
process.env.VAULT_DIR = VAULT;
const { app, db, sqlite } = await buildTestApp();

let users = 0;
async function vault() {
  const username = `out${++users}`;
  const creds = { username, email: `${username}@example.com`, password: 'Sup3r!secret' };
  const { user, cookie } = await createAndLogin(app, db, creds);
  const o = user.id;
  const at = (p: string) => path.join(VAULT, o, p);
  fs.mkdirSync(at(''), { recursive: true });
  return {
    o,
    cookie,
    at,
    write: (p: string, text: string) => {
      fs.mkdirSync(path.dirname(at(p)), { recursive: true });
      fs.writeFileSync(at(p), text);
    },
    read: (p: string) => fs.readFileSync(at(p), 'utf8'),
    mv: (a: string, b: string) => fs.renameSync(at(a), at(b)),
    note: (title: string, body = '', folderId?: string) =>
      createNote(db, o, { title, body, folderId }),
    scan: () => scanVault(db, o),
    links: (id: string) =>
      (
        sqlite
          .prepare(
            "SELECT target_id FROM note_links WHERE origin_note_id = ? AND target_type = 'note'",
          )
          .all(id) as { target_id: string }[]
      ).map((r) => r.target_id),
    folder: async (p: string) => (await listFolders(db, o)).find((f) => f.path === p),
    marker: (p: string) =>
      JSON.parse(fs.readFileSync(path.join(at(p), '.tdx-folder.json'), 'utf8')),
  };
}

after(async () => {
  await app.close();
  fs.rmSync(VAULT, { recursive: true, force: true });
});

// ---- notes -------------------------------------------------------------------

test('a known note that lost its id line gets the same id back', async () => {
  const v = await vault();
  const target = await v.note('Target', 'old');
  const from = await v.note('From', '[[Target]]');
  v.write('Target.md', 'rewritten by a program that dropped the header');
  const s = await v.scan();
  assert.deepEqual([s.skipped, s.tombstoned], [[], 0]);
  const back = (await getNote(db, v.o, target.id))!;
  assert.match(back.body, /^rewritten/);
  assert.equal(back.readableId, target.readableId);
  assert.match(v.read('Target.md'), new RegExp(`id: ${target.id}`));
  assert.deepEqual(v.links(from.id), [target.id]);
});

test('a note with an empty id line gets one id and keeps it through a save', async () => {
  const v = await vault();
  v.write('T.md', '---\nid:\nk: v\n---\n\ntext');
  await v.scan();
  const id = parseNote(v.read('T.md')).id!;
  assert.equal((await updateNote(db, v.o, id, { body: 'new' }))!.id, id);
  assert.equal(v.read('T.md'), `---\nid: ${id}\nk: v\n---\n\nnew`);
});

test('a copy does not take the place of a note that cannot be read', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F' });
  const a = await v.note('A', 'original', f.id);
  fs.copyFileSync(v.at('F/A.md'), v.at('A copy.md'));
  fs.chmodSync(v.at('F'), 0);
  try {
    const s = await v.scan();
    assert.deepEqual(s.copies, [{ path: 'A copy.md', noteId: a.id, notePath: 'F/A.md' }]);
    assert.equal((await getNote(db, v.o, a.id))!.path, 'F/A.md');
  } finally {
    fs.chmodSync(v.at('F'), 0o755);
  }
});

test('a new file at the old name of a moved note is a new note', async () => {
  const v = await vault();
  const a = await v.note('A', 'the original');
  v.mv('A.md', 'Moved.md');
  v.write('A.md', 'something else');
  await v.scan();
  assert.equal((await getNote(db, v.o, a.id))!.path, 'Moved.md');
  assert.doesNotMatch(v.read('A.md'), new RegExp(a.id));
});

test('two notes with swapped filenames swap names', async () => {
  const v = await vault();
  const a = await v.note('A', 'text a');
  await new Promise((r) => setTimeout(r, 5)); // distinct mtimes
  const b = await v.note('B', 'text b');
  v.mv('A.md', 'tmp');
  v.mv('B.md', 'A.md');
  v.mv('tmp', 'B.md');
  const s = await v.scan();
  assert.deepEqual([s.skipped, s.tombstoned], [[], 0]);
  const [na, nb] = [(await getNote(db, v.o, a.id))!, (await getNote(db, v.o, b.id))!];
  assert.deepEqual(
    [na.title, na.body.trim(), nb.title, nb.body.trim()],
    ['B', 'text a', 'A', 'text b'],
  );
});

test('a swap is noticed even when both files were given the same time', async () => {
  const v = await vault();
  const a = await v.note('A', 'text a');
  const b = await v.note('B', 'text b');
  const t = Math.floor(Date.now() / 1000) - 60;
  fs.utimesSync(v.at('A.md'), t, t);
  fs.utimesSync(v.at('B.md'), t, t);
  await v.scan();
  v.mv('A.md', 'tmp');
  v.mv('B.md', 'A.md');
  v.mv('tmp', 'B.md');
  await v.scan();
  assert.equal((await getNote(db, v.o, a.id))!.title, 'B');
  assert.equal((await getNote(db, v.o, b.id))!.title, 'A');
});

test('a note renamed over a deleted one takes its place', async () => {
  const v = await vault();
  const gone = await v.note('A', 'gone');
  await new Promise((r) => setTimeout(r, 5));
  const b = await v.note('B', 'kept');
  v.mv('B.md', 'A.md');
  const s = await v.scan();
  assert.equal(s.tombstoned, 1);
  assert.equal(await getNote(db, v.o, gone.id), null);
  assert.equal((await getNote(db, v.o, b.id))!.title, 'A');
});

test('tdx can create a note at the name of one deleted outside, before any scan', async () => {
  const v = await vault();
  await v.note('A');
  fs.rmSync(v.at('A.md'));
  assert.equal((await v.note('A', 'new')).body.trim(), 'new');
});

test('files and folders that cannot be read are named, and the rest is still scanned', async () => {
  const other = await vault();
  const theirs = await other.note('Theirs');
  const v = await vault();
  const locked = await v.note(
    'In locked',
    'x',
    (await createFolder(db, v.o, { name: 'Locked' })).id,
  );
  v.write('a-secret.md', 'x');
  v.write('b-foreign.md', `---\nid: ${theirs.id}\n---\n\nx`);
  v.write('z-fine.md', 'x');
  fs.chmodSync(v.at('a-secret.md'), 0);
  fs.chmodSync(v.at('Locked'), 0);
  try {
    const s = await v.scan();
    assert.deepEqual(s.skipped.map((x) => [x.path, x.error]).sort(), [
      ['Locked', 'permission denied'],
      ['a-secret.md', 'permission denied'],
      ['b-foreign.md', 'its id belongs to a note of another user'],
    ]);
    assert.equal(s.updated, 1); // z-fine
    assert.equal(s.tombstoned, 0); // unreadable is not deleted
    assert.ok(await getNote(db, v.o, locked.id));
    assert.ok(await v.folder('Locked'));
  } finally {
    fs.chmodSync(v.at('Locked'), 0o755);
  }
});

// ---- links -------------------------------------------------------------------

test('one scan of a new vault connects links whichever file comes first', async () => {
  const v = await vault();
  v.write('a.md', 'to [[z]]');
  v.write('z.md', 'to [[A]]');
  await v.scan();
  const id = (p: string) => v.read(p).match(/id: (\S+)/)![1];
  assert.deepEqual(v.links(id('a.md')), [id('z.md')]);
  assert.deepEqual(v.links(id('z.md')), [id('a.md')]);
});

test('a link waiting for a name connects when a note gets that name', async () => {
  const v = await vault();
  const from = await v.note('From', '[[Later]] and [[Renamed]] and [[Scanned]]');
  const later = await v.note('Later');
  assert.deepEqual(v.links(from.id), [later.id]);
  const other = await v.note('Other');
  await updateNote(db, v.o, other.id, { title: 'Renamed' });
  assert.deepEqual(v.links(from.id).sort(), [later.id, other.id].sort());
  v.write('Scanned.md', 'x');
  await v.scan();
  assert.equal(v.links(from.id).length, 3);
});

// ---- folders -----------------------------------------------------------------

test('a renamed folder is followed, with what is inside it', async () => {
  const v = await vault();
  const top = await createFolder(db, v.o, { name: 'Top', color: '#46d369', glyph: '★' });
  const sub = await createFolder(db, v.o, { name: 'Sub', parentId: top.id });
  const note = await v.note('N', 'x', sub.id);
  v.mv('Top', 'New Top');
  const s = await v.scan();
  assert.equal(s.tombstoned, 0);
  const now = (await getFolder(db, v.o, top.id))!;
  assert.deepEqual(
    [now.name, now.path, now.color, now.glyph],
    ['New Top', 'New Top', '#46d369', '★'],
  );
  assert.equal((await getFolder(db, v.o, sub.id))!.path, 'New Top/Sub');
  assert.equal((await getNote(db, v.o, note.id))!.folderId, sub.id);
  assert.equal((await listFolders(db, v.o)).length, 2);
  assert.equal((await v.note('M', '', top.id)).path, 'New Top/M.md'); // this failed before
});

test('a folder moved into another one changes parent and keeps its name', async () => {
  const v = await vault();
  const a = await createFolder(db, v.o, { name: 'A/B' }); // the dir is "AB"
  const p = await createFolder(db, v.o, { name: 'P' });
  v.mv('AB', 'P/AB');
  await v.scan();
  const now = (await getFolder(db, v.o, a.id))!;
  assert.deepEqual([now.parentId, now.path, now.name], [p.id, 'P/AB', 'A/B']);
});

test('two folders with swapped names swap', async () => {
  const v = await vault();
  const a = await createFolder(db, v.o, { name: 'A' });
  const b = await createFolder(db, v.o, { name: 'B' });
  v.mv('A', 'tmp');
  v.mv('B', 'A');
  v.mv('tmp', 'B');
  await v.scan();
  assert.equal((await getFolder(db, v.o, a.id))!.path, 'B');
  assert.equal((await getFolder(db, v.o, b.id))!.path, 'A');
});

test('a copied folder becomes its own folder, and the original keeps its id', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'Z', color: '#46d369' });
  const note = await v.note('N', 'x', f.id);
  fs.cpSync(v.at('Z'), v.at('A copy'), { recursive: true });
  const s = await v.scan();
  assert.deepEqual(
    s.copies.map((c) => c.path),
    ['A copy/N.md'],
  );
  assert.equal((await getFolder(db, v.o, f.id))!.path, 'Z');
  const copy = (await v.folder('A copy'))!;
  assert.notEqual(copy.id, f.id);
  assert.equal(copy.color, '#46d369');
  assert.equal(v.marker('A copy').id, copy.id);
  assert.equal(v.marker('Z').id, f.id);
  assert.equal((await getNote(db, v.o, note.id))!.path, 'Z/N.md');
});

test('a marker from another user’s vault does not bring their id along', async () => {
  const [a, b] = [await vault(), await vault()];
  const f = await createFolder(db, a.o, { name: 'F' });
  fs.cpSync(a.at('F'), b.at('F'), { recursive: true });
  await b.scan();
  assert.notEqual((await b.folder('F'))!.id, f.id);
  assert.equal((await getFolder(db, a.o, f.id))!.path, 'F');
});

test('a folder deleted outside leaves the list, and comes back with its styling', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F', color: '#46d369' });
  fs.rmSync(v.at('F'), { recursive: true });
  await v.scan();
  assert.equal(await v.folder('F'), undefined);
  assert.equal(await getFolder(db, v.o, f.id), null);
  assert.equal(await updateFolder(db, v.o, f.id, { collapsed: true }), null);
  assert.equal(await deleteFolder(db, v.o, f.id), false);
  assert.ok(!fs.existsSync(v.at('F'))); // an old browser tab can't recreate it

  fs.mkdirSync(v.at('F')); // downloaded again, without the marker
  await v.scan();
  const back = (await v.folder('F'))!;
  assert.deepEqual([back.id, back.color, v.marker('F').id], [f.id, '#46d369', f.id]);
});

test('deleting a folder refuses while it holds files tdx does not list', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'Pics' });
  v.write('Pics/photo.png', 'x');
  const del = () =>
    app.inject({ method: 'DELETE', url: `/api/folders/${f.id}`, headers: { cookie: v.cookie } });
  const refused = await del();
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /such as images/);
  assert.ok(fs.existsSync(v.at('Pics/photo.png')));
  fs.rmSync(v.at('Pics/photo.png'));
  v.write('Pics/.DS_Store', 'x');
  assert.equal((await del()).statusCode, 204);
  assert.ok(!fs.existsSync(v.at('Pics')));
});

test('a folder whose marker cannot be written is reported and still listed', async () => {
  const v = await vault();
  v.write('ReadOnly/n.md', '---\nid: read-only-note\n---\n\nn'); // has its id: nothing to write
  fs.chmodSync(v.at('ReadOnly'), 0o555);
  try {
    const s = await v.scan();
    assert.deepEqual(s.skipped, [{ path: 'ReadOnly', error: 'permission denied' }]);
    const first = (await v.folder('ReadOnly'))!;
    await v.scan();
    assert.equal((await v.folder('ReadOnly'))!.id, first.id);
  } finally {
    fs.chmodSync(v.at('ReadOnly'), 0o755);
  }
});

test('a known folder whose marker now names another folder keeps its own id and styling', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F', color: '#111111' });
  const g = await createFolder(db, v.o, { name: 'G', color: '#222222' });
  fs.copyFileSync(v.at('F/.tdx-folder.json'), v.at('G/.tdx-folder.json'));
  await v.scan();
  assert.equal((await v.folder('F'))!.id, f.id);
  const after = (await v.folder('G'))!;
  assert.deepEqual([after.id, after.color, v.marker('G').id], [g.id, '#222222', g.id]);
});

test('a copied folder whose marker cannot be written keeps one id from scan to scan', async () => {
  const v = await vault();
  await createFolder(db, v.o, { name: 'F' });
  fs.cpSync(v.at('F'), v.at('Copy'), { recursive: true });
  fs.chmodSync(v.at('Copy/.tdx-folder.json'), 0o444);
  await v.scan();
  const first = (await v.folder('Copy'))!;
  await v.scan();
  assert.equal((await v.folder('Copy'))!.id, first.id);
});

test('a marker with a broken color does not stop the scan', async () => {
  const v = await vault();
  v.write('X/.tdx-folder.json', '{"id":"broken-color","color":{"r":1}}');
  await v.scan();
  assert.equal((await v.folder('X'))!.color, '#ffb000');
});

test('tdx can use the name of a folder deleted outside, before any scan', async () => {
  const v = await vault();
  const gone = await createFolder(db, v.o, { name: 'Work' });
  fs.rmSync(v.at('Work'), { recursive: true });
  const fresh = await createFolder(db, v.o, { name: 'Work' });
  assert.equal(fresh.path, 'Work');
  assert.equal(await getFolder(db, v.o, gone.id), null);

  fs.rmSync(v.at('Work'), { recursive: true });
  const other = await createFolder(db, v.o, { name: 'Other' });
  assert.equal((await updateFolder(db, v.o, other.id, { name: 'Work' }))!.path, 'Work');
  await v.scan();
  assert.deepEqual(
    (await listFolders(db, v.o)).map((f) => f.id),
    [other.id],
  );
});

test('changing a folder renamed outside, before any scan, does not bring the old one back', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'Old' });
  v.mv('Old', 'New');
  await updateFolder(db, v.o, f.id, { collapsed: true });
  assert.ok(!fs.existsSync(v.at('Old')));
  await v.scan();
  const now = await listFolders(db, v.o);
  assert.deepEqual(
    now.map((x) => [x.id, x.path, x.collapsed]),
    [[f.id, 'New', true]],
  );
});

test('a folder that can be listed but not entered does not stop the scan or lose its notes', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F' });
  const a = await v.note('A', 'x', f.id);
  v.write('Root.md', 'r');
  fs.chmodSync(v.at('F'), 0o644);
  try {
    const s = await v.scan();
    assert.deepEqual(s.skipped, [{ path: 'F', error: 'permission denied' }]);
    assert.deepEqual([s.updated, s.tombstoned], [1, 0]);
    assert.ok(await getNote(db, v.o, a.id));
  } finally {
    fs.chmodSync(v.at('F'), 0o755);
  }
});

test('a scan never makes a directory', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'Old' });
  v.mv('Old', 'New');
  await reconcileFolders(db, v.o, ['Old'], [], []); // listed before the rename, reached after it
  assert.deepEqual(fs.readdirSync(v.at('')), ['New']);
  await v.scan();
  assert.equal((await v.folder('New'))!.id, f.id);

  const latin1 = await vault();
  fs.mkdirSync(Buffer.concat([Buffer.from(latin1.at('caf')), Buffer.from([0xe9])]));
  const s = await latin1.scan();
  assert.equal(fs.readdirSync(latin1.at('')).length, 1);
  assert.deepEqual(
    s.skipped.map((p) => p.error),
    ['its name is not valid UTF-8'],
  );
});

test('a [[Name]] that moves to another note leaves no link to the one before', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F' });
  const older = await v.note('Other', '', f.id);
  await new Promise((r) => setTimeout(r, 5));
  const newer = await v.note('Foo');
  const from = await v.note('From', '[[Foo]]');
  assert.deepEqual(v.links(from.id), [newer.id]);
  await updateNote(db, v.o, older.id, { title: 'Foo' });
  assert.deepEqual(v.links(from.id), [older.id]);
});

test('the sync response carries the folders and what was skipped', async () => {
  const v = await vault();
  v.write('Made outside/n.md', 'n');
  const r = await app.inject({
    method: 'POST',
    url: '/api/notes/sync?auto=true',
    headers: { cookie: v.cookie },
  });
  assert.deepEqual(r.json().skipped, []);
  assert.equal(r.json().folders[0].name, 'Made outside');
});

// ---- tdx acting before a scan has noticed a move -----------------------------

test('saving or deleting a note whose file was moved never touches the file now in its place', async () => {
  const v = await vault();
  const a = await v.note('A', 'text a');
  await new Promise((r) => setTimeout(r, 5));
  const b = await v.note('B', 'text b');
  v.mv('A.md', 'Elsewhere.md');
  v.mv('B.md', 'A.md');
  const saved = (await updateNote(db, v.o, a.id, { body: 'edited a' }))!;
  assert.equal(saved.path, 'Elsewhere.md');
  assert.match(v.read('A.md'), /text b/);

  v.mv('A.md', 'tmp');
  v.mv('Elsewhere.md', 'A.md');
  v.mv('tmp', 'Elsewhere.md');
  assert.equal(await deleteNote(db, v.o, a.id), true);
  assert.match(v.read('Elsewhere.md'), /text b/);
  assert.ok(!fs.existsSync(v.at('A.md')));
  assert.ok(await getNote(db, v.o, b.id));
});

test('a note can be deleted after its file, the last one, has vanished', async () => {
  const v = await vault();
  const a = await v.note('A');
  fs.rmSync(v.at('A.md'));
  assert.equal(await deleteNote(db, v.o, a.id), true);
  assert.equal(await getNote(db, v.o, a.id), null);
});

test('a note overwritten by a copy of another is archived, not shown with its text', async () => {
  const v = await vault();
  const a = await v.note('A', 'text a');
  const b = await v.note('B', 'text b');
  fs.writeFileSync(v.at('A.md'), v.read('B.md'));
  fs.utimesSync(v.at('A.md'), new Date(), new Date(Date.now() + 5000));
  const s = await v.scan();
  assert.deepEqual(
    s.copies.map((c) => c.path),
    ['A.md'],
  );
  assert.equal(await getNote(db, v.o, a.id), null);
  assert.equal((await getNote(db, v.o, b.id))!.path, 'B.md');
});

test('a link moves to the other note of that name when the first one goes', async () => {
  const v = await vault();
  const f = await createFolder(db, v.o, { name: 'F' });
  const first = await v.note('Same');
  const second = await v.note('Same', '', f.id);
  const from = await v.note('From', '[[Same]]');
  assert.deepEqual(v.links(from.id), [first.id]);
  await deleteNote(db, v.o, first.id);
  assert.ok(v.links(from.id).includes(second.id));
});

test('a link is moved on when the note a catch-up scan gave it to is the one deleted', async () => {
  const v = await vault();
  const older = await v.note('Old');
  await new Promise((r) => setTimeout(r, 5));
  const same = await v.note('Same');
  const from = await v.note('From', '[[Same]]');
  await createFolder(db, v.o, { name: 'F' });
  v.mv('Old.md', 'F/Same.md'); // the older note now has the name
  assert.equal(await deleteNote(db, v.o, older.id), true);
  assert.deepEqual(v.links(from.id), [same.id]);
});

test('renaming a folder leaves alone the record of one deleted earlier at its path', async () => {
  const v = await vault();
  const gone = await createFolder(db, v.o, { name: 'A' });
  fs.rmSync(v.at('A'), { recursive: true });
  await v.scan();
  const now = await createFolder(db, v.o, { name: 'A' });
  await updateFolder(db, v.o, now.id, { name: 'B' });
  const row = sqlite.prepare('SELECT path FROM folders WHERE id = ?').get(gone.id);
  assert.deepEqual(row, { path: 'A' });
});

test('folder changes before a scan act on the right folder', async () => {
  const v = await vault();
  const a = await createFolder(db, v.o, { name: 'A' });
  const b = await createFolder(db, v.o, { name: 'B' });
  v.mv('A', 'Moved');
  v.mv('B', 'A');
  assert.equal((await v.note('N', '', a.id)).path, 'Moved/N.md');
  v.mv('A', 'B2');
  assert.equal((await updateFolder(db, v.o, b.id, { name: 'C' }))!.path, 'C');
  // the name of a folder that just disappeared can be used again
  fs.rmSync(v.at('Moved'), { recursive: true });
  assert.equal((await createFolder(db, v.o, { name: 'Moved' })).path, 'Moved');
});

test('restoring an archived note does not write over the note that took its name', async () => {
  const v = await vault();
  const old = await v.note('A', 'old');
  await deleteNote(db, v.o, old.id);
  const now = await v.note('A', 'new');
  const git = { versionText: async () => 'old', scheduleSnapshot() {} } as unknown as VaultGit;
  const back = (await restoreNoteVersion(db, git, v.o, old.id, 'abcdef1'))!;
  assert.equal(back.path, 'A 2.md');
  assert.equal((await getNote(db, v.o, now.id))!.body.trim(), 'new');
});
