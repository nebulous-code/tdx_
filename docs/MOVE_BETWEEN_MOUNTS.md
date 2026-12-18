# Moving notes between mounts

Status: design approved 2026-12-18. Branch: `feat/move_between_mounts`. It builds on `IGNORE_RULES.md`: a move respects each user's rules, and refusals reach the user the same way.

## Goal

Move a note in tdx from one part of the vault to another when the two are separate Docker mounts. The everyday case is an idea that starts in an inbox folder and moves to a project's folder. The note keeps its id, so its links, labels and history go with it.

## Why it's needed

The vault can be a synced space, with other whole spaces mounted inside it so their notes can be linked to tasks. To tdx they look like ordinary folders:

```
/vault/<owner>/                  the main space
/vault/<owner>/Writing           a mount, another space
/vault/<owner>/Business          a mount, another space
```

Moving within one space is an ordinary rename. Between two it isn't: `rename` doesn't work from one mount to another, even when both are on the same disk.

## What happened before

Tested 2026-12-17 in the tdx image, with folders mounted as above:

| Operation | Result |
|---|---|
| Rename a file or folder from one mount into another | `EXDEV` |
| Rename inside one mount | works |
| Rename a folder that is itself a mount | `EBUSY` |
| `rmSync` on a folder that is itself a mount | `EBUSY`, contents kept |
| Rename a plain folder that has a mount inside it | succeeds, and does harm (see below) |

In the code, as it was:

- `updateNoteUnlocked` (`services/notes.ts`) wrote the new content to the old path, then renamed. With `EXDEV` the edit was saved, the move wasn't, and the request failed with a server error.
- `moveSubtreePaths` (`services/folders.ts`) renamed the directory before it touched any rows, so a failure left the rows right, but the user only got a server error.
- `deleteFolderUnlocked` swallowed the error from `rmSync` and deleted the row anyway. An empty mounted folder would vanish from tdx and come back on the next scan.

## The design

### Moving a note

Try `rename` first, then write any edit at the new path. The rename comes first so that a move that can't be done leaves the edit unsaved too, rather than saving half of what was asked. Only on `EXDEV`, copy instead (`moveNoteAcross` in `server/src/vault-mounts.ts`):

1. Write the content to a temporary file in the destination folder, named `~tdx-<id>.tmp`, and flush it to disk. The sync client's ignore list (`~*.tmp`) and tdx's history (`*.tmp`) both skip that name already, and the scan only looks at `.md`. It uses the note's id rather than its title so a long title can't make the name too long for the disk. Keep the original's modification time, unless the save also edits the note.
2. Read it back and compare it with what was meant to be written.
3. Put it at its final name without replacing anything already there (`link` then `unlink`, not `rename`, because something outside tdx can create that file in the meantime).
4. Read the original again. If it changed since it was first read, someone saved it in another editor: remove the new file and report that the note changed, as a stale save does.
5. Remove the original. If that fails, remove the new file and report the error.

Then index the new path as with any move. All of it runs under the vault lock, so no scan sees the halfway state. If any step fails, the note is where it was with its old text, and the answer is a 409 that says why.

If tdx dies between steps 3 and 5 there are two files with one id. The scan already handles that: the file at the recorded path stays the note and the other is named as a copy, so nothing is lost.

### Moving a folder

Only single notes move between mounts (decided 2026-12-18). Moving a folder across is refused with a 409 that says so, before anything changes on disk or in the rows; within one mount it works as before. A folder move would have to take everything in it, including the files the ignore rules hide, which in a whole mounted space can be gigabytes of media, with every scan and save waiting until it finished. It would also be most of the work and most of the risk, and notes are the everyday case. The notes can be moved one at a time, or the folder moved on disk; either way they keep their ids.

### Folders that are mounts

Where they are is decided by the compose file, so tdx can't move, rename or delete them. It refuses with a 409 that says the folder is set up on the server as a separate mount, before anything changes on disk or in the database. Changing the color and icon still works.

**A folder with a mount anywhere inside it is refused too.** The rename would succeed, and everything would look right until the container restarted. Docker then mounts the notes at the old path again, and the folder at the new path is empty.

Detect mounts from `/proc/self/mountinfo` (the fifth field is the path, with spaces written as `\040`). Comparing `st_dev` doesn't work: it's the same for every mount of one filesystem, which is the case here. Where that file doesn't exist (development on a Mac), treat it as no mounts.

Any other error while deleting a folder is now reported as well, and the row kept, since a folder still on disk would come back at the next scan.

### In the browser

The folder form can rename a folder or give it another parent, so it meets these refusals. It shows the server's reason, then fetches the folders again. Without that, the refused change would stay on screen until the next scan and be sent again with every later edit. The same goes for a folder change the ignore rules refuse.

## What doesn't change

- **Version history.** A move between mounts is a delete and an add in one snapshot, which `git log --follow` reads as a rename, as with any move today.
- **OpenCloud's own version history** doesn't follow a note from one space to another. tdx's does, so this is accepted.

## Tests

The suite can't create mounts, so `renameSync` is made to throw `EXDEV` and the list of mounts is replaced (`server/test/vault-mounts.test.ts`):

- a note moved, and moved with an edit in the same save: same id, labels, links and history, one file left
- the destination name already taken, including by a file created during the move
- the original changed during the move, the original impossible to remove, and a full disk: nothing lost, one file with the id, a clear error
- moving, renaming and deleting a mount, and a folder with a mount inside it: 409, with nothing changed on disk or in the rows
- moving a folder to another mount: 409, with nothing changed
- in a browser, a refused folder rename shows why and is put back (`server/e2e/refused-folder.spec.ts`)

Then once in the container with real mounts, on throwaway folders:

```
docker run --rm -p 127.0.0.1:3010:3000 --user <uid>:<gid> -e DB_PATH=/data/tdx.db -e VAULT_DIR=/vault -e SESSION_SECRET=test \
  -v /tmp/mt/data:/data -v /tmp/mt/vault:/vault \
  -v /tmp/mt/ideas:/vault/<owner>/Projects/Ideas <image>
```

Move a note each way, try to move and rename the mounted folder, restart the container, and check that everything is still where it was put.
