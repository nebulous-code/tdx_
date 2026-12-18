// ignore-rules.spec.ts — the ignore rules section of the notes vault screen (docs/IGNORE_RULES.md):
// the preview's effect and its per-rule counts, the confirm before notes are hidden, the archive's
// count of hidden notes, and a refused save that says why.
import { type Page, expect, test } from '@playwright/test';

const uniq = () => `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const toast = (page: Page, text: string) => page.getByTestId('toast').filter({ hasText: text });

async function openVaultScreen(page: Page) {
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  await page.getByTitle('account (@)').click();
  await page.getByText('archived notes & ignore rules').click();
  await expect(page.locator('.acct-sep', { hasText: 'ignore rules' })).toBeVisible();
}

test.afterEach(async ({ page }) => {
  await page.request.put('/api/notes/vault/ignore-rules', { data: { globs: [] } });
});

test('preview, confirm, hide, and the count in the archive', async ({ page }) => {
  const dir = `Hide ${uniq()}`;
  const folder = await (await page.request.post('/api/folders', { data: { name: dir } })).json();
  const note = await (
    await page.request.post('/api/notes', { data: { title: 'inside', folderId: folder.id } })
  ).json();

  await openVaultScreen(page);
  // the server's size cap shows to an admin only
  const me = await (await page.request.get('/api/auth/me')).json();
  await expect(page.getByText('history size cap (KB)')).toHaveCount(me.is_admin ? 1 : 0);
  await page.locator('textarea').fill(`/${dir}/\n/No such folder/`);
  await page.getByRole('button', { name: 'preview' }).click();
  await expect(page.getByText('these rules will hide 1 note and 1 folder from tdx.')).toBeVisible();
  const rule = (p: string) => page.locator('.ignore-rule', { hasText: p });
  await expect(rule(`/${dir}/`)).toContainText('matches 1');
  await expect(rule('/No such folder/')).toContainText('matches nothing');

  await page.getByRole('button', { name: /save rules/ }).click();
  await expect(
    page.getByText(
      "These rules will hide 1 note and 1 folder from tdx. Your files aren't touched. Save?",
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: /Yes/ }).click();
  await expect(toast(page, 'ignore rules saved')).toBeVisible();
  await expect(page.getByText('1 note is hidden by the ignore rules below.')).toBeVisible();
  expect((await page.request.get(`/api/notes/${note.id}`)).status()).toBe(404);

  // removing the rule brings it back
  await page.locator('textarea').fill('');
  await page.getByRole('button', { name: /save rules/ }).click();
  await expect(page.getByText('is hidden by the ignore rules')).toHaveCount(0);
  expect((await page.request.get(`/api/notes/${note.id}`)).status()).toBe(200);
});

test('saying no to the confirm saves nothing', async ({ page }) => {
  const title = `keep ${uniq()}`;
  const note = await (await page.request.post('/api/notes', { data: { title } })).json();
  await openVaultScreen(page);
  await page.locator('textarea').fill(`/${title}.md`);
  await page.getByRole('button', { name: /save rules/ }).click();
  await page.getByRole('button', { name: /No/ }).click();
  expect((await page.request.get(`/api/notes/${note.id}`)).status()).toBe(200);
  const rules = await (await page.request.get('/api/notes/vault/ignore-rules')).json();
  expect(rules.globs).toEqual([]);
});

test('a note the rules would hide is refused, and the toast says why', async ({ page }) => {
  await page.request.put('/api/notes/vault/ignore-rules', { data: { globs: ['Secret*'] } });
  await page.goto('/#/notes');
  await expect(page.getByTestId('note-quickadd')).toBeVisible();
  const saved = await page.evaluate(() =>
    (window as any).store.saveNote({ title: 'Secret plan', body: '' }),
  );
  expect(saved).toBeNull();
  await expect(
    toast(page, 'Your ignore rules cover "Secret plan.md", so tdx would hide it.'),
  ).toBeVisible();
});
