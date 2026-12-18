// routes/notes.ts — the note domain (D2 §4). Notes are file-backed and owner-only.
// Mutations own the .md file (write then scan); reads pull the body from disk.
// `sync` (increment 2) drives a vault scan for externally-edited files.

import { Type } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import {
  ArchivedListSchema,
  ErrorSchema,
  IdParamSchema,
  IdRefParamSchema,
  IgnorePreviewBodySchema,
  IgnorePreviewSchema,
  IgnoreRulesBodySchema,
  IgnoreRulesSchema,
  NoteCreateSchema,
  NoteHistorySchema,
  NoteListSchema,
  NoteRestoreBodySchema,
  NoteSchema,
  NoteSearchQuerySchema,
  NoteSearchResponseSchema,
  NoteStaleSchema,
  NoteSyncQuerySchema,
  NoteSyncResponseSchema,
  NoteUpdateQuerySchema,
  NoteUpdateSchema,
  NoteVersionSchema,
} from '../schemas.js';
import { PreconditionFailed, checkIfMatch, etag } from '../services/concurrency.js';
import { listFolders } from '../services/folders.js';
import {
  EmptyVaultError,
  createNote,
  deleteNote,
  getNote,
  listArchived,
  listNotes,
  noteRelPath,
  purgeNote,
  restoreNoteVersion,
  scanVault,
  searchNotes,
  unarchiveNote,
  updateNote,
} from '../services/notes.js';
import {
  NotAdminError,
  previewIgnore,
  readIgnoreSettings,
  writeIgnoreSettings,
} from '../services/vault-settings.js';
import { autoScan } from '../vault-scan.js';
import { denyAccess, refusedChange } from './_access.js';

