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

  // back to the first, from its tab: as it's pressed, as a browser's
  const link = (await pets.getByRole('link').boundingBox())!;
  await page.mouse.move(link.x + link.width / 2, link.y + link.height / 2);
  await page.mouse.down();
  await expect(pets).toHaveAttribute('aria-current', 'page');
  await page.mouse.up();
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

  // dragged, a tab goes along with the pointer, as Firefox's: the press shows it,
  // and the ones it passes slide aside for it, by its width
  const box = async (name: string) => (await tab(name).boundingBox())!;
  const left = async (name: string) => Math.round((await box(name)).x);
  const [two, one, four, three] = [await box('pets two'), await box('pets one'), await box('pets four'), await box('pets three')];
  const y = two.y + two.height / 2;
  await page.mouse.move(two.x + 20, y);
  await page.mouse.down();
  await expect(tab('pets two')).toHaveAttribute('aria-current', 'page');
  // past the first and half of the second: it'd drop after them
  const by = one.width + four.width / 2 + 10;
  await page.mouse.move(two.x + 20 + by, y, { steps: 8 });
  await expect(tab('pets two')).toHaveAttribute('data-moving', 'true');
  await expect.poll(() => left('pets two')).toBe(Math.round(two.x + by));
  await expect.poll(() => left('pets one')).toBe(Math.round(one.x - two.width));
  await expect.poll(() => left('pets four')).toBe(Math.round(four.x - two.width));
  expect(await left('pets three')).toBe(Math.round(three.x));
  // nothing has moved in the list until the drop, which leaves the others where they slid to
  await order('two', 'one', 'four', 'three');
  await page.mouse.up();
  await order('one', 'four', 'two', 'three');
  await expect(tab('pets two')).not.toHaveAttribute('data-moving', 'true');
  expect(await left('pets one')).toBe(Math.round(one.x - two.width));
  expect(await left('pets two')).toBe(Math.round(four.x - two.width + four.width));
  await expect(tab('pets two')).toHaveAttribute('aria-current', 'page');

  // Escape puts a tab in hand back, and the click that ends the drag isn't one
  await page.mouse.move(one.x - two.width + 20, y);
  await page.mouse.down();
  await page.mouse.move(three.x + three.width, y, { steps: 8 });
  await expect(tab('pets one')).toHaveAttribute('data-moving', 'true');
  await page.keyboard.press('Escape');
  await expect(tab('pets one')).not.toHaveAttribute('data-moving', 'true');
  await page.mouse.up();
  await order('one', 'four', 'two', 'three');

  // it stays within the tabs: dragged well past the last one, and a little under the strip, it's the last.
  // Not past the side of the window, whatever its width here: there it'd be off the strip, and a window
  const side = await page.evaluate(() => window.innerWidth) - 10;
  expect(side).toBeGreaterThan(three.x + three.width + 20);
  await page.mouse.move(one.x - two.width + 20, y);
  await page.mouse.down();
  await page.mouse.move(Math.min(three.x + three.width + 300, side), y + two.height * 0.75, { steps: 8 });
  await expect.poll(() => left('pets one')).toBe(Math.round(three.x + three.width - one.width));
  await page.mouse.up();
  await order('four', 'two', 'three', 'one');
  await expect(tab('pets one')).toHaveAttribute('aria-current', 'page');

  // the order is kept: it's there on coming back from another screen
  await page.getByRole('link', { name: 'test', exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await page.getByRole('link', { name: 'requests', exact: true }).click();
  await order('four', 'two', 'three', 'one');
});

