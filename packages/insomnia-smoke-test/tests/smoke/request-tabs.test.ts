import { expect } from '@playwright/test';

import { importIntoCollection } from '../../playwright/import';
import { test } from '../../playwright/test';

const collection = JSON.stringify({
  info: { name: 'Tabs', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  item: [
    { name: 'list pets', request: { method: 'GET', url: 'http://127.0.0.1:4010/pets' } },
    { name: 'add owner', request: { method: 'POST', url: 'http://127.0.0.1:4010/owners' } },
  ],
});

test('requests open as tabs, to switch between and close @ci', async ({ app, page }) => {
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), collection);
  await page.getByRole('button', { name: 'My Collection' }).click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await page.getByText('Clipboard').click();
  await page.getByRole('button', { name: 'Scan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();

  const sidebar = page.getByLabel('Request Collection');
  await sidebar.getByRole('row', { name: 'list pets' }).click();
  await sidebar.getByRole('row', { name: 'add owner' }).click();

  const tabs = page.getByLabel('Open requests').getByTestId('request-tab');
  const pets = tabs.filter({ hasText: 'list pets' });
  const owner = tabs.filter({ hasText: 'add owner' });
  await expect(pets).toHaveCount(1);
  await expect(owner).toHaveAttribute('aria-current', 'page');

  // back to the first, from its tab
  await pets.getByRole('link').click();
  await expect(pets).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('request-pane')).toContainText('http://127.0.0.1:4010/pets');

  // closing another tab keeps this request; closing this one shows its neighbour
  await page.getByRole('button', { name: 'Close add owner' }).click();
  await expect(owner).toHaveCount(0);
  await expect(pets).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Close list pets' }).click();
  await expect(pets).toHaveCount(0);

  // opening it again brings its tab back
  await sidebar.getByRole('row', { name: 'list pets' }).click();
  await expect(pets).toHaveAttribute('aria-current', 'page');
});

