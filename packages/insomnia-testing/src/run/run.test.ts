import { describe, expect, it, jest  } from '@jest/globals';
import { readdirSync } from 'fs';
import { tmpdir } from 'os';

import type { SendRequestCallback } from './insomnia';
import { runTests } from './run';

const exampleTest = `
const { expect } = chai;
describe('Example', () => {
  it('should be true', async () => expect(true).to.equal(true));
  it('should fail', async () => expect(true).to.equal(false));
});
`;

const exampleTestWithRequest = `
const { expect } = chai;
describe('Example', () => {
  it('should be true', async () => {
    const resp = await insomnia.send('req_123');
    expect(resp.status).to.equal(200);
  });
});
`;

const exampleEmptySuite = `
const { expect } = chai;
describe('Example', () => {
});
`;

describe('run', () => {
  const getMockedSendRequest = () => jest.fn<SendRequestCallback<{status: number}>>().mockResolvedValue({ status: 200 });

  it('runs a mocha suite', async () => {
    const { stats } = await runTests(exampleTest, { sendRequest: getMockedSendRequest() });
    expect(stats.passes).toBe(1);
    expect(stats.tests).toBe(2);
    expect(stats.failures).toBe(1);
  });

  it('runs empty mocha suite', async () => {
    const { stats } = await runTests(exampleEmptySuite, { sendRequest: getMockedSendRequest() });
    expect(stats.passes).toBe(0);
    expect(stats.tests).toBe(0);
    expect(stats.failures).toBe(0);
  });

  it('works on multiple files', async () => {
    const { stats } = await runTests([exampleTest, exampleTest], { sendRequest: getMockedSendRequest() });
    expect(stats.passes).toBe(2);
    expect(stats.tests).toBe(4);
    expect(stats.failures).toBe(2);
  });

  it('calls sendRequest() callback', async () => {
    const sendRequest = getMockedSendRequest();

    const { stats } = await runTests(
      exampleTestWithRequest,
      { sendRequest },
    );

    expect(sendRequest).toHaveBeenCalledWith('req_123');
    expect(stats.passes).toBe(1);
  });

  it('runs one at a time, and leaves nothing behind', async () => {
    const left = () => readdirSync(tmpdir()).filter(name => name.startsWith('insomnia-testing-'));
    const before = new Set(left());
    const slowly = async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return { status: 200 };
    };
    const twice = exampleTestWithRequest.replace('const resp', "await insomnia.send('req_1');\n    const resp");
    const results = await Promise.all([
      runTests(exampleTestWithRequest, { sendRequest: slowly }),
      runTests('not valid JavaScript', { sendRequest: slowly }).catch(() => null),
      runTests(twice, { sendRequest: slowly }),
    ]);
    expect(results.map(result => result?.stats.passes)).toEqual([1, undefined, 1]);

    await new Promise(resolve => setTimeout(resolve, 200));
    expect(left().filter(name => !before.has(name))).toEqual([]);
  });

  it('throws on invalid JavaScript', async () => {
    let err;

    try {
      await runTests('this is invalid', { sendRequest: getMockedSendRequest() });
    } catch (e) {
      err = e;
    }

    expect(err).not.toBeNull();
  });

  it("ends for a test whose error can't be written as JSON", async () => {
    const throwing = (value: string) => exampleTestWithRequest.replace('const resp', `throw Object.assign(new Error('failed'), { value: ${value} });\n    const resp`);
    for (const value of ['10n', '(() => { const a = Object.create(null); a.a = a; return a; })()', "{ toJSON() { throw new Error('no'); } }"]) {
      const results = await runTests(throwing(value), { sendRequest: getMockedSendRequest() });
      expect(results.stats.failures).toBe(1);
      expect(results.failures[0].err).toMatchObject({ message: 'failed' });
    }
  });
});
