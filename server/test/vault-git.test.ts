// vault-git.test.ts — the git-based vault backup. Exercises the DB-free core
// (commitVault) for the snapshot/skip/restore round trip, and snapshotVault against a
// real in-memory DB for the enabled-gate + status recording. Uses real `git` (present
// in dev + CI), temp dirs mkdtemp'd and cleaned in `after`, mirroring backup-extra.test.

import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { openDatabase } from '../src/db.js';
import type { Sqlite } from '../src/db.js';
import { commitVault, createVaultGit, packVault, snapshotVault } from '../src/vault-git.js';

const committer = { name: 'alice', email: 'alice@tdx.local' };
const tmpDirs: string[] = [];

function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function git(gitDir: string, args: string[]): string {
  return execFileSync('git', args, { env: { ...process.env, GIT_DIR: gitDir } }).toString();
}
function countCommits(gitDir: string): number {
  try {
    return Number(git(gitDir, ['rev-list', '--count', 'HEAD']).trim());
  } catch {
    return 0; // no commits yet → `rev-list HEAD` errors
  }
}

after(() => {
  // node runs each test file in its own process, so VAULT_DIR set below can't leak
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

test('commitVault: empty vault makes no commit', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const res = await commitVault({ vaultDir, gitDir, committer, reason: 'test', now: 't0' });
  assert.equal(res.committed, false);
  assert.equal(countCommits(gitDir), 0);
});

test('commitVault: add → skip-if-clean → modify, plus restore round trip', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const owner = 'owner1';
  fs.mkdirSync(path.join(vaultDir, owner), { recursive: true });
  const note = path.join(vaultDir, owner, 'n.md');

  fs.writeFileSync(note, 'v1\n');
  let res = await commitVault({ vaultDir, gitDir, committer, reason: 'save', now: 't1' });
  assert.equal(res.committed, true);
  assert.equal(countCommits(gitDir), 1);

  // no change → skipped, still one commit
  res = await commitVault({ vaultDir, gitDir, committer, reason: 'save', now: 't2' });
  assert.equal(res.committed, false);
  assert.equal(countCommits(gitDir), 1);

  // modify → second commit
  fs.writeFileSync(note, 'v2\n');
  res = await commitVault({ vaultDir, gitDir, committer, reason: 'save', now: 't3' });
  assert.equal(res.committed, true);
  assert.equal(countCommits(gitDir), 2);

  // restore round trip: the previous version is recoverable from history
  assert.equal(git(gitDir, ['show', `HEAD~1:${owner}/n.md`]), 'v1\n');

  // the vault stays clean — the git dir is separate, no .git inside it
  assert.equal(fs.existsSync(path.join(vaultDir, '.git')), false);
});

test('commitVault: editor/OS cruft is ignored', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  fs.mkdirSync(path.join(vaultDir, 'owner1', '.obsidian'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'owner1', '.obsidian', 'workspace.json'), '{}');
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'real.md'), 'hi\n');

  const res = await commitVault({ vaultDir, gitDir, committer, reason: 'test', now: 't' });
  assert.equal(res.committed, true);
  const tracked = git(gitDir, ['ls-files']);
  assert.ok(tracked.includes('owner1/real.md'));
  assert.ok(!tracked.includes('.obsidian'));
});

test('commitVault: the sync client’s files are ignored, also in a repo made before the rule', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const own = (p: string) => path.join(vaultDir, 'owner1', p);
  const opts = { vaultDir, gitDir, committer, reason: 'test', now: 't' };
  fs.mkdirSync(own('Sub'), { recursive: true });
  fs.writeFileSync(own('first.md'), 'hi\n');
  await commitVault(opts);
  // what an older version left behind: an exclude file without the newer rules
  fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), '.obsidian/\n');

  fs.mkdirSync(own('.space'));
  for (const f of [
    '.space/readme.md',
    '.OpenCloudSync.log',
    '.OpenCloudSync.log.1',
    '.sync_journal.db',
    '.sync_journal.db-wal',
    'Sub/.Half Note.md.~1a2b3c4d',
  ])
    fs.writeFileSync(own(f), 'x');
  assert.equal((await commitVault(opts)).committed, false); // nothing but sync files → no snapshot

  // everything else in the space is still kept, markdown or not
  const kept = ['Sub/.tdx-folder.json', 'Sub/photo.png', 'a ~draft.md', 'x (conflicted copy).md'];
  for (const f of kept) fs.writeFileSync(own(f), 'x');
  await commitVault(opts);
  assert.deepEqual(
    git(gitDir, ['ls-files', '-z']).split('\0').filter(Boolean).sort(),
    ['first.md', ...kept].map((f) => `owner1/${f}`).sort(),
  );
});

