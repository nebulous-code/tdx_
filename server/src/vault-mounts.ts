// vault-mounts.ts — folders in the vault that are mounts of their own (docs/MOVE_BETWEEN_MOUNTS.md).
// The kernel won't rename anything from one mount to another, even on the same disk, so a note is
// copied across instead. Where the mounts are is decided outside tdx, so it can't move them.

import fs from 'node:fs';
import path from 'node:path';
import { PreconditionFailed } from './services/concurrency.js';
import { problemText, vaultRoot } from './vault.js';

// A move, rename or delete the disk won't allow. The message is for the user; routes answer 409.
export class CantMoveError extends Error {}

// Linux's list of mounts. Elsewhere (development on a Mac) there is none, and no mounts are seen.
// An object so that tests can replace `read`: they can't create mounts.
export const mountTable = {
  read(): string {
    try {
      return fs.readFileSync('/proc/self/mountinfo', 'utf8');
    } catch {
      return '';
    }
  },
};

// Every mount point. The path is the fifth field, with a space written as `\040`, and a tab,
// newline and backslash in the same way. (Comparing `st_dev` wouldn't find them: it's the same for
// every mount of one filesystem.)
function mountPoints(): string[] {
  return mountTable
    .read()
    .split('\n')
    .map((line) => line.split(' ')[4])
    .filter((p): p is string => !!p)
    .map((p) =>
      p.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(Number.parseInt(oct, 8))),
    );
}

// Refuse to move, rename or delete a folder that is a mount or has one anywhere inside it. The
// second kind would look fine until the next restart: the mount comes back at its old path, and
// the folder at the new one is empty.
export function refuseMounts(owner: string, relDir: string): void {
  const dir = path.join(fs.realpathSync(vaultRoot(owner)), relDir);
  const mounts = mountPoints();
  const name = path.basename(relDir);
  const cant = "set up on the server as a separate mount, so it can't be moved, renamed or deleted";
  if (mounts.includes(dir)) throw new CantMoveError(`"${name}" is ${cant} here.`);
  const inside = mounts.find((m) => m.startsWith(dir + path.sep));
  if (inside)
    throw new CantMoveError(
      `"${name}" can't be moved, renamed or deleted here, because "${path.basename(inside)}" inside it is set up on the server as a separate mount.`,
    );
}

export function isCrossMount(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'EXDEV';
}

// Move a note's file to another mount: copy, compare, then remove the original. `raw` is the
// original's text as it was read and `content` is what to write. If anything goes wrong the
// original is left as it was and the copy is removed. All in one go, with no await, so nothing
// else in tdx sees the halfway state. If tdx dies in the middle there are two files with one id,
// and the scan keeps the one at the recorded path as the note.
export function moveNoteAcross(
  id: string,
  from: string,
  to: string,
  raw: string,
  content: string,
): void {
  // a name that the scan, tdx's history (`*.tmp`) and the OpenCloud client (`~*.tmp`) all skip
  const tmp = path.join(path.dirname(to), `~tdx-${id}.tmp`);
  try {
    const { atime, mtime, mode } = fs.statSync(from);
    const fd = fs.openSync(tmp, 'w', mode);
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd); // on disk before the original goes
    } finally {
      fs.closeSync(fd);
    }
    if (content === raw) fs.utimesSync(tmp, atime, mtime); // moved, not edited
    if (fs.readFileSync(tmp, 'utf8') !== content) throw new Error("the copy didn't match");
    fs.linkSync(tmp, to); // unlike a rename, fails if something is there by now
  } catch (err) {
    throw notMoved(err);
  } finally {
    remove(tmp);
  }
  try {
    // saved in another editor since it was read: ask, as for any other stale save
    if (fs.readFileSync(from, 'utf8') !== raw) throw new PreconditionFailed();
    fs.unlinkSync(from);
  } catch (err) {
    remove(to);
    throw err instanceof PreconditionFailed ? err : notMoved(err);
  }
}

function remove(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch {
    /* never made, or can't be removed: the error being reported matters more */
  }
}

function notMoved(err: unknown): CantMoveError {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT')
    return new CantMoveError(
      "The note wasn't moved: its file or the folder was moved or deleted outside tdx.",
    );
  const why =
    code === 'EEXIST'
      ? 'a file with that name was just created there'
      : problemText(err).split(', ')[0]; // without the paths node adds
  return new CantMoveError(`The note wasn't moved: ${why}. The original is unchanged.`);
}
