# Notes shared with OpenCloud

Status: design, settled 2026-12-12 and updated 2026-12-16. Nothing is built yet.

## Goal

One notes folder for everything: an OpenCloud space becomes the tdx vault. Notes link to tasks and can be edited in tdx, and the same files can be edited in any text editor on the server and are available offline on other devices, through OpenCloud's sync.

This doc covers the changes to tdx itself. The deployment side (the mount, the rehearsal, moving tdx's existing notes in) is planned outside this repo.

## Build order

The work is split around the switch, the moment tdx is pointed at the synced space (decided 2026-12-16). The point of the whole thing is linking notes and tasks, which tdx already does, so only what keeps the notes safe has to come first. The duplicate screen is the largest piece and linking doesn't depend on it.

**Before the switch:**

1. Change 1, keep frontmatter exactly as written. Nothing else matters if an edit loses tags.
2. Change 2, only the part under "The first version": a save never overwrites a newer file, and a copy never takes a note's place.
3. Change 3, version history ignores the sync client's files.
4. Change 4, new notes wait before getting an id.
5. `t_1290` (note history is slow to open). A synced space can hold far more notes than a vault made in tdx alone, which may make it worse.

**After the switch:**

1. The rest of Change 2: the record of duplicates, the markers, search and the resolve screen.
2. Images. Notes can embed them (`![[picture.png]]`), which tdx shows as text. The files are untouched either way, so it can wait.

## Why tdx can do this almost as it is

The vault is already file-first. The `.md` file is the note and the database is a rebuildable index (`services/notes.ts`); the filename is the title and folders are folders, the same model as Obsidian. Identity is a frontmatter `id:`, so a note renamed or moved outside tdx keeps its links. A `[[t_0278]]` typed in another editor links the note to that task on the next scan. External edits are picked up by `scanVault`, on the sync button, on window focus and nightly.

What changes is that tdx is no longer the only writer. Text editors on the server, other devices through sync, and the sync client itself all write to the same files, and three things in tdx assume otherwise.

## Change 1. Keep frontmatter exactly as written

An edit in tdx deletes list values in frontmatter. `parseNote` reads frontmatter line by line as `key: value`, and `updateNote` rewrites the whole block from that map through `serializeNote`, so a YAML list such as

```
tags:
  - first
  - second
```

comes back as `tags: ` with the items gone. Reproduced 2026-12-12 by running `parseNote` and `serializeNote` on a note with a list. A `tags:` list is common in Obsidian-style notes, and the first edit in tdx to a note with one loses its tags. The scan's id writeback (`injectFrontmatterId`) is not affected: it inserts one line and leaves the rest byte for byte.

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

- **A save never overwrites a newer file.** The hash check and the copy on disk are built as described under "Using it for a save over a newer file", but instead of opening the resolve screen, tdx says that the note changed on disk and names the file your edits were saved to.
- **A copy never takes a note's place.** When several files carry one id, the scan keeps the file at the row's recorded path as the note and leaves the others alone, by the rule under Detection below. The scan's result names the skipped files, so they aren't silent.

Until the resolve screen exists, duplicates are merged by hand in a text editor.

### Why not re-identify both

The first idea was to give both files new ids and mark the old id as moved. The old id is what everything points at: links from tasks and events, `[[n_0012]]` in other notes, and the note's readable id. Minting two new ids means every one of those has to pick a side, and it settles the duplicate automatically, which is the opposite of seeing and fixing it. The original id should stay with one file throughout, and a new id is minted only when you decide the copy is a separate note.

### The full design, after the switch

- **Detection.** `scanVault` groups files by id before upserting. When an id has more than one file, the file at the row's recorded path stays the note (the canonical file), and each other file is recorded as a copy of it. If the recorded path is gone and two or more files carry the id, the most recently modified one becomes canonical for the time being. Exactly one file with the id at a new path is still a move, as today.
- **A record of each duplicate,** in a new `note_duplicates` table: note id, copy path, when it was detected, its source (sync conflict, tdx save, or by hand, told apart by the filename pattern), both files' modified times, and the vault snapshot in which the copy first appeared. The snapshot is the "where the mistake was made": its history shows what each file looked like before and after.
- **Visible everywhere.** The note shows a banner ("2 versions on disk"), and the copy is listed under it in the notes list with a marker, never skipped. A conflicts count sits next to the Needs attention views, so nothing waits unseen. Search includes copies, each marked as a copy of its note, because search is the most likely way to come across one outside the resolve screen (decided 2026-12-12). Links use the canonical file only, so a `[[t_####]]` in a copy doesn't double up a task's links.
- **The resolve screen.** A side-by-side merge tool: the canonical file on one side and the copy on the other, aligned, with the differences marked hunk by hunk, using the line diff in `frontend/js/line-diff.js` from version history. Side by side rather than a single diff with git-style conflict markers, because it's easier to read (decided 2026-12-12), at the cost of a good deal more frontend. Each hunk can be taken from either side, and the result previews before saving. Besides the per-hunk merge, four whole-note actions:
  - **Keep this one:** the canonical file wins and the copy is deleted.
  - **Keep that one:** the copy's text replaces the canonical file's (with the original id), and the copy is deleted.
  - **Merge:** the hunk choices, plus any hand edits to the result, are saved to the canonical file.
  - **Keep both:** the copy becomes a separate note with a new id and readable id; links stay with the original.
- **Nothing lost.** Before a resolution deletes anything, a vault snapshot is taken synchronously, so the losing version stays in history and can be restored from the note's version list.

### Using it for a save over a newer file

The same mechanism replaces both the blunt overwrite and a plain reload or save-as. The editor sends a hash of the text it opened with. If the file on disk no longer matches, the save doesn't overwrite. Instead, tdx writes your edits to disk as a copy beside the note (for example `Name (tdx edit 2026-12-12 1030).md`, same id), records it as a duplicate from a tdx save, and opens the resolve screen. On disk rather than held in tdx's database (decided 2026-12-12), so the edits survive a restart, are visible in other editors and on synced devices, and behave like the sync client's own conflict copies. "Reload" is then "keep this one", "save as" is "keep both", and merging is available too. The hash rather than the modified time, because the sync client can touch a file's time without changing it.

## Change 3. Version history ignores the sync client's files

The scanner already skips dot-files and dot-folders, but the vault's git snapshot only ignores `.obsidian/`, `.DS_Store`, `*.tmp`, `*.swp` and `Thumbs.db`. In a synced space it would commit the sync client's `.OpenCloudSync.log`, `.space/` and `.sync_journal.db` (its database, rewritten by the sync) with every snapshot. These go in the ignore rules from the Notes settings tab (the existing user globs, no code), and the built-in list gains `.OpenCloudSync.log*`, `.space/` and `.sync_journal.db*` so a fresh install gets them too.

Version history covers everything else in the space, including files that aren't markdown (decided 2026-12-12: the whole space is wanted in history).

## Change 4. New notes wait before getting an id

The scan writes an `id:` into any note without one. For a note just started on another device, that edit could land while it's still being typed, and make a conflict on its own. So automatic scans skip a note that has no id until its file has gone 15 minutes without a change, and the sync button gives it one straight away (decided 2026-12-16). Until then the note isn't listed in tdx, since the id is what it's listed by. Notes that already have an id are scanned as today.
