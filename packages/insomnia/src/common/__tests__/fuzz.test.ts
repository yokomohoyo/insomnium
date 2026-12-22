/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';

import { chooseFuzz, customPayloads, FUZZ_LISTS, fuzzAttempts, type FuzzExchange, fuzzPlan, fuzzPlanSize, fuzzPoints, type FuzzTarget, judgeAttempt, payloadFits, withPayload, withPayloads } from '../fuzz';

const target = (patch: Partial<FuzzTarget> = {}): FuzzTarget => ({
  url: 'https://shop.example.com/users/42/orders?status=open&page=2',
  parameters: [{ name: 'sort', value: 'date' }, { name: 'off', value: 'x', disabled: true }],
  headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'X-Tenant', value: 'acme' }, { name: 'Authorization', value: 'Bearer abc' }],
  body: { mimeType: 'application/json', text: JSON.stringify({ name: 'Ana', address: { city: 'Lyon' }, items: [{ id: 7, qty: 1 }, { id: 8, qty: 2 }], note: null }) },
  ...patch,
});
const ids = (points: { id: string }[]) => points.map(({ id }) => id);

describe('fuzzPoints()', () => {
  it('finds the places a value can go: the query, the path, the headers, the body', () => {
    const points = fuzzPoints(target());

    expect(points.map(({ id, label, original }) => [id, label, original])).toEqual([
      ['query:p0', 'Query: sort', 'date'],
      ['query:u0', 'Query: status', 'open'],
      ['query:u1', 'Query: page', '2'],
      ['path:1', 'Path: 1st part (users)', 'users'],
      ['path:2', 'Path: 2nd part (42)', '42'],
      ['path:3', 'Path: 3rd part (orders)', 'orders'],
      ['header:1', 'Header: X-Tenant', 'acme'],
      ['header:2', 'Header: Authorization', 'Bearer abc'],
      ['json:["name"]', 'Body: name', 'Ana'],
      ['json:["address","city"]', 'Body: address.city', 'Lyon'],
      ['json:["items",0,"id"]', 'Body: items[0].id', '7'],
      ['json:["items",0,"qty"]', 'Body: items[0].qty', '1'],
      ['json:["note"]', 'Body: note', 'null'],
      ['json-new', 'Body: a new field', ''],
    ]);
  });

  it('suggests where an API takes its input, and the parts of the path that look like ids', () => {
    const suggested = ids(fuzzPoints(target()).filter(point => point.suggested));

    expect(suggested).toContain('query:u0');
    expect(suggested).toContain('path:2');
    expect(suggested).toContain('json:["name"]');
    expect(suggested).toContain('json-new');
    expect(suggested).not.toContain('path:1');
    expect(suggested).not.toContain('header:2');
  });

  it("finds a form's fields, not its files", () => {
    const points = fuzzPoints(target({ body: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'user', value: 'ana' }, { name: 'avatar', value: '', type: 'file', fileName: '/a.png' }, { name: 'off', value: 'x', disabled: true }] } }));

    expect(ids(points).filter(id => id.startsWith('form') || id.startsWith('json'))).toEqual(['form:0']);
  });

  it('has no new field to offer for a body that is a list, or not JSON', () => {
    expect(ids(fuzzPoints(target({ body: { mimeType: 'application/json', text: '[1,2]' } })))).not.toContain('json-new');
    expect(ids(fuzzPoints(target({ body: { mimeType: 'text/plain', text: 'hello' } }))).some(id => id.startsWith('json'))).toBe(false);
    expect(ids(fuzzPoints(target({ body: {} }))).some(id => id.startsWith('json'))).toBe(false);
  });

  it('copes with a URL without a scheme, and one that is no URL', () => {
    expect(ids(fuzzPoints(target({ url: 'localhost:4999/orders/7?x=1', parameters: [], headers: [], body: {} })))).toEqual(['query:u0', 'path:1', 'path:2']);
    expect(fuzzPoints(target({ url: '', parameters: [], headers: [], body: {} }))).toEqual([]);
  });
});

