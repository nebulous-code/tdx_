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
  updateFolder,
} from '../src/services/folders.js';
import { createNote, getNote, scanVault, updateNote } from '../src/services/notes.js';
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
  fs.mkdirSync(v.at('ReadOnly'));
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

test('the sync response carries the folders and what was skipped', async () => {
  const v = await vault();
  fs.mkdirSync(v.at('Made outside'));
  const r = await app.inject({
    method: 'POST',
    url: '/api/notes/sync?auto=true',
    headers: { cookie: v.cookie },
  });
  assert.deepEqual(r.json().skipped, []);
  assert.equal(r.json().folders[0].name, 'Made outside');
});
