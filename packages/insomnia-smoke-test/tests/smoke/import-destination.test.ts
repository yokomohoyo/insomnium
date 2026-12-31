import { type ElectronApplication, expect, type Page } from '@playwright/test';

import { importIntoProject } from '../../playwright/import';
import { test } from '../../playwright/test';

const collection = (name: string, request: string) => JSON.stringify({
  _type: 'export',
  __export_format: 4,
  resources: [
    { _id: 'wrk_1', _type: 'workspace', parentId: null, name, scope: 'collection' },
    { _id: 'req_1', _type: 'request', parentId: 'wrk_1', name: request, method: 'GET', url: 'http://127.0.0.1:4010/pets/1' },
  ],
});

const spec = `openapi: 3.0.0
info:
  title: Orders
  version: 1.0.0
servers:
  - url: http://127.0.0.1:4010
paths:
  /orders:
    get:
      operationId: listOrders
      summary: List orders
      responses:
        '200':
          description: The orders
`;

const scan = async (app: ElectronApplication, page: Page, text: string) => {
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), text);
  await page.getByText('Clipboard').click();
  await page.getByRole('button', { name: 'Scan' }).click();
};
const openName = (page: Page) => page.getByTestId('workspace-dropdown');
const requests = (page: Page) => page.getByLabel('Request Collection');

test('Preferences imports to a new collection, and opens it @ci', async ({ app, page }) => {
  await expect(openName(page)).toContainText('My Collection');
  await page.getByTestId('settings-button').click();
  await page.getByRole('tab', { name: 'Data' }).click();
  await page.getByRole('button', { name: /Import to the/ }).click();
  await scan(app, page, collection('Bakery', 'list cakes'));

  const dialog = page.getByRole('dialog', { name: /Import to "Insomnium" Project/ });
  await expect(dialog.getByRole('group', { name: 'Import into' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'New Collection' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Import' }).click();

  await expect(openName(page)).toContainText('Bakery');
  await expect(requests(page).getByRole('row', { name: 'list cakes' })).toBeVisible();
  // and Preferences is out of its way
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // the collection that was open is as it was
  await page.getByTestId('project').click();
  await expect(page.getByLabel('Workspaces').getByRole('gridcell')).toHaveCount(2);
  await page.getByLabel('Workspaces').getByRole('row', { name: 'My Collection' }).click();
  await expect(openName(page)).toContainText('My Collection');
  await expect(requests(page).getByRole('row', { name: 'list cakes' })).toHaveCount(0);
});

test("a collection's menu imports into it, or into a new one when that's chosen @ci", async ({ app, page }) => {
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await scan(app, page, collection('Bakery', 'list cakes'));
  await expect(page.getByRole('radio', { name: 'Add to "My Collection"' })).toBeChecked();
  await page.getByRole('dialog', { name: 'Import to "My Collection" Workspace' }).getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(requests(page).getByRole('row', { name: 'list cakes' })).toBeVisible();
  await expect(openName(page)).toContainText('My Collection');
  const cards = page.getByLabel('Workspaces').getByRole('gridcell');
  await page.getByTestId('project').click();
  await expect(cards).toHaveCount(1);

  // from its card, by the keyboard: the header follows the choice
  await page.getByLabel('My Collection').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await scan(app, page, collection('Florist', 'list roses'));
  await page.getByRole('radio', { name: 'Add to "My Collection"' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'New Collection' })).toBeChecked();
  await page.getByRole('dialog', { name: /Import to "Insomnium" Project/ }).getByRole('button', { name: 'Import' }).click();
  await expect(openName(page)).toContainText('Florist');
  await expect(requests(page).getByRole('row', { name: 'list cakes' })).toHaveCount(0);
  await page.getByTestId('project').click();
  await expect(cards).toHaveCount(2);

  // added to from its card, it opens
  await page.getByLabel('My Collection').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await scan(app, page, collection('Grocer', 'list apples'));
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await expect(openName(page)).toContainText('My Collection');
  await expect(requests(page).getByRole('row', { name: 'list apples' })).toBeVisible();
});

test("a file's scripts that won't run are listed as not imported @ci", async ({ app, page }) => {
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await scan(app, page, JSON.stringify({
    name: 'Bruno shop',
    version: '1',
    items: [{
      type: 'http-request',
      name: 'sign in',
      seq: 1,
      request: { url: 'http://127.0.0.1:4010/', method: 'GET', headers: [], params: [], body: { mode: 'none' }, auth: { mode: 'none' }, script: { req: "bru.setVar('a', 1);" } },
    }],
    environments: [],
  }));
  const dialog = page.getByRole('dialog');
  const left = dialog.getByRole('region', { name: /^Not imported/ });
  await expect(left).toContainText('sign in');
  await expect(left).toContainText('Everything else in the file is imported.');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(requests(page).getByRole('row', { name: 'sign in' })).toBeVisible();
});

test('an OpenAPI file imported as new is a design document with its requests @ci', async ({ app, page }) => {
  await importIntoProject(app, page, spec, 'Orders 1.0.0');
  await expect(page.locator('.pane-one')).toContainText('operationId: listOrders');
  await page.getByRole('link', { name: 'requests', exact: true }).click();
  await expect(requests(page).getByRole('row', { name: 'List orders' })).toHaveCount(1);
});

test('a file with several collections makes each a new one @ci', async ({ app, page }) => {
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await scan(app, page, JSON.stringify({
    _type: 'export',
    __export_format: 4,
    resources: ['alpha', 'beta'].map(name => ({ _id: `wrk_${name}`, _type: 'workspace', parentId: null, name: `Coll ${name}`, scope: 'collection' })),
  }));
  const dialog = page.getByRole('dialog', { name: /Import to "Insomnium" Project/ });
  await expect(dialog).toContainText('The file has 2 workspaces');
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Import' }).click();
  // the project's dashboard has both
  await expect(page.getByLabel('Workspaces').getByRole('gridcell')).toHaveCount(3);
});
