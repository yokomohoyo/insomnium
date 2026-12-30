import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import electron from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import { getRenderedRequestAndContext } from '../../common/render';
import * as models from '../../models';
import * as networkUtils from '../../network/network';
import { listRunnableRequests, runRequests } from '../../network/runner';
import { asLiteral } from '../../templating/literal';
import { runAfterResponseScript, runPreRequestScript } from '../request-scripts';
import { runInSandbox } from '../sandbox';

window.app = electron.app;

describe('request scripts', () => {
  let workspaceId: string;
  let subEnvironmentId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspaceId = (await models.workspace.create({ name: 'Scripts' }))._id;
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(base, { data: { host: 'http://localhost' } });
    subEnvironmentId = (await models.environment.create({ parentId: base._id, name: 'staging', data: { stage: 'staging' } }))._id;
  });

  it('runs the pre-request script: its request changes and variables go into the send, its environment changes are kept', async () => {
    const request = await models.request.create({
      parentId: workspaceId,
      url: '{{ host }}/{{ path }}',
      headers: [{ name: 'X-Stage', value: '{{ stage }}' }],
      preRequestScript: "insomnia.variables.set('path', 'users'); insomnia.request.headers.add({ key: 'X-Added', value: 'yes' }); insomnia.environment.set('seen', true); console.log('pre');",
    });
    const scripted = await runPreRequestScript(request, { environmentId: subEnvironmentId });
    expect(scripted.logs).toEqual([{ level: 'log', message: 'pre' }]);

    const { request: rendered } = await getRenderedRequestAndContext({ request: scripted.request, environmentId: subEnvironmentId, iterationData: scripted.variables });
    expect(rendered.url).toBe('http://localhost/users');
    expect(rendered.headers).toEqual([{ name: 'X-Stage', value: 'staging' }, { name: 'X-Added', value: 'yes' }]);
    // the environment in use keeps what the script set; the request itself is unchanged
    expect((await models.environment.getById(subEnvironmentId))?.data).toEqual({ stage: 'staging', seen: true });
    expect((await models.request.getById(request._id))?.headers).toHaveLength(1);
  });

  it('stops the send when the pre-request script fails', async () => {
    const request = await models.request.create({ parentId: workspaceId, preRequestScript: "throw new Error('nope');" });
    await expect(runPreRequestScript(request)).rejects.toThrow('The pre-request script failed: Error: nope (line 1)');
  });

  it("adds the after-response script's tests to the response's results", async () => {
    const request = await models.request.create({
      parentId: workspaceId,
      url: 'http://localhost/',
      assertions: [{ id: 'a1', source: 'status', operator: 'equals', value: '200' }],
      afterResponseScript: "insomnia.test('echoes the url', () => insomnia.expect(insomnia.response.json().options.URL).to.equal('http://localhost/')); insomnia.test('is 404', () => insomnia.response.to.have.status(404)); insomnia.baseEnvironment.set('code', insomnia.response.code);",
    });
    const settings = await models.settings.getOrCreate();
    const { request: rendered, context } = await getRenderedRequestAndContext({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(rendered, [], null, settings);
    const patch = await networkUtils.responseTransform(response, null, rendered, context, { preRequestLogs: [{ level: 'log', message: 'from before' }] });

    expect(patch.assertionResults?.map(({ passed, message }) => ({ passed, message }))).toEqual([
      { passed: true, message: 'Status code equals 200' },
      { passed: true, message: 'echoes the url' },
      { passed: false, message: 'is 404: expected response to have status code 404 but got 200' },
    ]);
    expect(patch.scriptLogs).toEqual([{ level: 'log', message: 'from before' }]);
    expect((await models.environment.getOrCreateForParentId(workspaceId)).data).toEqual({ host: 'http://localhost', code: 200 });
  });

  it('reports a failed after-response script as a failed result, and skips failed sends', async () => {
    const request = await models.request.create({ parentId: workspaceId, afterResponseScript: 'insomnia.response.json();' });
    const notJson = { elapsedTime: 1, statusCode: 200, bodyPath: '', bytesContent: 0 } as any;
    const { results } = await runAfterResponseScript(request, notJson);
    expect(results).toEqual([{ id: 'script_error', passed: false, message: expect.stringMatching(/^The after-response script failed: SyntaxError: The response body is not JSON/) }]);
    expect(await runAfterResponseScript(request, { elapsedTime: 0, error: 'Could not resolve host' })).toEqual({ results: [], logs: [] });
  });

  it('keeps the tests from before an after-response script failed, or ran too long', async () => {
    const tests = "insomnia.test('first', () => { throw new Error('no'); }); insomnia.test('second', () => {}); insomnia.environment.set('seen', 1);";
    const response = { elapsedTime: 1, statusCode: 200, bodyPath: '', bytesContent: 0 } as any;
    const request = await models.request.create({ parentId: workspaceId, afterResponseScript: `${tests} missing();` });

    expect((await runAfterResponseScript(request, response)).results).toEqual([
      { id: 'script_test_1', passed: false, message: 'first: no' },
      { id: 'script_test_2', passed: true, message: 'second' },
      { id: 'script_error', passed: false, message: expect.stringContaining('missing') },
    ]);
    // but not what it had set
    expect((await models.environment.getOrCreateForParentId(workspaceId)).data).not.toHaveProperty('seen');

    const slow = await runInSandbox<{ tests: object[] }>(`${tests} while (true) {}`, { request: { url: '', headers: [], parameters: [], body: {} }, environment: {}, baseEnvironment: {}, globals: {}, variables: {}, iterationData: {}, tests: [] }, { timeoutMs: 500 });
    expect(slow.error).toBe('It ran for more than 0.5 seconds');
    expect(slow.partial?.tests).toHaveLength(2);
  });

  it('keeps what the after-response script set to visualize, within limits', async () => {
    const response = { elapsedTime: 1, statusCode: 201, bodyPath: '', bytesContent: 0 } as any;
    const visualized = await models.request.create({ parentId: workspaceId, afterResponseScript: "pm.visualizer.set('<b>{{code}}</b>', { code: pm.response.code });" });
    expect(await runAfterResponseScript(visualized, response)).toEqual({ results: [], logs: [], visualization: { template: '<b>{{code}}</b>', data: { code: 201 } } });

    const cleared = await models.request.create({ parentId: workspaceId, afterResponseScript: "insomnia.visualizer.set('<b>{{code}}</b>'); insomnia.visualizer.clear();" });
    expect((await runAfterResponseScript(cleared, response)).visualization).toBeUndefined();

    const tooLarge = await models.request.create({ parentId: workspaceId, afterResponseScript: "pm.visualizer.set('{{x}}', { x: 'x'.repeat(1100000) });" });
    const { results, visualization } = await runAfterResponseScript(tooLarge, response);
    expect(visualization).toBeUndefined();
    expect(results).toEqual([{ id: 'script_visualization', passed: false, message: 'The visualization is larger than 1 MB: visualize less of the response' }]);
  });

  describe('text a script sets, that may be from a response', () => {
    // the header X, once the script is run and the request rendered
    const send = async (preRequestScript: string, { patch = {}, iterationData }: { patch?: object; iterationData?: Record<string, unknown> } = {}) => {
      const request = await models.request.create({ parentId: workspaceId, url: 'http://localhost/', preRequestScript, ...patch });
      const scripted = await runPreRequestScript(request, { iterationData });
      const { request: rendered } = await getRenderedRequestAndContext({ request: scripted.request, iterationData: { ...iterationData, ...scripted.variables } });
      return { ...rendered, x: rendered.headers.find(({ name }) => name === 'X')?.value };
    };
    const answer = async (value: unknown, afterResponseScript = "insomnia.environment.set('token', insomnia.response.json().token);") => {
      const bodyPath = path.join(dir, 'answer');
      fs.writeFileSync(bodyPath, JSON.stringify({ token: value }));
      const request = await models.request.create({ parentId: workspaceId, afterResponseScript });
      const { results } = await runAfterResponseScript(request, { elapsedTime: 1, statusCode: 200, bodyPath, bodyCompression: null } as any);
      expect(results).toEqual([]);
    };
    const add = (value: string) => `insomnia.request.headers.add({ key: 'X', value: ${value} });`;
    const token = "insomnia.environment.get('token')";
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-text-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it.each(['{{ host }}', '{{ _ | dump }}', "{% base64 'encode', 'normal', 'x' %}", '{# a #}', '% now %}', '{ {{ host }} }'])('sends %s as it is', async text => {
      await answer(text);
      // as a variable, and copied into each part of the request
      expect((await send('', { patch: { headers: [{ name: 'X', value: '{{ token }}' }] } })).x).toBe(text);
      expect((await send(add(token))).x).toBe(text);
      expect((await send(`insomnia.variables.set('mine', ${token}); ${add("'{{ mine }}'")}`)).x).toBe(text);
      const sent = await send(`insomnia.request.url.query.add({ key: ${token}, value: ${token} }); insomnia.request.url = insomnia.request.url.toString().replace('localhost/', 'localhost/' + ${token}); insomnia.request.body.raw = ${token};`,
        { patch: { body: { mimeType: 'text/plain', text: 'a' } } });
      expect({ url: sent.url, body: sent.body.text, parameters: sent.parameters }).toEqual({ url: `http://localhost/${text}`, body: text, parameters: [{ name: text, value: text }] });
      expect((await send(add("'{' + insomnia.environment.get('token').slice(1)"))).x).toBe(`{${text.slice(1)}`);
      expect((await send(add("insomnia.iterationData.get('token')"), { iterationData: { token: asLiteral(text) } })).x).toBe(text);
    });

    it('runs no tag a data row holds, and fills in its variables', async () => {
      const iterationData = { tag: "{% base64 'encode', 'normal', 'x' %}", at: '{{ host }}/a' };
      expect((await send(add("insomnia.iterationData.get('tag')"), { iterationData })).x).toBe(iterationData.tag);
      expect((await send(add("insomnia.iterationData.get('at')"), { iterationData })).x).toBe('http://localhost/a');
    });

    it('is a template where the user wrote it: in the script, the request or an environment', async () => {
      const base = await models.environment.getOrCreateForParentId(workspaceId);
      await models.environment.update(base, { data: { host: 'http://localhost', at: '{{ host }}/env' } });
      expect((await send(add("'{{host}}/' + 1"))).x).toBe('http://localhost/1');
      expect((await send(add("insomnia.environment.get('at') + '/1'"))).x).toBe('http://localhost/env/1');
      expect((await send(add("'{% base64 \\'encode\\', \\'normal\\', \\'x\\' %}'"))).x).toBe('eA==');
      const changed = await send("insomnia.request.url = insomnia.request.url + '?a=1'; insomnia.request.body.raw = insomnia.request.body.raw + '!';",
        { patch: { url: '{{ host }}/x', body: { mimeType: 'text/plain', text: "{{ host }} {% base64 'encode', 'normal', 'x' %}" } } });
      expect([changed.url, changed.body.text]).toEqual(['http://localhost/x', 'http://localhost eA==!']);
      expect(changed.parameters).toEqual([{ name: 'a', value: '1' }]);

      await answer('x', "insomnia.environment.set('saved', '{{host}}/' + insomnia.response.json().token);");
      const headers = [{ name: 'X', value: '{{ saved }}' }];
      expect((await send('', { patch: { headers } })).x).toBe('http://localhost/x');
      // and still, copied by another script
      expect((await send(add("insomnia.environment.get('saved')"))).x).toBe('http://localhost/x');
    });

    it("isn't one when a response has the same text as the user's", async () => {
      await answer('{{ host }}', "const own = '{{ host }}'; insomnia.environment.set('token', insomnia.response.json().token);");
      expect((await send(add(token), { patch: { headers: [{ name: 'Y', value: '{{ host }}' }] } })).x).toBe('{{ host }}');
      expect((await send(add(token), { patch: { headers: [{ name: 'X', value: '{{ host }}', disabled: true }] } })).x).toBe('{{ host }}');
    });

    it('leaves the rest of the request as it was, and the body alone when it is not rendered', async () => {
      await answer('{{ host }}');
      const sent = await send(add(token), { patch: { url: '{{ host }}/x', headers: [{ name: 'Y', value: '{{ host }}' }, { name: 'Z', value: asLiteral('{{ host }}') }] } });
      expect(sent.url).toBe('http://localhost/x');
      expect(sent.headers.map(({ value }) => value)).toEqual(['http://localhost', '{{ host }}', '{{ host }}']);
      const unrendered = await send(`insomnia.request.body.raw = ${token};`, { patch: { settingDisableRenderRequestBody: true } });
      expect(unrendered.body.text).toBe('{{ host }}');
    });
  });

  it("doesn't render a script's {{ }}, which is code", async () => {
    const request = await models.request.create({ parentId: workspaceId, preRequestScript: "const t = '{{ host }}';", afterResponseScript: '// {{ nope }}' });
    const { request: rendered } = await getRenderedRequestAndContext({ request });
    expect(rendered.preRequestScript).toBe("const t = '{{ host }}';");
    expect(rendered.afterResponseScript).toBe('// {{ nope }}');
  });

  it('chains through the environment in a run: one request saves what the next sends', async () => {
    await models.request.create({ parentId: workspaceId, name: 'login', metaSortKey: 1, url: 'http://localhost/login', afterResponseScript: "insomnia.environment.set('token', 'from-login');" });
    await models.request.create({ parentId: workspaceId, name: 'me', metaSortKey: 2, url: 'http://localhost/{{ token }}' });
    const summary = await runRequests(await listRunnableRequests(workspaceId));
    expect(summary.results.map(({ name, url }) => [name, url])).toEqual([['login', 'http://localhost/login'], ['me', 'http://localhost/from-login']]);
  });
});
