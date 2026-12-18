// vault-git.ts — a git-based backup of the notes vault (docs/VAULT_BACKUP.md) plus the
// version-control layer on top of it (docs/VAULT_VERSION_CONTROL.md).
//
// Note *content* lives as .md files (+ binaries) under VAULT_DIR, one subdir per
// owner; the DB is only a rebuildable shadow. This snapshots that directory into a
// SEPARATE git dir (<backup_config.dir>/vault.git) so the history survives the vault
// dir being lost and no `.git` is ever placed inside the vault. It's "git as a
// snapshot log": linear, append-only, one branch.
//
// Two triggers, both gated by backup_config.enabled (one switch, both-or-nothing with
// the DB backup): the scheduled DB backup calls snapshotVault() from runBackup(), and
// a debounced commit-on-save fires from the mutating notes routes. Runs are serialized
// by a module-level mutex so the two can't race the same repo. Failures are recorded to
// the vault_last_* columns and never thrown.
//
// On top of that substrate, `createVaultGit` exposes read/restore/purge helpers to the
// notes routes: `history`/`versionText`/`lastLiveRef` (browse), `restore` orchestration
// lives in services/notes.ts, and `purgePath` (permanent delete — history rewrite) with
// `pause`/`resume` so the debounced commit loop can't race the rewrite.
//
// Single-repo-over-the-whole-vault is correct for a single user; per-owner commit
// attribution when notes sharing ships is a deferred seam — docs/AUTH_AND_SHARING.md §12.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BackupConfigTable, Sqlite } from './db.js';
import { excludeLines, parseGlobs } from './ignore-rules.js';
import { vaultBase } from './vault.js';

const execFileP = promisify(execFile);

// editor/OS cruft we never want in the snapshot. Written to <gitDir>/info/exclude —
// repo-local, so no .gitignore lands in the user's vault. Each user's own rules go above these,
// so a `!` line can't take one of them back: tdx depends on them.
const IGNORE = [
  '.obsidian/',
  '.DS_Store',
  '*.tmp',
  '*.swp',
  'Thumbs.db',
  // the OpenCloud sync client's own files, for a vault that is a synced space: its log, its
  // folder, its database (with -wal/-shm), and downloads still under way (`.Note.md.~1a2b3c`)
  '.OpenCloudSync.log*',
  '.space/',
  '.sync_journal.db*',
  '.*.~[0-9a-f]*',
];

const DEBOUNCE_MS = 5000;

export interface Committer {
  name: string;
  email: string;
}
export interface CommitResult {
  committed: boolean;
  changed: number;
  skipped: string[]; // git repositories inside the vault that were left out
}
export interface VaultVersion {
  ref: string;
  timestamp: string; // ISO (git author date)
  message: string;
}
// What history leaves out besides IGNORE: each user's ignore rules (docs/IGNORE_RULES.md), by
// owner id, and the server's size cap, enforced at staging time (info/exclude can't express size).
export interface HistoryRules {
  byOwner?: Record<string, string[]>;
  maxBytes: number | null;
}

// ---- ignore rules --------------------------------------------------------
function readHistoryRules(sqlite: Sqlite): HistoryRules {
  const byOwner: Record<string, string[]> = {};
  for (const u of sqlite.prepare('SELECT id, ignore_rules FROM users').all() as {
    id: string;
    ignore_rules: string | null;
  }[])
    byOwner[u.id] = parseGlobs(u.ignore_rules);
  let maxBytes: number | null = null;
  try {
    const row = sqlite.prepare('SELECT vault_ignore_rules FROM backup_config WHERE id = 1').get() as
      | { vault_ignore_rules?: string | null }
      | undefined;
    const m = JSON.parse(row?.vault_ignore_rules ?? 'null')?.maxBytes;
    if (typeof m === 'number' && m > 0) maxBytes = Math.floor(m);
  } catch {
    /* malformed JSON → no cap */
  }
  return { byOwner, maxBytes };
}

// Repo-local ignore = each user's rules, tied to their own folder, then the fixed cruft.
// `commitVault` rewrites it before every snapshot, so it always follows the current rules.
export function writeExcludeFile(gitDir: string, rules: HistoryRules): void {
  fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
  const users = Object.entries(rules.byOwner ?? {}).flatMap(([owner, globs]) =>
    excludeLines(owner, globs),
  );
  fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), `${[...users, ...IGNORE].join('\n')}\n`);
}