describe('withPayload()', () => {
  const put = (id: string, value: string, extra: object = {}) => withPayload(target(), id, { value, ...extra })!;

  it('puts the payload in the one position, and leaves the rest', () => {
    expect(put('query:p0', "' OR 1=1--").parameters[0]).toEqual({ name: 'sort', value: "' OR 1=1--" });
    expect(put('query:u0', "a'b").url).toBe('https://shop.example.com/users/42/orders?status=a%27b&page=2');
    expect(put('path:2', '../7').url).toBe('https://shop.example.com/users/..%2F7/orders?status=open&page=2');
    expect(put('header:1', 'x').headers[1]).toEqual({ name: 'X-Tenant', value: 'x' });
    expect(JSON.parse(put('json:["address","city"]', 'Paris').body.text!)).toMatchObject({ name: 'Ana', address: { city: 'Paris' } });
    expect(JSON.parse(put('json:["items",0,"id"]', '999').body.text!).items).toEqual([{ id: '999', qty: 1 }, { id: 8, qty: 2 }]);
  });

  it("doesn't change the request it was given", () => {
    const original = target();
    const before = JSON.stringify(original);

    withPayload(original, 'query:p0', { value: 'x' });
    withPayload(original, 'header:1', { value: 'x' });
    withPayload(original, 'json:["name"]', { value: 'x' });

    expect(JSON.stringify(original)).toBe(before);
  });

  it('puts a value of another type in a JSON body as that type, and as text anywhere else', () => {
    const operator = { value: '{"$ne":null}', json: { $ne: null } };

    expect(JSON.parse(withPayload(target(), 'json:["name"]', operator)!.body.text!).name).toEqual({ $ne: null });
    expect(withPayload(target(), 'query:p0', operator)!.parameters[0].value).toBe('{"$ne":null}');
    expect(JSON.parse(withPayload(target(), 'json:["note"]', { value: 'true', json: true })!.body.text!).note).toBe(true);
  });

  it('adds a field to a JSON body', () => {
    const body = JSON.parse(withPayload(target(), 'json-new', { value: 'isAdmin=true', field: 'isAdmin', json: true })!.body.text!);

    expect(body).toMatchObject({ name: 'Ana', isAdmin: true });
  });

  it('keeps a line break out of a header', () => {
    expect(put('header:1', 'a\r\nX-Injected: 1').headers[1].value).toBe('a  X-Injected: 1');
  });

  it('keeps a URL without a scheme without one', () => {
    expect(withPayload(target({ url: 'localhost:4999/orders/7' }), 'path:2', { value: '8' })!.url).toBe('localhost:4999/orders/8');
  });

  it("is nothing when the position isn't there", () => {
    expect(withPayload(target(), 'query:p9', { value: 'x' })).toBeNull();
    expect(withPayload(target(), 'header:9', { value: 'x' })).toBeNull();
    expect(withPayload(target({ body: {} }), 'json:["name"]', { value: 'x' })).toBeNull();
    expect(withPayload(target({ body: { mimeType: 'application/json', text: '[1]' } }), 'json-new', { value: 'a=1', field: 'a', json: 1 })).toBeNull();
    expect(withPayload(target(), 'form:0', { value: 'x' })).toBeNull();
  });
});

describe('the payloads', () => {
  it('come in lists, each with a name and what it is for', () => {
    expect(FUZZ_LISTS.map(({ id }) => id)).toEqual(['sql', 'nosql', 'traversal', 'script', 'commands', 'ids', 'types', 'fields']);
    for (const list of FUZZ_LISTS) {
      expect(list.name && list.about && list.payloads.length).toBeTruthy();
    }
  });

  it('go where they fit: a field to slip in only as a new field, and nothing else there', () => {
    const fields = FUZZ_LISTS.find(({ id }) => id === 'fields')!.payloads;
    const sql = FUZZ_LISTS.find(({ id }) => id === 'sql')!.payloads;
    const points = fuzzPoints(target()).filter(({ id }) => ['query:p0', 'json-new'].includes(id));

    expect(fields.every(payload => payload.field)).toBe(true);
    expect(payloadFits({ kind: 'json-new' }, fields[0])).toBe(true);
    expect(payloadFits({ kind: 'query' }, fields[0])).toBe(false);
    expect(payloadFits({ kind: 'json-new' }, sql[0])).toBe(false);
    expect(fuzzAttempts(points, [...sql, ...fields])).toHaveLength(sql.length + fields.length);
    expect(fuzzAttempts(points, [sql[0], fields[0]]).map(({ point, payload }) => [point.id, payload.value])).toEqual([['query:p0', "'"], ['json-new', 'role="admin"']]);
  });

  it("are the user's own, one a line: text, a typed value, or a field as name=value", () => {
    expect(customPayloads("admin\n\n{\"$gt\":\"\"}\nnull\nrole=admin\nlimit=10\n it's ")).toEqual([
      { value: 'admin' },
      { value: '{"$gt":""}', json: { $gt: '' } },
      { value: 'null', json: null },
      { value: 'role=admin', field: 'role', json: 'admin' },
      { value: 'limit=10', field: 'limit', json: 10 },
      { value: " it's " },
    ]);
  });
});

