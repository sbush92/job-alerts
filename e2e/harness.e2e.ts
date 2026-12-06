import { expect, test } from '@playwright/test';

// Proves the e2e tier works (browser installed, config valid) without a web app or
// network: test-pyramid AC-7. Real flows arrive with auth-magic-link.
test('test-pyramid AC-7: the browser renders a page and finds elements by role', async ({
  page,
}) => {
  await page.route('**', (route) => route.abort()); // no network in this test
  await page.setContent(`
    <main>
      <h1>Add a watch</h1>
      <label>Career page URL <input name="url" type="url" /></label>
      <button type="submit">Save</button>
    </main>
  `);

  await expect(page.getByRole('heading', { name: 'Add a watch' })).toBeVisible();
  await page.getByLabel('Career page URL').fill('https://careers.example.com/jobs');
  await expect(page.getByLabel('Career page URL')).toHaveValue('https://careers.example.com/jobs');
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();
});
