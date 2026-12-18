# Moving notes and folders between mounts

Status: proposed 2026-12-17. The need is settled; the design below needs nebulous-code's approval before it's built. Suggested branch: `feat/move_between_mounts`. It doesn't depend on `IGNORE_RULES.md`, which is a separate branch.

## Goal

Move a note or a folder in tdx from one part of the vault to another when the two are separate Docker mounts. The everyday case is an idea that starts in an inbox folder and moves to a project's folder. The note keeps its id, so its links, labels and history go with it.

## Why it's needed

The vault can be a synced space, with folders from other spaces mounted inside it so their notes can be linked to tasks. To tdx they look like ordinary folders:

```
/vault/<owner>/                       the main space
/vault/<owner>/Projects/Ideas         a mount
/vault/<owner>/Projects/Active        a mount
/vault/<owner>/Business/Planning      a mount, from a folder deeper in another space
```

Mounting only the folders with notes keeps large media and code out of tdx without moving anything on disk. The cost is that `rename` doesn't work from one mount to another, even when both are on the same disk.

## What happens today

Tested 2026-12-17 in the tdx image, with folders mounted as above:

| Operation | Result |
|---|---|
| Rename a file or folder from one mount into another | `EXDEV` |
| Rename inside one mount | works |
| Rename a folder that is itself a mount | `EBUSY` |
| `rmSync` on a folder that is itself a mount | `EBUSY`, contents kept |
| Rename a plain folder that has a mount inside it | succeeds, and does harm (see below) |

In the code:

- `updateNoteUnlocked` (`services/notes.ts`) writes the new content to the old path, then renames. With `EXDEV` the edit is saved, the move isn't, and the request fails.
- `moveSubtreePaths` (`services/folders.ts`) renames the directory before it touches any rows, so a failure leaves the rows right, but the user only gets a server error.
- `deleteFolderUnlocked` swallows the error from `rmSync` and deletes the row anyway. An empty mounted folder would vanish from tdx and come back on the next scan.

## The design

### Moving a note

Try `rename` first, as now. Only on `EXDEV`, copy instead:

1. Write the content to a temporary file in the destination folder, named `~<name>.tmp`. The sync client's ignore list (`~*.tmp`) and tdx's history (`*.tmp`) both skip that name already, and the scan only looks at `.md`. Keep the original's modification time.
2. Read it back and compare it with what was meant to be written.
3. Put it at its final name without replacing anything already there (`link` then `unlink`, not `rename`, because something outside tdx can create that file in the meantime).
4. Read the original again. If it changed since step 1, someone saved it in another editor: remove the new file and report that the note changed, as a stale save does.
5. Remove the original. If that fails, remove the new file and report the error.

Then index the new path as now. All of it runs under the vault lock, so no scan sees the halfway state.

If tdx dies between steps 3 and 5 there are two files with one id. The scan already handles that: the file at the recorded path stays the note and the other is named as a copy, so nothing is lost.

### Moving a folder

The same idea for a whole tree: copy everything, compare it, update the rows, then remove the original.

- Everything in the folder goes: images, hidden files, files tdx ignores, and the `.tdx-folder.json` files, so folders keep their ids, colors and icons. Symlinks are copied as symlinks.
- Copy to a temporary folder beside the destination and rename it into place once it's complete. A half-copied tree must never be visible to a scan or to the sync client under its real name.
- Remove only the files that were copied and compared. If something new appeared in the original meanwhile, leave it and say so.
- Use the async file functions, since a large folder would otherwise freeze the server.

### Folders that are mounts

Where they are is decided by the compose file, so tdx can't move, rename or delete them. It should refuse with a 409 that says why ("this folder is set up on the server, so it can't be moved or renamed here"), before anything changes on disk or in the database. Changing the color and icon still works.

**A folder with a mount anywhere inside it has to be refused too.** The rename succeeds, and everything looks right until the container restarts. Docker then mounts the notes at the old path again, and the folder at the new path is empty.

Detect mounts from `/proc/self/mountinfo` (the fifth field is the path, with spaces written as `\040`). Comparing `st_dev` doesn't work: it's the same for every mount of one filesystem, which is the case here. Where that file doesn't exist (development on a Mac), treat it as no mounts.

## What doesn't change

- **Version history.** A move between mounts is a delete and an add in one snapshot, which `git log --follow` reads as a rename, as with any move today.
- **OpenCloud's own version history** doesn't follow a note from one space to another. tdx's does, so this is accepted.

## Tests

The suite can't create mounts, so make `renameSync` throw `EXDEV` and cover:

- a note moved, and moved with an edit in the same save: same id, labels, links and history, one file left
- the destination name already taken, including by a file created during the move
- the original changed during the move, and the original impossible to remove: nothing lost, one file with the id, a clear error
- a folder with subfolders, images and hidden files: every file identical, folder ids and styles kept
- moving, renaming and deleting a mount, and a folder with a mount inside it: 409, with nothing changed on disk or in the rows

Then once with real mounts, on throwaway folders:

```
docker run --rm -p 127.0.0.1:3010:3000 --user <uid>:<gid> -e DB_PATH=/data/tdx.db -e VAULT_DIR=/vault -e SESSION_SECRET=test \
  -v /tmp/mt/data:/data -v /tmp/mt/vault:/vault \
  -v /tmp/mt/ideas:/vault/<owner>/Projects/Ideas <image>
```

Move a note and a folder each way, restart the container, and check that everything is still where it was put.

## Open questions

1. Is moving whole folders between mounts needed in the first version, or are single notes enough? Notes are the everyday case and much the smaller job. If folders wait, `EXDEV` on a folder should give a clear message instead of a server error.
