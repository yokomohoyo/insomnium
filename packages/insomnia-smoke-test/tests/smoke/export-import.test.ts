import { type ElectronApplication, expect, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';

import { openRequest } from '../../playwright/requests';
import { test } from '../../playwright/test';

const exportProject = async (app: ElectronApplication, page: Page, filePath: string) => {
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
  }, filePath);
  await page.getByTestId('settings-button').click();
  await page.getByRole('tab', { name: 'Data' }).click();
  await page.getByRole('button', { name: 'Export Data' }).click();
  await page.getByRole('menuitem', { name: /project/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Yes' }).click();
};

test('a design document with no requests is exported, and a failed save is reported @ci', async ({ app, page }, testInfo) => {
  await page.getByTestId('project').click();
  await page.getByRole('button', { name: 'Create in project' }).click();
  await page.getByRole('menuitemradio', { name: 'Design document' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await page.click('text=start from an example');
  await expect(page.locator('.pane-one')).toContainText('openapi: 3.0.0');

  const file = testInfo.outputPath('project.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // (the editor saves the example a moment after showing it)
  await expect(async () => {
    await exportProject(app, page, file);
    await expect.poll(() => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').toContain('"_type":"api_spec"');
    expect(fs.readFileSync(file, 'utf8')).toContain('Swagger Petstore');
  }).toPass();

  await exportProject(app, page, testInfo.outputPath('no-such-folder', 'project.json'));
  await expect(page.getByRole('dialog').filter({ hasText: 'could not be saved' })).toBeVisible();
});

test('each of two imported collections uses its own environment @ci', async ({ app, page }) => {
  const resources = ['alpha', 'beta'].flatMap(name => [
    { _id: `wrk_${name}`, _type: 'workspace', parentId: null, name: `Coll ${name}`, scope: 'collection' },
    { _id: `env_${name}`, _type: 'environment', parentId: `wrk_${name}`, name: 'Base', data: {} },
    { _id: `env_sub_${name}`, _type: 'environment', parentId: `env_${name}`, name: `Prod ${name}`, data: { who: name } },
    { _id: `req_${name}`, _type: 'request', parentId: `wrk_${name}`, name: `ask ${name}`, method: 'GET', url: 'http://127.0.0.1:4010/pets/{{ _.who }}' },
  ]);
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), JSON.stringify({ _type: 'export', __export_format: 4, resources }));
  await page.getByTestId('project').click();
  await page.getByRole('button', { name: 'Create in project' }).click();
  await page.getByRole('menuitemradio', { name: 'Import' }).click();
  await page.getByText('Clipboard').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();

  await page.getByText('Coll beta').first().click();
  await openRequest(page, 'ask beta');
  await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('response-pane')).toContainText('beta');
});
