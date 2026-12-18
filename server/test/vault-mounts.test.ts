// vault-mounts.test.ts — moving notes between mounts, and the folders that can't move
// (docs/MOVE_BETWEEN_MOUNTS.md). The suite can't create mounts, so `rename` is made to fail the
// way it does across two of them, and the list of mounts is replaced.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type TestContext, after, test } from 'node:test';
import { createFolder, listFolders } from '../src/services/folders.js';
import { createLabel } from '../src/services/labels.js';
import { createNote, getNote, listNotes, scanVault } from '../src/services/notes.js';
import { mountTable } from '../src/vault-mounts.js';
import { buildTestApp, createAndLogin } from './support/app.js';

const VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-mounts-'));
const BACKUPS = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-mounts-backup-'));
process.env.VAULT_DIR = VAULT;
const { app, db, sqlite } = await buildTestApp();

after(async () => {
  await app.close();
  fs.rmSync(VAULT, { recursive: true, force: true });
  fs.rmSync(BACKUPS, { recursive: true, force: true });
});

// A user with an `Ideas` folder in the main space and `My Space`, a mount, both with a note.
let users = 0;
async function vault(t: TestContext) {
  const username = `mounts${++users}`;
  const creds = { username, email: `${username}@example.com`, password: 'Sup3r!secret' };
  const { user, cookie } = await createAndLogin(app, db, creds);
  const o = user.id;
  const at = (p: string) => path.join(VAULT, o, p);
  const ideas = await createFolder(db, o, { name: 'Ideas' });
  const space = await createFolder(db, o, { name: 'My Space' });
  const inside = (p: string) => p === at('My Space') || p.startsWith(`${at('My Space')}/`);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (inside(from) !== inside(to))
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    rename(from, to);
  });
  const real = fs.realpathSync(at('My Space')).replaceAll(' ', '\\040');
  t.mock.method(
    mountTable,
    'read',
    () => `22 1 0:1 / / rw - zfs root rw\n31 22 0:1 /space ${real} rw,relatime - zfs root rw\n`,
  );
  return {
    o,
    at,
    ideas,
    space,
    call: (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object, headers = {}) =>
      app.inject({ method, url, payload, headers: { cookie, ...headers } }),
    // every file under the user's folder with its text, to show that nothing changed
    files: () =>
      Object.fromEntries(
        fs
          .readdirSync(at(''), { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => path.join(e.parentPath, e.name))
          .sort()
          .map((f) => [path.relative(at(''), f), fs.readFileSync(f, 'utf8')]),
      ),
  };
}

test('a note moves to another mount and back with its id, links, labels and history', async (t) => {
  const v = await vault(t);
  const label = await createLabel(db, v.o, { name: 'draft' });
  const note = await createNote(db, v.o, {
    title: 'Plan',
    body: 'first words',
    folderId: v.ideas.id,
    labels: [label.id],
  });
  const other = await createNote(db, v.o, { title: 'Other', body: 'see [[Plan]]' });
  const backlinks = () =>
    sqlite.prepare('SELECT * FROM note_links WHERE target_id = ?').all(note.id) as unknown[];
  const links = backlinks();
  assert.equal(links.length, 1);
  const old = new Date('2026-01-02T03:04:05Z');
  fs.utimesSync(v.at('Ideas/Plan.md'), old, old);
  const text = fs.readFileSync(v.at('Ideas/Plan.md'), 'utf8');

  sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(BACKUPS);
  try {
    assert.ok(await app.vaultGit.snapshotNow('before'));
    const res = await v.call('PUT', `/api/notes/${note.id}`, { folderId: v.space.id });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().id, note.id);
    assert.equal(res.json().path, 'My Space/Plan.md');
    assert.equal(res.json().folderId, v.space.id);
    assert.deepEqual(res.json().labels, [label.id]);
    assert.ok(!fs.existsSync(v.at('Ideas/Plan.md')));
    assert.equal(fs.readFileSync(v.at('My Space/Plan.md'), 'utf8'), text);
    assert.equal(fs.statSync(v.at('My Space/Plan.md')).mtime.toISOString(), old.toISOString());
    assert.deepEqual(backlinks(), links);
    assert.ok(await app.vaultGit.snapshotNow('after'));
    const history = await v.call('GET', `/api/notes/${note.id}/history`);
    assert.equal(history.json().length, 2, 'the version from before the move is there');
  } finally {
    sqlite.prepare('UPDATE backup_config SET enabled = 0 WHERE id = 1').run();
  }

  const scan = await scanVault(db, v.o);
  assert.deepEqual(scan.copies, []);
  assert.equal(scan.tombstoned, 0);

  // back, with an edit and a new title in the same save
  const back = await v.call('PUT', `/api/notes/${note.id}`, {
    folderId: v.ideas.id,
    title: 'Plan B',
    body: 'second words',
  });
  assert.equal(back.json().path, 'Ideas/Plan B.md');
  assert.equal((await getNote(db, v.o, note.id))?.body.trim(), 'second words');
  assert.deepEqual(
    Object.keys(v.files()).filter((f) => !f.endsWith('.json')),
    ['Ideas/Plan B.md', 'Other.md'],
  );
  assert.ok(other.id);
});

