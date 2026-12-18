// vault-settings.test.ts — each user's ignore rules (docs/IGNORE_RULES.md) through the API and the
// scan: what they hide, what they refuse, who can change the size cap, the preview, the migration
// that gave every user the old server-wide list, and folders that hold no notes.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import Database from 'better-sqlite3';
import { applyMigrations } from '../src/db.js';
import { createFolder, listFolders } from '../src/services/folders.js';
import { createLabel } from '../src/services/labels.js';
import { createNote, getNote, listNotes, scanVault } from '../src/services/notes.js';
import { parseMaxBytes } from '../src/services/vault-settings.js';
import { buildTestApp, createAndLogin } from './support/app.js';

const VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-rules-'));
const BACKUPS = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-rules-backup-'));
process.env.VAULT_DIR = VAULT;
const { app, db, sqlite } = await buildTestApp();

let users = 0;
async function vault(isAdmin = true) {
  const username = `rules${++users}`;
  const creds = { username, email: `${username}@example.com`, password: 'Sup3r!secret' };
  const { user, cookie } = await createAndLogin(app, db, creds, { isAdmin });
  const o = user.id;
  const at = (p: string) => path.join(VAULT, o, p);
  fs.mkdirSync(at(''), { recursive: true });
  const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie } });
  return {
    o,
    at,
    call,
    write: (p: string, text: string) => {
      fs.mkdirSync(path.dirname(at(p)), { recursive: true });
      fs.writeFileSync(at(p), text);
    },
    rules: (globs: string[], maxBytes?: number | null) =>
      call('PUT', '/api/notes/vault/ignore-rules', { globs, maxBytes }),
    titles: async () => (await listNotes(db, o)).map((n) => n.title).sort(),
    folderPaths: async () => (await listFolders(db, o)).map((f) => f.path).sort(),
    scan: () => scanVault(db, o),
  };
}

// every `.tdx-folder.json` under a dir
function markersUnder(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.name === '.tdx-folder.json')
    .map((e) => path.join(e.parentPath, e.name));
}

after(async () => {
  await app.close();
  fs.rmSync(VAULT, { recursive: true, force: true });
  fs.rmSync(BACKUPS, { recursive: true, force: true });
});

test('parseMaxBytes: a positive number, floored; anything else is no cap', () => {
  assert.equal(parseMaxBytes(JSON.stringify({ maxBytes: 1500.9 })), 1500);
  assert.equal(parseMaxBytes(JSON.stringify({ maxBytes: 0 })), null);
  assert.equal(parseMaxBytes(JSON.stringify({ maxBytes: -5 })), null);
  assert.equal(parseMaxBytes('not json'), null);
  assert.equal(parseMaxBytes(null), null);
});

test('a Scrivener project: no rows, no folder files, not entered, nothing in history', async () => {
  const v = await vault();
  assert.equal((await v.rules(['*.scriv/'])).statusCode, 200);
  v.write('Book.scriv/Files/Data/1/content.rtf', 'rtf');
  v.write('Book.scriv/Notes/inside.md', 'a note inside the project');
  v.write('Book.scriv/Locked/x.rtf', 'x');
  fs.chmodSync(v.at('Book.scriv/Locked'), 0); // entering it would report it as unreadable
  v.write('Real/a.md', 'a');
  try {
    const s = await v.scan();
    assert.deepEqual(s.skipped, []);
    assert.deepEqual(await v.titles(), ['a']);
    assert.deepEqual(await v.folderPaths(), ['Real']);
    fs.chmodSync(v.at('Book.scriv/Locked'), 0o755);
    assert.deepEqual(markersUnder(v.at('Book.scriv')), []);
    assert.equal(
      fs.readFileSync(v.at('Book.scriv/Notes/inside.md'), 'utf8'),
      'a note inside the project',
    );

    sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(BACKUPS);
    assert.ok(await app.vaultGit.snapshotNow('test'));
    const tracked = execFileSync('git', ['ls-files'], {
      env: { ...process.env, GIT_DIR: path.join(BACKUPS, 'vault.git') },
    }).toString();
    assert.ok(tracked.includes(`${v.o}/Real/a.md`));
    assert.ok(!tracked.includes('Book.scriv'));
  } finally {
    fs.chmodSync(v.at('Book.scriv/Locked'), 0o755);
    sqlite.prepare('UPDATE backup_config SET enabled = 0 WHERE id = 1').run();
  }
});

