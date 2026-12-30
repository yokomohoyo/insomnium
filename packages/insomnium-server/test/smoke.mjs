// Smoke test for insomnium-server, with no dependencies. It starts an echo
// server, runs insomnium-server against a small collection (the bundle with
// --bundle <file>, or an image with --image <tag>), and drives it over MCP.
//   node test/smoke.mjs --bundle dist/index.js
//   node test/smoke.mjs --image insomnium-server:ci
// Then it runs the collection runner, `run`, the same way, and the team
// server, `team`, with a push and a clone by the git CLI.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const [mode, target] = process.argv.slice(2);
if (!['--bundle', '--image'].includes(mode) || !target) {
  console.error('usage: smoke.mjs --bundle <dist/index.js> | --image <tag>');
  process.exit(2);
}

const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

// the echo server the collection's request goes to
const seen = [];
const echo = http.createServer((req, res) => {
  seen.push({ url: req.url, secret: req.headers['x-secret'], trace: req.headers['x-trace'] });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ echoed: req.url }));
});
await new Promise(resolve => echo.listen(0, '127.0.0.1', resolve));

// an API with users, for the access matrix: signing in sets a cookie, only the
// admin may list the users, and the report was left open to anyone signed in
const calls = [];
const usersApi = http.createServer((req, res) => {
  const user = /\bsid=s-(\w+)/.exec(req.headers.cookie || '')?.[1];
  const { pathname } = new URL(req.url, 'http://x');
  calls.push({ method: req.method, pathname, user });
  const answer = (status, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify({ user, body: 'only for looking at' }));
  };
  if (pathname === '/login') {
    let body = '';
    req.on('data', data => {
      body += data;
    });
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const ok = form.get('password') === `${form.get('user')}-password`;
      answer(ok ? 204 : 401, ok ? { 'Set-Cookie': `sid=s-${form.get('user')}; Path=/; HttpOnly` } : {});
    });
    return;
  }
  answer(!user ? 401 : pathname === '/users' && user !== 'admin' ? 403 : 200);
});
await new Promise(resolve => usersApi.listen(0, '127.0.0.1', resolve));

