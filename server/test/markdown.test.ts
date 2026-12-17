// markdown.test.ts — setFrontmatterId (used by restore and the scan): replace-or-insert the managed
// id so a restored version can't fork a duplicate note or grow a second `id:` line; and
// editNoteText (used by every save): only the managed lines and the body may change.

import assert from 'node:assert';
import { test } from 'node:test';
import { editNoteText, parseNote, setFrontmatterId } from '../src/services/markdown.js';

test('setFrontmatterId: inserts into frontmatter that lacks an id', () => {
  const out = setFrontmatterId('---\ntitle: x\n---\n\nbody\n', 'n_1');
  assert.match(out, /^---\nid: n_1\ntitle: x\n---/);
  assert.equal((out.match(/^id:/gm) ?? []).length, 1);
});

test('setFrontmatterId: replaces an existing id (no duplicate line)', () => {
  const out = setFrontmatterId('---\nid: old\ntitle: x\n---\n\nbody\n', 'newid');
  assert.ok(out.includes('id: newid'));
  assert.ok(!out.includes('id: old'));
  assert.equal((out.match(/^id:/gm) ?? []).length, 1);
  assert.ok(out.includes('title: x')); // other frontmatter preserved
  assert.ok(out.endsWith('body\n')); // body preserved
});

test('setFrontmatterId: adds a frontmatter block when there is none', () => {
  const out = setFrontmatterId('just body\n', 'n_1');
  assert.match(out, /^---\nid: n_1\n---\n\njust body/);
});

test('setFrontmatterId: fills in an empty id line', () => {
  const out = setFrontmatterId('---\nid:\nk: v\n---\nbody', 'n_1');
  assert.equal(out, '---\nid: n_1\nk: v\n---\nbody');
  assert.equal(parseNote(out).id, 'n_1');
});

test('a managed key that appears more than once ends up on one line', () => {
  const twice = '---\nid: n1\nid:\nreview: 2026-01-01\nk: v\nreview: 2026-02-02\n---\nbody';
  assert.equal(
    editNoteText(twice, { id: 'n1', review: '2030-01-01' }),
    '---\nid: n1\nreview: 2030-01-01\nk: v\n---\nbody',
  );
  assert.equal(editNoteText(twice, { id: 'n1', review: null }), '---\nid: n1\nk: v\n---\nbody');
});

// ---- editNoteText -----------------------------------------------------------
const HEADER = [
  '# a comment',
  'tags:',
  '  - first',
  '  - second',
  'aliases: [one, "two: three"]',
  "quoted: 'keep my quotes'",
  'source:',
  '  id: not-the-note-id',
  '  review: not-the-review-date',
  'unindented:',
  '- a',
  '- b',
  'summary: |',
  '  several: lines',
  '  of text',
  'empty:',
].join('\n');
const RICH = `---\nid: n1\n${HEADER}\n---\nbody text\n`;

test('parseNote: nested id/review are not mistaken for the managed ones', () => {
  const p = parseNote(RICH);
  assert.equal(p.id, 'n1');
  assert.equal(p.frontmatter.review, undefined);
  assert.equal(parseNote('---\nsource:\n  id: nested\n---\nx').id, null);
});

test('editNoteText: a body edit keeps every header line and the spacing', () => {
  assert.equal(editNoteText(RICH, { id: 'n1', body: 'new' }), `---\nid: n1\n${HEADER}\n---\nnew`);
  const spaced = '---\nid: n1\nk: v\n---\n\nold';
  assert.equal(editNoteText(spaced, { id: 'n1', body: 'new' }), '---\nid: n1\nk: v\n---\n\nnew');
});

test('editNoteText: nothing changed → identical text', () => {
  const same = { id: 'n1', body: parseNote(RICH).body, review: null };
  assert.equal(editNoteText(RICH, same), RICH);
  assert.equal(editNoteText(RICH, { id: 'n1' }), RICH);
});

test('editNoteText: review is added, replaced and removed on its own line', () => {
  const added = editNoteText(RICH, { id: 'n1', review: '2027-01-30' });
  assert.equal(added, RICH.replace('id: n1\n', 'id: n1\nreview: 2027-01-30\n'));
  const moved = editNoteText(added, { id: 'n1', review: '2027-02-01' });
  assert.equal(moved, added.replace('2027-01-30', '2027-02-01'));
  assert.equal(editNoteText(moved, { id: 'n1', review: null }), RICH);
  // a value spread over several lines is replaced whole, not left dangling
  assert.equal(
    editNoteText('---\nid: n1\nreview: >\n  2027-01-30\nk: v\n---\nb', { id: 'n1', review: null }),
    '---\nid: n1\nk: v\n---\nb',
  );
});

test('editNoteText: the id is restored when the file lost it', () => {
  assert.equal(
    editNoteText('---\ntags:\n  - a\n---\nb', { id: 'n1', body: 'c' }),
    '---\nid: n1\ntags:\n  - a\n---\nc',
  );
  assert.equal(editNoteText('plain', { id: 'n1', body: 'c' }), '---\nid: n1\n---\n\nc');
});

test('editNoteText: any body reads back as it was saved', () => {
  for (const raw of [RICH, '---\nid: n1\n---\n\nold', '---\nid: n1\n---', '---\nid: n1\n---\n']) {
    for (const body of ['', 'x', '\nx', '\n\nx\n', '---\nid: other\n---\nx', 'a $& $1 b']) {
      const out = editNoteText(raw, { id: 'n1', body });
      assert.equal(parseNote(out).body, body);
      assert.equal(parseNote(out).id, 'n1');
    }
  }
});
