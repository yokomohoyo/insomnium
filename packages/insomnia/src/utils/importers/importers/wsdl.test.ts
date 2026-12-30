import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import path from 'path';

import { convert } from './wsdl';

const prefixed = fs.readFileSync(path.join(__dirname, 'fixtures/wsdl/calculator-input.wsdl'), 'utf8');

describe('WSDL import', () => {
  it("reads WSDL that's the default namespace, or has another prefix, as it does wsdl:", async () => {
    const urls = async (text: string) => (await convert(text) as any[])?.map(resource => [resource.name, resource.url]);
    const expected = await urls(prefixed);
    expect(expected.length).toBeGreaterThan(1);
    const unprefixed = prefixed.replace('xmlns:wsdl=', 'xmlns=').replace(/(<\/?)wsdl:/g, '$1');
    expect(unprefixed).not.toContain('wsdl:');
    expect(await urls(unprefixed)).toEqual(expected);
    expect(await urls(prefixed.replace('xmlns:wsdl=', 'xmlns:w=').replace(/(<\/?)wsdl:/g, '$1w:'))).toEqual(expected);
  });

  it('has what looks like a template as text', async () => {
    const requests = await convert(prefixed.replace(/soapAction="[^"]*"/g, 'soapAction="{% file \'/a\' %}{{ b }}"')) as any[];
    const actions = requests.flatMap(({ headers }) => headers || []).filter(({ name }) => name === 'SOAPAction').map(({ value }) => value);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions[0]).toBe("{\u2063% file '/a' %}{\u2063{ b }}");
  });

  it('leaves other definitions alone', async () => {
    expect(await convert('<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"></definitions>')).toBeNull();
  });
});