test('commitVault: an over-size file is never stored, not even as an unused object', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  fs.mkdirSync(path.join(vaultDir, 'owner1'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'small.md'), 'hi\n'); // 3 bytes
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'big.md'), 'x'.repeat(100)); // 100 bytes
  const res = await commitVault({
    vaultDir,
    gitDir,
    committer,
    reason: 'test',
    now: 't',
    ignoreRules: { maxBytes: 10 },
  });
  assert.equal(res.committed, true);
  const tracked = git(gitDir, ['ls-files']);
  assert.ok(tracked.includes('owner1/small.md'));
  assert.ok(!tracked.includes('owner1/big.md')); // over the 10-byte cap → never committed
  // and never written into the repository either (adding first and unstaging after did that)
  const blob = git(gitDir, ['hash-object', path.join(vaultDir, 'owner1', 'big.md')]).trim();
  assert.throws(() => git(gitDir, ['cat-file', '-e', blob]));
});

test('commitVault: an over-size file with nothing else changed is a clean run, not a failure', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const ignoreRules = { maxBytes: 10 };
  const opts = { vaultDir, gitDir, committer, reason: 'test', now: 't', ignoreRules };
  fs.writeFileSync(path.join(vaultDir, 'small.md'), 'hi');
  await commitVault(opts);
  fs.writeFileSync(path.join(vaultDir, 'big.png'), 'x'.repeat(100)); // never tracked
  assert.deepEqual(await commitVault(opts), { committed: false, changed: 0, skipped: [] });
  fs.writeFileSync(path.join(vaultDir, 'small.md'), 'x'.repeat(100)); // tracked, then outgrew it
  assert.deepEqual(await commitVault(opts), { committed: false, changed: 0, skipped: [] });
});

test("commitVault: each user's rules leave out their own files only, slashes and all", async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  for (const o of ['owner1', 'owner2']) {
    fs.mkdirSync(path.join(vaultDir, o, 'Folder', 'Sub'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, o, 'keep.md'), 'k\n');
    fs.writeFileSync(path.join(vaultDir, o, 'skip.pdf'), 'pdf');
    fs.writeFileSync(path.join(vaultDir, o, 'Folder', 'Sub', 'a.md'), 'a\n');
  }
  const res = await commitVault({
    vaultDir,
    gitDir,
    committer,
    reason: 'test',
    now: 't',
    ignoreRules: { byOwner: { owner1: ['*.pdf', 'Folder/Sub/'] }, maxBytes: null },
  });
  assert.equal(res.committed, true);
  const tracked = git(gitDir, ['ls-files']).split('\n');
  assert.ok(tracked.includes('owner1/keep.md'));
  assert.ok(!tracked.includes('owner1/skip.pdf'));
  assert.ok(!tracked.includes('owner1/Folder/Sub/a.md')); // a pattern with a slash works too
  assert.ok(tracked.includes('owner2/skip.pdf')); // owner1's rules aren't owner2's
  assert.ok(tracked.includes('owner2/Folder/Sub/a.md'));
});

test('commitVault: a file a new rule covers is dropped from the next snapshot', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const proj = path.join(vaultDir, 'owner1', 'Book.scriv', 'Files');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'x.rtf'), 'v1');
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'n\n');
  const opts = { vaultDir, gitDir, committer, reason: 'test', now: 't' };
  await commitVault(opts);
  assert.ok(git(gitDir, ['ls-files']).includes('owner1/Book.scriv/Files/x.rtf'));
  fs.writeFileSync(path.join(proj, 'x.rtf'), 'v2'); // changed after the rule: still not kept
  const res = await commitVault({
    ...opts,
    ignoreRules: { byOwner: { owner1: ['*.scriv/'] }, maxBytes: null },
  });
  assert.equal(res.committed, true);
  const tracked = git(gitDir, ['ls-files']);
  assert.ok(!tracked.includes('Book.scriv'));
  assert.ok(tracked.includes('owner1/n.md'));
  assert.equal(fs.readFileSync(path.join(proj, 'x.rtf'), 'utf8'), 'v2'); // the file is untouched
});

