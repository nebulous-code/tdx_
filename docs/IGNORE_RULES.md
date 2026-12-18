# Ignore rules for the whole vault

Status: design approved 2026-12-17. Branch: `feat/ignore_rules`. It doesn't depend on `MOVE_BETWEEN_MOUNTS.md`, which is a separate branch.

## Goal

Each user keeps one list of patterns for what tdx should leave alone in their notes. Anything that matches is treated as if it weren't there: not scanned, not shown, not written to, and not kept in history.

It has to be general. Scrivener projects are the first need, but the next could be `*.docx`, one folder, or every folder of a certain name. So nothing about Scrivener belongs in the code: it's one line in the user's list.

## Why it's needed

A vault that is a synced space can hold folders that belong to other apps. A Scrivener project (`Name.scriv`) is a folder its own app manages, and a few projects can hold thousands of folders and no notes at all. As tdx works today:

- each of those folders would appear in the sidebar
- tdx would write a `.tdx-folder.json` into each one, inside another app's project
- the version history would store all of their contents

## What exists already

Settings has "backup ignore rules": a list of patterns and a size cap, stored in `backup_config.vault_ignore_rules`, with a preview (`services/vault-settings.ts`, `frontend/js/notes-screen.js`). They apply only to the version history, through git's `info/exclude`. The scan (`walkVault`) has its own fixed rules: it skips names starting with a dot, and symlinks.

Building on that list is better than adding a second one. A note that shows in tdx but silently has no history, or the reverse, is hard to explain, and nobody depends on the narrower meaning yet.

The list is one for the whole server today, and any user who can write can change it, not only an admin. That was harmless while it only affected history, but once rules hide notes, one user could empty another's notes list.

Two problems in what's there, both found 2026-12-17:

- **Patterns with a slash don't work in history.** `info/exclude` is read from the top of the repository, which is the vault, and each user's notes are one level down in `<owner>/`. Tested: `Folder/Sub/` doesn't exclude `<owner>/Folder/Sub/a.md`. The preview matches from the owner's folder, so it says the file is excluded when it isn't.
- **Adding a rule doesn't affect files already in history.** Git keeps following a file it already tracks. Tested: after ignoring `*.scriv/`, a changed file in a tracked Scrivener project was still staged.

## The design

### One list per user

Each user has their own list, stored with the user rather than in `backup_config` (decided 2026-12-17), because the rules now decide what a user sees, and one user's rules must not hide another's notes. A migration copies the current server-wide list to every user, so nothing anyone has set is lost.

The size cap stays one setting for the server, and only an admin can change it, because it is about the size of the backup, which belongs to the server rather than to any one user.

### The patterns

`.gitignore` syntax, since it's familiar, git already uses it for half the job, and it covers the cases that matter:

| Pattern | Leaves alone |
|---|---|
| `*.scriv/` | every folder with a name ending in `.scriv`, and all that's in it |
| `*.docx` | every file of that type |
| `node_modules/` | every folder of that name, anywhere |
| `/Projects/Published/Covers/` | one folder, counted from the top of the user's notes |
| `/Projects/Books/**/Cover/` | every folder named `Cover` anywhere under `Projects/Books`, and nowhere else |
| `!keep.docx` | an exception to an earlier line |

A folder name on its own, such as `Marketing/`, matches that name anywhere in the user's notes, including a top-level folder or a whole mounted space with the same name, which it would hide entirely. When a name only means "leave alone" inside one area, such as the working folders every book folder has, the rule should be anchored to that area with a leading `/` and `**`, as in the last example above. The preview's counts are how to catch a rule that reaches further than meant.

Patterns match paths as tdx sees them, the folder names in the user's notes (a mount appears under the name it has in tdx), not paths on the server's disk. Renaming or moving a folder in tdx therefore disarms every rule anchored to its old path, and what the rule hid comes back at the next scan. The preview marks such a rule as matching nothing (see "Saving").

Upper and lower case count as different, as in git on Linux. Order matters because of `!`, so saving keeps the lines in order and only drops blank lines and comments.

The scan and the history have to agree on every path, so there is one matcher, `server/src/ignore-rules.ts`. It replaces `globMatches`, which was written for a preview that only advised: it had no `!`, and a folder pattern containing a slash couldn't use wildcards. A test runs lists of patterns over a tree of files through the matcher, walking the way the scan does, and through git, with the patterns rewritten for `info/exclude` as below, and fails if the files each would keep differ. It compares what `git ls-files --others` would add rather than asking `git check-ignore` path by path, because that is what a snapshot actually stores.