describe('fuzzPlan()', () => {
  const points = fuzzPoints(target({ url: 'https://shop.example.com/orders?status=open', parameters: [{ name: 'sort', value: 'date' }], headers: [], body: { mimeType: 'application/json', text: '{"name":"Ana"}' } }));
  // sort, status, the path's one part, the body's name, and a new field
  const [sort, status, , name, added] = points;
  const payloads = customPayloads("'\n<x>\nrole=owner");
  const shape = (plan: ReturnType<typeof fuzzPlan>) => plan.map(change => change.map(({ point, payload }) => `${point.label}=${payload.value}`));

  it('one at a time: each position with each payload that fits it', () => {
    expect(shape(fuzzPlan([sort, added], payloads))).toEqual([["Query: sort='"], ['Query: sort=<x>'], ['Body: a new field=role=owner']]);
    expect(fuzzPlanSize([sort, added], payloads)).toBe(3);
    expect(fuzzPlan([sort, status], payloads, 'one', 3)).toHaveLength(3);
  });

  it('together: each payload in every position it fits, in one attempt', () => {
    expect(shape(fuzzPlan([sort, status, added], payloads, 'together'))).toEqual([
      ["Query: sort='", "Query: status='"],
      ['Query: sort=<x>', 'Query: status=<x>'],
      ['Body: a new field=role=owner'],
    ]);
    expect(fuzzPlanSize([sort, status, added], payloads, 'together')).toBe(3);
    // a payload that fits nowhere makes no attempt
    expect(fuzzPlanSize([sort], payloads, 'together')).toBe(2);
  });

  it('combinations: every mix of payloads over the positions, the last turning fastest', () => {
    expect(shape(fuzzPlan([sort, name], payloads, 'combinations'))).toEqual([
      ["Query: sort='", "Body: name='"],
      ["Query: sort='", 'Body: name=<x>'],
      ['Query: sort=<x>', "Body: name='"],
      ['Query: sort=<x>', 'Body: name=<x>'],
    ]);
    expect(fuzzPlanSize([sort, status, name, added], payloads, 'combinations')).toBe(2 * 2 * 2 * 1);
  });

  it('counts the combinations without making them, and makes only as many as asked for', () => {
    const many = FUZZ_LISTS.flatMap(list => list.payloads).filter(payload => !payload.field);

    expect(fuzzPlanSize([sort, status, name], many, 'combinations')).toBe(many.length ** 3);
    expect(fuzzPlan([sort, status, name], many, 'combinations', 2000)).toHaveLength(2000);
    expect(fuzzPlanSize([], many, 'combinations')).toBe(0);
    expect(fuzzPlan([added], customPayloads("'"), 'combinations')).toEqual([]);
  });

  it('puts several payloads into one request', () => {
    const changed = withPayloads(target({ url: 'https://shop.example.com/orders?status=open', parameters: [{ name: 'sort', value: 'date' }], body: { mimeType: 'application/json', text: '{"name":"Ana"}' } }), [
      { pointId: sort.id, payload: { value: "'" } },
      { pointId: name.id, payload: { value: '<x>' } },
      { pointId: added.id, payload: payloads[2] },
    ])!;

    expect(changed.parameters[0].value).toBe("'");
    expect(JSON.parse(changed.body.text!)).toEqual({ name: '<x>', role: 'owner' });
    expect(withPayloads(target(), [{ pointId: sort.id, payload: { value: "'" } }, { pointId: 'query:p9', payload: { value: "'" } }])).toBeNull();
  });
});