test('commitVault: a git repository inside the vault is left out and named, not a failure', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const gitDir = path.join(mkTmp('tdx-git-'), 'vault.git');
  const inner = (name: string) => {
    const d = path.join(vaultDir, 'owner1', name);
    fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: d, env: { ...process.env, GIT_DIR: '.git' } });
    fs.writeFileSync(path.join(d, 'x.md'), name);
    return d;
  };
  inner('empty-repo'); // no commits: `git add -A` used to fail on it, stopping every snapshot
  const full = inner('full-repo');
  const env = { ...process.env, GIT_DIR: path.join(full, '.git'), GIT_WORK_TREE: full };
  execFileSync('git', ['add', '-A'], { cwd: full, env });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], {
    cwd: full,
    env,
  });
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'n\n');
  const res = await commitVault({ vaultDir, gitDir, committer, reason: 'test', now: 't' });
  assert.equal(res.committed, true);
  assert.deepEqual(res.skipped.sort(), ['owner1/empty-repo', 'owner1/full-repo']);
  assert.deepEqual(git(gitDir, ['ls-files']).trim().split('\n'), ['owner1/n.md']);
});

test('snapshotVault: commits and records ok status when backups are enabled', async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const backupDir = mkTmp('tdx-backup-');
  process.env.VAULT_DIR = vaultDir;
  const { sqlite } = openDatabase(':memory:');
  sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(backupDir);
  fs.mkdirSync(path.join(vaultDir, 'owner1'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'hello\n');

  const res = await snapshotVault(sqlite, { reason: 'test' });
  assert.ok(res?.committed);

  const cfg = sqlite
    .prepare(
      'SELECT vault_last_status, vault_last_error, vault_last_run_at FROM backup_config WHERE id = 1',
    )
    .get() as {
    vault_last_status: string;
    vault_last_error: string | null;
    vault_last_run_at: string;
  };
  assert.equal(cfg.vault_last_status, 'ok');
  assert.equal(cfg.vault_last_error, null);
  assert.ok(cfg.vault_last_run_at);
  assert.ok(fs.existsSync(path.join(backupDir, 'vault.git', 'HEAD')));
  sqlite.close();
});

test('snapshotVault: no-op when backups are disabled', async () => {
  const { sqlite } = openDatabase(':memory:'); // enabled defaults to 0
  const res = await snapshotVault(sqlite, { reason: 'test' });
  assert.equal(res, null);
  const cfg = sqlite.prepare('SELECT vault_last_status FROM backup_config WHERE id = 1').get() as {
    vault_last_status: string | null;
  };
  assert.equal(cfg.vault_last_status, null); // nothing recorded when gated off
  sqlite.close();
});

// ---- version-control helpers (docs/VAULT_VERSION_CONTROL.md) ----------------
// Set up an enabled backup over a fresh vault + a createVaultGit handle.
function setupRepo(): { sqlite: Sqlite; vaultDir: string; vg: ReturnType<typeof createVaultGit> } {
  const vaultDir = mkTmp('tdx-vault-');
  const backupDir = mkTmp('tdx-backup-');
  process.env.VAULT_DIR = vaultDir;
  const { sqlite } = openDatabase(':memory:');
  sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(backupDir);
  fs.mkdirSync(path.join(vaultDir, 'owner1'), { recursive: true });
  return { sqlite, vaultDir, vg: createVaultGit(sqlite) };
}

