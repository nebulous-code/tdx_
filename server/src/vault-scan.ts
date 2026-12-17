// vault-scan.ts — automatic vault scans, so an edit made outside tdx (another editor, a sync
// client) shows up without anyone pressing sync. The timer is on the server rather than in the
// browser because a new note's wait for its id (see scanVault) has to end with no browser open.
// The frontend adds a scan when its window gets focus, through POST /api/notes/sync?auto=true.

import type { DB } from './db.js';
import { type ScanSummary, scanVault } from './services/notes.js';
import type { VaultGit } from './vault-git.js';

const SCAN_EVERY_MS = 5 * 60_000;

export async function autoScan(db: DB, vaultGit: VaultGit, owner: string): Promise<ScanSummary> {
  const summary = await scanVault(db, owner, 'incremental', { auto: true });
  // only when something moved: a snapshot looks at every file in the vault
  if (summary.updated || summary.tombstoned) vaultGit.scheduleSnapshot();
  return summary;
}

// Every user's vault, one at a time. One failure doesn't stop the others.
export async function autoScanAll(
  db: DB,
  vaultGit: VaultGit,
  onError: (err: unknown) => void,
): Promise<void> {
  const users = await db.selectFrom('users').select('id').execute();
  for (const { id } of users) {
    try {
      await autoScan(db, vaultGit, id);
    } catch (err) {
      onError(err);
    }
  }
}

// Returns the function that stops it.
export function startAutoScans(
  db: DB,
  vaultGit: VaultGit,
  onError: (err: unknown) => void,
  everyMs = SCAN_EVERY_MS,
): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // a slow scan: skip this turn rather than queue up behind it
    running = true;
    try {
      await autoScanAll(db, vaultGit, onError);
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
