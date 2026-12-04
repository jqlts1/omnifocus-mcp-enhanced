import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createServer, MAX_TOOL_INPUT_ELEMENTS } from './createServer.js';

async function connectedClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverTransport);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientTransport);
  return client;
}

/** The tool error text, whether the SDK throws or returns an isError result. */
async function callError(client: Client, args: Record<string, unknown>): Promise<string> {
  try {
    const result = await client.callTool({ name: 'count_tasks', arguments: args });
    assert.equal(result.isError, true, 'the call must fail validation');
    return String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
  } catch (error) {
    return String((error as Error).message);
  }
}

// GHSA-mrhx-c7xc-m3w5: zod collects one issue per failing array element and only
// checks length early when the schema declares a maximum. The element cap makes
// the SDK refuse an oversized payload before any element is validated. Values are
// deliberately invalid, so no call ever reaches OmniFocus.
test('createServer refuses an oversized tool payload before validating elements', async () => {
  const client = await connectedClient();
  try {
    const oversized = await callError(client, {
      taskStatus: Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, () => 0),
    });
    assert.match(oversized, new RegExp(`more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`));

    // Below the cap, ordinary validation still reports the bad values.
    const small = await callError(client, { taskStatus: [0] });
    assert.doesNotMatch(small, /maximum of \d+ elements/);
    assert.match(small, /taskStatus/);
  } finally {
    await client.close();
  }
});

/** The SDK's element count: every array element and object member, recursively. */
function elementCount(value: unknown): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    const children = Array.isArray(node) ? node : Object.values(node);
    count += children.length;
    for (const child of children) if (child !== null && typeof child === 'object') stack.push(child);
  }
  return count;
}

// The largest valid request is a full outline: 200 task nodes, each with every
// field, a repetition rule and 100 tag IDs. It must pass the cap and reach
// validation. An extra unknown argument makes validation (not the cap) reject
// it, so the handler never runs and nothing reaches OmniFocus.
test('the input cap admits a maximal create_project_from_outline request', async () => {
  const node = (index: number) => ({
    name: `Task ${index}`,
    note: 'n',
    tagIds: Array.from({ length: 100 }, (_, tag) => `tag-${tag}`),
    dueDate: '2026-12-31',
    deferDate: '2026-12-01',
    plannedDate: '2026-12-15',
    flagged: true,
    estimatedMinutes: 30,
    sequential: false,
    repetition: { ruleString: 'FREQ=WEEKLY', scheduleType: 'Regularly', anchorDateKey: 'DueDate', catchUpAutomatically: false },
  });
  const args = {
    project: {
      name: 'Large outline',
      tasks: Array.from({ length: 200 }, (_, index) => node(index)),
    },
    __rejectBeforeHandler: true,
  };
  const elements = elementCount(args);
  assert.ok(elements > 10_000 && elements < MAX_TOOL_INPUT_ELEMENTS, `outline has ${elements} elements`);

  const client = await connectedClient();
  try {
    let message = '';
    try {
      const result = await client.callTool({ name: 'create_project_from_outline', arguments: args });
      assert.equal(result.isError, true, 'the unknown argument must fail validation');
      message = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      message = String((error as Error).message);
    }
    assert.doesNotMatch(message, /maximum of \d+ elements/);
    assert.match(message, /Unrecognized key/);
  } finally {
    await client.close();
  }
});
