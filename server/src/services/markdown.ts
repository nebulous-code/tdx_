// markdown.ts — hand-rolled (zero-dep) note parsing for the vault scanner (D2 §4).
// Notes are ordinary markdown with a YAML-subset frontmatter block carrying a
// machine-managed `id:`. The note's TITLE is its filename (Obsidian model), not a
// frontmatter key — so the only managed metadata is the id; every other frontmatter
// key the user wrote is preserved verbatim. We parse the id, the rest of the
// frontmatter, the body, and the [[wikilinks]] the scanner materializes into links.

export interface ParsedNote {
  id: string | null;
  frontmatter: Record<string, string>; // every key except the managed `id`, preserved
  body: string;
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

function unquote(v: string): string {
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

export function parseNote(raw: string): ParsedNote {
  let body = raw;
  const fm: Record<string, string> = {};
  const m = raw.match(FRONTMATTER);
  if (m) {
    body = raw.slice(m[0].length).replace(/^\n/, ''); // drop the one separator blank line
    for (const line of m[1].split('\n')) {
      // only top-level keys: an indented `id:` or a `- review:` item belongs to the user's own
      // nested value, and must never be taken for the managed one
      if (/^[\s#-]/.test(line)) continue;
      const i = line.indexOf(':');
      if (i === -1) continue;
      const key = line.slice(0, i).trim();
      if (key) fm[key] = unquote(line.slice(i + 1).trim());
    }
  }
  const id = fm.id || null;
  const frontmatter: Record<string, string> = {};
  for (const [k, v] of Object.entries(fm)) if (k !== 'id') frontmatter[k] = v; // keep all but id
  return { id, frontmatter, body };
}

// quote a frontmatter scalar only when it could be misread (colon, leading quote/#)
function fmScalar(v: string): string {
  return /[:#"']|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v;
}

// Build a full note file. Only for notes tdx CREATES, which have no foreign frontmatter —
// an edit goes through editNoteText, because this would drop anything but `key: value`.
// Title is the filename, so the frontmatter is just the managed id + any extra keys.
export function serializeNote(opts: {
  id: string;
  body: string;
  frontmatter?: Record<string, string>;
}): string {
  const lines = ['---', `id: ${opts.id}`];
  for (const [k, v] of Object.entries(opts.frontmatter ?? {})) lines.push(`${k}: ${fmScalar(v)}`);
  lines.push('---', '');
  return `${lines.join('\n')}\n${opts.body.replace(/^\n+/, '')}`;
}

// Surgically inject a machine id into an externally-authored file (preserves the
// rest of the frontmatter/body byte-for-byte) — the gentle "writeback" on scan.
export function injectFrontmatterId(raw: string, id: string): string {
  if (FRONTMATTER.test(raw)) return raw.replace(/^---\n/, `---\nid: ${id}\n`);
  return `---\nid: ${id}\n---\n\n${raw}`;
}

// Like injectFrontmatterId, but REPLACE an existing id rather than prepend a second `id:`
// line — used by restore, where a historical version may already carry a (possibly stale)
// id and a pre-id version carries none. No frontmatter → add a block; frontmatter with an
// id → rewrite that line; frontmatter without an id → insert one after the opening fence.
export function setFrontmatterId(raw: string, id: string): string {
  const m = raw.match(FRONTMATTER);
  if (!m) return `---\nid: ${id}\n---\n\n${raw}`;
  if (/^id\s*:.*$/m.test(m[1])) {
    return m[0].replace(/^id\s*:.*$/m, `id: ${id}`) + raw.slice(m[0].length);
  }
  return raw.replace(/^---\n/, `---\nid: ${id}\n`);
}

// Set, replace or remove one managed top-level frontmatter line, leaving every other line
// byte-for-byte. Continuation lines (indented or `- ` items) under a replaced key go with it,
// since on their own they'd be invalid YAML. A new key lands right under `id:`, so the text
// must already carry one.
function setManagedLine(raw: string, key: string, value: string | null): string {
  const m = raw.match(FRONTMATTER);
  if (!m) return raw;
  const lines = m[1].split('\n');
  const isKey = (l: string, k: string) => l.startsWith(k) && /^\s*:/.test(l.slice(k.length));
  const next = value === null ? [] : [`${key}: ${fmScalar(value)}`];
  const at = lines.findIndex((l) => isKey(l, key));
  if (at === -1) {
    lines.splice(lines.findIndex((l) => isKey(l, 'id')) + 1, 0, ...next);
  } else {
    let end = at + 1;
    while (end < lines.length && /^(\s+\S|-\s)/.test(lines[end])) end++;
    lines.splice(at, end - at, ...next);
  }
  return `---\n${lines.join('\n')}${raw.slice('---\n'.length + m[1].length)}`;
}

// Edit an existing note's text, touching only what tdx owns: the `id:` and `review:` lines
// and the body. Everything else in the frontmatter (lists, nested values, comments, order)
// and the spacing before the body stay exactly as written. A field left undefined, or equal
// to what the file already says, changes nothing.
export function editNoteText(
  raw: string,
  edit: { id: string; body?: string; review?: string | null },
): string {
  let out = parseNote(raw).id === edit.id ? raw : setFrontmatterId(raw, edit.id);
  const current = parseNote(out);
  if (edit.review !== undefined) {
    const review = edit.review || null;
    if (review !== (current.frontmatter.review || null))
      out = setManagedLine(out, 'review', review);
  }
  if (edit.body !== undefined && edit.body !== current.body) {
    let head = out.slice(0, out.length - current.body.length);
    if (!head.endsWith('\n')) head += '\n'; // the file ended right at the closing fence
    // parseNote drops one blank line after the header; if the new body starts with one and the
    // file has none, add the separator so the body's own line isn't the one dropped
    if (edit.body.startsWith('\n') && !head.endsWith('\n\n')) head += '\n';
    out = head + edit.body;
  }
  return out;
}

export interface ExtractedLinks {
  tasks: string[];
  events: string[];
  notes: string[]; // note-name targets (resolved to ids during reconcile)
  readables: string[]; // readable-id targets — [[t_0001]] / [[alice_n_0002]] — resolved during reconcile
}

// a [[wikilink]] inner that's a readable id: optional `<username>_` then a t/e/n prefix + digits
const READABLE_LINK = /^(?:.+_)?[ten]_\d+$/i;

export function extractLinks(body: string): ExtractedLinks {
  // Construct locally so the stateful `/g` `lastIndex` can never leak between calls.
  const typed = /\[\[(task|event):([\w-]+)(?:\|[^\]\n]*)?\]\]/g; // optional |display alias
  const wiki = /\[\[([^\]]+)\]\]/g;
  const tasks = new Set<string>();
  const events = new Set<string>();
  const notes = new Set<string>();
  const readables = new Set<string>();
  for (let m = typed.exec(body); m; m = typed.exec(body)) {
    (m[1] === 'task' ? tasks : events).add(m[2]);
  }
  for (let m = wiki.exec(body); m; m = wiki.exec(body)) {
    const inner = m[1].trim();
    if (/^(task|event):/.test(inner)) continue; // handled above as a typed link
    const name = inner.split('|')[0].split('#')[0].trim(); // strip [[Name|alias]] / [[Name#heading]]
    if (!name) continue;
    if (READABLE_LINK.test(name)) readables.add(name);
    else notes.add(name);
  }
  return { tasks: [...tasks], events: [...events], notes: [...notes], readables: [...readables] };
}
