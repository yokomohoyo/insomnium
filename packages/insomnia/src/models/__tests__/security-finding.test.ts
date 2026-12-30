import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { database as db } from '../../common/database';
import * as models from '../index';
import { init, keep, MOST_FINDINGS, parentIdOf, type SecurityFinding } from '../security-finding';

// what a draft has: nothing of what the user makes of it
const { state: _state, reason: _reason, acceptedSeverity: _accepted, fixedBy: _fixedBy, retested: _retested, retestSaid: _said, ...empty } = init();
const found = (patch: Partial<typeof empty> = {}): typeof empty => ({
  ...empty, requestId: 'req_1', source: 'test', ruleId: 'rate-limit', title: 'No sign of a rate limit', severity: 'medium', foundSeverity: 'medium', found: 1, ...patch,
});
const all = () => models.securityFinding.findByWorkspaceId('wrk_1');
const setState = (finding: SecurityFinding, patch: Partial<SecurityFinding>) => models.securityFinding.update(finding, patch);

describe('security finding', () => {
  beforeEach(globalBeforeEach);

  it('has a type and a prefix of its own, and is never synced or copied', () => {
    // (two old models share one)
    const prefixes = models.all().map(({ prefix }) => prefix).filter(prefix => prefix !== 'crt');
    expect(prefixes.filter(prefix => prefix === 'sfn')).toHaveLength(1);
    expect(new Set(models.types()).size).toBe(models.types().length);
    expect(models.securityFinding).toMatchObject({ canSync: false, canDuplicate: false });
  });

  it('is kept once for each request, source, rule and part', async () => {
    const { finding, outcome } = await keep('wrk_1', found({ evidence: '100 requests in a row' }));
    expect(outcome).toBe('kept');
    expect(finding).toMatchObject({ parentId: parentIdOf('wrk_1'), state: 'open', found: 1 });
    const again = await keep('wrk_1', found({ evidence: '50 requests in a row', found: 2 }));
    expect(again).toMatchObject({ outcome: 'updated', finding: { _id: finding._id, evidence: '50 requests in a row', found: 2 } });
    for (const patch of [{ requestId: 'req_2' }, { source: 'response' }, { ruleId: 'cookie-flags' }, { part: 'sid' }] as const) {
      expect((await keep('wrk_1', found(patch))).outcome).toBe('kept');
    }
    expect((await keep('wrk_2', found())).outcome).toBe('kept');
    expect(await all()).toHaveLength(5);
  });

  it("isn't made without a collection", () => {
    expect(() => models.securityFinding.create({ title: 'x' })).toThrow('New SecurityFinding missing `parentId`');
  });

  it('is one when it is kept several times at once', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, index) => keep('wrk_1', found({ found: index }))));
    expect(await all()).toHaveLength(1);
  });

  it("keeps the user's note and the worse severity when it's kept again", async () => {
    await keep('wrk_1', found({ note: 'mine', severity: 'high' }));
    expect((await keep('wrk_1', found({ severity: 'low' }))).finding).toMatchObject({ note: 'mine', severity: 'high', foundSeverity: 'medium' });
    expect((await keep('wrk_1', found({ note: 'new' }))).finding).toMatchObject({ note: 'new', severity: 'high' });
  });

  it('is open again when it was fixed', async () => {
    const { finding } = await keep('wrk_1', found());
    await setState(finding, { state: 'fixed', fixedBy: 'retest' });
    expect(await keep('wrk_1', found())).toMatchObject({ outcome: 'reopened', finding: { state: 'open', fixedBy: '' } });
  });

  it.each(['accepted', 'falsePositive'] as const)('stays %s, unless it is worse than it was then', async state => {
    const { finding } = await keep('wrk_1', found());
    await setState(finding, { state, reason: 'known', acceptedSeverity: 'medium' });
    expect(await keep('wrk_1', found())).toMatchObject({ outcome: 'settled', finding: { state, reason: 'known' } });
    expect(await keep('wrk_1', found({ foundSeverity: 'low', severity: 'low' }))).toMatchObject({ outcome: 'settled' });
    expect(await keep('wrk_1', found({ foundSeverity: 'high', severity: 'high' }))).toMatchObject({ outcome: 'reopened', finding: { state: 'open', acceptedSeverity: '' } });
  });

  it("isn't made anew by an update when it was deleted meanwhile", async () => {
    const { finding } = await keep('wrk_1', found());
    await models.securityFinding.remove(finding);
    expect(await setState(finding, { note: 'x' })).toBeNull();
    expect(await all()).toEqual([]);
  });

  it(`is refused past ${MOST_FINDINGS}, while those there can still be kept again`, async () => {
    for (let index = 0; index < MOST_FINDINGS; index++) {
      await db.insert({ ...init(), ...found({ part: String(index) }), _id: `sfn_${index}`, type: 'SecurityFinding', parentId: parentIdOf('wrk_1'), created: 1, modified: 1, isPrivate: false, name: '' } as SecurityFinding);
    }
    await expect(keep('wrk_1', found({ part: 'one more' }))).rejects.toThrow('This collection has 500 findings');
    expect(await all()).toHaveLength(MOST_FINDINGS);
    // two at once, with place for one
    await models.securityFinding.remove((await all())[0]);
    const both = await Promise.allSettled(['a', 'b'].map(part => keep('wrk_1', found({ part }))));
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await all()).toHaveLength(MOST_FINDINGS);
    expect((await keep('wrk_1', found({ part: '7' }))).outcome).toBe('updated');
    expect((await keep('wrk_2', found())).outcome).toBe('kept');
  });

  it('is removed with all of its collection, and no other', async () => {
    await keep('wrk_1', found());
    await keep('wrk_2', found());
    await models.securityFinding.removeByWorkspaceId('wrk_1');
    expect(await all()).toEqual([]);
    expect(await models.securityFinding.findByWorkspaceId('wrk_2')).toHaveLength(1);
  });
});
