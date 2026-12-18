'use strict';
/* Tier 2 — the reactive store's "smart rules" (data.js), driven headlessly.
   The store seeds its own deterministic sample data (relative dates resolve
   against the frozen clock), so it doubles as the fixture. Each mutating test
   takes a fresh store (uid counter reset) for isolation + stable ids. */
const { test } = require('node:test');
const assert = require('node:assert');
const { freezeClock } = require('./support/clock.cjs');
freezeClock();
const { loadStore, freshStore, execFile } = require('./support/load.cjs');
const { golden } = require('./support/golden.cjs');

loadStore(); // load Vue + engines + data.js once

// Map generated ids (UUIDs from uid(), or legacy …_<n>) to stable tokens so the
// golden is deterministic; seed ids (t1, p_tdx) pass through unchanged.
const GENERATED = /_\d+$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function genLabeler() {
  const map = new Map();
  let n = 0;
  return (id) => {
    if (id == null || !GENERATED.test(id)) return id;
    if (!map.has(id)) map.set(id, 'gen_' + ++n);
    return map.get(id);
  };
}

test('store: completion pills — completionPass + min-one toggle rule', () => {
  const store = freshStore();
  const open = store.tasks.find((t) => !t.done);
  const done = store.tasks.find((t) => t.done);
  const snap = (action) => ({
    action,
    completion: { ...store.completion },
    passOpen: store.completionPass(open),
    passDone: store.completionPass(done),
  });
  const trace = [snap('default')];
  store.toggleCompletion('open'); trace.push(snap("toggle open (only one on → stays)"));
  store.toggleCompletion('done'); trace.push(snap('toggle done on'));
  store.toggleCompletion('open'); trace.push(snap('toggle open off'));
  store.toggleCompletion('done'); trace.push(snap("toggle done off (only one on → stays)"));
  golden('store.completion', trace);
});

test('store: viewDefaults across representative views', () => {
  const store = freshStore();
  const cases = [
    { label: 'project view (p_tdx)', view: { kind: 'project', id: 'p_tdx', title: 'tdx-app', query: '' } },
    { label: 'label view (urgent)', view: { kind: 'query', id: 'label_urgent', title: '#urgent', query: 'label:urgent status:open' } },
    { label: 'Today', view: { kind: 'query', query: 'status:open due:today' } },
    { label: 'Overdue', view: { kind: 'query', query: 'status:overdue' } },
    { label: 'This week', view: { kind: 'query', query: 'status:open due:week' } },
    { label: 'No date', view: { kind: 'query', query: 'due:none status:open' } },
    { label: 'Recurring', view: { kind: 'query', query: 'recurring:true status:open' } },
    { label: 'Quick (label:quick)', view: { kind: 'query', query: 'label:quick status:open' } },
    { label: 'Weekday window (due:mwf)', view: { kind: 'query', query: 'status:open due:mwf' } },
  ];
  const out = cases.map((c) => {
    store.view = c.view;
    store.completion = { open: true, done: false };
    return { label: c.label, query: store.currentQuery(), defaults: store.viewDefaults(), warn: store.viewWarn() };
  });
  // completed-only pills → new task is created done
  store.view = { kind: 'query', query: 'status:open' };
  store.completion = { open: false, done: true };
  out.push({ label: 'completed-only pills', query: store.currentQuery(), defaults: store.viewDefaults(), warn: store.viewWarn() });
  golden('store.viewDefaults', out);
});

test('store: visibleRoots — filter + sort + completion', () => {
  const store = freshStore();
  const run = (label, { view, sortField, completion }) => {
    store.view = view;
    store.sortField = sortField || 'due';
    store.completion = completion || { open: true, done: false };
    store.searchActive = false;
    store.healthFilter = null;
    return { label, view: store.currentQuery(), sort: store.sortField, completion: { ...store.completion }, ids: store.visibleRoots().map((t) => t.id) };
  };
  const out = [
    run('project p_tdx, due asc', { view: { kind: 'project', id: 'p_tdx' }, sortField: 'due' }),
    run('project p_tdx, +completed', { view: { kind: 'project', id: 'p_tdx' }, sortField: 'due', completion: { open: true, done: true } }),
    run('project p_tdx, title asc', { view: { kind: 'project', id: 'p_tdx' }, sortField: 'title' }),
    run('project p_tdx, priority (desc)', { view: { kind: 'project', id: 'p_tdx' }, sortField: 'priority' }),
    run('status:open due:week, due asc', { view: { kind: 'query', query: 'status:open due:week' }, sortField: 'due' }),
    run('status:overdue', { view: { kind: 'query', query: 'status:overdue' }, sortField: 'due' }),
    run('recurring:true status:open', { view: { kind: 'query', query: 'recurring:true status:open' }, sortField: 'due' }),
  ];
  golden('store.visibleRoots', out);
});