test('vaultGit.history + versionText: versions across an edit', async () => {
  const { sqlite, vaultDir, vg } = setupRepo();
  const note = path.join(vaultDir, 'owner1', 'n.md');
  fs.writeFileSync(note, 'v1\n');
  await snapshotVault(sqlite, { reason: 'save' });
  fs.writeFileSync(note, 'v2\n');
  await snapshotVault(sqlite, { reason: 'save' });

  const hist = await vg.history('owner1', 'n.md');
  assert.equal(hist.length, 2);
  assert.match(hist[0].ref, /^[0-9a-f]{40}$/);
  assert.ok(hist[0].timestamp);
  assert.equal(await vg.versionText('owner1', 'n.md', hist[1].ref), 'v1\n'); // older
  assert.equal(await vg.versionText('owner1', 'n.md', hist[0].ref), 'v2\n'); // newer
  sqlite.close();
});

// loose objects live in two-hex-digit dirs; packed ones under objects/pack
function looseObjects(gitDir: string): number {
  const objects = path.join(gitDir, 'objects');
  return fs
    .readdirSync(objects)
    .filter((d) => /^[0-9a-f]{2}$/.test(d))
    .reduce((n, d) => n + fs.readdirSync(path.join(objects, d)).length, 0);
}

test('packVault: packs loose objects and leaves history unchanged', async () => {
  const { sqlite, vaultDir, vg } = setupRepo();
  const { dir } = sqlite.prepare('SELECT dir FROM backup_config WHERE id = 1').get() as {
    dir: string;
  };
  const gitDir = path.join(dir, 'vault.git');
  assert.equal(await packVault(sqlite), false, 'no repo yet: nothing to pack');

  const note = path.join(vaultDir, 'owner1', 'n.md');
  for (const v of ['v1', 'v2', 'v3']) {
    fs.writeFileSync(note, `${v}\n`);
    await snapshotVault(sqlite, { reason: 'save' });
  }
  const before = await vg.history('owner1', 'n.md');
  assert.ok(looseObjects(gitDir) > 0);

  assert.equal(await packVault(sqlite), true);
  assert.equal(looseObjects(gitDir), 0);
  assert.deepEqual(await vg.history('owner1', 'n.md'), before);
  assert.equal(await vg.versionText('owner1', 'n.md', before[2].ref), 'v1\n');

  // snapshots still land on a packed repo
  fs.writeFileSync(note, 'v4\n');
  await snapshotVault(sqlite, { reason: 'save' });
  assert.equal((await vg.history('owner1', 'n.md')).length, 4);
  sqlite.close();
});

test('packVault: a failure is logged, not thrown, and later snapshots still run', async (t) => {
  const { sqlite, vaultDir } = setupRepo();
  const { dir } = sqlite.prepare('SELECT dir FROM backup_config WHERE id = 1').get() as {
    dir: string;
  };
  const head = path.join(dir, 'vault.git', 'HEAD');
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'v1\n');
  await snapshotVault(sqlite, { reason: 'save' });
  const good = fs.readFileSync(head);
  const logged = t.mock.method(console, 'error', () => {});

  fs.writeFileSync(head, 'not a ref\n'); // git no longer recognizes the repo
  assert.equal(await packVault(sqlite), false);
  assert.equal(logged.mock.callCount(), 1);

  fs.writeFileSync(head, good);
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'v2\n');
  assert.ok((await snapshotVault(sqlite, { reason: 'save' }))?.committed);
  sqlite.close();
});

test('packVault: no-op when backups are disabled', async () => {
  const { sqlite } = openDatabase(':memory:');
  assert.equal(await packVault(sqlite), false);
  sqlite.close();
});

test('vaultGit.history: empty + enabled()=false when backups are off', async () => {
  const { sqlite } = openDatabase(':memory:');
  const vg = createVaultGit(sqlite);
  assert.deepEqual(await vg.history('owner1', 'n.md'), []);
  assert.equal(vg.enabled(), false);
  sqlite.close();
});

test('vaultGit: read/restore/purge guards are safe when backups are disabled', async () => {
  const { sqlite } = openDatabase(':memory:'); // enabled defaults to 0
  const vg = createVaultGit(sqlite);
  assert.equal(await vg.lastLiveRef('o', 'n.md'), null);
  await assert.rejects(() => vg.versionText('o', 'n.md', 'a'.repeat(40))); // throws → route 409/404
  await vg.purgePath('o', 'n.md'); // no-op, no throw
  vg.writeExclude(); // no-op
  sqlite.close();
});

