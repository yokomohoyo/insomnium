import { expect, type Page } from '@playwright/test';

import { test } from '../../playwright/test';

const collection = `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Actions, scope: collection }
  - { _id: req_1, _type: request, parentId: wrk_1, name: get pet, method: GET, url: 'http://127.0.0.1:4010/pets/1' }
  - { _id: req_2, _type: request, parentId: wrk_1, name: import orders, method: POST, url: 'http://127.0.0.1:4010/orders' }
`;

const openSwitcher = async (page: Page, text: string) => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P');
  await page.getByLabel('Filter requests and actions').fill(text);
};

test('the quick switcher finds actions on every page @ci', async ({ app, page }) => {
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), collection);
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await page.getByText('Clipboard').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  const getPet = page.getByLabel('Request Collection').getByRole('row', { name: 'get pet' });
  await getPet.click();
  await expect(page.getByTestId('request-pane')).toContainText('/pets/1');

  const dialog = page.getByRole('dialog');
  const options = dialog.getByRole('option');
  const opensMockServer = async () => {
    await openSwitcher(page, 'mock');
    await expect(options.first()).toHaveText('Mock Server');
    await page.keyboard.press('Enter');
    // only open, not started
    await expect(dialog.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(dialog).toHaveCount(1);
    // it has the focus, and keeps it
    await page.waitForTimeout(200);
    expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    // Ctrl+P is for the page, not for a dialog that's open
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P');
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  };

  // the focus goes back to where it was before the switcher
  const search = page.getByRole('button', { name: 'Search requests and actions' });
  await search.focus();
  await opensMockServer();
  await expect(search).toBeFocused();

  // a page, and from it a dialog and a request, by a name that's an action's too
  await openSwitcher(page, 'flows');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'New Flow' }).first()).toBeVisible();
  await opensMockServer();
  await openSwitcher(page, 'import');
  await expect(options.first()).toContainText('import orders');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('request-pane')).toContainText('/orders');

  // actions only
  await openSwitcher(page, '>');
  await expect(options.filter({ hasText: 'Generate Code' })).toBeVisible();
  await expect(options.filter({ hasText: 'get pet' })).toHaveCount(0);
  await page.getByLabel('Filter requests and actions').fill('> load test');
  await expect(options).toHaveText(['Run Collection']);
  await page.keyboard.press('Escape');

  // a prompt
  await openSwitcher(page, 'rename coll');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await expect(dialog.getByRole('textbox')).toHaveValue('My Collection');
  await page.keyboard.press('Escape');

  // the recent requests have none
  await page.keyboard.press('Control+Tab');
  await expect(options.filter({ hasText: 'get pet' })).toBeVisible();
  await expect(options.filter({ hasText: 'Mock Server' })).toHaveCount(0);
});

const press = (page: Page, key: string) => page.keyboard.press(process.platform === 'darwin' ? key.replace('Control', 'Meta') : key);

test('the quick switcher and its keys keep to the page they are for @ci', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  const recent = page.getByRole('dialog', { name: 'Recent Requests' });
  const switcher = page.getByRole('dialog', { name: 'Go to a Request or Action' });
  const selected = page.getByRole('option', { selected: true });
  await expect(page.getByTestId('request-pane')).toBeVisible();

  // Ctrl+Tab moves down the switcher that's open, and doesn't make it the recent one
  await press(page, 'Control+P');
  await page.getByLabel('Filter requests and actions').fill('>');
  await expect(selected).toContainText('New HTTP Request');
  await page.keyboard.press('Control+Tab');
  await expect(selected).toContainText('New Folder');
  await expect(switcher).toBeVisible();
  await page.keyboard.press('Escape');

  // nor does it open over another dialog
  await press(page, 'Control+E');
  await expect(dialog).toHaveCount(1);
  await page.keyboard.press('Control+Tab');
  await page.waitForTimeout(200);
  await expect(recent).toHaveCount(0);
  await page.keyboard.press('Escape');

  // the collection's settings, from any of its pages and not over a dialog
  await page.getByRole('link', { name: 'flows', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New Flow' }).first()).toBeVisible();
  await press(page, 'Control+Shift+Comma');
  await expect(page.getByRole('dialog', { name: 'Collection Settings' })).toBeVisible();
  await press(page, 'Control+Shift+Comma');
  await expect(dialog).toHaveCount(1);
  await page.keyboard.press('Escape');
  await press(page, 'Control+P');
  await page.getByLabel('Filter requests and actions').fill('collection settings');
  await expect(selected.locator('kbd')).toBeVisible();

  // gone with its collection (as when another window deletes it), it isn't open in the next one
  await page.getByTestId('project').dispatchEvent('click');
  await expect(switcher).toHaveCount(0);
  await page.getByText('My Collection').first().click();
  await expect(page.getByTestId('workspace-dropdown')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);
});