The matcher is the `ignore` package (MIT, one file with no dependencies), copied into `server/src/vendor/` with its license at a version read through in full, not installed from npm. The build copies the file into `dist` unchanged rather than compiling it, so what runs is the file that was read. npm packages are a common route for supply-chain attacks, and copying the file means nothing is fetched at install time and an update only happens as a deliberate, reviewed copy. Writing a matcher from scratch was rejected because the syntax has many edge cases the package already handles. Asking `git check-ignore` directly was rejected because it needs a throwaway repository even when backups are off, and a git process for each folder level every scan enters. The cost accepted is that no tool flags updates to the copied file, which matters little for a small, mature package with no network or file access; the cross-check against git catches a wrong change to it.

When the rules are written to `info/exclude`, each user's patterns are rewritten to apply only under that user's folder: a pattern tied to the top starts from `/<owner>/`, and one that isn't, such as `*.docx`, becomes `/<owner>/**/*.docx`.

### Where the rules apply

| Place | Effect |
|---|---|
| `walkVault` | Doesn't enter an ignored folder, or list an ignored file. Not entering matters for speed: scans run every 5 minutes. |
| Folder rows and `.tdx-folder.json` | No row, and no file written. A marker already in a folder that a new rule covers is left where it is, because the files aren't touched. |
| Version history | Not stored. When a rule is added, matching files already tracked are dropped from the next snapshot (`git rm --cached`). Older versions stay in history until they're permanently deleted. |
| Creating, renaming or moving a note or folder in tdx | Refused with a message if the result would be ignored. Otherwise it would disappear at the next scan. |
| Deleting a folder in tdx | Ignored files still count as content, so the folder isn't empty and isn't deleted. `holdsFiles` does this now and has to keep doing it. |
| Moving a folder in tdx | Ignored files go along with it. |

