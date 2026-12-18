-- 016: ignore rules become each user's own (docs/IGNORE_RULES.md, "One list per user").
--
-- The patterns used to be one list for the whole server in backup_config.vault_ignore_rules,
-- and only kept files out of history. Now they also decide what a user sees in tdx, so one
-- user's rules must not hide another's notes. Each user gets their own list, starting as a copy
-- of the server's list, so nothing anyone set is lost. Order matters (a `!` line only undoes the
-- lines above it), so it is kept as a JSON array of the lines.
--
-- The size cap stays one setting for the server, admin-only, because it is about the size of the
-- backup: vault_ignore_rules keeps only { "maxBytes": number | null }.
--
-- vault_skipped: the git repositories inside the vault that the last snapshot left out, as a JSON
-- array of vault paths. Git can only record a pointer to one, and one with no commits stopped
-- every snapshot, so they are skipped and named in the backup status instead.
ALTER TABLE users ADD COLUMN ignore_rules TEXT NOT NULL DEFAULT '[]';

UPDATE users SET ignore_rules = COALESCE(
  (SELECT json_extract(vault_ignore_rules, '$.globs') FROM backup_config
    WHERE id = 1 AND json_valid(vault_ignore_rules)
      AND json_type(vault_ignore_rules, '$.globs') = 'array'),
  '[]');

UPDATE backup_config
  SET vault_ignore_rules = json_object('maxBytes', json_extract(vault_ignore_rules, '$.maxBytes'))
  WHERE vault_ignore_rules IS NOT NULL AND json_valid(vault_ignore_rules);

ALTER TABLE backup_config ADD COLUMN vault_skipped TEXT;
