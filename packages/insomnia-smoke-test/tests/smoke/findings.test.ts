import { type ElectronApplication, expect, type Page } from '@playwright/test';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';

import { importIntoProject } from '../../playwright/import';
import { bundleType, cwd, executablePath, mainPath, randomDataPath } from '../../playwright/paths';
import { openRequest } from '../../playwright/requests';
import { test } from '../../playwright/test';

const SIGNING_KEY = 'the-key-this-shop-signs-with-0001';
const API_KEY = 'shop-api-key-4f1c9b7e2d';
const PASSWORD = 'correct-horse-7';
const EMAIL = 'ana@shop.example';

const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const signature = (input: string) => crypto.createHmac('sha256', SIGNING_KEY).update(input).digest('base64url');
const now = Math.floor(Date.now() / 1000);
const claims = { sub: 'ana', iss: 'https://login.example', aud: 'https://shop.example', iat: now, exp: now + 3600 };
const unsigned = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded(claims)}`;
const TOKEN = `${unsigned}.${signature(unsigned)}`;

// A shop's API that's careful, but for the faults that are switched on: it can
// be put right while the app looks on
type Fault = 'open' | 'ignores expiry' | 'session stays';
interface Hit { method: string; path: string; credential: string }

const startShop = async (...on: Fault[]) => {
  const faults = new Set<Fault>(on);
  const hits: Hit[] = [];
  const sessions = new Set<string>();
  const accepts = (token: string) => {
    const [head = '', payload = '', signed = ''] = token.split('.');
    if (!signed || signature(`${head}.${payload}`) !== signed) {
      return false;
    }
    const { exp, nbf = 0, aud, iss } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const time = Date.now() / 1000;
    return aud === claims.aud && iss === claims.iss && nbf <= time && (exp > time || faults.has('ignores expiry'));
  };
  const server = http.createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1] || '';
    const session = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
    hits.push({ method: req.method || '', path, credential: token || session || (req.headers['x-api-key'] ? 'the key alone' : '') });
    const answer = (status: number, json: object, headers: http.OutgoingHttpHeaders = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(json));
    };
    req.resume();
    switch (path) {
      case '/orders':
        return faults.has('open') || accepts(token)
          // (an answer with things nobody should pass on, the token among them)
          ? answer(200, { orders: [{ id: 7, buyer: EMAIL, password: PASSWORD }] }, { 'X-Echo': TOKEN, 'Set-Cookie': 'visit=visit-of-ana-77; Path=/' })
          : answer(401, { error: 'sign in first' });
      case '/login':
        sessions.add('ana-session-0001');
        return answer(200, { welcome: 'ana' }, { 'Set-Cookie': 'sid=ana-session-0001; Path=/; HttpOnly' });
      case '/me':
        return sessions.has(session) ? answer(200, { user: 'ana', orders: 3 }) : answer(401, { error: 'sign in first' });
      case '/logout':
        if (!faults.has('session stays')) {
          sessions.delete(session);
        }
        return answer(200, { goodbye: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
      default:
        return answer(404, { error: 'not found' });
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    host,
    // its box in the list of hosts a test may send to
    box: new RegExp(`^${host.replace(/[\\.:]/g, '\\$&')}`),
    faults,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};

const collection = (host: string) => `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Shop, scope: collection }
  - { _id: env_base, _type: environment, parentId: wrk_1, name: Base Environment, data: { access: '${TOKEN}', apiKey: '${API_KEY}' } }
  - { _id: jar_1, _type: cookie_jar, parentId: wrk_1, name: Default Jar, cookies: [] }
  - { _id: req_orders, _type: request, parentId: wrk_1, name: Orders, metaSortKey: 1, method: GET, url: 'http://${host}/orders', headers: [{ name: X-Api-Key, value: '{{ _.apiKey }}' }], authentication: { type: bearer, token: '{{ _.access }}' } }
  - { _id: req_login, _type: request, parentId: wrk_1, name: Sign in, metaSortKey: 2, method: POST, url: 'http://${host}/login' }
  - { _id: req_me, _type: request, parentId: wrk_1, name: Me, metaSortKey: 3, method: GET, url: 'http://${host}/me' }
  - { _id: req_logout, _type: request, parentId: wrk_1, name: Sign out, metaSortKey: 4, method: POST, url: 'http://${host}/logout' }