describe('chooseFuzz()', () => {
  const points = fuzzPoints(target({ url: 'https://shop.example.com/orders/7?status=open', parameters: [], headers: [{ name: 'X-Trace', value: 'a' }], body: {} }));

  it('takes the likely positions when none are named, and every one for all', () => {
    expect(chooseFuzz(points, { lists: ['sql'] }).points.map(({ label }) => label)).toEqual(['Query: status', 'Path: 2nd part (7)']);
    expect(chooseFuzz(points, { positions: ['ALL'], lists: ['sql'] }).points).toHaveLength(points.length);
  });

  it('finds a position by its id or its label, with or without the value in brackets, once each', () => {
    expect(chooseFuzz(points, { positions: ['header:0', 'query: STATUS', 'Path: 1st part', 'Path: 1st part (orders)'], lists: ['sql'] }).points.map(({ label }) => label))
      .toEqual(['Header: X-Trace', 'Query: status', 'Path: 1st part (orders)']);
    expect(() => chooseFuzz(points, { positions: ['Query: page'], lists: ['sql'] })).toThrow("no position 'Query: page' in the request. It has: Query: status, Path: 1st part (orders), Path: 2nd part (7), Header: X-Trace");
  });

  it("gathers the lists' payloads and one's own, and names them as the dialog does", () => {
    const { payloads, lists } = chooseFuzz(points, { lists: ['commands', 'ids'], payloads: 'mine\n{"$gt":""}\nrole=owner' });

    expect(payloads).toHaveLength(6 + 9 + 3);
    expect(payloads[payloads.length - 1]).toMatchObject({ field: 'role', json: 'owner' });
    expect(lists).toEqual(['Commands', 'Other ids', '3 of your own']);
  });

  it('refuses a list that is not there, and a run with nothing to try or nowhere to put it', () => {
    expect(() => chooseFuzz(points, { lists: ['made-up'] })).toThrow('no payload list named made-up. The lists are: sql, nosql,');
    expect(() => chooseFuzz(points, {})).toThrow('nothing to try: name payload lists');
    expect(() => chooseFuzz([], { lists: ['sql'] })).toThrow('the request has no likely positions to put payloads in');
    expect(() => chooseFuzz(points.filter(({ suggested }) => !suggested), { lists: ['sql'] })).toThrow('It has: Path: 1st part (orders), Header: X-Trace');
  });
});

