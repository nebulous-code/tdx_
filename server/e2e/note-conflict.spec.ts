// note-conflict.spec.ts — saving a note whose file changed since it was opened must ask, never
// overwrite. "Somewhere else" is played by a save through the API without If-Match, which changes
// the file behind the open editor exactly as another program would.
import { type Page, expect, test } from '@playwright/test';

const uniq = () => `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const popup = (page: Page) => page.getByTestId('stale-popup');
const toast = (page: Page, text: string) => page.getByTestId('toast').filter({ hasText: text });
const KEY_DELAY = 600; // the popup ignores letters for its first half second

async function makeNote(page: Page, body: string) {
  const title = `conflict ${uniq()}`;
  const r = await page.request.post('/api/notes', { data: { title, body } });
  expect(r.ok()).toBeTruthy();
  return { id: (await r.json()).id as string, title };
}
const bodyOf = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/notes/${id}`)).json()).body.trim();
async function editElsewhere(page: Page, id: string, body: string) {
  expect((await page.request.put(`/api/notes/${id}`, { data: { body } })).ok()).toBeTruthy();
}
async function openEditor(page: Page, id: string) {
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  await page.evaluate((i) => (window as any).store.openNote(i), id);
  await expect(page.getByTestId('note-editor')).toBeVisible();
}
// open a note, change it elsewhere, type over it and press Esc (which saves)
async function conflict(page: Page) {
  const note = await makeNote(page, 'original');
  await openEditor(page, note.id);
  await editElsewhere(page, note.id, 'theirs');
  await page.keyboard.press('i');
  const area = page.locator('.note-editor textarea');
  await area.fill('mine');
  await area.press('Escape');
  await expect(popup(page)).toBeVisible();
  return note;
}

test('overwrite keeps my text', async ({ page }) => {
  const note = await conflict(page);
  expect(await bodyOf(page, note.id)).toBe('theirs'); // nothing written yet
  await page.waitForTimeout(KEY_DELAY);
  await page.keyboard.press('o');
  await expect(popup(page)).toBeHidden();
  await expect.poll(() => bodyOf(page, note.id)).toBe('mine');
});

test('save as new note keeps both and opens the new one', async ({ page }) => {
  const note = await conflict(page);
  await page.waitForTimeout(KEY_DELAY);
  await page.keyboard.press('s');
  await expect(page.getByTestId('note-title')).toHaveValue(
    /^conflict .* \(tdx edit \d{4}-\d\d-\d\d \d{4}\)$/,
  );
  expect(await bodyOf(page, note.id)).toBe('theirs');
  const copy = await page.getByTestId('note-title').inputValue();
  const all = await (await page.request.get('/api/notes')).json();
  const made = all.find((n: { title: string }) => n.title === copy);
  expect(made.id).not.toBe(note.id);
  expect(await bodyOf(page, made.id)).toBe('mine');
});

test('discard loads the version on disk', async ({ page }) => {
  const note = await conflict(page);
  await page.waitForTimeout(KEY_DELAY);
  await page.keyboard.press('d');
  await expect(toast(page, 'loaded the version on disk')).toBeVisible();
  await expect(page.locator('.note-editor')).toContainText('theirs');
  expect(await bodyOf(page, note.id)).toBe('theirs');
});

test('enter and early letters do nothing; esc keeps the edits and the next save asks again', async ({
  page,
}) => {
  const note = await conflict(page);
  await page.keyboard.press('d'); // too soon: still the editor's key as far as the user knows
  await page.keyboard.press('Enter');
  await page.waitForTimeout(KEY_DELAY);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('x');
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup(page)).toBeHidden();
  await expect(page.locator('.note-editor')).toContainText('mine');
  expect(await bodyOf(page, note.id)).toBe('theirs');
  await page.keyboard.press('Enter'); // the editor's save
  await expect(popup(page)).toBeVisible();
});

test('a change made while the popup is open is asked about too', async ({ page }) => {
  const note = await conflict(page);
  await editElsewhere(page, note.id, 'theirs again');
  await page.getByRole('button', { name: 'Overwrite' }).click();
  await expect(popup(page)).toBeVisible();
  expect(await bodyOf(page, note.id)).toBe('theirs again');
});

