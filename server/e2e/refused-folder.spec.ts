// refused-folder.spec.ts — a folder rename the server turns down: the reason shows, the folder goes
// back to its real name, and the refused change isn't sent again with the next one. An ignore rule
// is the refusal used here; a mount gives the same answer (docs/MOVE_BETWEEN_MOUNTS.md).
import { expect, test } from '@playwright/test';

test.afterEach(async ({ page }) => {
  await page.request.put('/api/notes/vault/ignore-rules', { data: { globs: [] } });
});

test('a refused rename says why and is put back', async ({ page }) => {
  const uniq = `${Date.now()}`;
  const name = `Stay ${uniq}`;
  const hidden = `Hidden ${uniq}`;
  const folder = await (await page.request.post('/api/folders', { data: { name } })).json();
  await page.request.put('/api/notes/vault/ignore-rules', { data: { globs: [`/${hidden}/`] } });
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith(`/api/folders/${folder.id}`))
      sent.push(r.postData() ?? '');
  });

  const edit = async (from: string, to: string) => {
    await page.getByText(from, { exact: true }).first().click({ button: 'right' });
    await expect(page.getByText('edit folder')).toBeVisible();
    await page.locator('.modal input').first().fill(to);
    await page.getByRole('button', { name: /save/ }).click();
  };
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  await edit(name, hidden);
  await expect(
    page.getByTestId('toast').filter({ hasText: 'Your ignore rules cover' }),
  ).toBeVisible();
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);

  // the next change is sent on its own
  const renamed = `Moved ${uniq}`;
  await edit(name, renamed);
  await expect
    .poll(async () => (await (await page.request.get(`/api/folders/${folder.id}`)).json()).name)
    .toBe(renamed);
  expect(sent.length).toBe(2);
  expect(sent[1]).not.toContain(hidden);
});