// ---- git plumbing --------------------------------------------------------
// Run git with a detached work-tree: GIT_DIR is the separate repo, GIT_WORK_TREE is
// the vault. `safe.directory` guards against git's dubious-ownership refusal when the
// bind-mounted vault is owned by a different uid than the server process.
async function runGit(
  args: string[],
  gitDir: string,
  workTree: string,
  input?: string,
): Promise<string> {
  const gd = path.resolve(gitDir);
  const wt = path.resolve(workTree);
  const run = execFileP('git', ['-c', `safe.directory=${wt}`, ...args], {
    cwd: wt,
    env: { ...process.env, GIT_DIR: gd, GIT_WORK_TREE: wt },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (input !== undefined) run.child.stdin?.end(input);
  return (await run).stdout;
}

const nulList = (out: string) => out.split('\0').filter(Boolean);

// Stage the vault for a snapshot, and return the git repositories inside it that were left out.
// - A file a rule now covers is dropped from the snapshot if history already has it: git keeps
//   following a tracked file whatever the exclude file says.
// - A file over the size cap is left out before anything is added, so it is never stored (adding
//   everything and unstaging the big ones after still wrote them into the repository).
// - A repository inside the vault is left out. Git can only record a pointer to one, and one with
//   no commits yet makes `git add` fail, which stopped every snapshot. It keeps its own history.
async function stageVault(
  gitDir: string,
  vaultDir: string,
  maxBytes: number | null,
): Promise<string[]> {
  const ignoredTracked = nulList(
    await runGit(
      ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard'],
      gitDir,
      vaultDir,
    ),
  );
  if (ignoredTracked.length)
    await runGit(
      [
        'rm',
        '-r',
        '-q',
        '--cached',
        '--ignore-unmatch',
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      gitDir,
      vaultDir,
      ignoredTracked.map((p) => `:(literal)${p}\0`).join(''),
    );

  const untracked = nulList(
    await runGit(['ls-files', '-z', '--others', '--exclude-standard'], gitDir, vaultDir),
  );
  const tracked = nulList(await runGit(['ls-files', '-z', '--stage'], gitDir, vaultDir));
  const nested = [
    ...untracked.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)),
    ...tracked.filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1)),
  ];
  const tooBig: string[] = [];
  if (maxBytes != null) {
    const changed = nulList(await runGit(['ls-files', '-z', '--modified'], gitDir, vaultDir));
    for (const rel of [...untracked, ...changed]) {
      if (rel.endsWith('/')) continue;
      const st = fs.statSync(path.join(vaultDir, rel), { throwIfNoEntry: false });
      if (st?.isFile() && st.size > maxBytes) tooBig.push(rel);
    }
  }
  const leaveOut = [...nested, ...tooBig];
  if (!leaveOut.length) await runGit(['add', '-A'], gitDir, vaultDir);
  else
    await runGit(
      ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      gitDir,
      vaultDir,
      ['.', ...leaveOut.map((p) => `:(exclude,literal)${p}`)].map((p) => `${p}\0`).join(''),
    );
  return nested;
}

