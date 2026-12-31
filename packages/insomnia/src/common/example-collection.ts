import type { MockServerStatus } from '../main/mock-servers';
import type { BaseModel } from '../models';
import * as models from '../models';
import { database } from './database';
import { generateId } from './misc';

// The collection Open an Example makes: a small pet shop, answered by the
// collection's own mock server (mock/mock-server.ts) from its saved examples,
// so it works offline and sends nothing off this computer.

// one id for all time, so opening the example again finds the one that's there
export const EXAMPLE_ID = 'wrk_70657473686f706578616d706c650000';

// (not the Mock Server dialog's default, which is for the user's own)
const PREFERRED_PORT = 4041;

// the mock server's calls (window.main.mockServer)
interface MockServers {
  status: (workspaceId: string) => Promise<MockServerStatus | null>;
  start: (options: { workspaceId: string; port: number }) => Promise<MockServerStatus>;
}

const JSON_HEADER = [{ name: 'Content-Type', value: 'application/json' }];
// (nosniff: what the Security tab would ask for)
const ANSWER_HEADERS = [...JSON_HEADER, { name: 'X-Content-Type-Options', value: 'nosniff' }];
const json = (value: unknown) => JSON.stringify(value, null, 2);

const PETS = [
  { id: 1, name: 'Rex', kind: 'dog', status: 'available', price: 250 },
  { id: 2, name: 'Tom', kind: 'cat', status: 'available', price: 90 },
];

// its documents, each with the parent it goes under
export function exampleDocs(projectId: string): (Partial<BaseModel> & Record<string, unknown> & { _id: string; type: string; parentId: string })[] {
  const folderId = generateId(models.requestGroup.prefix);
  const orderId = generateId(models.request.prefix);
  const order = { id: 1001, petId: 1, quantity: 1, status: 'placed' };
  let sortKey = 0;
  const request = (fields: Record<string, unknown>, answer: { name: string; statusCode: number; statusMessage: string; body: unknown }) => {
    const _id = String(fields._id || generateId(models.request.prefix));
    return [
      { parentId: EXAMPLE_ID, metaSortKey: ++sortKey, ...fields, _id, type: models.request.type },
      { ...answer, _id: generateId(models.responseExample.prefix), type: models.responseExample.type, parentId: _id, headers: ANSWER_HEADERS, body: json(answer.body), metaSortKey: 1 },
    ];
  };
  return [
    {
      _id: EXAMPLE_ID,
      type: models.workspace.type,
      parentId: projectId,
      scope: 'collection',
      name: 'Example: Pet Shop',
      description: "Shows what a collection can do. Its answers come from its own mock server on this computer: if that isn't running, start it from Mock Server in the collection's menu.",
    },
    {
      _id: `${models.environment.prefix}_${EXAMPLE_ID}`,
      type: models.environment.type,
      parentId: EXAMPLE_ID,
      name: 'Base Environment',
      // (base_url is the mock server's, once it has started)
      data: { base_url: `http://127.0.0.1:${PREFERRED_PORT}`, pet_id: 1, token: 'example-token' },
    },
    ...request({
      name: 'Get a pet',
      description: "The address and the pet's id are variables, from the collection's environment.",
      url: '{{ base_url }}/pets/{{ pet_id }}',
      assertions: [{ id: 'assert_1', source: 'status', operator: 'equals', value: '200' }],
    }, { name: 'Found', statusCode: 200, statusMessage: 'OK', body: PETS[0] }),
    ...request({
      name: 'List pets for sale',
      description: 'Query parameters, with assertions that check the answer: see the Tests tab of the response.',
      url: '{{ base_url }}/pets',
      parameters: [{ name: 'status', value: 'available' }, { name: 'limit', value: '2' }],
      assertions: [
        { id: 'assert_1', source: 'status', operator: 'equals', value: '200' },
        { id: 'assert_2', source: 'jsonpath', property: '$[0].status', operator: 'equals', value: 'available' },
      ],
    }, { name: 'Two pets', statusCode: 200, statusMessage: 'OK', body: PETS }),
    ...request({
      _id: orderId,
      name: 'Place an order',
      description: 'Sends a JSON body. The after-response script, in the Scripts tab, tests the answer.',
      method: 'POST',
      url: '{{ base_url }}/orders',
      headers: JSON_HEADER,
      body: { mimeType: 'application/json', text: '{\n  "petId": {{ pet_id }},\n  "quantity": 1\n}' },
      afterResponseScript: [
        "insomnia.test('the order is placed', () => {",
        '  insomnia.response.to.have.status(201);',
        "  insomnia.expect(insomnia.response.json()).to.have.property('status', 'placed');",
        '});',
      ].join('\n'),
    }, { name: 'Placed', statusCode: 201, statusMessage: 'Created', body: order }),
    ...request({
      name: 'Get that order',
      description: "Places an order first, and puts the id from its answer in this request's address.",
      // (always: an answer from when the mock server wasn't running has no id)
      url: `{{ base_url }}/orders/{% response 'body', '${orderId}', 'b64::${Buffer.from('$.id').toString('base64')}::46b', 'always', 60 %}`,
      assertions: [{ id: 'assert_1', source: 'jsonpath', property: '$.id', operator: 'equals', value: '1001' }],
    }, { name: 'The order', statusCode: 200, statusMessage: 'OK', body: order }),
    ...request({
      name: "Get a pet that isn't there",
      description: "Fails on purpose: the answer is 404 Not Found, and that's what its assertion expects.",
      url: '{{ base_url }}/pets/0',
      assertions: [{ id: 'assert_1', source: 'status', operator: 'equals', value: '404' }],
    }, { name: 'Not found', statusCode: 404, statusMessage: 'Not Found', body: { error: 'There is no pet 0' } }),
    {
      _id: folderId,
      type: models.requestGroup.type,
      parentId: EXAMPLE_ID,
      metaSortKey: ++sortKey,
      name: 'Signed in',
      description: "The folder's bearer token goes with every request in it.",
      authentication: [{ type: 'bearer', token: '{{ token }}' }],
    },
    ...request({
      parentId: folderId,
      name: 'My account',
      description: 'Has no auth of its own: it sends the bearer token of the folder it is in.',
      url: '{{ base_url }}/me',
      assertions: [{ id: 'assert_1', source: 'jsonpath', property: '$.name', operator: 'equals', value: 'Sam' }],
    }, { name: 'My account', statusCode: 200, statusMessage: 'OK', body: { id: 7, name: 'Sam', orders: [1001] } }),
  ];
}