test('a rule over notes tdx has: they leave untouched, and come back as they were', async () => {
  const v = await vault();
  const drafts = await createFolder(db, v.o, { name: 'Drafts' });
  const label = await createLabel(db, v.o, { name: 'keep' });
  const b = await createNote(db, v.o, { title: 'B', body: 'see [[A]]' });
  const a = await createNote(db, v.o, {
    title: 'A',
    body: 'see [[B]]',
    folderId: drafts.id,
    labels: [label.id],
  });
  assert.deepEqual(a.labels, [label.id]);
  const bytes = fs.readFileSync(v.at('Drafts/A.md'));

  const saved = await v.rules(['Drafts/']);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().hiddenNotes, 1);
  assert.deepEqual(await v.titles(), ['B']);
  assert.deepEqual(await v.folderPaths(), []);
  assert.deepEqual(fs.readFileSync(v.at('Drafts/A.md')), bytes); // byte for byte
  assert.ok(fs.existsSync(v.at('Drafts/.tdx-folder.json'))); // the files aren't touched
  // not a deleted note: the archive doesn't list it, and can't restore or delete it
  assert.deepEqual((await v.call('GET', '/api/notes/archived')).json(), []);
  sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(BACKUPS);
  try {
    const restore = await v.call('POST', `/api/notes/${a.id}/unarchive`);
    assert.equal(restore.statusCode, 409);
    assert.match(restore.json().error, /hidden by your ignore rules/);
  } finally {
    sqlite.prepare('UPDATE backup_config SET enabled = 0 WHERE id = 1').run();
  }
  assert.equal((await v.call('DELETE', `/api/notes/${a.id}/permanent`)).statusCode, 409);
  assert.ok(fs.existsSync(v.at('Drafts/A.md')));

  const back = await v.rules([]);
  assert.equal(back.json().hiddenNotes, 0);
  const again = (await getNote(db, v.o, a.id))!;
  assert.equal(again.readableId, a.readableId);
  assert.equal(again.folderId, drafts.id); // the same folder, by its marker
  assert.deepEqual(again.labels, [label.id]);
  const links = (id: string) =>
    (
      sqlite
        .prepare(
          "SELECT target_id FROM note_links WHERE origin_note_id = ? AND target_type = 'note'",
        )
        .all(id) as { target_id: string }[]
    ).map((r) => r.target_id);
  assert.deepEqual(links(a.id), [b.id]);
  assert.deepEqual(links(b.id), [a.id]);
});

test('creating, renaming or moving into what the rules cover is refused', async () => {
  const v = await vault();
  await v.rules(['Secret*', '*.scriv/', '/Archive/**/*.md']);
  const create = await v.call('POST', '/api/notes', { title: 'Secret plan' });
  assert.equal(create.statusCode, 409);
  assert.equal(
    create.json().error,
    'Your ignore rules cover "Secret plan.md", so tdx would hide it.',
  );
  assert.ok(!fs.existsSync(v.at('Secret plan.md')));

  const note = await createNote(db, v.o, { title: 'Plan' });
  const rename = await v.call('PUT', `/api/notes/${note.id}`, { title: 'Secret' });
  assert.equal(rename.statusCode, 409);
  assert.ok(fs.existsSync(v.at('Plan.md')));

  const folder = await v.call('POST', '/api/folders', { name: 'Book.scriv' });
  assert.equal(folder.statusCode, 409);
  assert.match(folder.json().error, /"Book\.scriv"/);
  assert.ok(!fs.existsSync(v.at('Book.scriv')));

  const ok = await createFolder(db, v.o, { name: 'Ok' });
  assert.equal(
    (await v.call('PUT', `/api/folders/${ok.id}`, { name: 'Ok.scriv' })).statusCode,
    409,
  );
  assert.ok(fs.existsSync(v.at('Ok')));

  // moving a folder is refused when a note in it would be hidden where it lands
  const archive = await createFolder(db, v.o, { name: 'Archive' });
  const notes = await createFolder(db, v.o, { name: 'Notes' });
  await createNote(db, v.o, { title: 'Inside', folderId: notes.id });
  const move = await v.call('PUT', `/api/folders/${notes.id}`, { parentId: archive.id });
  assert.equal(move.statusCode, 409);
  assert.match(move.json().error, /"Inside\.md"/);
  assert.ok(fs.existsSync(v.at('Notes/Inside.md')));
  // and so is moving a note there
  const into = await v.call('PUT', `/api/notes/${note.id}`, { folderId: archive.id });
  assert.equal(into.statusCode, 409);
  assert.ok(fs.existsSync(v.at('Plan.md')));
});

