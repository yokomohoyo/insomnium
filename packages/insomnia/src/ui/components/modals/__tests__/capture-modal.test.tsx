import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import { getRenderedRequestAndContext } from '../../../../common/render';
import type { CapturedExchange } from '../../../../main/capture-proxy';
import { parseRequestBody } from '../../../../main/network/request-body';
import * as models from '../../../../models';
import { capturedBody, exchangeRequest } from '../capture-modal';

describe('a captured body, saved as a request', () => {
  it('sends a form as it was', () => {
    const body = capturedBody('user=kim&note=a+b%26c', 'application/x-www-form-urlencoded');
    expect(parseRequestBody({ body, method: 'POST' })).toBe('user=kim&note=a+b%26c');
  });

  it('keeps anything else as text', () => {
    expect(capturedBody('{"a":1}', 'application/json')).toEqual({ mimeType: 'application/json', text: '{"a":1}' });
    expect(capturedBody('')).toEqual({});
  });
});

describe('a captured exchange, saved as a request', () => {
  beforeEach(globalBeforeEach);
  // what's sent of it, in a collection with a variable of its own
  const sent = async (exchange: Partial<CapturedExchange>, patch = {}) => {
    const workspace = await models.workspace.create({ name: 'Captured' });
    await models.environment.update(await models.environment.getOrCreateForParentId(workspace._id), { data: { word: 'rendered' } });
    const request = await models.request.create({
      ...exchangeRequest({ method: 'POST', url: 'http://example.com/', requestHeaders: [], requestBody: '', ...exchange } as CapturedExchange), ...patch, parentId: workspace._id,
    });
    return { request, sent: (await getRenderedRequestAndContext({ request })).request };
  };
  const text = '{"a":"{{ word }}","b":"{% now %}{# c #}"}';

  it('is sent as it was captured, whatever looks like a template in it', async () => {
    const exchange = { url: 'http://example.com/?q={{word}}', requestHeaders: [{ name: 'X-{{word}}', value: '{{ word }}' }, { name: 'Content-Type', value: 'application/json' }], requestBody: text };
    for (const patch of [{}, { settingDisableRenderRequestBody: true }]) {
      const { sent: { url, headers, body } } = await sent(exchange, patch);
      expect({ url, headers, text: body.text }).toEqual({ url: exchange.url, headers: exchange.requestHeaders, text });
    }
    const form = await sent({ requestHeaders: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], requestBody: 'a=%7B%7B+word+%7D%7D' });
    expect(form.sent.body.params).toEqual([{ name: 'a', value: '{{ word }}' }]);
  });

  it('is kept as plain text otherwise, and takes a variable typed in it', async () => {
    const { request } = await sent({ requestBody: '{"a":{"b":1}}' });
    expect(request.body.text).toBe('{"a":{"b":1}}');
    expect((await sent({ requestBody: text }, { url: '{{ word }}/x' })).sent.url).toBe('http://rendered/x');
  });
});