// a forward proxy, for checking the runner sends through HTTP_PROXY
const proxied = [];
const forwardProxy = http.createServer((req, res) => {
  proxied.push(req.url);
  const target = new URL(req.url);
  const upstream = http.request({ host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: req.method, headers: req.headers }, answer => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  upstream.on('error', () => res.destroy());
  req.pipe(upstream);
});
await new Promise(resolve => forwardProxy.listen(0, '127.0.0.1', resolve));

const port = await freePort();
const token = randomBytes(24).toString('base64url');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-server-smoke-'));
fs.writeFileSync(path.join(dir, 'collection.yaml'), `_type: export
__export_format: 4
resources:
  - { _id: wrk_smoke, _type: workspace, parentId: null, name: Server smoke, scope: collection }
  - { _id: env_base, _type: environment, parentId: wrk_smoke, name: Base Environment, data: { base: 'http://127.0.0.1:1' } }
  - { _id: env_ci, _type: environment, parentId: env_base, name: ci, data: {} }
  - _id: req_echo
    _type: request
    parentId: wrk_smoke
    name: echo
    method: GET
    url: '{{ base }}/echo'
    headers: [{ name: X-Secret, value: '{{ secret }}' }, { name: X-Trace, value: "{% faker 'guid' %}" }]
  - { _id: req_blocked, _type: request, parentId: wrk_smoke, name: blocked, method: GET, url: 'http://example.com/' }
  - { _id: fld_pass, _type: request_group, parentId: wrk_smoke, name: passing }
  - _id: req_pass
    _type: request
    parentId: fld_pass
    name: passes
    method: GET
    url: '{{ base }}/run/{{ row }}'
    assertions:
      - { id: a1, source: status, operator: equals, value: '200' }
      - { id: a2, source: body, operator: contains, value: echoed }
  - { _id: fld_fail, _type: request_group, parentId: wrk_smoke, name: failing }
  - { _id: req_fail, _type: request, parentId: fld_fail, name: fails, method: GET, url: '{{ base }}/run', assertions: [{ id: a1, source: status, operator: equals, value: '201' }] }
  - { _id: req_keyed, _type: request, parentId: wrk_smoke, name: keyed, method: GET, url: '{{ base }}/keyed?api_key={{ secret }}&page=1' }
`);
const matrixCollection = (reportAccess) => `_type: export
__export_format: 4
resources:
  - { _id: wrk_users, _type: workspace, parentId: null, name: Users API, scope: collection }
  - { _id: env_users, _type: environment, parentId: wrk_users, name: Base Environment, data: { base: '' } }
  - { _id: env_admin, _type: environment, parentId: env_users, name: Ann, data: { user: admin, password: '' }, testUser: { role: Admin, signInRequestId: req_login, checkRequestId: req_me } }
  - { _id: env_customer, _type: environment, parentId: env_users, name: Cas, data: { user: customer, password: '' }, testUser: { role: Customer, signInRequestId: req_login, checkRequestId: req_me } }
  - _id: req_login
    _type: request
    parentId: wrk_users
    name: Login
    method: POST
    url: '{{ base }}/login'
    body: { mimeType: application/x-www-form-urlencoded, params: [{ name: user, value: '{{ user }}' }, { name: password, value: '{{ password }}' }] }
  - { _id: req_me, _type: request, parentId: wrk_users, name: Me, method: GET, url: '{{ base }}/me', access: { '': refused, Admin: allowed, Customer: allowed } }
  - { _id: req_users, _type: request, parentId: wrk_users, name: Users, method: GET, url: '{{ base }}/users', access: { '': refused, Admin: allowed, Customer: refused } }
  - { _id: req_report, _type: request, parentId: wrk_users, name: Report, method: GET, url: '{{ base }}/report', access: { '': refused, Admin: allowed, Customer: ${reportAccess} } }
  - { _id: req_reset, _type: request, parentId: wrk_users, name: Reset, method: DELETE, url: '{{ base }}/users' }
`;
fs.writeFileSync(path.join(dir, 'matrix.yaml'), matrixCollection('refused'));
fs.writeFileSync(path.join(dir, 'matrix-holds.yaml'), matrixCollection('allowed'));
fs.writeFileSync(path.join(dir, 'rows.csv'), 'row\none\ntwo\n');
// a Git Sync checkout, as a mounted volume has it: one file per document (JSON is YAML too)
for (const doc of [
  { _id: 'wrk_repo', type: 'Workspace', parentId: null, name: 'From a repository', scope: 'collection' },
  { _id: 'req_repo', type: 'Request', parentId: 'wrk_repo', name: 'from the repo', method: 'GET', url: '{{ base }}/run/repo', assertions: [{ id: 'a1', source: 'status', operator: 'equals', value: '200' }] },
]) {
  fs.mkdirSync(path.join(dir, 'checkout', '.insomnium', doc.type), { recursive: true });
  fs.writeFileSync(path.join(dir, 'checkout', '.insomnium', doc.type, `${doc._id}.yml`), JSON.stringify(doc));
}
// the image runs as node (uid 1000), not as whoever made the 0700 temp dir
fs.chmodSync(dir, 0o755);
// where the runner writes its reports, writable by it too
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-run-out-'));
fs.chmodSync(out, 0o777);

const env = {
  INSOMNIUM_MCP_TOKEN: token,
  INSOMNIUM_ALLOWED_HOSTS: '127.0.0.1',
  INSOMNIUM_VAR_base: `http://127.0.0.1:${echo.address().port}`,
  INSOMNIUM_VAR_secret: 's3cret',
};
const args = ['--env', 'ci', '--port', String(port)];
let server;
let teamServer;
if (mode === '--bundle') {
  server = spawn(process.execPath, [target, '--collection', path.join(dir, 'collection.yaml'), ...args], { env: { ...process.env, ...env }, stdio: 'inherit' });
} else {
  const envArgs = Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
  execFileSync('docker', ['run', '-d', '--name', 'insomnium-server-smoke', '--network', 'host', '-v', `${dir}:/data:ro`, ...envArgs, target, '--collection', '/data/collection.yaml', ...args], { stdio: 'inherit' });
}

let failed = false;
const stop = () => {
  if (mode === '--image') {
    try {
      execFileSync('docker', ['logs', 'insomnium-server-smoke'], { stdio: 'inherit' });
      execFileSync('docker', ['rm', '-f', 'insomnium-server-smoke'], { stdio: 'ignore' });
    } catch { /* already gone */ }
    try {
      execFileSync('docker', ['logs', 'insomnium-team-smoke'], { stdio: 'inherit' });
      execFileSync('docker', ['rm', '-f', 'insomnium-team-smoke'], { stdio: 'ignore' });
    } catch { /* not started */ }
  } else {
    server.kill();
    teamServer?.kill();
  }
  echo.close();
  usersApi.close();
  forwardProxy.close();
};
// a command's exit code and output, without blocking: the echo server it
// sends to is in this process
const command = (file, commandArgs, commandEnv) => new Promise(resolve => {
  const child = spawn(file, commandArgs, { env: commandEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => {
    stdout += data;
  });
  child.stderr.on('data', data => {
    stderr += data;
  });
  child.on('close', status => resolve({ status, stdout, stderr }));
});
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  failed ||= !ok;
};

try {
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let attempt = 0; attempt < 60 && !up; attempt++) {
    up = await fetch(`${base}/health`).then(res => res.ok, () => false);
    if (!up) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  check(up, 'answers /health');

  let id = 0;
  const rpc = (method, params, authorization = `Bearer ${token}`) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', authorization },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  const call = async (name, args) => {
    const { result } = await (await rpc('tools/call', { name, arguments: args })).json();
    return { isError: !!result.isError, data: JSON.parse(result.content[0].text) };
  };

  check((await rpc('tools/list', {}, 'Bearer wrong')).status === 401, 'refuses a wrong token');
  const init = await (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } })).json();
  check(init.result?.serverInfo?.name === 'insomnium-server', 'initializes');

  const tools = (await (await rpc('tools/list', {})).json()).result.tools.map(tool => tool.name);
  check(tools.includes('send_http_request') && tools.includes('list_requests'), 'lists the read and send tools');
  check(!tools.some(name => /^(create|update|delete|add|remove|import)_/.test(name)), 'leaves out the tools that edit');

  const [workspace] = (await call('list_workspaces', {})).data;
  const requests = (await call('list_requests', { workspaceId: workspace.id })).data;
  const byName = name => requests.find(request => request.name === name).id;

  const sent = await call('send_http_request', { requestId: byName('echo') });
  check(!sent.isError && sent.data.statusCode === 200, `sends to an allowed host (${JSON.stringify(sent.data)})`);
  check(seen[0]?.url === '/echo' && seen[0]?.secret === 's3cret', 'renders the environment, with INSOMNIUM_VAR_ values');
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-4/.test(seen[0]?.trace || ''), 'renders template tags, faker loaded from the bundle');
  const response = await call('get_last_response', { requestId: byName('echo') });
  check(JSON.stringify(response.data).includes('echoed'), 'returns the response body');

  const blocked = await call('send_http_request', { requestId: byName('blocked') });
  check(blocked.isError && /not in INSOMNIUM_ALLOWED_HOSTS/.test(blocked.data.error), 'refuses a host that is not allowed');

  // the runner: the same bundle or image, as a command
  const run = (runArgs, extraEnv = {}) => {
    const runEnv = { INSOMNIUM_ALLOWED_HOSTS: '127.0.0.1', INSOMNIUM_VAR_base: env.INSOMNIUM_VAR_base, ...extraEnv };
    if (mode === '--bundle') {
      return command(process.execPath, [target, 'run', '--collection', path.join(dir, 'collection.yaml'), ...runArgs(dir, out)], { ...process.env, ...runEnv });
    }
    const envArgs = Object.entries(runEnv).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
    return command('docker', ['run', '--rm', '--network', 'host', '-v', `${dir}:/data:ro`, '-v', `${out}:/out`, ...envArgs, target, 'run', '--collection', '/data/collection.yaml', ...runArgs('/data', '/out')], process.env);
  };
  const passing = await run(data => ['--env', 'ci', '--folder', 'passing', '--data', path.join(data, 'rows.csv')]);
  check(passing.status === 0 && /passing \/ passes/.test(passing.stdout) && seen.some(({ url }) => url === '/run/two'), `run exits 0 when its assertions pass, once per data row (${passing.status}: ${passing.stdout}${passing.stderr})`);
  const failing = await run((_data, reports) => ['--env', 'ci', '--folder', 'failing', '--junit', path.join(reports, 'report.xml')]);
  const report = fs.existsSync(path.join(out, 'report.xml')) ? fs.readFileSync(path.join(out, 'report.xml'), 'utf8') : '';
  check(failing.status === 1 && /<failure message="Status code equals 201: got &quot;200&quot;"\/>/.test(report), `run exits 1 when one fails, and writes JUnit (${failing.status}: ${failing.stdout}${failing.stderr})`);
  const viaProxy = await run(data => ['--env', 'ci', '--folder', 'passing', '--data', path.join(data, 'rows.csv')], { HTTP_PROXY: `http://127.0.0.1:${forwardProxy.address().port}`, NO_PROXY: '' });
  check(viaProxy.status === 0 && proxied.some(url => url.endsWith('/run/one')), `run sends through HTTP_PROXY (${viaProxy.status}, ${proxied.length} through it: ${viaProxy.stdout}${viaProxy.stderr})`);
  if (mode === '--bundle') {
    // response bodies and timelines hold credentials: nothing of a command's stays behind
    const temp = path.join(out, 'temp');
    fs.mkdirSync(temp);
    const inTemp = { TMPDIR: temp, TEMP: temp, TMP: temp };
    const kept = await run(() => ['--env', 'ci', '--folder', 'failing'], inTemp);
    check(kept.status === 1 && fs.readdirSync(temp).length === 0, `run leaves nothing in the temporary folder (${kept.status}: ${fs.readdirSync(temp).join(', ')})`);
    const named = path.join(out, 'named');
    await run(() => ['--env', 'ci', '--folder', 'failing'], { ...inTemp, INSOMNIA_DATA_PATH: named });
    check(fs.readdirSync(path.join(named, 'responses')).length > 0, 'run keeps a data folder that INSOMNIA_DATA_PATH names');
  }
  const fuzzArgs = file => ['fuzz', '--collection', file, '--env', 'ci', '--request', 'keyed', '--i-may-test-this-api', '--positions', 'Query: page', '--lists', 'types', '--no-fail'];
  const fuzzEnv = { INSOMNIUM_ALLOWED_HOSTS: '127.0.0.1', INSOMNIUM_VAR_base: env.INSOMNIUM_VAR_base, INSOMNIUM_VAR_secret: env.INSOMNIUM_VAR_secret };
  const fuzzed = mode === '--bundle'
    ? await command(process.execPath, [target, ...fuzzArgs(path.join(dir, 'collection.yaml'))], { ...process.env, ...fuzzEnv })
    : await command('docker', ['run', '--rm', '--network', 'host', '-v', `${dir}:/data:ro`, ...Object.entries(fuzzEnv).flatMap(([name, value]) => ['-e', `${name}=${value}`]), target, ...fuzzArgs('/data/collection.yaml')], process.env);
  check(/keyed\?api_key=\*\*\*REDACTED\*\*\*&page=1/.test(fuzzed.stdout) && !fuzzed.stdout.includes(env.INSOMNIUM_VAR_secret), `fuzz masks the credentials in the URL it prints (${fuzzed.status}: ${fuzzed.stdout}${fuzzed.stderr})`);
  // the access matrix: each user signed in with its own password, held against what the requests say
  const matrix = (file, extraEnv = {}, extraArgs = () => []) => {
    const matrixEnv = {
      INSOMNIUM_ALLOWED_HOSTS: '127.0.0.1', INSOMNIUM_VAR_base: `http://127.0.0.1:${usersApi.address().port}`,
      INSOMNIUM_USER_ADMIN_VAR_password: 'admin-password', INSOMNIUM_USER_CUSTOMER_VAR_password: 'customer-password', ...extraEnv,
    };
    const matrixArgs = (data, reports) => ['security', '--matrix', '--i-may-test-this-api', '--collection', mode === '--bundle' ? path.join(data, file) : `${data}/${file}`, ...extraArgs(reports)];
    return mode === '--bundle'
      ? command(process.execPath, [target, ...matrixArgs(dir, out)], { ...process.env, ...matrixEnv })
      : command('docker', ['run', '--rm', '--network', 'host', '-v', `${dir}:/data:ro`, '-v', `${out}:/out`, ...Object.entries(matrixEnv).flatMap(([name, value]) => ['-e', `${name}=${value}`]), target, ...matrixArgs('/data', '/out')], process.env);
  };
  const outputOf = ({ status, stdout, stderr }) => `(${status}: ${stdout}${stderr})`;
  const leftOpen = await matrix('matrix.yaml', {}, reports => ['--json', path.posix.join(reports, 'matrix.json'), '--html', path.posix.join(reports, 'matrix.html'), '--markdown', path.posix.join(reports, 'matrix.md')]);
  const matrixReport = name => fs.existsSync(path.join(out, name)) ? fs.readFileSync(path.join(out, name), 'utf8') : '';
  const cells = matrixReport('matrix.json') ? Object.fromEntries(JSON.parse(matrixReport('matrix.json')).collections[0].requests.map(({ name, cells }) => [name, cells.map(({ state }) => state).join()])) : {};
  check(leftOpen.status === 1 && cells.Report === 'expected,unexpected,expected' && cells.Users === 'expected,expected,expected' && cells.Me === 'expected,expected,expected', `security --matrix finds the request left open, and that alone ${JSON.stringify(cells)} ${outputOf(leftOpen)}`);
  // 2 sign-ins, 2 checks each, and 3 requests as each user and as nobody
  check(calls.length === 15 && !calls.some(({ method }) => method === 'DELETE'), `security --matrix sends as many as it says, and never a DELETE (${calls.length}: ${JSON.stringify(calls)})`);
  const said = [leftOpen.stdout, leftOpen.stderr, ...['matrix.json', 'matrix.html', 'matrix.md'].map(matrixReport)];
  check(said.every((text, index) => index === 1 || text.includes('Customer')) && !said.some(text => /-password|sid=|s-admin|only for looking at/.test(text)), 'security --matrix writes no password, cookie or body in its reports');
  const holds = await matrix('matrix-holds.yaml');
  check(holds.status === 0, `security --matrix exits 0 when every expectation holds ${outputOf(holds)}`);
  const wrongPassword = await matrix('matrix-holds.yaml', { INSOMNIUM_USER_CUSTOMER_VAR_password: 'wrong' });
  check(wrongPassword.status === 1 && /Could not be tested: Cas \(Customer\)/.test(wrongPassword.stdout), `security --matrix fails when a user can't sign in ${outputOf(wrongPassword)}`);
  const hostRefused = await matrix('matrix-holds.yaml', { INSOMNIUM_ALLOWED_HOSTS: 'api.example.com' });
  check(hostRefused.status === 1 && /INSOMNIUM_ALLOWED_HOSTS/.test(hostRefused.stdout), `security --matrix sends to no host that isn't allowed ${outputOf(hostRefused)}`);
  const noUsers = await matrix('collection.yaml');
  check(noUsers.status === 2, `security --matrix exits 2 without test users ${outputOf(noUsers)}`);
  const repoEnv = { INSOMNIUM_ALLOWED_HOSTS: '127.0.0.1', INSOMNIUM_VAR_base: env.INSOMNIUM_VAR_base };
  const fromRepo = mode === '--bundle'
    ? await command(process.execPath, [target, 'run', '--repo', path.join(dir, 'checkout')], { ...process.env, ...repoEnv })
    : await command('docker', ['run', '--rm', '--network', 'host', '-v', `${dir}:/data:ro`, ...Object.entries(repoEnv).flatMap(([name, value]) => ['-e', `${name}=${value}`]), target, 'run', '--repo', '/data/checkout'], process.env);
  check(fromRepo.status === 0 && seen.some(({ url }) => url === '/run/repo'), `run reads a mounted Git Sync checkout (--repo) (${fromRepo.status}: ${fromRepo.stdout}${fromRepo.stderr})`);

  // the team server: accounts, a collection, and a push and a clone with git
  const teamPort = await freePort();
  const teamData = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-team-'));
  // the image runs as node (uid 1000)
  fs.chmodSync(teamData, 0o777);
  const teamEnv = { INSOMNIUM_TEAM_ADMIN: 'kim', INSOMNIUM_TEAM_ADMIN_PASSWORD: 'smoke test password' };
  if (mode === '--bundle') {
    teamServer = spawn(process.execPath, [target, 'team', '--data', teamData, '--host', '127.0.0.1', '--port', String(teamPort)], { env: { ...process.env, ...teamEnv }, stdio: 'inherit' });
  } else {
    execFileSync('docker', ['run', '-d', '--name', 'insomnium-team-smoke', '--network', 'host', '-v', `${teamData}:/data`, ...Object.entries(teamEnv).flatMap(([name, value]) => ['-e', `${name}=${value}`]), target, 'team', '--port', String(teamPort)], { stdio: 'inherit' });
  }
  const teamBase = `http://127.0.0.1:${teamPort}`;
  let teamUp = false;
  for (let attempt = 0; attempt < 60 && !teamUp; attempt++) {
    teamUp = await fetch(`${teamBase}/health`).then(res => res.ok, () => false);
    if (!teamUp) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  check(teamUp, 'team: answers /health');
  const kim = `Basic ${Buffer.from('kim:smoke test password').toString('base64')}`;
  const teamApi = async (method, route, body) => {
    const res = await fetch(`${teamBase}/api${route}`, { method, headers: { Authorization: kim, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  check((await fetch(`${teamBase}/api/me`)).status === 401, 'team: refuses a call without a sign-in');
  check((await teamApi('GET', '/me')).body.admin === true, 'team: makes the first admin from INSOMNIUM_TEAM_ADMIN');
  const made = await teamApi('POST', '/collections', { name: 'Smoke API' });
  check(made.status === 201 && made.body.cloneUrl === `${teamBase}/git/smoke-api.git`, `team: makes a collection (${JSON.stringify(made.body)})`);
  const { secret } = (await teamApi('POST', '/tokens', { label: 'smoke' })).body;
  const authed = `${teamBase.replace('http://', `http://kim:${secret}@`)}/git/smoke-api.git`;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-team-work-'));
  const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  await command('git', ['-C', work, 'init', '-q', '--initial-branch=main'], gitEnv);
  fs.writeFileSync(path.join(work, 'request.yml'), 'name: smoke\n');
  await command('git', ['-C', work, 'add', '.'], gitEnv);
  await command('git', ['-C', work, '-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.com', 'commit', '-q', '-m', 'first'], gitEnv);
  const pushed = await command('git', ['-C', work, 'push', authed, 'main'], gitEnv);
  check(pushed.status === 0, `team: takes a push with a token (${pushed.stderr})`);
  const clone = path.join(work, 'clone');
  const cloned = await command('git', ['clone', '-q', authed, clone], gitEnv);
  check(cloned.status === 0 && fs.existsSync(path.join(clone, 'request.yml')), `team: serves a clone (${cloned.stderr})`);
  const refused = await command('git', ['-C', work, 'push', `${teamBase.replace('http://', 'http://kim:wrong-password@')}/git/smoke-api.git`, 'main'], gitEnv);
  check(refused.status !== 0, 'team: refuses a push with a wrong password');
  const audit = (await teamApi('GET', '/collections/smoke-api/audit')).body;
  check(audit.some(entry => entry.action === 'push' && entry.user === 'kim'), 'team: logs the push');
} catch (err) {
  check(false, `ran without errors: ${err.stack}`);
} finally {
  stop();
}
process.exit(failed ? 1 : 0);