test('a tab dragged off the strip is a window of its own @ci', async ({ app, page }) => {
  await importIntoCollection(app, page, several);

  const sidebar = page.getByLabel('Request Collection');
  const strip = page.getByLabel('Open requests');
  const tabs = strip.getByTestId('request-tab');
  const tab = (name: string) => tabs.filter({ hasText: name });
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
  }
  const menu = page.getByRole('menu', { name: 'Tab Actions' });
  const order = (...inOrder: string[]) => expect(tabs).toHaveText(inOrder.map(name => new RegExp(`pets ${name}$`)));
  await tab('pets one').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close Tabs to Left' }).click();
  await order('one', 'two', 'three', 'four');

  // the windows as the main process has them: the app's, torn off or not, and
  // the picture that a tab off its strip has by the pointer
  const windows = () => app.evaluate(({ BaseWindow, BrowserWindow }) => {
    const pages = BrowserWindow.getAllWindows();
    return {
      pages: pages.map(window => ({ tornOff: window.webContents.getURL().includes('tornOff='), ...window.getBounds() })),
      pictures: BaseWindow.getAllWindows().filter(window => !pages.some(page => page.id === window.id)).map(window => window.getBounds()),
    };
  });
  // where on the screen a window's pointer was last pressed, moved and let go
  const watchPointer = (of: typeof page) => of.evaluate(() => {
    const seen: Record<string, number[]> = {};
    Object.assign(window, { pointerSeen: seen });
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      window.addEventListener(type, event => {
        seen[type] = [(event as PointerEvent).screenX, (event as PointerEvent).screenY];
      }, true);
    }
  });
  const pointer = (of: typeof page, type: string) => of.evaluate(type => (window as unknown as { pointerSeen: Record<string, number[]> }).pointerSeen[type], type);
  // a window as large as the one it's from, its tab under the pointer as the tab was: all of it on that screen
  const dropped = async (from: { x: number; y: number; width: number; height: number }, along: number, down: number[], up: number[]) => {
    const area = await app.evaluate(({ screen }, at) => screen.getDisplayNearestPoint(at).workArea, { x: Math.round(up[0]), y: Math.round(up[1]) });
    const within = (at: number, start: number, room: number) => Math.round(Math.min(Math.max(at, start), start + room));
    const width = Math.min(from.width, area.width);
    const height = Math.min(from.height, area.height);
    return {
      x: within(up[0] - (down[0] - from.x - along), area.x, area.width - width),
      y: within(up[1] - (down[1] - from.y), area.y, area.height - height),
      width,
      height,
    };
  };
  const near = (bounds: { x: number; y: number; width: number; height: number }, expected: typeof bounds) =>
    expect(Math.max(...(['x', 'y', 'width', 'height'] as const).map(side => Math.abs(bounds[side] - expected[side])))).toBeLessThanOrEqual(2);
  await watchPointer(page);

  const box = async (name: string) => (await tab(name).boundingBox())!;
  const left = async (name: string) => Math.round((await box(name)).x);
  const bar = (await strip.boundingBox())!;
  const two = await box('pets two');
  const y = two.y + two.height / 2;

  // under the strip by less than half of it, it's still along it: it goes with the pointer
  await page.mouse.move(two.x + 20, y);
  await page.mouse.down();
  await page.mouse.move(two.x + 50, bar.y + bar.height * 1.25, { steps: 4 });
  await expect(tab('pets two')).toHaveAttribute('data-moving', 'true');
  await expect.poll(() => left('pets two')).toBe(Math.round(two.x + 30));
  expect((await windows()).pictures).toHaveLength(0);

  // further down, it's off the strip: it stays where it was along it, and has a picture of the page by the pointer
  await page.mouse.move(two.x + 120, bar.y + 200, { steps: 6 });
  await expect.poll(async () => (await windows()).pictures.length).toBe(1);
  const held = await left('pets two');
  await page.mouse.move(two.x + 220, bar.y + 220, { steps: 4 });
  expect(await left('pets two')).toBe(held);
  const moved = await pointer(page, 'pointermove');
  await expect.poll(async () => (await windows()).pictures[0]).toEqual({ x: Math.round(moved[0] + 16), y: Math.round(moved[1] + 16), width: 160, height: 90 });
  // which hasn't taken the window's place: the tab is still in hand
  await expect(tab('pets two')).toHaveAttribute('data-moving', 'true');

  // back by the strip the picture goes, and off it again it's there
  await page.mouse.move(two.x + 60, y, { steps: 4 });
  await expect.poll(async () => (await windows()).pictures.length).toBe(0);
  await expect.poll(() => left('pets two')).toBe(Math.round(two.x + 40));
  await page.mouse.move(two.x + 120, bar.y + 200, { steps: 6 });
  await expect.poll(async () => (await windows()).pictures.length).toBe(1);

  // Escape puts the tab back: no picture, and no window for it
  await page.keyboard.press('Escape');
  await expect(tab('pets two')).not.toHaveAttribute('data-moving', 'true');
  await expect.poll(async () => (await windows()).pictures.length).toBe(0);
  await page.mouse.up();
  await order('one', 'two', 'three', 'four');
  expect(app.windows()).toHaveLength(1);

  // dropped off the strip, it's a window: with it alone, where it was dropped
  await page.mouse.move(two.x + 20, y);
  await page.mouse.down();
  await page.mouse.move(two.x + 120, bar.y + 200, { steps: 6 });
  await expect.poll(async () => (await windows()).pictures.length).toBe(1);
  const first = (await windows()).pages[0];
  const [torn] = await Promise.all([app.waitForEvent('window'), page.mouse.up()]);
  await torn.waitForLoadState();
  const tornTabs = torn.getByLabel('Open requests').getByTestId('request-tab');
  await expect(tornTabs).toHaveText([/pets two$/]);
  await expect(tornTabs.first()).toHaveAttribute('aria-current', 'page');
  await expect(torn.getByTestId('request-pane')).toContainText('http://127.0.0.1:4010/pets');
  expect((await windows()).pictures).toHaveLength(0);
  const made = (await windows()).pages.find(window => window.tornOff)!;
  near(made, await dropped(first, two.x - bar.x, await pointer(page, 'pointerdown'), await pointer(page, 'pointerup')));

  // the first window has the others, and shows the one that was next to it
  await order('one', 'three', 'four');
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');

  // the new window's tabs are its own: a request opened in it isn't the first window's tab
  await torn.getByLabel('Request Collection').getByRole('row', { name: 'pets four', exact: true }).click();
  await expect(tornTabs).toHaveText([/pets two$/, /pets four$/]);
  await order('one', 'three', 'four');
  // nor the workspace's, which the first window has again on coming back from another screen
  await page.getByRole('link', { name: 'test', exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await page.getByRole('link', { name: 'requests', exact: true }).click();
  await order('one', 'three', 'four');
  // and it has them, where it was, when it loads again
  await torn.reload();
  await expect(tornTabs).toHaveText([/pets two$/, /pets four$/]);
  await expect(tornTabs.last()).toHaveAttribute('aria-current', 'page');

  // a window's only tab takes its window along, where it's dropped
  await torn.getByRole('button', { name: 'Close pets four' }).click();
  await expect(tornTabs).toHaveText([/pets two$/]);
  await watchPointer(torn);
  const only = (await tornTabs.first().boundingBox())!;
  const tornBar = (await torn.getByLabel('Open requests').boundingBox())!;
  const before = (await windows()).pages.find(window => window.tornOff)!;
  await torn.mouse.move(only.x + 20, only.y + only.height / 2);
  await torn.mouse.down();
  await torn.mouse.move(only.x + 80, tornBar.y + 180, { steps: 6 });
  await expect(tornTabs.first()).toHaveAttribute('data-moving', 'true');
  await torn.mouse.up();
  await expect(tornTabs.first()).not.toHaveAttribute('data-moving', 'true');
  const there = await dropped(before, only.x - tornBar.x, await pointer(torn, 'pointerdown'), await pointer(torn, 'pointerup'));
  await expect.poll(async () => {
    const now = (await windows()).pages.find(window => window.tornOff)!;
    return Math.max(Math.abs(now.x - there.x), Math.abs(now.y - there.y)) <= 2;
  }).toBe(true);
  await expect(tornTabs).toHaveText([/pets two$/]);
  expect(app.windows()).toHaveLength(2);

  // from a tab's menu too, as Firefox's has it: not for a window's only tab
  await tornTabs.first().click({ button: 'right' });
  const tornMenu = torn.getByRole('menu', { name: 'Tab Actions' });
  await expect(tornMenu.getByRole('menuitem', { name: 'Move to New Window' })).toHaveAttribute('aria-disabled', 'true');
  await torn.keyboard.press('Escape');
  await expect(tornMenu).toBeHidden();
  await tab('pets four').click({ button: 'right' });
  const [third] = await Promise.all([app.waitForEvent('window'), menu.getByRole('menuitem', { name: 'Move to New Window' }).click()]);
  await third.waitForLoadState();
  await expect(third.getByLabel('Open requests').getByTestId('request-tab')).toHaveText([/pets four$/]);
  await order('one', 'three');
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');
});