const names = ['pets one', 'pets two', 'pets three', 'pets four'];
const several = JSON.stringify({
  info: { name: 'Tab menu', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  item: names.map(name => ({ name, request: { method: 'GET', url: 'http://127.0.0.1:4010/pets' } })),
});

test("a tab's menu closes the ones to its left or right, the others, or all of them @ci", async ({ app, page }) => {
  await importIntoCollection(app, page, several);

  const sidebar = page.getByLabel('Request Collection');
  const tabs = page.getByLabel('Open requests').getByTestId('request-tab');
  const tab = (name: string) => tabs.filter({ hasText: name });
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
  }
  const menu = page.getByRole('menu', { name: 'Tab Actions' });

  // the menu is the tab's that's clicked, also with another tab's open: the last one's, then the second's
  await tab('pets four').click({ button: 'right' });
  await expect(menu).toBeVisible();
  const second = (await tab('pets two').boundingBox())!;
  await page.mouse.click(second.x + 20, second.y + second.height / 2, { button: 'right' });

  // to the right of the second are the third and the fourth, which was open: the second shows instead
  await menu.getByRole('menuitem', { name: 'Close Tabs to Right' }).click();
  await expect(menu).toBeHidden();
  await expect(tab('pets three')).toHaveCount(0);
  await expect(tab('pets four')).toHaveCount(0);
  await expect(tab('pets one')).toHaveCount(1);
  await expect(tab('pets two')).toHaveAttribute('aria-current', 'page');

  // the last tab has none to its right, and Escape leaves the tabs as they are
  await tab('pets two').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Close Tabs to Right' })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(tab('pets two')).toHaveAttribute('aria-current', 'page');

  // the others: this one alone stays, and shows
  await tab('pets one').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close Other Tabs' }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tab('pets one')).toHaveAttribute('aria-current', 'page');

  // alone, it has no others; all of them leaves no tab
  await tab('pets one').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Close Other Tabs' })).toHaveAttribute('aria-disabled', 'true');
  await menu.getByRole('menuitem', { name: 'Close All Tabs' }).click();
  await expect(tabs).toHaveCount(0);

  // and a request opens in a tab again
  await sidebar.getByRole('row', { name: 'pets three', exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');

  // the last one closed opens again from the menu, where it was: before this one
  await tab('pets three').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Reopen Closed Tab' }).click();
  await expect(tabs).toHaveText([/pets one/, /pets three/]);
  await expect(tab('pets one')).toHaveAttribute('aria-current', 'page');

  // to the left of the last one is the first, which is open: the last shows instead
  await tab('pets three').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close Tabs to Left' }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');

  // the keyboard's menu key opens it on the first item it can do (Windows: the others' keys for it differ)
  if (process.platform === 'win32') {
    await tab('pets three').getByRole('link').focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu.getByRole('menuitem', { name: 'Close Tab', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tabs).toHaveCount(0);
  }
});

test("a browser's keys close, reopen and switch tabs @ci", async ({ app, page }) => {
  await importIntoCollection(app, page, several);

  const sidebar = page.getByLabel('Request Collection');
  const tabs = page.getByLabel('Open requests').getByTestId('request-tab');
  const tab = (name: string) => tabs.filter({ hasText: name });
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
  }
  const mac = process.platform === 'darwin';
  const mod = mac ? 'Meta' : 'Control';
  const previous = mac ? 'Meta+Alt+ArrowLeft' : 'Control+PageUp';
  const next = mac ? 'Meta+Alt+ArrowRight' : 'Control+PageDown';

  // the one before, the next, and round the end to the first
  await page.keyboard.press(previous);
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(next);
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(next);
  await expect(tabs.first()).toHaveAttribute('aria-current', 'page');

  // by number: the second, and 9 for the last
  await page.keyboard.press(`${mod}+2`);
  await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(`${mod}+9`);
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');

  // closing the open one shows the one before, as it was the last
  await page.keyboard.press(`${mod}+w`);
  await expect(tab('pets four')).toHaveCount(0);
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press(`${mod}+w`);
  await expect(tab('pets three')).toHaveCount(0);
  await expect(tab('pets two')).toHaveAttribute('aria-current', 'page');

  // they open again, the last one closed first, where they were
  await page.keyboard.press(`${mod}+Shift+t`);
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');
  await expect(tabs.last()).toContainText('pets three');
  await page.keyboard.press(`${mod}+Shift+t`);
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');
  await expect(tabs.last()).toContainText('pets four');

  // under a dialog, the keys aren't the tabs'
  await page.keyboard.press(`${mod}+,`);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press(`${mod}+w`);
  await page.keyboard.press(previous);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');
});

test('a tab moves from its menu, with the keys and by dragging it @ci', async ({ app, page }) => {
  await importIntoCollection(app, page, several);

  const sidebar = page.getByLabel('Request Collection');
  const tabs = page.getByLabel('Open requests').getByTestId('request-tab');
  const tab = (name: string) => tabs.filter({ hasText: name });
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
  }
  const menu = page.getByRole('menu', { name: 'Tab Actions' });
  const order = (...inOrder: string[]) => expect(tabs).toHaveText(inOrder.map(name => new RegExp(`pets ${name}$`)));
  // the four of them alone: without the app's own New Request, the first tab
  await tab('pets one').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close Tabs to Left' }).click();
  await order('one', 'two', 'three', 'four');

  // from the menu, to the start and to the end: the open request stays the open one
  await tab('pets three').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Move to Start' }).click();
  await order('three', 'one', 'two', 'four');
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');
  await tab('pets three').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Move to Start' })).toHaveAttribute('aria-disabled', 'true');
  await menu.getByRole('menuitem', { name: 'Move to End' }).click();
  await order('one', 'two', 'four', 'three');

  // the open request's tab, a place to the left and back with the keys
  await page.keyboard.press('Control+Shift+PageUp');
  await order('one', 'four', 'two', 'three');
  await page.keyboard.press('Control+Shift+PageDown');
  await order('one', 'two', 'four', 'three');

  // the tab with the focus, to an end: the focus goes with it
  await tab('pets two').getByRole('link').focus();
  await page.keyboard.press('Control+Shift+End');
  await order('one', 'four', 'three', 'two');
  await expect(tab('pets two').getByRole('link')).toBeFocused();
  await page.keyboard.press('Control+Shift+Home');
  await order('two', 'one', 'four', 'three');

  // dragged onto another's left half, it goes before that one; past the last one's middle, to the end
  await tab('pets two').dragTo(tab('pets three'), { targetPosition: { x: 5, y: 10 } });
  await order('one', 'four', 'two', 'three');
  const last = (await tab('pets three').boundingBox())!;
  await tab('pets one').dragTo(tab('pets three'), { targetPosition: { x: last.width - 5, y: 10 } });
  await order('four', 'two', 'three', 'one');
  await expect(tab('pets four')).toHaveAttribute('aria-current', 'page');

  // the order is kept: it's there on coming back from another screen
  await page.getByRole('link', { name: 'test', exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await page.getByRole('link', { name: 'requests', exact: true }).click();
  await order('four', 'two', 'three', 'one');
});
