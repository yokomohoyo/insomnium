import { expect, type Page } from '@playwright/test';
import http from 'http';
import type { AddressInfo } from 'net';

import { importIntoProject } from '../../playwright/import';
import { openRequest } from '../../playwright/requests';
import { test } from '../../playwright/test';

// A shop's API, which knows its two users by a cookie. Of the four things only
// an administrator should get it gives anyone who's signed in the report, and it
// says no to the billing with a 200.
interface Hit { method: string; path: string; who: string }

const startShop = async () => {
  const hits: Hit[] = [];
  const sessions = new Map<string, string>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const path = (req.url || '').split('?')[0];
      const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
      const who = sid ? sessions.get(sid) || 'a stranger' : 'nobody';
      hits.push({ method: req.method || '', path, who });
      const answer = (status: number, json: object, headers: http.OutgoingHttpHeaders = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(json));
      };
      if (req.method === 'POST' && path === '/login') {
        const { user } = JSON.parse(body);
        const session = `${user}-${sessions.size + 1}-session`;
        sessions.set(session, user);
        return answer(200, { welcome: user }, { 'Set-Cookie': `sid=${session}; Path=/; HttpOnly` });
      }
      const isAdmin = who === 'ann';
      const isSignedIn = isAdmin || who === 'ben';
      if (path === '/admin/settings') {
        return isAdmin ? answer(200, { theme: 'dark' }) : answer(302, {}, { Location: '/sign-in-page?next=settings' });
      }
      if (!isSignedIn) {
        return answer(401, { error: 'sign in first' });
      }
      switch (path) {
        case '/me': return answer(200, { user: who });
        case '/admin/users': return isAdmin ? answer(200, { users: 2 }) : answer(403, { error: 'administrators only' });
        case '/admin/report': return answer(200, { takings: 1234, preparedFor: who });
        case '/admin/billing': return isAdmin ? answer(200, { owed: 5 }) : answer(200, { error: 'not allowed' });
        default: return answer(404, { error: 'not found' });
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    host,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};

const adminOnly = "access: { '': refused, Admin: allowed, Customer: refused }";
const collection = (host: string) => `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Shop, scope: collection, accessRefusalText: not allowed }
  - { _id: env_base, _type: environment, parentId: wrk_1, name: Base Environment, data: {} }
  - { _id: env_ann, _type: environment, parentId: env_base, name: Ann, metaSortKey: 1, data: { user: ann }, testUser: { role: Admin, signInRequestId: req_login, checkRequestId: req_me } }
  - { _id: env_ben, _type: environment, parentId: env_base, name: Ben, metaSortKey: 2, data: { user: ben }, testUser: { role: Customer, signInRequestId: req_login, checkRequestId: req_me } }
  - { _id: env_staging, _type: environment, parentId: env_base, name: Staging, metaSortKey: 3, data: { user: staging } }
  - { _id: req_login, _type: request, parentId: wrk_1, name: Sign in, metaSortKey: 1, method: POST, url: 'http://${host}/login', body: { mimeType: application/json, text: '{"user":"{{ _.user }}"}' } }
  - { _id: req_me, _type: request, parentId: wrk_1, name: Me, metaSortKey: 2, method: GET, url: 'http://${host}/me', access: { '': refused, Admin: allowed, Customer: allowed } }
  - { _id: req_users, _type: request, parentId: wrk_1, name: Users, metaSortKey: 3, method: GET, url: 'http://${host}/admin/users', ${adminOnly} }
  - { _id: req_report, _type: request, parentId: wrk_1, name: Report, metaSortKey: 4, method: GET, url: 'http://${host}/admin/report', ${adminOnly} }
  - { _id: req_billing, _type: request, parentId: wrk_1, name: Billing, metaSortKey: 5, method: GET, url: 'http://${host}/admin/billing', ${adminOnly} }
  - { _id: req_settings, _type: request, parentId: wrk_1, name: Settings, metaSortKey: 6, method: GET, url: 'http://${host}/admin/settings', ${adminOnly} }
  - { _id: req_reset, _type: request, parentId: wrk_1, name: Reset, metaSortKey: 7, method: POST, url: 'http://${host}/admin/reset', ${adminOnly} }
`;