The built-in rules (names starting with a dot, the sync client's files) stay built in and can't be switched off by a `!` line, because tdx depends on them.

The size cap stays about history only. A very long note should still show in tdx.

tdx only shows `.md` files, so a rule for another file type, such as `/Projects/Books/**/*.pdf`, changes nothing on screen and only keeps those files out of history. That is the way to keep a folder's images, PDFs and archives out of history while keeping its manuscripts in, when the size cap alone would let through many medium-sized files.

### Mounting a whole space

A synced space is mounted as one tdx folder rather than as a mount for each folder of notes inside it (decided 2026-12-18). Many small mounts splinter the sidebar, and tdx fails to start when a mounted folder is moved. One mount avoids both, and notes still sit beside their project's files on disk. The cost is that the rules now decide what comes in from a space where only a small share of the files are notes.

For that, the rules allow only notes instead of listing every other file type, because that list would never end. Folders to leave alone completely come after:

```
/Space/**
!/Space/**/
!/Space/**/*.md
/Space/Production/
/Space/Books/_Templates/
/Space/**/Archive/
*.band/
*.scriv/
```

The first line leaves everything in the space alone, the second brings its folders back so they can be entered, and the third brings back the notes. The order matters because the last line that matches wins: the folders named below those three have to come after them, or the second line would bring them back. Nothing inside a folder left alone this way is scanned or written to, which also keeps scans fast. Bringing every folder back doesn't put a marker in each one, since a folder with no notes is left alone anyway (see "Folders with no notes").

Accepted with this form (decided 2026-12-18):

- **Other documents get no history**, manuscripts in `.docx` included, because the sync service and the disk's snapshots already keep copies. One `!` line after the first three, such as `!/Space/Books/**/*.docx`, brings a type back into history.
- **Folder markers aren't kept in history.** `/Space/**` covers each `.tdx-folder.json` too. The notes keep their history, but a folder rebuilt from history alone loses its color, icon and identity. A built-in exception was considered and judged not needed.
- **Every note picked up gets an `id:` line**, including in a space shared with other people.
- **Archive folders stay out of tdx**, because old notes would crowd the sidebar. Case counts, so `Archive/` doesn't cover a folder named `archive`.

### When a rule covers notes tdx already has

They leave tdx the way a deleted note does (archived, with the row kept), and **the file isn't touched**. Removing the rule brings them back with the same id, because the id is in the file. Deletion detection needs a change for this: it asks whether the file exists, and an ignored file does, so today the note would stay listed and never update again.

The archive screen doesn't list these as deleted notes to restore or permanently delete, since their files are still in place. It shows one line with the number of notes they hide, for example "12 notes are hidden by the ignore rules below.", and no list (decided 2026-12-17): the count is enough to notice a rule that catches more than meant, and the preview shows which files.

Their older versions stay in history. Permanently deleting one means removing the rule, then deleting the note from the archive. That's accepted for the first version (decided 2026-12-17), because wanting to scrub history for a note that is still in the vault is rare, and listing hidden notes beside deleted ones would mix up two different states.

### Folders with no notes

A synced space can hold many folders with no `.md` file anywhere under them, such as folders that keep only images, documents or finished exports. Each would be a row in the sidebar and get a `.tdx-folder.json`, and writing rules to hide them one by one is upkeep that never ends. So the scan leaves such a folder alone by default (decided 2026-12-18): no row and no marker, the same as an ignored folder. An option to show them again would be its own feature, built if it's ever wanted.

A folder tdx already knows stays, even with no notes in it: one created in tdx, or taken on by an earlier scan. That is told by its row or by its marker, so it survives a rebuilt database. Without this, a new folder made in tdx would vanish at the next scan before anything could be put in it. A folder left alone is taken on at the first scan that finds a note somewhere under it, along with the folders between it and the top. A folder that can't be read is treated as it is today, since what's inside is unknown rather than empty.

### Saving

A pattern such as `*.md` would empty tdx, so saving shows the effect first. The preview gives how many notes would leave tdx and how many folders would be hidden. If saving would hide any notes, tdx asks first (decided 2026-12-17):

> These rules will hide 12 notes and 3 folders from tdx. Your files aren't touched. Save?

Rules that hide only folders or other files save without asking, because nothing the user sees in tdx goes away.

The preview also lists each rule with how many files and folders it matches, and marks a rule that matches nothing (decided 2026-12-18). A rule anchored to a folder that has since been renamed or moved stops working without any other sign, and a typo in a pattern looks the same; seeing "matches nothing" next to it is the cheapest way to notice either.

### The settings screen

The section is named for backups today ("backup ignore rules"). It becomes "ignore rules", with a hint that says what it now does, for example "tdx leaves anything matching these alone: not shown, not scanned, not kept in history. Your files aren't touched." The size cap gets its own line saying it only affects history, and only an admin sees it.

## Related problems in history

These are in the same code (`commitVault` in `vault-git.ts`), so they're fixed on this branch too (decided 2026-12-17):

- **The size cap still stores the large file.** It runs `git add -A` and then unstages what's too big, but the add has already written the file into the repository. It should leave large files out before adding.
- **A git repository inside the vault.** Git records only a pointer to it, so its notes get no history in tdx. That's acceptable, since the repository keeps its own, and `keeps()` already answers no for those notes, so the overwrite prompt is right. The backup status should name it, so it's clear why those notes have no history in tdx.
- **A git repository with no commits yet stops every snapshot.** Tested: `git add -A` fails with "does not have a commit checked out", so nothing in the vault is saved to history until it's fixed. A repository inside the vault should be skipped and named in the backup status, not stop the rest.

## Tests

- the matcher against git, including `!`, a leading `/`, `**` between an anchored folder and a folder name, names with spaces and `&`, and ignored folders nested in ordinary ones
- a Scrivener project in the vault: no rows, no `.tdx-folder.json`, nothing in history, not entered by the scan
- a rule added over existing notes: they leave, the files are byte for byte the same, and removing the rule brings them back with the same ids, labels and links
- creating, renaming and moving into an ignored name is refused; deleting a folder that holds only ignored files is refused
- a pattern with a slash has the same effect on the scan, the preview and the history
- an allow-list of notes for one space, followed by folders to leave alone, keeps the same files in the matcher and in git
- one user's rules hide nothing of another user's, in tdx or in history; a user who isn't an admin can't change the size cap
- the migration gives every user the old server-wide list
- a folder found with no notes under it gets no row and no marker; one created in tdx stays while empty; a note appearing under a left-alone folder brings it and its parents in at the next scan
- the preview gives each rule's matches and marks a rule that matches nothing
- a repository with no commits inside the vault doesn't stop a snapshot

## Deployment

Rules for a folder have to be saved before the folder is added to the vault, for example `*.scriv/` before Scrivener projects arrive. The first scan after that writes ids and folder files, so a rule added later would leave a marker file in every folder it covers to clean up.

A folder of note templates that are copied to start new notes has to be ignored before its first scan for a stronger reason: tdx would write an `id:` into each template, and every note copied from it afterwards would carry the same id, which is the duplicate-id case in `NOTES_IN_OPENCLOUD.md`. Templates could come in later if tdx gains a way to copy a note that gives the copy its own id.