`;

const send = async (page: Page, name: string) => {
  await openRequest(page, name);
  await page.getByTestId('request-pane').getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('response-pane').getByTestId('response-status-tag')).toContainText('200');
};

const openFindings = async (page: Page) => {
  await page.getByRole('button', { name: 'Shop' }).click();
  await page.getByRole('menuitem', { name: 'Security Findings' }).click();
  return page.getByRole('dialog', { name: 'Security Findings: Shop' });
};

const saveTo = (app: ElectronApplication, file: string) => app.evaluate(({ dialog }, target) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
}, file);

test('a finding is kept without its secrets, is there after a restart, and is retested until it is fixed @ci', async ({ playwright }, testInfo) => {
  test.setTimeout(180 * 1000);
  const shop = await startShop('open');
  const data = randomDataPath();
  // (closed and opened again on the same data, which the app fixture doesn't do)
  const launch = () => playwright._electron.launch({
    cwd,
    executablePath,
    args: bundleType() === 'package' ? [] : [mainPath],
    env: { ...process.env, INSOMNIA_DATA_PATH: data, INSOMNIUM_LANGUAGE: 'en', PLAYWRIGHT: 'true' } as Record<string, string>,
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await importIntoProject(app, page, collection(shop.host), 'Shop');
    await send(page, 'Orders');
    const responsePane = page.getByTestId('response-pane');
    await responsePane.getByRole('tab', { name: /Security/ }).click();
    await responsePane.getByRole('button', { name: 'Run Security Tests' }).click();
    const asking = page.getByRole('dialog', { name: 'Run Security Tests' });
    await expect(asking.getByRole('button', { name: 'Run the Tests' })).toBeDisabled();
    await asking.getByRole('checkbox', { name: shop.box }).check();
    await asking.getByRole('button', { name: 'Run the Tests' }).click();

    // what it lets anyone do is kept, with a note that has a secret in it
    const found = responsePane.getByRole('list', { name: 'Security test findings' }).getByTestId('security-finding-no-credentials');
    await found.getByRole('button', { name: /^Keep / }).click();
    const keep = page.getByRole('dialog', { name: 'Keep Finding' });
    await keep.getByLabel('Note:').fill(`Anyone gets the orders, also with the key ${API_KEY}`);
    const preview = keep.getByTestId('keep-finding-preview');
    await expect(preview).toContainText(`GET http://${shop.host}/orders`);
    await expect(preview).toContainText('"password": "string"');
    const secrets = [TOKEN, TOKEN.split('.')[1], API_KEY, PASSWORD, EMAIL, 'visit-of-ana-77'];
    const text = await preview.innerText();
    secrets.forEach(secret => expect(text).not.toContain(secret));
    await page.screenshot({ path: 'traces/keep-finding.png' });
    await keep.getByRole('button', { name: 'Keep', exact: true }).click();
    await expect(found.getByTestId('finding-kept')).toContainText('Kept');

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.getByTestId('project').click();
    await page.getByLabel('Workspaces').getByRole('row', { name: 'Shop' }).click();
    const findings = await openFindings(page);
    const list = findings.getByRole('list', { name: 'Security findings' });
    await expect(list.getByRole('button')).toHaveCount(1);
    await expect(list).toContainText('Orders');
    const finding = findings.getByTestId('finding');
    await expect(finding).toContainText('Anyone gets the orders');

    // while it's as it was, then once the server is put right: that one test
    // alone, and to say it's fixed twice, with the request as it is around each.
    // (the shop's key is no login, so it's tried with that alone too)
    const retest = page.getByRole('dialog', { name: 'Retest Finding' });
    for (const [isOpen, says, state, credentials] of [
      [true, 'Still there', 'Open', [TOKEN, '']],
      [false, 'Fixed: the test shows', 'Fixed (retested)', [TOKEN, '', 'the key alone', TOKEN, '', 'the key alone', TOKEN]],
    ] as const) {
      if (!isOpen) {
        shop.faults.delete('open');
      }
      shop.hits.length = 0;
      await finding.getByRole('button', { name: 'Retest' }).click();
      // (ticked already the second time)
      await retest.getByRole('checkbox', { name: shop.box }).check();
      await retest.getByRole('button', { name: 'Retest', exact: true }).click();
      await expect(retest.getByTestId('retest-result')).toContainText(says);
      await page.screenshot({ path: `traces/retest-finding-${isOpen ? 'open' : 'fixed'}.png` });
      await retest.getByRole('button', { name: 'Done' }).click();
      await expect(retest).toHaveCount(0);
      await expect(list).toContainText(state);
      expect(shop.hits).toEqual(credentials.map(credential => ({ method: 'GET', path: '/orders', credential })));
    }

    // a report to pass on
    await findings.getByRole('button', { name: 'Report…' }).click();
    const report = page.getByRole('dialog', { name: 'Findings Report' });
    await page.screenshot({ path: 'traces/findings-report.png' });
    for (const extension of ['md', 'html']) {
      const file = testInfo.outputPath(`findings.${extension}`);
      await saveTo(app, file);
      await report.getByRole('button', { name: extension === 'md' ? 'Save Markdown' : 'Save HTML' }).click();
      await expect.poll(() => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').toContain('Anyone gets the orders');
      const saved = fs.readFileSync(file, 'utf8');
      // (Markdown has a backslash before each bracket)
      expect(saved).toMatch(/Fixed \\?\(retested\\?\)/);
      secrets.forEach(secret => expect(saved).not.toContain(secret));
    }
  } finally {
    await app.close();
    shop.close();
  }
});

