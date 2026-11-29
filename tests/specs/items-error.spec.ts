import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '../helpers/seeded-test';
import { ItemsPage } from '../pages/items-page';

const actionViewports = [
  { name: 'desktop-1280', size: { width: 1280, height: 800 } },
  { name: 'phone-390', size: { width: 390, height: 844 } },
];

test('shows the HTTP status code when the items API fails', async ({ page }) => {
  const items = new ItemsPage(page);

  await page.route('**/api/items', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated storage failure' }),
      });
    } else {
      await route.continue();
    }
  });

  await items.goto();

  await expect(items.error).toBeVisible();
  await expect(items.error).toContainText('500');
});

for (const viewport of actionViewports) {
  test.describe(`write failure at ${viewport.name}`, () => {
    test.use({ viewport: viewport.size });

    test('a rejected create shows sign-in guidance and keeps the list visible', async ({ page }, testInfo) => {
      const problems: string[] = [];
      let expected401ConsoleMessages = 0;
      page.on('console', (message) => {
        if (message.type() !== 'error') {
          return;
        }
        if (/^Failed to load resource: the server responded with a status of 401/.test(message.text())) {
          expected401ConsoleMessages++;
        } else {
          problems.push(message.text());
        }
      });
      page.on('pageerror', (error) => problems.push(error.message));
      await page.route('**/api/items', (route) => route.request().method() === 'GET'
        ? route.fulfill({ status: 200, json: [{ id: 'existing', name: 'Existing item' }] })
        : route.fulfill({ status: 401, json: { error: 'Sign in required.' } }));

      const items = new ItemsPage(page);
      await items.goto();
      await items.addItem('Rejected item');

      const actionError = page.getByTestId('items-action-error');
      await expect(actionError).toHaveText('Sign in to make changes.');
      await expect(actionError.getByRole('link')).toHaveCount(0);
      await expect(items.rowByName('Existing item')).toBeVisible();
      await expect(items.error).toHaveCount(0);
      await expect(page.locator('#blazor-error-ui')).toBeHidden();
      await expect.poll(() => expected401ConsoleMessages).toBe(1);
      expect(problems).toEqual([]);

      const screenshot = await page.screenshot({ fullPage: true });
      await testInfo.attach(`write-error-${viewport.name}`, { body: screenshot, contentType: 'image/png' });
      const proofDirectory = process.env.RWA_PROOF_DIR;
      if (proofDirectory) {
        mkdirSync(proofDirectory, { recursive: true });
        await page.screenshot({ path: resolve(proofDirectory, `blazor-swa-starter-write-error-${viewport.name}.png`), fullPage: true });
      }
    });
  });
}

for (const invalid of [
  { name: 'a null collection', json: null, error: 'null item list' },
  { name: 'a null item', json: [null], error: 'null item' },
  { name: 'an item with a null id', json: [{ id: null, name: 'Widget' }], error: 'null id or name' },
  { name: 'an item with a null name', json: [{ id: 'item-id', name: null }], error: 'null id or name' },
]) {
  test(`a successful response containing ${invalid.name} shows an inline error`, async ({ page }) => {
    await page.route('**/api/items', (route) => route.fulfill({ json: invalid.json }));
    const items = new ItemsPage(page);

    await items.goto();

    await expect(items.error).toContainText(invalid.error);
    await expect(page.getByTestId('item-row')).toHaveCount(0);
    await expect(page.locator('#blazor-error-ui')).toBeHidden();
  });
}