// `store.searchRoots` — a client-side, task-only, relevance-ranked matcher — was DELETED in
// da7dac6, when the `/` find became a server-backed cross-type query (store.runSearch ->
// store.runQuery -> /api/query). This test kept calling it and had been red ever since.
// What's left client-side is the QUERY runSearch builds and its stale-response guard, so
// that's what we pin now. The matching itself is the unified engine's job and is tested in
// server/test/unified-query.test.ts.
test('store: runSearch builds a text-only query (a stray `due:` stays TEXT, never a field)', async () => {
  const store = freshStore();
  const asked = [];
  store.runQuery = async (q) => { asked.push(q); return [{ type: 'task', id: 't1' }]; };

  const out = [];
  for (const term of ['review', 'ch.', 'rotate the keys', 'due:today', 'say "hi"']) {
    store.searchTerm = term;
    await store.runSearch();
    out.push({ term, query: asked[asked.length - 1] });
  }
  // an empty box asks NOTHING and clears the results
  store.searchTerm = '   ';
  await store.runSearch();
  assert.equal(asked.length, out.length, 'a blank find must not hit the query engine');
  assert.deepEqual(store.searchResults, []);

  golden('store.runSearch', out);
});

test('store: runSearch — an id brings that item first, then what mentions it', async () => {
  const store = freshStore();
  const asked = [];
  const it = { type: 'task', id: 'it' };
  store.runQuery = async (q) => {
    asked.push(q);
    return q.includes(' id:') ? [it] : [{ type: 'note', id: 'mentions' }, it];
  };
  for (const term of ['t_0042', ' T_42 ', 'id:t_42']) {
    asked.length = 0;
    store.searchTerm = term;
    await store.runSearch();
    assert.deepEqual(asked, ['type:task,event,note id:t_0042', 'type:task,event,note "t_0042"']);
    assert.deepEqual(store.searchResults.map((x) => x.id), ['it', 'mentions'], term);
  }
});

test('store: opening an event or note asks before dropping a drawer\'s unsaved edits, once', async () => {
  const store = freshStore();
  let dirty = true, answer = false, asked = 0;
  store.registerDirty(() => dirty);
  store.askConfirm = async () => { asked++; return answer; };
  await store.openNoteDrawer('n1');
  await store.editEvent({ id: 'e1' });
  assert.deepEqual([asked, !!store.noteDetailOpen, !!store.eventDetailOpen], [2, false, false], 'no → nothing opens');
  answer = true;
  await store.openNoteDrawer('n1');
  assert.deepEqual([asked, store.selectedNoteId, store.noteDetailOpen], [3, 'n1', true]);
  await store.openNoteDrawer('n1');
  assert.equal(asked, 3, 'the note already open is not a navigation');
  // J/K asks itself, then opens through the same openers
  store.registerListCursor({ rows: () => [1, 2], index: () => 0, go: () => store.openNoteDrawer('n2') });
  await store.listSwap(1);
  assert.deepEqual([asked, store.selectedNoteId], [4, 'n2']);
  // the full note editor's own draft stays put under a drawer, so it doesn't ask
  dirty = false; store.dirtyCheck = () => true;
  await store.openNoteDrawer('n3');
  assert.deepEqual([asked, store.selectedNoteId], [4, 'n3']);
});

test('store: asItemId takes task, event and note ids, and nothing else', () => {
  const store = freshStore();
  assert.deepEqual(['n_7', 'E_0012', 't_12345', 't_000'].map(store.asItemId), ['n_0007', 'e_0012', 't_12345', 't_0000']);
  for (const no of ['', 't_', 't42', 'p_0042', 'my t_42', 't_42 x', 'at_42', undefined]) assert.equal(store.asItemId(no), null, String(no));
});

test('store: matchItems filters by title or id, with the exact id first', () => {
  const store = freshStore();
  const items = [
    { title: 'About t_0042', readableId: 'n_0001' }, { title: 'Alpha', readableId: 't_0420' },
    { title: 'Beta', readableId: 't_0042' }, { title: 'No id yet', readableId: null },
  ];
  const find = (q, n = 8) => store.matchItems(items, q, n).map((x) => x.title);
  assert.deepEqual(find('t_42'), ['Beta']);
  assert.deepEqual(find('T_0042', 1), ['Beta']);
  assert.deepEqual(find('t_0042'), ['Beta', 'About t_0042']);
  assert.deepEqual(find('t_04'), ['Alpha']);   // still being typed
  assert.deepEqual(find('ALPHA'), ['Alpha']);
  assert.deepEqual(find(''), items.map((x) => x.title));
});

test('store: runSearch — a stale response never overwrites a newer one', async () => {
  const store = freshStore();
  // the first call resolves LAST (a slow keystroke landing after a fast one)
  let release;
  const slow = new Promise((r) => { release = r; });
  let call = 0;
  store.runQuery = async () => {
    call++;
    if (call === 1) { await slow; return [{ type: 'task', id: 'STALE' }]; }
    return [{ type: 'task', id: 'FRESH' }];
  };

  store.searchTerm = 'st';
  const first = store.runSearch();          // in flight
  store.searchTerm = 'stale';
  await store.runSearch();                  // supersedes it
  release();
  await first;

  assert.deepEqual(store.searchResults.map((i) => i.id), ['FRESH'],
    'the older response must be dropped by the _searchSeq guard');
});