describe('judgeAttempt()', () => {
  const baseline: FuzzExchange = { statusCode: 200, body: '{"orders":[{"id":7}],"total":1}', bytes: 31, elapsed: 20 };
  const judge = (attempt: Partial<FuzzExchange>, value = "'", extra: object = {}) => judgeAttempt(baseline, { ...baseline, ...attempt }, { value, ...extra });
  const flagIds = (attempt: Partial<FuzzExchange>, value?: string, extra?: object) => judge(attempt, value, extra).map(({ id }) => id);

  it('has nothing to say about the same answer', () => {
    expect(judge({})).toEqual([]);
  });

  it('says when the server fails, and when it shows how', () => {
    expect(flagIds({ statusCode: 500, body: 'Internal Server Error', bytes: 21 })).toEqual(['server-error']);
    expect(judge({ statusCode: 500, body: "You have an error in your SQL syntax near '''", bytes: 45 }).map(({ id, notable }) => [id, notable]))
      .toEqual([['server-error', true], ['error-details', true]]);
  });

  it('says when a template was worked out', () => {
    expect(flagIds({ body: '{"name":"49"}', bytes: 13 }, '{{7*7}}')).toContain('evaluated');
    // (the value just coming back isn't that)
    expect(flagIds({ body: '{"name":"{{7*7}} 49"}', bytes: 21 }, '{{7*7}}')).not.toContain('evaluated');
  });

  it('says when a field slipped in was accepted, and when it came back', () => {
    const field = { field: 'isAdmin', json: true };

    expect(judge({ statusCode: 201, body: '{"id":9,"isAdmin":true}', bytes: 23 }, 'isAdmin=true', field)[0]).toMatchObject({ id: 'accepted', notable: true, label: 'The field came back as sent: isAdmin' });
    expect(judge({ statusCode: 201, body: '{"id":9}', bytes: 8 }, 'isAdmin=true', field)[0]).toMatchObject({ id: 'accepted', notable: false });
    expect(flagIds({ statusCode: 400, body: '{"error":"unknown field"}', bytes: 25 }, 'isAdmin=true', field)).not.toContain('accepted');
  });

  it('says when an attempt took far longer', () => {
    expect(flagIds({ elapsed: 3100 }, '1 AND SLEEP(3)')).toEqual(['slow']);
    expect(flagIds({ elapsed: 90 })).toEqual([]);
  });

  it("says when the request's own checks failed: a script's way to say what counts", () => {
    expect(judge({ failedChecks: ['no admin role in the answer'] })).toEqual([{ id: 'check-failed', label: 'Failed: no admin role in the answer', notable: true }]);
  });

  it('notes a value that came back as sent, another status, and another size, without calling them findings', () => {
    expect(judge({ body: '{"q":"<script>alert(1)</script>"}', bytes: 33 }, '<script>alert(1)</script>')).toEqual([expect.objectContaining({ id: 'reflected', notable: false })]);
    expect(judge({ statusCode: 404, body: '{}', bytes: 2 })).toEqual([expect.objectContaining({ id: 'status', notable: false, label: '404 where the request itself got 200' })]);
    expect(judge({ body: 'x'.repeat(90), bytes: 90 })).toEqual([expect.objectContaining({ id: 'size', notable: false })]);
  });

  it('says when nothing came back', () => {
    expect(judge({ statusCode: 0, body: '', bytes: 0, error: 'Empty reply from server' })).toEqual([{ id: 'no-answer', label: 'No answer: Empty reply from server', notable: true }]);
  });
});

describe('what a request can have in it', () => {
  it("reads a path with a % that isn't an escape", () => {
    const labels = fuzzPoints(target({ url: 'https://api.example.com/off/50%/items/7' })).filter(({ kind }) => kind === 'path').map(({ original }) => original);
    expect(labels).toEqual(['off', '50%', 'items', '7']);
  });

  it('keeps a number too large for a double as it was, and can put a payload in its place', () => {
    const big = target({ body: { mimeType: 'application/json', text: '{"account":12345678901234567890,"note":"x"}' } });

    expect(fuzzPoints(big).filter(({ kind }) => kind === 'json').map(({ id, original }) => [id, original])).toEqual([['json:["account"]', '12345678901234567890'], ['json:["note"]', 'x']]);
    expect(withPayload(big, 'json:["note"]', { value: "'" })?.body.text).toBe('{"account":12345678901234567890,"note":"\'"}');
    expect(withPayload(big, 'json:["account"]', { value: "'" })?.body.text).toBe('{"account":"\'","note":"x"}');
    expect(withPayload(big, 'json-new', { value: 'role=1', field: 'role', json: 1 })?.body.text).toBe('{"account":12345678901234567890,"note":"x","role":1}');
    expect(withPayload(big, 'json:["account"]', customPayloads('98765432109876543210')[0])?.body.text).toBe('{"account":98765432109876543210,"note":"x"}');
  });

  it("doesn't say a field came back when the request's own answer has it, or has a longer value", () => {
    const answered = (body: string): FuzzExchange => ({ statusCode: 200, body, bytes: body.length, elapsed: 5 });
    const accepted = (before: string, after: string, field: string, json: unknown) =>
      judgeAttempt(answered(before), answered(after), { field, value: `${field}=${JSON.stringify(json)}`, json }).find(({ id }) => id === 'accepted')?.notable;

    expect(accepted('{"active":true}', '{"active":true}', 'active', true)).toBe(false);
    expect(accepted('{"id":9}', '{"id":123}', 'id', 1)).toBe(false);
    expect(accepted('{"id":9}', '{"id":1}', 'id', 1)).toBe(true);
    expect(accepted('{"role":"user"}', '{"role": "admin"}', 'role', 'admin')).toBe(true);
  });
});