// Run git against the repo alone (no work-tree) — for object/ref ops (filter, gc, reflog)
// that must not consult or touch the live vault. GIT_WORK_TREE is deliberately absent.
async function runGitBare(
  args: string[],
  gitDir: string,
  extraEnv: Record<string, string> = {},
): Promise<string> {
  const gd = path.resolve(gitDir);
  const { stdout } = await execFileP(
    'git',
    ['-c', 'core.bare=true', '-c', `safe.directory=${gd}`, ...args],
    {
      cwd: gd,
      env: { ...process.env, GIT_DIR: gd, ...extraEnv },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return stdout;
}

// The testable core — no DB. Ensures the repo exists, stages everything (adds, edits,
// deletes), and commits iff something changed. Returns {committed:false} on a clean tree.
export async function commitVault(opts: {
  vaultDir: string;
  gitDir: string;
  committer: Committer;
  reason: string;
  now: string; // ISO timestamp, injected so callers/tests control the commit message
  ignoreRules?: HistoryRules;
}): Promise<CommitResult> {
  const { vaultDir, gitDir, committer, reason, now } = opts;
  const rules = opts.ignoreRules ?? { maxBytes: null };

  // 1. init once (a repo has a HEAD file), then bring the repo-local ignore up to date
  if (!fs.existsSync(path.join(gitDir, 'HEAD')))
    await runGit(['init', '--quiet'], gitDir, vaultDir);
  writeExcludeFile(gitDir, rules);

  // 2. stage the tree, leaving out what history mustn't hold (see stageVault)
  const skipped = await stageVault(gitDir, vaultDir, rules.maxBytes);

  // 3. skip if nothing is staged. What was left out still shows here, as untracked (`??`) or
  //    unstaged (` M`); counting it would make an empty commit, which fails.
  const porcelain = await runGit(['status', '--porcelain'], gitDir, vaultDir);
  const changed = porcelain.split('\n').filter((l) => /^[^ ?]/.test(l)).length;
  if (changed === 0) return { committed: false, changed: 0, skipped };

  // 4. commit with an explicit identity (no persistent git config needed)
  const msg = `vault snapshot ${now} — ${changed} changed (${reason})`;
  await runGit(
    [
      '-c',
      `user.name=${committer.name}`,
      '-c',
      `user.email=${committer.email}`,
      'commit',
      '--quiet',
      '-m',
      msg,
    ],
    gitDir,
    vaultDir,
  );
  return { committed: true, changed, skipped };
}

// Single-user MVP: attribute history to the sole user. Per-owner attribution when
// sharing ships is deferred (AUTH_AND_SHARING.md §12).
function resolveCommitter(sqlite: Sqlite): Committer {
  const rows = sqlite.prepare('SELECT username FROM users').all() as { username: string }[];
  if (rows.length === 1) return { name: rows[0].username, email: `${rows[0].username}@tdx.local` };
  return { name: 'tdx', email: 'tdx@localhost' };
}

function recordVault(
  sqlite: Sqlite,
  status: string,
  error: string | null,
  when: Date,
  skipped?: string[],
): void {
  sqlite
    .prepare(
      'UPDATE backup_config SET vault_last_status = ?, vault_last_error = ?, vault_last_run_at = ? WHERE id = 1',
    )
    .run(status, error, when.toISOString());
  // a failed snapshot didn't get far enough to say, so the last list stands
  if (skipped)
    sqlite
      .prepare('UPDATE backup_config SET vault_skipped = ? WHERE id = 1')
      .run(JSON.stringify(skipped));
}

let chain: Promise<unknown> = Promise.resolve(); // module-level mutex serializing snapshots + purges

// DB-aware entry point used by both triggers. No-op unless backups are enabled.
// Serialized against every other snapshot; records its own status; never throws.
export async function snapshotVault(
  sqlite: Sqlite,
  opts: { reason: string },
): Promise<CommitResult | null> {
  const run = chain.then(async (): Promise<CommitResult | null> => {
    const now = new Date();
    try {
      const cfg = sqlite.prepare('SELECT * FROM backup_config WHERE id = 1').get() as
        | BackupConfigTable
        | undefined;
      if (!cfg || !cfg.enabled) return null; // gated by the single backup switch
      const res = await commitVault({
        vaultDir: vaultBase(),
        gitDir: path.join(cfg.dir, 'vault.git'),
        committer: resolveCommitter(sqlite),
        reason: opts.reason,
        now: now.toISOString(),
        ignoreRules: readHistoryRules(sqlite),
      });
      recordVault(sqlite, 'ok', null, now, res.skipped);
      return res;
    } catch (e) {
      try {
        recordVault(sqlite, 'error', (e as Error).message, now);
      } catch {
        /* the DB may be gone (shutdown) — nothing more we can do */
      }
      return null;
    }
  });
  chain = run.catch(() => undefined); // keep the mutex alive even if a run rejected
  return run;
}

// Pack the history repo. Every snapshot adds loose objects (one small file each), and a
// history lookup walks every commit, so on a cold disk cache an unpacked repo means
// thousands of separate reads. git's own auto-gc only starts at ~6,700 loose objects, long
// after that hurts. Plain `gc`: it repacks and drops nothing a commit still reaches.
// Serialized with snapshots + purges; never throws, and a failure leaves the snapshot's own
// status alone, because the backup itself is fine. Returns whether the repo was packed.
export async function packVault(sqlite: Sqlite): Promise<boolean> {
  const run = chain.then(async (): Promise<boolean> => {
    try {
      const cfg = sqlite.prepare('SELECT * FROM backup_config WHERE id = 1').get() as
        | BackupConfigTable
        | undefined;
      if (!cfg || !cfg.enabled) return false;
      const gitDir = path.join(cfg.dir, 'vault.git');
      if (!fs.existsSync(path.join(gitDir, 'HEAD'))) return false; // nothing snapshotted yet
      await runGitBare(['gc', '--quiet'], gitDir);
      return true;
    } catch (e) {
      console.error(`vault history could not be packed: ${(e as Error).message}`);
      return false;
    }
  });
  chain = run;
  return run;
}

// ---- permanent delete: obliterate one path from ALL history --------------
let _filterRepo: boolean | null = null; // cached availability probe
async function hasFilterRepo(): Promise<boolean> {
  if (_filterRepo !== null) return _filterRepo;
  try {
    await execFileP('git', ['filter-repo', '--version']);
    _filterRepo = true;
  } catch {
    _filterRepo = false;
  }
  return _filterRepo;
}

// Purge a single path from every commit + reclaim space. Prefers `git-filter-repo` (the
// intended tool, added to the image); falls back to the built-in `filter-branch`
// (deprecated + slow, but always present and locally testable) behind the same interface.
// Runs against the repo alone (no work-tree) so it never consults the live vault. Purge is
// by PATH — generic, so a future attachment path works with zero change.
async function purgeInRepo(
  gitDir: string,
  vaultDir: string,
  gitPath: string,
  rules: HistoryRules,
): Promise<void> {
  const gd = path.resolve(gitDir);
  const wt = path.resolve(vaultDir);
  // Flush any pending work-tree state into a commit first: filter-branch refuses to run on a
  // dirty tree, and this also commits the archived note's deletion before we purge its path.
  writeExcludeFile(gd, rules);
  await stageVault(gd, wt, rules.maxBytes);
  if ((await runGit(['status', '--porcelain'], gd, wt)).trim().length > 0) {
    await runGit(
      [
        '-c',
        'user.name=tdx',
        '-c',
        'user.email=tdx@localhost',
        'commit',
        '--quiet',
        '-m',
        'pre-purge flush',
      ],
      gd,
      wt,
    );
  }
  if (await hasFilterRepo()) {
    // filter-repo works on the object DB — GIT_DIR only, no work-tree; --force (not a fresh clone).
    await execFileP(
      'git',
      [
        'filter-repo',
        '--path',
        gitPath,
        '--invert-paths',
        '--force',
        '--replace-refs',
        'delete-no-add',
      ],
      { cwd: gd, env: { ...process.env, GIT_DIR: gd }, maxBuffer: 64 * 1024 * 1024 },
    );
  } else {
    // filter-branch must run from the work-tree toplevel; --index-filter rewrites the index only
    // (no checkout). `-d` puts its scratch dir in the OS tmp so it never litters the vault.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdx-fb-'));
    try {
      await execFileP(
        'git',
        [
          '-c',
          `safe.directory=${wt}`,
          'filter-branch',
          '-d',
          path.join(tmp, 'rw'),
          '--force',
          '--prune-empty',
          '--index-filter',
          `git rm -q --cached --ignore-unmatch -- "${gitPath.replace(/"/g, '\\"')}"`,
          '--',
          '--all',
        ],
        {
          cwd: wt,
          env: {
            ...process.env,
            GIT_DIR: gd,
            GIT_WORK_TREE: wt,
            FILTER_BRANCH_SQUELCH_WARNING: '1',
          },
          maxBuffer: 64 * 1024 * 1024,
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    // drop filter-branch's refs/original backup so gc can actually reclaim the objects
    try {
      const refs = (await runGitBare(['for-each-ref', '--format=%(refname)', 'refs/original/'], gd))
        .split('\n')
        .filter(Boolean);
      for (const ref of refs) await runGitBare(['update-ref', '-d', ref], gd);
    } catch {
      /* no backup refs */
    }
  }
  await runGitBare(['reflog', 'expire', '--all', '--expire=now'], gd).catch(() => {});
  await runGitBare(['gc', '--prune=now'], gd).catch(() => {});
}

export interface VaultGit {
  scheduleSnapshot(): void;
  snapshotNow(reason: string): Promise<boolean>;
  pause(): void;
  resume(): void;
  enabled(): boolean;
  keeps(owner: string, relPath: string): Promise<boolean>;
  history(owner: string, relPath: string): Promise<VaultVersion[]>;
  versionText(owner: string, relPath: string, ref: string): Promise<string>;
  lastLiveRef(owner: string, relPath: string): Promise<string | null>;
  purgePath(owner: string, relPath: string): Promise<void>;
  writeExclude(): void;
}

// Decorated on the app. `scheduleSnapshot` is a debounced, fire-and-forget commit-on-save;
// the history/restore/purge helpers back the notes version-control routes. All no-op or
// return empty when backups are disabled / the repo doesn't exist yet, so callers never 500.
export function createVaultGit(sqlite: Sqlite): VaultGit {
  let timer: NodeJS.Timeout | null = null;
  let suspended = false;

  const repo = (): { gitDir: string; vaultDir: string } | null => {
    const cfg = sqlite.prepare('SELECT * FROM backup_config WHERE id = 1').get() as
      | BackupConfigTable
      | undefined;
    if (!cfg || !cfg.enabled) return null;
    return { gitDir: path.join(cfg.dir, 'vault.git'), vaultDir: vaultBase() };
  };
  const ready = (r: { gitDir: string }): boolean => fs.existsSync(path.join(r.gitDir, 'HEAD'));

  const self: VaultGit = {
    scheduleSnapshot() {
      if (suspended) return; // paused for a history rewrite — don't queue a racing snapshot
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void snapshotVault(sqlite, { reason: 'save' });
      }, DEBOUNCE_MS);
      timer.unref();
    },
    // Snapshot and wait for it — for when the current files must be in history BEFORE the
    // caller replaces one. false = they are not (backups off, or the snapshot failed).
    async snapshotNow(reason) {
      return (await snapshotVault(sqlite, { reason })) !== null;
    },
    pause() {
      suspended = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    resume() {
      suspended = false;
    },
    enabled() {
      return !!repo();
    },

    // Whether a snapshot would include this file: backups are on and no ignore rule covers it.
    async keeps(owner, relPath) {
      const r = repo();
      if (!r) return false;
      const rel = `${owner}/${relPath}`;
      const { maxBytes } = readHistoryRules(sqlite);
      const size = fs.statSync(path.join(r.vaultDir, rel), { throwIfNoEntry: false })?.size ?? 0;
      if (maxBytes != null && size > maxBytes) return false;
      if (!ready(r)) return true; // no repo to ask yet
      try {
        await runGit(['check-ignore', '-q', '--', rel], r.gitDir, r.vaultDir);
        return false; // exit 0 = ignored
      } catch (err) {
        return (err as { code?: unknown }).code === 1; // 1 = not ignored; anything else = unknown
      }
    },

    async history(owner, relPath) {
      const r = repo();
      if (!r || !ready(r)) return [];
      try {
        const out = await runGit(
          ['log', '--follow', '--format=%H%x1f%aI%x1f%s', '--', `${owner}/${relPath}`],
          r.gitDir,
          r.vaultDir,
        );
        return out
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [ref, timestamp, ...rest] = line.split('\x1f');
            return { ref, timestamp, message: rest.join('\x1f') };
          });
      } catch {
        return []; // path never committed / repo empty
      }
    },

    async versionText(owner, relPath, ref) {
      const r = repo();
      if (!r || !ready(r)) throw new Error('vault history unavailable');
      if (!/^[0-9a-fA-F]{7,40}$/.test(ref)) throw new Error('invalid ref');
      return runGit(['show', `${ref}:${owner}/${relPath}`], r.gitDir, r.vaultDir);
    },

    // The newest commit where the path still had content — for un-archiving a deleted note,
    // whose most-recent touching commit is the deletion itself (path absent there).
    async lastLiveRef(owner, relPath) {
      const r = repo();
      if (!r || !ready(r)) return null;
      const versions = await self.history(owner, relPath);
      for (const v of versions) {
        try {
          await runGit(['cat-file', '-e', `${v.ref}:${owner}/${relPath}`], r.gitDir, r.vaultDir);
          return v.ref;
        } catch {
          /* path absent at this ref (e.g. the delete commit) — keep walking back */
        }
      }
      return null;
    },

    async purgePath(owner, relPath) {
      const r = repo();
      if (!r || !ready(r)) return;
      self.pause(); // no debounced snapshot may run mid-rewrite
      const p = chain.then(() =>
        purgeInRepo(r.gitDir, r.vaultDir, `${owner}/${relPath}`, readHistoryRules(sqlite)),
      );
      chain = p.catch(() => undefined); // keep the mutex alive even if the purge throws
      try {
        await p; // propagate a failure to the caller (route → 500)
        writeExcludeFile(r.gitDir, readHistoryRules(sqlite)); // filter-repo may reset repo-local state
      } finally {
        self.resume();
      }
    },

    writeExclude() {
      const r = repo();
      if (!r || !ready(r)) return;
      writeExcludeFile(r.gitDir, readHistoryRules(sqlite));
    },
  };
  return self;
}
