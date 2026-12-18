// search-by-id.spec.ts — a task, event or note found by its id (`t_0042`) in each place that looks
// things up: the `/` find, the notes list's find, the "+ link" box and the `[[` menu.
import { type Page, expect, test } from '@playwright/test';

async function setUp(page: Page) {
  const u = `${Date.now()}${Math.floor(Math.random() * 1e3)}`;
  const make = async (url: string, data: object) =>
    (await page.request.post(url, { data })).json() as Promise<{ id: string; readableId: string }>;
  const task = await make('/api/tasks', { title: `Task ${u}` });
  const event = await make('/api/events', { title: `Event ${u}`, startAt: '2026-01-05' });
  const note = await make('/api/notes', { title: `Note ${u}`, body: 'nothing about its name' });
  const mention = await make('/api/notes', { title: `Other ${u}`, body: `see ${task.readableId}` });
  return { u, task, event, note, mention };
}

test('/ finds a task, an event and a note by id, and by name', async ({ page }) => {
  const s = await setUp(page);
  await page.goto('/#/tasks');
  await expect(page.getByTestId('task-quickadd')).toBeVisible();
  await page.keyboard.press('/');
  const box = page.locator('.searchbar');
  const rows = page.locator('.mixed-row');
  await box.fill(s.task.readableId);
  await expect(rows).toHaveText([new RegExp(`Task ${s.u}`), new RegExp(`Other ${s.u}`)]);
  await box.fill(s.event.readableId.toUpperCase().replace(/_0+/, '_'));
  await expect(rows.first()).toContainText(`Event ${s.u}`);
  await box.fill(s.note.readableId);
  await expect(rows.first()).toContainText(`Note ${s.u}`);
  await box.fill(`note ${s.u}`);
  await expect(rows).toHaveText([new RegExp(`Note ${s.u}`)]);
});

test('the notes find, the + link box and the [[ menu take an id', async ({ page }) => {
  const s = await setUp(page);
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  await page.locator('.notes-search').fill(s.note.readableId);
  await expect(page.locator('.notes-row')).toHaveCount(1);
  await page.locator('.notes-row').getByText(`Note ${s.u}`).click();
  await expect(page.getByTestId('note-editor')).toBeVisible();

  const link = page.locator('.link-add input');
  await link.fill(s.event.readableId);
  await expect(page.locator('.ev-link-opt').first()).toContainText(`Event ${s.u}`);
  await link.fill(s.task.readableId);
  await expect(page.locator('.ev-link-opt').first()).toContainText(`Task ${s.u}`);
  await link.press('Enter');
  await expect(page.locator('.link-chip', { hasText: `Task ${s.u}` })).toBeVisible();

  await page.getByRole('button', { name: /^edit/ }).click();
  const body = page.locator('.note-editor textarea');
  await body.press('End');
  await body.pressSequentially(` [[${s.task.readableId}`);
  await expect(page.locator('.link-opt').first()).toContainText(`Task ${s.u}`);
  await body.press('Enter');
  await expect(body).toHaveValue(new RegExp(`\\[\\[${s.task.readableId}\\]\\]`));
});