export default async function noteRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/notes',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Create a note',
        description:
          'Create a markdown note (writes the `.md` file, then indexes it). Requires **write** scope. ' +
          "**409** if the user's ignore rules cover the new file (tdx would hide it).",
        tags: ['Notes'],
        body: NoteCreateSchema,
        response: { 201: NoteSchema, 400: ErrorSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      let note: Awaited<ReturnType<typeof createNote>>;
      try {
        note = await createNote(
          app.db,
          request.user!.id,
          request.body as Parameters<typeof createNote>[2],
        );
      } catch (err) {
        if (refusedChange(reply, err)) return;
        throw err;
      }
      app.vaultGit.scheduleSnapshot(); // debounced commit-on-save (no-op unless backups enabled)
      return reply.code(201).send(note);
    },
  );

  app.get(
    '/api/notes',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'List notes',
        description:
          'All notes for the user (list projection — `body` is fetched via GET /api/notes/:id).',
        tags: ['Notes'],
        response: { 200: NoteListSchema },
      },
    },
    async (request) => listNotes(app.db, request.user!.id),
  );

  // reconcile the DB shadow with the vault (external nvim/Obsidian edits): the
  // sync button, and window focus (auto). incremental (default) | full.
  app.post(
    '/api/notes/sync',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Sync the vault',
        description:
          'Reconcile the DB index with the on-disk vault after external edits (nvim/Obsidian). ' +
          '`mode=incremental` (default) only rescans changed files; `mode=full` rescans everything. ' +
          '`auto=true` is for scans that start on their own: a note with no id is left alone until ' +
          'its file has gone 15 minutes without a change, and if every note has disappeared the ' +
          'response is **409** and nothing is archived. ' +
          'Requires **write** scope. Returns counts of scanned/updated/tombstoned notes.',
        tags: ['Notes'],
        querystring: NoteSyncQuerySchema,
        response: { 200: NoteSyncResponseSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { mode, auto } = request.query as { mode?: 'incremental' | 'full'; auto?: boolean };
      if (auto) {
        try {
          const s = await autoScan(app.db, app.vaultGit, request.user!.id);
          return { ...s, folders: await listFolders(app.db, request.user!.id) };
        } catch (err) {
          if (err instanceof EmptyVaultError) return reply.code(409).send({ error: err.message });
          throw err;
        }
      }
      const summary = await scanVault(app.db, request.user!.id, mode ?? 'incremental');
      app.vaultGit.scheduleSnapshot(); // capture externally-edited files just reconciled
      return { ...summary, folders: await listFolders(app.db, request.user!.id) };
    },
  );

  // static route — registered before :id, and Fastify's router prefers it anyway
  app.get(
    '/api/notes/search',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Search notes',
        description:
          'Full-text search over note titles + bodies. Returns hits with a highlighted snippet. ' +
          "A note's readable id (`n_0012`) returns that note first, with an empty snippet.",
        tags: ['Notes'],
        querystring: NoteSearchQuerySchema,
        response: { 200: NoteSearchResponseSchema },
      },
    },
    async (request) => searchNotes(app.db, request.user!.id, (request.query as { q: string }).q),
  );

  // archived (soft-deleted) notes — Feature B review list. Static, registered before :id.
  app.get(
    '/api/notes/archived',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'List archived notes',
        description:
          'Soft-deleted (tombstoned) notes — recoverable from git history. Backs the archive review screen.',
        tags: ['Notes'],
        response: { 200: ArchivedListSchema },
      },
    },
    async (request) => listArchived(app.db, request.user!.id),
  );

  // Each user's ignore rules (docs/IGNORE_RULES.md), and the server's history size cap.
  app.get(
    '/api/notes/vault/ignore-rules',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Get ignore rules',
        description:
          "The signed-in user's ignore rules: `.gitignore` patterns for what tdx leaves alone in their " +
          'notes (not shown, not scanned, not kept in history), plus the server-wide history size cap ' +
          'and how many archived notes the rules hide.',
        tags: ['Notes'],
        response: { 200: IgnoreRulesSchema },
      },
    },
    async (request) => readIgnoreSettings(app, request.user!.id),
  );

  app.put(
    '/api/notes/vault/ignore-rules',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Set ignore rules',
        description:
          "Save the signed-in user's ignore rules, in order, then scan their notes so anything the " +
          'rules now cover leaves tdx (its files untouched). `maxBytes`, the history size cap, is one ' +
          'setting for the server: leave it out, or send it unchanged, unless the user is an admin ' +
          '(**403** otherwise). Requires **write** scope.',
        tags: ['Notes'],
        body: IgnoreRulesBodySchema,
        response: { 200: IgnoreRulesSchema, 400: ErrorSchema, 403: ErrorSchema },
      },
    },
    async (request, reply) => {
      try {
        return await writeIgnoreSettings(
          app,
          request.user!.id,
          !!request.user!.is_admin,
          request.body as { globs: string[]; maxBytes?: number | null },
        );
      } catch (err) {
        if (err instanceof NotAdminError) return reply.code(403).send({ error: err.message });
        throw err;
      }
    },
  );

  app.post(
    '/api/notes/vault/ignore-preview',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Preview ignore rules',
        description:
          'Dry run of proposed rules: how many notes would leave tdx and folders be hidden, what each ' +
          'rule matches, and the paths left alone. Nothing is written.',
        tags: ['Notes'],
        body: IgnorePreviewBodySchema,
        response: { 200: IgnorePreviewSchema },
      },
    },
    async (request) => previewIgnore(app.db, request.user!.id, request.body as { globs: string[] }),
  );

  app.get(
    '/api/notes/:id',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Get a note',
        description: 'Fetch a single note including its `body` (read live from the vault file).',
        tags: ['Notes'],
        params: IdParamSchema,
        response: { 200: NoteSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (await denyAccess(app, request, reply, 'note', id, 'read')) return;
      const note = await getNote(app.db, request.user!.id, id);
      if (!note) return reply.code(404).send({ error: 'not found' });
      return reply.send(note);
    },
  );

  app.put(
    '/api/notes/:id',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Update a note',
        description:
          'Partial update (rewrites the `.md` file). Requires **write** scope. Send the `bodyHash` you ' +
          'read as `If-Match`: if the file on disk has a different body by now, nothing is written and ' +
          'the response is **412** with the note as it is on disk under `current`. To replace that ' +
          'version, repeat the request with its `bodyHash` and `overwrite=true`, which saves it to ' +
          'version history first. **409** if a rename or move would put the file where the ' +
          "user's ignore rules would hide it, or a move to a folder on another mount can't be done. " +
          'The note is then unchanged.',
        tags: ['Notes'],
        params: IdParamSchema,
        querystring: NoteUpdateQuerySchema,
        body: NoteUpdateSchema,
        response: {
          200: NoteSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          412: NoteStaleSchema,
          500: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (await denyAccess(app, request, reply, 'note', id, 'write')) return;
      const owner = request.user!.id;
      const ifMatch = request.headers['if-match'];
      try {
        if ((request.query as { overwrite?: boolean }).overwrite) {
          const current = await getNote(app.db, owner, id);
          if (!current) return reply.code(404).send({ error: 'not found' });
          checkIfMatch(ifMatch, current.bodyHash); // stale again → ask again, no snapshot
          // a note history doesn't keep was offered as one that can't be recovered
          if (
            (await app.vaultGit.keeps(owner, current.path)) &&
            !(await app.vaultGit.snapshotNow('before overwrite'))
          )
            return reply
              .code(500)
              .send({ error: 'the other version could not be saved to history; nothing changed' });
        }
        const note = await updateNote(
          app.db,
          owner,
          id,
          request.body as Parameters<typeof updateNote>[3],
          ifMatch,
        );
        if (!note) return reply.code(404).send({ error: 'not found' });
        app.vaultGit.scheduleSnapshot(); // debounced commit-on-save
        return reply.header('etag', etag(note.bodyHash)).send(note);
      } catch (err) {
        if (refusedChange(reply, err)) return;
        if (!(err instanceof PreconditionFailed)) throw err;
        const current = await getNote(app.db, owner, id);
        if (!current) return reply.code(404).send({ error: 'not found' });
        const historyEnabled = await app.vaultGit.keeps(owner, current.path);
        return reply.code(412).send({ error: 'stale', current, historyEnabled });
      }
    },
  );

  app.delete(
    '/api/notes/:id',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Delete a note',
        description:
          'Delete the note and its `.md` file. Requires **write** scope. 204 on success.',
        tags: ['Notes'],
        params: IdParamSchema,
        response: { 204: Type.Null(), 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (await denyAccess(app, request, reply, 'note', id, 'write')) return;
      await deleteNote(app.db, request.user!.id, id);
      app.vaultGit.scheduleSnapshot(); // debounced commit-on-save
      return reply.code(204).send();
    },
  );

  // ---- Feature A: version history + restore ---------------------------------
  app.get(
    '/api/notes/:id/history',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Note version history',
        description:
          "The note's past versions (snapshot commits that touched its file), newest first.",
        tags: ['Notes'],
        params: IdParamSchema,
        response: { 200: NoteHistorySchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (await denyAccess(app, request, reply, 'note', id, 'read')) return;
      const relPath = await noteRelPath(app.db, request.user!.id, id);
      if (!relPath) return reply.code(404).send({ error: 'not found' });
      return app.vaultGit.history(request.user!.id, relPath);
    },
  );

  app.get(
    '/api/notes/:id/history/:ref',
    {
      preHandler: app.authenticate,
      schema: {
        summary: 'Get a past version',
        description:
          'The note markdown as of a given version ref (the client renders the diff vs current).',
        tags: ['Notes'],
        params: IdRefParamSchema,
        response: { 200: NoteVersionSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id, ref } = request.params as { id: string; ref: string };
      if (await denyAccess(app, request, reply, 'note', id, 'read')) return;
      const relPath = await noteRelPath(app.db, request.user!.id, id);
      if (!relPath) return reply.code(404).send({ error: 'not found' });
      try {
        return { text: await app.vaultGit.versionText(request.user!.id, relPath, ref) };
      } catch {
        return reply.code(404).send({ error: 'version not found' });
      }
    },
  );

  app.post(
    '/api/notes/:id/restore',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Restore a past version',
        description:
          'Roll the note back to a version — lands as a new commit on top (reversible). Requires **write** scope.',
        tags: ['Notes'],
        params: IdParamSchema,
        body: NoteRestoreBodySchema,
        response: { 200: NoteSchema, 403: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (await denyAccess(app, request, reply, 'note', id, 'write')) return;
      if (!app.vaultGit.enabled())
        return reply.code(409).send({ error: 'vault backups are disabled' });
      try {
        const note = await restoreNoteVersion(
          app.db,
          app.vaultGit,
          request.user!.id,
          id,
          (request.body as { ref: string }).ref,
        );
        if (!note) return reply.code(404).send({ error: 'not found' });
        return reply.send(note);
      } catch {
        return reply.code(404).send({ error: 'version not found' });
      }
    },
  );

  // ---- Feature B: unarchive + permanent delete ------------------------------
  // These act on TOMBSTONED notes, which accessLevel treats as invisible (denyAccess would
  // 404) — so ownership is enforced by the service's owner-scoped query (null → 404) instead.
  app.post(
    '/api/notes/:id/unarchive',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Restore an archived note',
        description:
          'Bring a soft-deleted note back (restores its most recent version). Requires **write** scope. ' +
          "**409** if the user's ignore rules cover its file: one still in place comes back by removing " +
          'the rule, and one restored there would be hidden again.',
        tags: ['Notes'],
        params: IdParamSchema,
        response: { 200: NoteSchema, 404: ErrorSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!app.vaultGit.enabled())
        return reply.code(409).send({ error: 'vault backups are disabled' });
      let note: Awaited<ReturnType<typeof unarchiveNote>>;
      try {
        note = await unarchiveNote(app.db, app.vaultGit, request.user!.id, id);
      } catch (err) {
        if (refusedChange(reply, err)) return;
        throw err;
      }
      if (!note) return reply.code(404).send({ error: 'not found' });
      return reply.send(note);
    },
  );

  app.delete(
    '/api/notes/:id/permanent',
    {
      preHandler: app.requireWrite,
      schema: {
        summary: 'Permanently delete a note',
        description:
          'Obliterate every version of the note from git history + hard-delete the record. Irreversible; the note must be archived first. Requires **write** scope. ' +
          "**409** for a note hidden by the user's ignore rules: its file is still in place.",
        tags: ['Notes'],
        params: IdParamSchema,
        response: { 204: Type.Null(), 404: ErrorSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const relPath = await noteRelPath(app.db, request.user!.id, id);
      if (!relPath) return reply.code(404).send({ error: 'not found' });
      // permanent-delete follows archive: refuse a live note so the two-step is structural
      const live = await getNote(app.db, request.user!.id, id);
      if (live)
        return reply.code(409).send({ error: 'archive the note before deleting it permanently' });
      try {
        await purgeNote(app.db, app.vaultGit, request.user!.id, id);
      } catch (err) {
        if (refusedChange(reply, err)) return;
        throw err;
      }
      return reply.code(204).send();
    },
  );
}