test('a folder holding only ignored files is not empty, so it is not deleted', async () => {
  const v = await vault();
  await v.rules(['*.jpg']);
  const f = await createFolder(db, v.o, { name: 'Covers' });
  v.write('Covers/front.jpg', 'jpg');
  assert.equal((await v.call('DELETE', `/api/folders/${f.id}`)).statusCode, 409);
  assert.ok(fs.existsSync(v.at('Covers/front.jpg')));
});

test("one user's rules hide nothing of another's", async () => {
  const one = await vault();
  const two = await vault();
  await createNote(db, one.o, { title: 'Mine' });
  await createNote(db, two.o, { title: 'Theirs' });
  await one.rules(['*.md']);
  assert.deepEqual(await one.titles(), []);
  assert.deepEqual(await two.titles(), ['Theirs']);
  await two.scan();
  assert.deepEqual(await two.titles(), ['Theirs']);
  assert.deepEqual((await two.call('GET', '/api/notes/vault/ignore-rules')).json().globs, []);
});

test('only an admin can change the size cap', async () => {
  const admin = await vault(true);
  const user = await vault(false);
  assert.equal((await user.rules(['*.pdf'], 1024)).statusCode, 403);
  assert.equal((await user.rules(['*.pdf'])).statusCode, 200); // left out: kept as it is
  assert.equal((await user.rules(['*.pdf'], null)).statusCode, 200); // sent unchanged
  const set = await admin.rules([], 2048);
  assert.equal(set.statusCode, 200);
  assert.equal(set.json().maxBytes, 2048);
  assert.equal((await user.call('GET', '/api/notes/vault/ignore-rules')).json().maxBytes, 2048);
  assert.equal((await user.rules(['*.pdf'], 2048)).statusCode, 200);
  assert.equal((await user.rules(['*.pdf'], null)).statusCode, 403); // a change again
  assert.equal((await admin.rules([], null)).json().maxBytes, null);
});

test('saving keeps the lines in order, repeats included, without blanks or comments', async () => {
  const v = await vault();
  const r = await v.rules(['*.docx', '', '# a note', '!keep.docx', '*.docx']);
  assert.deepEqual(r.json().globs, ['*.docx', '!keep.docx', '*.docx']);
});

test('the preview: notes and folders it would take out, each rule, and the paths', async () => {
  const v = await vault();
  const books = await createFolder(db, v.o, { name: 'Books' });
  const cover = await createFolder(db, v.o, { name: 'Cover', parentId: books.id });
  await createNote(db, v.o, { title: 'Front', folderId: cover.id });
  await createNote(db, v.o, { title: 'Back', folderId: cover.id });
  await createNote(db, v.o, { title: 'Overview', folderId: books.id });
  v.write('Books/Cover/front.jpg', 'jpg');
  v.write('x.pdf', 'pdf');
  const r = await v.call('POST', '/api/notes/vault/ignore-preview', {
    globs: ['/Books/**/Cover/', '*.pdf', '/Renamed/**/Cover/'],
  });
  assert.equal(r.statusCode, 200);
  const p = r.json();
  assert.equal(p.notes, 2);
  assert.equal(p.folders, 1);
  assert.deepEqual(p.rules, [
    { pattern: '/Books/**/Cover/', matches: 1 },
    { pattern: '*.pdf', matches: 1 },
    { pattern: '/Renamed/**/Cover/', matches: 0 }, // matches nothing: worth a look
  ]);
  assert.deepEqual(p.paths.sort(), ['Books/Cover/', 'x.pdf']); // a folder once
  assert.equal(p.truncated, false);
  assert.equal((await v.titles()).length, 3); // nothing written
});