test('store: toggleDone recurrence spawn', () => {
  const pick = (t, lab) => ({
    id: lab(t.id), title: t.title, projectId: t.projectId, parentId: lab(t.parentId),
    done: t.done, due: t.due, reminder: t.reminder, recurrence: t.recurrence,
    labels: [...t.labels], priority: t.priority, size: t.size,
  });
  const spawn = (taskId) => {
    const store = freshStore();
    store.toast = () => {}; // suppress the auto-removing setTimeout toast
    const target = store.taskById(taskId);
    const before = new Set(store.tasks.map((t) => t.id));
    const beforeCount = store.tasks.length;
    store.toggleDone(target);
    const lab = genLabeler();
    const created = store.tasks.filter((t) => !before.has(t.id)).map((t) => pick(t, lab));
    return { taskId, sourceDue: target.due, sourceDone: target.done, beforeCount, afterCount: store.tasks.length, created };
  };
  golden('store.spawn', {
    'weekly mwf with subtree (t1)': spawn('t1'),
    'every 3 days, no subtasks (h3)': spawn('h3'),
    'monthly day 1 with reminder gap (m1)': spawn('m1'),
    'non-recurring → no spawn (t2)': spawn('t2'),
  });
});

test('store: memoized derivations invalidate synchronously on mutation (M1 perf)', () => {
  const store = freshStore();
  store.toast = () => {};
  store.setView({ kind: 'query', id: 'v', title: 'V', query: 'status:open' });

  // index lookups resolve
  assert.equal(store.taskById('t1').id, 't1');
  assert.ok(store.subtasks('t1').map((t) => t.id).includes('t1b'));

  // reparent t1b under t2 → subtasks reflects it immediately (no stale child index)
  store.taskById('t1b').parentId = 't2';
  assert.ok(!store.subtasks('t1').map((t) => t.id).includes('t1b'), 'old parent lost the child');
  assert.ok(store.subtasks('t2').map((t) => t.id).includes('t1b'), 'new parent gained the child');

  // add a task → taskById finds it and the open count reflects it immediately
  const openBefore = store.queryCount('status:open');
  const nt = store.addTask({ title: 'inv-new', projectId: 'p_tdx' });
  assert.equal(store.taskById(nt.id).title, 'inv-new');
  assert.equal(store.queryCount('status:open'), openBefore + 1, 'open count rose by the new root');

  // completing a root drops the open count by one and removes it from visibleRoots — synchronously
  const root = store.tasks.find((t) => !t.parentId && !t.done && !t.recurrence);
  const after = store.queryCount('status:open');
  store.toggleDone(root);
  assert.equal(store.queryCount('status:open'), after - 1, 'open count fell by the completed root');
  assert.ok(!store.visibleRoots().some((r) => r.id === root.id), 'completed root left the open list');
});

test('store: toggleDone cascades done state to the whole subtree (t_0687)', () => {
  const store = freshStore();
  store.toast = () => {};
  const t1 = store.taskById('t1'); // recurring parent; subtree: t1a(done), t1b, t1c
  store.taskById('t1a').completedAt = 'SEED-TS'; // distinct sentinel → prove it survives a complete
  const kids = () => store.subtasks('t1').map((s) => ({ id: s.id, done: s.done, hasCompletedAt: !!s.completedAt }));
  const initial = kids();
  store.toggleDone(t1); // complete the parent → cascade-close the subtree
  const afterComplete = kids();
  assert.equal(store.taskById('t1a').completedAt, 'SEED-TS', 'already-done child keeps its completedAt on complete');
  store.toggleDone(t1); // reopen the parent → cascade-reopen the subtree
  const afterReopen = kids();
  golden('store.cascadeDone', { initial, afterComplete, afterReopen });
  assert.ok(afterComplete.every((k) => k.done), 'every child is done after completing the parent');
  assert.ok(afterReopen.every((k) => !k.done && !k.hasCompletedAt), 'every child reopened (done=false, completedAt cleared)');
});

test('store: inferDueFromRecurrence (real task-detail.js method, headless)', () => {
  execFile('task-detail.js'); // -> window.TaskDetail (plain object literal, no DOM at load)
  const infer = globalThis.TaskDetail.methods.inferDueFromRecurrence;
  const cases = [
    { recurrence: 'daily', due: null },
    { recurrence: 'weekly on mon,wed,fri', due: null },
    { recurrence: 'monthly on day 1', due: null },
    { recurrence: 'monthly on last fri', due: null },
    { recurrence: 'every 3 days', due: null },
    { recurrence: 'weekly on mon', due: '2026-12-25' }, // existing due is respected
    { recurrence: null, due: null },
  ];
  const out = cases.map((c) => {
    const task = { recurrence: c.recurrence, due: c.due };
    infer.call({}, task); // explicit task arg → `this` unused
    return { recurrence: c.recurrence, dueIn: c.due, dueOut: task.due };
  });
  golden('store.inferDue', out);
});
