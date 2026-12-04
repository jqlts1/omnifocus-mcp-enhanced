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
