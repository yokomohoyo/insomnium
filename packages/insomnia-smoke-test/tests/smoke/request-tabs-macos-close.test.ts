import { expect } from '@playwright/test';
import { execSync } from 'child_process';

import { importIntoCollection } from '../../playwright/import';
import { test } from '../../playwright/test';

const names = ['pets one', 'pets two'];
const collection = JSON.stringify({
  info: { name: 'Keys', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  item: names.map(name => ({ name, request: { method: 'GET', url: 'http://127.0.0.1:4010/pets' } })),
});

// a key pressed by the OS, as a person's is: undefined when it went, or why it didn't
const systemKey = (keystroke: string) => {
  try {
    execSync(`osascript -e 'tell application "System Events" to ${keystroke}'`, { encoding: 'utf8', timeout: 30000 });
    return undefined;
  } catch (error) {
    return String((error as { stderr?: string }).stderr || error).trim();
  }
};

// ⌘W is the tab's key and also Close in macOS's Window menu. The app's own
// handler has it first, and keeps it from the menu when it closes a tab.
// Playwright's keys don't go through the menu, so this one comes from the OS.
test('on macOS, ⌘W closes the tab and leaves the window @ci', async ({ app, page }) => {
  test.skip(process.platform !== 'darwin', "the Window menu's Close, with ⌘W, is macOS's");

  await importIntoCollection(app, page, collection);
  const sidebar = page.getByLabel('Request Collection');
  const tabs = page.getByLabel('Open requests').getByTestId('request-tab');
  for (const name of names) {
    await sidebar.getByRole('row', { name, exact: true }).click();
    await expect(tabs.filter({ hasText: name })).toHaveAttribute('aria-current', 'page');
  }
  const open = await tabs.count();

  // in front, for the OS to send it the keys
  await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.show();
    window.focus();
    app.focus({ steal: true });
  });

  // can a script press keys here at all? One typed into the sidebar's filter says
  const filter = page.getByPlaceholder('Filter').first();
  await filter.click();
  const refused = systemKey('keystroke "z"');
  const arrived = !refused && await expect(filter).toHaveValue('z', { timeout: 5000 }).then(() => true, () => false);
  console.log(`a real key ${arrived ? 'reaches the app' : `doesn't reach the app: ${refused || 'nothing typed'}`}`);
  test.skip(!arrived, "this computer doesn't let a script press keys");
  await filter.fill('');
  await expect(tabs).toHaveCount(open);

  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  for (let left = open - 1; left >= 1; left--) {
    expect(systemKey('keystroke "w" using command down')).toBeUndefined();
    await expect(tabs).toHaveCount(left);
    expect(await windows()).toBe(1);
  }
});
