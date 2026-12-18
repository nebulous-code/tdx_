// same-type-links.spec.ts — linking a task to a task, an event to an event and a note to a note
// from the "+ link" box, and the warning before a link drops a drawer's unsaved edits.
import { type Page, expect, test } from '@playwright/test';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e4)}`;
async function make(page: Page, type: string, title: string) {
  const data = type === 'event' ? { title, startAt: '2026-01-05' } : { title };
  return (await page.request.post(`/api/${type}s`, { data })).json() as Promise<{
    id: string;
    readableId: string;
  }>;
}
async function openById(page: Page, rid: string, title: string) {
  await page.goto('/#/tasks');
  await expect(page.getByTestId('task-quickadd')).toBeVisible();
  await page.keyboard.press('/');
  await page.locator('.searchbar').fill(rid);
  await page.locator('.mixed-row').filter({ hasText: title }).first().click();
  await expect(page.locator('.detail .d-title')).toHaveValue(title);
}

for (const type of ['task', 'event', 'note']) {
  test(`link a ${type} to a ${type}`, async ({ page }) => {
    const u = uniq();
    const a = await make(page, type, `Aaa ${u}`);
    await make(page, type, `Bbb ${u}`);
    await openById(page, a.readableId, `Aaa ${u}`);

    const drawer = page.locator('.detail');
    const add = drawer.locator('.link-add input');
    await add.fill(u);
    // the other one is offered, the open one isn't
    await expect(drawer.locator('.ev-link-opt')).toHaveText([new RegExp(`Bbb ${u}`)]);
    await add.press('Enter');
    const chip = (name: string) => drawer.locator('.link-chip', { hasText: `${name} ${u}` });
    await expect(chip('Bbb')).toBeVisible();

    // follow it: the other side shows the same link, and can remove it
    await chip('Bbb').click();
    await expect(drawer.locator('.d-title')).toHaveValue(`Bbb ${u}`);
    await expect(chip('Aaa')).toBeVisible();
    await chip('Aaa').locator('.lc-x').click();
    await expect(chip('Aaa')).toHaveCount(0);
  });
}

for (const type of ['event', 'note']) {
  test(`following a link from an edited ${type} asks first`, async ({ page }) => {
    const u = uniq();
    const a = await make(page, type, `Aaa ${u}`);
    const b = await make(page, type, `Bbb ${u}`);
    await page.request.post('/api/links', {
      data: { aType: type, aId: a.id, bType: type, bId: b.id },
    });
    await openById(page, a.readableId, `Aaa ${u}`);
    const title = page.locator('.detail .d-title');
    const chip = page.locator('.link-chip', { hasText: `Bbb ${u}` });
    await title.fill(`Edited ${u}`);
    await chip.click();
    await expect(page.getByText('Discard unsaved changes?')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Discard unsaved changes?')).toHaveCount(0);
    await expect(title).toHaveValue(`Edited ${u}`);
    await chip.click();
    await expect(page.getByText('Discard unsaved changes?')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(title).toHaveValue(`Bbb ${u}`);
    await expect(page.getByText('Discard unsaved changes?')).toHaveCount(0);
  });
}

test('many matching tasks leave room for an event and a note', async ({ page }) => {
  const u = uniq();
  const a = await make(page, 'task', `Start ${u}`);
  for (let i = 0; i < 9; i++) await make(page, 'task', `Crowd ${u} ${i}`);
  await make(page, 'event', `Event ${u}`);
  await make(page, 'note', `Note ${u}`);
  await openById(page, a.readableId, `Start ${u}`);
  await page.locator('.detail .link-add input').fill(u);
  const opts = page.locator('.detail .ev-link-opt');
  await expect(opts).toHaveCount(8);
  await expect(opts.filter({ hasText: `Event ${u}` })).toHaveCount(1);
  await expect(opts.filter({ hasText: `Note ${u}` })).toHaveCount(1);
});