test("snapshotVault: honors each user's rules and records the repositories it left out", async () => {
  const vaultDir = mkTmp('tdx-vault-');
  const backupDir = mkTmp('tdx-backup-');
  process.env.VAULT_DIR = vaultDir;
  const { sqlite } = openDatabase(':memory:');
  sqlite.prepare('UPDATE backup_config SET enabled = 1, dir = ? WHERE id = 1').run(backupDir);
  sqlite
    .prepare(
      "INSERT INTO users (id, username, email, password_hash, created_at, updated_at, ignore_rules) VALUES ('owner1', 'u1', 'u1@x', 'h', 't', 't', ?)",
    )
    .run(JSON.stringify(['*.pdf']));
  const nested = path.join(vaultDir, 'owner1', 'repo');
  fs.mkdirSync(nested, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: nested, env: { ...process.env, GIT_DIR: '.git' } });
  fs.mkdirSync(path.join(vaultDir, 'owner1'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'keep.md'), 'k\n');
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'doc.pdf'), 'pdf');
  await snapshotVault(sqlite, { reason: 'save' });
  const tracked = git(path.join(backupDir, 'vault.git'), ['ls-files']);
  assert.ok(tracked.includes('owner1/keep.md'));
  assert.ok(!tracked.includes('doc.pdf')); // the user's rule, applied via info/exclude
  const cfg = sqlite
    .prepare('SELECT vault_last_status, vault_skipped FROM backup_config')
    .get() as {
    vault_last_status: string;
    vault_skipped: string;
  };
  assert.equal(cfg.vault_last_status, 'ok');
  assert.deepEqual(JSON.parse(cfg.vault_skipped), ['owner1/repo']);
  sqlite.close();
});

test('vaultGit.versionText: a bad ref is rejected', async () => {
  const { sqlite, vaultDir, vg } = setupRepo();
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'n.md'), 'v1\n');
  await snapshotVault(sqlite, { reason: 'save' });
  await assert.rejects(() => vg.versionText('owner1', 'n.md', 'not-a-ref'));
  sqlite.close();
});

test('vaultGit.lastLiveRef: newest ref where the file still existed (skips the deletion)', async () => {
  const { sqlite, vaultDir, vg } = setupRepo();
  const note = path.join(vaultDir, 'owner1', 'n.md');
  fs.writeFileSync(note, 'live\n');
  await snapshotVault(sqlite, { reason: 'save' });
  fs.unlinkSync(note); // the newest commit touching the path is the deletion (path absent there)
  await snapshotVault(sqlite, { reason: 'delete' });

  const ref = await vg.lastLiveRef('owner1', 'n.md');
  assert.ok(ref);
  assert.equal(await vg.versionText('owner1', 'n.md', ref as string), 'live\n');
  sqlite.close();
});

test('vaultGit.purgePath: obliterates a path from all history, other notes survive', async () => {
  const { sqlite, vaultDir, vg } = setupRepo();
  const keep = path.join(vaultDir, 'owner1', 'keep.md');
  const secret = path.join(vaultDir, 'owner1', 'secret.md');
  fs.writeFileSync(keep, 'keeper\n');
  fs.writeFileSync(secret, 'SSN 123-45-6789\n');
  await snapshotVault(sqlite, { reason: 'save' });
  fs.writeFileSync(secret, 'SSN 123-45-6789 (edited)\n');
  await snapshotVault(sqlite, { reason: 'save' });
  assert.ok((await vg.history('owner1', 'secret.md')).length >= 2); // it's in history

  fs.unlinkSync(secret); // archived: file already removed from the vault before purge
  await vg.purgePath('owner1', 'secret.md');

  assert.deepEqual(await vg.history('owner1', 'secret.md'), []); // gone from every commit
  assert.ok((await vg.history('owner1', 'keep.md')).length >= 1); // the other note keeps its history
  assert.ok(fs.existsSync(keep));
  // the repo survived the rewrite — a fresh snapshot still commits
  fs.writeFileSync(path.join(vaultDir, 'owner1', 'after.md'), 'still working\n');
  const res = await snapshotVault(sqlite, { reason: 'save' });
  assert.ok(res?.committed);
  sqlite.close();
});
