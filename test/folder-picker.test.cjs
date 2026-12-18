'use strict';
/* The folder picker's matching (folder-picker.js) and the order its list is in
   (store.folderTree in data.js). */
const { test } = require('node:test');
const assert = require('node:assert');
const { freezeClock } = require('./support/clock.cjs');
freezeClock();
const { loadStore, freshStore } = require('./support/load.cjs');

loadStore();
require('../frontend/js/folder-picker.js');
const { match } = globalThis.window.FolderSearch;

const row = (path) => {
  const at = path.lastIndexOf('/');
  return { name: path.slice(at + 1), parents: at < 0 ? '' : path.slice(0, at) };
};
const ROWS = ['Inbox', 'Emails', 'Emails/2026', 'Planning', 'Planning/2026', 'Planning/2027', 'Café/Menus', 'R&D'].map(row);
const find = (q) => match(ROWS, q).map((r) => (r.parents ? `${r.parents}/${r.name}` : r.name));

test('nothing typed keeps the whole list', () => {
  assert.equal(match(ROWS, '  ').length, ROWS.length);
});
test('every word has to be in the path, in any order, and a slash separates words', () => {
  assert.deepEqual(find('plan 26'), ['Planning/2026']);
  assert.deepEqual(find('26 plan'), ['Planning/2026']);
  assert.deepEqual(find('planning/2026'), ['Planning/2026']);
  assert.deepEqual(find('plan nope'), []);
});
test('a folder named for it comes before ones only inside it', () => {
  assert.deepEqual(find('PLANNING'), ['Planning', 'Planning/2026', 'Planning/2027']);
  assert.deepEqual(find('2026'), ['Emails/2026', 'Planning/2026']);
});
test('accents and punctuation', () => {
  assert.deepEqual(find('cafe'), ['Café/Menus']);
  assert.deepEqual(find('r&d'), ['R&D']);
});

test('folderTree is by name under each parent, and leaves the stored order alone', () => {
  const store = freshStore();
  const add = (id, name, parentId = null) => ({ id, name, parentId, color: '#fff', glyph: '▸' });
  const stored = [
    add('b', 'beta'), add('b10', '10', 'b'), add('a', 'Alpha', ''), add('b2', '2', 'b'), add('a1', 'z', 'a'), add('b1', '1', 'b'),
  ];
  store.folders.splice(0, store.folders.length, ...stored);
  assert.deepEqual(store.folderTree().map(({ f, depth }) => [f.id, depth]), [
    ['a', 0], ['a1', 1], ['b', 0], ['b1', 1], ['b2', 1], ['b10', 1],
  ]);
  assert.deepEqual(store.folders.map((f) => f.id), stored.map((f) => f.id));
  // the sidebar's own order, which `m` rearranges
  assert.deepEqual(store.catChildren('folder', 'b').map((f) => f.id), ['b10', 'b2', 'b1']);
});