test('folders with no notes under them are left alone; known ones stay', async () => {
  const v = await vault();
  v.write('Images/Covers/front.jpg', 'jpg');
  fs.mkdirSync(v.at('Empty'));
  v.write('Notes/Deep/x.md', 'x');
  const made = await createFolder(db, v.o, { name: 'Made in tdx' });
  await v.scan();
  assert.deepEqual(await v.folderPaths(), ['Made in tdx', 'Notes', 'Notes/Deep']);
  assert.deepEqual(markersUnder(v.at('Images')), []);
  assert.ok(!fs.existsSync(v.at('Empty/.tdx-folder.json')));

  // a note under a left-alone folder brings it in, with the folders above it
  v.write('Images/Covers/About.md', 'about');
  await v.scan();
  assert.deepEqual(await v.folderPaths(), [
    'Images',
    'Images/Covers',
    'Made in tdx',
    'Notes',
    'Notes/Deep',
  ]);

  // a folder known by its marker alone (a rebuilt database) stays, with its id
  sqlite.prepare('DELETE FROM folders WHERE id = ?').run(made.id);
  await v.scan();
  assert.equal((await listFolders(db, v.o)).find((f) => f.path === 'Made in tdx')?.id, made.id);
});

test('migration 016 gives every user the old server-wide list and keeps only the cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-mig-'));
  try {
    const all = path.join(import.meta.dirname, '..', 'migrations');
    for (const f of fs.readdirSync(all).filter((f) => f < '016'))
      fs.copyFileSync(path.join(all, f), path.join(dir, f));
    const s = new Database(':memory:');
    applyMigrations(s, dir);
    s.prepare('UPDATE backup_config SET vault_ignore_rules = ? WHERE id = 1').run(
      JSON.stringify({ globs: ['*.pdf', 'Scratch/'], maxBytes: 4096 }),
    );
    for (const u of ['u1', 'u2'])
      s.prepare(
        'INSERT INTO users (id, username, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(u, u, `${u}@x`, 'h', 't', 't');
    fs.copyFileSync(path.join(all, '016_ignore_rules_per_user.sql'), path.join(dir, '016.sql'));
    applyMigrations(s, dir);
    const rows = s.prepare('SELECT ignore_rules FROM users ORDER BY id').all() as {
      ignore_rules: string;
    }[];
    assert.deepEqual(
      rows.map((r) => JSON.parse(r.ignore_rules)),
      [
        ['*.pdf', 'Scratch/'],
        ['*.pdf', 'Scratch/'],
      ],
    );
    const cfg = s.prepare('SELECT vault_ignore_rules FROM backup_config').get() as {
      vault_ignore_rules: string;
    };
    assert.deepEqual(JSON.parse(cfg.vault_ignore_rules), { maxBytes: 4096 });
    s.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the backup status names the repositories history left out, by username', async () => {
  const v = await vault(true);
  const name = (await v.call('GET', '/api/auth/me')).json().username;
  sqlite
    .prepare('UPDATE backup_config SET vault_skipped = ? WHERE id = 1')
    .run(JSON.stringify([`${v.o}/Code/repo`, 'gone-user/x']));
  try {
    const r = await v.call('GET', '/api/backups/config');
    assert.deepEqual(r.json().vault_skipped, [`${name}/Code/repo`, 'gone-user/x']);
  } finally {
    sqlite.prepare('UPDATE backup_config SET vault_skipped = NULL WHERE id = 1').run();
  }
});
