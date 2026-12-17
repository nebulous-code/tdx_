// vault-scan.test.ts — scans that start on their own (a timer, window focus): a new note waits
// for its id, a vault that has vanished isn't a deletion, and scans take turns with changes.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createFolder } from '../src/services/folders.js';
import { createNote, scanVault, updateNote } from '../src/services/notes.js';
import { autoScanAll, startAutoScans } from '../src/vault-scan.js';
import { withVaultLock } from '../src/vault.js';
import { buildTestApp, createAndLogin } from './support/app.js';

const VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-autoscan-'));
process.env.VAULT_DIR = VAULT;

const ctx = await buildTestApp();
const app = ctx.app;
const git = app.vaultGit;
let users = 0;
async function newOwner() {
  const username = `auto${++users}`;
  const { user, cookie } = await createAndLogin(app, ctx.db, {
    username,
    email: `${username}@example.com`,
    password: 'Sup3r!secret',
  });
  const id = user.id;
  fs.mkdirSync(path.join(VAULT, id), { recursive: true });
  return { id, cookie, file: (p: string) => path.join(VAULT, id, p) };
}
const MIN = 60_000;
function write(file: string, text: string, ageMs: number) {
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(file, t, t);
}
const titles = async (owner: string) =>
  (
    await ctx.db
      .selectFrom('notes')
      .select('title')
      .where('owner_id', '=', owner)
      .where('tombstoned', '=', 0)
      .orderBy('title')
      .execute()
  ).map((r) => r.title);

after(async () => {
  await app.close();
  fs.rmSync(VAULT, { recursive: true, force: true });
});

test('an automatic scan leaves a new note alone until it has been quiet for 15 minutes', async () => {
  const o = await newOwner();
  write(o.file('fresh.md'), 'typing', 14 * MIN);
  write(o.file('ahead.md'), 'other clock', -2 * MIN);
  write(o.file('quiet.md'), 'done', 16 * MIN);
  write(o.file('future.md'), 'wrong date', -600 * MIN);
  write(o.file('known.md'), '---\nid: has-id\n---\n\nnew but has an id', 0);

  await scanVault(ctx.db, o.id, 'incremental', { auto: true });
  assert.deepEqual(await titles(o.id), ['future', 'known', 'quiet']);
  assert.equal(fs.readFileSync(o.file('fresh.md'), 'utf8'), 'typing'); // not written to

  // the sync button doesn't wait
  await scanVault(ctx.db, o.id);
  assert.deepEqual(await titles(o.id), ['ahead', 'fresh', 'future', 'known', 'quiet']);
  assert.match(fs.readFileSync(o.file('fresh.md'), 'utf8'), /^---\nid: /);
});

test('an automatic scan takes a vanished vault for a failure, not a deletion', async () => {
  const o = await newOwner();
  await createNote(ctx.db, o.id, { title: 'a' });
  fs.rmSync(path.join(VAULT, o.id), { recursive: true });

  await assert.rejects(scanVault(ctx.db, o.id, 'incremental', { auto: true }), /empty or missing/);
  assert.deepEqual(await titles(o.id), ['a']);

  const sync = (q: string) =>
    app.inject({ method: 'POST', url: `/api/notes/sync${q}`, headers: { cookie: o.cookie } });
  const auto = await sync('?auto=true');
  assert.equal(auto.statusCode, 409);
  assert.match(auto.json().error, /empty or missing/);

  assert.equal((await sync('')).json().tombstoned, 1); // the button is taken at its word
  assert.equal((await sync('?auto=true')).statusCode, 200); // nothing to lose any more
});

test('one user’s failing scan does not stop the others, and the timer runs them', async () => {
  const gone = await newOwner();
  await createNote(ctx.db, gone.id, { title: 'b' });
  fs.rmSync(path.join(VAULT, gone.id), { recursive: true });
  const ok = await newOwner();
  write(ok.file('old.md'), 'x', 20 * MIN);

  const errors: unknown[] = [];
  await autoScanAll(ctx.db, git, (e) => errors.push(e));
  assert.equal(errors.length, 1);
  assert.deepEqual(await titles(ok.id), ['old']);

  write(ok.file('later.md'), 'x', 20 * MIN);
  const stop = startAutoScans(ctx.db, git, () => {}, 20);
  for (let i = 0; i < 100 && (await titles(ok.id)).length < 2; i++)
    await new Promise((r) => setTimeout(r, 20));
  stop();
  assert.deepEqual(await titles(ok.id), ['later', 'old']);
});

test('scans and changes take turns', async () => {
  const o = await newOwner();
  const note = await createNote(ctx.db, o.id, { title: 'busy', body: 'v0' });
  const work: Promise<unknown>[] = [];
  for (let i = 1; i <= 15; i++) {
    work.push(updateNote(ctx.db, o.id, note.id, { body: `v${i}` }));
    work.push(scanVault(ctx.db, o.id, 'full', { auto: true }));
    work.push(createFolder(ctx.db, o.id, { name: `f${i}` }));
  }
  await Promise.all(work);
  const fts = ctx.sqlite.prepare('SELECT body FROM notes_fts WHERE note_id = ?').all(note.id) as {
    body: string;
  }[];
  assert.deepEqual(
    fts.map((r) => r.body.trim()),
    ['v15'],
  );
});

test('a failure inside the lock does not block what comes next', async () => {
  await assert.rejects(withVaultLock('x', () => Promise.reject(new Error('no'))));
  assert.equal(await withVaultLock('x', async () => 1), 1);
});
