import { expect, test } from '@playwright/test';

test('season overview opens only with the code, and remembers it', async ({ page }) => {
  await page.goto('/season');
  await expect(page.getByText('Sesongoversikten er låst')).toBeVisible();
  await page.getByLabel('Kode').fill('feil');
  await page.getByRole('button', { name: 'Vis sesongen' }).click();
  await expect(page.getByRole('alert')).toContainText('Feil kode');
  await page.screenshot({ path: test.info().outputPath('locked.png') });
  await page.getByLabel('Kode').fill('e2e-kode');
  await page.getByRole('button', { name: 'Vis sesongen' }).click();
  await expect(page.getByLabel('Kode')).toBeHidden();
  await expect(page.getByRole('alert')).toBeHidden();
  await page.reload();
  await expect(page.getByText('Den første turneringen vises her')).toBeVisible();
});

test('season API refuses callers without the code and stops guessing', async ({ request }) => {
  // A fresh address per run, so a retry does not start out blocked.
  const ip = `203.0.113.${1 + Math.floor(Math.random() * 254)}`;
  const get = (code?: string) => request.get('/api/season-results', { headers: { 'x-forwarded-for': ip, ...(code ? { 'x-create-code': code } : {}) } });
  for (let i = 0; i < 12; i++) expect((await get()).status()).toBe(403);
  for (let i = 0; i < 12; i++) expect((await get('e2e-kode')).status()).toBe(200);
  for (let i = 0; i < 10; i++) expect((await get(`feil${i}`)).status()).toBe(403);
  expect((await get('feil')).status()).toBe(429);
  expect((await get('e2e-kode')).status()).toBe(429);
});
