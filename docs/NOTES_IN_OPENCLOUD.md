# Notes shared with OpenCloud

Status: the design was settled 2026-12-12 and updated 2026-12-16. Everything under "Before the switch" is built; nothing under "After the switch" is.

## Goal

One notes folder for everything: an OpenCloud space becomes the tdx vault. Notes link to tasks and can be edited in tdx, and the same files can be edited in any text editor on the server and are available offline on other devices, through OpenCloud's sync.

This doc covers the changes to tdx itself. The deployment side (the mount, the rehearsal, moving tdx's existing notes in) is planned outside this repo.

## Build order

The work is split around the switch, the moment tdx is pointed at the synced space (decided 2026-12-16). The point of the whole thing is linking notes and tasks, which tdx already does, so only what keeps the notes safe has to come first. The duplicate screen is the largest piece and linking doesn't depend on it.

**Before the switch:**

1. Change 1, keep frontmatter exactly as written. Nothing else matters if an edit loses tags.
2. Change 2, only the part under "The first version": a save never overwrites a newer file, and a copy never takes a note's place.
3. Change 3, version history ignores the sync client's files.
4. Change 4, scans run on a timer, and new notes wait before getting an id.
5. Change 5, the scan copes with files and folders changed outside tdx.
6. Change 6, the history repository is packed (`t_1290`, note history is slow to open). It's wanted before the switch, because a synced space adds many more files to history, but it doesn't hold the switch up if it turns out to be a big job (decided 2026-12-16).

**After the switch:**

1. The rest of Change 2: the record of duplicates, the markers, search and the resolve screen.
2. Images. Notes can embed them (`![[picture.png]]`), which tdx shows as text. The files are untouched either way, so it can wait.
3. Folder-style links. tdx doesn't resolve `[[Folder/Note]]`. Rather than teach it to, those links are rewritten once as `[[n_####]]` after the notes have ids (decided 2026-12-16), because a readable id also survives a rename or a move.

## Why tdx can do this almost as it is

The vault is already file-first. The `.md` file is the note and the database is a rebuildable index (`services/notes.ts`); the filename is the title and folders are folders, the same model as Obsidian. Identity is a frontmatter `id:`, so a note renamed or moved outside tdx keeps its links. A `[[t_0278]]` typed in another editor links the note to that task on the next scan. External edits are picked up by `scanVault`, which today runs only from the sync button (Change 4 adds the automatic scans).

What changes is that tdx is no longer the only writer. Text editors on the server, other devices through sync, and the sync client itself all write to the same files, and several things in tdx assume otherwise.

## Change 1. Keep frontmatter exactly as written

An edit in tdx deletes list values in frontmatter. `parseNote` reads frontmatter line by line as `key: value`, and `updateNote` rewrites the whole block from that map through `serializeNote`, so a YAML list such as

```
tags:
  - first
  - second
```

comes back as `tags: ` with the items gone. Reproduced 2026-12-12 by running `parseNote` and `serializeNote` on a note with a list. A `tags:` list is common in Obsidian-style notes, and the first edit in tdx to a note with one loses its tags. The scan's id writeback (`setFrontmatterId`) is not affected: it inserts one line and leaves the rest byte for byte.

The fix: `updateNote` edits the frontmatter surgically, as `setFrontmatterId` already does for the id. It sets, replaces or removes only the lines tdx owns (`id:` and `review:`) and keeps every other line verbatim, lists, comments and ordering included. `serializeNote` stays for notes tdx creates, which have no foreign frontmatter. A test pins the round trip: a note with lists, nested values and comments, edited in tdx, keeps every line but the managed ones.

### Tags in files are never imported

Tags already in a note, in its header or as `#words` in its text, stay as plain text in the file and never become tdx labels (decided 2026-12-16). tdx's labels are curated, while tags in existing files build up freely, so importing them would flood the label list. tdx already works this way: the scanner doesn't read tags at all, and a note's labels live only in the database, set by hand in tdx. So there's nothing to build, only something not to add. A test pins it: scanning a note with header and inline tags creates no labels.

The existing headers stay in the files as they are, and tdx doesn't display them (decided 2026-12-16). Converting them to visible text was considered, but few of the tags are useful enough to justify rewriting every file, and anything that matters is handled by hand.

## Change 2. Duplicates: two files with one id

### How they happen

- **The sync client's conflict copy.** If a note changes on the server and on another device within one sync window, the OpenCloud client keeps both, one under a "conflicted copy" name, with the same `id:`. The copy stays on the device whose sync made it: the client uploads conflict copies only if the server asks for them, and this design assumes it doesn't (checked 2026-12-16 in the client's source and the server's capabilities). So tdx sees the copies made on the server, and one made on another device is resolved on that device. That's accepted (2026-12-16), because most edits happen on the server.
- **A save in tdx over a newer file.** A note is open in tdx, then changed in another editor or arrives changed through sync. Today the save overwrites the newer file without a check.
- **A copy made by hand.** `cp` in a shell or a duplicate in a file manager, for example to use a note as a template.

Today a duplicate is a quiet bug: `scanFile` upserts by id, so the database row points at whichever file was scanned last, and the other file drops out of sight.

### The goal

A duplicate is shown, never resolved silently, and never hidden. You can see where it came from, compare the files git-diff style, and end with one file carrying the original id. Nothing is lost on the way.

### The first version, before the switch

Two guards, with no new table or screen:

- **A save never silently overwrites a newer file.** tdx checks for one and asks what to do, as described under "A save over a newer file" below.
- **A copy never takes a note's place.** When several files carry one id, the scan keeps the file at the row's recorded path as the note and leaves the others alone, by the rule under Detection below. The scan's result names the skipped files, so they aren't silent.

Until the resolve screen exists, duplicates are merged by hand in a text editor.

### Why not re-identify both

The first idea was to give both files new ids and mark the old id as moved. The old id is what everything points at: links from tasks and events, `[[n_0012]]` in other notes, and the note's readable id. Minting two new ids means every one of those has to pick a side, and it settles the duplicate automatically, which is the opposite of seeing and fixing it. The original id should stay with one file throughout, and a new id is minted only when you decide the copy is a separate note.

### The full design, after the switch

- **Detection.** `scanVault` groups files by id before upserting. When an id has more than one file, the file at the row's recorded path stays the note (the canonical file), and each other file is recorded as a copy of it. If the recorded path is gone and two or more files carry the id, the most recently modified one becomes canonical for the time being. Exactly one file with the id at a new path is still a move, as today.
- **A record of each duplicate,** in a new `note_duplicates` table: note id, copy path, when it was detected, its source (sync conflict or by hand, told apart by the filename pattern), both files' modified times, and the vault snapshot in which the copy first appeared. The snapshot is the "where the mistake was made": its history shows what each file looked like before and after.
- **Visible everywhere.** The note shows a banner ("2 versions on disk"), and the copy is listed under it in the notes list with a marker, never skipped. A conflicts count sits next to the Needs attention views, so nothing waits unseen. Search includes copies, each marked as a copy of its note, because search is the most likely way to come across one outside the resolve screen (decided 2026-12-12). Links use the canonical file only, so a `[[t_####]]` in a copy doesn't double up a task's links.
- **The resolve screen.** A side-by-side merge tool: the canonical file on one side and the copy on the other, aligned, with the differences marked hunk by hunk, using the line diff in `frontend/js/line-diff.js` from version history. Side by side rather than a single diff with git-style conflict markers, because it's easier to read (decided 2026-12-12), at the cost of a good deal more frontend. Each hunk can be taken from either side, and the result previews before saving. Besides the per-hunk merge, four whole-note actions:
  - **Keep this one:** the canonical file wins and the copy is deleted.
  - **Keep that one:** the copy's text replaces the canonical file's (with the original id), and the copy is deleted.
  - **Merge:** the hunk choices, plus any hand edits to the result, are saved to the canonical file.
  - **Keep both:** the copy becomes a separate note with a new id and readable id; links stay with the original.
- **Nothing lost.** Before a resolution deletes anything, a vault snapshot is taken synchronously, so the losing version stays in history and can be restored from the note's version list.

### A save over a newer file

The editor sends a hash of the note body it opened with. If the body on disk no longer matches, the server refuses the save and changes nothing, and tdx opens a popup saying that the note changed on disk, with three choices (decided 2026-12-16):

- **Overwrite:** your version replaces the one on disk. A vault snapshot is taken first, so the replaced version stays in the note's history. If version history is turned off, or an ignore rule leaves the note out of it, the popup says that the other version can't be recovered.
- **Save as a new note:** your version becomes a separate note beside the original, for example `Name (tdx edit 2026-12-12 1030).md`, with its own id. The original keeps its id, its links and the text on disk. Its own id rather than the same one, because a second file with the same id wouldn't be visible in tdx until the resolve screen exists.
- **Discard and refresh:** your edits are dropped and the editor loads the version on disk.

The keys are `o`, `s` and `d`, with Esc to close. Enter does nothing, so a version can't be overwritten by reflex. The letters are ignored for the first half second, because Esc is what saves from the editor and `o` and `d` are editor commands: one typed right after Esc would otherwise land in the popup and could throw the edits away.

Closing the popup without choosing saves nothing and returns to the editor with your edits still there. The next save asks again.

A popup rather than saving a copy automatically, because a conflict needs one decision at the moment it happens, and then it's over. The cost is that the edits exist only in the browser until a choice is made.

Every way of saving a note goes through the check: the full editor, the side drawer, and ticking a checkbox in a rendered note, which saves the whole note behind the scenes.

The hash rather than the modified time, because the sync client can touch a file's time without changing it. The body rather than the whole file, because tdx's own id writeback changes the file without changing the text, and would raise a false conflict. The frontmatter is read fresh from disk at every save (Change 1), so a change there isn't lost.

## Change 3. Version history ignores the sync client's files

The scanner already skips dot-files and dot-folders, but the vault's git snapshot doesn't. In a synced space it would commit the sync client's `.OpenCloudSync.log`, `.space/` and `.sync_journal.db` (its database, rewritten by the sync) with every snapshot. The built-in ignore list covers them with `.OpenCloudSync.log*`, `.space/` and `.sync_journal.db*`.

It also covers `.*.~[0-9a-f]*`, the hidden files the client downloads into before renaming them to the real name (`.Note.md.~1a2b3c`, checked 2026-12-16 in the client's source). Without it, a snapshot taken during a sync could keep half a file in history.

The list is written into the history repository before every snapshot rather than only when the repository is created, so an existing one gets new built-in rules without anything being added in the Notes settings tab.

Version history covers everything else in the space, including files that aren't markdown (decided 2026-12-12: the whole space is wanted in history).

## Change 4. Scans run on a timer, and new notes wait before getting an id

tdx scans on the server every 5 minutes and when its window gets focus, as well as from the sync button (decided 2026-12-16). Today only the button scans, so an edit made elsewhere stays out of sight until someone presses it. The timer is on the server because the wait below has to end even when no browser is open. The scan request says whether the button or an automatic scan made it, because the two treat new notes differently.

The scan writes an `id:` into any note without one. For a note just started on another device, that edit could land while it's still being typed, and make a conflict on its own. So automatic scans skip a note that has no id until its file has gone 15 minutes without a change, and the sync button gives it one straight away (decided 2026-12-16). Until then the note isn't listed in tdx, since the id is what it's listed by. Notes that already have an id are scanned as today.

Automatic scans are quiet (decided 2026-12-16). The notes list refreshes in place, and a note that's open is never touched: if its file changed, the next save asks. A message appears only for a skipped copy that hasn't been reported before, or when the scan starts failing. While tdx stays in view it also scans every 5 minutes itself, because the server's scan can't refresh a list that's already on the screen.

**An empty notes folder is not a deletion.** If an automatic scan finds no notes at all where there were some, it reports a failure and changes nothing. Otherwise a folder that isn't mounted, or a space being downloaded again, would archive every note within 5 minutes. The sync button still takes an empty folder at its word.

**Scans and changes take turns.** Scans, note saves and folder changes run one at a time for each user. A scan that starts on its own can land in the middle of a save or a new folder, which could put a note in the search index twice or make creating the folder fail.

## Change 5. The scan copes with files and folders changed outside tdx

Each of these was reproduced on 2026-12-16 with throwaway files.

- **One bad file no longer stops the scan.** A known note whose file has lost its `id:` line, or two notes whose filenames were swapped, makes the scan fail on the unique-path rule, and every note after it goes unindexed until the file is repaired by hand. A file at a known note's path with no id gets that note's id back, so its links survive. Swapped names are handled as two moves. Any other file or folder that can't be read or indexed is skipped and named in the scan's result, so the rest of the vault still gets scanned. The sync message names them, and an automatic scan names each one once. Notes inside a folder that can't be opened are left as they are, because unreadable doesn't mean deleted.
- **A renamed folder is followed.** tdx keeps the old name and path today, and creating a note in that folder fails. Each folder has a marker file, `.tdx-folder.json`, with the folder's id, so a known id at a new path, with the old path gone, is a rename: the row's name, path and parent are updated. This comes before the switch because reorganizing folders outside tdx is expected (decided 2026-12-16).
- **A missing marker is written again.** If a folder tdx already knows has lost its marker, the scan writes it back from the database, with the same id, color and icon. Otherwise, downloading the space again through a sync client that leaves the markers out would lose them for good, and a later rename outside tdx would lose the folder's color and icon. It isn't written when another folder carries the same id, because that other folder is the original, renamed.
- **A folder deleted outside tdx leaves the sidebar.** Its row is kept out of sight, so if the folder comes back, its color and icon do too. Deleting the row would lose them while a space is being downloaded again.
- **Deleting a folder in tdx checks the disk.** tdx used to look only for notes it had listed, and then removed the folder with everything in it. In a synced space that would delete images, skipped copies and notes still waiting for an id. It now refuses if the folder holds anything but tdx's marker and `.DS_Store` or `Thumbs.db`.
- **The sidebar follows.** Every scan returns the current folders, so one renamed, added or deleted outside tdx shows without a page reload. A saved view that names a folder doesn't follow a rename made outside tdx.
- **A copied folder gets its own id.** The copy carries the same marker as the original, and today it never shows up as a folder. If the original is still there, the copy's marker is rewritten with a new id.
- **Links resolve after every file is indexed.** A `[[Name]]` link to a note that hasn't been scanned yet is dropped today, and only a full scan picks it up later. The UI has no full scan. The scan indexes all the files first and resolves links second, and a new or renamed note also connects the links already waiting for its name. One ordinary scan is then enough for a new vault.
- **Two notes with one name share a link in turn.** `[[Name]]` means the oldest note with that name. When that note is renamed or deleted, its links move to the next one, whether the change was made in tdx or outside it.
- **tdx checks where a note is before changing it.** Up to 5 minutes can pass before a scan sees a move, and by then another note's file can be where this one was. Saving or deleting by the old path would then write over or delete the wrong note. So before tdx changes a note or folder, it checks that the id on disk matches, and scans first if it doesn't. Restoring an archived note works the same way: if its filename is taken, it comes back beside the other note as `Name 2.md`.
- **The scan compares ids as well as modified times.** A first scan writes ids into many files so quickly that some get the same modified time. If two of those swapped names, the time alone wouldn't show it. Reading the id from every file costs a little on each scan: 2,000 notes took about 0.14 seconds in a test.

The first scan also writes a marker into every folder that lacks one, as well as an id into every note. Whether the sync client should carry the markers to other devices is settled on the deployment side. Without its marker, a renamed folder is treated as a new one and loses its color and icon, but its notes keep their ids and links.

## Change 6. The history repository is packed

Opening a note's history walks every snapshot. Unpacked, each object is its own small file on disk, so the first lookup after the disk cache goes cold is slow, and repeats are quick. On a copy of a real repository, packing took under a second, cut the files opened for one lookup from thousands to four, and returned the same history (tested 2026-12-16).

tdx runs `git gc` after the nightly snapshot, inside the same lock as snapshots and purges so they can't collide. Packing deletes no history that a snapshot still reaches.