test('a name already taken on the other mount gets a number, as with any move', async (t) => {
  const v = await vault(t);
  const there = await createNote(db, v.o, { title: 'Same', body: 'there', folderId: v.space.id });
  const note = await createNote(db, v.o, { title: 'Same', body: 'here', folderId: v.ideas.id });
  const res = await v.call('PUT', `/api/notes/${note.id}`, { folderId: v.space.id });
  assert.equal(res.json().path, 'My Space/Same 2.md');
  assert.equal((await getNote(db, v.o, there.id))?.body.trim(), 'there');
});

// Each way a move can fail halfway: the note stays where it was, with its old text and nothing
// left behind, and the answer says why.
const failures: {
  name: string;
  status: number;
  says: RegExp;
  arrange: (t: TestContext, v: Awaited<ReturnType<typeof vault>>) => void;
  changes?: Record<string, string>; // what something outside tdx did meanwhile
}[] = [
  {
    name: 'a file created at the destination during the move',
    status: 409,
    says: /a file with that name was just created there/,
    arrange: (t, v) => {
      const link = fs.linkSync;
      t.mock.method(fs, 'linkSync', (from: string, to: string) => {
        fs.writeFileSync(v.at('My Space/Note.md'), 'theirs');
        link(from, to);
      });
    },
    changes: { 'My Space/Note.md': 'theirs' },
  },
  {
    name: 'the original saved by another editor during the move',
    status: 412,
    says: /stale/,
    arrange: (t, v) => {
      const link = fs.linkSync;
      t.mock.method(fs, 'linkSync', (from: string, to: string) => {
        link(from, to);
        fs.appendFileSync(v.at('Ideas/Note.md'), 'more');
      });
    },
  },
  {
    name: 'an original that cannot be removed',
    status: 409,
    says: /permission denied\. The original is unchanged/,
    arrange: (t, v) => {
      const unlink = fs.unlinkSync;
      t.mock.method(fs, 'unlinkSync', (file: string) => {
        if (file === v.at('Ideas/Note.md'))
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        unlink(file);
      });
    },
  },
  {
    name: 'a full disk',
    status: 409,
    says: /no space left on device\. The original is unchanged/,
    arrange: (t) => {
      t.mock.method(fs, 'fsyncSync', () => {
        throw Object.assign(new Error('ENOSPC: no space left on device, fsync'), {
          code: 'ENOSPC',
        });
      });
    },
  },
];
for (const f of failures)
  test(`nothing is lost or left behind by ${f.name}`, async (t) => {
    const v = await vault(t);
    const note = await createNote(db, v.o, { title: 'Note', body: 'old', folderId: v.ideas.id });
    const before = v.files();
    f.arrange(t, v);
    const res = await v.call('PUT', `/api/notes/${note.id}`, {
      folderId: v.space.id,
      body: 'edited',
    });
    assert.equal(res.statusCode, f.status, res.body);
    assert.match(res.json().error, f.says);
    assert.ok(!res.body.includes(VAULT), 'no server paths in the message');
    const after = v.files();
    if (f.status === 412) {
      assert.equal(after['Ideas/Note.md'], `${before['Ideas/Note.md']}more`);
      before['Ideas/Note.md'] = after['Ideas/Note.md'];
    }
    assert.deepEqual(after, { ...before, ...f.changes });
    assert.equal((await getNote(db, v.o, note.id))?.path, 'Ideas/Note.md');
  });