test('the side drawer asks, and save as new note swaps it to the new note', async ({ page }) => {
  const note = await makeNote(page, 'original');
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  await page.evaluate((i) => (window as any).store.openNoteDrawer(i), note.id);
  const title = page.locator('.detail .d-title');
  await expect(title).toHaveValue(note.title);
  await editElsewhere(page, note.id, 'theirs');
  await title.press('Enter');
  await expect(popup(page)).toBeVisible();
  await page.getByRole('button', { name: 'Save as new note' }).click();
  await expect(title).toHaveValue(/\(tdx edit /);
  await expect(page.locator('.notes').getByText(`${note.title} (tdx edit`)).toBeVisible(); // in the list
  expect(await bodyOf(page, note.id)).toBe('theirs');
});

test('a checkbox asks; two quick ones on an unchanged note do not', async ({ page }) => {
  // the block under the cursor shows as raw text, so the list can't be the first one
  const note = await makeNote(page, 'intro\n\n- [ ] one\n- [ ] two');
  await openEditor(page, note.id);
  const boxes = page.locator('.note-editor .md-check');
  await expect(boxes).toHaveCount(2);
  // both clicks land before the first save can answer
  await page.evaluate(() => {
    const hit = (i: number) =>
      (document.querySelectorAll('.note-editor .md-check')[i] as HTMLElement).click();
    hit(0);
    return Promise.resolve().then(() => hit(1));
  });
  await expect.poll(() => bodyOf(page, note.id)).toBe('intro\n\n- [x] one\n- [x] two');
  await expect(popup(page)).toBeHidden();

  await editElsewhere(page, note.id, 'intro\n\n- [ ] theirs\n- [ ] two');
  await boxes.first().click();
  await expect(popup(page)).toBeVisible();
  expect(await bodyOf(page, note.id)).toBe('intro\n\n- [ ] theirs\n- [ ] two');
});

test('a save does not undo a rename or review date made elsewhere', async ({ page }) => {
  const note = await makeNote(page, 'original');
  await openEditor(page, note.id);
  const title = `${note.title} renamed`;
  const moved = await page.request.put(`/api/notes/${note.id}`, {
    data: { title, reviewAt: '2030-01-02' },
  });
  expect(moved.ok()).toBeTruthy();
  await page.keyboard.press('i');
  const area = page.locator('.note-editor textarea');
  await area.fill('mine');
  await area.press('Escape');
  await expect.poll(() => bodyOf(page, note.id)).toBe('mine');
  await expect(popup(page)).toBeHidden();
  const now = await (await page.request.get(`/api/notes/${note.id}`)).json();
  expect([now.title, now.reviewAt]).toEqual([title, '2030-01-02']);
  await expect(page.getByTestId('note-title')).toHaveValue(title);
});

test('the shortcut letters are underlined with no gap after them', async ({ page }) => {
  await conflict(page);
  const labels = await popup(page)
    .locator('button u')
    .evaluateAll((us) =>
      us.map((u) => {
        const rest = document.createRange();
        rest.selectNodeContents(u.nextSibling as Node);
        return {
          letter: u.textContent,
          line: getComputedStyle(u).textDecorationLine,
          gap: rest.getBoundingClientRect().left - u.getBoundingClientRect().right,
        };
      }),
    );
  expect(labels.map((l) => l.letter)).toEqual(['D', 'S', 'O']);
  for (const l of labels) {
    expect(l.line).toBe('underline');
    expect(Math.abs(l.gap)).toBeLessThan(0.1);
  }
});

test('the popup says whether the other version can be recovered', async ({ page }) => {
  let historyEnabled = true;
  await page.route(/\/api\/notes\/[^/]+$/, async (route) => {
    const r = await route.fetch();
    if (r.status() !== 412) return route.fulfill({ response: r });
    return route.fulfill({ response: r, json: { ...(await r.json()), historyEnabled } });
  });
  await conflict(page);
  await expect(popup(page)).toContainText("stays in this note's history");
  await page.keyboard.press('Escape');
  historyEnabled = false;
  await page.keyboard.press('Enter');
  await expect(popup(page)).toContainText("can't be recovered");
});

test('opening tdx and coming back to it pick up outside changes quietly', async ({ page }) => {
  let copies: object[] = [];
  let skipped: object[] = [];
  let status = 200;
  await page.route('**/api/notes/sync?auto=true', async (route) => {
    const r = await route.fetch();
    if (status !== 200) return route.fulfill({ status, json: { error: 'the folder is missing' } });
    return route.fulfill({ response: r, json: { ...(await r.json()), copies, skipped } });
  });
  const focus = async () => {
    await page.waitForTimeout(1100); // focus events within a second count as one
    const done = page.waitForResponse('**/api/notes/sync?auto=true');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await done;
  };
  const atBoot = page.waitForResponse('**/api/notes/sync?auto=true');
  await page.goto('/#/notes');
  await atBoot;
  const note = await makeNote(page, 'x'); // made behind the page's back
  const listed = page.locator('.notes').getByText(note.title);
  await expect(listed).toBeHidden();
  await focus();
  await expect(listed).toBeVisible();
  await expect(page.getByTestId('toast')).toHaveCount(0);

  // a copy is announced once, even across a reload
  copies = [{ path: 'Dup copy.md', noteId: 'x', notePath: 'Dup.md' }];
  await focus();
  await expect(toast(page, '1 copy skipped: Dup copy.md')).toHaveCount(1);
  const again = page.waitForResponse('**/api/notes/sync?auto=true');
  await page.reload();
  await again;
  await page.waitForTimeout(300);
  await expect(toast(page, 'skipped')).toHaveCount(0);

  skipped = [{ path: 'Locked', error: 'permission denied' }];
  await focus();
  await expect(toast(page, "1 item couldn't be read: Locked")).toHaveCount(1);

  // so is a failure, until a scan has worked again
  status = 409;
  await focus();
  await expect(toast(page, 'automatic notes scan failed: the folder is missing')).toHaveCount(1);
  await focus();
  await expect(toast(page, 'scan failed')).toHaveCount(1);
});

test('an automatic scan leaves the open note and its unsaved edits alone', async ({ page }) => {
  const note = await makeNote(page, 'original');
  await openEditor(page, note.id);
  await page.keyboard.press('i');
  const area = page.locator('.note-editor textarea');
  await area.fill('half typed');
  await editElsewhere(page, note.id, 'theirs');
  await page.waitForTimeout(1100);
  const done = page.waitForResponse('**/api/notes/sync?auto=true');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await done;
  await page.waitForTimeout(300);
  await expect(area).toHaveValue('half typed');
  await expect(area).toBeFocused();
});

test('sync names the copies it skipped', async ({ page }) => {
  await page.route('**/api/notes/sync', async (route) => {
    const r = await route.fetch();
    const copies = [{ path: 'Meeting Notes copy.md', noteId: 'x', notePath: 'Meeting Notes.md' }];
    return route.fulfill({ response: r, json: { ...(await r.json()), copies } });
  });
  await page.goto('/#/notes');
  await page.getByText('sync', { exact: true }).click();
  await expect(toast(page, '1 copy skipped: Meeting Notes copy.md')).toBeVisible();
});

test('folders changed outside show in the sidebar without a reload', async ({ page }) => {
  const name = `Outside ${uniq()}`;
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  const made = await page.request.post('/api/folders', { data: { name } });
  const { id } = await made.json();
  const row = (text: string) => page.locator('.sidebar').getByText(text, { exact: true });
  const focus = async () => {
    await page.waitForTimeout(1100);
    const done = page.waitForResponse('**/api/notes/sync?auto=true');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await done;
  };
  await expect(row(name)).toBeHidden();
  await focus();
  await expect(row(name)).toBeVisible();

  // showing it must not count as an edit to send back
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/api/folders')) writes.push(r.url());
  });
  await page.request.put(`/api/folders/${id}`, { data: { name: `${name} new` } });
  await focus();
  await expect(row(`${name} new`)).toBeVisible();
  await page.waitForTimeout(600);
  expect(writes).toEqual([]);
});

