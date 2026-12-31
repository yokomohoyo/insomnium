import { expect } from '@playwright/test';

import { importIntoCollection } from '../../playwright/import';
import { test } from '../../playwright/test';

const collection = `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Shop, scope: collection }
  - { _id: fld_1, _type: request_group, parentId: wrk_1, name: Orders }
`;

// slowed down, so each dialog is open again before what was typed is saved
let setSlowdown: (rate: number) => Promise<unknown>;
test.beforeEach(async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  setSlowdown = rate => session.send('Emulation.setCPUThrottlingRate', { rate });
});
test.afterEach(() => setSlowdown(1));

test('what was typed in an environment is kept when Escape closes it @ci', async ({ app, page }) => {
  await importIntoCollection(app, page, collection);
  await setSlowdown(6);
  const dialog = page.getByRole('dialog');
  const editor = dialog.locator('.CodeMirror');
  const type = async (json: string) => {
    await editor.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(json);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  };
  const dialogs = {
    collection: () => page.getByLabel('Manage Environments').click(),
    global: () => page.getByRole('button', { name: 'Global Environments' }).click(),
    folder: async () => {
      await page.getByLabel('Request Collection').getByRole('row', { name: 'Orders' }).getByLabel('Request Group Actions').click();
      await page.getByRole('menuitemradio', { name: 'Environment' }).click();
    },
  };
  for (const [name, open] of Object.entries(dialogs)) {
    await open();
    await type(`{ "typed": "${name}" }`);
    await open();
    await expect(editor).toContainText(`"typed": "${name}"`);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }

  // and in the table
  await dialogs.collection();
  await dialog.getByRole('button', { name: 'Table' }).click();
  await dialog.getByLabel('Variable value').first().fill('from the table');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await dialogs.collection();
  await expect(dialog.getByLabel('Variable value').first()).toHaveValue('from the table');
});
