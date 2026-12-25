import { expect } from '@playwright/test';

import { importIntoCollection } from '../../playwright/import';
import { openRequest } from '../../playwright/requests';
import { test } from '../../playwright/test';

const collection = JSON.stringify({
  _type: 'export',
  __export_format: 4,
  resources: [
    { _id: 'wrk_1', _type: 'workspace', name: 'Typing', scope: 'collection' },
    ...['Slow', 'Other'].map((name, i) => ({
      _id: `req_${i}`,
      _type: 'request',
      parentId: 'wrk_1',
      name,
      method: 'POST',
      url: 'http://127.0.0.1:4010/delay/seconds/1',
      body: { mimeType: 'text/plain', text: '' },
    })),
  ],
});

test('keeps what is typed in the body while a response arrives @ci', async ({ app, page }) => {
  await importIntoCollection(app, page, collection);
  await openRequest(page, 'Slow');
  const body = page.getByTestId('request-pane').getByTestId('CodeEditor').locator('.CodeMirror').first();
  await body.click();
  await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
  await body.click();

  const typed = 'abcdefghijklmnopqrstuvwxyz0123456789';
  await page.keyboard.type(typed, { delay: 80 });
  // the response came while it was typed
  await expect(page.getByTestId('response-status-tag')).toBeVisible();
  await expect(body).toContainText(typed);

  // and it's all saved
  await openRequest(page, 'Other');
  await expect(body).not.toContainText('abc');
  await openRequest(page, 'Slow');
  await expect(body).toContainText(typed);
});