test("a tab dropped on another window's strip is that window's tab @ci", async ({ app, page }) => {
  await importIntoCollection(app, page, several);

  const sidebar = page.getByLabel('Request Collection');
  const strip = page.getByLabel('Open requests');
  const tabs = strip.getByTestId('request-tab');
  const tab = (name: string) => tabs.filter({ hasText: name });
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
  }
  const menu = page.getByRole('menu', { name: 'Tab Actions' });
  const order = (...inOrder: string[]) => expect(tabs).toHaveText(inOrder.map(name => new RegExp(`pets ${name}$`)));
  await tab('pets one').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Close Tabs to Left' }).click();
  await order('one', 'two', 'three', 'four');

  // a second window, with the last tab
  await tab('pets four').click({ button: 'right' });
  const [other] = await Promise.all([app.waitForEvent('window'), menu.getByRole('menuitem', { name: 'Move to New Window' }).click()]);
  await other.waitForLoadState();
  const otherStrip = other.getByLabel('Open requests');
  const otherTabs = otherStrip.getByTestId('request-tab');
  await expect(otherTabs).toHaveText([/pets four$/]);
  await order('one', 'two', 'three');
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');

  // a window on the screen: its bounds, and where its page starts
  const onScreen = async (of: typeof page, tornOff: boolean) => {
    const { bounds, content } = await app.evaluate(({ BrowserWindow }, tornOff) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tornOff=') === tornOff)!;
      return { bounds: window.getBounds(), content: window.getContentBounds() };
    }, tornOff);
    return { bounds, x: content.x, y: content.y + content.height - await of.evaluate(() => window.innerHeight) };
  };
  // over the top of the screen, and not as tall as it
  const atTop = (tornOff: boolean) => app.evaluate(({ BrowserWindow, screen }, tornOff) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('tornOff=') === tornOff)!;
    const area = screen.getPrimaryDisplay().workArea;
    window.setBounds({ x: area.x, y: area.y, width: Math.min(area.width, 1100), height: 420 });
  }, tornOff);
  const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const pictures = () => app.evaluate(({ BaseWindow, BrowserWindow }) => BaseWindow.getAllWindows().length - BrowserWindow.getAllWindows().length);

  // the first window over the top of the screen, and the second under it far enough for its strip to show
  // below the first: where they overlap, the one the tab is dragged from is over the other
  await atTop(false);
  await atTop(true);
  await expect.poll(async () => (await onScreen(page, false)).bounds.height).toBe(420);
  await expect.poll(async () => (await onScreen(other, true)).bounds.height).toBe(420);
  const first = await onScreen(page, false);
  const stripDown = (await onScreen(other, true)).y - (await onScreen(other, true)).bounds.y + (await otherStrip.boundingBox())!.y;
  const under = Math.round(first.bounds.y + first.bounds.height + 12 - stripDown);
  await app.evaluate(({ BrowserWindow }, y) => {
    const windows = BrowserWindow.getAllWindows();
    const torn = windows.find(window => window.webContents.getURL().includes('tornOff='))!;
    torn.setPosition(torn.getBounds().x, y);
    windows.find(window => window !== torn)!.focus();
  }, under);
  await expect.poll(async () => (await onScreen(other, true)).bounds.y).toBe(under);
  const second = await onScreen(other, true);

  // a place in the second window's page, as the first window's page has it: where its pointer goes
  const over = (x: number, y: number) => [second.x + x - first.x, second.y + y - first.y] as const;
  const otherBar = (await otherStrip.boundingBox())!;
  const four = (await otherTabs.first().boundingBox())!;
  const line = other.getByTestId('tab-drop');
  const lineAt = async () => Math.round((await line.boundingBox())!.x + (await line.boundingBox())!.width / 2);

  // dragged over the other window's strip, it has a line there for the place it'd drop at: before the tab, or after it
  const two = (await tab('pets two').boundingBox())!;
  await page.mouse.move(two.x + 20, two.y + two.height / 2);
  await page.mouse.down();
  await page.mouse.move(two.x + 40, two.y + 150, { steps: 4 });
  await expect.poll(pictures).toBe(1);
  await expect(line).toHaveCount(0);
  await page.mouse.move(...over(four.x + 10, otherBar.y + otherBar.height / 2), { steps: 6 });
  await expect(line).toBeVisible();
  await expect.poll(lineAt).toBe(Math.round(four.x));
  await page.mouse.move(...over(four.x + four.width - 10, otherBar.y + otherBar.height / 2), { steps: 3 });
  await expect.poll(lineAt).toBe(Math.round(four.x + four.width));
  // in the strip's room after its tabs too
  await page.mouse.move(...over(four.x + four.width + 80, otherBar.y + otherBar.height / 2), { steps: 3 });
  await expect.poll(lineAt).toBe(Math.round(four.x + four.width));
  // not under the strip, where it'd be a window of its own
  await page.mouse.move(...over(four.x + 10, otherBar.y + otherBar.height + 120), { steps: 3 });
  await expect(line).toHaveCount(0);
  await expect.poll(pictures).toBe(1);

  // dropped before the tab there, it's that window's first tab, and shows there: no window is made for it
  await page.mouse.move(...over(four.x + 10, otherBar.y + otherBar.height / 2), { steps: 3 });
  await expect.poll(lineAt).toBe(Math.round(four.x));
  await page.mouse.up();
  await expect(otherTabs).toHaveText([/pets two$/, /pets four$/]);
  await expect(otherTabs.first()).toHaveAttribute('aria-current', 'page');
  await expect(line).toHaveCount(0);
  await order('one', 'three');
  await expect(tab('pets three')).toHaveAttribute('aria-current', 'page');
  await expect.poll(pictures).toBe(0);
  expect(await windowCount()).toBe(2);

  // dropped on that window, but not on its strip, it's a window of its own
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tornOff='))!.focus());
  const one = (await tab('pets one').boundingBox())!;
  await page.mouse.move(one.x + 20, one.y + one.height / 2);
  await page.mouse.down();
  await page.mouse.move(...over(four.x + 10, otherBar.y + otherBar.height + 120), { steps: 6 });
  await expect.poll(pictures).toBe(1);
  const [third] = await Promise.all([app.waitForEvent('window'), page.mouse.up()]);
  await third.waitForLoadState();
  await expect(third.getByLabel('Open requests').getByTestId('request-tab')).toHaveText([/pets one$/]);
  await expect(otherTabs).toHaveText([/pets two$/, /pets four$/]);
  await order('three');

  // a window's only tab, dropped on another window's strip: after the last one there, and its window closes
  await third.close();
  await expect.poll(windowCount).toBe(2);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('tornOff='))!.focus());
  const three = (await tab('pets three').boundingBox())!;
  const last = (await otherTabs.last().boundingBox())!;
  await page.mouse.move(three.x + 20, three.y + three.height / 2);
  await page.mouse.down();
  await page.mouse.move(...over(last.x + last.width + 30, otherBar.y + otherBar.height / 2), { steps: 6 });
  await expect(line).toBeVisible();
  await page.mouse.up();
  await expect(otherTabs).toHaveText([/pets two$/, /pets four$/, /pets three$/]);
  await expect(otherTabs.last()).toHaveAttribute('aria-current', 'page');
  await expect.poll(windowCount).toBe(1);
  await expect.poll(pictures).toBe(0);
});