const isMockUrl = (url: unknown): url is string => typeof url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url);

// Whether the example's requests go to its mock server and that isn't there to
// answer them, as after a restart. Not when they go somewhere else: the user
// may have pointed them at an API of their own.
export const lacksMock = (baseUrl: unknown, running: MockServerStatus | null) => isMockUrl(baseUrl) && baseUrl !== running?.url;

// Starts the example's mock server if it isn't running, on the port it had or,
// when something else has that, a free one; and points base_url at it
export async function startExampleMock(mocks: MockServers): Promise<MockServerStatus> {
  const environment = await models.environment.getOrCreateForParentId(EXAMPLE_ID);
  const baseUrl = environment.data.base_url;
  const port = isMockUrl(baseUrl) ? Number(new URL(baseUrl).port) : PREFERRED_PORT;
  const running = await mocks.status(EXAMPLE_ID)
    // (in use, or one the system keeps)
    || await mocks.start({ workspaceId: EXAMPLE_ID, port }).catch(() => mocks.start({ workspaceId: EXAMPLE_ID, port: 0 }));
  if (baseUrl !== running.url && (!baseUrl || isMockUrl(baseUrl))) {
    await models.environment.update(environment, { data: { ...environment.data, base_url: running.url } });
  }
  return running;
}

let opening: Promise<{ projectId: string; requestId?: string }> | undefined;

// The example, made in this project unless there is one already (in whichever
// project), with its mock server started; and the request to open
export function openExample(projectId: string, mocks: MockServers) {
  // (once at a time: a second click finds the first one's)
  opening ??= (async () => {
    if (!await models.workspace.getById(EXAMPLE_ID)) {
      // all of it or nothing
      await database.batchModifyDocs({ upsert: exampleDocs(projectId) as unknown as BaseModel[] });
    }
    await startExampleMock(mocks);
    const workspace = await models.workspace.getById(EXAMPLE_ID);
    const [first] = await database.find(models.request.type, { parentId: EXAMPLE_ID }, { metaSortKey: 1 });
    return { projectId: workspace?.parentId || projectId, requestId: first?._id };
  })().finally(() => {
    opening = undefined;
  });
  return opening;
}
