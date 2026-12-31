import { expect } from '@playwright/test';

import { importIntoCollection } from '../../playwright/import';
import { test } from '../../playwright/test';

const choices = ['Import', 'Open an Example', 'Documentation'];

test('a first run offers ways to start, until there is a request with a URL @ci', async ({ app, page }) => {
  const responsePane = page.getByTestId('response-pane');
  const start = responsePane.getByRole('group', { name: 'Get started' });
  for (const name of choices) {
    await expect(start.getByRole('button', { name })).toBeVisible();
  }
  // with the shortcuts still there
  await expect(responsePane).toContainText('Show Keyboard Shortcuts');

  await start.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('dialog')).toContainText('Import to "My Collection" Workspace');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByTestId('request-pane').locator('.CodeMirror').first().click();
  await page.keyboard.type('http://127.0.0.1:4010/pets/1');
  await expect(start).toHaveCount(0);
  await expect(responsePane).toContainText('Show Keyboard Shortcuts');

  // nor for a blank one beside it
  await importIntoCollection(app, page, "curl 'http://127.0.0.1:4010/pets/2'");
  await expect(page.getByRole('group', { name: 'Get started' })).toHaveCount(0);
});

test('an empty collection and an empty project offer them too @ci', async ({ page }) => {
  await page.getByTestId('project').click();
  await page.getByRole('button', { name: 'Create new Project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.app')).toContainText('This is an empty project');
  for (const name of choices) {
    await expect(page.getByLabel('Workspaces').getByRole('button', { name })).toBeVisible();
  }

  await page.getByRole('button', { name: 'New Collection' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  const start = page.getByTestId('response-pane').getByRole('group', { name: 'Get started' });
  for (const name of choices) {
    await expect(start.getByRole('button', { name })).toBeVisible();
  }
});

test('the example answers from its own mock server, and there is only one @ci', async ({ page }) => {
  await page.getByRole('button', { name: 'Open an Example' }).click();
  const requestPane = page.getByTestId('request-pane');
  const responsePane = page.getByTestId('response-pane');
  await expect(page.getByRole('button', { name: 'Example: Pet Shop' })).toBeVisible();
  await requestPane.getByRole('button', { name: 'Send' }).click();
  await expect(responsePane).toContainText('200 OK');
  await expect(responsePane).toContainText('Rex');

  // all of it passes
  await page.getByRole('button', { name: 'Example: Pet Shop' }).click();
  await page.getByRole('menuitem', { name: 'Run Collection' }).click();
  const runner = page.getByRole('dialog');
  await runner.getByRole('button', { name: 'Run 6 requests' }).click();
  await expect(runner.getByTestId('run-summary')).toHaveText(/^6 of 6 requests passed/);
  await page.keyboard.press('Escape');

  // stopped, as after a restart: it says so, and starts it
  await page.getByRole('button', { name: 'Example: Pet Shop' }).click();
  await page.getByRole('menuitem', { name: 'Mock Server' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  const notice = page.getByRole('status').filter({ hasText: "mock server on this computer, which isn't running" });
  await expect(notice).toBeVisible();
  await requestPane.getByRole('button', { name: 'Send' }).click();
  await expect(responsePane).toContainText('Error');
  await notice.getByRole('button', { name: 'Start Mock Server' }).click();
  await expect(notice).toHaveCount(0);
  await requestPane.getByRole('button', { name: 'Send' }).click();
  await expect(responsePane).toContainText('200 OK');

  // from another project, it's the same one
  await page.getByTestId('project').click();
  await page.getByRole('button', { name: 'Create new Project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Open an Example' }).click();
  await expect(page.getByRole('button', { name: 'Example: Pet Shop' })).toBeVisible();
  await page.getByTestId('project').click();
  await expect(page.getByLabel('Workspaces').getByRole('row')).toHaveCount(2);
  await expect(page.getByLabel('Workspaces').getByRole('row', { name: 'Example: Pet Shop' })).toHaveCount(1);
});
