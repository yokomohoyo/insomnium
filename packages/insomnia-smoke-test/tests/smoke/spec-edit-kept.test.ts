import { expect } from '@playwright/test';

import { test } from '../../playwright/test';

test('an edit to a spec is there on coming straight back to it, and typing more keeps it @ci', async ({ page }) => {
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Convert to Design Document' }).click();
  await expect(page.getByText('A spec navigator will render here')).toBeVisible();
  const editor = page.locator('.pane-one .CodeMirror').first();
  const spec = page.getByRole('link', { name: 'spec', exact: true });
  const flows = page.getByRole('link', { name: 'flows', exact: true });
  await editor.locator('textarea').first().focus();
  await page.keyboard.insertText('# first');
  // (longer than it takes to be saved)
  await page.waitForTimeout(1500);

  await page.keyboard.insertText(' second');
  await flows.click();
  await expect(page.getByRole('button', { name: 'New Flow' }).first()).toBeVisible();
  await spec.click();
  await expect(editor).toContainText('# first second');

  await editor.locator('textarea').first().focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.insertText(' third');
  await page.waitForTimeout(1500);
  await flows.click();
  await spec.click();
  await expect(editor).toContainText('# first second third');
});