test('a mount cannot be moved, renamed or deleted, but its color can change', async (t) => {
  const v = await vault(t);
  const url = `/api/folders/${v.space.id}`;
  const before = v.files();
  const rows = await listFolders(db, v.o);
  for (const res of [
    await v.call('PUT', url, { name: 'Renamed' }),
    await v.call('PUT', url, { parentId: v.ideas.id }),
    await v.call('DELETE', url), // empty, which tdx would otherwise delete
  ]) {
    assert.equal(res.statusCode, 409, res.body);
    assert.match(res.json().error, /^"My Space" is set up on the server as a separate mount/);
  }
  assert.deepEqual(v.files(), before);
  assert.deepEqual(await listFolders(db, v.o), rows);

  // the browser sends every field with each save
  const styled = await v.call('PUT', url, { name: 'My Space', parentId: null, color: '#123456' });
  assert.equal(styled.statusCode, 200, styled.body);
  assert.equal(styled.json().color, '#123456');
});

test('a folder with a mount inside it cannot be moved, renamed or deleted either', async (t) => {
  const v = await vault(t);
  const real = fs.realpathSync(v.at('Ideas'));
  fs.mkdirSync(v.at('Ideas/Deep/Er'), { recursive: true });
  t.mock.method(mountTable, 'read', () => `31 22 0:1 / ${real}/Deep/Er rw - zfs root rw\n`);
  const url = `/api/folders/${v.ideas.id}`;
  const before = v.files();
  for (const res of [await v.call('PUT', url, { name: 'Renamed' }), await v.call('DELETE', url)]) {
    assert.equal(res.statusCode, 409, res.body);
    assert.match(res.json().error, /^"Ideas" can't be .* because "Er" inside it/);
  }
  assert.deepEqual(v.files(), before);

  // one whose name only starts the same isn't a mount
  const alike = await createFolder(db, v.o, { name: 'Ide' });
  const res = await v.call('PUT', `/api/folders/${alike.id}`, { name: 'Other' });
  assert.equal(res.statusCode, 200, res.body);
});

test('a folder is not moved to another mount, and says so', async (t) => {
  const v = await vault(t);
  await createNote(db, v.o, { title: 'In', folderId: v.ideas.id });
  const before = v.files();
  const rows = await listFolders(db, v.o);
  const res = await v.call('PUT', `/api/folders/${v.ideas.id}`, { parentId: v.space.id });
  assert.equal(res.statusCode, 409, res.body);
  assert.match(res.json().error, /tdx moves single notes between mounts, not folders/);
  assert.deepEqual(v.files(), before);
  assert.deepEqual(await listFolders(db, v.o), rows);
  assert.deepEqual(
    (await listNotes(db, v.o)).map((n) => n.path),
    ['Ideas/In.md'],
  );
});

test('a folder the disk will not delete stays in tdx', async (t) => {
  const v = await vault(t);
  t.mock.method(fs, 'rmSync', () => {
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
  });
  const res = await v.call('DELETE', `/api/folders/${v.ideas.id}`);
  t.mock.restoreAll();
  assert.equal(res.statusCode, 409, res.body);
  assert.match(res.json().error, /couldn't be deleted: permission denied/);
  assert.ok((await listFolders(db, v.o)).some((f) => f.id === v.ideas.id));
});

test('without a list of mounts, none are seen', async (t) => {
  const v = await vault(t);
  t.mock.method(mountTable, 'read', () => '');
  const res = await v.call('DELETE', `/api/folders/${v.ideas.id}`);
  assert.equal(res.statusCode, 204);
});