test('Check Token and Check Sign-Out find what the server leaves open @ci', async ({ app, page }) => {
  test.setTimeout(120 * 1000);
  const shop = await startShop('ignores expiry', 'session stays');
  try {
    await importIntoProject(app, page, collection(shop.host), 'Shop');
    const responsePane = page.getByTestId('response-pane');

    // the token signed again with the server's key: what it doesn't look at is found
    await send(page, 'Orders');
    await responsePane.getByRole('tab', { name: /Security/ }).click();
    await responsePane.getByRole('button', { name: 'Check Token' }).click();
    const token = page.getByRole('dialog', { name: 'Check Token' });
    await token.getByLabel('Signing key:').fill(SIGNING_KEY);
    await token.getByRole('checkbox', { name: shop.box }).check();
    await token.getByRole('button', { name: 'Run the Checks' }).click();
    await expect(token.getByRole('list', { name: 'Token findings' }).getByRole('listitem')).toHaveCount(1);
    await expect(token.getByTestId('security-finding-token-expired')).toBeVisible();
    for (const id of ['token-signature', 'token-audience', 'token-issuer']) {
      await expect(token.getByTestId(`security-check-${id}`)).toContainText('Passed');
    }
    await expect(token.getByLabel('Signing key:')).toHaveValue('');
    await expect(token).not.toContainText(SIGNING_KEY);
    await page.screenshot({ path: 'traces/check-token.png' });
    await page.keyboard.press('Escape');
    await expect(token).toHaveCount(0);

    // signed in, then out once, after a yes
    await send(page, 'Sign in');
    await send(page, 'Me');
    await responsePane.getByRole('tab', { name: /Security/ }).click();
    await responsePane.getByRole('button', { name: 'Check Sign-Out' }).click();
    const signOut = page.getByRole('dialog', { name: 'Check Sign-Out' });
    await signOut.getByLabel('Sign-out request:').selectOption({ label: 'POST Sign out' });
    await expect(signOut.getByTestId('sign-out-question')).toContainText(`POST http://${shop.host}/logout`);
    await signOut.getByRole('checkbox', { name: shop.box }).check();
    const go = signOut.getByRole('button', { name: 'Sign Out and Check' });
    await expect(go).toBeDisabled();
    await signOut.getByLabel('Sign this user out').check();
    shop.hits.length = 0;
    await go.click();
    await expect(signOut.getByTestId('security-finding-session-after-sign-out')).toBeVisible();
    await page.screenshot({ path: 'traces/check-sign-out.png' });
    expect(shop.hits.filter(({ path }) => path === '/logout')).toEqual([{ method: 'POST', path: '/logout', credential: 'ana-session-0001' }]);
    // kept from there too
    await signOut.getByRole('button', { name: /^Keep / }).click();
    await page.getByRole('dialog', { name: 'Keep Finding' }).getByRole('button', { name: 'Keep', exact: true }).click();
    await expect(signOut.getByTestId('finding-kept')).toContainText('Kept');
  } finally {
    shop.close();
  }
});