// a folder made through the API and brought into the sidebar by a scan
async function outsideFolder(page: Page) {
  const name = `Folder ${uniq()}`;
  const { id } = await (await page.request.post('/api/folders', { data: { name } })).json();
  await page.goto('/#/notes');
  await expect(page.locator('.sidebar').getByText(name, { exact: true })).toBeVisible();
  const scan = async () => {
    await page.waitForTimeout(1100);
    const done = page.waitForResponse('**/api/notes/sync?auto=true');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await done;
  };
  const rename = (to: string) => page.request.put(`/api/folders/${id}`, { data: { name: to } });
  const onServer = async () =>
    (await (await page.request.get('/api/bootstrap')).json()).folders.find(
      (f: { id: string }) => f.id === id,
    );
  const edit = (patch: object) =>
    page.evaluate(
      ([i, p]) => {
        const { store } = window as any;
        Object.assign(store.folderById(i), p);
      },
      [id, patch] as const,
    );
  return { id, name, scan, rename, onServer, edit };
}

test('the folder popup saves after a scan replaced the folder, and keeps an outside rename', async ({
  page,
}) => {
  const f = await outsideFolder(page);
  await page.locator('.sidebar').getByText(f.name, { exact: true }).click({ button: 'right' });
  const modal = page.locator('.modal').filter({ hasText: 'icon' });
  await expect(modal).toBeVisible();
  await f.rename(`${f.name} new`);
  await f.scan();
  await expect(page.locator('.sidebar').getByText(`${f.name} new`, { exact: true })).toBeVisible();
  await modal.locator('.swatch').nth(3).click();
  const before = (await f.onServer()).color;
  await modal.getByText('save ↵').click();
  await expect.poll(async () => (await f.onServer()).color).not.toBe(before);
  expect((await f.onServer()).name).toBe(`${f.name} new`);
});

test('undo does not take back a folder rename made outside', async ({ page }) => {
  const f = await outsideFolder(page);
  await f.edit({ collapsed: true });
  await expect.poll(async () => (await f.onServer()).collapsed).toBe(true);
  await f.rename(`${f.name} new`);
  await f.scan();
  await expect(page.locator('.sidebar').getByText(`${f.name} new`, { exact: true })).toBeVisible();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(600);
  expect((await f.onServer()).name).toBe(`${f.name} new`);
});

test('a folder change that could not be sent survives a scan and is sent later', async ({
  page,
}) => {
  const f = await outsideFolder(page);
  await page.route('**/api/folders/*', (route) => route.abort());
  await f.edit({ name: `${f.name} mine` });
  await expect(toast(page, 'offline')).toBeVisible();
  await page.unroute('**/api/folders/*');
  await f.scan();
  await expect(page.locator('.sidebar').getByText(`${f.name} mine`, { exact: true })).toBeVisible();
  await f.edit({ collapsed: true }); // the next change sends both
  await expect.poll(async () => (await f.onServer()).name).toBe(`${f.name} mine`);
});