// makes it the active environment, does something there, and closes the dialog
const inEnvironment = async (page: Page, name: string, work: () => Promise<void> = async () => {}) => {
  await page.getByLabel('Manage Environments').click();
  const dialog = page.getByRole('dialog', { name: 'Manage Environments' });
  await dialog.getByRole('option', { name }).click();
  await expect(dialog.getByTitle('Click to edit', { exact: true })).toContainText(name);
  await work();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test('the access matrix finds the page left open to a normal user @ci', async ({ app, page }) => {
  test.setTimeout(120 * 1000);
  const shop = await startShop();
  try {
    await importIntoProject(app, page, collection(shop.host), 'Shop');
    const requestPane = page.getByTestId('request-pane');
    const responsePane = page.getByTestId('response-pane');
    const hostBox = new RegExp(`^${shop.host.replace(/[\\.:]/g, '\\$&')}`);

    // each user signs in, into cookies of its own
    for (const [name, role] of [['Ann', 'Admin'], ['Ben', 'Customer']]) {
      await inEnvironment(page, name, async () => {
        await page.getByRole('dialog', { name: 'Manage Environments' }).getByRole('button', { name: new RegExp(`${role}$`) }).click();
        const user = page.getByRole('dialog', { name: `Test User: ${name}` });
        await expect(user.getByLabel('Role:')).toHaveValue(role);
        await user.getByRole('checkbox', { name: hostBox }).check();
        await user.getByRole('button', { name: 'Sign In', exact: true }).click();
        await expect(user.getByRole('status')).toContainText(`It answered 200. ${name} now has 1 cookie.`);
        await page.screenshot({ path: `traces/test-user-${name}.png` });
        await user.getByRole('button', { name: 'Done' }).click();
        await expect(user).toHaveCount(0);
      });
    }

    // so that a request goes as one, then as the other, without signing in again
    await openRequest(page, 'Me');
    for (const name of ['Ann', 'Ben']) {
      await inEnvironment(page, name);
      await requestPane.getByRole('button', { name: 'Send' }).click();
      await expect(responsePane.getByTestId('CodeEditor')).toContainText(name.toLowerCase());
    }
    expect(shop.hits.map(({ path, who }) => `${path} ${who}`)).toEqual(['/login nobody', '/login nobody', '/me ann', '/me ben']);

    // the Cookies dialog says whose it has; an ordinary environment has neither's
    const cookies = page.getByRole('dialog', { name: 'Manage Cookies' });
    await page.getByRole('button', { name: /Cookies$/ }).click();
    await expect(cookies.getByTestId('cookie-jar-owner')).toContainText('The cookies of Ben, a test user (Customer)');
    await expect(cookies).toContainText('sid=ben-2-session');
    await page.keyboard.press('Escape');
    await inEnvironment(page, 'Staging');
    await page.getByRole('button', { name: /Cookies$/ }).click();
    await expect(cookies.getByText('Filter Cookies')).toBeVisible();
    await expect(cookies.getByTestId('cookie-jar-owner')).toHaveCount(0);
    await expect(cookies).not.toContainText('sid=');
    await page.keyboard.press('Escape');
    await expect(cookies).toHaveCount(0);

    // Security Checks > Access: nothing goes to a host that isn't ticked
    await page.getByRole('button', { name: 'Shop' }).click();
    await page.getByRole('menuitem', { name: 'Security Checks' }).click();
    const checks = page.getByRole('dialog', { name: /^Security Checks/ });
    await checks.getByRole('tab', { name: 'Access' }).click();
    const access = checks.getByRole('tabpanel', { name: 'Access' });
    const grid = access.getByTestId('access-matrix-grid');
    await expect(grid.getByRole('columnheader')).toHaveText(['Request', /^Ann\s*Admin$/, /^Ben\s*Customer$/, /^Signed out\s*no credentials$/]);
    await expect(access.getByLabel('Text that means refused:')).toHaveValue('not allowed');
    // five requests as two users and as nobody, and each user's check twice
    const run = access.getByRole('button', { name: 'Run the Matrix (up to 19 requests)' });
    await access.getByRole('checkbox', { name: hostBox }).uncheck();
    await expect(run).toBeDisabled();
    await access.getByRole('checkbox', { name: hostBox }).check();
    await page.screenshot({ path: 'traces/access-matrix-setup.png' });
    shop.hits.length = 0;
    await run.click();

    await expect(access.getByTestId('access-matrix-summary')).toContainText('1 not as expected, 12 as expected, 2 unclear, 6 not tested · 19 requests answered');
    await page.screenshot({ path: 'traces/access-matrix.png' });
    const cell = (request: string, column: number) => grid.getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: new RegExp(`^${request}\\b`) }) })
      .getByRole('gridcell').nth(column);
    const [ann, ben, signedOut] = [0, 1, 2];
    const found: [string, number, string, string][] = [
      ['Me', ann, 'expected', 'allowed · 200'],
      ['Me', ben, 'expected', 'allowed · 200'],
      ['Me', signedOut, 'expected', 'refused · 401'],
      ['Users', ann, 'expected', 'allowed · 200'],
      ['Users', ben, 'expected', 'refused · 403'],
      ['Users', signedOut, 'expected', 'refused · 401'],
      // the one that was left open
      ['Report', ann, 'expected', 'allowed · 200'],
      ['Report', ben, 'unexpected', 'allowed · 200, expected: Refused'],
      ['Report', signedOut, 'expected', 'refused · 401'],
      // a 200 that says no
      ['Billing', ann, 'expected', 'allowed · 200'],
      ['Billing', ben, 'expected', 'refused · 200'],
      ['Billing', signedOut, 'expected', 'refused · 401'],
      // a redirect to the sign-in page isn't taken for a refusal, nor followed
      ['Settings', ann, 'expected', 'allowed · 200'],
      ['Settings', ben, 'unclear', '302'],
      ['Settings', signedOut, 'unclear', '302'],
    ];
    for (const [request, column, state, text] of found) {
      await expect(cell(request, column), `${request}, column ${column}`).toHaveAttribute('data-state', state);
      await expect(cell(request, column), `${request}, column ${column}`).toContainText(text);
    }
    for (const column of [ann, ben, signedOut]) {
      await expect(cell('Reset', column)).toContainText('not sent');
    }
    // the mismatch is the first row
    await expect(grid.getByRole('rowheader').first()).toContainText('Report');

    // what the server saw: each column with its own cookie or none, and nothing
    // but the GETs, whose redirects weren't followed
    const rows = ['/me', '/admin/users', '/admin/report', '/admin/billing', '/admin/settings'];
    expect(shop.hits).toEqual([
      ...rows.map(path => ({ method: 'GET', path, who: 'nobody' })),
      ...['ann', 'ben'].flatMap(who => ['/me', ...rows, '/me'].map(path => ({ method: 'GET', path, who }))),
    ]);

    // the two answers side by side, by keyboard; Escape goes back to the cell
    await cell('Report', ben).click();
    await expect(access.getByTestId('access-matrix-detail')).toContainText('It should have been refused.');
    await page.keyboard.press('ArrowLeft');
    await expect(cell('Report', ann)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const answers = page.getByRole('dialog', { name: 'Answers: Report' });
    await expect(answers.getByLabel('First user').locator('option:checked')).toHaveText('Ben (Customer)');
    await expect(answers.getByLabel('Second user').locator('option:checked')).toHaveText('Ann (Admin)');
    await expect(answers.getByTestId('access-answers')).toContainText('"preparedFor":"ben"');
    await expect(answers.getByTestId('access-answers')).toContainText('"preparedFor":"ann"');
    await page.screenshot({ path: 'traces/access-matrix-answers.png' });
    await page.keyboard.press('Escape');
    await expect(answers).toHaveCount(0);
    await expect(cell('Report', ben)).toBeFocused();

    // it may be allowed after all: judged again, with nothing sent
    const sent = shop.hits.length;
    await page.keyboard.press('a');
    await expect(access.getByTestId('access-matrix-summary')).toContainText('0 not as expected, 13 as expected');
    expect(shop.hits).toHaveLength(sent);

    // and the run left no response behind
    await page.keyboard.press('Escape');
    await expect(checks).toHaveCount(0);
    await openRequest(page, 'Report');
    await expect(responsePane.getByTestId('response-status-tag')).toHaveCount(0);
  } finally {
    shop.close();
  }
});
